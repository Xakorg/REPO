/**
 * Xakteir Mail - decrypt envelope access
 * ============================================================================
 * `POST /api/mail/decrypt`  return the cipher fields of stored messages so the
 * desktop client can verify and decrypt them locally with a vault key.
 *
 * WHAT THIS ROUTE IS
 * ------------------
 * Xakteir Mail stores encrypted bodies as a WebCrypto envelope:
 *
 *   {
 *     iv:            base64 12-byte nonce (RFC 5288 section 3),
 *     ciphertext:    base64 AES-256-GCM output WITH the 16-byte tag appended,
 *                    so a reader splits the last 16 bytes off before verifying,
 *     plaintextHash: base64 SHA-256 of the UTF-8 plaintext, as a tamper check
 *                    that survives a wrong passphrase,
 *     keyId:         JWK thumbprint of the key that wrapped the body (a
 *                    reference, never the secret),
 *     algorithm:     "AES-256-GCM",
 *     version:       1
 *   }
 *
 * The GCM additional authenticated data is derived from the message's own
 * header block by `aadForMessage` (see `src/lib/mail/crypto.ts`). Editing a
 * message's subject, recipients or date after encryption invalidates the tag,
 * which is exactly the property that stops an attacker from re-addressing an
 * intercepted ciphertext.
 *
 * This route returns that envelope plus the header fields needed to rebuild
 * the AAD. Decryption itself happens on the *client*, because:
 *
 *   1. The AES-256 key lives in the shared vault (`users/{uid}/auth_accounts`)
 *      under purpose `mail-aes-key`, and can only be read by the one route
 *      that is allowed to return a secret.
 *   2. Splitting this route from the key route means no request that carries
 *      ciphertext ever touches a key, and no request that carries a key ever
 *      touches ciphertext. The two halves of the secret never meet on a wire
 *      or in a log line.
 *
 * WHAT THIS ROUTE IS NOT
 * ----------------------
 * - It is NOT a decryption endpoint. No plaintext is produced by the server.
 * - It does NOT return AES keys. The client fetches those separately from
 *   `GET /api/mail/vault/{credentialId}?purpose=mail-aes-key`.
 * - It does NOT read or modify any document outside `users/{session.uid}/mail`.
 *   The uid in the Firestore path *is* the authorisation boundary; there is no
 *   code path that can read another user's messages.
 *
 * A returned envelope is a capability the caller already holds: the ciphertext
 * is sitting in its own local cache. There is no secret disclosure in echoing
 * back cipher fields plus recipients, and the audit log records only ids.
 */

import { NextResponse } from "next/server";
import { mailDb, mailRef, rateLimit, requireMailSessionOrBearer, toRouteError } from "@/lib/mail/server";
import { aadForMessage } from "@/lib/mail/crypto";
import type { MailMessage } from "@/lib/mail/types";

/** Batch ceiling. A thread with more than this many encrypted bodies is a
 *  pathological case, and the client splits into chunks of at most this size. */
const MAX_BATCH = 50;

/** Longest document id we will even look up. A message id is a Firestore id;
 *  anything longer than this is an address, not an id. */
const MAX_ID_LENGTH = 1024;

/** Longest stored ciphertext a single message may carry. Bodies over 8 MiB are
 *  rejected per-message (the rest of the batch still decrypts) instead of
 *  taking the whole request down with them. */
const MAX_CIPHERTEXT_BYTES = 8 * 1024 * 1024;

/** Versions of the envelope this build understands. Anything else is refused
 *  per-message with an explicit reason rather than guessed at. */
const SUPPORTED_VERSIONS = new Set<number>([1]);

/** Per-user rate limit for decrypt envelopes. */
const DECRYPT_RATE_LIMIT = 20;
const DECRYPT_RATE_WINDOW_MS = 60_000;

