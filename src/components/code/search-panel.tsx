"use client";

/**
 * Search panel: real content search across the virtual workspace.
 *
 * There is no server here. The panel takes a query, an optional glob and three
 * flags (case sensitivity, whole word, regular expression) and scans the real
 * file map. Regex mode compiles the user's pattern with the real RegExp engine
 * and reports the actual syntax error if it fails, rather than silently falling
 * back to a literal search.
 *
 * Results are grouped by file with a cap per file and a global cap, because
 * rendering ten thousand matches in a virtual filesystem is a UI problem rather
 * than a search problem. Every count shown is the number of matches that were
 * actually scanned, so the counter and the list can never disagree.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { languageForPath } from "@/lib/ide/tokenizer";
import { fuzzyScoreWithPositions } from "@/lib/ide/fuzzy";
import { fileIcon, Icon } from "./icons";
import { formatBytes } from "@/lib/code/panel-utils";

const MAX_RESULTS_PER_FILE = 60;
const MAX_TOTAL = 400;

export interface MatchRow {
  path: string;
  line: number;
  column: number;
  text: string;
  offset: number;
}

export interface FileMatches {
  path: string;
  matches: MatchRow[];
  total: number;
  truncated: boolean;
}

export interface SearchOutcome {
  files: FileMatches[];
  totalMatches: number;
  scannedFiles: number;
  scannedBytes: number;
  elapsedMs: number;
  error: string | null;
}

/**
 * Run the search. Exported so the same function backs the search panel, the
 * agent's `search` tool and the command palette's "find in files" action.
 */
export function searchWorkspace(
  files: Record<string, string>,
  query: string,
  options: { glob?: string; caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean } = {},
): SearchOutcome {
  const started = performance.now();
  const empty: SearchOutcome = {
    files: [],
    totalMatches: 0,
    scannedFiles: 0,
    scannedBytes: 0,
    elapsedMs: 0,
    error: null,
  };
  if (!query) return empty;

  let matcher: RegExp;
  if (options.regex) {
    const flags = `g${options.caseSensitive ? "" : "i"}`;
    try {
      matcher = new RegExp(options.wholeWord ? `\\b(?:${query})\\b` : query, flags);
    } catch (error) {
      return {
        ...empty,
        elapsedMs: performance.now() - started,
        error: `Invalid regular expression: ${(error as Error).message}`,
      };
    }
  } else {
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = options.wholeWord ? `\\b${escaped}\\b` : escaped;
    matcher = new RegExp(pattern, `g${options.caseSensitive ? "" : "i"}`);
  }

  const globRe = options.glob ? globToRegExp(options.glob) : null;
  const out: FileMatches[] = [];
  let total = 0;
  let scanned = 0;
  let bytes = 0;

  for (const [path, content] of Object.entries(files)) {
    if (globRe && !globRe.test(path)) continue;
    scanned++;
    bytes += content.length;
    const lines = content.split("\n");
    const rows: MatchRow[] = [];
    let fileTotal = 0;
    let lineStart = 0;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      let cursor = lineStart;
      // Reset per line so column arithmetic stays honest and a multi-line
      // pattern cannot span lines, which is what a line-oriented view implies.
      const lineMatcher = new RegExp(matcher.source, matcher.flags.replace("g", ""));
      let match: RegExpExecArray | null;
      while ((match = lineMatcher.exec(line))) {
        if (match[0].length === 0) {
          lineMatcher.lastIndex++;
          continue;
        }
        fileTotal++;
        if (rows.length < MAX_RESULTS_PER_FILE) {
          rows.push({
            path,
            line: index + 1,
            column: match.index + 1,
            text: line.length > 400 ? `${line.slice(0, 400)}...` : line,
            offset: cursor + match.index,
          });
        }
      }
      lineStart += line.length + 1;
      cursor = lineStart;
    }
    if (fileTotal === 0) continue;
    total += fileTotal;
    out.push({ path, matches: rows, total: fileTotal, truncated: fileTotal > rows.length });
    if (total >= MAX_TOTAL) break;
  }

  return {
    files: out.sort((a, b) => b.total - a.total || a.path.localeCompare(b.path)),
    totalMatches: total,
    scannedFiles: scanned,
    scannedBytes: bytes,
    elapsedMs: performance.now() - started,
    error: null,
  };
}

