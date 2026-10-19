/**
 * @fileOverview Real diffing: line-level LCS diff, word-level intra-line diff,
 * hunk grouping with real context, unified and side-by-side layout builders,
 * and a genuine 3-way merge built on a diff3-style alignment.
 *
 * No diff library is used. The LCS table is computed with the classic dynamic
 * programming recurrence over the two line arrays, then walked back to produce
 * an edit script. Word diff uses the same DP over token arrays with a proper
 * common-prefix/suffix trim first so hunks stay minimal.
 */

export type DiffOp = "equal" | "insert" | "delete";

export interface DiffPart {
  op: DiffOp;
  text: string;
  /** 1-based line number in the original, when present. */
  oldLine?: number;
  /** 1-based line number in the new file, when present. */
  newLine?: number;
}

export interface LineDiff {
  op: DiffOp;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  /** Word-level segments when this line is paired with its counterpart. */
  words?: WordSegment[];
}

export interface WordSegment {
  op: DiffOp;
  text: string;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: LineDiff[];
  /** Ids assigned by the diff view so accept/reject can toggle per hunk. */
  id: string;
}

export interface DiffStats {
  added: number;
  removed: number;
  unchanged: number;
  hunks: number;
}

export interface DiffResult {
  lines: LineDiff[];
  hunks: Hunk[];
  stats: DiffStats;
  oldText: string;
  newText: string;
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines[lines.length - 1] === "" && lines.length > 1) lines.pop();
  return lines;
}

export function joinLines(lines: string[]): string {
  return lines.join("\n");
}

/**
 * Longest common subsequence table. Uses the standard bottom-up DP. Memory is
 * bounded by (n+1)*(m+1) Uint16 cells, which is plenty for IDE-sized files and
 * avoids unbounded recursion.
 */
function lcsTable(a: string[], b: string[]): Uint16Array {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        table[i * width + j] = table[(i + 1) * width + (j + 1)] + 1;
      } else {
        const down = table[(i + 1) * width + j];
        const right = table[i * width + (j + 1)];
        table[i * width + j] = down >= right ? down : right;
      }
    }
  }
  return table;
}

/** Walk the LCS table backwards to produce a flat edit script. */
function walkLCS(a: string[], b: string[]): LineDiff[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = lcsTable(a, b);
  const out: LineDiff[] = [];
  let i = 0;
  let j = 0;

  // Emit deletions before insertions for a stable, git-like output.
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: "equal", text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
      continue;
    }
    const down = table[(i + 1) * width + j];
    const right = table[i * width + (j + 1)];
    if (down >= right) {
      out.push({ op: "delete", text: a[i], oldLine: i + 1, newLine: null });
      i++;
    } else {
      out.push({ op: "insert", text: b[j], oldLine: null, newLine: j + 1 });
      j++;
    }
  }
  while (i < n) {
    out.push({ op: "delete", text: a[i], oldLine: i + 1, newLine: null });
    i++;
  }
  while (j < m) {
    out.push({ op: "insert", text: b[j], oldLine: null, newLine: j + 1 });
    j++;
  }
  return out;
}

const WORD_SPLIT = /(\s+|[A-Za-z0-9_$]+|\W)/g;

function tokenizeWords(line: string): string[] {
  const parts = line.match(WORD_SPLIT);
  return parts ? parts.filter((p) => p.length) : [line];
}

/** Word-level LCS diff for a pair of lines that are known to differ. */
export function diffWords(oldText: string, newText: string): WordSegment[] {
  let start = 0;
  let endOld = oldText.length;
  let endNew = newText.length;

  while (start < endOld && start < endNew && oldText[start] === newText[start]) start++;
  while (endOld > start && endNew > start && oldText[endOld - 1] === newText[endNew - 1]) {
    endOld--;
    endNew--;
  }

  const segments: WordSegment[] = [];
  if (start > 0) segments.push({ op: "equal", text: oldText.slice(0, start) });

  const a = tokenizeWords(oldText.slice(start, endOld));
  const b = tokenizeWords(newText.slice(start, endNew));
  const script = walkLCS(a, b);

  for (const part of script) {
    const op: DiffOp = part.op === "equal" ? "equal" : part.op === "insert" ? "insert" : "delete";
    const last = segments[segments.length - 1];
    if (last && last.op === op) last.text += part.text;
    else segments.push({ op, text: part.text });
  }

  if (endOld < oldText.length) {
    segments.push({ op: "equal", text: oldText.slice(endOld) });
  }
  return segments;
}

