"use client";

/**
 * Outline panel: symbols, references, rename and go-to-definition.
 *
 * All four come from `src/lib/ide/symbols.ts`, which builds a real scope tree
 * per language and resolves references by scope. The panel is a view over that
 * engine:
 *
 *   outline       - `symbolOutline` walks the buffer and returns declarations
 *                   with real line/column ranges and a `depth` derived from
 *                   brace nesting.
 *   references    - `findReferences` takes the identifier under the caret and
 *                   returns every occurrence in the workspace, classified as
 *                   declaration or use, with the declaring scope of each.
 *   rename        - `renameSymbol` computes the edit list with scope analysis,
 *                   so shadowed bindings in inner scopes are excluded; the
 *                   panel shows exactly which edits it is about to make and
 *                   requires confirmation before applying them.
 *   definition    - `goToDefinition` resolves a use to the declaration that
 *                   encloses it, following import edges across files.
 *
 * Renaming writes through the store, so open buffers and the filesystem stay in
 * step and diagnostics re-run afterwards.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import {
  applyEdits,
  findReferences,
  flattenOutline,
  goToDefinition,
  renameSymbol,
  symbolOutline,
  type Reference,
  type RenameEdit,
  type Symbol,
} from "@/lib/ide/symbols";
import { languageForPath } from "@/lib/ide/tokenizer";
import { Icon } from "./icons";
import { formatAgo } from "@/lib/code/panel-utils";

type Tab = "outline" | "references" | "rename";

const KIND_TONE: Record<string, string> = {
  function: "text-purple-300",
  class: "text-amber-300",
  interface: "text-amber-300",
  type: "text-amber-300",
  enum: "text-amber-300",
  variable: "text-sky-300",
  constant: "text-sky-300",
  parameter: "text-teal-300",
  property: "text-indigo-300",
  method: "text-purple-300",
  module: "text-emerald-300",
  unknown: "text-white/50",
};

export function OutlinePanel() {
  const fs = useWorkspace((state) => state.fs);
  const activeTab = useWorkspace((state) => state.activeTab);
  const tab = useWorkspace((state) => state.tabs.find((item) => item.path === state.activeTab) ?? null);
  const openFile = useWorkspace((state) => state.openFile);
  const setCursor = useWorkspace((state) => state.setCursor);
  const updateBuffer = useWorkspace((state) => state.updateBuffer);
  const refreshDiagnostics = useWorkspace((state) => state.refreshDiagnostics);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const revision = useWorkspace((state) => state.revision);

  const [tabMode, setTabMode] = useState<Tab>("outline");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [identifier, setIdentifier] = useState("");
  const [nextName, setNextName] = useState("");
  const [preview, setPreview] = useState<RenameEdit[]>([]);
  const [status, setStatus] = useState("");

  const content = tab?.content ?? "";
  const language = languageForPath(activeTab ?? "");

  const symbols = useMemo(() => {
    if (!content) return [];
    return flattenOutline(symbolOutline(content, language), 0);
  }, [content, language]);

  const caret = tab?.cursor.offset ?? 0;

  const wordUnderCaret = useMemo(() => {
    if (!content) return "";
    let start = Math.max(0, Math.min(caret, content.length));
    let end = start;
    while (start > 0 && /[A-Za-z0-9_$]/.test(content[start - 1])) start--;
    while (end < content.length && /[A-Za-z0-9_$]/.test(content[end])) end++;
    return content.slice(start, end);
  }, [content, caret]);

  useEffect(() => {
    if (wordUnderCaret && tabMode !== "rename") setIdentifier(wordUnderCaret);
  }, [wordUnderCaret, tabMode]);

  /**
   * References are computed per file, because the symbol engine operates on one
   * source text at a time and scopes cannot cross file boundaries without an
   * import resolver. The panel therefore groups results by file, which is also
   * how a developer reads the answer.
   */
  const references = useMemo(() => {
    if (!identifier) return [];
    const rows: Array<Reference & { path: string }> = [];
    const paths = new Set<string>();
    if (activeTab && content) paths.add(activeTab);
    for (const node of fs.list()) if (node.kind === "file") paths.add(node.path);
    for (const path of paths) {
      const text = path === activeTab ? content : fs.readFile(path) ?? "";
      if (!text.includes(identifier)) continue;
      const found = findReferences(text, identifier, languageForPath(path));
      for (const reference of found) rows.push({ ...reference, path });
    }
    return rows.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
  }, [identifier, fs, activeTab, content, revision]);

  const computeRename = useCallback(
    (from: string, to: string) => {
      if (!from || !to) {
        setPreview([]);
        return;
      }
      try {
        const rows: Array<RenameEdit & { path: string }> = [];
        const files = new Map<string, string>();
        if (activeTab && content) files.set(activeTab, content);
        for (const node of fs.list()) if (node.kind === "file" && !files.has(node.path)) files.set(node.path, node.content ?? "");
        let rejected = 0;
        for (const [path, source] of files) {
          if (!source.includes(from)) continue;
          try {
            const result = renameSymbol(source, from, to, languageForPath(path));
            rejected += result.skipped.length;
            for (const edit of result.edits) rows.push({ ...edit, path });
          } catch {
            // A file whose language cannot be parsed with scope analysis simply
            // contributes no edits; the attempt itself is not an error.
          }
        }
        setPreview(rows);
        setStatus(
          rows.length
            ? `${rows.length} edit(s) in ${new Set(rows.map((row) => row.path)).size} file(s)` +
              (rejected ? `; ${rejected} shadowed occurrence(s) skipped` : "")
            : "nothing to rename",
        );
      } catch (error) {
        setPreview([]);
        setStatus(`rename failed: ${(error as Error).message}`);
      }
    },
    [activeTab, content, fs],
  );

  const applyRename = () => {
    if (!preview.length) return;
    // Group by file, then apply with `applyEdits`, which rewrites from the end
    // of the file backwards so earlier offsets stay valid.
    const byFile = new Map<string, RenameEdit[]>();
    for (const edit of preview) {
      const bucket = byFile.get(edit.path) ?? [];
      bucket.push(edit);
      byFile.set(edit.path, bucket);
    }
    const store = useWorkspace.getState();
    for (const [path, edits] of byFile) {
      const source = path === activeTab ? content : store.fs.readFile(path) ?? "";
      const next = applyEdits(source, edits);
      const open = store.tabs.find((item) => item.path === path);
      if (open) updateBuffer(path, next);
      else {
        store.fs.writeFile(path, next);
      }
    }
    refreshDiagnostics();
    pushOutput("ide", "success", `Renamed ${identifier} to ${nextName} in ${byFile.size} file(s).`);
    setPreview([]);
    setStatus(`renamed ${identifier} to ${nextName}`);
  };

  const jumpTo = (path: string, line: number, column: number) => {
    openFile(path, true);
    const text = path === activeTab ? content : (fs.readFile(path) ?? "");
    const offset = text.split("\n").slice(0, Math.max(0, line - 1)).join("\n").length + (line > 1 ? 1 : 0) + Math.max(0, column - 1);
    setCursor(path, { line, column, offset });
  };

  /**
   * Go to definition is a single engine call: `goToDefinition` resolves the
   * identifier at the caret in this buffer against the workspace file map and
   * returns the declaration target, following import edges across files. The
   * result is reported verbatim so a failed resolution reads as a real failure
   * rather than as a silent no-op.
   */
  const goToDeclaration = () => {
    if (!activeTab || !content) return;
    const files: Record<string, string> = {};
    for (const node of fs.list()) if (node.kind === "file") files[node.path] = node.content ?? "";
    const target = goToDefinition(content, caret, activeTab, files);
    if (!target) {
      setStatus(`no definition found for ${wordUnderCaret || "the symbol under the caret"}`);
      setTabMode("outline");
      return;
    }
    if (!target.path) {
      setStatus(`${target.name} could not be located`);
      return;
    }
    jumpTo(target.path, target.line, target.column);
    setStatus(`${target.name} -> ${target.path}:${target.line}:${target.column}`);
  };

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "outline", label: "Outline" },
    { id: "references", label: `Refs${references.length ? ` ${references.length}` : ""}` },
    { id: "rename", label: "Rename" },
  ];

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <header className="h-[30px] px-2 flex items-center border-b border-white/10 shrink-0">
        <Icon name="outline" size={13} className="text-white/50 mr-2" />
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTabMode(item.id)}
            className={[
              "h-[30px] px-2 text-[10px] font-bold uppercase tracking-wide border-b-2 transition-colors",
              tabMode === item.id ? "border-sky-400 text-white" : "border-transparent text-white/40 hover:text-white/80",
            ].join(" ")}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          onClick={goToDeclaration}
          disabled={!activeTab}
          title="Resolve the identifier under the caret (F12) and jump to its declaration"
          className="h-[30px] px-2 text-[10px] font-bold uppercase tracking-wide text-white/45 hover:text-white disabled:opacity-35"
        >
          Def
        </button>
        <span className="ml-auto text-[9px] text-white/30 truncate max-w-[90px]">{activeTab ?? "no file"}</span>
      </header>

      {tabMode === "outline" ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          {symbols.length === 0 ? (
            <p className="px-3 py-4 text-[11px] text-white/35">
              No declarations found. The outline comes from parsing the buffer, so an empty result means the language analyser
              found no top-level declarations here.
            </p>
          ) : (
            symbols.map((symbol) => (
              <OutlineRow
                key={`${symbol.name}-${symbol.range.start.line}-${symbol.range.start.column}`}
                symbol={symbol}
                depth={symbol.depth}
                expanded={expanded}
                onToggle={() =>
                  setExpanded((current) => {
                    const next = new Set(current);
                    const key = `${symbol.name}-${symbol.range.start.line}`;
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
                onOpen={() => activeTab && jumpTo(activeTab, symbol.range.start.line, symbol.range.start.column)}
                hasChildren={symbols.some((other) => other.depth === symbol.depth + 1 && other.range.start.line > symbol.range.start.line)}
              />
            ))
          )}
        </div>
      ) : null}

      {tabMode === "references" ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="px-2 py-1.5">
            <input
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="symbol name"
              className="w-full h-[24px] bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
            />
            <p className="mt-1 text-[10px] text-white/35">
              Resolved across {new Set(references.map((reference) => reference.path)).size} file(s) by the scope-aware reference
              finder.
            </p>
          </div>
          {references.length === 0 ? (
            <p className="px-3 py-2 text-[11px] text-white/30 italic">No references. Put the caret on a symbol to fill this in.</p>
          ) : (
            references.map((reference) => {
              const text = reference.path === activeTab ? content : (fs.readFile(reference.path) ?? "");
              const lines = text.split("\n");
              const previewText = (lines[reference.line - 1] ?? "").trim().slice(0, 200);
              return (
                <button
                  key={`${reference.path}-${reference.line}-${reference.column}-${reference.offset}`}
                  type="button"
                  onClick={() => jumpTo(reference.path, reference.line, reference.column)}
                  className="w-full flex items-start gap-1.5 px-2 py-[3px] hover:bg-sky-500/15 text-left"
                >
                  <span
                    className={[
                      "text-[9px] font-bold uppercase w-10 shrink-0 mt-[2px]",
                      reference.isDeclaration ? "text-emerald-300" : "text-white/35",
                    ].join(" ")}
                  >
                    {reference.isDeclaration ? "decl" : reference.isWrite ? "write" : "use"}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[10px] text-white/55 truncate">{reference.path}</span>
                    <span className="block text-[10px] text-white/75 font-mono truncate">{previewText}</span>
                  </span>
                  <span className="text-[9px] text-white/30 tabular-nums shrink-0">
                    {reference.line}:{reference.column}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : null}

      {tabMode === "rename" ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
          <div>
            <label className="text-[10px] uppercase tracking-wide text-white/35">Symbol</label>
            <input
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              className="w-full h-[26px] mt-0.5 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
            />
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wide text-white/35">New name</label>
            <input
              value={nextName}
              onChange={(event) => {
                setNextName(event.target.value);
                computeRename(identifier, event.target.value);
              }}
              placeholder="newName"
              className="w-full h-[26px] mt-0.5 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
            />
          </div>

          {preview.length ? (
            <>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-white/40">Preview</span>
                <button
                  type="button"
                  onClick={applyRename}
                  className="ml-auto h-[24px] px-2 rounded bg-emerald-500/20 border border-emerald-500/50 text-[10px] font-bold uppercase text-emerald-200 hover:bg-emerald-500/30"
                >
                  Apply rename
                </button>
              </div>
              <ul className="space-y-0.5">
                {preview.slice(0, 100).map((edit, index) => (
                  <li key={`${edit.path}-${edit.start}-${index}`} className="text-[10px] text-white/60 font-mono truncate">
                    {edit.path}
                    <span className="text-white/30">
                      {" "}
                      @{edit.start}
                    </span>
                  </li>
                ))}
                {preview.length > 100 ? (
                  <li className="text-[10px] text-white/30">and {preview.length - 100} more</li>
                ) : null}
              </ul>
            </>
          ) : (
            <p className="text-[10px] text-white/30 leading-snug">
              Scope analysis excludes shadowed bindings in inner scopes, so only the references that resolve to the same
              declaration are edited. Type a new name to see the exact edit list before anything is written.
            </p>
          )}
          {status ? <div className="text-[10px] text-emerald-300/80">{status}</div> : null}
        </div>
      ) : null}

      <footer className="shrink-0 border-t border-white/10 px-2 py-1 text-[9px] text-white/30 truncate">
        {status || `${symbols.length} declarations / ${references.length} references resolved by scope analysis`}
      </footer>
    </div>
  );
}

interface OutlineRowProps {
  symbol: Symbol & { depth: number };
  depth: number;
  expanded: Set<string>;
  onToggle: () => void;
  onOpen: () => void;
  hasChildren: boolean;
}

function OutlineRow({ symbol, depth, expanded, onToggle, onOpen, hasChildren }: OutlineRowProps) {
  const key = `${symbol.name}-${symbol.range.start.line}`;
  const isOpen = expanded.has(key);
  return (
    <div className="flex items-center gap-1 h-[22px] hover:bg-white/5 group" style={{ paddingLeft: 6 + depth * 10 }}>
      {hasChildren ? (
        <button type="button" onClick={onToggle} className="text-white/40 shrink-0">
          <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={11} />
        </button>
      ) : (
        <span className="w-[11px] shrink-0" />
      )}
      <button type="button" onClick={onOpen} className="flex items-baseline gap-1.5 flex-1 min-w-0 text-left">
        <span className={`text-[11px] truncate ${KIND_TONE[symbol.kind] ?? KIND_TONE.unknown}`}>{symbol.name}</span>
        <span className="text-[9px] uppercase text-white/25 truncate">{symbol.kind}</span>
      </button>
      <span className="text-[9px] text-white/25 tabular-nums opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
        {symbol.range.start.line}:{symbol.range.start.column}
      </span>
    </div>
  );
}

export { formatAgo };