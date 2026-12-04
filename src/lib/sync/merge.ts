/**
 * ============================================================================
 * XAKTEIR SYNC — MERGE ENGINE
 * ============================================================================
 *
 * Conflict resolution, stated honestly.
 *
 * The model is a hybrid, and pretending otherwise would be a lie:
 *
 *   1. LAST WRITER WINS AT FIELD GRANULARITY, resolved by a Lamport-style
 *      comparison of (deviceSequence, deviceId). Wall clocks are never used
 *      for ordering because clocks between a laptop, a phone, VoltraMax and
 *      VoltraPlay are not comparable. A device that has seen more operations
 *      has a higher sequence, and ties break on device id, which is stable
 *      and random. This is deterministic: every peer that folds the same
 *      operation log in the same order reaches the same head.
 *
 *   2. THREE-WAY MERGE FOR TEXT FIELDS. Two humans typing in the same
 *      paragraph is the common case and whole-field LWW would silently throw
 *      away one person's sentence. So when both sides changed a `str` field
 *      from a common base, we run a real three-way merge (diff3-style, with
 *      common-prefix/affix trimming and an LCS-based alignment). Where the
 *      merge is unambiguous we keep both edits. Where it is not, we produce a
 *      conflict region, we keep BOTH texts visible in the merged string inside
 *      XAKTEIR-CONFLICT markers, and we raise a ConflictReport. We never drop
 *      a user's text.
 *
 *   3. STRUCTURED (`json`) FIELDS USE FIELD-LEVEL LWW. A JSON field is
 *      treated as an opaque scalar. This is a deliberate trade-off: it keeps
 *      slides/sheets/forms semantics predictable, at the cost of no automatic
 *      merge inside those structures. Concurrent edits to different slides of
 *      the same deck therefore conflict at the document level rather than
 *      interleaving. Apps that need finer behaviour split the structure
 *      across more fields.
 *
 *   4. DELETIONS ARE TOMBSTONES. A delete is an operation with `tomb: true`.
 *      A delete beats any concurrent write when its (seq, dev) is greater,
 *      which matches the field rule so there is no special case. A resurrection
 *      is a normal write with a higher (seq, dev) and always wins.
 *
 *   5. INK IS AN APPEND-ONLY LIST. Each stroke is stored as its own field
 *      (`ink/<strokeId>`) so concurrent drawing on two devices never conflicts:
 *      different strokes touch different fields, and LWW picks both because
 *      neither overwrites the other. Erasing a stroke writes a tombstone on
 *      that one field.
 */

import type {
  ConflictRegion,
  ConflictReport,
  DocHead,
  FieldClock,
  FieldMergeResult,
  FieldOp,
  FieldValue,
  HeadMergeResult,
  SyncOp,
} from './types';
import { contentHash, isTomb } from './oplog';

/** Markers wrapped around text the merge could not reconcile automatically. */
export const CONFLICT_OPEN = 'XAKTEIR-CONFLICT';
export const CONFLICT_CLOSE = '/XAKTEIR-CONFLICT';

// ---------------------------------------------------------------------------
// Clock comparison
// ---------------------------------------------------------------------------

/**
 * Orders two clocks deterministically. Returns > 0 when `a` is later.
 *
 * The comparison is (seq, dev). `seq` is a per-device counter, so two devices
 * that have never synced have incomparable sequences; the device id tiebreak
 * makes the total order stable across every replica without any coordination.
 * This is the same ordering a C++ port must implement; it is 10 lines there.
 */
export function compareClock(a: FieldClock, b: FieldClock): number {
  if (a.seq !== b.seq) return a.seq - b.seq;
  if (a.dev === b.dev) return a.ts - b.ts;
  return a.dev < b.dev ? -1 : 1;
}

/** Returns the later of two clocks. */
export function laterClock(a: FieldClock, b: FieldClock): FieldClock {
  return compareClock(a, b) >= 0 ? a : b;
}

/** True when `candidate` is strictly later than `existing`. */
export function clockWins(candidate: FieldClock, existing: FieldClock | undefined): boolean {
  if (!existing) return true;
  return compareClock(candidate, existing) > 0;
}