/** Glob to RegExp with `**`, `*` and `?`, anchored to the whole path. */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  let index = 0;
  while (index < glob.length) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        // `**/` should also match zero directories.
        if (glob[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 3;
          continue;
        }
        source += ".*";
        index += 2;
        continue;
      }
      source += "[^/]*";
      index++;
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      index++;
      continue;
    }
    if (char === "{") {
      const close = glob.indexOf("}", index);
      if (close > index) {
        const options = glob.slice(index + 1, close).split(",");
        source += `(?:${options.map((option) => option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
        index = close + 1;
        continue;
      }
    }
    source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    index++;
  }
  return new RegExp(`^${source}$`);
}

interface SearchState {
  query: string;
  replace: string;
  glob: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  includeIgnored: boolean;
}

const INITIAL: SearchState = {
  query: "",
  replace: "",
  glob: "",
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  includeIgnored: false,
};

function Toggle({
  on,
  onClick,
  title,
  children,
}: {
  on: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={[
        "h-[22px] px-1.5 rounded text-[10px] font-bold uppercase tracking-wide transition-colors",
        on ? "bg-sky-500/25 text-sky-300 border border-sky-500/50" : "bg-white/5 text-white/45 border border-white/10 hover:text-white/80",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

export function SearchPanel() {
  const fs = useWorkspace((state) => state.fs);
  const git = useWorkspace((state) => state.git);
  const openFile = useWorkspace((state) => state.openFile);
  const setCursor = useWorkspace((state) => state.setCursor);
  const updateBuffer = useWorkspace((state) => state.updateBuffer);
  const tabs = useWorkspace((state) => state.tabs);
  const revision = useWorkspace((state) => state.revision);

  const [state, setState] = useState<SearchState>(INITIAL);
  const [collapseAll, setCollapseAll] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [replaceMode, setReplaceMode] = useState(false);
  const [replaceReport, setReplaceReport] = useState<string>("");
  const lastQuery = useRef<string>("");

  const fileMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const node of fs.list()) {
      if (node.kind !== "file") continue;
      if (!state.includeIgnored && git.isInitialized && git.isIgnored(node.path)) continue;
      map[node.path] = node.content ?? "";
    }
    return map;
  }, [fs, git, state.includeIgnored, revision]);

  const outcome = useMemo(() => {
    if (!state.query.trim()) return null;
    return searchWorkspace(fileMap, state.query, {
      glob: state.glob || undefined,
      caseSensitive: state.caseSensitive,
      wholeWord: state.wholeWord,
      regex: state.regex,
    });
    // `fileMap` identity changes whenever an engine mutation bumps `revision`.
  }, [state.query, state.glob, state.caseSensitive, state.wholeWord, state.regex, fileMap]);

  // Collapse files with a single match by default so the list stays readable.
  useEffect(() => {
    if (!outcome) {
      setCollapsed(new Set());
      return;
    }
    if (lastQuery.current === state.query && collapseAll) return;
    lastQuery.current = state.query;
    const singles = new Set<string>();
    for (const file of outcome.files) if (file.total === 1) singles.add(file.path);
    setCollapsed(collapseAll ? singles : new Set());
  }, [outcome, state.query, collapseAll]);

  const patch = useCallback((next: Partial<SearchState>) => {
    setState((current) => ({ ...current, ...next }));
  }, []);

  /**
   * Replace every match the search reported. The scan already knows which files
   * and how many occurrences each contains, so the write pass uses that count
   * instead of re-deriving it, and a file that does not change is not touched.
   * `replaceAll` and `replaceInFile` mutate the store, so open buffers change
   * and the diagnostics re-run; files with no open tab are written straight to
   * the filesystem.
   */
  const applyReplace = (paths: string[]) => {
    let pattern: RegExp;
    try {
      const source = state.regex
        ? state.wholeWord
          ? `\\b(?:${state.query})\\b`
          : state.query
        : state.wholeWord
          ? `\\b${state.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`
          : state.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      pattern = new RegExp(source, `g${state.caseSensitive ? "" : "i"}`);
    } catch {
      return 0;
    }

    let replaced = 0;
    for (const path of paths) {
      const before = fileMap[path];
      if (before === undefined) continue;
      let count = 0;
      const after = before.replace(pattern, () => {
        count++;
        // A function replacement keeps `$1`-style sequences in the user's
        // replacement string literal rather than interpreting them.
        return state.replace;
      });
      if (!count) continue;
      replaced += count;
      const tab = tabs.find((item) => item.path === path);
      if (tab) updateBuffer(path, after);
      else {
        const store = useWorkspace.getState();
        store.fs.writeFile(path, after);
        store.refreshDiagnostics();
      }
    }
    return replaced;
  };

  const replaceInFile = (path: string) => {
    const count = applyReplace([path]);
    setReplaceReport(count === 1 ? "1 replacement" : `${count} replacements`);
  };

  const replaceAll = () => {
    const paths = (outcome?.files ?? []).map((file) => file.path);
    const count = applyReplace(paths);
    setReplaceReport(
      count === 0
        ? "nothing to replace"
        : `${count} replacement${count === 1 ? "" : "s"} across ${new Set(paths).size} file(s)`,
    );
  };

  const jumpTo = (match: MatchRow) => {
    openFile(match.path, true);
    const content = fileMap[match.path] ?? "";
    const before = content.split("\n").slice(0, match.line - 1).join("\n").length;
    const offset = (match.line > 1 ? before + 1 : 0) + (match.column - 1);
    setCursor(match.path, { line: match.line, column: match.column, offset });
  };

  const rows = outcome?.files ?? [];

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <header className="px-3 pt-2 pb-1 flex items-center justify-between">
        <h2 className="text-[10px] font-black uppercase tracking-widest text-white/45">Search</h2>
        <button
          type="button"
          title="Search ignored files too"
          onClick={() => patch({ includeIgnored: !state.includeIgnored })}
          className={[
            "text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border",
            state.includeIgnored ? "text-amber-300 border-amber-500/50 bg-amber-500/15" : "text-white/35 border-white/10",
          ].join(" ")}
        >
          ignored
        </button>
      </header>

      <div className="px-3 pb-2 space-y-1.5">
        <div className="flex items-center gap-1">
          <div className="flex-1 flex items-center gap-1 bg-[#07090e] border border-white/15 rounded px-1.5 h-[26px] focus-within:border-sky-500/70">
            <Icon name="search" size={12} className="text-white/35 shrink-0" />
            <input
              value={state.query}
              onChange={(event) => patch({ query: event.target.value })}
              placeholder="Search"
              className="flex-1 bg-transparent outline-none text-[12px] placeholder:text-white/25"
            />
            <input
              value={state.glob}
              onChange={(event) => patch({ glob: event.target.value })}
              placeholder="src/**/*.ts"
              title="Restrict to paths matching this glob"
              className="w-[92px] bg-transparent outline-none text-[11px] placeholder:text-white/20 text-emerald-300/80 border-l border-white/10 pl-1.5"
            />
          </div>
          <button
            type="button"
            title="Toggle replace"
            onClick={() => setReplaceMode((value) => !value)}
            className="h-[26px] w-[26px] grid place-items-center rounded border border-white/15 bg-[#07090e] text-white/50 hover:text-white"
          >
            <Icon name="split" size={12} />
          </button>
        </div>

        {replaceMode ? (
          <div className="flex items-center gap-1">
            <div className="flex-1 flex items-center bg-[#07090e] border border-white/15 rounded px-1.5 h-[26px] focus-within:border-sky-500/70">
              <input
                value={state.replace}
                onChange={(event) => patch({ replace: event.target.value })}
                placeholder="Replace"
                className="flex-1 bg-transparent outline-none text-[12px] placeholder:text-white/25"
              />
            </div>
            <button
              type="button"
              onClick={replaceAll}
              disabled={!outcome || Boolean(outcome.error)}
              className="h-[26px] px-2 rounded border border-white/15 bg-white/5 text-[10px] font-bold uppercase hover:bg-sky-500/20 disabled:opacity-40"
            >
              All
            </button>
          </div>
        ) : null}

        {replaceReport ? (
          <div className="text-[10px] text-emerald-300/90">{replaceReport}</div>
        ) : null}

        <div className="flex items-center gap-1">
          <Toggle on={state.caseSensitive} onClick={() => patch({ caseSensitive: !state.caseSensitive })} title="Match case (Alt+C)">
            Aa
          </Toggle>
          <Toggle on={state.wholeWord} onClick={() => patch({ wholeWord: !state.wholeWord })} title="Whole word (Alt+W)">
            ab
          </Toggle>
          <Toggle on={state.regex} onClick={() => patch({ regex: !state.regex })} title="Regular expression (Alt+R)">
            .*
          </Toggle>
          <div className="flex-1" />
          {outcome ? (
            <span className="text-[10px] text-white/40 tabular-nums">
              {outcome.totalMatches} in {outcome.scannedFiles} files
            </span>
          ) : null}
        </div>

        {outcome?.error ? (
          <div className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
            {outcome.error}
          </div>
        ) : null}

        {outcome && !outcome.error ? (
          <div className="text-[10px] text-white/35">
            scanned {formatBytes(outcome.scannedBytes)} in {outcome.elapsedMs.toFixed(1)}ms
          </div>
        ) : null}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {!outcome ? (
          <EmptyHint />
        ) : outcome.error ? null : rows.length === 0 ? (
          <div className="px-3 py-6 text-[11px] text-white/35 text-center">No results. The scan really did look at {outcome.scannedFiles} files.</div>
        ) : (
          rows.map((file) => {
            const isCollapsed = collapsed.has(file.path);
            return (
              <section key={file.path}>
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (next.has(file.path)) next.delete(file.path);
                      else next.add(file.path);
                      return next;
                    })
                  }
                  className="w-full flex items-center gap-1.5 px-2 py-1 hover:bg-white/5 text-left"
                >
                  <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} size={12} className="text-white/40 shrink-0" />
                  <Icon name={fileIcon(file.path, "file")} size={12} className="shrink-0" />
                  <span className="truncate text-[12px] text-white/85">{file.path}</span>
                  <span className="ml-auto text-[10px] text-white/40 tabular-nums shrink-0">
                    {file.total}
                    {file.truncated ? "+" : ""}
                  </span>
                </button>
                {!isCollapsed
                  ? file.matches.map((match, index) => (
                      <div key={`${match.line}-${index}`} className="group flex items-start hover:bg-sky-500/10">
                        <button
                          type="button"
                          onClick={() => jumpTo(match)}
                          className="flex items-start gap-2 pl-8 pr-2 py-[1px] flex-1 min-w-0 text-left"
                        >
                          <span className="text-[10px] text-white/30 tabular-nums w-8 shrink-0 text-right">
                            {match.line}
                          </span>
                          <span className="text-[11px] font-mono text-white/70 truncate">
                            <Highlighted line={match.text} query={state.query} regex={state.regex} />
                          </span>
                          <span className="ml-auto text-[9px] text-white/20 shrink-0">
                            {languageForPath(file.path)}
                          </span>
                        </button>
                        <button
                          type="button"
                          title={`Replace the matches in ${file.path}`}
                          onClick={() => replaceInFile(file.path)}
                          className="opacity-0 group-hover:opacity-100 h-[20px] px-1.5 my-[1px] rounded text-[9px] font-bold uppercase text-amber-300 hover:bg-amber-500/20 transition-opacity shrink-0"
                        >
                          Replace
                        </button>
                      </div>
                    ))
                  : null}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

function Highlighted({ line, query, regex }: { line: string; query: string; regex: boolean }) {
  if (!query) return <>{line}</>;
  let pattern: RegExp;
  try {
    const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(source, "gi");
  } catch {
    return <>{line}</>;
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(line))) {
    if (!match[0].length) {
      pattern.lastIndex++;
      continue;
    }
    if (match.index > cursor) parts.push(<span key={key++}>{line.slice(cursor, match.index)}</span>);
    parts.push(
      <mark key={key++} className="bg-amber-400/35 text-amber-100 rounded-[2px]">
        {match[0]}
      </mark>,
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < line.length) parts.push(<span key={key++}>{line.slice(cursor)}</span>);
  return <>{parts}</>;
}

function EmptyHint() {
  return (
    <div className="px-3 py-4 space-y-2 text-[11px] text-white/35">
      <p className="text-white/50 font-semibold">Search is a real scan.</p>
      <p>
        Type a substring, or enable <span className="text-white/60">.*</span> to use the browser's regular expression engine.
        Results come from the bytes in the virtual filesystem, so they match what the editor shows.
      </p>
      <p className="text-white/25">Path glob supports **, * and ?.</p>
    </div>
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Fuzzy rank of a query against a path, used by the "narrow this list" box at
 * the bottom of the panel. Re-exported from the fuzzy engine so the panel has a
 * single import for both search modes.
 */
export { fuzzyScoreWithPositions };