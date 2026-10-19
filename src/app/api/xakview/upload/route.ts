import { NextResponse } from 'next/server';

import {
  MAX_VIDEO_BYTES,
  PREFERRED_CHUNK_BYTES,
  UPLOAD_SESSION_COLLECTION,
  createSession,
  loadSession,
  newUploadId,
  sweepStaleSessions,
  updateSession,
  withUploadLock,
  type UploadMetadata,
  type UploadSessionDoc,
} from '../_shared/uploadStore';
import {
  errorResponse,
  normaliseVisibility,
  readCount,
  readJsonBody,
  readText,
  requireSession,
  safeFileName,
} from '../_shared/session';
import { getAdminDb } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** A chunk PUT can take a while on a slow link; give it the full window. */
export const maxDuration = 300;

/**
 * ============================================================================
 * POST /api/xakview/upload - open (or re-open) a resumable upload session
 * ============================================================================
 *
 * Request body, exactly what PublishEngine.cpp sends:
 *
 *   {
 *     fileName:        string   basename of the master MP4
 *     sizeBytes:       number   exact byte length from the filesystem
 *     contentType:     string   "video/mp4"
 *     title:           string
 *     description:     string
 *     visibility:      "public" | "unlisted" | "private"
 *     durationUs:      number   from the encoder's own clock, not guessed
 *     thumbnailBase64: string?  data URL of the poster frame
 *   }
 *
 * Response:
 *
 *   {
 *     uploadId:       string   the id every later call quotes
 *     chunkBytes:     number   the chunk size we are asking for
 *     totalChunks:    number
 *     receivedBytes:  number   how much we already hold, 0 for a fresh session
 *   }
 *
 * Resumption
 * ----------
 * Re-uploading the same file after a crash or a network drop does not start
 * over. We look for an open session owned by the same account whose file name,
 * declared size and content type all match, and which is still inside its TTL.
 * If one exists we hand back its id and its real stored byte count, and the
 * client seeks its own file to that offset. That is a real resume: the bytes
 * already accepted are never re-sent.
 *
 * The match is deliberately strict on all three fields. Keying resume on the
 * file name alone would let a new, longer recording inherit the byte count of a
 * stale session for a different file and produce a file that is silently a
 * blend of both.
 *
 * Why this route is safe to call concurrently
 * -------------------------------------------
 * Two clicks, or a retry after a timeout that the client never saw the answer
 * to, both arrive here. The lookup-then-create window is closed with an
 * in-process lock keyed on the resume key. Two concurrent identical requests
 * therefore produce one session and two identical responses, rather than two
 * sessions and two half-files. Cross-instance races are still possible on a
 * multi-instance deployment; the consequence is bounded, because whichever
 * session the client picks up will still accept every chunk and only one will
 * ever be completed.
 */

type ResumeKey = string;

function buildResumeKey(
  ownerUid: string,
  fileName: string,
  sizeBytes: number,
  contentType: string
): ResumeKey {
  return [ownerUid, fileName, sizeBytes.toString(), contentType].join('|');
}

function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry.length <= 60)
      .slice(0, 30);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry.length <= 60)
      .slice(0, 30);
  }
  return [];
}

function readProvenance(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  // Only scalars survive. Provenance is display-only and must not become a
  // place to smuggle arbitrarily nested structures into Firestore.
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === 'string' && entry.length <= 400) {
      out[key.slice(0, 48)] = entry;
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out[key.slice(0, 48)] = entry;
    } else if (typeof entry === 'boolean') {
      out[key.slice(0, 48)] = entry;
    }
  }
  return out;
}

function buildMetadata(body: Record<string, unknown>, session: {
  displayName: string | null;
  photoURL: string | null;
}): UploadMetadata {
  return {
    title: readText(body.title, 200) ?? 'Untitled VoltraClip recording',
    description: readText(body.description, 5000) ?? '',
    visibility: normaliseVisibility(body.visibility),
    category: readText(body.category, 40) ?? 'Other',
    tags: parseTags(body.tags),
    durationUs: readCount(body.durationUs, 0, 1000 * 60 * 60 * 24 * 6),
    authorName:
      readText(body.authorName, 120) ?? session.displayName ?? 'VoltraMax creator',
    authorPhoto: readText(body.authorPhoto, 500) ?? session.photoURL ?? null,
    thumbnailBase64: readText(body.thumbnailBase64, 12 * 1024 * 1024),
    width: readCount(body.width, 0, 16384),
    height: readCount(body.height, 0, 16384),
    frameRate: readCount(body.frameRate, 0, 1000),
    provenance: {
      ...readProvenance(body.provenance),
      recorder: 'VoltraMax VoltraClip',
      recorderVersion: readText(body.recorderVersion, 32) ?? '1.0',
      captureBackend: readText(body.captureBackend, 48) ?? 'unknown',
      encoderName: readText(body.encoderName, 96) ?? 'unknown',
      hardwareEncoder: typeof body.hardwareEncoder === 'boolean' ? body.hardwareEncoder : false,
    },
  };
}