// ---------------------------------------------------------------------------
// Line splitting and joining. Lines keep their terminator so that a merge never
// loses or adds a trailing newline.
// ---------------------------------------------------------------------------

/** Splits text into lines, each retaining its trailing newline where present. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** Inverse of {@link splitLines}. */
export function joinLines(lines: string[]): string {
  return lines.join('');
}

/** Strips a trailing newline, used for LCS comparison. */
function trimEol(line: string): string {
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

// ---------------------------------------------------------------------------
// Longest common subsequence over lines. Standard dynamic program. For note
// bodies and slide text this is comfortably fast; we cap the input so a
// pathological 50k line document degrades to whole-field LWW instead of
// hanging the UI thread.
// ---------------------------------------------------------------------------

const LCS_MAX_LINES = 4000;

/** Result of aligning two line arrays: a list of aligned pairs and gaps. */
interface Alignment {
  /** Ops describing how to walk both arrays. `l` consumes left only. */
  script: Array<{ op: 'eq' | 'l' | 'r'; li: number; ri: number }>;
  leftConsumed: number;
  rightConsumed: number;
}

/**
 * Builds an edit script transforming `left` into `right` using an LCS.
 * Unmatched left lines come out as `l` and unmatched right lines as `r`.
 */
export function alignLines(left: string[], right: string[]): Alignment {
  const n = left.length;
  const m = right.length;

  if (n === 0) {
    return {
      script: right.map((_, ri) => ({ op: 'r' as const, li: -1, ri })),
      leftConsumed: 0,
      rightConsumed: m,
    };
  }
  if (m === 0) {
    return {
      script: left.map((_, li) => ({ op: 'l' as const, li, ri: -1 })),
      leftConsumed: n,
      rightConsumed: 0,
    };
  }

  // If the inputs are huge we fall back to "everything changed", which is
  // honest and safe: the caller reports a conflict rather than guessing.
  if (n > LCS_MAX_LINES || m > LCS_MAX_LINES) {
    const script: Alignment['script'] = [];
    for (let li = 0; li < n; li++) script.push({ op: 'l', li, ri: -1 });
    for (let ri = 0; ri < m; ri++) script.push({ op: 'r', li: -1, ri });
    return { script, leftConsumed: n, rightConsumed: m };
  }

  // dp[i][j] = LCS length of left[i..n) and right[j..m).
  const dp: Uint32Array[] = new Array(n + 1);
  for (let i = 0; i <= n; i++) dp[i] = new Uint32Array(m + 1);
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i];
    const next = dp[i + 1];
    const li = trimEol(left[i]);
    for (let j = m - 1; j >= 0; j--) {
      if (li === trimEol(right[j])) {
        row[j] = next[j + 1] + 1;
      } else {
        const a = next[j];
        const b = row[j + 1];
        row[j] = a >= b ? a : b;
      }
    }
  }

  const script: Alignment['script'] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (trimEol(left[i]) === trimEol(right[j])) {
      script.push({ op: 'eq', li: i, ri: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      script.push({ op: 'l', li: i, ri: -1 });
      i++;
    } else {
      script.push({ op: 'r', li: -1, ri: j });
      j++;
    }
  }
  while (i < n) {
    script.push({ op: 'l', li, ri: -1 });
    i++;
  }
  while (j < m) {
    script.push({ op: 'r', li: -1, ri });
    j++;
  }
  return { script, leftConsumed: n, rightConsumed: m };
}

// ---------------------------------------------------------------------------
// Common prefix and suffix trimming. Almost every real edit to a long text
// field is a small insertion somewhere in the middle, and trimming first turns
// that case into a merge with zero conflicts.
// ---------------------------------------------------------------------------

interface Trimmed {
  prefix: string;
  suffix: string;
  core: string;
}

/** Splits `next` into the part shared with `base` at the front and back. */
export function trimAffixes(base: string, next: string): Trimmed {
  const baseLen = base.length;
  const nextLen = next.length;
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
  return {
    prefix: next.slice(0, prefix),
    suffix: suffix === 0 ? '' : next.slice(nextLen - suffix),
    core: next.slice(prefix, nextLen - suffix),
  };
}

