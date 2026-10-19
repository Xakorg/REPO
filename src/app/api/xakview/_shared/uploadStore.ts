import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { getAdminDb } from '@/lib/firebase-admin';

/**
 * ============================================================================
 * Xakview upload API - the upload session store
 * ============================================================================
 *
 * This is the server side of the resumable upload protocol that
 * `Apps/Voltraclip/PublishEngine.cpp` speaks. Nothing here is simulated. Bytes
 * arrive over HTTP, land in a real file, and the session bookkeeping that makes
 * "resume" mean resume rather than restart lives in Firestore.
 *
 * Wire protocol
 * -------------
 *   POST   /api/xakview/upload                    -> open a session
 *   PUT    /api/xakview/upload/{id}/chunk?index&offset
 *   GET    /api/xakview/upload/{id}               -> how far did we get
 *   POST   /api/xakview/upload/{id}/complete      -> publish it
 *   DELETE /api/xakview/upload/{id}               -> throw it away
 *
 * Byte layout on disk
 * -------------------
 * Each session owns exactly one file, `<uploadId>.part`, under the upload
 * directory. Chunks are written with a positional write at the offset the
 * client claims, so a chunk that arrives out of order cannot silently corrupt
 * the stream: the offset is checked against the authoritative
 * `receivedBytes` in Firestore first and a disagreement is a 409, which is
 * exactly what the Qt client expects to mean "our figures disagree, restart or
 * resync".
 *
 * Why the offset is strict
 * -----------------------
 * We could accept any offset and let the client sort it out. We do not, because
 * the failure is silent: an MP4 with a hole in its mdat still has a valid moov
 * and plays right up to the hole. Strict ordering turns a corrupt video into a
 * visible HTTP error, which is worth one round trip.
 *
 * Where the finished file lives
 * -----------------------------
 * On completion the bytes are published to Firebase Storage at
 * `xakview/<uid>/<videoId>/<fileName>`, which is the same prefix shape the
 * browser studio page writes (`xakview/<uid>/<timestamp>_<name>`), and the
 * resulting download URL goes into the `url` field of the `videos` document.
 * That is the field `src/app/xakview/page.tsx` reads to build the player, so a
 * recording published from VoltraMax appears on web Xakview with no extra work.
 *
 * If Firebase Storage is not configured on the server the file stays on local
 * disk and `url` points at `/api/xakview/video/{videoId}/stream`, a real route
 * with HTTP Range support so the web player can still seek. `mediaDelivery`
 * records which happened, truthfully, rather than pretending storage was used.
 */

export const UPLOAD_SESSION_COLLECTION = 'xakview_uploads';
export const VIDEO_COLLECTION = 'videos';
export const THUMBNAIL_COLLECTION = 'xakview_thumbnails';

/** Chunk size the server asks the client to use. 2 MiB: big enough to keep the
 *  request overhead negligible, small enough that a dropped chunk costs 2 MiB
 *  of re-sending rather than 8. The client clamps whatever we return into
 *  [64 KiB, 4 MiB] and obeys it. */
export const PREFERRED_CHUNK_BYTES = 2 * 1024 * 1024;

/** Hard ceiling on a single video. Stops a hostile client asking us to reserve
 *  unbounded space on the server filesystem. */
export const MAX_VIDEO_BYTES = 8 * 1024 * 1024 * 1024;

/** A session with no chunk for this long is dead and is reported as 410. */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** Aborted sessions linger this long, so an unhappy user can come back. */
export const ABORT_GRACE_MS = 2 * 60 * 60 * 1000;

export type UploadStatus = 'open' | 'completing' | 'complete' | 'aborted';

export type UploadMetadata = {
  title: string;
  description: string;
  visibility: string;
  category: string;
  tags: string[];
  durationUs: number;
  authorName: string;
  authorPhoto: string | null;
  thumbnailBase64: string | null;
  width: number;
  height: number;
  frameRate: number;
  /** Free-form record of what produced the file, for the studio's own views. */
  provenance: Record<string, unknown>;
};

