/**
 * ============================================================================
 * XAKTEIR SUITE — OPERATIONAL TRANSFORMATION
 * ============================================================================
 *
 * A real, complete OT implementation for the shared suite document body.
 * `compose` and `transform` are the two operations that make concurrent
 * editing conflict-free, and both are implemented here in full rather than
 * delegated to a library, because the suite has to keep speaking the sync
 * layer's plain-string wire format (see `src/lib/sync/types.ts` and
 * `SYNC_WIRE_FORMAT.md`) so that the C++ client in VoltraMax can participate
 * in a live session without first having to port a binary CRDT format.
 *
 * ---------------------------------------------------------------------------
 * THE GUARANTEE
 * ============================================================================
 *
 * For any document text `D` and any two operations `a` and `b` that were both
 * generated against `D`:
 *
 *     apply(apply(D, a), transform(b, a)) === apply(apply(D, b), transform(a, b))
 *
 * Both sides converge on byte-identical text. That is what "conflict-free"
 * means here, and it is why the suite never shows a merge conflict banner for
 * text: there is no conflict to resolve, because the two edits are composed
 * rather than chosen between.
 *
 * We do NOT claim convergence for structural edits (reordering slides,
 * resizing a column, moving a form question). Those are field-granularity
 * last-writer-wins, handled once by `src/lib/sync/merge.ts`. An OT for an
 * ordered list is a different and much larger problem, and pretending a
 * last-writer-wins list move "merges" would be a lie in the README. See the
 * conflict table in the Suite README for the honest, per-field breakdown.
 *
 * ---------------------------------------------------------------------------
 * TIE-BREAKING
 * ============================================================================
 *
 * When two operations insert at the same offset, one has to go first or the
 * two clients disagree about the result forever. The rule here is fixed and
 * total: **the operation passed as the first argument is placed first in the
 * output**. Concretely, in `transform(a, b)`, an insert in `a` beats an insert
 * in `b` at the same position.
 *
 * Argument order only produces one answer if both sides of an exchange pass
 * the arguments in the SAME order, and that is the part that is easy to get
 * wrong. If a participant rebased the incoming operation against its own
 * queued operations -- `transform(local, incoming)` -- then every participant
 * would award itself the tie and the two would diverge on the first
 * concurrent keystroke at the same offset. `TextSession.applyRemote` therefore
 * passes the incoming operation first, because that is the operation the
 * transport has already put a total order on. The queued local operations
 * have no standing order of their own, so they are the ones that get rebased.
 * This also matches the order the server used when it applied the operation
 * to the log, which means the text produced here equals the authoritative
 * text and is not merely self-consistent.
 *
 * We deliberately do NOT tie-break on device id or timestamp. A wall clock is
 * not comparable across a laptop, a phone and VoltraMax, and a tie-break that
 * depends on clock skew produces divergence rather than resolving it. The
 * transport's ordering is the only total order every participant already
 * agrees on, so that is the one that decides.
 */

import { contentHash } from '@/lib/sync/oplog';

// ---------------------------------------------------------------------------
// Representation
// ---------------------------------------------------------------------------

/** Component discriminators. */
export const RETAIN = 0;
export const INSERT = 1;
export const DELETE = 2;

/**
 * One component of a text operation.
 *
 * `n` is the character count for retain and delete. `s` is the payload for
 * insert. Exactly one of the two shapes is meaningful, discriminated by `t`.
 * Integers rather than a tagged union keep the arrays compact, which matters
 * because these are serialised into every sync operation.
 */
export type Component =
  | { t: typeof RETAIN; n: number }
  | { t: typeof INSERT; s: string }
  | { t: typeof DELETE; n: number };

/** A text operation: a left-to-right component list in normal form. */
export interface TextOperation {
  ops: Component[];
  /** Hash of the document this operation applies to. Verification only. */
  base: string;
}

/** Wire form of an operation. Compact tuple encoding, native-port friendly. */
export type WireOperation = Array<[number, number, string?]>;

/** Constructs a retain. */
export function retain(n: number): Component {
  return { t: RETAIN, n };
}

/** Constructs an insert. */
export function insert(s: string): Component {
  return { t: INSERT, s };
}