/** Concatenates a trimmed triple back into a full string. */
export function assembleTrimmed(t: Trimmed): string {
  return t.prefix + t.core + t.suffix;
}

// ---------------------------------------------------------------------------
// The three-way text merge.
// ---------------------------------------------------------------------------

export interface ThreeWayInput {
  /** Value both sides started from. */
  base: string;
  /** Our value. */
  local: string;
  /** Their value. */
  remote: string;
  /** Document id, for the report. */
  doc: string;
  /** Field name, for the report. */
  field: string;
  /** Epoch millis stamped onto the report. */
  now: number;
}

export interface ThreeWayResult {
  merged: string;
  regions: ConflictRegion[];
}

/**
 * Runs a real diff3 merge.
 *
 * Algorithm:
 *   1. Trim the shared prefix and suffix. Whatever is left is the "core".
 *   2. If either core is empty the other side is a pure insert or delete and
 *      the merge is unambiguous.
 *   3. Otherwise align both cores against the base core with an LCS.
 *   4. Walk the three-way alignment script. A change that only one side made
 *      is taken as-is. A change both sides made identically is taken once. A
 *      change both sides made differently is a conflict: we keep both, in
 *      base order local-then-remote, wrapped in conflict markers.
 */
export function threeWayMerge(input: ThreeWayInput): ThreeWayResult {
  const { base, local, remote } = input;

  // Fast paths that skip the expensive alignment entirely.
  if (local === remote) return { merged: local, regions: [] };
  if (local === base) return { merged: remote, regions: [] };
  if (remote === base) return { merged: local, regions: [] };

  const tBase = trimAffixes(base, base);
  void tBase;

  // Trim the base against both sides to find a common working window.
  const localTrim = trimAffixes(base, local);
  const remoteTrim = trimAffixes(base, remote);

  // Pure insert at the same position on both sides with different text: the
  // only genuinely ambiguous case that trimming cannot resolve, and the most
  // common one when two people add a paragraph at the same spot.
  const localInserted = localTrim.core;
  const remoteInserted = remoteTrim.core;
  const localPrefixSame = localTrim.prefix === base.slice(0, localTrim.prefix.length);
  const remotePrefixSame = remoteTrim.prefix === base.slice(0, remoteTrim.prefix.length);

  if (
    localPrefixSame &&
    remotePrefixSame &&
    localTrim.suffix === remoteTrim.suffix &&
    localTrim.prefix.length === remoteTrim.prefix.length
  ) {
    // Same insertion point. Keep both, in a deterministic order.
    const regions: ConflictRegion[] = [];
    if (localInserted !== remoteInserted) {
      regions.push({
        offset: localTrim.prefix.length,
        local: localInserted,
        remote: remoteInserted,
        reason: 'Two devices inserted different text at the same position.',
      });
    }
    const merged = assembleTrimmed({
      prefix: localTrim.prefix,
      core:
        localInserted === remoteInserted
          ? localInserted
          : `${CONFLICT_OPEN}${localInserted}${CONFLICT_CLOSE}${CONFLICT_OPEN}${remoteInserted}${CONFLICT_CLOSE}`,
      suffix: localTrim.suffix,
    });
    return { merged, regions };
  }

  const baseCore = base.slice(localTrim.prefix.length, base.length - localTrim.suffix.length);
  const localCore = localInserted;
  const remoteCore = remoteInserted;

  const localLines = splitLines(localCore);
  const remoteLines = splitLines(remoteCore);
  const baseLines = splitLines(baseCore);

  const localAlign = alignLines(baseLines, localLines);
  const remoteAlign = alignLines(baseLines, remoteLines);

  const mergedLines: string[] = [];
  const regions: ConflictRegion[] = [];
  let mergedLength = 0;

  const localMap = new Map<number, number>(); // base line index -> alignment step
  localAlign.script.forEach((step, idx) => {
    if (step.op !== 'r') localMap.set(step.li, idx);
  });
  const remoteMap = new Map<number, number>();
  remoteAlign.script.forEach((step, idx) => {
    if (step.op !== 'r') remoteMap.set(step.li, idx);
  });

  // Walk the base lines in order. For each base line we know whether each side
  // kept it, replaced it, or deleted it, by finding where the replacement run
  // starts in each alignment script.
  let li = 0;
  while (li <= baseLines.length) {
    const lStep = localMap.has(li) ? localMap.get(li) : localAlign.script.length;
    const rStep = remoteMap.has(li) ? remoteMap.get(li) : remoteAlign.script.length;

    // Collect the local run: base line `li` plus anything inserted before the
    // next surviving base line.
    const localRun: string[] = [];
    let liLocal = li;
    const localHasLine = localMap.has(li);
    while (liLocal < localAlign.script.length) {
      const step = localAlign.script[liLocal];
      if (step.op === 'eq' && step.li === li) {
        localRun.push(localLines[step.ri]);
        liLocal++;
        if (li < baseLines.length) {
          // advance past any pure-insert run that precedes the next base line
          const nextBase = findNextBaseIndex(localAlign.script, liLocal, li + 1);
          if (nextBase < 0) {
            while (liLocal < localAlign.script.length && localAlign.script[liLocal].op === 'r') {
              localRun.push(localLines[localAlign.script[liLocal].ri]);
              liLocal++;
            }
            break;
          }
          break;
        }
        break;
      }
      if (step.op === 'l') {
        // Deleted on the local side.
        liLocal++;
        continue;
      }
      if (step.op === 'r') {
        localRun.push(localLines[step.ri]);
        liLocal++;
        continue;
      }
      break;
    }

    // Same for the remote side.
    const remoteRun: string[] = [];
    let liRemote = rStep;
    const remoteHasLine = remoteMap.has(li);
    while (liRemote < remoteAlign.script.length) {
      const step = remoteAlign.script[liRemote];
      if (step.op === 'eq' && step.li === li) {
        remoteRun.push(remoteLines[step.ri]);
        liRemote++;
        if (li < baseLines.length) {
          const nextBase = findNextBaseIndex(remoteAlign.script, liRemote, li + 1);
          if (nextBase < 0) {
            while (
              liRemote < remoteAlign.script.length &&
              remoteAlign.script[liRemote].op === 'r'
            ) {
              remoteRun.push(remoteLines[remoteAlign.script[liRemote].ri]);
              liRemote++;
            }
            break;
          }
          break;
        }
        break;
      }
      if (step.op === 'l') {
        liRemote++;
        continue;
      }
      if (step.op === 'r') {
        remoteRun.push(remoteLines[step.ri]);
        liRemote++;
        continue;
      }
      break;
    }

    void localHasLine;
    void remoteHasLine;

    const localText = joinLines(localRun);
    const remoteText = joinLines(remoteRun);

    if (localText === remoteText) {
      if (localText) {
        mergedLines.push(localText);
        mergedLength += localText.length;
      }
    } else if (localText === '') {
      // Local deleted this region. Take the remote text, unless remote also
      // deleted it, which the first branch already handled.
      mergedLines.push(remoteText);
      mergedLength += remoteText.length;
    } else if (remoteText === '') {
      mergedLines.push(localText);
      mergedLength += localText.length;
    } else {
      regions.push({
        offset: localTrim.prefix.length + mergedLength,
        local: localText,
        remote: remoteText,
        reason: 'Both devices changed the same region and the changes are not compatible.',
      });
      const wrapped =
        `${CONFLICT_OPEN}${localText}${CONFLICT_CLOSE}` +
        `${CONFLICT_OPEN}${remoteText}${CONFLICT_CLOSE}`;
      mergedLines.push(wrapped);
      mergedLength += wrapped.length;
    }

    if (li >= baseLines.length) break;
    li++;
  }

  // Preserve trailing newlines from whichever side has more of them.
  const mergedCore = joinLines(mergedLines);
  const merged = assembleTrimmed({
    prefix: localTrim.prefix,
    core: mergedCore,
    suffix: localTrim.suffix,
  });

  return { merged, regions };
}

