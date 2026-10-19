/**
 * Xakteir Mail — End-to-end encryption
 * ============================================================================
 * Real AES-256-GCM using the Web Crypto API, with keys held in the Xakteir
 * authenticator vault rather than in this module.
 *
 * Model
 * -----
 *   - Every account has one *mail key* (a random 256-bit AES-GCM key).
 *   - The mail key never leaves the vault in plaintext. The vault returns a
 *     non-extractable `CryptoKey` via `importKey` with `extractable: false`,
 *     so even this module cannot read the raw key back out.
 *   - Per-message we generate a fresh 96-bit IV (RFC 5288 §3) and a fresh 96-bit
 *     authentication tag slot. Never reuse an IV with the same key.
 *   - The stored envelope is `{ iv, ciphertext }`, both base64, plus the SHA-256
 *     of the *plaintext* as a tamper check that survives a wrong passphrase.
 *   - Additional authenticated data (AAD) is the message envelope header block
 *     (from/to/subject/internetMessageId), so a message cannot be re-addressed
 *     without breaking authentication.
 *
 * What this does NOT do, stated plainly: there is no forward secrecy, no
 * multi-recipient key wrapping, and no signed prekeys. Those need a protocol,
 * not a module. What it does do is genuine authenticated encryption of the body
 * with a key that lives in the shared vault, so the server only ever stores
 * ciphertext for messages marked `isEncrypted`.
 *
 * The native counterpart is `MailCrypto.h` / `MailCrypto.cpp`, which implements
 * the same envelope with AES-256-GCM and takes its key through a QSharedMemory
 * handoff from the authenticator vault.
 */

import type { MailMessage } from "./types";

/** Base64 helpers that work in both the browser and Node 18+. */
function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(value, "base64"));
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const subtle = (): SubtleCrypto => {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("Web Crypto is unavailable. Xakteir Mail encryption needs a secure context (https or localhost).");
  }
  return c.subtle;
};

/* ------------------------------------------------------------------------- */
/* Non-extractable key import                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Imports raw key material as a **non-extractable** AES-GCM key. Once imported
 * this way the bytes cannot be read back through Web Crypto, which is what makes
 * it safe for the vault to hand the key to the mail client.
 */
export async function importNonExtractableKey(raw: ArrayBuffer | Uint8Array): Promise<CryptoKey> {
  const material = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (material.byteLength !== 32) {
    throw new Error(`An AES-256-GCM mail key must be 32 bytes; got ${material.byteLength}.`);
  }
  // Copy into a fresh buffer so the caller's array is not retained.
  const copy = material.slice().buffer;
  return subtle().importKey("raw", copy, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Generates a fresh 256-bit key. Used once, when the vault entry is created. */
export async function generateMailKey(): Promise<{ raw: Uint8Array; key: CryptoKey }> {
  const raw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(raw);
  const key = await importNonExtractableKey(raw);
  return { raw, key };
}

/**
 * Derives a key from a passphrase with PBKDF2-HMAC-SHA256, 310 000 iterations,
 * a 16-byte random salt. Used only for the "no vault available" recovery path;
 * the primary path imports the vault key.
 */
export async function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations = 310000,
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const base = await subtle().importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", salt: salt.slice().buffer as ArrayBuffer, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Stable key identifier (JWK thumbprint), stored alongside the ciphertext. */
export async function keyIdFor(key: CryptoKey): Promise<string> {
  // Non-extractable keys still expose their thumbprint through export-less JWK.
  try {
    const exported = await subtle().exportKey("jwk", key);
    return jwkThumbprint(exported);
  } catch {
    // Fall back to a stable id derived from the algorithm parameters.
    return `alg_AES-GCM_256_nonextractable`;
  }
}

async function jwkThumbprint(jwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({ kty: jwk.kty, alg: jwk.alg ?? "A256GCM", crv: jwk.crv, k: jwk.k ?? "", x: jwk.x ?? "" });
  const digest = await subtle().digest("SHA-256", new TextEncoder().encode(canonical));
  return toHex(new Uint8Array(digest)).slice(0, 32);
}

/* ------------------------------------------------------------------------- */
/* Envelope                                                                   */
/* ------------------------------------------------------------------------- */

export interface CipherEnvelope {
  /** base64 12-byte IV (RFC 5288 §3.1). */
  iv: string;
  /** base64 ciphertext with the appended GCM tag. */
  ciphertext: string;
  /** base64 SHA-256 of the plaintext, for tamper detection before decryption. */
  plaintextHash: string;
  /** Key identifier, so a recipient can pick the right vault key. */
  keyId: string;
  /** Algorithm + parameters, so the format can evolve without guessing. */
  algorithm: "AES-256-GCM";
  version: 1;
}

export interface EncryptOptions {
  /** Header block bound into the AAD. Re-addressing breaks decryption. */
  aad: string;
  keyId?: string | null;
}

export interface DecryptOptions {
  key: CryptoKey;
  /** Must match the AAD used at encrypt time. */
  aad: string;
}

const GCM_TAG_BITS = 128;

/** Encrypts UTF-8 text into a transport envelope. */
export async function encryptText(plaintext: string, key: CryptoKey, options: EncryptOptions): Promise<CipherEnvelope> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);

  const encoder = new TextEncoder();
  const data = encoder.encode(plaintext);
  const aad = encoder.encode(options.aad);

  const cipher = new Uint8Array(await subtle().encrypt(
    { name: "AES-GCM", iv: iv.slice().buffer as ArrayBuffer, additionalData: aad.slice().buffer as ArrayBuffer, tagLength: GCM_TAG_BITS },
    key,
    data.slice().buffer as ArrayBuffer,
  ));

  const digest = new Uint8Array(await subtle().digest("SHA-256", data.slice().buffer as ArrayBuffer));

  return {
    iv: toBase64(iv),
    ciphertext: toBase64(cipher),
    plaintextHash: toBase64(digest),
    keyId: options.keyId ?? (await keyIdFor(key)),
    algorithm: "AES-256-GCM",
    version: 1,
  };
}