/** Constructs a delete. */
export function del(n: number): Component {
  return { t: DELETE, n };
}

/** A new operation against a document with the given text. */
export function op(base: string): TextOperation {
  return { ops: [], base: contentHash(base) };
}

/** Length of a component's payload, in characters. */
function compLen(c: Component): number {
  return c.t === INSERT ? c.s.length : c.n;
}

/**
 * Number of characters an operation consumes from its document.
 *
 * Insert consumes nothing; retain and delete both consume. `apply` checks this
 * against the document length, which is how a mis-ordered operation is caught
 * rather than silently producing corruption.
 */
export function inputLength(ops: Component[]): number {
  let n = 0;
  for (const c of ops) if (c.t !== INSERT) n += c.n;
  return n;
}

/** Number of characters an operation produces. */
export function outputLength(ops: Component[]): number {
  let n = 0;
  for (const c of ops) if (c.t !== DELETE) n += compLen(c);
  return n;
}

/** True when the operation would not change the document. */
export function isNoop(o: TextOperation): boolean {
  return o.ops.every((c) => c.t === RETAIN);
}

/** Thrown when an operation does not apply cleanly. Always a programming error. */
export class OTOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OTOperationError';
  }
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/**
 * Puts a component list into normal form: no two adjacent components of the
 * same type, and an insert always precedes a delete at the same position.
 *
 * The second half matters for `transform`: if one operation's component list
 * is [delete, insert] and another's is [insert, delete] at the same offset,
 * an unnormalised list walks the cursor out of step. Canonical ordering makes
 * the cursor walk unambiguous, which is what lets `compose` and `transform` be
 * simple linear scans.
 */
export function normalize(ops: Component[]): Component[] {
  const out: Component[] = [];

  const push = (c: Component): void => {
    if (c.t === INSERT && c.s.length === 0) return;
    if (c.t !== INSERT && c.n <= 0) return;

    const last = out[out.length - 1];
    if (!last) {
      out.push(c);
      return;
    }

    if (last.t === c.t && last.t !== INSERT) {
      last.n += c.n;
      return;
    }
    if (last.t === INSERT && c.t === INSERT) {
      last.s += c.s;
      return;
    }
    if (last.t === DELETE && c.t === INSERT) {
      // Swap so the insert comes first.
      out[out.length - 1] = c;
      out.push(last);
      // The swap can expose an insert that was already sitting before the
      // delete, leaving [..., insert, insert, delete]. Merging here is what
      // makes the normal form genuinely canonical; skipping it lets an
      // operation reach `mapIndex` with adjacent inserts, where a caret with
      // assoc "right" would stop halfway through the inserted run.
      const head = out[out.length - 3];
      const tail = out[out.length - 2];
      if (head !== undefined && head.t === INSERT && tail.t === INSERT) {
        head.s += tail.s;
        out.splice(out.length - 2, 1);
      }
      return;
    }
    out.push(c);
  };

  for (const c of ops) push(c);

  // Trailing retains are deliberately KEPT. A well-formed operation must
  // consume its entire input document, and dropping the trailing retain would
  // make `apply` reject the operation it was just handed. The cost is a few
  // bytes per record, which the sync layer's delta compression absorbs.
  return out;
}