/** A single envelope plus the AAD context. Ids only enter the audit log. */
interface DecryptEnvelope {
  id: string;
  found: boolean;
  encrypted: boolean;
  keyId?: string;
  iv?: string;
  ciphertext?: string;
  plaintextHash?: string;
  algorithm?: string;
  version?: number;
  /** Server-derived AAD. Built from the stored headers so the client and the
   *  encrypt path always agree byte for byte. */
  aad?: string;
  /** Public context, included so the client can label what it is decrypting
   *  and so a later re-derivation of the AAD does not need a second read. */
  subject?: string;
  sentAt?: number;
  /** Non-fatal per-message problems: not found, not encrypted, over the size
   *  ceiling, unknown envelope version. The rest of the batch still returns. */
  error?: string;
}

/** Reads and shape-checks the JSON body. `req.json()` rejects asynchronously,
 *  so this helper makes the failure an ordinary null return. */
async function readBody(req: Request): Promise<{ messageIds?: unknown } | null> {
  try {
    return (await req.json()) as { messageIds?: unknown };
  } catch {
    return null;
  }
}

/** Converts a stored Firestore message doc into a `DecryptEnvelope`.
 *
 *  The doc is read as a record rather than a `MailMessage` because the
 *  envelope's `plaintextHash`/`algorithm`/`version` are not part of the stored
 *  message type (they live on the client `CipherEnvelope`); only `ciphertext`,
 *  `iv` and `keyId` are persisted today. Every field is shape-checked before
 *  it is trusted. */
function envelopeFromDoc(id: string, doc: Record<string, unknown> | undefined): DecryptEnvelope {
  if (!doc) {
    return { id, found: false, encrypted: false, error: "Message not found." };
  }

  const asString = (value: unknown): string => (typeof value === "string" ? value : "");
  const ciphertext = asString(doc.ciphertext);
  const iv = asString(doc.iv);
  const keyId = asString(doc.keyId);
  const plaintextHash = asString(doc.plaintextHash);
  const algorithm = asString(doc.algorithm);
  const version = typeof doc.version === "number" ? doc.version : 1;

  if (doc.isEncrypted !== true || ciphertext.length === 0 || iv.length === 0) {
    return { id, found: true, encrypted: false };
  }

  if (ciphertext.length > MAX_CIPHERTEXT_BYTES) {
    return {
      id,
      found: true,
      encrypted: true,
      keyId,
      error: "Ciphertext exceeds the size ceiling; refusing to ship it again.",
    };
  }

  if (!SUPPORTED_VERSIONS.has(version)) {
    return {
      id,
      found: true,
      encrypted: true,
      keyId,
      algorithm,
      version,
      error: `Unsupported envelope version ${version}. Update the desktop client.`,
    };
  }

  // The AAD is derived here, at read time, from the very fields the encrypt
  // path bound. Deriving it on the wire instead of trusting a stored `aad`
  // field means an attacker who can edit the document cannot relax the binding
  // by rewriting the AAD string itself.
  let aad = "";
  try {
    aad = aadForMessage(doc as unknown as MailMessage);
  } catch {
    aad = "";
  }

  return {
    id,
    found: true,
    encrypted: true,
    keyId,
    iv,
    ciphertext,
    plaintextHash,
    algorithm,
    version,
    aad,
    subject: asString(doc.subject) || undefined,
    sentAt: typeof doc.sentAt === "number" ? doc.sentAt : undefined,
  };
}

