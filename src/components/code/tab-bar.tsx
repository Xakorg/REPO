"use client";

/**
 * Editor tab strip.
 *
 * Tabs are the store's `EditorTab[]`, which is also where the dirty marker
 * comes from: a tab is dirty when `tab.content !== tab.saved`, so the dot on a
 * tab is a real comparison of the live buffer against the bytes that were last
 * written to the virtual filesystem, not a flag someone forgot to clear.
 *
 * What this component owns:
 *
 *   - middle-click, close button and Ctrl+W closing through `closeTab`
 *   - middle-click on empty space closing everything (`closeAllTabs`)
 *   - horizontal overflow with pointer-drag panning, so twenty open files are
 *     reachable without a dropdown hiding them
 *   - the preview tab styling: a file opened with `preview: true` (single
 *     click in the explorer) is italic until it is edited, which is the visual
 *     contract for "this tab will be replaced by the next single click"
 *   - the language label and the git status letter for each tab, read from the
 *     git engine's status entries, so a modified file shows M in its own tab
 *
 * It deliberately does not do any file IO. Saving is `saveFile`, which the
 * keyboard shortcut and the floppy button both call.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace, type EditorTab } from "@/lib/code/workspace-store";
import { Icon, fileIcon, languageLabel } from "./icons";

export function TabBar() {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTab = useWorkspace((state) => state.activeTab);
  const setActiveTab = useWorkspace((state) => state.setActiveTab);
  const closeTab = useWorkspace((state) => state.closeTab);
  const closeOtherTabs = useWorkspace((state) => state.closeOtherTabs);
  const closeAllTabs = useWorkspace((state) => state.closeAllTabs);
  const saveFile = useWorkspace((state) => state.saveFile);
  const git = useWorkspace((state) => state.git);
  const revision = useWorkspace((state) => state.revision);
  const problems = useWorkspace((state) => state.problems);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const dragState = useRef<{ startX: number; startScroll: number } | null>(null);

  // Git status letters, recomputed whenever the workspace revision changes so
  // the M on a tab tracks the real index rather than a cached flag.
  const statusByPath = new Map<string, string>();
  try {
    if (git.isInitialized) {
      for (const entry of git.statusEntries()) {
        const letter = entry.untracked
          ? "U"
          : entry.indexState !== " "
            ? entry.indexState
            : entry.worktreeState !== " "
              ? entry.worktreeState
              : " ";
        if (letter !== " ") statusByPath.set(entry.path, letter);
      }
    }
  } catch {
    // A repository mid-write is not a reason to lose the tab strip.
  }
  void revision;

  const errorCountByPath = new Map<string, number>();
  for (const diagnostic of problems.byFile) errorCountByPath.set(diagnostic.path, diagnostic.errors);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 1) return;
    const strip = stripRef.current;
    if (!strip) return;
    event.preventDefault();
    dragState.current = { startX: event.clientX, startScroll: strip.scrollLeft };
    document.body.style.cursor = "grabbing";
  };

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragState.current;
      const strip = stripRef.current;
      if (!drag || !strip) return;
      const next = drag.startScroll - (event.clientX - drag.startX);
      strip.scrollLeft = next;
      setDragOffset(next);
    };
    const onUp = () => {
      if (!dragState.current) return;
      dragState.current = null;
      document.body.style.cursor = "";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
  }, []);

  // Keep the active tab visible when it is opened from the palette or a
  // go-to-definition jump rather than by clicking.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeTab) return;
    const element = strip.querySelector<HTMLElement>(`[data-path="${CSS.escape(activeTab)}"]`);
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);

  const wheelPan = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const strip = stripRef.current;
    if (!strip) return;
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      strip.scrollLeft += event.deltaX || event.deltaY;
    }
  }, []);

  if (tabs.length === 0) {
    return (
      <div className="h-[34px] shrink-0 flex items-center px-3 border-b border-white/10 bg-[#0b0d14] text-[11px] text-white/30">
        No file open. Pick one from the explorer, or press Ctrl+P for the palette.
      </div>
    );
  }

  return (
    <div className="h-[34px] shrink-0 flex items-stretch border-b border-white/10 bg-[#0b0d14] min-w-0">
      <div
        ref={stripRef}
        onWheel={wheelPan}
        onPointerDown={onPointerDown}
        className="flex-1 min-w-0 flex items-stretch overflow-x-auto overflow-y-hidden scrollbar-thin"
        style={{ scrollBehavior: dragState.current ? "auto" : "smooth" }}
        onAuxClick={(event) => {
          if (event.button === 1) closeAllTabs();
        }}
        role="tablist"
        aria-label="Open editors"
      >
        {tabs.map((tab) => (
          <Tab
            key={tab.path}
            tab={tab}
            active={tab.path === activeTab}
            statusLetter={statusByPath.get(tab.path) ?? ""}
            errorCount={errorCountByPath.get(tab.path) ?? 0}
            onSelect={() => setActiveTab(tab.path)}
            onClose={() => closeTab(tab.path)}
            onCloseOthers={() => closeOtherTabs(tab.path)}
            onCloseAll={closeAllTabs}
            onSave={() => void saveFile(tab.path)}
          />
        ))}
      </div>

      <div className="shrink-0 flex items-center gap-1 px-2 border-l border-white/10">
        <button
          type="button"
          title="Save the active file (Ctrl+S)"
          onClick={() => activeTab && void saveFile(activeTab)}
          disabled={!activeTab}
          className="h-[22px] w-[22px] grid place-items-center rounded text-white/45 hover:text-white hover:bg-white/10 disabled:opacity-30"
        >
          <Icon name="save" size={13} />
        </button>
        <button
          type="button"
          title="Close every open tab"
          onClick={closeAllTabs}
          disabled={tabs.length === 0}
          className="h-[22px] w-[22px] grid place-items-center rounded text-white/45 hover:text-white hover:bg-white/10 disabled:opacity-30"
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <span className="sr-only">{dragOffset}</span>
    </div>
  );
}

interface TabProps {
  tab: EditorTab;
  active: boolean;
  statusLetter: string;
  errorCount: number;
  onSelect: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onCloseAll: () => void;
  onSave: () => void;
}

function Tab({ tab, active, statusLetter, errorCount, onSelect, onClose, onCloseOthers, onCloseAll, onSave }: TabProps) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const dirty = tab.content !== tab.saved;
  const fileName = tab.path.split("/").pop() ?? tab.path;
  const icon = fileIcon(tab.path, "file");

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  return (
    <div
      data-path={tab.path}
      role="tab"
      aria-selected={active}
      title={`${tab.path}\n${languageLabel(tab.path)}${dirty ? "\nunsaved changes" : "\nsaved"}`}
      onClick={onSelect}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.stopPropagation();
          onClose();
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu(true);
      }}
      className={[
        "group relative flex items-center gap-1.5 pl-2.5 pr-1.5 min-w-[110px] max-w-[220px] border-r border-white/10 cursor-pointer select-none text-[12px] transition-colors",
        active
          ? "bg-[#0d1017] text-white"
          : "bg-transparent text-white/50 hover:text-white/80 hover:bg-white/[0.04]",
      ].join(" ")}
    >
      {active ? <span className="absolute inset-x-0 top-0 h-[2px] bg-sky-400" /> : null}

      <Icon name={icon} size={13} className={active ? "text-sky-300" : "text-white/40"} />

      <span className={["truncate flex-1", tab.preview && !dirty ? "italic" : ""].join(" ")}>{fileName}</span>

      {errorCount > 0 ? (
        <span
          className="shrink-0 text-[9px] font-bold text-rose-400 tabular-nums"
          title={`${errorCount} error(s) in this file`}
        >
          {errorCount}
        </span>
      ) : null}

      {statusLetter ? (
        <span
          className={[
            "shrink-0 text-[9px] font-black uppercase",
            statusLetter === "?" || statusLetter === "U" ? "text-amber-300" : "text-emerald-300",
          ].join(" ")}
          title={`git status ${statusLetter}`}
        >
          {statusLetter}
        </span>
      ) : null}

      {dirty ? (
        <span className="shrink-0 h-2 w-2 rounded-full bg-amber-400" title="Unsaved changes" />
      ) : null}

      <button
        type="button"
        title="Close (Ctrl+W)"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
        className="shrink-0 h-[16px] w-[16px] grid place-items-center rounded hover:bg-white/15 opacity-0 group-hover:opacity-100 focus:opacity-100"
      >
        <Icon name="close" size={11} />
      </button>

      {menu ? (
        <div
          ref={menuRef}
          className="absolute left-0 top-full z-40 mt-px w-44 rounded border border-white/15 bg-[#0d1017] py-1 shadow-2xl"
        >
          <MenuItem label="Save" hint="Ctrl+S" onClick={() => { setMenu(false); onSave(); }} />
          <MenuItem label="Close" hint="Ctrl+W" onClick={() => { setMenu(false); onClose(); }} />
          <MenuItem label="Close others" onClick={() => { setMenu(false); onCloseOthers(); }} />
          <MenuItem label="Close all" onClick={() => { setMenu(false); onCloseAll(); }} />
          <div className="my-1 border-t border-white/10" />
          <div className="px-2 py-1 text-[10px] text-white/35 break-all">{tab.path}</div>
        </div>
      ) : null}
    </div>
  );
}

function MenuItem({ label, hint, onClick }: { label: string; hint?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 px-2 py-1 text-left text-[11.5px] text-white/70 hover:bg-sky-500/20 hover:text-white"
    >
      <span className="flex-1">{label}</span>
      {hint ? <span className="text-[10px] text-white/30">{hint}</span> : null}
    </button>
  );
}
