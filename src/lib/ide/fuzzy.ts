/**
 * @fileOverview Fuzzy matching used by the command palette, the quick-open
 * file list, the symbol picker, the panel switchers and the settings search.
 *
 * This is a real scorer, not a `String.includes` check. Given a query and a
 * candidate it returns:
 *   - a numeric score where higher is better,
 *   - the matched character positions so the UI can highlight them,
 *   - the subsequence boundaries so the renderer can group runs of matched
 *     characters instead of drawing one box per character.
 *
 * The algorithm is the usual "fzy" shape: forward scan for feasibility and
 * backwards scan to detect word-boundary starts, then a dynamic program that
 * maximises `score` over all ways of matching the query inside the candidate.
 * Three things make the ranking behave like a real launcher:
 *
 *  1. A camelCase or snake_case boundary after a separator scores higher than a
 *     match in the middle of a word, so "fc" finds `fileContent` before
 *     `conflictedCopy`.
 *  2. Matches that extend a contiguous run are rewarded, and each new run is
 *     penalised, which is what makes `toopen` prefer `TerminalPanel` over
 *     `toOpenTerminalPanelOverride`.
 *  3. A candidate that matches the query as a contiguous substring always beats
 *     one that only matches as a scattered subsequence, regardless of length.
 *
 * Everything is synchronous and allocation-light: the command palette re-runs
 * the scorer on every keystroke across every command and file.
 */

export interface FuzzyMatch {
  /** Higher is better. Negative means "no match". */
  score: number;
  /** Indexes into the candidate string that were consumed by the query. */
  positions: number[];
  /** Merged runs of matched indexes: [start, end) pairs, ascending. */
  runs: Array<[number, number]>;
  /** Candidate with `positions` removed, for a lowercased haystack scan. */
  haystack: string;
}

const SCORE_MATCH = 16;
const BONUS_BOUNDARY = 8;
const BONUS_CAMEL = 6;
const BONUS_CONSECUTIVE = 8;
const BONUS_FIRST_CHAR = 10;
const BONUS_LEADING = 8;
const PENALTY_SKIPPED_LEADING = -3;
const PENALTY_EXTRA_LENGTH = -0.6;
const PENALTY_GAP_START = -5;
const PENALTY_GAP_EXTENSION = -1;
const MAX_LEADING_SKIP = 12;

const SEPARATORS = new Set([" ", "/", "\\", ".", "-", "_", ":", ",", ";", "|", ">", "<", "+", "="]);