/** Wraps a normalised list into an operation against `baseText`. */
function seal(ops: Component[], baseText: string): TextOperation {
  return { ops: normalize(ops), base: contentHash(baseText) };
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/**
 * Applies an operation to text.
 *
 * Throws {@link OTOperationError} when the operation does not consume exactly
 * the whole document. That check is the entire reason a bug in the session
 * surfaces as a thrown error instead of as a document that silently loses
 * characters.
 */
export function apply(text: string, o: TextOperation): string {
  const needed = inputLength(o.ops);
  if (needed !== text.length) {
    throw new OTOperationError(
      `Operation consumes ${needed} characters but the document has ${text.length}.`,
    );
  }

  let cursor = 0;
  let out = '';

  for (const c of o.ops) {
    if (c.t === RETAIN) {
      out += text.slice(cursor, cursor + c.n);
      cursor += c.n;
    } else if (c.t === DELETE) {
      cursor += c.n;
    } else {
      out += c.s;
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Compose
// ---------------------------------------------------------------------------

/**
 * Composes two operations into one equivalent operation.
 *
 * `compose(a, b)` is the operation that does what `a` does and then what `b`
 * does, in a single pass. The session uses it to collapse the buffer of
 * operations sent since the last server acknowledgement into one operation,
 * which is what keeps a document edited continuously for an hour from
 * queueing thousands of records.
 */
export function compose(a: TextOperation, b: TextOperation): TextOperation {
  if (a.ops.length === 0) return { ops: b.ops.slice(), base: a.base };
  if (b.ops.length === 0) return { ops: a.ops.slice(), base: a.base };

  const out: Component[] = [];
  let i = 0;
  let j = 0;
  let ca: Component | null = a.ops[0] ?? null;
  let cb: Component | null = b.ops[0] ?? null;

  while (ca !== null || cb !== null) {
    // A character `a` deleted never reaches `a`'s output, so `b` cannot have an
    // opinion about it. It is emitted verbatim into the composed operation.
    // Handling this first is what lets an operation like `delete, retain`
    // compose correctly with an operation that covers the whole document.
    if (ca !== null && ca.t === DELETE) {
      out.push(del(ca.n));
      i += 1;
      ca = a.ops[i] ?? null;
      continue;
    }

    // Symmetrically, characters `b` inserts consume nothing from `a`'s output,
    // so they are emitted verbatim at the current position.
    if (cb !== null && cb.t === INSERT) {
      out.push(insert(cb.s));
      j += 1;
      cb = b.ops[j] ?? null;
      continue;
    }

    if (ca === null && cb === null) break;

    // From here both operands agree: `ca` produces characters of `a`'s output
    // (retain or insert) and `cb` consumes characters of that same output
    // (retain or delete). Pairing them is the only valid move, and the walk
    // stays in `a`'s output coordinate throughout.
    if (ca === null || cb === null) {
      throw new OTOperationError(
        ca === null
          ? 'compose: the second operation demands more of the first than it produced.'
          : 'compose: the first operation produced output the second does not cover.',
      );
    }

    const caOut = ca.t === RETAIN ? ca.n : ca.s.length;
    const cbIn = cb.t === INSERT ? 0 : cb.n;
    const k = Math.min(caOut, cbIn);
    if (k <= 0) {
      throw new OTOperationError('compose: stalled on a zero-width component.');
    }

    if (ca.t === RETAIN && cb.t === RETAIN) {
      out.push(retain(k));
    } else if (ca.t === RETAIN && cb.t === DELETE) {
      // The characters survive `a` but `b` removes them.
      out.push(del(k));
    } else if (ca.t === INSERT && cb.t === RETAIN) {
      out.push(insert(ca.s.slice(0, k)));
    } else if (ca.t === INSERT && cb.t === DELETE) {
      // The characters `b` deletes were produced by `a`, so they never appear
      // in the original document this composed operation applies to. Emitting
      // a delete here would make the composed operation consume input that
      // does not exist. Nothing survives and nothing needs to be removed.
    } else {
      throw new OTOperationError(`compose: unexpected pair ${ca.t}/${cb.t}.`);
    }

    // A partially consumed component must stay consumed. Re-reading the array
    // here instead of keeping the remainder would re-apply the whole component.
    const restA = advance(ca, k);
    if (restA === null) i += 1;
    ca = restA ?? (a.ops[i] ?? null);

    const restB = advance(cb, k);
    if (restB === null) j += 1;
    cb = restB ?? (b.ops[j] ?? null);
  }

  return seal(out, '');
}

/** Returns the remainder of a component after consuming `k`, or null if empty. */
function advance(c: Component, k: number): Component | null {
  if (c.t === INSERT) {
    const rest = c.s.slice(k);
    return rest.length > 0 ? insert(rest) : null;
  }
  const rest = c.n - k;
  return rest > 0 ? { t: c.t, n: rest } : null;
}

// ---------------------------------------------------------------------------
// Transform
// ---------------------------------------------------------------------------

/**
 * Transforms two concurrent operations against each other.
 *
 * Returns `[aPrime, bPrime]` where `aPrime` is `a` rebased onto the document
 * produced by `b`, and `bPrime` is `b` rebased onto the document produced by
 * `a`. Applying either order then gives the same string.
 *
 * `a` wins ties, as documented at the top of this file.
 */
export function transform(a: TextOperation, b: TextOperation): [TextOperation, TextOperation] {
  const aPrime: Component[] = [];
  const bPrime: Component[] = [];

  let i = 0;
  let j = 0;
  let ca: Component | null = a.ops[0] ?? null;
  let cb: Component | null = b.ops[0] ?? null;

  while (ca !== null || cb !== null) {
    // `a`'s inserted characters are not in the shared input document, so `b`
    // cannot have an opinion about them: `bPrime` (which maps `a`'s output
    // document onto the final text) must simply keep them. Symmetrically
    // `aPrime` has to produce them, because `b`'s output document lacks them.
    // Handling `a` first is the documented tie-break: `a`'s insert lands first.
    if (ca !== null && ca.t === INSERT) {
      aPrime.push(insert(ca.s));
      bPrime.push(retain(ca.s.length));
      i += 1;
      ca = a.ops[i] ?? null;
      continue;
    }
    if (cb !== null && cb.t === INSERT) {
      bPrime.push(insert(cb.s));
      aPrime.push(retain(cb.s.length));
      j += 1;
      cb = b.ops[j] ?? null;
      continue;
    }

    if (ca === null && cb === null) break;

    // Both operands are now retain/delete, so both consume the shared input
    // document and `k` is meaningful in that one coordinate.
    if (ca === null || cb === null) {
      throw new OTOperationError('transform: operations cover different input lengths.');
    }

    const k = Math.min(ca.n, cb.n);
    if (k <= 0) {
      throw new OTOperationError('transform: stalled on a zero-width component.');
    }

    if (ca.t === DELETE && cb.t === DELETE) {
      // Both removed the same characters. Neither rebased operation needs to
      // mention them: `aPrime`'s input already lacks them (b deleted them) and
      // `bPrime`'s input already lacks them (a deleted them). Emitting a
      // retain here is the classic off-by-one that makes a rebased operation
      // consume a document that no longer contains the characters.
    } else if (ca.t === DELETE) {
      // `b` still has these characters but the final text must not.
      aPrime.push(del(k));
    } else if (cb.t === DELETE) {
      // `a` still has these characters but the final text must not.
      bPrime.push(del(k));
    } else {
      aPrime.push(retain(k));
      bPrime.push(retain(k));
    }

    const restA = advance(ca, k);
    if (restA === null) i += 1;
    ca = restA ?? (a.ops[i] ?? null);

    const restB = advance(cb, k);
    if (restB === null) j += 1;
    cb = restB ?? (b.ops[j] ?? null);
  }

  return [seal(aPrime, ''), seal(bPrime, '')];
}

/**
 * Rebases one operation against another, discarding the rebased version.
 * This is the hot path in the receive loop, where only the incoming operation
 * needs rebasing.
 */
export function transformOne(against: TextOperation, incoming: TextOperation): TextOperation {
  return transform(against, incoming)[1];
}

/**
 * Maps an index through an operation.
 *
 * `assoc` decides what happens to an index that sits exactly on an insertion
 * point: `'left'` keeps it before the inserted text, `'right'` pushes it after.
 * A caret needs `'right'`; a selection anchor generally wants `'left'`.
 */
export function mapIndex(o: TextOperation, index: number, assoc: 'left' | 'right' = 'right'): number {
  // Position in the document before the operation.
  let oldPos = 0;
  // Position in the document after the operation.
  let newPos = 0;

  for (const c of o.ops) {
    if (c.t === RETAIN) {
      // The index is inside (or exactly at the end of) a run that survived, so
      // the answer is the same offset within the run.
      if (index <= oldPos + c.n) {
        if (index === oldPos + c.n && assoc === 'right') {
          // Do not answer yet. An insertion point can sit exactly on this
          // boundary, and assoc 'right' promises the caret lands *after* that
          // inserted text. Advance past the run and let the components that
          // follow decide.
          oldPos += c.n;
          newPos += c.n;
          continue;
        }
        return newPos + (index - oldPos);
      }
      oldPos += c.n;
      newPos += c.n;
    } else if (c.t === DELETE) {
      // An index inside a deleted run has no meaningful home, so it collapses
      // to where the deletion began. That is what a caret should do when the
      // text it sat in is removed.
      if (index < oldPos + c.n) return newPos;
      oldPos += c.n;
    } else {
      // An insertion consumes nothing from the old document, so `oldPos` does
      // not move and any number of inserts can share this one old position.
      // assoc 'left' stops before the first of them; assoc 'right' walks past
      // all of them and stops wherever the next component puts it.
      if (index === oldPos && assoc === 'left') return newPos;
      newPos += c.s.length;
    }
  }

  return newPos;
}

// ---------------------------------------------------------------------------
// Inversion (undo)
// ---------------------------------------------------------------------------

/**
 * Returns the operation that undoes `o`.
 *
 * `before` must be the document the operation was applied to. The inverse is
 * generated while walking forward rather than by re-diffing, so undo is exact
 * even for an operation that was composed from many keystrokes.
 */
export function invert(o: TextOperation, before: string): TextOperation {
  const out: Component[] = [];
  let cursor = 0;

  for (const c of o.ops) {
    if (c.t === RETAIN) {
      out.push(retain(c.n));
      cursor += c.n;
    } else if (c.t === DELETE) {
      out.push(insert(before.slice(cursor, cursor + c.n)));
      cursor += c.n;
    } else {
      out.push(del(c.s.length));
    }
  }

  return seal(out, '');
}

// ---------------------------------------------------------------------------
// Diffing: text to operation
// ---------------------------------------------------------------------------

/** Above this many tokens in the changed region, fall back to a whole-block replace. */
const MAX_DIFF_TOKENS = 3000;

/**
 * Turns two strings into an operation.
 *
 * Three tiers, cheapest first:
 *   1. Common prefix and suffix, which handles almost every keystroke and
 *      paste at zero cost.
 *   2. A token-level longest-common-subsequence diff of whatever is left, which
 *      keeps a one-word change from turning into a full-document replacement.
 *   3. Below that, a single delete plus a single insert.
 *
 * Tier 3 exists because an LCS table is O(n*m) memory and a user who selects
 * 200,000 characters and types a letter should not freeze the tab. When it
 * triggers, the operation is larger but still correct.
 */
export function diff(before: string, after: string): TextOperation {
  // Deliberately no `before === after` short circuit. `apply` requires every
  // operation to consume the whole document, so the operation for "nothing
  // changed" is `retain(before.length)`, not an empty component list. An empty
  // list is only correct when the document itself is empty, and that case
  // already falls out of the prefix/suffix walk below.
  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix += 1;

  let suffix = 0;
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix);
  while (
    suffix < maxSuffix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix += 1;
  }

  const beforeMid = before.slice(prefix, before.length - suffix);
  const afterMid = after.slice(prefix, after.length - suffix);
  const out: Component[] = [];

  if (prefix > 0) out.push(retain(prefix));

  if (beforeMid.length === 0) {
    if (afterMid.length > 0) out.push(insert(afterMid));
  } else if (afterMid.length === 0) {
    out.push(del(beforeMid.length));
  } else {
    const tokensBefore = tokenize(beforeMid);
    const tokensAfter = tokenize(afterMid);
    if (tokensBefore.length > MAX_DIFF_TOKENS || tokensAfter.length > MAX_DIFF_TOKENS) {
      out.push(del(beforeMid.length));
      out.push(insert(afterMid));
    } else {
      appendTokenDiff(out, tokensBefore, tokensAfter);
    }
  }

  if (suffix > 0) out.push(retain(suffix));

  return seal(out, before);
}

/** A token plus its extent in the source string, so char offsets can be rebuilt. */
interface Token {
  text: string;
}

/**
 * Splits into word and whitespace tokens.
 *
 * Grapheme clusters are not used deliberately: two clients running different
 * Unicode versions must agree on token boundaries, and ASCII plus a generic
 * "anything else is its own token" rule is the only split that both sides
 * compute identically.
 */
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    const isWord =
      (ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
    if (isWord) {
      let j = i;
      while (j < text.length) {
        const c = text.charCodeAt(j);
        const w =
          (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
        if (!w) break;
        j += 1;
      }
      out.push({ text: text.slice(i, j) });
      i = j;
    } else if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      // Collapse a run of whitespace into one token so that a line break and a
      // space are not treated as two separate edits.
      let j = i;
      while (j < text.length) {
        const c = text.charCodeAt(j);
        if (c !== 32 && c !== 9 && c !== 10 && c !== 13) break;
        j += 1;
      }
      out.push({ text: text.slice(i, j) });
      i = j;
    } else {
      out.push({ text: text[i] });
      i += 1;
    }
  }
  return out;
}

/**
 * Walks an LCS of two token lists, appending retain/insert/delete components.
 *
 * The LCS itself is computed with the standard dynamic program. It is
 * O(n*m) and bounded by {@link MAX_DIFF_TOKENS} above, which is what keeps the
 * worst case a few hundred thousand cells rather than a frozen tab.
 */
function appendTokenDiff(out: Component[], before: Token[], after: Token[]): void {
  const n = before.length;
  const m = after.length;

  // table[i][j] = length of the LCS of before[i..] and after[j..]
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = table[i];
    const next = table[i + 1];
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] =
        before[i].text === after[j].text ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i].text === after[j].text) {
      out.push(retain(before[i].text.length));
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push(del(before[i].text.length));
      i += 1;
    } else {
      out.push(insert(after[j].text));
      j += 1;
    }
  }
  while (i < n) {
    out.push(del(before[i].text.length));
    i += 1;
  }
  while (j < m) {
    out.push(insert(after[j].text));
    j += 1;
  }
}

