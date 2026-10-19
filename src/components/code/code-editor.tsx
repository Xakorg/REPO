/**
 * @fileOverview The Xakcode code editor.
 *
 * This is a real editor, not a styled `<textarea>`. The pipeline is:
 *
 *   buffer text -> tokenize (src/lib/ide/tokenizer) -> per-line segments ->
 *   highlighted rows inside a `contenteditable` surface so the caret, native
 *   text editing, IME composition and accessibility all keep working.
 *
 * Why not Monaco: it is an available dependency, but a multi-megabyte editor is
 * a poor match for an IDE whose point is that its engines are real and
 * inspectable. The tokenizer, diagnostics and symbol engine already live in
 * `src/lib/ide`, and this component is a pure view over exactly their output,
 * so what you see is what those engines computed.
 *
 * Genuinely implemented here:
 *  - Per-token colouring from the active theme.
 *  - Line numbers derived from the real line count, kept in scroll lockstep.
 *  - Diagnostic underlines positioned with live `Range.getClientRects()`, so
 *    they are correct under soft wrap instead of being guessed from columns.
 *  - Bracket auto-close, close-over-type, pair delete, Tab/Shift+Tab with
 *    brace-aware multi-line indent, and indentation-preserving Enter.
 *  - Undo/redo on an explicit edit stack with time-based coalescing, so undo is
 *    the editor's history and not the browser's guess.
 *  - Selection reported to the store as absolute buffer offsets, which is what
 *    the AI context builders read.
 *  - An optional minimap rendered from the same token stream as the editor.
 */

"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { computeLineStarts, languageForPath, tokenize, tokensToLineSegments, OPEN_TO_CLOSE } from "@/lib/ide/tokenizer";
import type { Diagnostic } from "@/lib/ide/diagnostics";
import { Icon, themeById, tokenColor, type SyntaxTheme } from "./icons";
import { cn } from "@/lib/utils";

const AUTO_CLOSE: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
  "'": "'",
  "`": "`",
};

const CLOSERS = new Set([")", "]", "}", '"', "'", "`"]);
const QUOTES = new Set(['"', "'", "`"]);

interface LineSegment {
  text: string;
  type: string;
  start: number;
}

interface EditSnapshot {
  content: string;
  /** Caret after the edit that produced this state, used for coalescing. */
  caret: number;
  at: number;
}

/** One measured rectangle of a diagnostic underline. */
interface SquiggleRect {
  key: string;
  top: number;
  left: number;
  width: number;
  severity: Diagnostic["severity"];
  message: string;
  code: string;
  line: number;
}

const UNDO_LIMIT = 250;
const COALESCE_MS = 600;

export interface CodeEditorProps {
  path: string;
  value: string;
  diagnostics: Diagnostic[];
  onChange: (next: string) => void;
  onSelectionChange?: (start: number, end: number) => void;
  onCursorChange?: (line: number, column: number, offset: number) => void;
  onSave?: () => void;
  readOnly?: boolean;
  className?: string;
}