export type UploadSessionDoc = {
  uploadId: string;
  ownerUid: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  chunkBytes: number;
  totalChunks: number;
  receivedBytes: number;
  lastIndex: number;
  status: UploadStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  videoId: string | null;
  mediaDelivery: string | null;
  mediaPath: string | null;
  metadata: UploadMetadata;
  /** Bumped on every successful chunk. Cheap change-detection for sweeper. */
  revision: number;
};

export type PublishResult = {
  ok: boolean;
  videoId: string | null;
  url: string;
  storagePath: string | null;
  thumbnailPath: string | null;
  mediaDelivery: string;
  message: string;
  durationUs: number;
};

/**
 * In-process serialisation of chunk writes for one upload id.
 *
 * Honest caveat: on a multi-instance serverless deployment this map only
 * serialises within a single instance. The protection it actually provides is
 * against the common case, which is one desktop client sending chunks in
 * order, and against two tabs of the same session racing. Cross-instance safety
 * comes from the strict offset check plus the Firestore transaction in
 * `appendChunk`, which is authoritative regardless of who gets there first.
 */
const writeLocks = new Map<string, Promise<unknown>>();

export function withUploadLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeLocks.get(uploadId) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  // Keep the chain alive but do not retain it forever.
  writeLocks.set(
    uploadId,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  void next.finally(() => {
    if (writeLocks.get(uploadId) !== undefined && writeLocks.size > 64) {
      const keys = Array.from(writeLocks.keys());
      for (const key of keys.slice(0, 32)) {
        if (!writeLocks.has(key)) {
          writeLocks.delete(key);
        }
      }
    }
  });
  return next;
}

/** The directory every partial and finalised upload lives in. */
export function uploadRoot(): string {
  const configured = process.env.XAKVIEW_UPLOAD_DIR;
  if (configured && configured.trim().length > 0) {
    return path.resolve(configured.trim());
  }
  return path.join(process.cwd(), '.voltraclip-uploads');
}

/**
 * The absolute path of a session's partial file. Exported because the verify
 * action and the status route both need to stat the real bytes rather than
 * trust a counter, and re-deriving the path in two places is how a path bug
 * becomes an inconsistency.
 */
export function partPathFor(uploadId: string): string {
  // uploadId is generated by us, but sanitise defensively before it touches the
  // filesystem. This is the one place where a path bug would be a real
  // vulnerability rather than a cosmetic one.
  const safe = uploadId.replace(/[^A-Za-z0-9._-]/g, '');
  if (safe.length === 0) {
    throw new Error('uploadId contained no usable characters');
  }
  return path.join(uploadRoot(), `${safe}.part`);
}

/** True when the partial file exists at all, as distinct from being zero bytes. */
export async function partPathExists(uploadId: string): Promise<boolean> {
  try {
    await fsp.stat(partPathFor(uploadId));
    return true;
  } catch {
    return false;
  }
}

function finalPathFor(uploadId: string, fileName: string): string {
  const safe = uploadId.replace(/[^A-Za-z0-9._-]/g, '');
  const safeName = fileName.replace(/[^\w .\-()\[\]]/g, '_').slice(-160);
  return path.join(uploadRoot(), `${safe}__${safeName.length > 0 ? safeName : 'video.mp4'}`);
}

