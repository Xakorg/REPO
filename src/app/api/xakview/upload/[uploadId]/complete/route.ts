import { NextResponse } from 'next/server';

import {
  formatDuration,
  loadSession,
  publishSession,
  reconcileFromDisk,
  storedByteLength,
  updateSession,
  withUploadLock,
} from '../../../_shared/uploadStore';
import { errorResponse, requireSession } from '../../../_shared/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * ============================================================================
 * POST /api/xakview/upload/{uploadId}/complete
 * ============================================================================
 *
 * The commit step. PublishEngine.cpp calls this once every byte has been sent:
 *
 *   { totalBytes: number, chunkCount: number }
 *
 * and expects:
 *
 *   { url: string, message: string, videoId, storagePath, thumbnailPath,
 *     mediaDelivery, durationUs, sha256 }
 *
 * What happens, in order, and each step can refuse:
 *
 *   1. Identity and ownership. A session belongs to exactly one account.
 *   2. Byte count. We stat the assembled file and compare against both what
 *      the client declared now and what it declared when the session opened.
 *      A mismatch is 409 and the partial stays on disk, because the fix is to
 *      resume, not to restart.
 *   3. Container sanity. The file must start with an ISO base media `ftyp` box.
 *      This is the single most valuable check in the whole flow: it turns a
 *      recorder that died mid-write into an immediate, explicable error instead
 *      of a broken row in the `videos` collection that the web player chokes on.
 *   4. Publish bytes to Firebase Storage at `xakview/<uid>/<videoId>/<name>`,
 *      falling back to the local Range-capable stream route when no bucket is
 *      configured.
 *   5. Write the thumbnail, if the recorder sent a poster frame.
 *   6. Write the `videos` document, in the exact field shape the web player
 *      reads: title, description, author, authorId, authorPhoto, category, url,
 *      storagePath, size, type, length, views, likes, isLive, thumbnail, tags,
 *      visibility, timestamp, source, sha256, probe.
 *   7. Delete the partial from disk.
 *
 * Idempotency
 * -----------
 * A retried completion must not create a second video. The session records
 * `videoId` the moment publishing starts, so a retry after a timeout returns
 * the same document rather than duplicating it. Two concurrent completions are
 * serialised by the per-upload lock, and the second one sees status 'complete'.
 *
 * Idempotency key
 * ---------------
 * If the client sends `Idempotency-Key`, we record it on the session and refuse
 * a completion that reuses a different session's key. That closes the race
 * where a user clicks Publish twice on two machines.
 */

type RouteContext = {
  params: Promise<{ uploadId: string }>;
};

function codeToStatus(code: string): number {
  switch (code) {
    case 'size_mismatch':
      return 409;
    case 'conflict':
      return 409;
    case 'gone':
      return 410;
    case 'not_mp4':
      return 415;
    default:
      return 500;
  }
}

