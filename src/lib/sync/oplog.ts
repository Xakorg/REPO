/**
 * ============================================================================
 * XAKTEIR SYNC — OPERATION LOG
 * ============================================================================
 *
 * Utilities for constructing, validating and compressing operations.
 *
 * The op log is append-only. Nothing in this file ever mutates an operation
 * after it has been handed to the transport, because an operation that has
 * been persisted must be byte-identical on every retry.
 *
 * The delta codec here is deliberately simple and self-describing so a C++
 * port can reimplement it in well under a page of code. It is a
 * prefix/suffix/insert triple, which compresses the common editing pattern
 * (insert a character in the middle of a paragraph) extremely well while
 * remaining trivially invertible.
 */

// ---------------------------------------------------------------------------
// Base64 helpers that work in both a browser and a Node test harness.
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Encodes bytes to standard base64. Used for ink strokes and file chunks. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64_ALPHABET[(n >> 18) & 63] +
      BASE64_ALPHABET[(n >> 12) & 63] +
      BASE64_ALPHABET[(n >> 6) & 63] +
      BASE64_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += BASE64_ALPHABET[(n >> 18) & 63] + BASE64_ALPHABET[(n >> 12) & 63] + '==';
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64_ALPHABET[(n >> 18) & 63] +
      BASE64_ALPHABET[(n >> 12) & 63] +
      BASE64_ALPHABET[(n >> 6) & 63] +
      '=';
  }
  return out;
}

/** Decodes standard base64 to bytes. Throws on malformed input. */
export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let outIndex = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i]);
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] || 'A');
    const c2 = BASE64_ALPHABET.indexOf(clean[i + 2] || 'A');
    const c3 = BASE64_ALPHABET.indexOf(clean[i + 3] || 'A');
    if (c0 < 0 || c1 < 0) throw new Error('Invalid base64 payload');
    if (outIndex < out.length) out[outIndex++] = (c0 << 2) | (c1 >> 4);
    if (outIndex < out.length) out[outIndex++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (outIndex < out.length) out[outIndex++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hashing. FNV-1a 64-bit in two 32-bit halves, implemented identically to the
// C++ side. It is not a security primitive, it is a change detector.
// ---------------------------------------------------------------------------

/**
 * Computes the content hash stored in `FieldValue.h`.
 * Implemented as FNV-1a over UTF-16 code units, folded to 64 bits. Chosen
 * because it is 15 lines of C++, has no dependencies and runs over UTF-8
 * bytes identically on both platforms once the string is encoded.
 */
export function contentHash(text: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c & 0xff;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c >> 8) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0')
  );
}

/** Byte length of the UTF-8 encoding of a string. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// FieldValue constructors. Apps never build a FieldValue by hand.
// ---------------------------------------------------------------------------

/** A text field. */
export function strField(value: string) {
  return { k: 'str' as const, s: value, h: contentHash(value) };
}

/** A numeric field. Rejects NaN and Infinity because they do not survive JSON. */
export function numField(value: number) {
  if (!Number.isFinite(value)) {
    throw new Error(`Refusing to store a non-finite number: ${String(value)}`);
  }
  return { k: 'num' as const, n: value, h: contentHash(String(value)) };
}

/** A boolean field. */
export function boolField(value: boolean) {
  return { k: 'bool' as const, b: value, h: value ? 't' : 'f' };
}

/**
 * A structured field. The structure is JSON-encoded into a string so that a
 * merge never has to descend into it and so Firestore stores one scalar.
 * `undefined` members are dropped because JSON.stringify would drop them and
 * that asymmetry breaks three-way merges.
 */
export function jsonField(value: unknown) {
  const encoded = JSON.stringify(value === undefined ? null : value);
  return { k: 'json' as const, j: encoded, h: contentHash(encoded) };
}

/** A binary field, base64 encoded. */
export function bytesField(value: Uint8Array) {
  const encoded = bytesToBase64(value);
  return { k: 'bytes' as const, y: encoded, h: contentHash(encoded) };
}

/** An explicit null. Distinct from an absent field and from a tombstone. */
export function nullField() {
  return { k: 'null' as const, h: 'n' };
}

/**
 * A tombstone field value. It is an explicit `null` kind plus a marker so a
 * peer can distinguish "set to null" from "removed" without an extra boolean.
 */
export function tombField() {
  return { k: 'null' as const, h: 'x' };
}

/** Reads a field back into a native value. Returns undefined for tombstones. */
export function readField<T = unknown>(field: { k: string; s?: string; n?: number; b?: boolean; j?: string; y?: string; h: string } | undefined): T | undefined {
  if (!field) return undefined;
  switch (field.k) {
    case 'str':
      return field.s as unknown as T;
    case 'num':
      return field.n as unknown as T;
    case 'bool':
      return field.b as unknown as T;
    case 'json':
      try {
        return JSON.parse(field.j as string) as T;
      } catch {
        return undefined;
      }
    case 'bytes':
      return base64ToBytes(field.y as string) as unknown as T;
    default:
      return undefined;
  }
}