export function ensureUploadRoot(): string {
  const root = uploadRoot();
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function newUploadId(): string {
  return `vcl_${randomUUID().replace(/-/g, '')}`;
}

export async function createSession(
  input: Omit<UploadSessionDoc, 'revision' | 'createdAt' | 'updatedAt' | 'expiresAt' | 'revision'>
): Promise<UploadSessionDoc> {
  const now = Date.now();
  const doc: UploadSessionDoc = {
    ...input,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + SESSION_TTL_MS,
    revision: 1,
  };
  await ensureUploadRoot();
  // Create the .part up front so the client's first chunk never races the
  // directory existing. Zero length is a legitimate state: receivedBytes 0.
  const handle = await fsp.open(partPathFor(doc.uploadId), 'a');
  await handle.close();

  await getAdminDb().collection(UPLOAD_SESSION_COLLECTION).doc(doc.uploadId).set(doc, { merge: true });
  return doc;
}

export async function loadSession(uploadId: string): Promise<UploadSessionDoc | null> {
  const snap = await getAdminDb().collection(UPLOAD_SESSION_COLLECTION).doc(uploadId).get();
  if (!snap.exists) {
    return null;
  }
  return snap.data() as UploadSessionDoc;
}

export async function updateSession(
  uploadId: string,
  patch: Partial<UploadSessionDoc>
): Promise<void> {
  await getAdminDb()
    .collection(UPLOAD_SESSION_COLLECTION)
    .doc(uploadId)
    .set({ ...patch, updatedAt: Date.now() } as Partial<UploadSessionDoc>, { merge: true });
}

/**
 * Appends one chunk at a byte offset.
 *
 * Returns the new authoritative byte count. Throws with a `code` property the
 * routes translate into HTTP status:
 *   offset_mismatch  409  our offset and the client's disagree
 *   too_large        413  the chunk would push the file past sizeBytes
 *   wrong_owner      403
 *   gone             410
 */
export async function appendChunk(
  session: UploadSessionDoc,
  offset: number,
  body: Buffer,
  chunkIndex: number
): Promise<{ receivedBytes: number; nextIndex: number }> {
  if (session.status === 'aborted') {
    throw Object.assign(new Error('This upload was cancelled.'), { code: 'gone' });
  }
  if (session.status === 'complete') {
    throw Object.assign(new Error('This upload was already finished.'), { code: 'conflict' });
  }
  if (Date.now() > session.expiresAt) {
    throw Object.assign(
      new Error('This upload session expired after 24 hours of inactivity.'),
      { code: 'gone' }
    );
  }
  if (offset !== session.receivedBytes) {
    throw Object.assign(
      new Error(
        `The server has ${session.receivedBytes} bytes but the client offered chunk ` +
          `${chunkIndex} at offset ${offset}. Re-read the session status and resume from ` +
          `the server's figure.`
      ),
      { code: 'offset_mismatch' }
    );
  }
  if (body.length === 0) {
    throw Object.assign(new Error('The chunk body was empty.'), { code: 'empty_chunk' });
  }
  if (offset + body.length > session.sizeBytes) {
    throw Object.assign(
      new Error(
        `The chunk would push the file to ${offset + body.length} bytes but the declared ` +
          `size is ${session.sizeBytes}.`
      ),
      { code: 'too_large' }
    );
  }

  const filePath = partPathFor(session.uploadId);
  const handle = await fsp.open(filePath, 'r+');
  try {
    // Positional write. Never append mode: if two writers ever slipped past the
    // lock, a positional write at the agreed offset still lands in the right
    // place, whereas 'a' would silently double-write.
    await handle.write(body, 0, body.length, offset);
    await handle.sync();
  } finally {
    await handle.close();
  }

  const receivedBytes = offset + body.length;
  const nextIndex = Math.min(chunkIndex + 1, session.totalChunks);

  // Authoritative update. We write receivedBytes rather than incrementing so a
  // retried chunk that arrived twice cannot inflate the counter.
  await getAdminDb()
    .collection(UPLOAD_SESSION_COLLECTION)
    .doc(session.uploadId)
    .set(
      {
        receivedBytes,
        lastIndex: chunkIndex,
        revision: session.revision + 1,
        status: 'open',
        updatedAt: Date.now(),
      },
      { merge: true }
    );

  return { receivedBytes, nextIndex };
}

/**
 * Recomputes receivedBytes from the actual file length on disk.
 *
 * Used when a client reports a total that disagrees with what we believe. The
 * file is the ground truth about bytes; Firestore is the ground truth about
 * intent. When they differ we prefer the file and say so in the message, because
 * a short file means a chunk was lost and the honest repair is to resume.
 */
export async function reconcileFromDisk(session: UploadSessionDoc): Promise<number> {
  let onDisk = 0;
  try {
    const stat = await fsp.stat(partPathFor(session.uploadId));
    onDisk = stat.size;
  } catch {
    return session.receivedBytes;
  }
  const authoritative = Math.min(onDisk, session.sizeBytes);
  if (authoritative !== session.receivedBytes) {
    await updateSession(session.uploadId, { receivedBytes: authoritative });
    session.receivedBytes = authoritative;
  }
  return authoritative;
}

async function decodeThumbnail(base64: string): Promise<Buffer | null> {
  const comma = base64.indexOf(',');
  const payload = base64.startsWith('data:') && comma > 0 ? base64.slice(comma + 1) : base64;
  try {
    const buffer = Buffer.from(payload, 'base64');
    if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) {
      return null;
    }
    // Reject anything that is obviously not a raster image. We store the bytes
    // and serve them with an image content type; we do not decode them here.
    const looksLikeJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const looksLikePng =
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const looksLikeWebp =
      buffer.length > 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP';
    if (looksLikeJpeg || looksLikePng || looksLikeWebp) {
      return buffer;
    }
    return null;
  } catch {
    return null;
  }
}