// ---------------------------------------------------------------------------
// Wire format
// ---------------------------------------------------------------------------

/**
 * Encodes an operation as a compact tuple list.
 *
 * Each entry is `[type, count, string?]`. This is deliberately dumber than the
 * engine's `FieldOp` shape on purpose: a C++ client can decode it in fifteen
 * lines with `QJsonArray`, and the native port reuses the same tuples verbatim.
 * The full operation still travels inside a normal `str` field of a normal sync
 * operation, so it inherits the sync layer's delta compression, conflict merge
 * and device ordering for free.
 */
export function encodeOperation(o: TextOperation): WireOperation {
  return o.ops.map((c) =>
    c.t === INSERT ? ([INSERT, c.s.length, c.s] as [number, number, string]) : ([c.t, c.n] as [number, number]),
  );
}

/** Decodes a tuple list produced by {@link encodeOperation}. */
export function decodeOperation(wire: unknown, base: string): TextOperation {
  if (!Array.isArray(wire)) throw new OTOperationError('Wire operation is not an array.');
  const ops: Component[] = [];
  for (const entry of wire) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'number' || typeof entry[1] !== 'number') {
      throw new OTOperationError('Wire operation entry is malformed.');
    }
    const type = entry[0];
    const count = entry[1];
    if (type === RETAIN) ops.push(retain(count));
    else if (type === DELETE) ops.push(del(count));
    else if (type === INSERT) ops.push(insert(typeof entry[2] === 'string' ? entry[2] : ''));
    else throw new OTOperationError(`Unknown component type ${type}.`);
  }
  return { ops: normalize(ops), base };
}

