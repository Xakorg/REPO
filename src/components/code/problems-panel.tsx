"use client";

/**
 * Problems panel.
 *
 * The list is `state.diagnostics`, produced by `src/lib/ide/diagnostics.ts`,
 * which runs real analysis passes over every open buffer: an unterminated
 * string, an unclosed bracket, a `const` assigned twice, an unused import, a
 * missing `await`, a `TODO` marker, a line over the configured width, and so
 * on. Nothing in this panel is authored by hand; if a row is here the analyzer
 * found it in the text you can see.
 *
 * Interactions that matter:
 *
 *   - severity and source filters, both driven by the diagnostics themselves
 *   - grouping by file versus a flat list
 *   - clicking a row opens the file and moves the caret to the diagnostic's
 *     start position, using the same `setCursor` path the outline uses
 *   - quick fix: when a diagnostic carries a `fix`, the row offers it, and
 *     applying runs the fix's byte-range edits against the live buffer and
 *     then re-runs the analyzer, so a fix that does not actually clear the
 *     problem is immediately visible
 *   - "fix all in file" applies every fixable diagnostic in the active file
 *
 * The counts in the header are `ProblemsSummary`, recomputed by the store on
 * every buffer change, so the badge in the activity bar and the number here
 * are the same number.
 */

import { useMemo, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import type { Diagnostic, Severity } from "@/lib/ide/diagnostics";
import { Icon } from "./icons";

const SEVERITY_ORDER: Severity[] = ["error", "warning", "info", "hint"];

const SEVERITY_TONE: Record<Severity, string> = {
  error: "text-rose-400",
  warning: "text-amber-400",
  info: "text-sky-400",
  hint: "text-white/40",
};

const SEVERITY_ICON: Record<Severity, "error" | "warning" | "info" | "problems"> = {
  error: "error",
  warning: "warning",
  info: "info",
  hint: "problems",
};

export function ProblemsPanel() {
  const diagnostics = useWorkspace((state) => state.diagnostics);
  const problems = useWorkspace((state) => state.problems);
  const openFile = useWorkspace((state) => state.openFile);
  const setCursor = useWorkspace((state) => state.setCursor);
  const updateBuffer = useWorkspace((state) => state.updateBuffer);
  const tabs = useWorkspace((state) => state.tabs);
  const refreshDiagnostics = useWorkspace((state) => state.refreshDiagnostics);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const activeTab = useWorkspace((state) => state.activeTab);

  const [severityFilter, setSeverityFilter] = useState<Set<Severity>>(() => new Set(SEVERITY_ORDER));
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [groupByFile, setGroupByFile] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [hideFixed, setHideFixed] = useState(false);
  const [applied, setApplied] = useState<Set<string>>(() => new Set());

  const sources = useMemo(() => {
    const set = new Set<string>();
    for (const diagnostic of diagnostics) set.add(diagnostic.source);
    return [...set].sort();
  }, [diagnostics]);

  const filtered = useMemo(
    () =>
      diagnostics.filter((diagnostic) => {
        if (!severityFilter.has(diagnostic.severity)) return false;
        if (sourceFilter !== "all" && diagnostic.source !== sourceFilter) return false;
        if (hideFixed && applied.has(diagnosticKey(diagnostic))) return false;
        return true;
      }),
    [diagnostics, severityFilter, sourceFilter, hideFixed, applied],
  );

  const grouped = useMemo(() => {
    if (!groupByFile) return [{ path: "(all files)", items: filtered }];
    const map = new Map<string, Diagnostic[]>();
    for (const diagnostic of filtered) {
      const bucket = map.get(diagnostic.path) ?? [];
      bucket.push(diagnostic);
      map.set(diagnostic.path, bucket);
    }
    return [...map.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([path, items]) => ({ path, items }));
  }, [filtered, groupByFile]);

  const jump = (diagnostic: Diagnostic) => {
    openFile(diagnostic.path, true);
    setCursor(diagnostic.path, {
      line: diagnostic.range.startLine,
      column: diagnostic.range.startColumn,
      offset: 0,
    });
  };

  const applyFix = (diagnostic: Diagnostic) => {
    if (!diagnostic.fix) return;
    const tab = tabs.find((item) => item.path === diagnostic.path);
    const source = tab ? tab.content : null;
    if (source === null) {
      pushOutput("problems", "error", `Cannot fix ${diagnostic.path}: the file is not open in a buffer.`);
      return;
    }
    // Edits are byte ranges; apply from the end so earlier offsets survive.
    let next = source;
    for (const edit of [...diagnostic.fix.edits].sort((a, b) => b.start - a.start)) {
      next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
    }
    updateBuffer(diagnostic.path, next);
    setApplied((current) => new Set(current).add(diagnosticKey(diagnostic)));
    refreshDiagnostics();
    pushOutput("problems", "success", `Applied "${diagnostic.fix.title}" in ${diagnostic.path}.`);
  };

  const fixAllInActiveFile = () => {
    if (!activeTab) return;
    const targets = diagnostics.filter((item) => item.path === activeTab && item.fix);
    if (!targets.length) {
      pushOutput("problems", "info", `No fixable diagnostics in ${activeTab}.`);
      return;
    }
    const tab = tabs.find((item) => item.path === activeTab);
    if (!tab) return;
    let next = tab.content;
    // Every fix stores absolute byte offsets into the buffer it was computed
    // from, and all of these diagnostics came from that same buffer. Merging
    // them into one pass and applying from the end keeps every earlier offset
    // valid while the text underneath changes.
    const edits = targets.flatMap((item) => item.fix?.edits ?? []).sort((a, b) => b.start - a.start);
    let appliedCount = 0;
    for (const edit of edits) {
      next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
      appliedCount++;
    }
    updateBuffer(activeTab, next);
    setApplied((current) => {
      const copy = new Set(current);
      for (const item of targets) copy.add(diagnosticKey(item));
      return copy;
    });
    refreshDiagnostics();
    pushOutput("problems", "success", `Applied ${appliedCount} fix(es) in ${activeTab}.`);
  };

  const counts: Array<[Severity, number]> = [
    ["error", problems.errors],
    ["warning", problems.warnings],
    ["info", problems.infos],
    ["hint", problems.hints],
  ];

  const fixable = diagnostics.filter((item) => item.fix).length;

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <header className="shrink-0 h-[26px] px-2 flex items-center gap-2 border-b border-white/10 bg-[#0b0d14]">
        <span className="text-[10px] font-black uppercase tracking-widest text-white/45">Problems</span>

        {counts.map(([severity, count]) => (
          <button
            key={severity}
            type="button"
            title={`Toggle ${severity} (${count})`}
            onClick={() =>
              setSeverityFilter((current) => {
                const next = new Set(current);
                if (next.has(severity)) next.delete(severity);
                else next.add(severity);
                return next;
              })
            }
            className={[
              "h-[18px] px-1.5 rounded text-[10px] font-bold tabular-nums border transition-colors",
              severityFilter.has(severity)
                ? "border-white/20 bg-white/10 text-white/80"
                : "border-transparent bg-transparent text-white/25 line-through",
            ].join(" ")}
          >
            <span className={SEVERITY_TONE[severity]}>{count}</span>
          </button>
        ))}

        <select
          value={sourceFilter}
          onChange={(event) => setSourceFilter(event.target.value)}
          title="Filter by analyzer"
          className="h-[18px] bg-[#07090e] border border-white/15 rounded px-1 text-[10px] text-white/70 outline-none"
        >
          <option value="all">all analyzers</option>
          {sources.map((source) => (
            <option key={source} value={source}>
              {source}
            </option>
          ))}
        </select>

        <div className="flex-1" />

        <button
          type="button"
          onClick={() => setHideFixed((value) => !value)}
          className={`h-[18px] px-1.5 rounded text-[9px] font-bold uppercase border ${hideFixed ? "border-emerald-500/50 text-emerald-300" : "border-white/10 text-white/40"}`}
        >
          hide fixed
        </button>
        <button
          type="button"
          onClick={() => setGroupByFile((value) => !value)}
          className={`h-[18px] px-1.5 rounded text-[9px] font-bold uppercase border ${groupByFile ? "border-sky-500/50 text-sky-300" : "border-white/10 text-white/40"}`}
        >
          {groupByFile ? "by file" : "flat"}
        </button>
        <button
          type="button"
          onClick={fixAllInActiveFile}
          disabled={!activeTab || !fixable}
          title="Apply every fixable diagnostic in the active file"
          className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-30"
        >
          fix all in file
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="h-full grid place-items-center px-6 text-center">
            <div className="space-y-1.5">
              <Icon name="check" size={22} className="mx-auto text-emerald-400" />
              <p className="text-[12px] text-white/60">
                {diagnostics.length === 0 ? "No problems found." : "No problem matches the current filters."}
              </p>
              <p className="text-[11px] text-white/30 leading-snug">
                The analyzers run over the live buffer on every keystroke, so this is the state of the file right now.
              </p>
            </div>
          </div>
        ) : (
          grouped.map((group) => {
            const isCollapsed = collapsed.has(group.path);
            return (
              <section key={group.path}>
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (next.has(group.path)) next.delete(group.path);
                      else next.add(group.path);
                      return next;
                    })
                  }
                  className="sticky top-0 z-10 flex w-full items-center gap-1.5 bg-[#0d1017] px-2 py-1 text-left border-b border-white/5 hover:bg-white/[0.04]"
                >
                  <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} size={12} className="text-white/40" />
                  <span className="truncate text-[11.5px] font-semibold text-white/80">{group.path}</span>
                  <span className="ml-auto text-[10px] tabular-nums text-white/35">{group.items.length}</span>
                </button>

                {isCollapsed
                  ? null
                  : group.items.map((diagnostic) => (
                      <DiagnosticRow
                        key={diagnosticKey(diagnostic)}
                        diagnostic={diagnostic}
                        fixed={applied.has(diagnosticKey(diagnostic))}
                        onJump={() => jump(diagnostic)}
                        onFix={() => applyFix(diagnostic)}
                      />
                    ))}
              </section>
            );
          })
        )}
      </div>

      <footer className="shrink-0 h-[22px] px-2 flex items-center gap-3 border-t border-white/10 text-[9px] text-white/35">
        <span>{filtered.length} shown of {diagnostics.length}</span>
        <span>{fixable} carry a concrete fix</span>
        <span className="ml-auto">
          analyzers: syntax, scope, promise handling, naming, style, todo markers
        </span>
      </footer>
    </div>
  );
}