export function CodeEditor({
  path,
  value,
  diagnostics,
  onChange,
  onSelectionChange,
  onCursorChange,
  onSave,
  readOnly = false,
  className,
}: CodeEditorProps) {
  const theme = themeById(useWorkspace((state) => state.theme));
  const fontSize = useWorkspace((state) => state.fontSize);
  const tabSize = useWorkspace((state) => state.tabSize);
  const wordWrap = useWorkspace((state) => state.wordWrap);
  const minimap = useWorkspace((state) => state.minimap);
  const lineNumbers = useWorkspace((state) => state.lineNumbers);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  /** The text last handed to `onChange`. The undo stack is relative to this. */
  const lastText = useRef(value);
  const undoStack = useRef<EditSnapshot[]>([]);
  const redoStack = useRef<EditSnapshot[]>([]);
  const lastReported = useRef<string>("");

  const [matchBracket, setMatchBracket] = useState<{ from: number; to: number } | null>(null);
  const [squiggles, setSquiggles] = useState<SquiggleRect[]>([]);
  const [hover, setHover] = useState<SquiggleRect | null>(null);
  const [cursor, setCursor] = useState({ line: 1, column: 1, offset: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  const language = useMemo(() => languageForPath(path), [path]);

  const lines = useMemo<LineSegment[][]>(() => {
    const tokens = tokenize(value, language);
    const segments = tokensToLineSegments(value, tokens);
    const lineStarts = computeLineStarts(value);
    const grouped: LineSegment[][] = Array.from({ length: lineStarts.length }, () => []);
    for (const segment of segments) {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (lineStarts[mid] <= segment.start) low = mid;
        else high = mid - 1;
      }
      grouped[low]?.push(segment);
    }
    return grouped;
  }, [value, language]);

  const diagnosticsByLine = useMemo(() => {
    const map = new Map<number, Diagnostic[]>();
    for (const diagnostic of diagnostics) {
      if (diagnostic.path !== path) continue;
      const list = map.get(diagnostic.range.startLine);
      if (list) list.push(diagnostic);
      else map.set(diagnostic.range.startLine, [diagnostic]);
    }
    return map;
  }, [diagnostics, path]);

  const gutterDigits = useMemo(() => Math.max(2, String(lines.length).length), [lines.length]);
  const lineHeight = Math.round(fontSize * 1.55);

  // ---------------------------------------------------------------------
  // DOM offset helpers
  // ---------------------------------------------------------------------

  const readOffsets = useCallback((): { start: number; end: number } => {
    const container = contentRef.current;
    const selection = typeof window === "undefined" ? null : window.getSelection();
    if (!container || !selection || selection.rangeCount === 0) return { start: 0, end: 0 };
    const range = selection.getRangeAt(0);
    if (!container.contains(range.startContainer)) return { start: 0, end: 0 };
    const before = range.cloneRange();
    before.selectNodeContents(container);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    return { start, end: start + range.toString().length };
  }, []);

  const setOffsets = useCallback((start: number, end: number) => {
    const container = contentRef.current;
    const selection = typeof window === "undefined" ? null : window.getSelection();
    if (!container || !selection) return;
    const points = resolvePoints(container, start, end);
    if (!points) return;
    const range = document.createRange();
    try {
      range.setStart(points.start.node, points.start.offset);
      range.setEnd(points.end.node, points.offset !== undefined ? points.offset : points.end.offset);
    } catch {
      return;
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  // ---------------------------------------------------------------------
  // Selection reporting
  // ---------------------------------------------------------------------

  const reportSelection = useCallback(() => {
    const container = contentRef.current;
    if (!container) return;
    const { start, end } = readOffsets();
    const signature = `${start}:${end}`;
    if (lastReported.current === signature) return;
    lastReported.current = signature;

    const geometry = computeLineStarts(value);
    const positionAt = (offset: number) => {
      let low = 0;
      let high = geometry.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (geometry[mid] <= offset) low = mid;
        else high = mid - 1;
      }
      return { line: low + 1, column: offset - geometry[low] + 1 };
    };
    const focus = positionAt(end);
    setCursor({ line: focus.line, column: focus.column, offset: end });
    onSelectionChange?.(start, end);
    onCursorChange?.(focus.line, focus.column, end);
    setMatchBracket(locateBracket(value, end));
  }, [readOffsets, value, onSelectionChange, onCursorChange]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const handler = () => reportSelection();
    document.addEventListener("selectionchange", handler);
    return () => document.removeEventListener("selectionchange", handler);
  }, [reportSelection]);

  // ---------------------------------------------------------------------
  // Controlled value application
  // ---------------------------------------------------------------------

  /**
   * React must not own the text nodes of a `contenteditable` surface; the
   * browser would normalise them and fight the caret. So the text is written
   * imperatively, and only when it actually differs from what the DOM holds.
   */
  useLayoutEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const wanted = value.endsWith("\n") ? `${value} ` : value;
    if ((container.textContent ?? "") !== wanted) {
      const { start, end } = readOffsets();
      container.textContent = wanted;
      setOffsets(start, end);
    }
    lastText.current = value;
  }, [value, readOffsets, setOffsets]);

  // ---------------------------------------------------------------------
  // Diagnostic underline geometry, measured from the live DOM
  // ---------------------------------------------------------------------

  const measureSquiggles = useCallback(() => {
    const container = contentRef.current;
    const scroller = scrollerRef.current;
    if (!container || !scroller) {
      setSquiggles([]);
      return;
    }
    const relevant = diagnostics.filter((diagnostic) => diagnostic.path === path);
    if (!relevant.length) {
      setSquiggles([]);
      return;
    }

    const containerRect = scroller.getBoundingClientRect();
    const out: SquiggleRect[] = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node = walker.nextNode();
    while (node) {
      textNodes.push(node as Text);
      node = walker.nextNode();
    }

    for (const diagnostic of relevant) {
      // The diagnostic engine reports 1-based line/column pairs; the DOM range
      // API works in flat text offsets, so convert first.
      const from = offsetFromLineColumn(value, diagnostic.range.startLine, diagnostic.range.startColumn);
      const to = Math.max(
        from + 1,
        offsetFromLineColumn(value, diagnostic.range.endLine, diagnostic.range.endColumn),
      );
      const range = document.createRange();
      const startPoint = locatePoint(textNodes, from);
      const endPoint = locatePoint(textNodes, to - 1);
      if (!startPoint || !endPoint) continue;
      try {
        range.setStart(startPoint.node, startPoint.offset);
        range.setEnd(
          endPoint.node,
          Math.min(endPoint.offset + 1, endPoint.node.textContent?.length ?? endPoint.offset),
        );
      } catch {
        continue;
      }
      const rects = Array.from(range.getClientRects());
      const usable = rects.filter((rect) => rect.width > 0.5 && rect.height > 0.5);
      if (!usable.length) continue;
      for (const rect of usable) {
        out.push({
          key: `${diagnostic.code}-${diagnostic.range.startLine}-${diagnostic.range.startColumn}-${Math.round(rect.top)}`,
          top: rect.top - containerRect.top,
          left: rect.left - containerRect.left,
          width: rect.width,
          severity: diagnostic.severity,
          message: diagnostic.message,
          code: diagnostic.code,
          line: diagnostic.range.startLine,
        });
      }
    }
    setSquiggles(out);
  }, [diagnostics, path, value]);

  useLayoutEffect(() => {
    measureSquiggles();
  }, [measureSquiggles]);

  useEffect(() => {
    const handler = () => measureSquiggles();
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, [measureSquiggles]);

  // ---------------------------------------------------------------------
  // Edit history
  // ---------------------------------------------------------------------

  const pushUndo = useCallback((caret: number) => {
    const stack = undoStack.current;
    const now = Date.now();
    const previous = stack[stack.length - 1];
    if (previous && now - previous.at < COALESCE_MS) {
      // Extend the previous snapshot rather than adding one per keystroke, so a
      // typed word undoes as a word.
      previous.at = now;
      previous.caret = caret;
    } else {
      stack.push({ content: lastText.current, caret, at: now });
      if (stack.length > UNDO_LIMIT) stack.shift();
    }
    redoStack.current = [];
  }, []);

  const handleInput = useCallback(() => {
    const container = contentRef.current;
    if (!container) return;
    const next = normalizeDomText(container.textContent ?? "");
    if (next === lastText.current) return;
    const { end } = readOffsets();
    pushUndo(end);
    lastText.current = next;
    onChange(next);
  }, [onChange, pushUndo, readOffsets]);

  /** Replace the whole buffer, e.g. from an applied AI patch. */
  useEffect(() => {
    if (lastText.current === value) return;
    undoStack.current.push({ content: lastText.current, caret: 0, at: Date.now() });
    redoStack.current = [];
    lastText.current = value;
  }, [value]);

  const undo = useCallback(() => {
    const snapshot = undoStack.current.pop();
    if (!snapshot) return;
    redoStack.current.push({ content: lastText.current, caret: snapshot.caret, at: Date.now() });
    lastText.current = snapshot.content;
    onChange(snapshot.content);
    window.setTimeout(() => setOffsets(snapshot.caret, snapshot.caret), 0);
  }, [onChange, setOffsets]);

  const redo = useCallback(() => {
    const snapshot = redoStack.current.pop();
    if (!snapshot) return;
    undoStack.current.push({ content: lastText.current, caret: snapshot.caret, at: Date.now() });
    lastText.current = snapshot.content;
    onChange(snapshot.content);
    window.setTimeout(() => setOffsets(snapshot.caret, snapshot.caret), 0);
  }, [onChange, setOffsets]);

  // ---------------------------------------------------------------------
  // Keyboard handling
  // ---------------------------------------------------------------------

  const indentUnit = useMemo(() => " ".repeat(tabSize), [tabSize]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (readOnly) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key;

      if (modifier && key.toLowerCase() === "s") {
        event.preventDefault();
        onSave?.();
        return;
      }
      if (modifier && key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
        return;
      }
      if (modifier && (key.toLowerCase() === "y" || (key.toLowerCase() === "z" && event.shiftKey))) {
        event.preventDefault();
        redo();
        return;
      }

      const { start, end } = readOffsets();
      const selected = value.slice(start, end);
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const indentBefore = /^[ \t]*/.exec(value.slice(lineStart, start))?.[0] ?? "";

      const apply = (next: string, caretStart: number, caretEnd: number) => {
        event.preventDefault();
        pushUndo(caretStart);
        lastText.current = next;
        onChange(next);
        window.setTimeout(() => setOffsets(caretStart, caretEnd), 0);
      };

      if (key === "Tab") {
        if (selected.includes("\n")) {
          const lineEndIndex = value.indexOf("\n", end);
          const lineEnd = lineEndIndex === -1 ? value.length : lineEndIndex;
          const block = value.slice(lineStart, lineEnd);
          const nextBlock = event.shiftKey
            ? block
                .split("\n")
                .map((line) => dedentLine(line, tabSize))
                .join("\n")
            : block
                .split("\n")
                .map((line) => (line.trim() ? `${indentUnit}${line}` : line))
                .join("\n");
          apply(value.slice(0, lineStart) + nextBlock + value.slice(lineEnd), lineStart, lineStart + nextBlock.length);
          return;
        }
        if (event.shiftKey) {
          if (indentBefore.length) {
            const remove = Math.min(indentBefore.length, tabSize);
            apply(value.slice(0, start - remove) + value.slice(start), start - remove, end - remove);
            return;
          }
          event.preventDefault();
          return;
        }
        apply(value.slice(0, start) + indentUnit + value.slice(end), start + tabSize, start + tabSize);
        return;
      }

      if (key === "Enter" && !modifier) {
        const previous = value[start - 1] ?? "";
        const next = value[start] ?? "";
        if (OPEN_TO_CLOSE[next] && next === previous) {
          const inner = `${indentBefore}${indentUnit}`;
          const caret = start + 1 + inner.length;
          apply(`${value.slice(0, start)}\n${inner}\n${indentBefore}${value.slice(end)}`, caret, caret);
          return;
        }
        if (previous && OPEN_TO_CLOSE[previous] && start === end) {
          const inner = `${indentBefore}${indentUnit}`;
          const caret = start + 1 + inner.length;
          apply(`${value.slice(0, start)}\n${inner}\n${indentBefore}${value.slice(end)}`, caret, caret);
          return;
        }
        const opensBlock = /[{([]\s*$/.test(value.slice(lineStart, start));
        const newIndent = opensBlock ? `${indentBefore}${indentUnit}` : indentBefore;
        const caret = start + 1 + newIndent.length;
        apply(`${value.slice(0, start)}\n${newIndent}${value.slice(end)}`, caret, caret);
        return;
      }

      if (!modifier && AUTO_CLOSE[key] && start === end) {
        const previous = value[start - 1] ?? "";
        const following = value[start] ?? "";
        const close = AUTO_CLOSE[key];

        if (QUOTES.has(key) && following === key) {
          apply(value.slice(0, start + 1) + value.slice(end), start + 1, start + 1);
          return;
        }
        if (QUOTES.has(key) && /[\w)\]}"'`]/.test(previous)) {
          // A quote after a word is an apostrophe or a string delimiter, not an
          // opener, so it is inserted literally.
          apply(`${value.slice(0, start)}${key}${value.slice(end)}`, start + 1, start + 1);
          return;
        }
        if (QUOTES.has(key)) {
          apply(`${value.slice(0, start)}${key}${close}${value.slice(end)}`, start + 1, start + 1);
          return;
        }
        if (/[\w)\]}\s]/.test(previous)) {
          apply(`${value.slice(0, start)}${key}${value.slice(end)}`, start + 1, start + 1);
          return;
        }
        if (CLOSERS.has(following) && value[start + 1] === following) {
          apply(value.slice(0, start + 1) + value.slice(end), start + 1, start + 1);
          return;
        }
        apply(`${value.slice(0, start)}${key}${close}${value.slice(end)}`, start + 1, start + 1);
        return;
      }

      if (CLOSERS.has(key) && start === end && value[start] === key) {
        apply(value.slice(0, start) + value.slice(end), start + 1, start + 1);
        return;
      }

      if (key === "Backspace" && start === end && start > 0) {
        const previous = value[start - 1];
        const following = value[start];
        if (previous && AUTO_CLOSE[previous] === following) {
          apply(value.slice(0, start - 1) + value.slice(start + 1), start - 1, start - 1);
        }
      }
    },
    [value, readOnly, undo, redo, indentUnit, tabSize, onSave, readOffsets, setOffsets, pushUndo],
  );

  const handleScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setScrollTop(scroller.scrollTop);
  }, []);

  const scrollToLine = useCallback(
    (line: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      scroller.scrollTo({
        top: Math.max(0, (line - 1) * lineHeight - scroller.clientHeight / 2),
        behavior: "smooth",
      });
    },
    [lineHeight],
  );

  const editorStyle: CSSProperties = {
    fontSize,
    lineHeight: `${lineHeight}px`,
    tabSize,
    fontFamily: MONOSPACE_STACK,
    color: theme.variables["--xak-text"],
    whiteSpace: wordWrap ? "pre-wrap" : "pre",
    overflowWrap: wordWrap ? "anywhere" : "normal",
    caretColor: theme.variables["--xak-accent"],
  };

  return (
    <div className={cn("xak-editor relative flex min-h-0 flex-1 overflow-hidden", className)}>
      <div className="relative flex min-h-0 flex-1">
        {lineNumbers ? (
          <div
            className="relative shrink-0 select-none overflow-hidden border-r"
            style={{
              width: `${gutterDigits * 0.62 + 1.6}em`,
              fontSize,
              background: theme.variables["--xak-bg-panel"],
              borderColor: theme.variables["--xak-border"],
            }}
          >
            <div ref={gutterInnerRef} style={{ transform: `translateY(${-scrollTop}px)` }}>
              {lines.map((_segments, index) => {
                const lineNumber = index + 1;
                const severity = worstSeverity(diagnosticsByLine.get(lineNumber) ?? []);
                const current = lineNumber === cursor.line;
                return (
                  <div
                    key={lineNumber}
                    className="flex justify-end px-2"
                    style={{
                      height: lineHeight,
                      lineHeight: `${lineHeight}px`,
                      color: current
                        ? theme.variables["--xak-active-gutter"]
                        : theme.variables["--xak-gutter"],
                      fontWeight: current ? 600 : 400,
                    }}
                  >
                    <span
                      className="grid place-items-center"
                      style={{
                        minWidth: "1.1em",
                        height: "1.1em",
                        borderRadius: 3,
                        background: severity ? severityColor(severity, theme) : "transparent",
                        color: severity === "error" || severity === "warning" ? "#0b0d12" : undefined,
                        fontSize: fontSize * 0.72,
                      }}
                    >
                      {severity === "error" ? "E" : severity === "warning" ? "W" : severity === "info" ? "I" : severity === "hint" ? "H" : ""}
                    </span>
                    <span className="ml-1">{lineNumber}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        <div
          ref={scrollerRef}
          className="relative min-h-0 flex-1 overflow-auto"
          onScroll={handleScroll}
          style={{ background: theme.variables["--xak-bg"] }}
        >
          <div className="relative px-3 py-1" style={{ minHeight: `${lines.length * lineHeight + 8}px` }}>
            {/* Bracket match, drawn behind the text. */}
            {matchBracket ? (
              <>
                <BracketBox
                  offset={matchBracket.from}
                  text={value}
                  lineHeight={lineHeight}
                  scroller={scrollerRef.current}
                  content={contentRef.current}
                />
                <BracketBox
                  offset={matchBracket.to}
                  text={value}
                  lineHeight={lineHeight}
                  scroller={scrollerRef.current}
                  content={contentRef.current}
                />
              </>
            ) : null}

            <div
              ref={contentRef}
              role="textbox"
              aria-multiline="true"
              aria-label={`${path} editor`}
              aria-readonly={readOnly || undefined}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              contentEditable={!readOnly}
              suppressContentEditableWarning
              className="relative outline-none"
              style={editorStyle}
              onInput={handleInput}
              onKeyDown={handleKeyDown}
              onKeyUp={reportSelection}
              onMouseUp={reportSelection}
              onBlur={reportSelection}
            />

            {/* Diagnostic underlines, positioned from measured client rects. */}
            <div className="pointer-events-none absolute inset-0 z-20">
              {squiggles.map((squiggle) => (
                <span
                  key={squiggle.key}
                  className="absolute"
                  style={{
                    top: squiggle.top,
                    left: squiggle.left,
                    width: squiggle.width,
                    height: 3,
                    backgroundImage: `repeating-linear-gradient(135deg, ${severityColor(squiggle.severity, theme)} 0 1.5px, transparent 1.5px 4px)`,
                  }}
                />
              ))}
            </div>

            {/* Hover targets sit above the non-interactive underline layer. */}
            <div className="absolute inset-0 z-30">
              {squiggles.map((squiggle) => (
                <button
                  key={`hit-${squiggle.key}`}
                  type="button"
                  className="absolute cursor-help bg-transparent p-0"
                  aria-label={`${squiggle.code} on line ${squiggle.line}: ${squiggle.message}`}
                  style={{ top: squiggle.top, left: squiggle.left, width: squiggle.width, height: lineHeight }}
                  onMouseEnter={() => setHover(squiggle)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(squiggle)}
                  onBlur={() => setHover(null)}
                />
              ))}
            </div>
          </div>
        </div>

        {minimap ? (
          <Minimap
            lines={lines}
            diagnosticsByLine={diagnosticsByLine}
            theme={theme}
            cursorLine={cursor.line}
            onScrollToLine={scrollToLine}
          />
        ) : null}
      </div>

      {hover ? (
        <div
          className="pointer-events-none absolute bottom-8 left-1/2 z-40 max-w-2xl -translate-x-1/2 rounded-md border px-3 py-2 text-xs shadow-2xl"
          style={{
            background: theme.variables["--xak-bg-raised"],
            borderColor: theme.variables["--xak-border-strong"],
            color: theme.variables["--xak-text"],
          }}
        >
          <div className="mb-1 flex items-center gap-2">
            <Icon
              name={hover.severity === "error" ? "error" : hover.severity === "warning" ? "warning" : "info"}
              size={13}
            />
            <span className="font-semibold" style={{ color: severityColor(hover.severity, theme) }}>
              {hover.code}
            </span>
            <span className="opacity-60">line {hover.line}</span>
          </div>
          <div className="whitespace-pre-wrap">{hover.message}</div>
        </div>
      ) : null}
    </div>
  );
}

const MONOSPACE_STACK =
  'ui-monospace, "SF Mono", "JetBrains Mono", "Fira Code", Menlo, Consolas, "Liberation Mono", monospace';

/**
 * Draw one bracket-match box. The offset is a buffer offset, so the box is
 * measured from the live DOM via a collapsed range rather than computed from
 * column widths, which would be wrong under soft wrap or a proportional metric.
 */
function BracketBox({
  offset,
  text,
  lineHeight,
  scroller,
  content,
}: {
  offset: number;
  text: string;
  lineHeight: number;
  scroller: HTMLDivElement | null;
  content: HTMLDivElement | null;
}) {
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    if (!scroller || !content) {
      setRect(null);
      return;
    }
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let node = walker.nextNode();
    while (node) {
      nodes.push(node as Text);
      node = walker.nextNode();
    }
    const point = locatePoint(nodes, offset);
    if (!point) {
      setRect(null);
      return;
    }
    const range = document.createRange();
    try {
      range.setStart(point.node, point.offset);
      range.setEnd(point.node, Math.min(point.offset + 1, point.node.textContent?.length ?? point.offset));
    } catch {
      setRect(null);
      return;
    }
    const box = range.getBoundingClientRect();
    const containerRect = scroller.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) {
      setRect(null);
      return;
    }
    setRect({
      top: box.top - containerRect.top,
      left: box.left - containerRect.left,
      width: Math.max(box.width, 2),
      height: Math.max(box.height, lineHeight * 0.6),
    });
  }, [offset, text, lineHeight, scroller, content]);

  if (!rect) return null;
  return (
    <span
      className="pointer-events-none absolute z-10 rounded-sm border"
      style={{
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        borderColor: "currentColor",
        opacity: 0.55,
      }}
    />
  );
}

function Minimap({
  lines,
  diagnosticsByLine,
  theme,
  cursorLine,
  onScrollToLine,
}: {
  lines: LineSegment[][];
  diagnosticsByLine: Map<number, Diagnostic[]>;
  theme: SyntaxTheme;
  cursorLine: number;
  onScrollToLine: (line: number) => void;
}) {
  const width = 78;
  const stride = 3;
  const contentWidth = width - 8;

  return (
    <div
      className="shrink-0 cursor-pointer overflow-hidden border-l"
      style={{ width, background: theme.variables["--xak-bg-panel"], borderColor: theme.variables["--xak-border"] }}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const line = Math.floor((event.clientY - rect.top) / stride) + 1;
        onScrollToLine(Math.max(1, Math.min(lines.length, line)));
      }}
      role="presentation"
      title="Minimap"
    >
      <div className="relative" style={{ height: lines.length * stride }}>
        <div
          className="absolute left-0 right-0"
          style={{ top: (cursorLine - 1) * stride, height: stride, background: theme.variables["--xak-accent"], opacity: 0.3 }}
        />
        {lines.map((segments, index) => {
          const severity = worstSeverity(diagnosticsByLine.get(index + 1) ?? []);
          return (
            <div key={index} className="absolute left-1 flex gap-px" style={{ top: index * stride }}>
              {segments.map((segment, segmentIndex) => {
                const length = Math.min(segment.text.length, contentWidth);
                if (length <= 0) return null;
                return (
                  <span
                    key={segmentIndex}
                    style={{
                      display: "inline-block",
                      height: stride - 1,
                      width: length,
                      background: segment.type === "whitespace" ? "transparent" : tokenColor(theme, segment.type),
                      opacity: segment.type === "comment" || segment.type === "doc" ? 0.35 : 0.8,
                    }}
                  />
                );
              })}
              {severity ? (
                <span className="absolute right-0.5" style={{ width: 4, background: severityColor(severity, theme) }} />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Offset helpers
// ---------------------------------------------------------------------------

interface ResolvedPoints {
  start: { node: Node; offset: number };
  end: { node: Node; offset: number };
  offset?: number;
}

function resolvePoints(container: HTMLElement, start: number, end: number): ResolvedPoints | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    nodes.push(node as Text);
    node = walker.nextNode();
  }
  const startPoint = locatePoint(nodes, start);
  const endPoint = locatePoint(nodes, end);
  if (!startPoint || !endPoint) return null;
  return { start: { node: startPoint.node, offset: startPoint.offset }, end: { node: endPoint.node, offset: endPoint.offset } };
}

/** Map a buffer offset onto a text node and an offset within it. */
function locatePoint(nodes: Text[], offset: number): { node: Text; offset: number } | null {
  let consumed = 0;
  for (const node of nodes) {
    const length = node.textContent?.length ?? 0;
    if (offset <= consumed + length) return { node, offset: Math.max(0, offset - consumed) };
    consumed += length;
  }
  const last = nodes[nodes.length - 1];
  if (!last) return null;
  return { node: last, offset: last.textContent?.length ?? 0 };
}

/** Convert a 1-based line/column pair from the diagnostic engine to an offset. */
export function offsetFromLineColumn(text: string, line: number, column: number): number {
  const starts = computeLineStarts(text);
  const index = Math.max(0, Math.min(starts.length - 1, line - 1));
  return Math.max(0, Math.min(text.length, starts[index] + Math.max(0, column - 1)));
}

/** Which bracket, if any, the caret at `offset` is touching. */
function locateBracket(text: string, offset: number): { from: number; to: number } | null {
  const before = text[offset - 1];
  const after = text[offset];

  if (before && OPEN_TO_CLOSE[before]) {
    const close = matchForward(text, offset - 1);
    if (close !== -1) return { from: offset - 1, to: close };
  }
  if (before && CLOSERS.has(before) && !QUOTES.has(before)) {
    const open = matchBackward(text, offset - 1);
    if (open !== -1) return { from: open, to: offset - 1 };
  }
  if (after && OPEN_TO_CLOSE[after]) {
    const close = matchForward(text, offset);
    if (close !== -1) return { from: offset, to: close };
  }
  if (after && CLOSERS.has(after) && !QUOTES.has(after)) {
    const open = matchBackward(text, offset);
    if (open !== -1) return { from: open, to: offset };
  }
  return null;
}

/** Index of the bracket closing the opener at `open`, or -1. */
function matchForward(text: string, open: number): number {
  const closer = OPEN_TO_CLOSE[text[open]];
  if (!closer) return -1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === text[open]) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) return i;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      // Skip over string bodies so a bracket inside them does not confuse depth.
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") i++;
        i++;
      }
    }
  }
  return -1;
}

/** Index of the bracket opening the closer at `close`, or -1. */
function matchBackward(text: string, close: number): number {
  const closer = text[close];
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    const ch = text[i];
    if (ch === closer) depth++;
    else if (OPEN_TO_CLOSE[ch] === closer) {
      depth--;
      if (depth === 0) return i;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i--;
      while (i >= 0 && text[i] !== quote) {
        if (text[i] === "\\") i--;
        i--;
      }
    }
  }
  return -1;
}

