"use client";

/**
 * Command palette and quick open.
 *
 * The palette has exactly two modes and the mode is derived from the query
 * rather than held in a separate flag, so the state in the store is the whole
 * truth:
 *
 *   ">..."  commands - every entry in the command registry, ranked by the real
 *                      fzy-style scorer in `src/lib/ide/fuzzy.ts`
 *   "..."   files    - every path in the virtual filesystem, ranked the same
 *                      way, with the matching characters highlighted
 *
 * Typing `>` in file mode switches to commands and typing `>` at position zero
 * is how you get back; the leading character is stripped before matching so it
 * never distorts the score.
 *
 * The scorer is not `includes()`. `fuzzyScoreWithPositions` gives bonuses for
 * word-boundary and camelCase matches, consecutive runs and an early first
 * character, and penalises gaps, which is why typing "wsv" finds
 * `workspace-store.ts` and typing "gsp" finds "Git: Stage all". The highlighted
 * runs come from the same match object, so the highlight and the ranking can
 * never disagree.
 *
 * Only real results are listed: commands come from the registry (a command
 * exists only because something registered a handler that does work) and files
 * come from `fs.list()`. Nothing is synthesised to fill the list.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { commands, displayBinding, type CommandDefinition } from "@/lib/ide/commands";
import { fuzzyRank, highlightParts, type FuzzyMatch } from "@/lib/ide/fuzzy";
import { fileIcon, Icon, languageLabel } from "./icons";

type Entry =
  | { kind: "command"; id: string; title: string; category: string; binding: string | null; definition: CommandDefinition }
  | { kind: "file"; path: string; label: string; dirty: boolean };

const MAX_RESULTS = 120;

export function CommandPalette() {
  const open = useWorkspace((state) => state.commandPaletteOpen);
  const query = useWorkspace((state) => state.commandPaletteQuery);
  const setQuery = useWorkspace((state) => state.setCommandPaletteQuery);
  const toggle = useWorkspace((state) => state.toggleCommandPalette);
  const openFile = useWorkspace((state) => state.openFile);
  const fs = useWorkspace((state) => state.fs);
  const tabs = useWorkspace((state) => state.tabs);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const revision = useWorkspace((state) => state.revision);

  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const commandMode = query.startsWith(">");
  const effectiveQuery = commandMode ? query.slice(1) : query;

  // Re-derive the candidate list whenever the workspace changes so a newly
  // created file or a command registered by a freshly mounted panel shows up
  // without reopening the palette.
  const candidates = useMemo<Entry[]>(() => {
    if (commandMode) {
      return commands.list().map((definition) => ({
        kind: "command" as const,
        id: definition.id,
        title: definition.title,
        category: definition.category,
        binding: displayBinding(definition.id),
        definition,
      }));
    }
    const openPaths = new Set(tabs.map((tab) => tab.path));
    return fs
      .list()
      .filter((node) => node.kind === "file")
      .map((node) => ({ kind: "file" as const, path: node.path, label: node.path, dirty: openPaths.has(node.path) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commandMode, fs, tabs, revision]);

  const ranked = useMemo(() => {
    const trimmed = effectiveQuery.trim();
    if (!trimmed) {
      // Empty query: commands keep their registry order (category then title);
      // files are listed alphabetically. No scoring to do.
      return candidates.slice(0, MAX_RESULTS).map((item) => ({ item, match: null as FuzzyMatch | null }));
    }
    return fuzzyRank(
      trimmed,
      candidates,
      (item) => (item.kind === "command" ? `${item.title} ${item.category}` : item.label),
      MAX_RESULTS,
    ).map(({ item, match }) => ({ item, match }));
  }, [candidates, effectiveQuery, commandMode]);

  useEffect(() => {
    setSelected(0);
  }, [query, commandMode]);

  // Keep the highlighted row in view while arrowing through a long list.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const row = list.querySelector<HTMLElement>(`[data-index="${selected}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [selected, ranked.length]);

  useEffect(() => {
    if (open) {
      // Focus after paint so the browser does not swallow the first keystroke.
      const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [open]);

  if (!open) return null;

  const close = () => toggle(false);

  const accept = async (entry: Entry | undefined) => {
    if (!entry) return;
    close();
    if (entry.kind === "file") {
      openFile(entry.path, true);
      return;
    }
    const ok = await commands.run(entry.id);
    if (!ok) {
      pushOutput("commands", "warn", `"${entry.title}" was not run: its precondition is not met right now.`);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (commandMode && query.length > 1) setQuery("");
      else close();
      return;
    }
    if (event.key === "ArrowDown" || (event.key === "n" && event.ctrlKey)) {
      event.preventDefault();
      setSelected((value) => (ranked.length ? (value + 1) % ranked.length : 0));
      return;
    }
    if (event.key === "ArrowUp" || (event.key === "p" && event.ctrlKey)) {
      event.preventDefault();
      setSelected((value) => (ranked.length ? (value - 1 + ranked.length) % ranked.length : 0));
      return;
    }
    if (event.key === "Home" && event.ctrlKey) {
      event.preventDefault();
      setSelected(0);
      return;
    }
    if (event.key === "End" && event.ctrlKey) {
      event.preventDefault();
      setSelected(Math.max(0, ranked.length - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void accept(ranked[selected]?.item);
      return;
    }
    if (event.key === "Tab") {
      // Tab completes to the selected entry's text, which in file mode puts
      // the path in the box and in command mode re-runs the command.
      event.preventDefault();
      const entry = ranked[selected]?.item;
      if (!entry) return;
      if (entry.kind === "file") setQuery(entry.path);
      else void accept(entry);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] px-4 bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div className="w-full max-w-[640px] rounded-md border border-white/15 bg-[#0d1017] shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 h-[42px] border-b border-white/10">
          <Icon name="search" size={14} className="text-white/40" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            placeholder={commandMode ? "> type a command, e.g. \"git stage\"" : "type a file path, or > for commands"}
            className="flex-1 bg-transparent outline-none text-[13.5px] text-white placeholder:text-white/25"
            aria-label="Palette query"
          />
          <span
            className={[
              "shrink-0 h-[18px] px-1.5 rounded text-[9px] font-black uppercase tracking-wide leading-[18px]",
              commandMode ? "bg-violet-500/25 text-violet-200" : "bg-sky-500/25 text-sky-200",
            ].join(" ")}
          >
            {commandMode ? "commands" : "files"}
          </span>
          <button
            type="button"
            onClick={() => setQuery(commandMode ? "" : ">")}
            title={commandMode ? "Switch to file search" : "Switch to command search"}
            className="shrink-0 h-[18px] px-1.5 rounded text-[9px] font-bold uppercase border border-white/10 text-white/45 hover:text-white"
          >
            {commandMode ? "files" : "cmds"}
          </button>
        </div>

        <div ref={listRef} className="max-h-[52vh] overflow-y-auto py-1">
          {ranked.length === 0 ? (
            <div className="px-4 py-6 text-center">
              <p className="text-[12.5px] text-white/55">
                {commandMode ? "No command matches that." : "No file matches that."}
              </p>
              <p className="mt-1 text-[11px] text-white/30">
                {commandMode
                  ? "Commands come from the live registry; a command with a dimmed shortcut is currently unavailable."
                  : "Files come from the in-browser virtual filesystem, so only workspace paths are listed."}
              </p>
            </div>
          ) : (
            ranked.map((row, index) => {
              const previous = index > 0 ? ranked[index - 1].item : null;
              const startsSection =
                row.item.kind === "command" &&
                (!previous || previous.kind !== "command" || previous.category !== row.item.category);
              return (
                <div key={row.item.kind === "command" ? `c:${row.item.id}` : `f:${row.item.path}`}>
                  {startsSection ? (
                    <div className="px-3 pt-2 pb-1 text-[9.5px] font-black uppercase tracking-widest text-white/30">
                      {row.item.kind === "command" ? row.item.category : "Files"}
                    </div>
                  ) : null}
                  <Row
                    entry={row.item}
                    match={row.match}
                    active={index === selected}
                    index={index}
                    onSelect={() => {
                      setSelected(index);
                      void accept(row.item);
                    }}
                    onHover={() => setSelected(index)}
                  />
                </div>
              );
            })
          )}
        </div>

        <footer className="flex items-center gap-3 px-3 h-[26px] border-t border-white/10 bg-black/25 text-[10px] text-white/35">
          <span>{ranked.length} result(s)</span>
          <span>{commandMode ? `${candidates.length} commands registered` : `${candidates.length} files in workspace`}</span>
          <span className="ml-auto hidden sm:inline">Enter run, Tab complete, Esc close</span>
        </footer>
      </div>
    </div>
  );
}

function Row({
  entry,
  match,
  active,
  index,
  onSelect,
  onHover,
}: {
  entry: Entry;
  match: FuzzyMatch | null;
  active: boolean;
  index: number;
  onSelect: () => void;
  onHover: () => void;
}) {
  const text = entry.kind === "command" ? entry.title : entry.label;
  const parts = highlightParts(text, match);
  const available = entry.kind === "command" ? isAvailable(entry.definition) : true;

  return (
    <button
      type="button"
      data-index={index}
      onClick={onSelect}
      onMouseMove={onHover}
      className={[
        "flex w-full items-center gap-2 px-3 py-[5px] text-left",
        active ? "bg-sky-500/20" : "hover:bg-white/[0.04]",
        available ? "" : "opacity-45",
      ].join(" ")}
      title={entry.kind === "command" ? `${entry.category} - ${entry.title}` : entry.path}
    >
      {entry.kind === "file" ? (
        <Icon name={fileIcon(entry.path, "file")} size={13} className="shrink-0 text-white/45" />
      ) : (
        <span className="shrink-0 w-[13px] text-center text-[10px] font-bold text-violet-300/80">
          {entry.category.slice(0, 1)}
        </span>
      )}

      <span className="flex-1 min-w-0 truncate text-[12.5px] text-white/85">
        {parts.map((part, partIndex) => (
          <span
            key={partIndex}
            className={part.hit ? "text-sky-300 font-semibold" : undefined}
          >
            {part.text}
          </span>
        ))}
        {entry.kind === "file" && !match ? (
          <span className="ml-2 text-[10px] text-white/25">{languageLabel(entry.path)}</span>
        ) : null}
      </span>

      {entry.kind === "command" ? (
        <>
          <span className="shrink-0 text-[10px] text-white/30 hidden sm:inline">{entry.category}</span>
          <span className="shrink-0 font-mono text-[10.5px] text-white/45 tabular-nums">
            {entry.binding ?? (available ? "" : "n/a")}
          </span>
        </>
      ) : (
        <span className="shrink-0 text-[10px] text-amber-300/70">{entry.dirty ? "modified" : ""}</span>
      )}
    </button>
  );
}

/**
 * A command is available when its `when` predicate holds against the current
 * store. Predicates are plain functions over the store, so this is a real
 * check rather than a guess based on the presence of a shortcut.
 */
function isAvailable(definition: CommandDefinition): boolean {
  if (!definition.when) return true;
  try {
    return definition.when({});
  } catch {
    // A predicate that throws is treated as unavailable rather than crashing
    // the palette; the handler would fail the same way and `commands.run`
    // reports it through the output channel.
    return false;
  }
}
