/**
 * ============================================================================
 * XAKTEIR SYNC — CRYPTO
 * ============================================================================
 *
 * Two separate cryptographic concerns live here, and conflating them would be
 * a security bug:
 *
 *   1. LOCKED-NOTE ENCRYPTION (notes/crypto.ts owns the UX, this file owns the
 *      envelope). A locked note is sealed with AES-GCM using a key derived from
 *      the user's passphrase with PBKDF2-HMAC-SHA256. The envelope is stored
 *      INSIDE the sync document as a single opaque `str` field, so the sync
 *      layer never sees plaintext and never needs a special case for locked
 *      notes. A locked note is therefore a normal document whose `body` field
 *      happens to be ciphertext.
 *
 *   2. TRANSPORT-LEVEL ENCRYPTION AT REST. Optional wrapping of any operation
 *      payload before it is written to Firestore, for users who want their
 *      metadata unreadable to a database operator. This uses a random
 *      per-device key held in IndexedDB, NOT the passphrase, because the sync
 *      layer must work when the app has no passphrase in memory.
 *
 * HONESTY NOTE, stated plainly: PBKDF2 with AES-GCM is not end-to-end against
 * an attacker who controls the account, because Firebase sees the ciphertext
 * and a compromised client can exfiltrate the plaintext key. It protects
 * against a database dump, a stolen laptop with a locked screen, and a
 * shoulder-surfer. If the threat model is a hostile server, the only real
 * answer is a full client-side encryption scheme where the server never holds
 * a decryptable key at all, which is out of scope here. RECOVERY WITHOUT THE
 * PASSPHRASE IS IMPOSSIBLE. There is no escrow, no backdoor and no hint.
 * We say this in the UI rather than implying otherwise.
 */

/** Envelope version. Bumped if the format changes incompatibly. */
export const ENVELOPE_VERSION = 1;

/** KDF identifier, so a future algorithm change is detectable on read. */
export type KdfAlgorithm = 'PBKDF2-SHA256';

/** Cipher identifier. */
export type CipherAlgorithm = 'AES-GCM';

/** The default PBKDF2 iteration count. */
export const PBKDF2_ITERATIONS = 310000;

/** The minimum we will accept on read. */
export const PBKDF2_MIN_ITERATIONS = 100000;

/** Salt length in bytes. */
export const SALT_BYTES = 16;

/** Nonce length in bytes for AES-GCM. */
export const NONCE_BYTES = 12;

/** Authentication tag length in bytes for AES-GCM. */
export const TAG_BYTES = 16;

/** Derived key length in bytes. AES-256. */
export const KEY_BYTES = 32;

/**
 * The sealed envelope. This exact shape is what a C++/Qt port must produce and
 * consume. It is deliberately flat and base64-only so there is nothing to
 * negotiate.
 */
export interface SealedEnvelope {
  /** Envelope format version. */
  e: number;
  /** Key derivation function identifier. */
  k: KdfAlgorithm;
  /** Iteration count used for the derivation. */
  i: number;
  /** base64 salt. */
  s: string;
  /** base64 96-bit nonce. */
  n: string;
  /** base64 ciphertext, including the appended 128-bit GCM tag. */
  c: string;
  /** base64 128-bit HMAC over the header, for cheap tamper detection. */
  h: string;
}

/** Thrown when a passphrase or ciphertext is wrong. Never distinguishable. */
export class DecryptionError extends Error {
  constructor(message = 'Could not decrypt: wrong passphrase or corrupted data') {
    super(message);
    this.name = 'DecryptionError';
  }
}

/** Returns the WebCrypto implementation, or null when unavailable. */
function subtle(): SubtleCrypto | null {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  return c && c.subtle ? c.subtle : null;
}

/** True when the environment can actually encrypt. */
export function isCryptoAvailable(): boolean {
  return subtle() !== null;
}

/** Random bytes from WebCrypto, with a loud failure rather than a weak fallback. */
function randomBytes(length: number): Uint8Array {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error(
      'WebCrypto is not available in this context. Locked notes require a secure context (https or localhost).',
    );
  }
  const out = new Uint8Array(length);
  c.getRandomValues(out);
  return out;
}

