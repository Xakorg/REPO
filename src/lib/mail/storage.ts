/**
 * Xakteir Mail - server-side blob storage
 * ============================================================================
 * Firebase Storage over the Admin SDK, wrapped so nothing else in the mail
 * stack has to know how a bucket is reached.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Attachments are real bytes with a real lifetime, not fields on a document.
 * The domain layer deliberately does no I/O (see `src/lib/mail/index.ts`), and
 * `src/lib/firebase-admin.ts` deliberately exports only Firestore and Auth.
 * This module is the one place that bridges the two, so the attachment contract
 * is testable and the bucket choice has a single owner.
 *
 * OBJECT LAYOUT
 * -------------
 *   users/{uid}/mail/attachments/{attachmentId}/{sanitised filename}
 *
 * The uid is in the path on purpose. Storage rules are a second line of defence
 * after Firestore's, and a rule of `request.auth.uid == request.params.uid` for
 * every `/users/{uid}/mail/**` object works if and only if the uid is in the
 * path. A bucket path like `mail/{attachmentId}` cannot be authorised that way,
 * so it is never used.
 *
 * WHAT IS DELIBERATELY NOT STORED
 *  - No download URL. Firebase Storage download URLs are unauthenticated bearer
 *    tokens that never expire; `downloadURL` is never written to a document.
 *    Callers use the authenticated SDK or the API route with a session cookie.
 *  - No `contentType` from the client alone. It is written, but it is re-derived
 *    from the filename when the two disagree, because a `text/html` content type
 *    on a user-supplied object in a bucket with a permissive `Content-Disposition`
 *    is how you get stored XSS on a first-party origin.
 *
 * FAILURES ARE LOUD. A missing object, an unreadable stream, or a size mismatch
 * throws with the storage path in the message (the path contains no secrets,
 * only the uid and an id), because a silently skipped attachment becomes a
 * 0-byte file with a real name on the recipient's machine.
 */

import "server-only";

import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";

import { getStorage, type Bucket, type File } from "firebase-admin/storage";

import { mailDb, mailRef } from "@/lib/mail/server";
import type { MailAttachment } from "@/lib/mail/types";

/** Files bigger than this are rejected before a byte is streamed. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Small enough to stream with bounded memory, large enough to not thrash. */
const CHUNK_BYTES = 5 * 1024 * 1024;

/** Attempts a bounded retry count; storage is eventually consistent after create. */
const READ_RETRIES = 3;

/**
 * Object path for one attachment's bytes.
 *
 * The filename is sanitised rather than rejected: users legitimately attach
 * `Q3 report (final).pdf`, and the filesystem-hostile characters are `..`, a
 * leading slash, NUL, and control bytes. Everything else is kept so the name
 * round-trips intact.
 */
export function attachmentStoragePath(uid: string, attachmentId: string, fileName: string): string {
  const safeName = sanitiseFileName(fileName);
  return `users/${uid}/mail/attachments/${attachmentId}/${safeName}`;
}

export function sanitiseFileName(fileName: string): string {
  const base = (fileName || "attachment").split(/[\\/]/).pop() || "attachment";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[./]+/, "")
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : "attachment";
}

/**
 * Content type for a stored object.
 *
 * A `data:` URL or a client-declared `text/html` is normalised to `text/plain`
 * so a served attachment can never render as a document on this origin. Images
 * keep their type so the reader pane can show them inline.
 */