/** Serialises an operation to a string for storage in a sync text field. */
export function packOperation(o: TextOperation): string {
  return JSON.stringify({ v: 1, b: o.base, o: encodeOperation(o) });
}

/** Parses a string produced by {@link packOperation}. */
export function unpackOperation(text: string): TextOperation {
  const parsed = JSON.parse(text) as { v?: number; b?: string; o?: unknown };
  if (!parsed || parsed.v !== 1 || typeof parsed.o === 'undefined') {
    throw new OTOperationError('Packed operation has an unrecognised shape.');
  }
  return decodeOperation(parsed.o, typeof parsed.b === 'string' ? parsed.b : '');
}

// ---------------------------------------------------------------------------
// The live session
// ---------------------------------------------------------------------------

/**
 * What one participant sends to the others.
 *
 * At most one of these is in flight per participant per document. The session
 * cannot tell where a sent operation ends and a later keystroke begins once a
 * remote rebase has folded them together, so a transport that wants to retry
 * must resend this exact value — same `operation`, same `revision`, same
 * `opId` — rather than re-reading {@link TextSession.pending}. Waiting for the
 * acknowledgement is what releases the next one, and the acknowledgement
 * re-derives `pending` from the new baseline, so edits typed while the
 * operation was in flight are carried by the next send rather than lost or
 * applied twice.
 */