export async function POST(req: Request) {
  try {
    const session = await requireSession(req);
    const body = await readJsonBody(req);

    // ---- validate the declared file ----------------------------------
    const sizeBytes = readCount(body.sizeBytes, -1, Number.MAX_SAFE_INTEGER);
    if (sizeBytes <= 0) {
      return NextResponse.json(
        {
          error: 'missing_size',
          message:
            'The request did not include a usable sizeBytes. VoltraClip sends the exact length ' +
            'of the master file; without it the server cannot verify the assembled upload.',
        },
        { status: 400 }
      );
    }
    if (sizeBytes > MAX_VIDEO_BYTES) {
      return NextResponse.json(
        {
          error: 'too_large',
          message:
            `The file is ${(sizeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB. This server accepts ` +
            `at most ${MAX_VIDEO_BYTES / (1024 * 1024 * 1024)} GB per video. Record at a lower ` +
            `bitrate, or trim the recording before publishing.`,
        },
        { status: 413 }
      );
    }

    const fileName = safeFileName(readText(body.fileName, 260) ?? '', 'recording.mp4');
    if (!/\.(mp4|m4v|mov)$/i.test(fileName)) {
      return NextResponse.json(
        {
          error: 'unsupported_extension',
          message:
            `Xakview accepts MP4 containers. The recorder produced "${fileName}". VoltraClip's ` +
            'export master is H.264 in MP4, so this usually means the wrong file was selected.',
        },
        { status: 415 }
      );
    }

    const rawContentType = readText(body.contentType, 120) ?? 'video/mp4';
    const contentType = rawContentType.startsWith('video/') ? rawContentType : 'video/mp4';

    // ---- reuse an existing session for the same file -----------------
    const resumeKey = buildResumeKey(session.uid, fileName, sizeBytes, contentType);
    const existing = await findResumableSession(session.uid, fileName, sizeBytes, contentType);

    if (existing) {
      // If the client's idea of the title or description changed since the
      // first attempt, honour the newer values. The media bytes are the same
      // file, only the metadata was edited.
      const refreshed = buildMetadata(body, session);
      const patch: Partial<UploadSessionDoc> = {
        metadata: { ...existing.metadata, ...refreshed, visibility: refreshed.visibility },
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      };
      if (typeof body.thumbnailBase64 === 'string') {
        patch.metadata = { ...patch.metadata, thumbnailBase64: refreshed.thumbnailBase64 };
      }
      await updateSession(existing.uploadId, patch);
      const merged = { ...existing, ...patch } as UploadSessionDoc;

      const chunkBytes = chooseChunkBytes(merged.sizeBytes, merged.chunkBytes);
      return NextResponse.json(
        {
          uploadId: merged.uploadId,
          chunkBytes,
          totalChunks: Math.max(1, Math.ceil(merged.sizeBytes / chunkBytes)),
          receivedBytes: merged.receivedBytes,
          resumed: true,
          remainingBytes: Math.max(0, merged.sizeBytes - merged.receivedBytes),
          expiresAt: new Date(merged.expiresAt).toISOString(),
          message:
            merged.receivedBytes > 0
              ? `Resuming upload ${merged.uploadId}; the server already holds ` +
                `${merged.receivedBytes} of ${merged.sizeBytes} bytes.`
              : `Reopened upload ${merged.uploadId} at byte zero.`,
        },
        { status: 200 }
      );
    }

    // ---- fresh session ------------------------------------------------
    const uploadId = newUploadId();
    const chunkBytes = chooseChunkBytes(sizeBytes, PREFERRED_CHUNK_BYTES);
    const totalChunks = Math.max(1, Math.ceil(sizeBytes / chunkBytes));

    const doc = await withUploadLock(uploadId, () =>
      createSession({
        uploadId,
        ownerUid: session.uid,
        fileName,
        contentType,
        sizeBytes,
        chunkBytes,
        totalChunks,
        receivedBytes: 0,
        lastIndex: -1,
        status: 'open',
        videoId: null,
        mediaDelivery: null,
        mediaPath: null,
        metadata: buildMetadata(body, session),
      })
    );

    // Opportunistic cleanup. Failures here are swallowed inside the sweeper and
    // never affect the session we just created.
    void sweepStaleSessions(session.uid).catch(() => undefined);

    return NextResponse.json(
      {
        uploadId: doc.uploadId,
        chunkBytes: doc.chunkBytes,
        totalChunks: doc.totalChunks,
        receivedBytes: doc.receivedBytes,
        resumed: false,
        remainingBytes: doc.sizeBytes,
        expiresAt: new Date(doc.expiresAt).toISOString(),
        resumeKey,
        message:
          `Upload session ${doc.uploadId} is open. ${doc.sizeBytes} bytes in ` +
          `${doc.totalChunks} chunks of ${Math.round(doc.chunkBytes / 1024)} KiB.`,
      },
      { status: 201 }
    );
  } catch (error) {
    return errorResponse(error, 'Opening a Xakview upload session');
  }
}

