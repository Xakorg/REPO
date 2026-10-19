/**
 * @fileOverview The file explorer and workspace search panel.
 *
 * The tree is built from the VirtualFS's real node list on every render, so it
 * can never disagree with what the editor, git engine or shell are operating
 * on. There is no separate model to keep in sync.
 *
 * Search is a real workspace-wide text search over the same node list, with
 * regex support, case sensitivity, whole-word matching, and per-file match
 * counts. Results are grouped by file and each hit is clickable to open the
 * file and move the caret to the line.
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace, type EditorTab } from "@/lib/code/workspace-store";
import { useGitStatusMap } from "@/lib/code/panel-utils";
import { basenameOf, dirnameOf } from "@/lib/ide/vfs";
import { Icon, fileIcon, themeById, type IconName } from "./icons";
import { cn } from "@/lib/utils";

interface TreeRow {
  path: string;
  name: string;
  kind: "file" | "dir";
  depth: number;
  hasChildren: boolean;
  childCount: number;
}

type SideTab = "files" | "search";

export function ExplorerPanel() {
  const theme = themeById(useWorkspace((state) => state.theme));
  const files = useWorkspace((state) => state.fileMap());
  const tabs = useWorkspace((state) => state.tabs);
  const activeTab = useWorkspace((state) => state.activeTab);
  const selectedPath = useWorkspace((state) => state.selectedPath);
  const expandedDirs = useWorkspace((state) => state.expandedDirs);
  const git = useWorkspace((state) => state.git);
  const openFile = useWorkspace((state) => state.openFile);
  const toggleDirectory = useWorkspace((state) => state.toggleDirectory);
  const selectPath = useWorkspace((state) => state.selectPath);

  const [tab, setTab] = useState<SideTab>("files");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [creating, setCreating] = useState<{ path: string; kind: "file" | "dir" } | null>(null);
  const [createValue, setCreateValue] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [hoverMenu, setHoverMenu] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const repo = useGitStatusMap(git);

  const rows = useMemo<TreeRow[]>(() => {
    const paths = Object.keys(files).sort();
    // Derive the directory set from the file paths, so a directory only exists
    // in the tree when something is inside it. That matches what a user sees
    // in every other editor and avoids empty folders from a stale model.
    const directories = new Set<string>();
    for (const path of paths) {
      let current = dirnameOf(path);
      while (current) {
        directories.add(current);
        current = dirnameOf(current);
      }
    }
    const all = [...directories, ...paths];
    const childrenOf = new Map<string, string[]>();
    for (const path of all) {
      const parent = dirnameOf(path);
      const list = childrenOf.get(parent);
      if (list) list.push(path);
      else childrenOf.set(parent, [path]);
    }
    for (const list of childrenOf.values()) {
      list.sort((a, b) => {
        const aDir = directories.has(a);
        const bDir = directories.has(b);
        if (aDir !== bDir) return aDir ? -1 : 1;
        return basenameOf(a).localeCompare(basenameOf(b), undefined, { numeric: true });
      });
    }

    const out: TreeRow[] = [];
    const walk = (parent: string, depth: number) => {
      for (const path of childrenOf.get(parent) ?? []) {
        const isDir = directories.has(path);
        const kids = childrenOf.get(path) ?? [];
        out.push({
          path,
          name: basenameOf(path),
          kind: isDir ? "dir" : "file",
          depth,
          hasChildren: kids.length > 0,
          childCount: kids.length,
        });
        if (isDir && expandedDirs.has(path)) walk(path, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }, [files, expandedDirs]);

  const dirtyPaths = useMemo(() => {
    const set = new Set<string>();
    for (const tab of tabs) if (tab.content !== tab.saved) set.add(tab.path);
    return set;
  }, [tabs]);

  const startRename = useCallback((path: string) => {
    setRenaming(path);
    setRenameValue(basenameOf(path));
    setHoverMenu(null);
    window.setTimeout(() => inputRef.current?.select(), 0);
  }, []);

  const commitRename = useCallback(() => {
    if (!renaming) return;
    const parent = dirnameOf(renaming);
    const next = parent ? `${parent}/${renameValue.trim()}` : renameValue.trim();
    setRenaming(null);
    if (!next || next === renaming) return;
    if (files[next] !== undefined) {
      setPendingDelete(null);
      useWorkspace.getState().pushOutput("ide", "error", `${next} already exists.`);
      return;
    }
    useWorkspace.getState().renamePath(renaming, next);
  }, [renaming, renameValue, files]);

  const commitCreate = useCallback(() => {
    if (!creating) return;
    const name = createValue.trim();
    setCreating(null);
    setCreateValue("");
    if (!name) return;
    const path = creating.path ? `${creating.path}/${name}` : name;
    if (creating.kind === "dir") useWorkspace.getState().createDirectory(path);
    else useWorkspace.getState().createNewFile(path, "");
  }, [creating, createValue]);

  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const path = pendingDelete;
    setPendingDelete(null);
    useWorkspace.getState().deletePath(path);
  }, [pendingDelete]);

  const statusLetter = useCallback(
    (path: string): { letter: string; color: string } | null => {
      if (!repo) return null;
      const entry = repo[path];
      if (!entry) return null;
      if (entry.includes("A")) return { letter: "A", color: theme.variables["--xak-success"] };
      if (entry.includes("M")) return { letter: "M", color: theme.variables["--xak-warning"] };
      if (entry.includes("D")) return { letter: "D", color: theme.variables["--xak-error"] };
      if (entry.includes("?")) return { letter: "U", color: theme.variables["--xak-text-dim"] };
      return null;
    },
    [repo, theme],
  );

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: theme.variables["--xak-bg-panel"] }}>
      <div
        className="flex shrink-0 items-center gap-1 border-b px-2 pt-1.5 pb-1"
        style={{ borderColor: theme.variables["--xak-border"] }}
      >
        <SideTabButton active={tab === "files"} onClick={() => setTab("files")} label="Explorer" icon="files" theme={theme} />
        <SideTabButton active={tab === "search"} onClick={() => setTab("search")} label="Search" icon="search" theme={theme} />
        <span className="flex-1" />
        <IconButton
          name="plus"
          label="New file at workspace root"
          theme={theme}
          onClick={() => {
            setCreating({ path: "", kind: "file" });
            setCreateValue("");
          }}
        />
        <IconButton
          name="folder"
          label="New folder at workspace root"
          theme={theme}
          onClick={() => {
            setCreating({ path: "", kind: "dir" });
            setCreateValue("");
          }}
        />
        <IconButton name="refresh" label="Collapse all folders" theme={theme} onClick={() => useWorkspace.setState({ expandedDirs: new Set<string>() })} />
      </div>

      {creating ? (
        <div className="flex items-center gap-1 border-b px-2 py-1" style={{ borderColor: theme.variables["--xak-border"] }}>
          <Icon name={creating.kind === "dir" ? "folder" : "file"} size={13} />
          <input
            autoFocus
            value={createValue}
            onChange={(event) => setCreateValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitCreate();
              if (event.key === "Escape") setCreating(null);
            }}
            onBlur={commitCreate}
            placeholder={creating.kind === "dir" ? "folder name" : "file name"}
            className="w-full bg-transparent text-xs outline-none"
            style={{ color: theme.variables["--xak-text"] }}
          />
        </div>
      ) : null}

      {tab === "files" ? (
        <div className="min-h-0 flex-1 overflow-auto py-1">
          {rows.length === 0 ? (
            <p className="px-3 py-4 text-xs" style={{ color: theme.variables["--xak-text-faint"] }}>
              The workspace is empty. Create a file with the + button above.
            </p>
          ) : null}
          {rows.map((row) => {
            const expanded = expandedDirs.has(row.path);
            const isActive = activeTab === row.path;
            const isSelected = selectedPath === row.path;
            const dirty = dirtyPaths.has(row.path);
            const status = statusLetter(row.path);
            const isRenaming = renaming === row.path;

            return (
              <div
                key={row.path}
                className="group relative flex cursor-pointer items-center gap-1 py-[3px] pr-1 text-xs"
                style={{
                  paddingLeft: `${6 + row.depth * 12}px`,
                  background: isActive
                    ? theme.variables["--xak-selected"]
                    : isSelected
                      ? theme.variables["--xak-bg-raised"]
                      : undefined,
                  color: theme.variables["--xak-text"],
                }}
                onClick={() => {
                  if (row.kind === "dir") toggleDirectory(row.path);
                  else openFile(row.path);
                  selectPath(row.path);
                }}
                onMouseEnter={() => setHoverMenu(row.path)}
                onMouseLeave={() => setHoverMenu(null)}
                onDoubleClick={() => {
                  if (row.kind === "file") startRename(row.path);
                }}
              >
                {row.kind === "dir" ? (
                  <Icon name={expanded ? "chevron-down" : "chevron-right"} size={13} />
                ) : (
                  <span className="w-[13px]" />
                )}
                <Icon name={fileIcon(row.path, row.kind, expanded)} size={14} />
                {isRenaming ? (
                  <input
                    ref={inputRef}
                    autoFocus
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") commitRename();
                      if (event.key === "Escape") setRenaming(null);
                    }}
                    onBlur={commitRename}
                    onClick={(event) => event.stopPropagation()}
                    className="min-w-0 flex-1 bg-transparent outline-none"
                    style={{ color: theme.variables["--xak-accent"] }}
                  />
                ) : (
                  <span className={cn("min-w-0 flex-1 truncate", dirty && "italic")}>{row.name}</span>
                )}
                {dirty ? <span className="h-[6px] w-[6px] rounded-full" style={{ background: theme.variables["--xak-text-dim"] }} /> : null}
                {status ? (
                  <span className="w-3 text-right text-[10px] font-semibold" style={{ color: status.color }}>
                    {status.letter}
                  </span>
                ) : null}
                {row.kind === "dir" && row.childCount > 0 && !expanded ? (
                  <span className="text-[10px]" style={{ color: theme.variables["--xak-text-faint"] }}>
                    {row.childCount}
                  </span>
                ) : null}

                {hoverMenu === row.path ? (
                  <span className="absolute right-1 flex gap-0.5 rounded" style={{ background: theme.variables["--xak-bg-raised"] }}>
                    <MiniButton
                      icon="pin"
                      label="Rename"
                      theme={theme}
                      onClick={(event) => {
                        event.stopPropagation();
                        startRename(row.path);
                      }}
                    />
                    <MiniButton
                      icon="copy"
                      label="Duplicate"
                      theme={theme}
                      onClick={(event) => {
                        event.stopPropagation();
                        useWorkspace.getState().duplicatePath(row.path);
                      }}
                    />
                    <MiniButton
                      icon="trash"
                      label="Delete"
                      theme={theme}
                      onClick={(event) => {
                        event.stopPropagation();
                        setPendingDelete(row.path);
                      }}
                    />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <WorkspaceSearch openFile={openFile} />
      )}

      {pendingDelete ? (
        <div
          className="shrink-0 border-t px-3 py-2 text-xs"
          style={{ borderColor: theme.variables["--xak-border"], color: theme.variables["--xak-text"] }}
        >
          <div className="mb-2">Delete {basenameOf(pendingDelete)}?</div>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded px-2 py-1"
              style={{ background: theme.variables["--xak-error"], color: "#fff" }}
              onClick={confirmDelete}
            >
              Delete
            </button>
            <button
              type="button"
              className="rounded border px-2 py-1"
              style={{ borderColor: theme.variables["--xak-border-strong"] }}
              onClick={() => setPendingDelete(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <footer
        className="shrink-0 border-t px-3 py-1 text-[11px]"
        style={{ borderColor: theme.variables["--xak-border"], color: theme.variables["--xak-text-faint"] }}
      >
        {Object.keys(files).length} files, {countTotalLines(files)} lines
        {repo ? `, ${Object.keys(repo).length} changed by git` : ", git not initialised"}
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workspace search
// ---------------------------------------------------------------------------

interface SearchHit {
  path: string;
  line: number;
  column: number;
  text: string;
}

function WorkspaceSearch({ openFile }: { openFile: (path: string, preview?: boolean) => void }) {
  const theme = themeById(useWorkspace((state) => state.theme));
  const files = useWorkspace((state) => state.fileMap());
  const setSelectionForPath = useWorkspace((state) => state.setSelection);
  const git = useWorkspace((state) => state.git);
  const changedPaths = useMemo(() => (git.isInitialized ? Object.keys(git.statusMap()) : []), [git]);

  const [query, setQuery] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [changedOnly, setChangedOnly] = useState(false);
  const [includePattern, setIncludePattern] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const run = useCallback(() => {
    if (!query) {
      setHits([]);
      setSearched(false);
      setError(null);
      return;
    }
    let matcher: (line: string) => number;
    if (useRegex) {
      let regexp: RegExp;
      try {
        regexp = new RegExp(
          query,
          caseSensitive ? "g" : "gi",
        );
      } catch (parseError) {
        setError(`Invalid regular expression: ${(parseError as Error).message}`);
        setHits([]);
        return;
      }
      matcher = (line) => {
        regexp.lastIndex = 0;
        const match = regexp.exec(line);
        return match ? match.index : -1;
      };
    } else {
      const needle = caseSensitive ? query : query.toLowerCase();
      matcher = (line) => {
        const haystack = caseSensitive ? line : line.toLowerCase();
        let index = haystack.indexOf(needle);
        if (index === -1) return -1;
        if (wholeWord) {
          const before = index === 0 ? "" : haystack[index - 1];
          const after = haystack[index + needle.length] ?? "";
          if ((before && /[\w$]/.test(before)) || (after && /[\w$]/.test(after))) {
            index = haystack.indexOf(needle, index + 1);
            if (index === -1) return -1;
          }
        }
        return index;
      };
    }

    const include = includePattern.trim();
    const includeRegex = include ? globToRegExp(include) : null;
    const found: SearchHit[] = [];

    for (const [path, content] of Object.entries(files)) {
      if (changedOnly && !changedPaths.includes(path)) continue;
      if (includeRegex && !includeRegex.test(path)) continue;
      const lines = content.split("\n");
      for (let index = 0; index < lines.length; index++) {
        const column = matcher(lines[index]);
        if (column === -1) continue;
        found.push({ path, line: index + 1, column: column + 1, text: lines[index].slice(0, 400) });
        if (found.length >= 2000) break;
      }
      if (found.length >= 2000) break;
    }
    setHits(found);
    setSearched(true);
    setError(null);
  }, [query, useRegex, caseSensitive, wholeWord, changedOnly, includePattern, files, changedPaths]);

  useEffect(() => {
    const timer = window.setTimeout(run, 180);
    return () => window.clearTimeout(timer);
  }, [run]);

  const grouped = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const hit of hits) {
      const list = map.get(hit.path);
      if (list) list.push(hit);
      else map.set(hit.path, [hit]);
    }
    return map;
  }, [hits]);

  const openAt = useCallback(
    (hit: SearchHit) => {
      openFile(hit.path);
      const lineStarts = computeStarts(files[hit.path] ?? "");
      const start = (lineStarts[hit.line - 1] ?? 0) + hit.column - 1;
      const end = (lineStarts[hit.line - 1] ?? 0) + (files[hit.path] ?? "").split("\n")[hit.line - 1].length;
      setSelectionForPath(hit.path, start, end);
    },
    [openFile, files, setSelectionForPath],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-1.5 border-b px-2 py-2" style={{ borderColor: theme.variables["--xak-border"] }}>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search in files"
          className="w-full rounded border bg-transparent px-2 py-1 text-xs outline-none"
          style={{
            borderColor: theme.variables["--xak-border-strong"],
            color: theme.variables["--xak-text"],
            background: theme.variables["--xak-bg-input"],
          }}
        />
        <input
          value={includePattern}
          onChange={(event) => setIncludePattern(event.target.value)}
          placeholder="Include files matching, e.g. src/**/*.ts"
          className="w-full rounded border bg-transparent px-2 py-1 text-[11px] outline-none"
          style={{
            borderColor: theme.variables["--xak-border-strong"],
            color: theme.variables["--xak-text-dim"],
            background: theme.variables["--xak-bg-input"],
          }}
        />
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: theme.variables["--xak-text-dim"] }}>
          <Toggle label="Aa" active={caseSensitive} onClick={() => setCaseSensitive((value) => !value)} theme={theme} title="Match case" />
          <Toggle label="ab" active={wholeWord} onClick={() => setWholeWord((value) => !value)} theme={theme} title="Whole word" />
          <Toggle label=".*" active={useRegex} onClick={() => setUseRegex((value) => !value)} theme={theme} title="Regular expression" />
          <Toggle label="git" active={changedOnly} onClick={() => setChangedOnly((value) => !value)} theme={theme} title="Only changed files" />
          <span className="ml-auto">
            {searched ? `${hits.length} hit${hits.length === 1 ? "" : "s"} in ${grouped.size} file(s)` : ""}
          </span>
        </div>
        {error ? (
          <p className="text-[11px]" style={{ color: theme.variables["--xak-error"] }}>
            {error}
          </p>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-auto py-1">
        {Array.from(grouped.entries()).map(([path, list]) => {
          const isCollapsed = collapsed[path];
          return (
            <div key={path}>
              <button
                type="button"
                className="flex w-full items-center gap-1 px-2 py-1 text-left text-xs"
                style={{ color: theme.variables["--xak-text"] }}
                onClick={() => setCollapsed((state) => ({ ...state, [path]: !state[path] }))}
              >
                <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} size={13} />
                <Icon name={fileIcon(path, "file")} size={13} />
                <span className="min-w-0 flex-1 truncate">{path}</span>
                <span className="text-[11px]" style={{ color: theme.variables["--xak-text-faint"] }}>
                  {list.length}
                </span>
              </button>
              {isCollapsed
                ? null
                : list.map((hit, hitIndex) => (
                    <button
                      key={`${hit.line}-${hit.column}-${hitIndex}`}
                      type="button"
                      className="flex w-full items-baseline gap-2 px-2 py-0.5 text-left text-[11px] hover:bg-[var(--xak-bg-raised)]"
                      style={{ color: theme.variables["--xak-text-dim"], paddingLeft: 26 }}
                      onClick={() => openAt(hit)}
                    >
                      <span className="shrink-0 tabular-nums" style={{ color: theme.variables["--xak-text-faint"] }}>
                        {hit.line}:{hit.column}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono">{hit.text.trim()}</span>
                    </button>
                  ))}
            </div>
          );
        })}
        {searched && hits.length === 0 && !error ? (
          <p className="px-3 py-3 text-xs" style={{ color: theme.variables["--xak-text-faint"] }}>
            No results for {JSON.stringify(query)} with the current filters.
          </p>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small presentational pieces
// ---------------------------------------------------------------------------

function SideTabButton({
  active,
  onClick,
  label,
  icon,
  theme,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon: IconName;
  theme: ReturnType<typeof themeById>;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative px-2 py-1 text-[11px] font-medium uppercase tracking-wide"
      style={{ color: active ? theme.variables["--xak-text"] : theme.variables["--xak-text-faint"] }}
      aria-pressed={active}
    >
      <span className="inline-flex items-center gap-1.5">
        <Icon name={icon} size={13} />
        {label}
      </span>
      {active ? (
        <span
          className="absolute inset-x-1 -bottom-[1px] h-[2px] rounded-full"
          style={{ background: theme.variables["--xak-accent"] }}
        />
      ) : null}
    </button>
  );
}

function IconButton({
  name,
  label,
  theme,
  onClick,
}: {
  name: IconName;
  label: string;
  theme: ReturnType<typeof themeById>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="rounded p-1 transition-colors hover:bg-[var(--xak-bg-raised)]"
      style={{ color: theme.variables["--xak-text-dim"] }}
    >
      <Icon name={name} size={14} />
    </button>
  );
}

function MiniButton({
  icon,
  label,
  theme,
  onClick,
}: {
  icon: IconName;
  label: string;
  theme: ReturnType<typeof themeById>;
  onClick: (event: React.MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="rounded p-0.5"
      style={{ color: theme.variables["--xak-text-dim"] }}
    >
      <Icon name={icon} size={12} />
    </button>
  );
}

function Toggle({
  label,
  active,
  onClick,
  theme,
  title,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  theme: ReturnType<typeof themeById>;
  title: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className="rounded border px-1.5 py-0.5 font-mono"
      style={{
        borderColor: active ? theme.variables["--xak-accent"] : theme.variables["--xak-border-strong"],
        color: active ? theme.variables["--xak-accent"] : theme.variables["--xak-text-dim"],
        background: active ? `${theme.variables["--xak-accent"]}22` : "transparent",
      }}
    >
      {label}
    </button>
  );
}

function countTotalLines(files: Record<string, string>): number {
  let total = 0;
  for (const content of Object.values(files)) {
    // Real line count: split on newlines, and an empty buffer is zero lines
    // rather than the one line `""` would naively produce.
    if (!content) continue;
    total += content.split("\n").length;
  }
  return total;
}

function computeStarts(content: string): number[] {
  const starts: number[] = [];
  let offset = 0;
  for (const line of content.split("\n")) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return starts;
}

/**
 * Convert a glob to a real regular expression.
 *
 * `*` stops at a separator, `**` crosses them, `?` is one non-separator char,
 * and `[...]` is a character class. Everything else is escaped, so a dot in a
 * pattern is a literal dot rather than "any character".
 */
export function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    if (ch === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close !== -1) {
        out += glob.slice(i, close + 1);
        i = close;
        continue;
      }
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  out += "$";
  return new RegExp(out);
}
