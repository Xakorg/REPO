/**
 * @fileOverview Selection tracking for the editor.
 *
 * The editor is a controlled component, so the DOM selection lives outside
 * React. This module keeps the current selection as real character offsets and
 * derives the line/column range the AI context builders need. Offsets are
 * computed from the DOM text of the rendered line, which is exact because the
 * line content and the buffer are the same string.
 */

export interface SelectionOffsets {
  anchor: number;
  focus: number;
  start: number;
  end: number;
  text: string;
}

export interface SelectionContext {
  startLine: number;
  endLine: number;
  text: string;
}

export interface LineGeometry {
  /** Buffer text of every line, in order. */
  lines: string[];
  /** Absolute offset where each line starts. */
  starts: number[];
}

export function buildGeometry(content: string): LineGeometry {
  const lines = content.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return { lines, starts };
}

export function offsetOf(geometry: LineGeometry, line: number, column: number): number {
  const index = Math.max(0, Math.min(geometry.lines.length - 1, line - 1));
  const start = geometry.starts[index] ?? 0;
  return start + Math.max(0, Math.min(geometry.lines[index]?.length ?? 0, column - 1));
}

export function lineOf(geometry: LineGeometry, offset: number): { line: number; column: number } {
  let low = 0;
  let high = geometry.starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (geometry.starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - geometry.starts[low] + 1 };
}

export function lineRange(geometry: LineGeometry, start: number, end: number): { startLine: number; endLine: number } {
  return { startLine: lineOf(geometry, start).line, endLine: lineOf(geometry, end).line };
}

export function textBetween(content: string, start: number, end: number): string {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(from, Math.max(start, end));
  return content.slice(from, to);
}

/**
 * Read the live DOM selection out of the editor container and convert it to
 * buffer offsets. Returns null when the selection is empty or the container is
 * not mounted.
 */
export function readDomSelection(container: HTMLElement | null, content: string): SelectionOffsets | null {
  if (!container || typeof window === "undefined") return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;

  const geometry = buildGeometry(content);
  const pre = range.cloneRange();
  pre.selectNodeContents(container);
  pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  const end = start + range.toString().length;

  return {
    anchor: start,
    focus: end,
    start: Math.min(start, end),
    end: Math.max(start, end),
    text: range.toString(),
  };
}

/**
 * Convert a tab's tracked selection into the context the AI builders want.
 *
 * The editor is controlled, so it records the live DOM selection into
 * `selectionStart`/`selectionEnd` on every selectionchange. A collapsed
 * selection (start === end) means "caret only", which is reported as null so
 * the AI context falls back to the whole file rather than an empty string.
 */
export function readSelectionContext(
  tab: {
    content: string;
    selectionStart: number;
    selectionEnd: number;
  } | null,
): SelectionContext | null {
  if (!tab) return null;
  const length = tab.content.length;
  const start = Math.max(0, Math.min(tab.selectionStart, length));
  const end = Math.max(0, Math.min(tab.selectionEnd, length));
  if (end <= start) return null;
  const geometry = buildGeometry(tab.content);
  const from = lineOf(geometry, start);
  const to = lineOf(geometry, Math.max(start, end - 1));
  return { startLine: from.line, endLine: to.line, text: tab.content.slice(start, end) };
}

/** Build a selection context from explicit offsets. */
export function selectionFromOffsets(content: string, start: number, end: number): SelectionContext {
  const geometry = buildGeometry(content);
  const from = Math.max(0, Math.min(start, end, content.length));
  const to = Math.max(0, Math.max(start, end, 0));
  const range = lineRange(geometry, from, Math.max(from, to - 1));
  return { startLine: range.startLine, endLine: range.endLine, text: content.slice(from, to) };
}

/** Move the DOM selection to a buffer offset, used by "add selection to chat". */
export function applyDomSelection(container: HTMLElement | null, content: string, start: number, end: number): boolean {
  if (!container || typeof window === "undefined" || !container.isConnected) return false;
  const selection = window.getSelection();
  if (!selection) return false;

  const findPoint = (offset: number): { node: Node; offsetInNode: number } | null => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let consumed = 0;
    let node = walker.nextNode();
    while (node) {
      const length = node.textContent?.length ?? 0;
      if (offset <= consumed + length) return { node, offsetInNode: offset - consumed };
      consumed += length;
      node = walker.nextNode();
    }
    return null;
  };

  const from = findPoint(start);
  const to = findPoint(end);
  if (!from || !to) return false;
  const range = document.createRange();
  try {
    range.setStart(from.node, from.offsetInNode);
    range.setEnd(to.node, to.offsetInNode);
  } catch {
    return false;
  }
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/** Expand a selection outward to word boundaries, which is what double-click means. */
export function expandToWord(content: string, offset: number): { start: number; end: number } {
  const isWord = (ch: string | undefined) => Boolean(ch) && /[A-Za-z0-9_$]/.test(ch!);
  let start = Math.max(0, Math.min(offset, content.length));
  let end = start;
  if (!isWord(content[start])) {
    if (isWord(content[start + 1])) start += 1;
    else return { start, end: start + 1 };
  }
  end = start;
  while (start > 0 && isWord(content[start - 1])) start--;
  while (end < content.length && isWord(content[end])) end++;
  return { start, end };
}

/** Expand a selection to the full line, which is what Home/End+Shift means. */
export function expandToLine(content: string, offset: number): { start: number; end: number } {
  const geometry = buildGeometry(content);
  const { line } = lineOf(geometry, offset);
  const index = line - 1;
  const start = geometry.starts[index];
  const end = start + geometry.lines[index].length;
  return { start, end };
}

/** Next/previous occurrence of `needle` from `from`, wrapping. */
export function findNext(
  content: string,
  needle: string,
  from: number,
  direction: 1 | -1,
): { start: number; end: number } | null {
  if (!needle) return null;
  if (direction === 1) {
    const index = content.indexOf(needle, from);
    if (index !== -1) return { start: index, end: index + needle.length };
    const wrapped = content.indexOf(needle);
    return wrapped === -1 ? null : { start: wrapped, end: wrapped + needle.length };
  }
  const index = content.lastIndexOf(needle, Math.max(0, from - needle.length));
  if (index !== -1) return { start: index, end: index + needle.length };
  const wrapped = content.lastIndexOf(needle);
  return wrapped === -1 ? null : { start: wrapped, end: wrapped + needle.length };
}

export function countMatches(content: string, needle: string, caseSensitive: boolean): number {
  if (!needle) return 0;
  const haystack = caseSensitive ? content : content.toLowerCase();
  const term = caseSensitive ? needle : needle.toLowerCase();
  let count = 0;
  let index = haystack.indexOf(term);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(term, index + term.length);
  }
  return count;
}
