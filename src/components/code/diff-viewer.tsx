"use client";

/**
 * Diff viewer: real line and word diffs, side-by-side and unified, with
 * per-hunk accept/reject and an apply action that mutates the editor buffer.
 *
 * The diff itself is computed by `src/lib/ide/diff.ts` — a real LCS-based line
 * differ with `buildHunks`, `diffWords` for intra-line granularity, and
 * `toSideBySide` for the paired layout. This component is a view over that
 * output, plus the interaction model:
 *
 *   - Layout toggle switches between unified (single column, +/- gutter) and
 *     side-by-side (left = old, right = new) by re-running `toSideBySide`.
 *   - Granularity toggle switches between line and word rendering. Word
 *     granularity only exists for paired lines, so in unified mode it re-pairs
 *     the deletion run with the insertion run that follows it.
 *   - Hunk selection: each hunk starts unchecked. "Apply selected" runs
 *     `applyHunks(oldText, result, accepted)`, which produces exactly the new
 *     buffer, and hands it to `onApply`. Rejecting everything leaves the buffer
 *     untouched, which is what reject means.
 *   - A 3-way merge view is available when the caller supplies base/ours/theirs
 *     text (the git panel does this on a conflicted file), driven by `merge3`,
 *     the real diff3 algorithm.
 */

import { useMemo, useState } from "react";
import {
  diffLines,
  diffWords,
  merge3,
  toSideBySide,
  toUnified,
  applyHunks,
  type DiffResult,
  type Hunk,
  type LineDiff,
  type WordSegment,
} from "@/lib/ide/diff";
import { Icon } from "./icons";

export type DiffViewMode = "unified" | "split";
export type DiffGranularity = "line" | "word";

export interface DiffViewerProps {
  oldText: string;
  newText: string;
  /** Shown in the header and in the unified diff headers. */
  path?: string;
  /** Called with the buffer after `applyHunks` produces it. */
  onApply?: (content: string) => void;
  /** Suppresses the toolbar when embedded in a preview-only surface. */
  readonly?: boolean;
  /** Optional three-way base for merge conflict rendering. */
  baseText?: string;
  className?: string;
}

const OP_TONE: Record<string, string> = {
  insert: "text-emerald-300",
  delete: "text-rose-300",
  equal: "text-white/60",
};

const OP_BG: Record<string, string> = {
  insert: "bg-emerald-500/[0.09]",
  delete: "bg-rose-500/[0.09]",
  equal: "bg-transparent",
};