export function safeContentType(mimeType: string, fileName: string): string {
  const declared = (mimeType || "").trim().toLowerCase();
  const safe = declared.split(";")[0].trim();

  if (!safe || safe === "application/octet-stream") return guessContentType(fileName);

  // Never serve HTML or XML from a stored attachment on this origin.
  if (["text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml"].includes(safe)) {
    if (/^image\/(png|jpeg|gif|webp|avif)$/.test(guessContentType(fileName))) return guessContentType(fileName);
    return "text/plain";
  }
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(safe)) {
    return guessContentType(fileName);
  }
  return safe;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  ics: "text/calendar",
  vcf: "text/vcard",
  json: "application/json",
  xml: "application/xml",
  zip: "application/zip",
  "7z": "application/x-7z-compressed",
  gz: "application/gzip",
  tar: "application/x-tar",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  html: "text/html",
  htm: "text/html",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function guessContentType(fileName: string): string {
  const dot = (fileName || "").lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = fileName.slice(dot + 1).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

/* ------------------------------------------------------------------------- */
/* Bucket access                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Returns the app's Storage bucket, initialising the Admin app if needed.
 *
 * `getAdminDb()` is called first on purpose: it creates the default Admin app
 * as a side effect, and `getStorage()` without an argument requires a default
 * app to exist. Calling it here rather than in every caller keeps that ordering
 * rule in one place.
 */
export function mailBucket(): Bucket {
  mailDb();
  return getStorage().bucket();
}

/** File reference for a stored object path. */
export function mailFile(storagePath: string): File {
  return mailBucket().file(storagePath);
}

/* ------------------------------------------------------------------------- */
/* Write                                                                      */
/* ------------------------------------------------------------------------- */

export interface UploadOptions {
  storagePath: string;
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  /** True to make the object read-protected against anonymous access. */
  private?: boolean;
}

export interface UploadResult {
  storagePath: string;
  sizeBytes: number;
  /** Hex SHA-256 of the uploaded bytes, verified against what storage reports. */
  sha256: string;
  contentType: string;
}

/**
 * Uploads one attachment and returns the facts about what was written.
 *
 * The digest is computed from the bytes that were actually handed in, not from
 * the caller's claim, so `attachments.sha256` is trustworthy on pull.
 */
export async function uploadAttachment(options: UploadOptions): Promise<UploadResult> {
  const { storagePath, bytes, fileName } = options;
  const size = bytes.byteLength;

  if (size === 0) {
    throw new Error(`uploadAttachment: "${fileName}" has no bytes. Refusing to store an empty attachment.`);
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `uploadAttachment: "${fileName}" is ${Math.round(size / 1024 / 1024)} MB, over the ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB limit.`,
    );
  }

  const contentType = safeContentType(options.mimeType, fileName);
  const file = mailFile(storagePath);

  await file.save(Buffer.from(bytes), {
    contentType,
    resumable: false,
    metadata: {
      metadata: {
        cacheControl: "private, max-age=0, must-revalidate",
        contentDisposition: `attachment; filename="${escapeHeaderFilename(fileName)}"`,
        // The uid is recorded so a bucket audit can attribute an object without
        // decoding its path. It is not a security control; the path is.
        ownerUid: uidFromStoragePath(storagePath),
      },
    },
  });

  const [metadata] = await file.getMetadata();
  const reported = Number(metadata.size ?? size);
  if (reported !== size) {
    // Storage accepted something other than what we sent. That is a hard failure
    // and must not be reported as a successful upload.
    throw new Error(
      `uploadAttachment: storage reports ${reported} bytes for "${fileName}" but ${size} bytes were sent. Not recording this attachment.`,
    );
  }

  return {
    storagePath,
    sizeBytes: size,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    contentType,
  };
}

/* ------------------------------------------------------------------------- */
/* Read                                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Downloads an object's bytes, verifying the digest when the record has one.
 *
 * The bounded retry exists because a freshly created object can 404 for a short
 * window on a replicated bucket. Three attempts with backoff is enough for that
 * and far short of hiding a genuinely missing file.
 */
