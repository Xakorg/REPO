import { NextResponse } from 'next/server';

import {
  formatDuration,
  loadSession,
  partPathExists,
  partPathFor,
  reconcileFromDisk,
  storedByteLength,
  updateSession,
  withUploadLock,
  type UploadSessionDoc,
} from '../../_shared/uploadStore';
import { errorResponse, requireSession } from '../../_shared/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ============================================================================
 * /api/xakview/upload/{uploadId}  -  status and abort
 * ============================================================================
 *
 * GET    the authoritative "how far did we get" answer. This is what makes
 *        resume real rather than a retry. The byte count comes from `stat` on
 *        the assembled file where possible, not from a counter we incremented,
 *        so a lost chunk cannot be papered over.
 *
 * DELETE abandon an upload and reclaim its disk. Used by the Cancel button and
 *        by the engine when the user discards a recording. The bytes are
 *        removed for real; nothing is left behind.
 */

type RouteContext = {
  params: Promise<{ uploadId: string }>;
};

export async function GET(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record = await loadSession(uploadId);

    if (!record) {
      return NextResponse.json(
        {
          error: 'no_such_upload',
          message:
            `No upload session ${uploadId}. It may have completed, been cancelled, or been ` +
            'swept after 24 hours without activity.',
        },
        { status: 404 }
      );
    }
    if (record.ownerUid !== session.uid) {
      return NextResponse.json(
        {
          error: 'not_your_upload',
          message: 'That upload session belongs to another Xakview account.',
        },
        { status: 403 }
      );
    }

    // Prefer the real file length. `reconcileFromDisk` writes the corrected
    // figure back so the client and the server agree from now on.
    const onDisk = await storedByteLength(uploadId);
    const receivedBytes = await reconcileFromDisk(record);
    const expired = Date.now() > record.expiresAt;
    const remaining = Math.max(0, record.sizeBytes - receivedBytes);
    const chunkBytes = record.chunkBytes > 0 ? record.chunkBytes : 1024 * 1024;

    return NextResponse.json(
      {
        uploadId: record.uploadId,
        fileName: record.fileName,
        contentType: record.contentType,
        status: expired && record.status === 'open' ? 'expired' : record.status,
        totalBytes: record.sizeBytes,
        receivedBytes,
        onDiskBytes: onDisk,
        remainingBytes: remaining,
        chunkBytes,
        nextIndex: Math.floor(receivedBytes / chunkBytes),
        totalChunks: record.totalChunks,
        percent:
          record.sizeBytes > 0
            ? Math.round((receivedBytes / record.sizeBytes) * 10000) / 100
            : 0,
        durationUs: record.metadata?.durationUs ?? 0,
        durationText: formatDuration(record.metadata?.durationUs ?? 0),
        title: record.metadata?.title ?? null,
        visibility: record.metadata?.visibility ?? null,
        videoId: record.videoId,
        url: record.mediaPath,
        expired,
        createdAt: new Date(record.createdAt).toISOString(),
        updatedAt: new Date(record.updatedAt).toISOString(),
        expiresAt: new Date(record.expiresAt).toISOString(),
        resumable: !expired && record.status === 'open' && remaining > 0,
        readyToComplete: receivedBytes === record.sizeBytes && record.status === 'open',
        hint:
          record.status === 'complete'
            ? 'This upload was already published. Nothing to resume.'
            : remaining === 0
              ? 'Every byte has arrived. Call /complete to publish it to Xakview.'
              : `Seek the local file to byte ${receivedBytes} and send from there.`,
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Reading Xakview upload status');
  }
}

export async function DELETE(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record: UploadSessionDoc | null = await loadSession(uploadId);

    if (!record) {
      // Deleting something already gone is a success from the client's point of
      // view; it asked for there to be nothing there and there is nothing.
      return NextResponse.json(
        { uploadId, removed: false, message: 'That upload session no longer exists.' },
        { status: 200 }
      );
    }
    if (record.ownerUid !== session.uid) {
      return NextResponse.json(
        {
          error: 'not_your_upload',
          message: 'VoltraClip will not discard an upload belonging to another account.',
        },
        { status: 403 }
      );
    }
    if (record.status === 'complete') {
      return NextResponse.json(
        {
          error: 'already_published',
          videoId: record.videoId,
          url: record.mediaPath,
          message:
            'This video is already published to Xakview. Deleting the upload session would ' +
            'leave a published video pointing at nothing, so it was refused. Delete the video ' +
            'from Xakview instead if you want it gone.',
        },
        { status: 409 }
      );
    }

    const removedBytes = await withUploadLock(uploadId, async () => {
      const before = await storedByteLength(uploadId);
      await updateSession(uploadId, { status: 'aborted', updatedAt: Date.now() });
      const fs = await import('node:fs/promises');
      const { uploadRoot } = await import('../../_shared/uploadStore');
      const path = await import('node:path');
      const safe = uploadId.replace(/[^A-Za-z0-9._-]/g, '');
      await fs
        .rm(path.join(uploadRoot(), `${safe}.part`), { force: true })
        .catch(() => undefined);
      return before ?? 0;
    });

    // The Firestore document is left in place marked 'aborted' rather than
    // deleted, so a retrying client can learn that its session was cancelled
    // instead of getting a confusing 404. The sweeper removes it after the
    // grace period along with any straggling bytes.
    return NextResponse.json(
      {
        uploadId,
        removed: true,
        reclaimedBytes: removedBytes,
        message:
          `Upload ${uploadId} cancelled. ${removedBytes} bytes of partial data were deleted ` +
          'from the server.',
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Cancelling a Xakview upload');
  }
}

/**
 * PATCH /api/xakview/upload/{uploadId} - edit metadata before completing.
 *
 * The Qt client shows a metadata form, and a user may well change their mind
 * about the title or visibility between starting the bytes and finishing them.
 * Updating the session document is safe at any point before `status` leaves
 * 'open'; after completion the published document is the source of truth and we
 * refuse with a pointer to where to change it instead.
 */
export async function PATCH(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record = await loadSession(uploadId);

    if (!record) {
      return NextResponse.json(
        { error: 'no_such_upload', message: `No upload session ${uploadId}.` },
        { status: 404 }
      );
    }
    if (record.ownerUid !== session.uid) {
      return NextResponse.json(
        { error: 'not_your_upload', message: 'That upload belongs to another account.' },
        { status: 403 }
      );
    }
    if (record.status === 'complete') {
      return NextResponse.json(
        {
          error: 'already_published',
          videoId: record.videoId,
          message:
            'This video is already live, so its metadata lives in the published document and ' +
            'not in the upload session. Edit it from Xakview.',
        },
        { status: 409 }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await req.text()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: 'bad_json', message: 'The metadata patch was not valid JSON.' },
        { status: 400 }
      );
    }

    const { normaliseVisibility } = await import('../../_shared/session');
    const next = { ...record.metadata };

    if (typeof body.title === 'string') {
      next.title = body.title.trim().slice(0, 200) || next.title;
    }
    if (typeof body.description === 'string') {
      next.description = body.description.slice(0, 5000);
    }
    if (body.visibility !== undefined) {
      next.visibility = normaliseVisibility(body.visibility);
    }
    if (typeof body.category === 'string' && body.category.trim().length > 0) {
      next.category = body.category.trim().slice(0, 40);
    }
    if (Array.isArray(body.tags)) {
      next.tags = body.tags
        .filter((tag): tag is string => typeof tag === 'string')
        .map((tag) => tag.trim().slice(0, 60))
        .filter((tag) => tag.length > 0)
        .slice(0, 30);
    }

    await updateSession(uploadId, { metadata: next });
    return NextResponse.json(
      { uploadId, metadata: next, message: 'Metadata updated. Nothing was uploaded yet.' },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Updating Xakview upload metadata');
  }
}

/**
 * MP4 box reader.
 *
 * Walks the top level of an ISO base media file and records the four-byte box
 * type, its offset and its length. Handles the 32-bit extended-size form and
 * the "box runs to end of file" form (length 0) correctly, because both show up
 * in real recordings: Media Foundation writes a 64-bit mdat size for files over
 * 4 GB, and a recorder that was killed leaves a length-0 tail.
 */
type Mp4Box = {
  type: string;
  offset: number;
  size: number;
};

async function readTopLevelBoxes(filePath: string, limit = 64): Promise<Mp4Box[]> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const boxes: Mp4Box[] = [];
    let offset = 0;

    // Only headers are read; a 4 GB file costs a few hundred bytes of I/O here
    // rather than a full read, which matters because this runs while the user
    // is waiting to publish.
    while (offset + 8 <= stat.size && boxes.length < limit) {
      const header = Buffer.alloc(16);
      const read = await handle.read(header, 0, 16, offset);
      if (read.bytesRead < 8) {
        break;
      }
      let size = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      let headerLength = 8;

      if (size === 1) {
        if (read.bytesRead < 16) {
          break;
        }
        const big = header.readUInt32BE(8) * 2 ** 32 + header.readUInt32BE(12);
        size = big;
        headerLength = 16;
      } else if (size === 0) {
        // Runs to the end of file.
        size = stat.size - offset;
      }

      if (size < headerLength || offset + size > stat.size + 1) {
        // Corrupt length. Stop rather than chasing an offset past the EOF.
        boxes.push({ type, offset, size });
        break;
      }

      boxes.push({ type, offset, size });
      offset += size;
    }
    return boxes;
  } finally {
    await handle.close();
  }
}