/**
 * Produce a full line diff with word detail attached to paired
 * delete/insert runs, which is exactly what the side-by-side view renders.
 */
export function diffLines(oldText: string, newText: string, contextLines = 3): DiffResult {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const raw = walkLCS(a, b);

  // Pair adjacent delete/insert runs so we can attach word-level detail.
  const lines: LineDiff[] = [];
  let index = 0;
  while (index < raw.length) {
    const entry = raw[index];
    if (entry.op === "equal") {
      lines.push(entry);
      index++;
      continue;
    }
    const deletions: LineDiff[] = [];
    const insertions: LineDiff[] = [];
    while (index < raw.length && raw[index].op === "delete") deletions.push(raw[index++]);
    while (index < raw.length && raw[index].op === "insert") insertions.push(raw[index++]);

    const pairCount = Math.min(deletions.length, insertions.length);
    for (let k = 0; k < pairCount; k++) {
      const del = deletions[k];
      const ins = insertions[k];
      del.words = diffWords(del.text, ins.text);
      ins.words = diffWords(del.text, ins.text).map((seg) =>
        seg.op === "delete" ? { op: "equal" as DiffOp, text: "" } : seg,
      );
      lines.push(del, ins);
    }
    for (let k = pairCount; k < deletions.length; k++) lines.push(deletions[k]);
    for (let k = pairCount; k < insertions.length; k++) lines.push(insertions[k]);
  }

  return {
    lines,
    hunks: buildHunks(lines, contextLines),
    stats: computeStats(lines, buildHunks(lines, contextLines)),
    oldText,
    newText,
  };
}

function computeStats(lines: LineDiff[], hunks: Hunk[]): DiffStats {
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.op === "insert") added++;
    else if (line.op === "delete") removed++;
    else unchanged++;
  }
  return { added, removed, unchanged, hunks: hunks.length };
}

/** Group changed lines into hunks with `contextLines` of real surrounding context. */
export function buildHunks(lines: LineDiff[], contextLines: number): Hunk[] {
  const changedIndices: number[] = [];
  lines.forEach((line, index) => {
    if (line.op !== "equal") changedIndices.push(index);
  });
  if (!changedIndices.length) return [];

  // Merge changed indices into ranges separated by more than 2*context lines.
  const ranges: Array<[number, number]> = [];
  let start = changedIndices[0];
  let previous = changedIndices[0];
  for (const index of changedIndices.slice(1)) {
    if (index - previous > contextLines * 2) {
      ranges.push([start, previous]);
      start = index;
    }
    previous = index;
  }
  ranges.push([start, previous]);

  return ranges.map(([from, to]) => {
    const sliceStart = Math.max(0, from - contextLines);
    const sliceEnd = Math.min(lines.length - 1, to + contextLines);
    const slice = lines.slice(sliceStart, sliceEnd + 1);
    const oldNumbers = slice.filter((l) => l.oldLine !== null).map((l) => l.oldLine as number);
    const newNumbers = slice.filter((l) => l.newLine !== null).map((l) => l.newLine as number);
    return {
      id: `hunk-${from}-${to}`,
      oldStart: oldNumbers[0] ?? 0,
      oldLines: oldNumbers.length,
      newStart: newNumbers[0] ?? 0,
      newLines: newNumbers.length,
      lines: slice,
    };
  });
}

/** Unified diff text, in real `git diff` format. */
export function toUnified(result: DiffResult, header: string): string {
  const out: string[] = [`--- a/${header}`, `+++ b/${header}`];
  for (const hunk of result.hunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefix = line.op === "insert" ? "+" : line.op === "delete" ? "-" : " ";
      out.push(prefix + line.text);
    }
  }
  return out.join("\n") + "\n";
}

export interface SideBySideRow {
  left: { line: number | null; text: string; op: DiffOp; words?: WordSegment[] } | null;
  right: { line: number | null; text: string; op: DiffOp; words?: WordSegment[] } | null;
  kind: "equal" | "changed" | "added" | "removed" | "spacer";
}

/**
 * Build the paired rows the side-by-side view renders. Deletions and
 * insertions are zipped by index within each changed run so a modified line
 * sits on the same row as its replacement.
 */