export interface SessionOutbound {
  /** The composed operation since the last acknowledgement. */
  operation: TextOperation;
  /** Revision this operation was generated against. */
  revision: number;
  /** Stable for a given payload, so a retry is recognisable by the receiver. */
  opId: string;
}

/** A state change worth re-rendering. */
export interface SessionChange {
  text: string;
  revision: number;
  /** True when this change came from another participant. */
  remote: boolean;
}

/**
 * One participant's view of a collaboratively edited document body.
 *
 * The session holds two texts and at most one operation:
 *
 *   - `text`     what this participant is looking at right now,
 *   - `synced`   the authoritative text at `currentRevision`, that is, every
 *                log entry this participant has folded in,
 *   - `pending`  the operation that turns `synced` into `text`.
 *
 * The invariant `text === apply(synced, pending)`, with `pending === null`
 * meaning the two are equal, is the entire design. Each method is written to
 * preserve that one equation, so there is no per-operation bookkeeping to get
 * wrong: an incoming operation advances `synced` and is transformed against
 * `pending` as a single unit, and an acknowledgement advances `synced` by our
 * own operation, after which `pending` is re-derived from the new baseline and
 * therefore contains exactly the edits typed since the flush.
 *
 * That last part is the reason for the baseline. A queue of individual
 * operations cannot be spliced safely once a remote rebase has folded sent and
 * unsent work together, so there is no queue here to splice.
 *
 * The consequence for the transport is that only one operation may be in
 * flight. A second send derived from a later {@link pending} would be relative
 * to a baseline the log has already moved past, and the log would apply it on
 * top of the first — inserting the same characters twice. The session is
 * therefore built for a stop-and-wait transport: send one outbound, wait for
 * {@link acknowledge}, send the next. Retrying resends the same outbound.
 *
 * The persistence concern is deliberately NOT here. When the session reports a
 * change, the caller writes the resulting text through the sync engine as an
 * ordinary text field. That keeps one conflict-resolution story for the whole
 * product instead of two that disagree.
 */