export async function POST(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const body = await readBody(req);
    if (!body) {
      return NextResponse.json(
        { error: "The request body is not valid JSON." },
        { status: 400 },
      );
    }
    const rawIds = body.messageIds;

    if (!Array.isArray(rawIds)) {
      return NextResponse.json(
        { error: 'POST /api/mail/decrypt requires a body of the form { "messageIds": string[] }.' },
        { status: 400 },
      );
    }

    const unique = new Set<string>();
    for (const entry of rawIds) {
      if (typeof entry !== "string") {
        return NextResponse.json(
          { error: "Every messageId must be a string." },
          { status: 400 },
        );
      }
      const id = entry.trim();
      if (id.length === 0 || id.length > MAX_ID_LENGTH) {
        return NextResponse.json(
          { error: "One of the messageIds is empty or longer than 1024 characters.", id },
          { status: 400 },
        );
      }
      unique.add(id);
    }

    if (unique.size === 0) {
      return NextResponse.json({ error: "At least one messageId is required." }, { status: 400 });
    }
    if (unique.size > MAX_BATCH) {
      return NextResponse.json(
        { error: `A decrypt request may carry at most ${MAX_BATCH} messageIds at once.` },
        { status: 413 },
      );
    }

    const limit = rateLimit(`mail:decrypt:${session.uid}`, DECRYPT_RATE_LIMIT, DECRYPT_RATE_WINDOW_MS);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many decrypt requests. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    // Read each document in the caller's own subtree. There is deliberately no
    // cross-user path: the collection root is `users/{session.uid}/mail`.
    const ids = Array.from(unique);
    const envelopes: DecryptEnvelope[] = [];
    let overReadBudget = false;

    for (const id of ids) {
      const snapshot = await mailRef(mailDb(), session.uid, "messages", id).get();
      if (!snapshot.exists) {
        envelopes.push({ id, found: false, encrypted: false, error: "Message not found." });
        continue;
      }
      const envelope = envelopeFromDoc(
        id,
        snapshot.data() as Record<string, unknown> | undefined,
      );
      envelopes.push(envelope);
      if (envelope.error === "Ciphertext exceeds the size ceiling; refusing to ship it again.") {
        overReadBudget = true;
      }
    }

    const encryptedCount = envelopes.filter((e) => e.encrypted).length;
    console.info(
      `[mail/decrypt] envelopes uid=${session.uid} requested=${envelopes.length} `
        + `encrypted=${encryptedCount} overBudget=${overReadBudget}`,
    );

    return NextResponse.json(
      {
        count: envelopes.length,
        encrypted: encryptedCount,
        messages: envelopes,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, max-age=0",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  } catch (error) {
    const mapped = toRouteError(error, "read decrypt envelopes");
    if (mapped.status >= 500) {
      console.error("[mail/decrypt] envelope read failed:", error instanceof Error ? error.message : error);
      return NextResponse.json(
        { error: "The decrypt envelopes could not be read. Nothing was returned." },
        { status: mapped.status },
      );
    }
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/* ------------------------------------------------------------------------- */
/* Client procedure (what the VoltraMax desktop does with this response)      */
/* ------------------------------------------------------------------------- */
/*
 * The VoltraMax Mail client's `MailEngine::decryptThreadMessage(threadId)`
 * performs decryption entirely on-device, never shipping a key to this route:
 *
 *   1. Collect the ids of encrypted messages in the thread from the local
 *      cache (`MailMessageData::isEncrypted == true`).
 *   2. `POST /api/mail/decrypt { messageIds }` -> this route.
 *   3. In parallel, `GET /api/mail/vault` and locate the capability entry
 *      whose purpose is `mail-aes-key`.
 *   4. `GET /api/mail/vault/{capabilityId}?purpose=mail-aes-key` -> `secret`,
 *      the base64 32-byte AES-256 key. The key lives only in a local variable
 *      on the C++ stack; it is never stored, logged or exposed to QML.
 *   5. For each envelope, in order:
 *        a. Reject any envelope whose `version` is not 1.
 *        b. Split `ciphertext` into `ct` and `tag`: the last 16 base64-decoded
 *           bytes are the GCM tag (the WebCrypto API appends it; the native
 *           implementation keeps it separate, so the two must agree on the
 *           split).
 *        c. Verify and decrypt with AES-256-GCM using `iv` and the AAD string
 *           returned by this route. A tag failure stops that message - the
 *           body is a forgery or was re-addressed.
 *        d. Decode the plaintext as UTF-8 JSON `{ text, html }`.
 *        e. When `plaintextHash` is present, compare SHA-256 of the raw
 *           plaintext bytes; a mismatch is reported as corrupt, not decrypted.
 *   6. Emit `threadDecrypted(threadId, bodies)` so the reader swaps the
 *      plaintext into the view. Bodies replace ciphertext in memory only;
 *      the SQLite cache keeps `isEncrypted` bodies untouched.
 *
 * Error mapping a client should expect:
 *   - 401/403 -> the session expired; ask the user to sign in again.
 *   - 429     -> honor Retry-After; the sync worker's backoff covers this.
 *   - per-message `error` -> show the reason next to that message and keep
 *     decrypting the rest of the thread.
 */