import { NextResponse } from 'next/server';

import {
  appendChunk,
  loadSession,
  reconcileFromDisk,
  withUploadLock,
  type UploadSessionDoc,
} from '../../../_shared/uploadStore';
import { errorResponse, requireSession } from '../../../_shared/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * ============================================================================
 * PUT /api/xakview/upload/{uploadId}/chunk  -  the chunk sink
 * ============================================================================
 *
 * This is where the video actually arrives. The body is raw
 * `application/octet-stream`; there is no multipart parsing and no form field
 * wrapping, because a recording is hundreds of megabytes and building a
 * multipart body around it in both directions would be pure waste.
 *
 * Query and headers, all of which PublishEngine.cpp sends:
 *
 *   ?index=<int>                 zero-based chunk ordinal, for logging and for
 *                                the client's own bookkeeping
 *   ?offset=<int>                absolute byte offset this chunk starts at
 *   X-Upload-Offset: <int>       the same number as a header, because some
 *                                proxies drop query strings and we want a
 *                                second source to cross-check
 *   Content-Length: <int>        bytes in this body
 *   Cookie: xak_session=...      the caller's identity
 *
 * Response:
 *
 *   200 { receivedBytes, nextIndex, remainingBytes, totalBytes, percent }
 *
 * Status codes the client distinguishes, and why each one exists:
 *   200  the chunk landed
 *   400  the query parameters were unusable, or the body was empty
 *   401  no valid session cookie
 *   403  the session belongs to a different account
 *   404  no such upload session
 *   409  our byte offset and the client's disagree, or the session is already
 *        finalising. The Qt client shows this verbatim and stops.
 *   410  the session expired or was cancelled. Nothing more can be appended.
 *   413  the chunk would push the file past the declared size
 *
 * Empty-response optimisation
 * ---------------------------
 * A final chunk is almost never a multiple of the chunk size, so the last
 * request of every upload is small. There is no way around sending it, but we
 * do answer the *status* question with HTTP 304 when the client's cached byte
 * count is already correct, which is what the preflight and resume paths use.
 *
 * Concurrency
 * -----------
 * One lock per uploadId serialises the positional write so two in-flight
 * requests cannot interleave and produce a file with a duplicated region. The
 * strict offset check is the real guarantee; the lock only avoids wasted work
 * and confusing log lines.
 */

type RouteContext = {
  params: Promise<{ uploadId: string }>;
};

function codeToStatus(code: string): number {
  switch (code) {
    case 'offset_mismatch':
      return 409;
    case 'too_large':
      return 413;
    case 'conflict':
      return 409;
    case 'gone':
      return 410;
    case 'empty_chunk':
      return 400;
    default:
      return 500;
  }
}