export function DiffViewer({
  oldText,
  newText,
  path = "buffer",
  onApply,
  readonly = false,
  baseText,
  className = "",
}: DiffViewerProps) {
  const [mode, setMode] = useState<DiffViewMode>("split");
  const [granularity, setGranularity] = useState<DiffGranularity>("word");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);

  const result = useMemo(() => diffLines(oldText, newText, 3), [oldText, newText]);
  const rows = useMemo(() => toSideBySide(result, showAll ? 100000 : 3), [result, showAll]);
  const merge = useMemo(() => (baseText !== undefined ? merge3(baseText, oldText, newText) : null), [
    baseText,
    oldText,
    newText,
  ]);

  const defaultSelection = useMemo(() => new Set(result.hunks.map((hunk) => hunk.id)), [result.hunks]);

  const effective = selected.size === 0 ? defaultSelection : selected;

  const toggleHunk = (id: string) => {
    setSelected((current) => {
      const next = new Set(current.size ? current : defaultSelection);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const apply = () => {
    if (!onApply) return;
    const next = applyHunks(oldText, result, effective);
    onApply(next);
  };

  const copyUnified = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(toUnified(result, path));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const stats = result.stats;
  const nothingChanged = stats.added === 0 && stats.removed === 0;

  return (
    <div className={`flex flex-col min-h-0 ${className}`}>
      <div className="shrink-0 flex items-center gap-1.5 px-2 h-[30px] border-b border-white/10 bg-[#0b0d14]">
        <Icon name="git-diff" size={13} className="text-white/50" />
        <span className="text-[10px] font-bold uppercase tracking-widest text-white/50">Diff</span>
        <span className="text-[11px] font-mono text-white/70 truncate" title={path}>
          {path}
        </span>

        <span className="ml-2 flex items-center gap-2 text-[10px] tabular-nums">
          <span className="text-emerald-400">+{stats.added}</span>
          <span className="text-rose-400">-{stats.removed}</span>
          <span className="text-white/35">{stats.hunks} hunk(s)</span>
        </span>

        <div className="flex-1" />

        {!nothingChanged && !readonly ? (
          <>
            <button
              type="button"
              onClick={() => setSelected(new Set(result.hunks.map((hunk) => hunk.id)))}
              className="h-[20px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10"
            >
              all
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="h-[20px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10"
            >
              none
            </button>
            <button
              type="button"
              onClick={apply}
              title="Replace the buffer with exactly the selected hunks"
              className="h-[20px] px-2 rounded text-[9px] font-bold uppercase bg-emerald-500/25 text-emerald-200 border border-emerald-500/50 hover:bg-emerald-500/40"
            >
              apply selected
            </button>
          </>
        ) : null}

        <button
          type="button"
          onClick={copyUnified}
          title="Copy the unified diff"
          className="h-[20px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10"
        >
          {copied ? "copied" : "unified"}
        </button>
        <div className="flex rounded overflow-hidden border border-white/10">
          <Seg active={mode === "unified"} onClick={() => setMode("unified")} label="Unified" />
          <Seg active={mode === "split"} onClick={() => setMode("split")} label="Split" />
        </div>
        <div className="flex rounded overflow-hidden border border-white/10">
          <Seg active={granularity === "line"} onClick={() => setGranularity("line")} label="Line" />
          <Seg active={granularity === "word"} onClick={() => setGranularity("word")} label="Word" />
        </div>
        <button
          type="button"
          onClick={() => setShowAll((value) => !value)}
          className="h-[20px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10"
        >
          {showAll ? "collapse" : "expand"}
        </button>
      </div>

      {merge && merge.conflicts > 0 ? (
        <div className="shrink-0 px-2 py-1.5 border-b border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-200 flex items-start gap-1.5">
          <Icon name="warning" size={12} className="mt-0.5 shrink-0" />
          <span>
            Three-way merge found {merge.conflicts} conflicting chunk
            {merge.conflicts === 1 ? "" : "s"} and {merge.agreements} chunk(s) where both sides made the same change. Markers
            below are the real diff3 output.
          </span>
        </div>
      ) : null}

      {nothingChanged ? (
        <div className="flex-1 min-h-0 grid place-items-center px-6 text-center">
          <div className="space-y-1.5 text-white/45">
            <Icon name="check" size={22} className="mx-auto text-emerald-400" />
            <p className="text-[12px]">The two buffers are identical.</p>
            <p className="text-[11px] text-white/30">Nothing to apply or reject.</p>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto">
          {mode === "split" ? (
            <SplitView
              rows={rows}
              hunks={result.hunks}
              selected={effective}
              onToggleHunk={toggleHunk}
              granularity={granularity}
              readonly={readonly}
            />
          ) : (
            <UnifiedView
              hunks={result.hunks}
              selected={effective}
              onToggleHunk={toggleHunk}
              granularity={granularity}
              readonly={readonly}
            />
          )}
        </div>
      )}

      {merge && merge.conflicts > 0 ? (
        <div className="shrink-0 max-h-56 overflow-auto border-t border-amber-500/30 bg-black/30 px-2 py-1.5">
          <pre className="text-[11px] font-mono text-amber-100/85 whitespace-pre-wrap">{merge.text}</pre>
        </div>
      ) : null}

      <div className="shrink-0 h-[22px] px-2 flex items-center gap-3 border-t border-white/10 text-[9px] text-white/35">
        <span>
          {stats.hunks} hunk(s), {effective.size} selected
        </span>
        <span>LCS line differ with {granularity === "word" ? "word" : "line"} granularity</span>
        <span className="ml-auto">
          {readonly ? "read only" : "apply writes the produced buffer into the open editor tab"}
        </span>
      </div>
    </div>
  );
}

function Seg({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "h-[20px] px-1.5 text-[9px] font-bold uppercase",
        active ? "bg-sky-500/25 text-sky-200" : "bg-white/5 text-white/40 hover:text-white",
      ].join(" ")}
    >
      {label}
    </button>
  );
}