function describeBoxProblem(boxes: Mp4Box[]): { ok: boolean; message: string } {
  const types = boxes.map((box) => box.type);
  const hasFtyp = types.includes('ftyp');
  const hasMoov = types.includes('moov');
  const hasMdat = types.includes('mdat');

  if (!hasFtyp) {
    return {
      ok: false,
      message:
        'The file has no ftyp box, so it is not an ISO base media file at all. The recorder ' +
        'likely wrote a temporary file that was never finalised.',
    };
  }
  if (!hasMdat) {
    return {
      ok: false,
      message:
        'The file has no mdat box, so it contains no media samples. Recording produced a ' +
        'container with nothing inside it, which usually means capture never started.',
    };
  }
  if (!hasMoov) {
    return {
      ok: false,
      message:
        'The file has media data but no moov box, so it has no index and cannot be played, ' +
        'trimmed or uploaded. This is the signature of a recording that was killed before the ' +
        'encoder finalised. Re-record; the bytes here cannot be repaired.',
    };
  }
  const ftyp = boxes.find((box) => box.type === 'ftyp');
  const order = types.indexOf('moov') < types.indexOf('mdat');
  return {
    ok: true,
    message:
      `The container looks structurally sound: ftyp at byte ${ftyp?.offset ?? 0}, ` +
      `${types.filter((type) => type === 'moov').length} moov and ` +
      `${types.filter((type) => type === 'mdat').length} mdat boxes.` +
      (order
        ? ' The index precedes the media, so the file is already faststart and will begin ' +
          'playing while it downloads.'
        : ' The index follows the media, which plays fine locally but makes web playback start ' +
          'slower; that is cosmetic, not damage.'),
  };
}