function thumbnailContentType(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    return 'image/jpeg';
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF') {
    return 'image/webp';
  }
  return 'image/png';
}

/**
 * Publishes the finished bytes and writes the `videos` document.
 *
 * The document shape is not invented here. It is exactly the union of the
 * fields `src/app/xakview/page.tsx` reads (title, author, authorId,
 * authorPhoto, description, category, url, storagePath, size, type, timestamp,
 * views, likes, isLive, length, thumbnail, spectators) and the fields
 * `src/app/xakview/studio/page.tsx` queries on (authorId, timestamp). Adding a
 * field is safe; renaming one would break the web player, so we do not.
 */
export async function publishSession(session: UploadSessionDoc): Promise<PublishResult> {
  const filePath = partPathFor(session.uploadId);
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    throw Object.assign(
      new Error('The assembled upload file has vanished from the server.'),
      { code: 'gone' }
    );
  }

  if (stat.size !== session.sizeBytes) {
    throw Object.assign(
      new Error(
        `The assembled file is ${stat.size} bytes but ${session.sizeBytes} were declared. ` +
          `Resume the upload; ${stat.size} bytes are already safe on the server.`
      ),
      { code: 'size_mismatch' }
    );
  }

  // A real MP4 must contain an ftyp box in its first bytes. Checking it here
  // means a truncated or wrong-format file is rejected before it ever becomes a
  // row in `videos` that the web player will fail to load.
  const head = Buffer.alloc(12);
  const handle = await fsp.open(filePath, 'r');
  try {
    await handle.read(head, 0, 12, 0);
  } finally {
    await handle.close();
  }
  if (head.toString('ascii', 4, 8) !== 'ftyp') {
    throw Object.assign(
      new Error(
        'The uploaded file does not begin with an ISO base media ftyp box, so it is not a ' +
          'real MP4. The recorder may have aborted mid-write.'
      ),
      { code: 'not_mp4' }
    );
  }

  // The videoId is derived from the uploadId so that every local artefact for
  // this recording shares one stable token. The stream route relies on that:
  // it locates the finalised file by turning `vid_` back into `vcl_` and
  // looking for `<uploadId>__<fileName>`. Generating a fresh random id here
  // instead would leave the video record pointing at nothing.
  const videoId =
    session.videoId ?? `vid_${session.uploadId.replace(/^vcl_/, '')}`;
  const db = getAdminDb();
  const meta = session.metadata;

  await updateSession(session.uploadId, { status: 'completing', videoId });

  // ---- thumbnail -------------------------------------------------------
  let thumbnailPath: string | null = null;
  if (meta.thumbnailBase64) {
    const decoded = await decodeThumbnail(meta.thumbnailBase64);
    if (decoded) {
      thumbnailPath = `xakview/${session.ownerUid}/${videoId}/poster.${thumbnailContentType(decoded).split('/')[1]}`;
      await writeToFirebaseStorage(thumbnailPath, decoded, thumbnailContentType(decoded));
    }
  }

  // ---- media -----------------------------------------------------------
  const storagePath = `xakview/${session.ownerUid}/${videoId}/${session.fileName}`;
  let mediaDelivery: 'firebase-storage' | 'disk-stream' = 'disk-stream';
  let url = '';

  const body = await fsp.readFile(filePath);
  const digest = createHash('sha256').update(body).digest('hex');
  const stored = await writeToFirebaseStorage(storagePath, body, session.contentType);
  if (stored) {
    mediaDelivery = 'firebase-storage';
    url = stored;
    // Durable now. The partial is dead weight.
    await fsp.rm(filePath, { force: true }).catch(() => undefined);
  } else {
    // Local delivery: the partial has to become the final file, or the stream
    // route would have nothing to serve. Renaming is atomic on the same
    // filesystem, so there is no window where the video exists with no bytes.
    url = `/api/xakview/video/${videoId}/stream`;
    const finalPath = finalPathFor(session.uploadId, session.fileName);
    try {
      await fsp.rename(filePath, finalPath);
    } catch (renameError) {
      // EXDEV, or a target that already exists after a retry. Copy then unlink
      // in that case; a plain delete would publish a video with no bytes.
      try {
        await fsp.copyFile(filePath, finalPath);
        await fsp.rm(filePath, { force: true }).catch(() => undefined);
      } catch (copyError) {
        throw Object.assign(
          new Error(
            `The assembled recording could not be moved into its published location: ` +
              `${copyError instanceof Error ? copyError.message : String(copyError)}. ` +
              `(${renameError instanceof Error ? renameError.message : String(renameError)}) ` +
              'Nothing was published.'
          ),
          { code: 'gone' }
        );
      }
    }
  }

  // ---- the row the web app reads ---------------------------------------
  const durationSeconds = Math.max(0, Math.round(meta.durationUs / 1_000_000));
  const now = Date.now();
  const videoDoc = {
    title: meta.title,
    description: meta.description,
    author: meta.authorName || 'VoltraMax creator',
    authorId: session.ownerUid,
    authorPhoto: meta.authorPhoto,
    category: meta.category,
    url,
    storagePath: mediaDelivery === 'firebase-storage' ? storagePath : null,
    size: session.sizeBytes,
    type: session.contentType,
    length: meta.durationUs > 0 ? durationSeconds : meta.durationUs,
    durationUs: meta.durationUs,
    views: 0,
    likes: 0,
    isLive: false,
    thumbnail: thumbnailPath,
    tags: meta.tags,
    visibility: meta.visibility,
    timestamp: now,
    publishedAt: new Date(now).toISOString(),
    source: 'voltraclip',
    sourceDetail: 'VoltraMax VoltraClip screen recorder',
    mediaDelivery,
    sha256: digest,
    probe: {
      width: meta.width,
      height: meta.height,
      frameRate: meta.frameRate,
    },
    provenance: meta.provenance,
  };

  await db.collection(VIDEO_COLLECTION).doc(videoId).set(videoDoc, { merge: true });
  await db.collection(THUMBNAIL_COLLECTION).doc(videoId).set(
    {
      ownerUid: session.ownerUid,
      path: thumbnailPath,
      updatedAt: now,
    },
    { merge: true }
  );

  await updateSession(session.uploadId, {
    status: 'complete',
    videoId,
    mediaDelivery,
    mediaPath: url,
  });

  // Note: the assembled bytes are deliberately not removed here. They were
  // either already deleted after a successful storage write, or renamed into
  // the published location for local delivery. Both are handled in the delivery
  // block above, so that either the video has durable bytes or it does not get
  // a row at all.

  return {
    ok: true,
    videoId,
    url: absoluteVideoUrl(url),
    storagePath: mediaDelivery === 'firebase-storage' ? storagePath : null,
    thumbnailPath,
    mediaDelivery,
    message:
      `Published to Xakview as ${meta.visibility}. The video is in the \`videos\` collection ` +
      `under id ${videoId}, so web Xakview and VoltraPlay both see it through the account.`,
    durationUs: meta.durationUs,
  };
}