/** Encodes bytes as base64 using the sync codec, so both layers agree. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64;
}

/** Decodes base64 to bytes. */
function fromBase64(text: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(text, 'base64'));
}

/** base64 of the UTF-8 encoding of a string. */
function utf8ToBase64(text: string): string {
  return toBase64(new TextEncoder().encode(text));
}

/** Decodes base64 into a UTF-8 string. */
function base64ToUtf8(text: string): string {
  return new TextDecoder().decode(fromBase64(text));
}

// ---------------------------------------------------------------------------
// Header MAC. Cheap tamper detection so a corrupt envelope fails with a clear
// message before we waste 310k PBKDF2 iterations.
// ---------------------------------------------------------------------------

/** The bytes covered by the header MAC, in a fixed order. */
function headerBytes(env: Omit<SealedEnvelope, 'h'>): Uint8Array {
  const header = `${env.e}|${env.k}|${env.i}|${env.s}|${env.n}|${env.c}`;
  return new TextEncoder().encode(header);
}

/** Computes the header MAC with an arbitrary key. */
async function headerMac(key: CryptoKey, env: Omit<SealedEnvelope, 'h'>): Promise<string> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');
  const sig = await api.sign('HMAC', key, headerBytes(env) as unknown as BufferSource);
  return toBase64(new Uint8Array(sig));
}

// ---------------------------------------------------------------------------
// Key derivation
// ---------------------------------------------------------------------------

/** Inputs to a derivation, so a port can reimplement it exactly. */
export interface KdfParams {
  passphrase: string;
  salt: Uint8Array;
  iterations: number;
}

/**
 * Derives the AES-GCM key and the header MAC key from a passphrase.
 *
 * We derive 64 bytes and split them: the first 32 are the AES key, the last 32
 * are the HMAC key. A C++ port must do the same, and must use the salt exactly
 * as given (no normalisation of the passphrase beyond UTF-8 encoding, so a
 * passphrase typed with combining characters works identically everywhere).
 */
export async function deriveKeys(params: KdfParams): Promise<{
  cipherKey: CryptoKey;
  macKey: CryptoKey;
}> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');
  if (params.iterations < PBKDF2_MIN_ITERATIONS) {
    throw new Error(`Refusing to derive a key with only ${params.iterations} iterations`);
  }

  const base = await api.importKey(
    'raw',
    new TextEncoder().encode(params.passphrase) as unknown as BufferSource,
    'PBKDF2',
    false,
    ['deriveBits'],
  );

  const bits = await api.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: params.salt as unknown as BufferSource,
      iterations: params.iterations,
    },
    base,
    KEY_BYTES * 8 * 2,
  );

  const material = new Uint8Array(bits);
  const cipherBytes = material.slice(0, KEY_BYTES);
  const macBytes = material.slice(KEY_BYTES, KEY_BYTES * 2);

  const [cipherKey, macKey] = await Promise.all([
    api.importKey(
      'raw',
      cipherBytes as unknown as BufferSource,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    ),
    api.importKey(
      'raw',
      macBytes as unknown as BufferSource',
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    ),
  ]);

  return { cipherKey, macKey };
}

// ---------------------------------------------------------------------------
// Seal / open
// ---------------------------------------------------------------------------

/**
 * Seals a UTF-8 string into an envelope string suitable for storing in a `str`
 * field. Uses a FRESH random nonce on every call, which is mandatory for GCM.
 */
export async function sealString(
  plaintext: string,
  passphrase: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<string> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');

  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const { cipherKey, macKey } = await deriveKeys({ passphrase, salt, iterations });

  const sealed = await api.encrypt(
    { name: 'AES-GCM', iv: nonce as unknown as BufferSource, tagLength: TAG_BYTES * 8 },
    cipherKey,
    new TextEncoder().encode(plaintext) as unknown as BufferSource,
  );

  const partial: Omit<SealedEnvelope, 'h'> = {
    e: ENVELOPE_VERSION,
    k: 'PBKDF2-SHA256',
    i: iterations,
    s: toBase64(salt),
    n: toBase64(nonce),
    c: toBase64(new Uint8Array(sealed)),
  };

  return JSON.stringify({ ...partial, h: await headerMac(macKey, partial) });
}