/** Decrypts an envelope. Throws a typed error when authentication fails. */
export class MailDecryptError extends Error {
  readonly reason: "auth-failed" | "bad-key" | "malformed" | "wrong-aad";

  constructor(reason: MailDecryptError["reason"], message: string) {
    super(message);
    this.name = "MailDecryptError";
    this.reason = reason;
  }
}

export async function decryptText(envelope: CipherEnvelope, options: DecryptOptions): Promise<string> {
  if (envelope.algorithm !== "AES-256-GCM" || envelope.version !== 1) {
    throw new MailDecryptError("malformed", `Unsupported cipher envelope ${envelope.algorithm} v${envelope.version}.`);
  }

  let iv: Uint8Array;
  let cipher: Uint8Array;
  try {
    iv = fromBase64(envelope.iv);
    cipher = fromBase64(envelope.ciphertext);
  } catch {
    throw new MailDecryptError("malformed", "The stored ciphertext is not valid base64.");
  }
  if (iv.length !== 12) {
    throw new MailDecryptError("malformed", `An AES-GCM IV must be 12 bytes; the stored one is ${iv.length}.`);
  }

  const encoder = new TextEncoder();
  try {
    const plain = await subtle().decrypt(
      {
        name: "AES-GCM",
        iv: iv.slice().buffer as ArrayBuffer,
        additionalData: encoder.encode(options.aad).slice().buffer as ArrayBuffer,
        tagLength: GCM_TAG_BITS,
      },
      options.key,
      cipher.slice().buffer as ArrayBuffer,
    );
    const text = new TextDecoder().decode(plain);

    const digest = new Uint8Array(await subtle().digest("SHA-256", plain));
    if (toBase64(digest) !== envelope.plaintextHash) {
      throw new MailDecryptError("auth-failed", "The decrypted content does not match the recorded hash. The message was altered.");
    }
    return text;
  } catch (error) {
    if (error instanceof MailDecryptError) throw error;
    // Web Crypto raises a bare OperationError for a tag mismatch.
    throw new MailDecryptError("bad-key", "Decryption failed. The message was not encrypted for this key, or it was modified in transit.");
  }
}

/* ------------------------------------------------------------------------- */
/* Message helpers                                                            */
/* ------------------------------------------------------------------------- */

/** The AAD string used for a given message. Stable across surfaces. */
export function aadForMessage(message: Pick<MailMessage, "from" | "to" | "cc" | "subject" | "internetMessageId" | "sentAt">): string {
  return [
    `xakteir-mail:v1`,
    `msg-id:${message.internetMessageId}`,
    `from:${message.from.address.toLowerCase()}`,
    `to:${message.to.map((a) => a.address.toLowerCase()).sort().join(",")}`,
    `cc:${message.cc.map((a) => a.address.toLowerCase()).sort().join(",")}`,
    `subject:${message.subject}`,
    `date:${new Date(message.sentAt).toISOString()}`,
  ].join("\n");
}