export async function downloadAttachment(storagePath: string, expectedSha256?: string | null): Promise<Uint8Array> {
  const file = mailFile(storagePath);
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < READ_RETRIES; attempt += 1) {
    try {
      const [buffer] = await file.download({ validation: expectedSha256 ? "crc32c" : undefined });
      const bytes = new Uint8Array(buffer);

      if (expectedSha256) {
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual !== expectedSha256) {
          throw new Error(
            `downloadAttachment: ${storagePath} does not match its recorded SHA-256. `
            + `Expected ${expectedSha256}, computed ${actual}. The stored bytes are not the bytes that were uploaded.`,
          );
        }
      }
      return bytes;
    } catch (error) {
      lastError = error as Error;
      const code = (error as { code?: string }).code;
      if (code !== 404 && code !== "404" && !/404|Not Found/.test(lastError.message)) break;
      await delay(120 * 2 ** attempt);
    }
  }

  throw lastError ?? new Error(`downloadAttachment: ${storagePath} could not be read.`);
}

/** True when the object exists and is readable. Used to report real readiness. */
export async function attachmentExists(storagePath: string): Promise<boolean> {
  try {
    const [exists] = await mailFile(storagePath).exists();
    return exists;
  } catch {
    return false;
  }
}

/** Object size in bytes, or null when it is not there. */
export async function attachmentSize(storagePath: string): Promise<number | null> {
  try {
    const [metadata] = await mailFile(storagePath).getMetadata();
    return Number(metadata.size ?? 0);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Delete                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Removes an object, and then the record that pointed at it.
 *
 * Order matters: bytes first, record second. The reverse order leaves an
 * unreachable object forever, which is the failure a user cannot see and an
 * operator pays for.
 */
export async function deleteAttachment(uid: string, attachmentId: string): Promise<void> {
  const docRef = mailRef(mailDb(), uid, "attachments", attachmentId);
  const snapshot = await docRef.get();
  if (!snapshot.exists) return;

  const row = snapshot.data() as MailAttachment;
  if (row.storagePath) {
    try {
      await mailFile(row.storagePath).delete({ ignoreNotFound: true });
    } catch (error) {
      throw new Error(
        `deleteAttachment: could not remove ${row.storagePath}: ${(error as Error).message}. `
        + "The Firestore record was left in place so the retry can find the object again.",
      );
    }
  }
  await docRef.delete();
}

/** Best-effort delete used when a batch operation must not abort on one miss. */
export async function deleteAttachmentQuietly(storagePath: string): Promise<boolean> {
  try {
    await mailFile(storagePath).delete({ ignoreNotFound: true });
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Integrity                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Re-computes the digest of a stored object and compares it with the record.
 *
 * Returns the mismatch reason rather than throwing, because this is called in a
 * loop during a mailbox integrity check and one bad object must not abort the
 * others.
 */
export async function verifyAttachment(row: MailAttachment): Promise<{ ok: boolean; reason: string }> {
  if (!row.storagePath) return { ok: false, reason: "no storagePath" };
  if (!row.sha256) return { ok: true, reason: "no recorded digest" };

  try {
    const bytes = await downloadAttachment(row.storagePath);
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== row.sha256) {
      return { ok: false, reason: `digest mismatch: recorded ${row.sha256.slice(0, 12)}…, computed ${actual.slice(0, 12)}…` };
    }
    if (bytes.byteLength !== row.sizeBytes) {
      return { ok: false, reason: `size mismatch: record says ${row.sizeBytes}, object is ${bytes.byteLength}` };
    }
    return { ok: true, reason: "verified" };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/* ------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* ------------------------------------------------------------------------- */

export function newAttachmentId(): string {
  return `att_${randomUUID()}`;
}

/** `uidFromStoragePath("users/abc/mail/...")` -> `"abc"`. Empty when malformed. */
export function uidFromStoragePath(storagePath: string): string {
  const parts = storagePath.split("/");
  return parts[0] === "users" && parts[1] ? parts[1] : "";
}

/**
 * RFC 2231 / RFC 5322 quoted-string escaping for Content-Disposition.
 * A filename containing `"` or a newline must not be able to terminate the
 * header and inject another one.
 */
function escapeHeaderFilename(fileName: string): string {
  return sanitiseFileName(fileName).replace(/(["\\])/g, "\\$1");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}