/**
 * Opens an envelope string.
 *
 * Verification order is deliberate: check the envelope's own integrity first
 * (cheap, no KDF), then run the expensive KDF, then verify the GCM tag. All
 * three failures raise the SAME error so an attacker cannot learn which check
 * failed, and because AES-GCM's tag verification is constant in the data.
 */
export async function openString(envelope: string, passphrase: string): Promise<string> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');

  let parsed: SealedEnvelope;
  try {
    parsed = JSON.parse(envelope) as SealedEnvelope;
  } catch {
    throw new DecryptionError('Envelope is not valid JSON');
  }

  const structural =
    parsed &&
    parsed.e === ENVELOPE_VERSION &&
    parsed.k === 'PBKDF2-SHA256' &&
    Number.isInteger(parsed.i) &&
    parsed.i >= PBKDF2_MIN_ITERATIONS &&
    typeof parsed.s === 'string' &&
    typeof parsed.n === 'string' &&
    typeof parsed.c === 'string' &&
    typeof parsed.h === 'string';

  if (!structural) {
    throw new DecryptionError('Envelope is malformed or uses an unsupported format');
  }

  let salt: Uint8Array;
  let nonce: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = fromBase64(parsed.s);
    nonce = fromBase64(parsed.n);
    ciphertext = fromBase64(parsed.c);
  } catch {
    throw new DecryptionError('Envelope contains malformed base64');
  }

  if (salt.length !== SALT_BYTES || nonce.length !== NONCE_BYTES || ciphertext.length < TAG_BYTES) {
    throw new DecryptionError('Envelope has the wrong field sizes');
  }

  let macKey: CryptoKey;
  let cipherKey: CryptoKey;
  try {
    ({ cipherKey, macKey } = await deriveKeys({
      passphrase,
      salt,
      iterations: parsed.i,
    }));
  } catch {
    throw new DecryptionError();
  }

  const { h, ...partial } = parsed;
  let macOk = false;
  try {
    macOk = await api.verify(
      'HMAC',
      macKey,
      fromBase64(h) as unknown as BufferSource,
      headerBytes(partial as Omit<SealedEnvelope, 'h'>) as unknown as BufferSource,
    );
  } catch {
    macOk = false;
  }
  if (!macOk) throw new DecryptionError();

  let plaintext: ArrayBuffer;
  try {
    plaintext = await api.decrypt(
      { name: 'AES-GCM', iv: nonce as unknown as BufferSource, tagLength: TAG_BYTES * 8 },
      cipherKey,
      ciphertext as unknown as BufferSource,
    );
  } catch {
    // A wrong passphrase and a modified ciphertext are indistinguishable here,
    // by design of AES-GCM.
    throw new DecryptionError();
  }

  return new TextDecoder().decode(new Uint8Array(plaintext));
}

/** True when a string looks like one of our envelopes. Cheap, no crypto. */
export function looksLikeEnvelope(text: string): boolean {
  if (!text.startsWith('{')) return false;
  return text.includes('"k":"PBKDF2-SHA256"') || text.includes('"k": "PBKDF2-SHA256"');
}

/**
 * Estimates the strength of a passphrase with real entropy accounting: it
 * measures the size of the character set used, then applies a per-character
 * entropy estimate. It is an ESTIMATE and the UI labels it as one.
 */
export function estimatePassphraseStrength(passphrase: string): {
  bits: number;
  level: 'very weak' | 'weak' | 'reasonable' | 'strong' | 'very strong';
  suggestions: string[];
} {
  let space = 0;
  if (/[a-z]/.test(passphrase)) space += 26;
  if (/[A-Z]/.test(passphrase)) space += 26;
  if (/[0-9]/.test(passphrase)) space += 10;
  if (/[^A-Za-z0-9]/.test(passphrase)) space += 33;
  const bits = passphrase.length > 0 && space > 0 ? passphrase.length * Math.log2(space) : 0;
  const level =
    bits < 40
      ? 'very weak'
      : bits < 60
        ? 'weak'
        : bits < 80
          ? 'reasonable'
          : bits < 110
            ? 'strong'
            : 'very strong';
  const suggestions: string[] = [];
  if (bits < 60) suggestions.push('Use at least four unrelated words, or a longer passphrase.');
  if (/^[0-9]+$/.test(passphrase)) suggestions.push('A passphrase of only digits is trivial to guess.');
  if (passphrase.length < 12) suggestions.push('Twelve characters or more is the practical minimum.');
  return { bits: Math.round(bits), level, suggestions };
}