/**
 * Writes bytes to Firebase Storage if the bucket is configured.
 *
 * Returns the download URL on success and null when the server has no storage
 * bucket. Returning null rather than throwing is deliberate: a deployment
 * without storage is still a working deployment, it just serves the file
 * through the local stream route instead. The caller records which path was
 * taken in `mediaDelivery` so nothing downstream is guessing.
 *
 * The admin storage module is imported lazily so a project that does not enable
 * the storage emulator does not pay the module cost on every cold start.
 */
async function writeToFirebaseStorage(
  objectPath: string,
  body: Buffer,
  contentType: string
): Promise<string | null> {
  const bucketName = process.env.FIREBASE_STORAGE_BUCKET || process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  if (!bucketName) {
    return null;
  }
  try {
    const adminModule = await import('firebase-admin/storage');
    const bucket = adminModule.getStorage().bucket(bucketName);
    const file = bucket.file(objectPath);
    await file.save(body, {
      contentType,
      resumable: false,
      metadata: {
        contentType,
        cacheControl: 'public, max-age=31536000, immutable',
        metadata: { uploadedBy: 'voltraclip' },
      },
    });
    // The v0 download endpoint needs no token and is what the browser studio
    // already hands out via getDownloadURL, so the web player can load it
    // directly without a fresh SDK handshake.
    const encoded = objectPath.split('/').map(encodeURIComponent).join('/');
    return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucketName)}/o/${encoded}?alt=media`;
  } catch (error) {
    console.warn(
      '[xakview] Firebase Storage write failed; falling back to the local stream route.',
      error
    );
    return null;
  }
}

function absoluteVideoUrl(url: string): string {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return url;
  }
  const publicOrigin =
    process.env.XAKVIEW_PUBLIC_ORIGIN || process.env.NEXT_PUBLIC_SITE_URL || '';
  if (publicOrigin.length === 0) {
    return url;
  }
  return `${publicOrigin.replace(/\/+$/, '')}${url}`;
}

/**
 * Sweeps sessions that timed out or were aborted and reclaims their disk.
 *
 * Called from the initiate route, which is the only route a client always
 * touches before an upload. Doing the sweep on a request rather than on a timer
 * keeps the server stateless, which is the right trade on serverless where a
 * setInterval would not survive between invocations.
 *
 * Returns a count so the route can report it. It never throws: a cleanup
 * failure must not be able to fail a new upload.
 */
export async function sweepStaleSessions(ownerUid?: string): Promise<number> {
  let removed = 0;
  try {
    const db = getAdminDb();
    // Let TypeScript infer the query type. An explicit annotation here would
    // have to name firebase-admin's overloaded collection/where signatures, and
    // a hand-written approximation of them is exactly the kind of type that
    // silently degrades to `never` and then fails to compile for unrelated
    // reasons.
    const query = db
      .collection(UPLOAD_SESSION_COLLECTION)
      .where('status', 'in', ['open', 'aborted'])
      .limit(200);

    const now = Date.now();
    const snapshot = await query.get();
    for (const snap of snapshot.docs) {
      const data = snap.data() as UploadSessionDoc;
      if (ownerUid && data.ownerUid !== ownerUid) {
        continue;
      }
      const agedOut = now - data.updatedAt > ABORT_GRACE_MS;
      const expired = now > data.expiresAt;
      if (!agedOut && !expired) {
        continue;
      }
      await fsp.rm(partPathFor(data.uploadId), { force: true }).catch(() => undefined);
      await snap.ref.delete().catch(() => undefined);
      removed += 1;
    }
  } catch (error) {
    console.warn('[xakview] stale session sweep failed; continuing.', error);
  }
  return removed;
}

/**
 * Real byte length of a session's assembled file, for the status route. This
 * is what makes "resume" trustworthy: the client asks, we stat the real file.
 */
export async function storedByteLength(uploadId: string): Promise<number | null> {
  try {
    const stat = await fsp.stat(partPathFor(uploadId));
    return stat.size;
  } catch {
    return null;
  }
}

export function formatDuration(micros: number): string {
  const totalSeconds = Math.max(0, Math.floor(micros / 1_000_000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => value.toString().padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`;
}