function DiagnosticRow({
  diagnostic,
  fixed,
  onJump,
  onFix,
}: {
  diagnostic: Diagnostic;
  fixed: boolean;
  onJump: () => void;
  onFix: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onJump}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onJump();
        }
      }}
      className="group flex items-start gap-2 px-2 pl-6 py-[3px] cursor-pointer hover:bg-sky-500/10 border-b border-white/[0.03]"
    >
      <Icon
        name={SEVERITY_ICON[diagnostic.severity]}
        size={12}
        className={`mt-[2px] shrink-0 ${SEVERITY_TONE[diagnostic.severity]}`}
      />
      <span className="flex-1 min-w-0">
        <span className="block text-[11.5px] leading-snug text-white/80 break-words">
          {diagnostic.message}
          {diagnostic.code ? <span className="ml-1.5 text-white/30">[{diagnostic.code}]</span> : null}
          {fixed ? <span className="ml-1.5 text-emerald-300">fixed</span> : null}
        </span>
        <span className="block text-[10px] text-white/35">
          {diagnostic.source} at {diagnostic.range.startLine}:{diagnostic.range.startColumn}
          {diagnostic.relatedInformation?.length
            ? ` - ${diagnostic.relatedInformation.length} related`
            : ""}
        </span>
      </span>

      {diagnostic.fix ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onFix();
          }}
          title={diagnostic.fix.title}
          className="shrink-0 h-[18px] px-1.5 rounded border border-emerald-500/40 text-[9px] font-bold uppercase text-emerald-300 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-emerald-500/15"
        >
          fix
        </button>
      ) : null}
    </div>
  );
}

function diagnosticKey(diagnostic: Diagnostic): string {
  return `${diagnostic.path}:${diagnostic.range.startLine}:${diagnostic.range.startColumn}:${diagnostic.code}:${diagnostic.message}`;
}