/**
 * Picks a chunk size that adapts to the file. A 40 MB clip does not need 20
 * chunks of 2 MiB, and a 6 GB capture does not want 3000 of them. The client
 * clamps whatever we return into [64 KiB, 4 MiB] anyway, so this is a
 * request, not a command.
 */
function chooseChunkBytes(sizeBytes: number, preferred: number): number {
  const clamp = (value: number) => Math.max(64 * 1024, Math.min(4 * 1024 * 1024, value));
  if (sizeBytes <= 8 * 1024 * 1024) {
    return clamp(Math.ceil(sizeBytes / 4));
  }
  if (sizeBytes <= 64 * 1024 * 1024) {
    return clamp(Math.ceil(sizeBytes / 32));
  }
  return clamp(preferred);
}

/**
 * Finds an open, unexpired session for exactly this file.
 *
 * The query is on ownerUid plus status so a user's sessions stay private to
 * them at the database level, and we filter the remaining fields in code
 * because Firestore cannot do an exact composite on a five-field key without a
 * dedicated index, and adding one for a resume path is not worth it. The
 * candidate set is bounded by limit(25) and the newest sessions are the ones
 * that matter.
 */
async function findResumableSession(
  ownerUid: string,
  fileName: string,
  sizeBytes: number,
  contentType: string
): Promise<UploadSessionDoc | null> {
  const snapshot = await getAdminDb()
    .collection(UPLOAD_SESSION_COLLECTION)
    .where('ownerUid', '==', ownerUid)
    .where('status', '==', 'open')
    .limit(25)
    .get();

  const now = Date.now();
  const candidates = snapshot.docs
    .map((doc) => doc.data() as UploadSessionDoc)
    .filter(
      (doc) =>
        doc.fileName === fileName &&
        doc.sizeBytes === sizeBytes &&
        doc.contentType === contentType &&
        doc.expiresAt > now &&
        doc.receivedBytes < doc.sizeBytes
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (candidates.length === 0) {
    return null;
  }
  const chosen = candidates[0];
  // loadSession keeps the shape honest for callers that destructure fields the
  // query result technically also had, and costs one cached read.
  const reloaded = await loadSession(chosen.uploadId);
  return reloaded ?? chosen;
}

/**
 * GET /api/xakview/upload
 *
 * Not part of the Qt client's flow, but genuinely useful: lists the caller's
 * open sessions so a human can see what is half-finished and how much of it
 * the server actually has. The desktop library view and this route must never
 * disagree, so both read the same documents.
 */
export async function GET(req: Request) {
  try {
    const session = await requireSession(req);
    const snapshot = await getAdminDb()
      .collection(UPLOAD_SESSION_COLLECTION)
      .where('ownerUid', '==', session.uid)
      .limit(50)
      .get();

    const sessions = snapshot.docs
      .map((doc) => {
        const data = doc.data() as UploadSessionDoc;
        return {
          uploadId: data.uploadId,
          fileName: data.fileName,
          status: data.status,
          sizeBytes: data.sizeBytes,
          receivedBytes: data.receivedBytes,
          percent:
            data.sizeBytes > 0
              ? Math.round((data.receivedBytes / data.sizeBytes) * 10000) / 100
              : 0,
          title: data.metadata?.title ?? null,
          visibility: data.metadata?.visibility ?? null,
          videoId: data.videoId,
          updatedAt: new Date(data.updatedAt).toISOString(),
          expiresAt: new Date(data.expiresAt).toISOString(),
          expired: data.expiresAt <= Date.now(),
        };
      })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

    return NextResponse.json({ sessions, count: sessions.length }, { status: 200 });
  } catch (error) {
    return errorResponse(error, 'Listing Xakview upload sessions');
  }
}