export class TextSession {
  private currentText: string;
  /** Authoritative text at `currentRevision`. */
  private syncedText: string;
  private currentRevision: number;
  /** Turns `syncedText` into `currentText`; null when the two agree. */
  private pendingOperation: TextOperation | null = null;
  /** Bumped whenever `pendingOperation` changes, so an opId identifies a send. */
  private generation = 0;

  constructor(initialText = '', initialRevision = 0) {
    this.currentText = initialText;
    this.syncedText = initialText;
    this.currentRevision = initialRevision;
  }

  /** The text as this participant sees it. */
  text(): string {
    return this.currentText;
  }

  /** The revision the current text is at. */
  revision(): number {
    return this.currentRevision;
  }

  /** The operation waiting to be sent, or null when caught up. */
  pending(): TextOperation | null {
    return this.pendingOperation;
  }

  /** How many operations are queued for the transport. */
  outstanding(): number {
    return this.pendingOperation === null ? 0 : 1;
  }

  /** True when there is nothing to send. */
  isClean(): boolean {
    return this.pendingOperation === null;
  }

  /**
   * Applies a local edit. Returns what to broadcast, or null when the text did
   * not actually change (which happens when a contenteditable fires an input
   * event with the same value, and treating that as an edit would make every
   * peer receive noise).
   */
  applyLocal(nextText: string): SessionOutbound | null {
    if (nextText === this.currentText) return null;
    const delta = diff(this.currentText, nextText);
    if (isNoop(delta)) return null;
    // Compose onto the pending operation instead of re-diffing against the
    // baseline. The delta is tiny — prefix/suffix trimming keeps a caret-local
    // edit to a couple of components — while re-diffing against a stale
    // baseline could fall through to the token LCS on every keystroke.
    this.pendingOperation =
      this.pendingOperation === null ? delta : compose(this.pendingOperation, delta);
    this.currentText = nextText;
    this.generation += 1;
    return {
      operation: this.pendingOperation,
      revision: this.currentRevision,
      opId: `${this.currentRevision}:${this.generation}`,
    };
  }