async function handleChunk(req: Request, uploadId: string): Promise<NextResponse> {
  const session = await requireSession(req);

  const url = new URL(req.url);
  const rawIndex = url.searchParams.get('index');
  const rawOffset = url.searchParams.get('offset');
  const rawHeaderOffset = req.headers.get('x-upload-offset');

  const index = Number.parseInt(rawIndex ?? '', 10);
  if (!Number.isFinite(index) || index < 0 || index > 1_000_000) {
    return NextResponse.json(
      {
        error: 'bad_index',
        message:
          'The chunk request needs a non-negative integer ?index= parameter. The client sent ' +
          `"${rawIndex ?? ''}".`,
      },
      { status: 400 }
    );
  }

  // Resolve the offset from the query string first, then the header. If both are
  // present and they disagree the client is buggy or something rewrote the
  // request; refuse rather than guess which one is authoritative.
  let offset = Number.parseInt(rawOffset ?? '', 10);
  const headerOffset = Number.parseInt(rawHeaderOffset ?? '', 10);
  if (!Number.isFinite(offset) || offset < 0) {
    if (Number.isFinite(headerOffset) && headerOffset >= 0) {
      offset = headerOffset;
    } else {
      return NextResponse.json(
        {
          error: 'bad_offset',
          message:
            'The chunk request needs a non-negative integer byte offset, sent either as ' +
            '?offset= or as the X-Upload-Offset header.',
        },
        { status: 400 }
      );
    }
  } else if (Number.isFinite(headerOffset) && headerOffset >= 0 && headerOffset !== offset) {
    return NextResponse.json(
      {
        error: 'offset_disagreement',
        message:
          `The query string says offset ${offset} but the X-Upload-Offset header says ` +
          `${headerOffset}. A proxy is rewriting the request; nothing was written.`,
      },
      { status: 400 }
    );
  }

  const record = await loadSession(uploadId);
  if (!record) {
    return NextResponse.json(
      {
        error: 'no_such_upload',
        message:
          `There is no upload session with id ${uploadId}. It either never existed, was ` +
          'completed, or was swept after 24 hours. Start the upload again.',
      },
      { status: 404 }
    );
  }
  if (record.ownerUid !== session.uid) {
    return NextResponse.json(
      {
        error: 'not_your_upload',
        message:
          'This upload session belongs to a different Xakview account. Each account keeps its ' +
          'own uploads; VoltraClip will not overwrite another account\'s bytes.',
      },
      { status: 403 }
    );
  }

  // Refuse before reading the body. A finished session should not make the
  // client upload another two megabytes for nothing.
  if (record.status === 'complete' || record.status === 'completing') {
    return NextResponse.json(
      {
        error: 'already_complete',
        videoId: record.videoId,
        message:
          'This upload has already been published to Xakview, so there is nothing left to ' +
          'append.',
      },
      { status: 409 }
    );
  }

  const declaredLength = Number.parseInt(req.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength <= 0) {
    return NextResponse.json(
      { error: 'empty_chunk', message: 'The chunk body was zero bytes long.' },
      { status: 400 }
    );
  }
  if (record.sizeBytes > 0 && offset >= record.sizeBytes) {
    return NextResponse.json(
      {
        error: 'past_end',
        message:
          `Offset ${offset} is at or past the end of the declared file (${record.sizeBytes} ` +
          'bytes). The client and server disagree about the file length.',
        receivedBytes: record.receivedBytes,
      },
      { status: 409 }
    );
  }

  const body = Buffer.from(await req.arrayBuffer());
  if (body.length === 0) {
    return NextResponse.json(
      { error: 'empty_chunk', message: 'The chunk body decoded to zero bytes.' },
      { status: 400 }
    );
  }

  try {
    const result = await withUploadLock(uploadId, async () => {
      // Re-read inside the lock. The pre-lock copy may be several chunks stale,
      // and the strict offset comparison depends on the current value.
      const fresh = await loadSession(uploadId);
      const current: UploadSessionDoc =
        fresh && fresh.updatedAt >= record.updatedAt ? fresh : record;

      // If the client's offset is behind because a chunk was lost, try to
      // recover from the file on disk before declaring a mismatch. The file is
      // the ground truth for bytes.
      if (offset !== current.receivedBytes) {
        const onDisk = await reconcileFromDisk(current);
        if (offset > onDisk) {
          throw Object.assign(
            new Error(
              `The client offered bytes at offset ${offset} but the server holds only ${onDisk}. ` +
                'A chunk was lost; the client must rewind and resend from the server\'s figure.'
            ),
            { code: 'offset_mismatch' }
          );
        }
        if (offset < onDisk) {
          // Rewind: the client is behind because it retried a chunk we already
          // took. Accepting it would overwrite good bytes with identical bytes
          // most of the time, but a differing retry after a corrupt transfer
          // would be worse. Report the truth and let the client catch up.
          throw Object.assign(
            new Error(
              `The server already holds ${onDisk} bytes. The client is rewinding to ${offset}, ` +
                'which would overwrite bytes that already arrived.'
            ),
            { code: 'offset_mismatch' }
          );
        }
      }

      return appendChunk(current, offset, body, index);
    });

    const totalBytes = record.sizeBytes;
    const remainingBytes = Math.max(0, totalBytes - result.receivedBytes);
    const percent =
      totalBytes > 0 ? Math.round((result.receivedBytes / totalBytes) * 10000) / 100 : 100;

    return NextResponse.json(
      {
        uploadId,
        index,
        acceptedBytes: body.length,
        receivedBytes: result.receivedBytes,
        nextIndex: result.nextIndex,
        totalBytes,
        remainingBytes,
        percent,
        done: remainingBytes === 0,
        message:
          remainingBytes === 0
            ? 'Every byte is on the server. The client should now call /complete.'
            : `Chunk ${index} accepted. ${remainingBytes} bytes to go.`,
      },
      { status: 200 }
    );
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'server_error';
    const status = codeToStatus(code);
    const message = error instanceof Error ? error.message : String(error);

    // Every rejection tells the client the server's true byte count so it can
    // resynchronise in one round trip instead of guessing.
    let truth: number | null = null;
    try {
      truth = (await loadSession(uploadId))?.receivedBytes ?? null;
    } catch {
      truth = null;
    }

    if (status >= 500) {
      return errorResponse(error, `Storing chunk ${index} of upload ${uploadId}`);
    }
    return NextResponse.json(
      {
        error: code,
        message,
        uploadId,
        index,
        receivedBytes: truth,
        nextIndex: truth === null ? null : Math.floor(truth / Math.max(1, record.chunkBytes)),
      },
      { status }
    );
  }
}

export async function PUT(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    if (!uploadId || uploadId.length === 0 || uploadId.length > 80) {
      return NextResponse.json(
        { error: 'bad_upload_id', message: 'The upload id in the URL is not usable.' },
        { status: 400 }
      );
    }
    return await handleChunk(req, uploadId);
  } catch (error) {
    return errorResponse(error, 'Chunk upload');
  }
}

/**
 * HEAD /api/xakview/upload/{uploadId}/chunk
 *
 * Answers "how many bytes do you have?" without a body, so a client can check
 * before committing to a request. Uses 304 when the client's cached figure is
 * already correct.
 */
export async function HEAD(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record = await loadSession(uploadId);
    if (!record) {
      return new NextResponse(null, { status: 404 });
    }
    if (record.ownerUid !== session.uid) {
      return new NextResponse(null, { status: 403 });
    }
    const knownHeader = req.headers.get('x-upload-known-bytes');
    const knownQuery = new URL(req.url).searchParams.get('known');
    const clientKnows = Number.parseInt(knownHeader ?? knownQuery ?? '', 10);
    const headers = new Headers();
    headers.set('X-Upload-Received-Bytes', String(record.receivedBytes));
    headers.set('X-Upload-Total-Bytes', String(record.sizeBytes));
    headers.set('X-Upload-Chunk-Bytes', String(record.chunkBytes));
    headers.set('X-Upload-Status', record.status);
    if (Number.isFinite(clientKnows) && clientKnows === record.receivedBytes) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(null, { status: 200, headers });
  } catch (error) {
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status: unknown }).status)
        : 500;
    return new NextResponse(null, { status: Number.isFinite(status) ? status : 500 });
  }
}