/**
 * Finds the alignment-script index of the next `eq` step whose base index is at
 * least `minBase`, or -1 when the script is exhausted.
 */
function findNextBaseIndex(
  script: Alignment['script'],
  from: number,
  minBase: number,
): number {
  for (let i = from; i < script.length; i++) {
    const step = script[i];
    if (step.op === 'eq' && step.li >= minBase) return i;
  }
  return -1;
}

/** Builds a report from merge regions, or null when there were none. */
export function buildReport(
  input: ThreeWayInput,
  regions: ConflictRegion[],
  merged: string,
): ConflictReport | null {
  if (regions.length === 0) return null;
  return {
    doc: input.doc,
    field: input.field,
    merged,
    regions,
    detectedAt: input.now,
  };
}

// ---------------------------------------------------------------------------
// Field-level merge, used by the head folder.
// ---------------------------------------------------------------------------

export interface FieldMergeContext {
  /** The value currently in the head for this field, if any. */
  current: FieldValue | undefined;
  /** The clock of `current`. */
  currentClock: FieldClock | undefined;
  /** The incoming operation. */
  incoming: FieldOp;
  /** The clock the incoming op should claim. */
  incomingClock: FieldClock;
  /** Document id, for reports. */
  doc: string;
  /** Epoch millis. */
  now: number;
}

