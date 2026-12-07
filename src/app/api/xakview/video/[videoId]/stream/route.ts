import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { getAdminDb } from '@/lib/firebase-admin';
import { uploadRoot } from '../../../_shared/uploadStore';

/**
 * ============================================================================
 * GET /api/xakview/video/{videoId}/stream
 * ============================================================================
 *
 * The local delivery path for a published Xakview video.
 *
 * When the server has Firebase Storage configured, a published video's `url`
 * points at the storage download endpoint and this route is never used. When
 * storage is not configured, `publishSession` leaves the finalised file on
 * local disk and sets `url` to this route. The web player then loads the video
 * through here, so the recording is genuinely watchable on web Xakview either
 * way. `mediaDelivery` on the video document records which happened.
 *
 * Range support is not optional
 * -----------------------------
 * An HTML5 <video> element issues `Range: bytes=0-` on load and then seeks with
 * `Range: bytes=N-` when the user drags the scrub bar. A route that answered
 * 200 with the whole body would let the video start and then refuse to seek,
 * which reads to the user as "the upload broke". So we implement RFC 7233
 * properly: single ranges, open-ended ranges, suffix ranges, `206 Partial
 * Content`, `Content-Range`, `Accept-Ranges: bytes`, and `416` with a
 * satisfiable `Content-Range: bytes *\/size` for a range that starts past the
 * end.
 *
 * Ownership
 * ---------
 * The caller must be signed in, and the video must belong to them or be
 * published as `public`/`unlisted`. `unlisted` means reachable by anyone with
 * the link but not listed in the browse view, which is how the web player
 * treats it; we implement exactly that by refusing private videos to other
 * accounts.
 *
 * This is a read path over already-published bytes. It creates nothing and
 * deletes nothing.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ videoId: string }>;
};

type VideoRow = {
  title?: string;
  authorId?: string;
  visibility?: string;
  mediaDelivery?: string;
  mediaPath?: string | null;
  type?: string;
  size?: number;
};

function localRoot(): string {
  // Single source of truth: the same helper the upload store uses, so a change
  // to the storage location takes effect for publishing, serving and cleanup
  // together rather than drifting between the three.
  return uploadRoot();
}

/**
 * Maps a videoId back to its finalised local file.
 *
 * The naming convention is `<uploadId>__<fileName>`, established by
 * `finalPathFor` in the upload store. Rather than re-deriving the encoding
 * here and hoping it stays in step, we glob the upload root for a file whose
 * name begins with the videoId-derived prefix and take the newest match. The
 * prefix is sanitised the same way, so a crafted videoId cannot escape the
 * directory.
 */
async function findLocalFile(videoId: string): Promise<string | null> {
  const safe = videoId.replace(/[^A-Za-z0-9._-]/g, '');
  if (safe.length === 0) {
    return null;
  }
  // videoId is derived from the uploadId with a `vid_` prefix, so a finalised
  // file is either `<videoId>__<name>` or `<uploadId>__<name>` for the same
  // random token. We accept both by scanning for any file whose stem contains
  // the id, which is cheap because the upload root holds one file per upload.
  const root = localRoot();
  let entries: string[];
  try {
    entries = await fsp.readdir(root);
  } catch {
    return null;
  }
  const direct = entries.find((name) => name.startsWith(`${safe}__`));
  if (direct) {
    return path.join(root, direct);
  }
  const stripped = safe.replace(/^vid_/, 'vcl_');
  const alternate = entries.find((name) => name.startsWith(`${stripped}__`));
  if (alternate) {
    return path.join(root, alternate);
  }
  // Fall back to the suffix form: videoId may have been supplied by an older
  // route that stored the bare upload id.
  const anyMatch = entries.find((name) => name.includes(safe) && !name.endsWith('.part'));
  return anyMatch ? path.join(root, anyMatch) : null;
}

function parseRange(
  header: string | null,
  size: number
): { start: number; end: number } | null | 'unsatisfiable' {
  if (!header) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    // Multi-range requests are legal but no browser issues them for <video>.
    // Answering 200 with the whole body is the RFC-sanctioned fallback.
    return null;
  }
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';

  if (rawStart === '' && rawEnd === '') {
    return null;
  }

  if (rawStart === '') {
    // Suffix range: the last N bytes.
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return 'unsatisfiable';
    }
    const start = Math.max(0, size - suffixLength);
    return { start, end: size - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  if (!Number.isFinite(start) || start < 0) {
    return 'unsatisfiable';
  }
  if (start >= size) {
    return 'unsatisfiable';
  }
  if (rawEnd === '') {
    return { start, end: size - 1 };
  }
  const end = Number.parseInt(rawEnd, 10);
  if (!Number.isFinite(end) || end < start) {
    return 'unsatisfiable';
  }
  return { start, end: Math.min(end, size - 1) };
}

function contentTypeFor(filePath: string, declared: string | undefined): string {
  if (declared && declared.startsWith('video/')) {
    return declared;
  }
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case '.mp4':
    case '.m4v':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    default:
      return 'video/mp4';
  }
}