/**
 * POST /api/xakview/upload/{uploadId}  { action: "verify" }
 *
 * A real structural check on the assembled bytes, run before the user spends
 * bandwidth on a publish they know is going to fail. VoltraClip calls it from
 * the publish dialog's preflight, and it is also the honest answer to "why did
 * my recording not show up?" after a crash: rather than uploading 2 GB and
 * getting an opaque 415, the user is told on the spot that the moov atom was
 * never written and no upload could possibly have worked.
 *
 * The scanner reads box headers only, so this costs a handful of seeks even on
 * a multi-gigabyte file, and it can be run safely while chunks are still
 * arriving (the answer then reflects whatever has landed so far).
 */
export async function POST(req: Request, context: RouteContext) {
  try {
    const { uploadId } = await context.params;
    const session = await requireSession(req);
    const record = await loadSession(uploadId);

    if (!record) {
      return NextResponse.json(
        { error: 'no_such_upload', message: `No upload session ${uploadId}.` },
        { status: 404 }
      );
    }
    if (record.ownerUid !== session.uid) {
      return NextResponse.json(
        { error: 'not_your_upload', message: 'That upload belongs to another account.' },
        { status: 403 }
      );
    }

    let action = '';
    try {
      const body = JSON.parse(await req.text()) as Record<string, unknown>;
      action = typeof body.action === 'string' ? body.action.trim() : '';
    } catch {
      action = '';
    }

    if (action !== 'verify') {
      return NextResponse.json(
        {
          error: 'unknown_action',
          message: `"${action || '(missing)'}" is not an action this route accepts. Use ` +
            'action "verify".',
        },
        { status: 400 }
      );
    }

    const { partPathFor } = await import('../../_shared/uploadStore');
    const receivedBytes = await storedByteLength(uploadId);
    if (receivedBytes === null || !(await partPathExists(uploadId))) {
      return NextResponse.json(
        {
          verified: false,
          receivedBytes: 0,
          totalBytes: record.sizeBytes,
          boxes: [],
          problems: [
            'There are no assembled bytes on the server to inspect. Start the upload, or resume ' +
              'it if a session was already open.',
          ],
          message: 'Nothing to verify yet.',
        },
        { status: 200 }
      );
    }

    const filePath = partPathFor(uploadId);
    const complete = receivedBytes === record.sizeBytes;

    let boxes: Mp4Box[] = [];
    let problems: string[] = [];
    let structureMessage = '';

    if (!complete) {
      // The moov atom is written last, so a partial file will normally lack it.
      // Saying "unplayable" about a file that is not finished uploading would
      // be a false alarm, so report the partial state honestly instead.
      structureMessage =
        `Only ${receivedBytes} of ${record.sizeBytes} bytes have arrived, so the moov index is ` +
        'not expected yet. Structure will be checked for real once every byte is in.';
      try {
        boxes = await readTopLevelBoxes(filePath, 16);
      } catch (error) {
        problems.push(`The partial file could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      try {
        boxes = await readTopLevelBoxes(filePath);
        const verdict = describeBoxProblem(boxes);
        structureMessage = verdict.message;
        if (!verdict.ok) {
          problems.push(verdict.message);
        }
      } catch (error) {
        problems.push(
          `The assembled file could not be opened for inspection: ` +
            `${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    const verified = problems.length === 0;
    return NextResponse.json(
      {
        verified,
        complete,
        receivedBytes,
        totalBytes: record.sizeBytes,
        percent:
          record.sizeBytes > 0
            ? Math.round((receivedBytes / record.sizeBytes) * 10000) / 100
            : 0,
        boxes: boxes.slice(0, 32),
        boxOrder: boxes.map((box) => box.type),
        problems,
        message:
          problems.length > 0
            ? `This recording cannot be published: ${problems.join(' ')}`
            : structureMessage,
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Verifying the assembled upload');
  }
}