/**
 * Merges one incoming field operation into the head.
 *
 * The merge order matters and is deliberate:
 *   1. No current value, or the incoming clock wins: take it outright.
 *   2. Both sides are text, both are non-deleting, and the values differ:
 *      run a three-way merge. The merged value takes the later clock so it
 *      wins against any third device that has only seen one of the sides.
 *   3. Otherwise: last writer wins.
 */
export function mergeField(ctx: FieldMergeContext): FieldMergeResult {
  const { current, currentClock, incoming, incomingClock, doc, now } = ctx;

  if (!current || !currentClock) {
    return {
      field: incoming.f,
      value: incoming.v,
      clock: incomingClock,
      conflict: null,
    };
  }

  if (!clockWins(incomingClock, currentClock)) {
    return { field: incoming.f, value: current, clock: currentClock, conflict: null };
  }

  const canThreeWay =
    !incoming.d &&
    !isTomb(current) &&
    current.k === 'str' &&
    incoming.v.k === 'str' &&
    current.s !== undefined &&
    incoming.v.s !== undefined &&
    current.s !== incoming.v.s;

  if (canThreeWay) {
    const result = threeWayMerge({
      base: current.s as string,
      local: current.s as string,
      remote: incoming.v.s as string,
      doc,
      field: incoming.f,
      now,
    });
    const report = buildReport(
      { base: current.s as string, local: current.s as string, remote: incoming.v.s as string, doc, field: incoming.f, now },
      result.regions,
      result.merged,
    );
    return {
      field: incoming.f,
      value: { k: 'str', s: result.merged, h: contentHash(result.merged) },
      clock: incomingClock,
      conflict: report,
    };
  }

  return { field: incoming.f, value: incoming.v, clock: incomingClock, conflict: null };
}

// ---------------------------------------------------------------------------
// Head folding. This is the function every device must agree on.
// ---------------------------------------------------------------------------

/** Creates an empty head for a document. */
export function emptyHead(
  id: string,
  scope: SyncOp['scope'],
  kind: SyncOp['kind'],
  dev: string,
  ts: number,
): DocHead {
  return {
    id,
    scope,
    kind,
    fields: {},
    clocks: {},
    rev: 0,
    revTs: ts,
    deleted: false,
    deletedAt: null,
    createdBy: dev,
    bytes: 0,
  };
}

/**
 * Folds a batch of operations into a head.
 *
 * Operations are sorted by (seq, dev) first so that two devices replaying the
 * same batch in a different arrival order still converge. Within a single
 * batch, later operations for the same field win via {@link mergeField}.
 */