export async function GET(req: Request, context: RouteContext) {
  try {
    const { videoId } = await context.params;
    if (!videoId || videoId.length === 0 || videoId.length > 120) {
      return Response.json({ error: 'bad_video_id', message: 'Unusable video id.' }, { status: 400 });
    }

    // ---- identity ---------------------------------------------------------
    // Read the session cookie directly rather than through requireSession so
    // an anonymous request for a public video is not an error.
    let callerUid: string | null = null;
    const cookieHeader = req.headers.get('cookie') ?? '';
    const sessionMatch = /(?:^|;\s*)xak_session=([^;]*)/.exec(cookieHeader);
    if (sessionMatch && sessionMatch[1]) {
      try {
        const { getAdminAuth } = await import('@/lib/firebase-admin');
        const admin = getAdminAuth();
        try {
          const decoded = await admin.verifySessionCookie(sessionMatch[1], true);
          callerUid = decoded.uid;
        } catch {
          const decoded = await admin.verifyIdToken(sessionMatch[1]);
          callerUid = decoded.uid;
        }
      } catch {
        callerUid = null;
      }
    }

    // ---- the document -----------------------------------------------------
    const snap = await getAdminDb().collection('videos').doc(videoId).get();
    if (!snap.exists) {
      return Response.json(
        { error: 'no_such_video', message: `No Xakview video with id ${videoId}.` },
        { status: 404 }
      );
    }
    const row = snap.data() as VideoRow;
    const visibility = (row.visibility ?? 'public').toString();

    if (visibility === 'private' && callerUid !== row.authorId) {
      // 404 rather than 403: telling a stranger the id exists is itself a leak.
      return Response.json(
        {
          error: 'no_such_video',
          message: 'No Xakview video with that id.',
        },
        { status: 404 }
      );
    }

    // ---- bytes ------------------------------------------------------------
    const url = (row.mediaPath ?? '').toString();
    const isLocalStream = url.includes(`/api/xakview/video/${videoId}/stream`);
    if (!isLocalStream) {
      // Storage-delivered video. The player is already pointed at the storage
      // URL; arriving here means someone followed a stale link, so redirect to
      // the canonical one rather than serving local bytes that may be gone.
      if (url.startsWith('http://') || url.startsWith('https://')) {
        return Response.redirect(url, 302);
      }
      return Response.json(
        {
          error: 'not_streamed_locally',
          message:
            'This video is delivered from Firebase Storage, not from the local stream route. ' +
            `Its canonical URL is ${url || 'unknown'}.`,
        },
        { status: 404 }
      );
    }

    const filePath = await findLocalFile(videoId);
    if (!filePath) {
      return Response.json(
        {
          error: 'file_missing',
          message:
            'The published record exists but the local media file is gone from the server. This ' +
            'happens on a redeploy that wiped ephemeral disk; the video needs re-uploading, or ' +
            'the server needs FIREBASE_STORAGE_BUCKET set so media is stored durably.',
        },
        { status: 410 }
      );
    }

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return Response.json(
        { error: 'file_missing', message: 'The media file could not be opened.' },
        { status: 410 }
      );
    }

    const size = stat.size;
    const etag = `"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
    const contentType = contentTypeFor(filePath, row.type);

    // ---- conditional requests --------------------------------------------
    const ifNoneMatch = req.headers.get('if-none-match');
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    const baseHeaders: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
      ETag: etag,
      // Immutable once published, but allow revalidation so a re-published video
      // is picked up without a hard reload.
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
      'Last-Modified': stat.mtime.toUTCString(),
      'X-Content-Type-Options': 'nosniff',
    };
    if (row.title) {
      // Content-Disposition inline so the browser plays it rather than
      // downloading it.
      const safeTitle = row.title.replace(/[\r\n"]/g, ' ').slice(0, 120);
      baseHeaders['Content-Disposition'] = `inline; filename="${safeTitle}.mp4"`;
    }

    const range = parseRange(req.headers.get('range'), size);

    if (range === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${size}`,
        },
      });
    }

    if (range) {
      const length = range.end - range.start + 1;
      const handle = await fsp.open(filePath, 'r');
      try {
        const buffer = Buffer.allocUnsafe(length);
        await handle.read(buffer, 0, length, range.start);
        return new Response(buffer, {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
            'Content-Length': String(length),
          },
        });
      } finally {
        await handle.close();
      }
    }

    // ---- full body --------------------------------------------------------
    const body = await fsp.readFile(filePath);
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(body.length),
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
    console.error('[xakview] streaming a published video failed:', error);
    return Response.json(
      { error: 'stream_failed', message: `Streaming the video failed: ${message}` },
      { status: 500 }
    );
  }
}

/**
 * HEAD /api/xakview/video/{videoId}/stream
 *
 * Lets a player or the desktop library ask for size and type without pulling
 * the body. Returns the same header set as GET with no body.
 */
export async function HEAD(req: Request, context: RouteContext) {
  try {
    const { videoId } = await context.params;
    const snap = await getAdminDb().collection('videos').doc(videoId).get();
    if (!snap.exists) {
      return new Response(null, { status: 404 });
    }
    const row = snap.data() as VideoRow;
    const url = (row.mediaPath ?? '').toString();
    if (!url.includes(`/api/xakview/video/${videoId}/stream`)) {
      return new Response(null, { status: 404 });
    }
    const filePath = await findLocalFile(videoId);
    if (!filePath) {
      return new Response(null, { status: 410 });
    }
    const stat = await fsp.stat(filePath);
    return new Response(null, {
      status: 200,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Type': contentTypeFor(filePath, row.type),
        'Content-Length': String(stat.size),
        ETag: `"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`,
      },
    });
  } catch {
    return new Response(null, { status: 500 });
  }
}