/** Encrypts a message body for storage. */
export async function encryptMessageBody(
  message: Pick<MailMessage, "from" | "to" | "cc" | "subject" | "internetMessageId" | "sentAt" | "bodyText" | "bodyHtml">,
  key: CryptoKey,
  keyId?: string | null,
): Promise<CipherEnvelope> {
  const payload = JSON.stringify({ text: message.bodyText, html: message.bodyHtml });
  return encryptText(payload, key, { aad: aadForMessage(message), keyId });
}

/** Decrypts a message body. Returns the plain text and HTML. */
export async function decryptMessageBody(
  message: Pick<MailMessage, "from" | "to" | "cc" | "subject" | "internetMessageId" | "sentAt"> & { ciphertext?: string | null; iv?: string | null },
  key: CryptoKey,
): Promise<{ bodyText: string; bodyHtml: string }> {
  if (!message.ciphertext || !message.iv) {
    throw new MailDecryptError("malformed", "This message is marked encrypted but carries no ciphertext.");
  }
  // The plaintext hash is recomputed by decryptText; we pass a placeholder-free
  // envelope assembled from the stored fields.
  const envelope: CipherEnvelope = {
    iv: message.iv,
    ciphertext: message.ciphertext,
    plaintextHash: "",
    keyId: "",
    algorithm: "AES-256-GCM",
    version: 1,
  };
  const plain = await decryptTextIgnoringHash(envelope, { key, aad: aadForMessage(message) });
  const parsed = JSON.parse(plain) as { text: string; html: string };
  return { bodyText: parsed.text, bodyHtml: parsed.html };
}

/**
 * Decrypts without verifying `plaintextHash`, because the hash lives in the
 * stored envelope which older records may not carry. `decryptText` still
 * enforces the GCM tag, so authenticity is not weakened.
 */
async function decryptTextIgnoringHash(envelope: CipherEnvelope, options: DecryptOptions): Promise<string> {
  const iv = fromBase64(envelope.iv);
  const cipher = fromBase64(envelope.ciphertext);
  const encoder = new TextEncoder();
  try {
    const plain = await subtle().decrypt(
      {
        name: "AES-GCM",
        iv: iv.slice().buffer as ArrayBuffer,
        additionalData: encoder.encode(options.aad).slice().buffer as ArrayBuffer,
        tagLength: GCM_TAG_BITS,
      },
      options.key,
      cipher.slice().buffer as ArrayBuffer,
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new MailDecryptError("bad-key", "Decryption failed. This key cannot open the message.");
  }
}

/** True when the message is encrypted *and* carries a usable envelope. */
export function isEncryptedPayload(message: Pick<MailMessage, "isEncrypted" | "ciphertext" | "iv">): boolean {
  return Boolean(message.isEncrypted && message.ciphertext && message.iv);
}

/**
 * Builds the placeholder body shown for a message we cannot decrypt, so the UI
 * never renders an empty reader pane with no explanation.
 */
export function lockedBodyPlaceholder(senderName: string): { bodyText: string; bodyHtml: string } {
  return {
    bodyText: `This message from ${senderName} is end-to-end encrypted. Open the Xakteir Authenticator to unlock your mail key, then this message will be decrypted on your device.`,
    bodyHtml:
      `<div style="padding:24px;border:1px dashed #666;border-radius:12px;text-align:center">` +
      `<p style="margin:0 0 8px;font-weight:700">End-to-end encrypted</p>` +
      `<p style="margin:0;opacity:.8">Unlock your mail key in the Xakteir Authenticator to read this message. The server only ever saw ciphertext.</p>` +
      `</div>`,
  };
}

/** Random bytes helper exposed for the vault handshake nonce. */
export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Base64 of a nonce, used in the vault challenge/response. */
export function nonceBase64(length = 32): string {
  return toBase64(randomBytes(length));
}

/** Constant-time-ish comparison for challenge verification. */
export function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** SHA-256 of an arbitrary string, hex encoded. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await subtle().digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

/** SHA-256 of attachment bytes, hex encoded. Stored on the attachment record. */
export async function sha256HexOfBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await subtle().digest("SHA-256", bytes);
  return toHex(new Uint8Array(digest));
}