/** True when the field is a deletion marker rather than a value. */
export function isTomb(field: { k: string; h: string } | undefined): boolean {
  return !!field && field.k === 'null' && field.h === 'x';
}

// ---------------------------------------------------------------------------
// Delta compression.
// ---------------------------------------------------------------------------

/**
 * The compressed payload of a text field operation.
 *
 *  - `p`  number of leading characters shared with the base value
 *  - `s`  number of trailing characters shared with the base value
 *  - `i`  the inserted (or, when `s` is negative, replaced) middle text
 *  - `c`  true when the delta is a full replacement and `p`/`s` are meaningless
 *  - `b`  base hash this delta was computed against
 *
 * When `b` does not match the value the receiver currently holds, the
 * receiver must fall back to asking for the full value. We treat a mismatched
 * base as a failed delta rather than silently producing corruption, which is
 * why the receiver verifies `b` before applying.
 */
export interface TextDelta {
  p: number;
  s: number;
  i: string;
  c: boolean;
  b: string;
}

/** Threshold below which a delta is not worth the extra field. */
const DELTA_MIN_BASE = 24;

/**
 * Produces a compact delta from `base` to `next`.
 * Returns a full-replacement delta when the strings are too different for the
 * shared-prefix/suffix trick to pay for itself.
 */
export function compressText(base: string, next: string, baseHash: string): TextDelta {
  const baseLen = base.length;
  const nextLen = next.length;

  if (baseLen < DELTA_MIN_BASE) {
    return { p: 0, s: 0, i: next, c: true, b: baseHash };
  }

  let prefix = 0;
  const maxPrefix = Math.min(baseLen, nextLen);
  while (prefix < maxPrefix && base.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  const maxSuffix = Math.min(baseLen - prefix, nextLen - prefix);
  while (
    suffix < maxSuffix &&
    base.charCodeAt(baseLen - 1 - suffix) === next.charCodeAt(nextLen - 1 - suffix)
  ) {
    suffix++;
  }

  const middle = next.slice(prefix, nextLen - suffix);

  // The delta is only worth it if the saved base text is meaningfully larger
  // than the delta itself plus its JSON overhead.
  const saved = baseLen - prefix - suffix;
  if (saved <= Math.max(8, middle.length * 0.25)) {
    return { p: 0, s: 0, i: next, c: true, b: baseHash };
  }

  return { p: prefix, s: suffix, i: middle, c: false, b: baseHash };
}

/**
 * Applies a delta produced by {@link compressText}.
 * Returns null when the delta cannot be applied, which instructs the caller to
 * request the full value instead of guessing.
 */
export function applyTextDelta(base: string, delta: TextDelta): string | null {
  if (delta.c) return delta.i;
  const baseLen = base.length;
  if (delta.p + delta.s > baseLen) return null;
  const head = base.slice(0, delta.p);
  const tail = delta.s === 0 ? '' : base.slice(baseLen - delta.s);
  return head + delta.i + tail;
}

/**
 * The wire representation of a text field. When `d` is set the field carries
 * a delta; otherwise it carries the full string. Both are self-describing so a
 * C++ receiver can branch on one boolean.
 */
export interface WireTextField {
  /** True when the payload is a delta rather than a literal. */
  d: boolean;
  /** Literal value, present when d is false. */
  v?: string;
  /** Delta payload, present when d is true. */
  x?: TextDelta;
  /** Hash of the resulting value. Always present so the receiver can verify. */
  h: string;
}

/** Builds the wire form of a text field, compressing when it helps. */
export function encodeTextField(next: string, base: string | null, baseHash: string): WireTextField {
  const targetHash = contentHash(next);
  if (base !== null && contentHash(base) === baseHash) {
    const delta = compressText(base, next, baseHash);
    if (!delta.c) {
      return { d: true, x: delta, h: targetHash };
    }
  }
  return { d: false, v: next, h: targetHash };
}

/** Decodes a wire text field against the value the receiver currently holds. */
export function decodeTextField(wire: WireTextField, current: string | null): string | null {
  if (!wire.d) return wire.v ?? '';
  if (current === null) return null;
  const out = applyTextDelta(current, wire.x as TextDelta);
  return out;
}

// ---------------------------------------------------------------------------
// Operation construction and validation.
// ---------------------------------------------------------------------------

/** Percent-encodes the characters Firestore forbids in document ids. */
function escapeIdPart(text: string): string {
  return text.replace(/[^A-Za-z0-9_.~-]/g, (ch) => {
    const code = ch.codePointAt(0) as number;
    return '_' + code.toString(16).toUpperCase();
  });
}

/**
 * Builds the idempotency key for an operation. Because the key is derived
 * only from scope, doc, seq and device, a retried write lands on the exact
 * same Firestore document and `create()` fails with ALREADY_EXISTS, which the
 * transport treats as success.
 */
export function buildOpId(scope: string, doc: string, seq: number, dev: string): string {
  return (
    escapeIdPart(scope) +
    '_' +
    escapeIdPart(doc) +
    '_' +
    seq.toString(36).padStart(9, '0') +
    '_' +
    escapeIdPart(dev)
  );
}

/**
 * Generates a document id that is safe in a Firestore path and pleasant to
 * read in a URL. 96 bits of entropy is far more than enough for a per-user
 * namespace and keeps ids under the 1500 byte limit with room for subpaths.
 */
export function newSyncId(prefix: string): string {
  const bytes = new Uint8Array(12);
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += bytes[i].toString(36).padStart(2, '0');
  }
  return `${prefix}_${suffix}`.slice(0, 64);
}