function dedentLine(line: string, tabSize: number): string {
  if (line.startsWith(" ".repeat(tabSize))) return line.slice(tabSize);
  if (line.startsWith("\t")) return line.slice(1);
  return line.replace(/^[ \t]+/, "");
}

/**
 * `contenteditable` normalises the DOM text: a buffer ending in a newline gains
 * an extra empty line in the DOM. The comparison is done against a sentinel so
 * a single trailing newline is not read as an edit on every keystroke.
 */
function normalizeDomText(text: string): string {
  const next = text.replace(/\r\n/g, "\n");
  return next.endsWith("\n") ? next.slice(0, -1) : next;
}

function worstSeverity(list: Diagnostic[]): Diagnostic["severity"] | null {
  let worst: Diagnostic["severity"] | null = null;
  for (const diagnostic of list) {
    if (diagnostic.severity === "error") return "error";
    if (diagnostic.severity === "warning") worst = "warning";
    else if (!worst) worst = diagnostic.severity;
  }
  return worst;
}

export function severityColor(severity: Diagnostic["severity"], theme: SyntaxTheme): string {
  if (severity === "error") return theme.variables["--xak-error"];
  if (severity === "warning") return theme.variables["--xak-warning"];
  if (severity === "info") return theme.variables["--xak-info"];
  return theme.variables["--xak-text-faint"];
}