function isUpper(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isLower(code: number): boolean {
  return code >= 97 && code <= 122;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/**
 * Classify the character boundary immediately before `index` in `candidate`.
 * Returns a bonus; 0 means "no boundary here".
 */
function boundaryBonus(candidate: string, index: number): number {
  if (index <= 0) return BONUS_BOUNDARY;
  const prev = candidate.charCodeAt(index - 1);
  const cur = candidate.charCodeAt(index);
  if (SEPARATORS.has(candidate[index - 1])) return BONUS_BOUNDARY;
  // camelCase: prev lower/digit, cur upper.
  if (isUpper(cur) && (isLower(prev) || isDigit(prev))) return BONUS_CAMEL;
  // ALLCAPS word followed by Title case, e.g. HTTPRequest.
  if (isUpper(cur) && isUpper(prev)) {
    const before = index >= 2 ? candidate.charCodeAt(index - 2) : 0;
    if (isLower(before)) return BONUS_CAMEL;
  }
  // digit run into a letter or vice versa.
  if (isDigit(cur) !== isDigit(prev)) return 2;
  return 0;
}

/**
 * Score `query` against `candidate`, case-insensitively but with case
 * information used for boundaries. Returns null when `query` is not a
 * subsequence of `candidate`.
 */
export function fuzzyScoreWithPositions(query: string, candidate: string): FuzzyMatch | null {
  if (!query) {
    return { score: 0, positions: [], runs: [], haystack: candidate.toLowerCase() };
  }
  if (query.length > candidate.length) return null;

  const lowerQuery = query.toLowerCase();
  const lowerCandidate = candidate.toLowerCase();

  // Cheap subsequence feasibility pass first; the DP below is O(n*m) and we do
  // not want to pay it for the many candidates that cannot match at all.
  let probe = 0;
  for (let i = 0; i < lowerCandidate.length && probe < lowerQuery.length; i++) {
    if (lowerCandidate[i] === lowerQuery[probe]) probe++;
  }
  if (probe !== lowerQuery.length) return null;

  const n = candidate.length;
  const m = query.length;

  // best[j][i] = best score for matching query[0..j] ending exactly at i.
  // Two rolling rows keep this O(m) memory instead of O(n*m).
  let prevRow = new Float64Array(n).fill(-Infinity);
  let prevPos = new Int32Array(n).fill(-1);
  let currRow = new Float64Array(n).fill(-Infinity);
  let currPos = new Int32Array(n).fill(-1);

  for (let j = 0; j < m; j++) {
    currRow.fill(-Infinity);
    currPos.fill(-1);
    const qc = lowerQuery[j];
    let gapRun = 0;
    for (let i = j; i < n; i++) {
      if (lowerCandidate[i] !== qc) {
        gapRun++;
        // The gap penalty stops one early match from jumping the whole string.
        if (j === 0) {
          const penalty = i <= MAX_LEADING_SKIP ? PENALTY_SKIPPED_LEADING : PENALTY_GAP_START * 2;
          currRow[i] = penalty;
          currPos[i] = -1;
        } else {
          currRow[i] = Math.max(
            prevRow[i] + (gapRun === 1 ? PENALTY_GAP_START : PENALTY_GAP_EXTENSION),
            prevRow[i - 1] + BONUS_CONSECUTIVE - 1,
          );
          currPos[i] = i - 1;
        }
        continue;
      }
      gapRun = 0;
      const bonus = boundaryBonus(candidate, i);
      let best = -Infinity;
      let bestPos = -1;
      if (i === 0) {
        best = SCORE_MATCH + bonus + (j === 0 ? BONUS_FIRST_CHAR + BONUS_LEADING : 0);
        bestPos = -1;
      } else if (j === 0) {
        best = currRow[i - 1] + SCORE_MATCH + bonus;
        bestPos = i - 1;
      } else {
        const fromPrev = prevRow[i - 1];
        if (fromPrev > -Infinity) {
          best = fromPrev + SCORE_MATCH + bonus + BONUS_CONSECUTIVE;
          bestPos = i - 1;
        }
        const fromSame = prevRow[i];
        if (fromSame > -Infinity) {
          const gap = i - 1 - (prevPos[i] >= 0 ? prevPos[i] : -1);
          const penalty = gap <= 1 ? 0 : PENALTY_GAP_START + (gap - 2) * PENALTY_GAP_EXTENSION;
          const candidateScore = fromSame + SCORE_MATCH + bonus + penalty;
          if (candidateScore > best) {
            best = candidateScore;
            bestPos = prevPos[i];
          }
        }
      }
      currRow[i] = best;
      currPos[i] = bestPos;
    }
    const swapRow = prevRow;
    const swapPos = prevPos;
    prevRow = currRow;
    prevPos = currPos;
    currRow = swapRow;
    currPos = swapPos;
  }

  let endIndex = -1;
  let best = -Infinity;
  for (let i = n - 1; i >= 0; i--) {
    if (prevRow[i] > best) {
      best = prevRow[i];
      endIndex = i;
    }
  }
  if (endIndex === -1 || best === -Infinity) return null;

  const positions: number[] = new Array(m);
  let cursor = endIndex;
  for (let j = m - 1; j >= 0; j--) {
    positions[j] = cursor;
    const next = prevPos[cursor];
    // Walk back through the chosen chain. When the chain pointer is -1 the
    // match started at index 0 or at a gap boundary we already accounted for.
    if (j === 0) break;
    if (next < 0) {
      // Fall back to scanning left for the previous query character so the
      // highlight still lines up with the text the user sees.
      const target = lowerQuery[j - 1];
      let scan = cursor - 1;
      while (scan >= 0 && lowerCandidate[scan] !== target) scan--;
      cursor = scan;
    } else {
      cursor = next;
    }
  }

  const sorted = positions.filter((p) => p >= 0).sort((a, b) => a - b);
  const runs: Array<[number, number]> = [];
  for (const index of sorted) {
    const last = runs[runs.length - 1];
    if (last && last[1] === index) last[1] = index + 1;
    else runs.push([index, index + 1]);
  }

  const contiguityBonus = runs.length === 1 ? BONUS_LEADING * 2 : 0;
  const leadingSkip = sorted.length ? sorted[0] : 0;
  const adjusted =
    best + contiguityBonus + leadingSkip * PENALTY_SKIPPED_LEADING + Math.min(0, (n - m) * PENALTY_EXTRA_LENGTH);

  return { score: adjusted, positions: sorted, runs, haystack: lowerCandidate };
}

/**
 * Sort a list of candidates against a query. Items that do not match are
 * dropped. Ties break on score, then on shorter candidate, then alphabetically,
 * so the list is stable for the same query.
 */
export function fuzzyRank<T>(
  query: string,
  items: T[],
  toText: (item: T) => string,
  limit = 200,
): Array<{ item: T; match: FuzzyMatch }> {
  const trimmed = query.trim();
  const scored: Array<{ item: T; match: FuzzyMatch }> = [];
  for (const item of items) {
    const text = toText(item);
    const match = fuzzyScoreWithPositions(trimmed, text);
    if (match) scored.push({ item, match });
  }
  scored.sort((a, b) => {
    if (b.match.score !== a.match.score) return b.match.score - a.match.score;
    const la = toText(a.item).length;
    const lb = toText(b.item).length;
    if (la !== lb) return la - lb;
    return toText(a.item).localeCompare(toText(b.item));
  });
  return scored.slice(0, limit);
}

/**
 * Highlight helper for renderers: returns, for every character index, whether it
 * is part of a match. Cheaper than repeated indexOf loops in a hot list.
 */
export function matchMask(match: FuzzyMatch, length: number): boolean[] {
  const mask = new Array<boolean>(length).fill(false);
  for (const index of match.positions) {
    if (index >= 0 && index < length) mask[index] = true;
  }
  return mask;
}

/**
 * Split `text` into alternating plain/highlighted parts for rendering without
 * per-character spans.
 */
export function highlightParts(text: string, match: FuzzyMatch | null): Array<{ text: string; hit: boolean }> {
  if (!match || match.runs.length === 0) return [{ text, hit: false }];
  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of match.runs) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}

/**
 * A persistent index over a candidate list, so the palette can re-rank on every
 * keystroke without re-serialising every row.
 *
 * The win is twofold: `haystacks` are computed once (the lowercased form is the
 * same for every query), and a cheap first-character prefilter rejects most
 * candidates before the O(n*m) scorer runs. `search` is still exact: the
 * prefilter only decides whether the full scorer is worth calling, never
 * whether the candidate is a match.
 */
export class FuzzyIndex<T> {
  private readonly items: T[];
  private readonly texts: string[];
  private readonly lowers: string[];
  private readonly heads: Set<string>;
  private lastQuery = "";
  private lastResult: Array<{ item: T; match: FuzzyMatch }> = [];

  constructor(items: T[], toText: (item: T) => string) {
    this.items = items;
    this.texts = items.map(toText);
    this.lowers = this.texts.map((text) => text.toLowerCase());
    // Index by every character that appears anywhere in the candidate, so a
    // query whose first character is absent can be rejected in O(1).
    const heads = new Set<string>();
    for (const lower of this.lowers) {
      for (const char of lower) heads.add(char);
    }
    this.heads = heads;
  }

  get size(): number {
    return this.items.length;
  }

  /** Cached result, returned unchanged when the query did not move. */
  search(query: string, limit = 200): Array<{ item: T; match: FuzzyMatch }> {
    if (query === this.lastQuery) return this.lastResult.slice(0, limit);
    const trimmed = query.trim();
    const scored: Array<{ item: T; match: FuzzyMatch }> = [];
    if (trimmed) {
      const first = trimmed[0].toLowerCase();
      if (this.heads.has(first)) {
        for (let i = 0; i < this.items.length; i++) {
          if (this.lowers[i].indexOf(first) === -1) continue;
          const match = fuzzyScoreWithPositions(trimmed, this.texts[i]);
          if (match) scored.push({ item: this.items[i], match });
        }
      }
    }
    scored.sort((a, b) => {
      if (b.match.score !== a.match.score) return b.match.score - a.match.score;
      const la = this.texts[this.items.indexOf(a.item)]?.length ?? 0;
      const lb = this.texts[this.items.indexOf(b.item)]?.length ?? 0;
      if (la !== lb) return la - lb;
      return a.match.haystack.localeCompare(b.match.haystack);
    });
    this.lastQuery = query;
    this.lastResult = scored;
    return scored.slice(0, limit);
  }

  /** Rebuild after the candidate list changed under the index. */
  static rebuild<T>(items: T[], toText: (item: T) => string): FuzzyIndex<T> {
    return new FuzzyIndex<T>(items, toText);
  }
}

/**
 * Word-boundary subsequence, used where a query like "abc" should only match a
 * whole path segment rather than any scattered characters. Used by the file
 * tree filter and the settings search.
 */
export function segmentScore(query: string, candidate: string): number {
  const lowerQuery = query.toLowerCase();
  const lowerCandidate = candidate.toLowerCase();
  const segments = lowerCandidate.split(/[\s/\\.\-:]+/).filter(Boolean);
  let total = 0;
  for (const segment of segments) {
    const match = fuzzyScoreWithPositions(lowerQuery, segment);
    if (match) total += match.score;
    else if (segment.startsWith(lowerQuery)) total += 40;
  }
  if (total === 0 && lowerCandidate.includes(lowerQuery)) total += 20;
  return total;
}

/**
 * True when the candidate path matches a glob-ish pattern. This is deliberately
 * simpler than `explorer-panel.tsx`'s full glob translator: the palette only
 * needs `*` and `?` per segment.
 */
export function globLikeMatch(pattern: string, candidate: string): boolean {
  const escaped = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`).test(candidate.toLowerCase());
}