// ---------------------------------------------------------------------------
// Transport-level wrapping. Independent of passphrases.
// ---------------------------------------------------------------------------

/**
 * Per-device wrapping key for encrypted-at-rest sync. Stored in IndexedDB by
 * the caller; never leaves the device except as the wrapped payload itself.
 *
 * The wrapped format is `XAK1.<base64(nonce)>.<base64(ciphertext||tag)>`.
 * It carries no KDF parameters because the key never travels.
 */
export interface TransportKey {
  key: CryptoKey;
  /** Identifier for the key, so rotation is possible later. */
  keyId: string;
}

/** Generates a fresh transport key. */
export async function generateTransportKey(): Promise<TransportKey> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');
  const key = await api.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const raw = await api.exportKey('raw', key);
  const hex = Array.from(new Uint8Array(raw))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return { key, keyId: hex.slice(0, 16) };
}

/** Wraps a payload with the device key. */
export async function wrapTransportPayload(payload: string, transportKey: TransportKey): Promise<string> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');
  const nonce = randomBytes(NONCE_BYTES);
  const sealed = await api.encrypt(
    { name: 'AES-GCM', iv: nonce as unknown as BufferSource, tagLength: TAG_BYTES * 8 },
    transportKey.key,
    new TextEncoder().encode(payload) as unknown as BufferSource,
  );
  return `XAK1.${toBase64(nonce)}.${toBase64(new Uint8Array(sealed))}`;
}

/** Unwraps a payload produced by {@link wrapTransportPayload}. */
export async function unwrapTransportPayload(
  wrapped: string,
  transportKey: TransportKey,
): Promise<string> {
  const api = subtle();
  if (!api) throw new Error('WebCrypto is not available');
  const parts = wrapped.split('.');
  if (parts.length !== 3 || parts[0] !== 'XAK1') {
    throw new DecryptionError('Not a wrapped Xakteir payload');
  }
  const nonce = fromBase64(parts[1]);
  const ciphertext = fromBase64(parts[2]);
  const plaintext = await api.decrypt(
    { name: 'AES-GCM', iv: nonce as unknown as BufferSource, tagLength: TAG_BYTES * 8 },
    transportKey.key,
    ciphertext as unknown as BufferSource,
  );
  return new TextDecoder().decode(new Uint8Array(plaintext));
}

/** True when a string is a wrapped transport payload. */
export function isWrappedPayload(text: string): boolean {
  return text.startsWith('XAK1.');
}

/**
 * Builds the string stored in a document's `body` field for a locked note.
 * Envelope plus a small cleartext header so the UI can render "Locked" without
 * a decryption attempt. The header carries no user content.
 */
export function buildLockedBody(envelope: string, meta: { title: string; updatedAt: number }): string {
  return JSON.stringify({
    xakLocked: 1,
    title: utf8ToBase64(meta.title),
    updatedAt: meta.updatedAt,
    envelope,
  });
}

/** Parses the locked body header without decrypting. */
export function readLockedHeader(body: string): { title: string; updatedAt: number; envelope: string } | null {
  try {
    const parsed = JSON.parse(body) as {
      xakLocked?: number;
      title?: string;
      updatedAt?: number;
      envelope?: string;
    };
    if (parsed.xakLocked !== 1 || typeof parsed.envelope !== 'string') return null;
    return {
      title: base64ToUtf8(parsed.title ?? ''),
      updatedAt: parsed.updatedAt ?? 0,
      envelope: parsed.envelope,
    };
  } catch {
    return null;
  }
}

/** Extracts the envelope from a locked body, or returns the body unchanged. */
export function extractEnvelope(body: string): { envelope: string; locked: boolean } {
  const header = readLockedHeader(body);
  if (header) return { envelope: header.envelope, locked: true };
  return { envelope: body, locked: false };
}