  /**
   * Applies an operation from the log, rebasing it past whatever this
   * participant has typed but not yet had acknowledged.
   *
   * `operation` must be the next entry after `revision()` — log entries are
   * applied in order, so it is always generated against `syncedText`. Our own
   * entries are not remotes: they go to {@link acknowledge} instead, because
   * this participant already has those characters.
   *
   * Returns null when the operation is redundant, which happens when a peer
   * echoes back an operation this participant already has.
   */
  applyRemote(operation: TextOperation, revision: number): TextOperation | null {
    if (isNoop(operation)) {
      this.currentRevision = Math.max(this.currentRevision, revision);
      return null;
    }

    // The incoming operation is passed FIRST, so it wins any tie. That is not
    // an arbitrary choice: the incoming operation has already been ordered by
    // the transport, while this participant's pending operation has not. If the
    // local operation were passed first instead, each participant would award
    // itself the same tie and the two would never agree. Passing the incoming
    // operation first also matches what the log computed when it accepted this
    // participant's operation, so the text produced here is byte-identical to
    // the authoritative text rather than merely self-consistent.
    //
    // `pending` is transformed as ONE unit rather than as a series of
    // individual operations. Transforming link by link is NOT equivalent to
    // transforming against their composition, and the difference is not
    // academic: when an earlier operation deletes a range it can collapse two
    // insert offsets that were apart in the original document onto the same
    // offset in the intermediate one. At that point the argument-order
    // tie-break fires and can select the opposite order from the one the log
    // chose when it rebased this participant's composite in a single call, and
    // the two documents then disagree forever with no further edits to expose
    // it. TP1 covers one transform call; it does not say that a sequence of
    // calls equals the one call over their composition.
    let applied = operation;
    if (this.pendingOperation !== null) {
      const pair = transform(operation, this.pendingOperation);
      applied = pair[0];
      this.pendingOperation = pair[1];
      this.generation += 1;
    }

    try {
      // Compute both before assigning either, so a rejected operation leaves
      // the session exactly as it was rather than half-advanced.
      const nextSynced = apply(this.syncedText, operation);
      const nextText = apply(this.currentText, applied);
      this.syncedText = nextSynced;
      this.currentText = nextText;
    } catch (error) {
      // A malformed or mis-ordered remote operation must not corrupt the
      // editor. The honest recovery is to drop it and request a full resync,
      // which the caller does by re-reading the document body.
      throw new OTOperationError(
        `Remote operation did not apply: ${(error as Error).message}`,
      );
    }

    this.currentRevision = Math.max(this.currentRevision, revision);
    return applied;
  }

  /**
   * Records that the log has folded in an operation this participant sent, and
   * advances the revision.
   *
   * `operation` is the authoritative version the log contains, which may be a
   * rebase of what was sent if another participant's operation was sequenced
   * ahead of ours. It is therefore always generated against `syncedText`,
   * because our own entries arrive after everything preceding them.
   *
   * The visible text does not move — this participant already has those
   * characters — only the baseline does. Re-deriving `pending` from the new
   * baseline leaves behind exactly the edits typed since the flush, which no
   * participant has seen. Splicing a count out of a queue could not do that:
   * once a remote rebase has folded sent and unsent work together, no count
   * identifies the boundary between them.
   */
  acknowledge(operation: TextOperation, revision: number): void {
    if (!isNoop(operation)) {
      this.syncedText = apply(this.syncedText, operation);
    }
    if (this.currentText === this.syncedText) {
      this.pendingOperation = null;
    } else {
      const remaining = diff(this.syncedText, this.currentText);
      this.pendingOperation = isNoop(remaining) ? null : remaining;
    }
    this.generation += 1;
    this.currentRevision = Math.max(this.currentRevision, revision);
  }

  /**
   * Rebases the whole session onto text produced elsewhere, e.g. after a
   * full reload or when a peer wins a three-way merge on the persisted field.
   *
   * Returns the text the local participant now has, so the editor can be reset.
   */
  reset(authoritative: string, revision: number): string {
    this.currentText = authoritative;
    this.syncedText = authoritative;
    this.currentRevision = revision;
    this.pendingOperation = null;
    this.generation += 1;
    return this.currentText;
  }
}