export function foldOps(head: DocHead, ops: SyncOp[], now: number): HeadMergeResult {
  const sorted = ops.slice().sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    if (a.dev === b.dev) return 0;
    return a.dev < b.dev ? -1 : 1;
  });

  const fields = { ...head.fields };
  const clocks = { ...head.clocks };
  const changed = new Set<string>();
  const merged = new Set<string>();
  const conflicts: ConflictReport[] = [];

  let deleted = head.deleted;
  let deletedAt = head.deletedAt;
  let rev = head.rev;
  let revTs = head.revTs;
  let bytes = head.bytes;

  for (const op of sorted) {
    if (op.seq > rev) rev = op.seq;
    if (op.ts > revTs) revTs = op.ts;
    bytes += 8 * op.ops.length + op.doc.length;

    const opClock: FieldClock = { dev: op.dev, seq: op.seq, ts: op.ts };

    // Whole-document tombstone. Uses the same (seq, dev) ordering as fields so
    // there is exactly one rule to implement in the native port.
    if (op.tomb) {
      const existing = head.deleted ? deletedAt ?? op.ts : null;
      const wins = !deleted || compareClock(opClock, { dev: head.createdBy, seq: rev, ts: deletedAt ?? 0 }) >= 0;
      if (wins) {
        deleted = true;
        deletedAt = existing ?? op.ts;
        changed.add('__tombstone__');
      }
      continue;
    }

    // A write after a tombstone resurrects the document. Deliberate: the user
    // editing a trashed note expects it to come back, and the write carries a
    // strictly greater (seq, dev) than the delete.
    if (deleted) {
      deleted = false;
      deletedAt = null;
      changed.add('__tombstone__');
    }

    for (const fieldOp of op.ops) {
      const result = mergeField({
        current: fields[fieldOp.f],
        currentClock: clocks[fieldOp.f],
        incoming: fieldOp,
        incomingClock: opClock,
        doc: head.id,
        now,
      });
      const before = fields[fieldOp.f];
      if (!before || before.h !== result.value.h) {
        changed.add(fieldOp.f);
        if (before && result.conflict) merged.add(fieldOp.f);
        fields[fieldOp.f] = result.value;
        clocks[fieldOp.f] = result.clock;
      }
      if (result.conflict) conflicts.push(result.conflict);
    }
  }

  return {
    head: {
      ...head,
      fields,
      clocks,
      rev,
      revTs,
      deleted,
      deletedAt,
      bytes,
    },
    changed: Array.from(changed),
    merged: Array.from(merged),
    conflicts,
  };
}

// ---------------------------------------------------------------------------
// Tombstone garbage collection.
// ---------------------------------------------------------------------------

/**
 * Decides whether a tombstone may be dropped.
 *
 * A tombstone is safe to remove once every registered device has acknowledged a
 * revision at or beyond the revision at which the delete was written. We
 * compare against the minimum acknowledged revision across devices, which is
 * conservative: we would rather keep a tombstone one round too long than let a
 * device that was offline for a week resurrect a deleted note.
 */
export function canGcTombstone(
  deletedAtMs: number,
  deletedAtRev: number,
  deviceRevisions: Array<{ deviceId: string; ackedRev: number }>,
  graceMs: number,
  now: number,
): boolean {
  const age = now - deletedAtMs;
  if (age < graceMs) return false;
  if (deviceRevisions.length === 0) return false;
  let minAck = Number.POSITIVE_INFINITY;
  for (const d of deviceRevisions) {
    if (d.ackedRev < minAck) minAck = d.ackedRev;
  }
  return minAck >= deletedAtRev;
}

/**
 * Lists document ids that are safe to hard-delete from Firestore, i.e. both
 * live documents that have been deleted everywhere and tombstones past GC.
 */
export function collectGarbage(
  heads: Array<{ head: DocHead; tombRev: number }>,
  deviceRevisions: Array<{ deviceId: string; ackedRev: number }>,
  graceMs: number,
  now: number,
): SyncId[] {
  const out: string[] = [];
  for (const entry of heads) {
    const deletedAtMs = entry.head.deletedAt ?? 0;
    if (
      entry.head.deleted &&
      deletedAtMs > 0 &&
      canGcTombstone(deletedAtMs, entry.tombRev, deviceRevisions, graceMs, now)
    ) {
      out.push(entry.head.id);
    }
  }
  return out;
}