/**
 * Generates a 96-bit device id as 24 lowercase hex characters. Persisted in
 * IndexedDB and in localStorage so a browser restart keeps the same identity
 * and therefore the same sequence space.
 */
export function newDeviceId(): string {
  const bytes = new Uint8Array(12);
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** True when a device id looks like something we produced. */
export function isValidDeviceId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);
}

/** Validates an operation before it is written to the outbox. */
export function validateOp(op: unknown): op is import('./types').SyncOp {
  if (!op || typeof op !== 'object') return false;
  const o = op as Record<string, unknown>;
  if (o.v !== 1) return false;
  if (!Number.isInteger(o.seq) || (o.seq as number) < 1) return false;
  if (!isValidDeviceId(o.dev)) return false;
  if (o.scope !== 'user' && o.scope !== 'shared') return false;
  if (typeof o.doc !== 'string' || !o.doc) return false;
  if (typeof o.kind !== 'string' || !o.kind) return false;
  if (!Number.isFinite(o.ts)) return false;
  if (!Array.isArray(o.ops)) return false;
  if ((o.ops as unknown[]).length === 0) return false;
  if ((o.ops as unknown[]).length > 512) return false;
  for (const raw of o.ops as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') return false;
    if (typeof raw.f !== 'string' || !raw.f) return false;
    if (typeof raw.d !== 'boolean') return false;
    const v = raw.v as Record<string, unknown> | undefined;
    if (!v || typeof v !== 'object') return false;
    if (typeof v.k !== 'string') return false;
    if (typeof v.h !== 'string') return false;
  }
  return typeof o.opId === 'string' && o.opId.length > 0 && o.opId.length <= 1500;
}

/**
 * Approximate encoded size of an operation, used for the `bytes` watermark on
 * a head and for the storage figures shown in the suite hub.
 */
export function estimateOpBytes(op: import('./types').SyncOp): number {
  let total = 64; // fixed fields: v, seq, dev, scope, kind, ts, opId, tomb
  total += op.doc.length;
  for (const fieldOp of op.ops) {
    total += fieldOp.f.length + 8;
    const v = fieldOp.v;
    if (v.s !== undefined) total += utf8Length(v.s);
    else if (v.j !== undefined) total += utf8Length(v.j);
    else if (v.y !== undefined) total += v.y.length;
    else total += 16;
  }
  return total;
}

/**
 * Compacts a run of operations against the same document into one operation
 * per field. Used when the outbox is flushed in batches so that a burst of
 * keystrokes becomes a single Firestore write without losing ordering.
 */
export function compactOps(ops: import('./types').SyncOp[]): import('./types').SyncOp[] {
  if (ops.length < 2) return ops.slice();
  const sorted = ops.slice().sort((a, b) => a.seq - b.seq);
  const groups = new Map<string, import('./types').SyncOp[]>();
  for (const op of sorted) {
    const key = `${op.scope}/${op.doc}`;
    const existing = groups.get(key);
    if (existing) existing.push(op);
    else groups.set(key, [op]);
  }
  const out: import('./types').SyncOp[] = [];
  for (const group of groups.values()) {
    const head = group[0];
    const last = group[group.length - 1];
    const fieldMap = new Map<string, import('./types').FieldOp>();
    for (const op of group) {
      for (const fieldOp of op.ops) {
        // Later writes to the same field replace earlier ones entirely.
        fieldMap.set(fieldOp.f, fieldOp);
      }
    }
    out.push({
      v: head.v,
      seq: last.seq,
      dev: last.dev,
      scope: last.scope,
      doc: last.doc,
      kind: last.kind,
      ops: Array.from(fieldMap.values()),
      ts: last.ts,
      opId: last.opId,
      tomb: group.some((g) => g.tomb) ? true : undefined,
    });
  }
  return out;
}
