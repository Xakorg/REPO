import { NextRequest, NextResponse } from "next/server";

import {
  attachmentStoragePath,
  newAttachmentId,
  uploadAttachment,
} from "@/lib/mail/storage";
import { mailDb, mailRef, requireMailSessionOrBearer, toRouteError } from "@/lib/mail/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * ATTACHMENT UPLOAD
 * ============================================================================
 * `POST /api/mail/attachments` — store one file and return its identity.
 *
 * WHY THIS ROUTE EXISTS
 * ---------------------
 * Attachments are the one part of mail that does not belong in Firestore. The
 * bytes live in Firebase Storage under `users/{uid}/mail/attachments/{id}/...`
 * and the Firestore `MailAttachment` row is metadata only. This route is the
 * single door for those bytes, so the object path, the digest and the storage
 * call all come from one place:
 *
 *   - the uid is taken from the authenticated session, never from the request,
 *     so a caller cannot place an object under another account's prefix;
 *   - the digest is computed by `uploadAttachment` from the bytes that were
 *     actually handed in, not from a caller-supplied hash;
 *   - the object path is built by `attachmentStoragePath`, so the Storage rule
 *     `request.auth.uid == request.params.uid` is always satisfiable.
 *
 * The read side is `GET /api/mail/attachments/[...path]/route.ts`.
 *
 * POST — `multipart/form-data`
 *   file        required  the bytes
 *   messageId?  optional  best-effort flag on the owning message row
 *   draftId?    optional  best-effort flag on the owning draft row
 * Responds with
 *   { ok, attachmentId, storagePath, sizeBytes, contentType, digestSha256 }
 */

export async function POST(req: NextRequest) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const form = await req.formData();
    const file = form.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "No file provided." }, { status: 400 });
    }

    const messageId = asOptionalString(form.get("messageId"));
    const draftId = asOptionalString(form.get("draftId"));

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 0) {
      return NextResponse.json({ error: "The uploaded file is empty." }, { status: 400 });
    }

    const fileName = file.name || "attachment";
    const mimeType = file.type || "application/octet-stream";
    const attachmentId = newAttachmentId();
    const storagePath = attachmentStoragePath(session.uid, attachmentId, fileName);

    const result = await uploadAttachment({
      storagePath,
      bytes,
      mimeType,
      fileName,
      private: true,
    });

    // Best-effort bookkeeping. A failed flag is not a failed upload: the bytes
    // are already durable, and the attachment row is written by the sync push.
    try {
      const db = mailDb();
      if (messageId) {
        await mailRef(db, session.uid, "messages", messageId).set(
          { hasAttachments: true, updatedAt: Date.now() },
          { merge: true },
        );
      }
      if (draftId) {
        await mailRef(db, session.uid, "drafts", draftId).set(
          { hasAttachments: true, updatedAt: Date.now() },
          { merge: true },
        );
      }
    } catch {
      // Intentionally swallowed: see the comment above.
    }

    return NextResponse.json({
      ok: true,
      attachmentId,
      storagePath: result.storagePath,
      sizeBytes: result.sizeBytes,
      contentType: result.contentType,
      digestSha256: result.sha256,
    });
  } catch (error) {
    const routeError = toRouteError(error, "POST /api/mail/attachments");
    return NextResponse.json(routeError.body, { status: routeError.status });
  }
}

/** A trimmed, non-empty form field, or null. Empty strings are not values. */
function asOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