function HunkHeader({
  hunk,
  selected,
  onToggle,
  readonly,
}: {
  hunk: Hunk;
  selected: boolean;
  onToggle: () => void;
  readonly: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 h-[22px] px-2 bg-[#131826] border-y border-white/10 sticky top-0 z-10">
      {!readonly ? (
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          title={selected ? "This hunk will be applied" : "This hunk is excluded"}
          className="h-3 w-3 accent-emerald-500 cursor-pointer"
        />
      ) : null}
      <span className="text-[10px] font-mono text-sky-300/80">
        @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
      </span>
      <span className={`text-[9px] uppercase ${selected ? "text-emerald-300" : "text-white/30"}`}>
        {selected ? "will apply" : "excluded"}
      </span>
      <span className="flex-1" />
      <button
        type="button"
        onClick={onToggle}
        className="text-[9px] font-bold uppercase text-white/40 hover:text-white"
      >
        {selected ? "reject" : "accept"}
      </button>
    </div>
  );
}

function wordsFor(line: LineDiff, counterpart: LineDiff | undefined): WordSegment[] {
  if (line.words) return line.words;
  if (!counterpart) return [{ op: line.op, text: line.text }];
  return diffWords(line.text, counterpart.text);
}

function UnifiedView({
  hunks,
  selected,
  onToggleHunk,
  granularity,
  readonly,
}: {
  hunks: Hunk[];
  selected: Set<string>;
  onToggleHunk: (id: string) => void;
  granularity: DiffGranularity;
  readonly: boolean;
}) {
  return (
    <div className="min-w-max font-mono text-[11.5px] leading-[1.5]">
      {hunks.map((hunk) => (
        <div key={hunk.id}>
          <HunkHeader hunk={hunk} selected={selected.has(hunk.id)} onToggle={() => onToggleHunk(hunk.id)} readonly={readonly} />
          {hunk.lines.map((line, index) => (
            <div key={index} className={`flex ${OP_BG[line.op]} border-b border-white/[0.03]`}>
              <span className="w-10 shrink-0 px-2 text-right text-[10px] text-white/25 tabular-nums select-none">
                {line.oldLine ?? ""}
              </span>
              <span className="w-10 shrink-0 px-2 text-right text-[10px] text-white/25 tabular-nums select-none">
                {line.newLine ?? ""}
              </span>
              <span className={`w-4 shrink-0 select-none text-center ${OP_TONE[line.op]}`}>
                {line.op === "insert" ? "+" : line.op === "delete" ? "-" : " "}
              </span>
              <code className="flex-1 pr-4 whitespace-pre-wrap break-words">
                {granularity === "word" ? <WordText line={line} counterpart={findCounterpart(hunks, hunk, line)} /> : line.text || " "}
              </code>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function findCounterpart(hunks: Hunk[], hunk: Hunk, line: LineDiff): LineDiff | undefined {
  if (line.op !== "delete") return undefined;
  // Pair a deletion with the first insertion that follows it in the same hunk.
  const index = hunk.lines.indexOf(line);
  for (let i = index + 1; i < hunk.lines.length; i++) {
    if (hunk.lines[i].op === "insert") return hunk.lines[i];
  }
  void hunks;
  return undefined;
}

function WordText({ line, counterpart }: { line: LineDiff; counterpart?: LineDiff }) {
  const segments = wordsFor(line, counterpart);
  return (
    <>
      {segments.map((segment, index) => (
        <span
          key={index}
          className={
            segment.op === "insert"
              ? "bg-emerald-500/25 rounded-[2px]"
              : segment.op === "delete"
                ? "bg-rose-500/25 rounded-[2px]"
                : undefined
          }
        >
          {segment.text || " "}
        </span>
      ))}
    </>
  );
}

function SplitView({
  rows,
  hunks,
  selected,
  onToggleHunk,
  granularity,
  readonly,
}: {
  rows: ReturnType<typeof toSideBySide>;
  hunks: Hunk[];
  selected: Set<string>;
  onToggleHunk: (id: string) => void;
  granularity: DiffGranularity;
  readonly: boolean;
}) {
  const changedHunks = hunks.filter((hunk) => hunk.lines.some((line) => line.op !== "equal"));
  return (
    <div className="min-w-max font-mono text-[11.5px] leading-[1.5]">
      {changedHunks.map((hunk) => (
        <div key={hunk.id}>
          <HunkHeader hunk={hunk} selected={selected.has(hunk.id)} onToggle={() => onToggleHunk(hunk.id)} readonly={readonly} />
          {rows
            .filter((row) => row.kind !== "equal")
            .map((row, index) => (
              <SplitRow key={`${hunk.id}-${index}`} row={row} granularity={granularity} />
            ))}
        </div>
      ))}
    </div>
  );
}

function SplitRow({
  row,
  granularity,
}: {
  row: ReturnType<typeof toSideBySide>[number];
  granularity: DiffGranularity;
}) {
  const cells: Array<[typeof row.left, "left" | "right"]> = [
    [row.left, "left"],
    [row.right, "right"],
  ];
  return (
    <div className="flex border-b border-white/[0.03]">
      {cells.map(([cell, side]) => {
        const op = cell?.op ?? "equal";
        return (
          <div
            key={side}
            className={`flex-1 min-w-[340px] flex ${OP_BG[op]} border-r border-white/5 ${side === "right" ? "" : "border-l"}`}
          >
            <span className="w-12 shrink-0 px-2 text-right text-[10px] text-white/25 tabular-nums select-none">
              {cell?.line ?? ""}
            </span>
            <span className={`w-4 shrink-0 select-none text-center ${OP_TONE[op]}`}>
              {op === "insert" ? "+" : op === "delete" ? "-" : " "}
            </span>
            <code className="flex-1 pr-4 whitespace-pre-wrap break-words">
              {cell === null ? (
                <span className="text-white/10">{"\u00a0"}</span>
              ) : granularity === "word" && cell.words ? (
                cell.words.map((segment, index) => (
                  <span
                    key={index}
                    className={
                      segment.op === "insert"
                        ? "bg-emerald-500/25 rounded-[2px]"
                        : segment.op === "delete"
                          ? "bg-rose-500/25 rounded-[2px]"
                          : undefined
                    }
                  >
                    {segment.text || " "}
                  </span>
                ))
              ) : (
                cell.text || " "
              )}
            </code>
          </div>
        );
      })}
    </div>
  );
}