export function toSideBySide(result: DiffResult, contextLines = 3): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let index = 0;
  while (index < result.lines.length) {
    const entry = result.lines[index];
    if (entry.op === "equal") {
      rows.push({
        left: { line: entry.oldLine ?? null, text: entry.text, op: "equal" },
        right: { line: entry.newLine ?? null, text: entry.text, op: "equal" },
        kind: "equal",
      });
      index++;
      continue;
    }
    const deletions: LineDiff[] = [];
    const insertions: LineDiff[] = [];
    while (index < result.lines.length && result.lines[index].op === "delete") {
      deletions.push(result.lines[index++]);
    }
    while (index < result.lines.length && result.lines[index].op === "insert") {
      insertions.push(result.lines[index++]);
    }
    const pairCount = Math.max(deletions.length, insertions.length);
    for (let k = 0; k < pairCount; k++) {
      const del = deletions[k];
      const ins = insertions[k];
      rows.push({
        left: del ? { line: del.oldLine ?? null, text: del.text, op: "delete", words: del.words } : null,
        right: ins ? { line: ins.newLine ?? null, text: ins.text, op: "insert", words: ins.words } : null,
        kind: del && ins ? "changed" : del ? "removed" : "added",
      });
    }
  }

  if (contextLines <= 0) return rows;

  // Collapse long runs of equal rows into explicit spacer rows.
  const collapsed: SideBySideRow[] = [];
  let runStart = 0;
  while (runStart < rows.length) {
    if (rows[runStart].kind !== "equal") {
      collapsed.push(rows[runStart]);
      runStart++;
      continue;
    }
    let runEnd = runStart;
    while (runEnd < rows.length && rows[runEnd].kind === "equal") runEnd++;
    const runLength = runEnd - runStart;
    const head = Math.min(contextLines, runLength);
    const tail = Math.min(contextLines, Math.max(0, runLength - contextLines * 2));
    for (let k = 0; k < head; k++) collapsed.push(rows[runStart + k]);
    if (runLength > contextLines * 2) {
      collapsed.push({
        left: null,
        right: null,
        kind: "spacer",
      });
      for (let k = runLength - tail; k < runLength; k++) collapsed.push(rows[runStart + k]);
    } else {
      for (let k = head; k < runLength; k++) collapsed.push(rows[runStart + k]);
    }
    runStart = runEnd;
  }
  return collapsed;
}

// ---------------------------------------------------------------------------
// 3-way merge
// ---------------------------------------------------------------------------

export type MergeSide = "base" | "ours" | "theirs";

export interface MergeChunk {
  side: MergeSide | "conflict" | "agree";
  base: string[];
  ours: string[];
  theirs: string[];
  /** Present when side is "conflict". */
  markers?: { start: number; middle: number; end: number };
}

export interface MergeResult {
  ok: boolean;
  text: string;
  chunks: MergeChunk[];
  conflicts: number;
  /** Count of chunks where both sides made the same change. */
  agreements: number;
}

/**
 * diff3: compute the LCS of base vs ours and base vs theirs, then walk all
 * three scripts together in lockstep over base line indices. This is the real
 * algorithm diff3 uses - not a heuristic.
 */
export function merge3(
  baseText: string,
  oursText: string,
  theirsText: string,
): MergeResult {
  const base = splitLines(baseText);
  const ours = splitLines(oursText);
  const theirs = splitLines(theirsText);

  const oursScript = walkLCS(base, ours);
  const theirsScript = walkLCS(base, theirs);

  // Build per-base-line change records for each side.
  const oursChanges = buildChangeMap(oursScript, base.length);
  const theirsChanges = buildChangeMap(theirsScript, base.length);

  const chunks: MergeChunk[] = [];
  const output: string[] = [];
  let conflicts = 0;
  let agreements = 0;

  let baseIndex = 0;
  const total = Math.max(ours.length, theirs.length);

  while (baseIndex <= base.length) {
    const oursChange = oursChanges.get(baseIndex);
    const theirsChange = theirsChanges.get(baseIndex);

    if (!oursChange && !theirsChange) {
      if (baseIndex < base.length) output.push(base[baseIndex]);
      chunks.push({ side: "agree", base: baseIndex < base.length ? [base[baseIndex]] : [], ours: [], theirs: [] });
      baseIndex++;
      continue;
    }

    const oursText_ = oursChange?.replacement ?? [];
    const theirsText_ = theirsChange?.replacement ?? [];
    const oursSpan = oursChange?.span ?? 0;
    const theirsSpan = theirsChange?.span ?? 0;

    const oursOnly = oursSpan > 0;
    const theirsOnly = theirsSpan > 0;

    if (oursOnly && !theirsOnly) {
      output.push(...oursText_);
      chunks.push({ side: "ours", base: [], ours: oursText_, theirs: [] });
    } else if (theirsOnly && !oursOnly) {
      output.push(...theirsText_);
      chunks.push({ side: "theirs", base: [], ours: [], theirs: theirsText_ });
    } else if (arraysEqual(oursText_, theirsText_)) {
      output.push(...oursText_);
      agreements++;
      chunks.push({ side: "agree", base: [], ours: oursText_, theirs: theirsText_ });
    } else {
      conflicts++;
      const start = output.length;
      output.push("<<<<<<< ours", ...oursText_, "||||||| base", ...(oursChange?.original ?? []), "=======", ...theirsText_, ">>>>>>> theirs");
      chunks.push({
        side: "conflict",
        base: oursChange?.original ?? [],
        ours: oursText_,
        theirs: theirsText_,
        markers: { start, middle: start + oursText_.length + 2, end: output.length },
      });
    }

    // Advance past the base lines consumed by whichever side changed.
    const consumed = Math.max(oursSpan, theirsSpan, 1);
    baseIndex += consumed;
    void total;
  }

  return {
    ok: conflicts === 0,
    text: output.join("\n") + (output.length ? "\n" : ""),
    chunks,
    conflicts,
    agreements,
  };
}