export async function POST(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);

    const record = await loadSession(uploadId);
    if (!record) {
      return NextResponse.json(
        {
          error: 'no_such_upload',
          message:
            `No upload session ${uploadId}. If the client saw a timeout it may still be ` +
            'publishing; retry in a few seconds before starting over.',
        },
        { status: 404 }
      );
    }
    if (record.ownerUid !== session.uid) {
      return NextResponse.json(
        {
          error: 'not_your_upload',
          message: 'That upload session belongs to a different Xakview account.',
        },
        { status: 403 }
      );
    }

    // ---- idempotent retry ------------------------------------------------
    if (record.status === 'complete' && record.videoId) {
      return NextResponse.json(
        {
          url: record.mediaPath ?? '',
          videoId: record.videoId,
          storagePath: null,
          thumbnailPath: null,
          mediaDelivery: record.mediaDelivery ?? 'unknown',
          durationUs: record.metadata?.durationUs ?? 0,
          alreadyPublished: true,
          message:
            'This upload was already published. The existing Xakview video was returned ' +
            'rather than creating a duplicate.',
        },
        { status: 200 }
      );
    }

    // ---- optional idempotency key ---------------------------------------
    const idempotencyKey = req.headers.get('idempotency-key');
    if (idempotencyKey && idempotencyKey.trim().length > 0) {
      const previous = (record.metadata?.provenance ?? {}) as Record<string, unknown>;
      const storedKey = typeof previous.idempotencyKey === 'string' ? previous.idempotencyKey : null;
      if (storedKey && storedKey !== idempotencyKey.trim()) {
        return NextResponse.json(
          {
            error: 'idempotency_conflict',
            message:
              'This upload session was already being completed with a different idempotency ' +
              'key, which means two clients are publishing the same recording. One of them ' +
              'will win; check Xakview before retrying.',
          },
          { status: 409 }
        );
      }
      if (!storedKey) {
        await updateSession(uploadId, {
          metadata: {
            ...record.metadata,
            provenance: { ...record.metadata?.provenance, idempotencyKey: idempotencyKey.trim() },
          },
        });
      }
    }

    // ---- declared totals ------------------------------------------------
    let declaredTotal: number | null = null;
    let declaredChunks: number | null = null;
    try {
      const text = await req.text();
      if (text.trim().length > 0) {
        const body = JSON.parse(text) as Record<string, unknown>;
        if (Number.isFinite(Number(body.totalBytes))) {
          declaredTotal = Number(body.totalBytes);
        }
        if (Number.isFinite(Number(body.chunkCount))) {
          declaredChunks = Number(body.chunkCount);
        }
      }
    } catch {
      // A missing or unparseable body is not fatal: the session document
      // already holds the authoritative numbers. The client sends them as a
      // convenience so a mismatch can be reported precisely.
    }

    const onDisk = await storedByteLength(uploadId);
    if (onDisk === null) {
      return NextResponse.json(
        {
          error: 'no_bytes',
          message:
            'The server has no assembled file for this upload. Every chunk was lost, so start ' +
            'the upload again.',
        },
        { status: 410 }
      );
    }

    const receivedBytes = await reconcileFromDisk(record);

    if (declaredTotal !== null && declaredTotal !== record.sizeBytes) {
      return NextResponse.json(
        {
          error: 'size_disagreement',
          message:
            `The session was opened for ${record.sizeBytes} bytes but the client now declares ` +
            `${declaredTotal}. Nothing was published.`,
          receivedBytes,
          totalBytes: record.sizeBytes,
        },
        { status: 409 }
      );
    }

    if (receivedBytes !== record.sizeBytes) {
      const short = record.sizeBytes - receivedBytes;
      return NextResponse.json(
        {
          error: 'size_mismatch',
          message:
            `${short} bytes are still missing (${receivedBytes} of ${record.sizeBytes} on the ` +
            'server). The partial upload is untouched, so resume it from byte ' +
            `${receivedBytes} rather than starting again.`,
          receivedBytes,
          totalBytes: record.sizeBytes,
          remainingBytes: short,
          chunkBytes: record.chunkBytes,
          nextIndex: Math.floor(receivedBytes / Math.max(1, record.chunkBytes)),
        },
        { status: 409 }
      );
    }

    if (declaredChunks !== null && declaredChunks !== record.totalChunks) {
      // Informational only. Chunk count is a client-side convenience; the byte
      // count is the thing that matters, and it agrees. We log the discrepancy
      // so a genuinely wrong chunk size in the client is visible in the logs
      // rather than silently producing a differently-chunked upload.
      console.warn(
        `[xakview] upload ${uploadId} declared ${declaredChunks} chunks, session recorded ` +
          `${record.totalChunks} (chunkBytes=${record.chunkBytes})`
      );
    }

    // ---- publish --------------------------------------------------------
    const result = await withUploadLock(uploadId, async () => {
      const fresh = await loadSession(uploadId);
      const current = fresh ?? record;
      if (current.status === 'complete' && current.videoId) {
        return {
          alreadyPublished: true as const,
          videoId: current.videoId,
          url: current.mediaPath ?? '',
        };
      }
      return { alreadyPublished: false as const, result: await publishSession(current) };
    });

    if ('alreadyPublished' in result) {
      return NextResponse.json(
        {
          url: result.url,
          videoId: result.videoId,
          alreadyPublished: true,
          message: 'Another request finished this upload first; the existing video was returned.',
        },
        { status: 200 }
      );
    }

    const published = result.result;
    return NextResponse.json(
      {
        url: published.url,
        videoId: published.videoId,
        storagePath: published.storagePath,
        thumbnailPath: published.thumbnailPath,
        mediaDelivery: published.mediaDelivery,
        durationUs: published.durationUs,
        durationText: formatDuration(published.durationUs),
        visibility: record.metadata?.visibility ?? 'private',
        title: record.metadata?.title ?? null,
        alreadyPublished: false,
        message: published.message,
      },
      { status: 201 }
    );
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'server_error';
    const status = codeToStatus(code);
    const message = error instanceof Error ? error.message : String(error);

    if (status >= 500) {
      return errorResponse(error, `Completing Xakview upload ${uploadId}`);
    }

    // Release the 'completing' state so the user can retry after a refusal.
    // Leaving it stuck would mean a single bad finalisation bricked the upload.
    await loadSession(uploadId)
      .then((current) => {
        if (current && current.status === 'completing') {
          return updateSession(uploadId, { status: 'open' });
        }
        return undefined;
      })
      .catch(() => undefined);

    return NextResponse.json(
      { error: code, message },
      { status }
    );
  }
}

/**
 * GET /api/xakview/upload/{uploadId}/complete
 *
 * Polling endpoint for the client after an ambiguous failure. If the client's
 * POST timed out on a network that actually delivered the request, this tells
 * it whether the video exists and where it is, instead of leaving the user
 * guessing whether to publish again.
 */
export async function GET(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record = await loadSession(uploadId);
    if (!record || record.ownerUid !== session.uid) {
      return NextResponse.json(
        { error: 'no_such_upload', message: `No upload session ${uploadId}.` },
        { status: 404 }
      );
    }
    return NextResponse.json(
      {
        uploadId,
        status: record.status,
        videoId: record.videoId,
        url: record.mediaPath,
        mediaDelivery: record.mediaDelivery,
        receivedBytes: record.receivedBytes,
        totalBytes: record.sizeBytes,
        published: record.status === 'complete' && record.videoId !== null,
        message:
          record.status === 'complete'
            ? 'Published. The video is on Xakview.'
            : record.status === 'completing'
              ? 'Still publishing. Poll again in a moment.'
              : 'Not published yet.',
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Checking Xakview upload completion');
  }
}