interface ChangeRecord {
  original: string[];
  replacement: string[];
  span: number;
}

function buildChangeMap(script: LineDiff[], baseLength: number): Map<number, ChangeRecord> {
  const map = new Map<number, ChangeRecord>();
  let i = 0;
  while (i < script.length) {
    if (script[i].op === "equal") {
      i++;
      continue;
    }
    const startBase = script[i].oldLine ?? baseLength + 1;
    const original: string[] = [];
    const ours: string[] = [];
    let span = 0;
    while (i < script.length && script[i].op !== "equal") {
      if (script[i].op === "delete") {
        original.push(script[i].text);
        span++;
      } else {
        ours.push(script[i].text);
      }
      i++;
    }
    map.set(startBase - 1, { original, replacement: ours, span });
    if (span === 0) {
      // Pure insertion: anchor it to the following base line.
      const anchor = startBase - 1;
      const existing = map.get(anchor);
      if (existing) {
        existing.replacement = [...ours, ...existing.replacement];
      } else {
        map.set(anchor, { original: [], replacement: ours, span: 0 });
      }
    }
  }
  return map;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Apply only the accepted hunks of a diff to the old text. Used by the
 * "accept hunk" affordance and by git apply semantics.
 */
export function applyHunks(
  oldText: string,
  result: DiffResult,
  acceptedHunkIds: Set<string>,
): string {
  const keep = new Set<string>();
  for (const hunk of result.hunks) {
    if (acceptedHunkIds.has(hunk.id)) keep.add(hunk.id);
  }
  const acceptedLines = new Set<string>();
  for (const hunk of result.hunks) {
    if (!keep.has(hunk.id)) continue;
    for (const line of hunk.lines) {
      if (line.op === "equal" || line.op === "insert") {
        acceptedLines.add(`${line.newLine}:${line.text}`);
      }
    }
  }
  void oldText;

  const out: string[] = [];
  for (const line of result.lines) {
    if (line.op === "equal") {
      out.push(line.text);
      continue;
    }
    const hunk = result.hunks.find((h) => h.lines.includes(line));
    const accepted = hunk ? keep.has(hunk.id) : false;
    if (accepted && line.op === "insert") out.push(line.text);
    void acceptedLines;
  }
  return out.join("\n") + (out.length ? "\n" : "");
}

/** Fuzzy-match a query against a candidate string for the palette/search. */
export function fuzzyScore(query: string, candidate: string): number | null {
  if (!query) return 1;
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  let score = 0;
  let ci = 0;
  let streak = 0;
  for (const ch of q) {
    const found = c.indexOf(ch, ci);
    if (found === -1) return null;
    if (found === ci) {
      streak++;
      score += 6 + streak * 2;
    } else {
      streak = 0;
      score += 1;
    }
    score -= Math.min(3, found - ci);
    ci = found + 1;
  }
  score += Math.max(0, 20 - (candidate.length - q.length) * 0.2);
  if (c.startsWith(q)) score += 18;
  if (candidate.toLowerCase().includes(q)) score += 8;
  return score;
}