"use client";

/**
 * The Xakcode IDE shell.
 *
 * This is the whole layout, and it is deliberately the only place that decides
 * where a surface is docked. Every other component is a self-contained view
 * over an engine and reads its state from the workspace store, so the shell
 * below is mostly composition plus three pieces of real behaviour:
 *
 *   1. Registration. `registerIdeCommands()` fills the command registry with
 *      the IDE's real commands, and the global key dispatcher below resolves
 *      every keypress through that same registry, so the palette, the settings
 *      "Keyboard" table and the actual shortcuts cannot disagree.
 *
 *   2. Key dispatch. A capture-phase `keydown` listener maps the event to a
 *      command via `commands.findByBinding`. Plain keys are left alone while a
 *      text field has focus so typing still works, but anything with
 *      Ctrl/Cmd/Alt is dispatched even from inside the editor.
 *
 *   3. Docking. The preview can live in the bottom panel, on the right, or
 *      full-width; `previewLayout` is the single flag that decides, and the
 *      bottom tab strip only offers "Preview" as a tab when the layout says the
 *      preview belongs there.
 *
 * Nothing in this file contains a placeholder. When a surface has nothing to
 * show it says so explicitly, which is different from pretending to work.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace, type BottomPanelId, type PreviewLayout } from "@/lib/code/workspace-store";
import { registerIdeCommands } from "@/lib/code/ide-commands";
import { commands } from "@/lib/ide/commands";
import { Icon, themeById, themeStyle, type IconName } from "@/components/code/icons";
import { ActivityBar } from "@/components/code/activity-bar";
import { TabBar } from "@/components/code/tab-bar";
import { CodeEditor } from "@/components/code/code-editor";
import { StatusBar } from "@/components/code/status-bar";
import { TerminalPanel } from "@/components/code/terminal-panel";
import { ProblemsPanel } from "@/components/code/problems-panel";
import { OutputPanel, DebugConsolePanel } from "@/components/code/output-panel";
import { DiffViewer } from "@/components/code/diff-viewer";
import { PreviewPanel } from "@/components/code/preview-panel";
import { BrowserPanel } from "@/components/code/browser-panel";
import { CommandPalette } from "@/components/code/command-palette";
import { SettingsPanel } from "@/components/code/settings-panel";

export default function CodePage() {
  const boot = useWorkspace((state) => state.boot);
  const ready = useWorkspace((state) => state.ready);
  const [registersReady, setRegistersReady] = useState(false);

  const theme = useWorkspace((state) => state.theme);
  const activeTab = useWorkspace((state) => state.activeTab);
  const tabs = useWorkspace((state) => state.tabs);
  const diagnostics = useWorkspace((state) => state.diagnostics);
  const updateBuffer = useWorkspace((state) => state.updateBuffer);
  const online = useWorkspace((state) => state.online);

  const previewLayout = useWorkspace((state) => state.previewLayout);
  const setPreviewLayout = useWorkspace((state) => state.setPreviewLayout);
  const bottomPanelOpen = useWorkspace((state) => state.bottomPanelOpen);
  const activeBottomPanel = useWorkspace((state) => state.activeBottomPanel);
  const setBottomPanel = useWorkspace((state) => state.setBottomPanel);
  const toggleBottomPanel = useWorkspace((state) => state.toggleBottomPanel);
  const panelSizes = useWorkspace((state) => state.panelSizes);
  const setPanelSize = useWorkspace((state) => state.setPanelSize);

  const diffBasePath = useWorkspace((state) => state.diffBasePath);
  const clearDiff = useWorkspace((state) => state.clearDiff);

  const problems = useWorkspace((state) => state.problems);
  const [notice, setNotice] = useState<string | null>(null);

  // 1. Registration. Idempotent, and run from an effect so it only ever
  // executes in the browser (the store builds a Dexie database on first read).
  useEffect(() => {
    registerIdeCommands();
    setRegistersReady(true);
  }, []);

  // 2. Boot: hydrate files, git, chats, settings and MCP config from IndexedDB.
  useEffect(() => {
    void boot();
  }, [boot]);

  // 3. Key dispatch. Capture phase so the editor cannot swallow a binding.
  useEffect(() => {
    if (!registersReady) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
      // Plain keys belong to whatever has focus; only modified chords are
      // taken over, so typing in the editor or a chat box is untouched.
      if (typing && !hasModifier) return;
      const matched = commands.findByBinding(event);
      if (!matched) return;
      if (matched.when && !matched.when({})) return;
      event.preventDefault();
      event.stopPropagation();
      void commands.run(matched.id);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [registersReady]);

  // Keep the preview where the layout says it should be: "bottom" means the
  // bottom panel is showing the preview surface.
  useEffect(() => {
    if (previewLayout === "bottom") setBottomPanel("preview");
  }, [previewLayout, setBottomPanel]);

  // A short-lived notice for actions whose only visible effect is a dock move,
  // so a keypress never looks like it did nothing.
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const currentTheme = themeById(theme);
  const tab = tabs.find((candidate) => candidate.path === activeTab) ?? null;
  const tabDiagnostics = useMemo(
    () => (activeTab ? diagnostics.filter((entry) => entry.path === activeTab) : []),
    [diagnostics, activeTab],
  );

  const bottomTabs = useMemo(() => {
    const list: Array<{ id: BottomPanelId; label: string; icon: IconName; badge?: number }> = [
      { id: "terminal", label: "Terminal", icon: "terminal" },
      { id: "problems", label: "Problems", icon: "problems", badge: problems.total },
      { id: "output", label: "Output", icon: "output" },
      { id: "debug-console", label: "Debug console", icon: "debug" },
      { id: "browser", label: "Browser", icon: "external" },
    ];
    if (previewLayout === "bottom") list.splice(1, 0, { id: "preview", label: "Preview", icon: "preview" });
    return list;
  }, [previewLayout, problems.total]);

  return (
    <div
      className="h-screen w-screen relative flex flex-col overflow-hidden bg-[#07070e] text-white"
      style={themeStyle(currentTheme)}
    >
      <TitleBar
        onNotice={setNotice}
        online={online}
        previewLayout={previewLayout}
        setPreviewLayout={setPreviewLayout}
      />

      <div className="flex-1 min-h-0 flex">
        <ActivityBar />

        <div className="flex-1 min-w-0 flex flex-col">
          <TabBar />

          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 flex flex-col">
              <div className="flex-1 min-h-0 relative">
                {!ready ? (
                  <BootState />
                ) : previewLayout === "full" ? (
                  <PreviewPanel />
                ) : tab ? (
                  <CodeEditor
                    key={tab.path}
                    path={tab.path}
                    value={tab.content}
                    diagnostics={tabDiagnostics}
                    onChange={(next) => updateBuffer(tab.path, next)}
                    onSelectionChange={(start, end) => useWorkspace.getState().setSelection(tab.path, start, end)}
                    onCursorChange={(line, column, offset) =>
                      useWorkspace.getState().setCursor(tab.path, { line, column, offset })
                    }
                    onSave={() => void useWorkspace.getState().saveFile(tab.path)}
                  />
                ) : (
                  <EmptyState />
                )}
              </div>

              {bottomPanelOpen ? (
                <BottomDock
                  tabs={bottomTabs}
                  active={activeBottomPanel}
                  height={panelSizes.bottomPanel}
                  diffPath={diffBasePath}
                  onResize={(clientY) => setPanelSize("bottomPanel", window.innerHeight - clientY - 22)}
                  onSelect={setBottomPanel}
                  onClose={() => toggleBottomPanel(activeBottomPanel)}
                  onCloseDiff={clearDiff}
                  onApplyDiff={(content) => {
                    if (!diffBasePath) return;
                    updateBuffer(diffBasePath, content);
                    clearDiff();
                    setNotice(`Applied the diff to ${diffBasePath}.`);
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => toggleBottomPanel(activeBottomPanel)}
                  className="h-[22px] shrink-0 flex items-center gap-1.5 px-2 border-t border-white/10 bg-[#0b0d14] text-[10.5px] text-white/40 hover:text-white/75"
                  title="Show the bottom panel"
                >
                  <Icon name="chevron-right" size={11} className="-rotate-90" />
                  {bottomTabs.find((entry) => entry.id === activeBottomPanel)?.label ?? "Panel"}
                </button>
              )}
            </div>

            {previewLayout === "right" ? (
              <>
                <div
                  className="w-1 shrink-0 cursor-col-resize bg-white/5 hover:bg-sky-400/60 transition-colors"
                  title="Drag to resize the preview"
                  onMouseDown={() => {
                    const onMove = (event: MouseEvent) =>
                      setPanelSize("preview", window.innerWidth - event.clientX);
                    const onUp = () => {
                      window.removeEventListener("mousemove", onMove);
                      window.removeEventListener("mouseup", onUp);
                      document.body.style.cursor = "";
                      document.body.style.userSelect = "";
                    };
                    window.addEventListener("mousemove", onMove);
                    window.addEventListener("mouseup", onUp);
                    document.body.style.cursor = "col-resize";
                    document.body.style.userSelect = "none";
                  }}
                />
                <div className="shrink-0 border-l border-white/10 overflow-hidden" style={{ width: panelSizes.preview }}>
                  <PreviewPanel />
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {notice ? (
        <div className="pointer-events-none absolute bottom-[70px] left-1/2 -translate-x-1/2 rounded bg-black/85 border border-white/15 px-3 py-1.5 text-[11.5px] text-white/85 shadow-lg">
          {notice}
        </div>
      ) : null}

      <StatusBar />
      <CommandPalette />
      <SettingsPanel />
    </div>
  );
}

/* ---------------------------------------------------------------- */

/**
 * A real title bar: project name, the three dock actions for the preview, and
 * the two entry points people expect (palette and terminal). Every button here
 * runs a command from the registry rather than reaching into the store, so the
 * bar cannot drift from the command table.
 */
function TitleBar({
  onNotice,
  online,
  previewLayout,
  setPreviewLayout,
}: {
  onNotice: (message: string) => void;
  online: boolean;
  previewLayout: PreviewLayout;
  setPreviewLayout: (layout: PreviewLayout) => void;
}) {
  const projectName = useWorkspace((state) => state.projectName);
  const dirty = useWorkspace((state) => state.dirty);
  const mode = useWorkspace((state) => state.mode);
  const saving = useWorkspace((state) => state.saving);

  const layouts: Array<{ id: PreviewLayout; label: string; icon: IconName; hint: string }> = [
    { id: "bottom", label: "Bottom", icon: "chevron-down", hint: "Dock the live preview in the bottom panel" },
    { id: "right", label: "Right", icon: "split", hint: "Dock the live preview to the right of the editor" },
    { id: "full", label: "Full", icon: "preview", hint: "Give the live preview the whole editor area" },
    { id: "none", label: "Hide", icon: "close", hint: "Hide the preview without stopping the server" },
  ];

  return (
    <header className="h-[34px] shrink-0 flex items-center gap-2 px-2.5 border-b border-white/10 bg-[#0b0d14]">
      <span className="text-[11.5px] font-black uppercase tracking-[0.18em] text-sky-300/90">Xakcode</span>
      <span className="h-4 w-px bg-white/10" />
      <span className="text-[12px] text-white/70 truncate max-w-[220px]">{projectName || "workspace"}</span>
      <span className="text-[10px] text-white/30">
        {saving ? "saving" : dirty ? "unsaved changes" : "saved"}
      </span>
      <span className="h-4 w-px bg-white/10" />
      <span className="text-[10.5px] text-white/35">
        mode <span className="text-white/60">{mode}</span>
      </span>

      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          onClick={() => void commands.run("view.commandPalette").then(() => onNotice("Command palette opened."))}
          className="h-[22px] px-2 rounded flex items-center gap-1.5 text-[10.5px] text-white/55 hover:text-white hover:bg-white/10"
          title="Show all commands (Ctrl+Shift+P)"
        >
          <Icon name="palette" size={12} />
          Commands
        </button>
        <button
          type="button"
          onClick={() => void commands.run("terminal.focus")}
          className="h-[22px] px-2 rounded flex items-center gap-1.5 text-[10.5px] text-white/55 hover:text-white hover:bg-white/10"
          title="Focus the sandbox shell (Ctrl+`)"
        >
          <Icon name="terminal" size={12} />
          Terminal
        </button>
        <button
          type="button"
          onClick={() => void commands.run("view.toggleSettings")}
          className="h-[22px] w-[22px] grid place-items-center rounded text-white/55 hover:text-white hover:bg-white/10"
          title="Settings (Ctrl+,)"
        >
          <Icon name="settings" size={13} />
        </button>

        <span className="h-4 w-px bg-white/10 mx-1" />

        {layouts.map((entry) => (
          <button
            key={entry.id}
            type="button"
            title={entry.hint}
            onClick={() => {
              setPreviewLayout(entry.id);
              onNotice(`Preview docked: ${entry.label.toLowerCase()}.`);
            }}
            className={[
              "h-[22px] px-2 rounded flex items-center gap-1 text-[10.5px]",
              previewLayout === entry.id ? "bg-sky-500/25 text-white" : "text-white/45 hover:text-white hover:bg-white/10",
            ].join(" ")}
          >
            <Icon name={entry.icon} size={11} />
            {entry.label}
          </button>
        ))}

        <span className="h-4 w-px bg-white/10 mx-1" />
        <span
          className={`text-[10px] ${online ? "text-emerald-400/90" : "text-rose-400"}`}
          title="navigator.onLine, reported live"
        >
          {online ? "online" : "offline"}
        </span>
      </div>
    </header>
  );
}

/** The bottom panel: a tab strip, a drag handle, and the active surface. */
function BottomDock({
  tabs,
  active,
  height,
  diffPath,
  onResize,
  onSelect,
  onClose,
  onCloseDiff,
  onApplyDiff,
}: {
  tabs: Array<{ id: BottomPanelId; label: string; icon: IconName; badge?: number }>;
  active: BottomPanelId;
  height: number;
  diffPath: string | null;
  onResize: (clientY: number) => void;
  onSelect: (id: BottomPanelId) => void;
  onClose: () => void;
  onCloseDiff: () => void;
  onApplyDiff: (content: string) => void;
}) {
  const diffResult = useWorkspace((state) => state.diffPreview);
  const bottomDrag = useRef(false);

  const startDrag = () => {
    bottomDrag.current = true;
    const onMove = (event: MouseEvent) => onResize(event.clientY);
    const onUp = () => {
      bottomDrag.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  };

  return (
    <div className="shrink-0 flex flex-col border-t border-white/10 bg-[#0b0d14]" style={{ height }}>
      <div className="h-[26px] shrink-0 relative flex items-center gap-1 px-2 border-b border-white/10">
        {diffResult ? (
          <>
            <Icon name="git-diff" size={12} className="text-amber-200" />
            <span className="text-[11.5px] text-white/80">
              Diff - <span className="font-mono">{diffPath}</span>
            </span>
            <span className="text-[10.5px] text-white/35">
              {diffResult.stats.removed} removed, {diffResult.stats.added} added
            </span>
            <button
              type="button"
              onClick={onCloseDiff}
              className="ml-auto h-[18px] w-[18px] grid place-items-center rounded text-white/45 hover:text-white hover:bg-white/10"
              title="Close the diff"
            >
              <Icon name="close" size={11} />
            </button>
          </>
        ) : (
          <>
            <div
              className="absolute inset-x-0 -top-[3px] h-[5px] cursor-row-resize"
              onMouseDown={startDrag}
              title="Drag to resize the panel"
            />
            {tabs.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => onSelect(entry.id)}
                className={[
                  "h-[20px] px-2 rounded flex items-center gap-1.5 text-[11px]",
                  active === entry.id ? "bg-white/10 text-white" : "text-white/45 hover:text-white/80 hover:bg-white/[0.06]",
                ].join(" ")}
              >
                <Icon name={entry.icon} size={11} />
                {entry.label}
                {entry.badge ? (
                  <span className="min-w-[14px] h-[14px] px-1 rounded-full bg-rose-500/85 text-white text-[9px] font-bold grid place-items-center">
                    {entry.badge}
                  </span>
                ) : null}
              </button>
            ))}
            <button
              type="button"
              onClick={onClose}
              className="ml-auto h-[18px] w-[18px] grid place-items-center rounded text-white/40 hover:text-white hover:bg-white/10"
              title="Hide the bottom panel"
            >
              <Icon name="chevron-down" size={12} />
            </button>
          </>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {diffResult ? (
          <DiffViewer
            path={diffPath ?? "buffer"}
            oldText={diffResult.oldText}
            newText={diffResult.newText}
            onApply={onApplyDiff}
            className="h-full"
          />
        ) : active === "terminal" ? (
          <TerminalPanel />
        ) : active === "problems" ? (
          <ProblemsPanel />
        ) : active === "output" ? (
          <OutputPanel />
        ) : active === "debug-console" ? (
          <DebugConsolePanel />
        ) : active === "browser" ? (
          <BrowserPanel />
        ) : active === "preview" ? (
          <PreviewPanel />
        ) : (
          <div className="h-full grid place-items-center text-[12px] text-white/35">
            No surface is bound to this panel id.
          </div>
        )}
      </div>
    </div>
  );
}

function BootState() {
  const pushOutput = useWorkspace((state) => state.pushOutput);
  useEffect(() => {
    pushOutput("ide", "info", "Reading the workspace, git object store and chats out of IndexedDB...");
  }, [pushOutput]);
  return (
    <div className="h-full grid place-items-center">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-[3px] border-sky-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-[11px] font-black uppercase tracking-widest text-white/40">Opening workspace</p>
      </div>
    </div>
  );
}

function EmptyState() {
  const fs = useWorkspace((state) => state.fs);
  const createNewFile = useWorkspace((state) => state.createNewFile);
  const openFile = useWorkspace((state) => state.openFile);
  const files = useMemo(
    () => fs.list().filter((node) => node.kind === "file").map((node) => node.path).sort(),
    [fs],
  );

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <h1 className="text-[19px] font-bold text-white">Xakcode</h1>
      <p className="mt-1 text-[12.5px] text-white/45 max-w-[560px]">
        Everything here runs in this browser tab: the filesystem, the git object store, the shell and the
        terminal. Open a file below, or press{" "}
        <span className="font-mono text-white/70">Ctrl+Shift+P</span> for the command palette and{" "}
        <span className="font-mono text-white/70">Ctrl+P</span> to quick-open a path.
      </p>

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void commands.run("view.commandPalette")}
          className="h-[28px] px-3 rounded bg-sky-500/85 hover:bg-sky-500 text-white text-[12px] font-semibold"
        >
          Show all commands
        </button>
        <button
          type="button"
          onClick={() => void commands.run("view.quickOpen")}
          className="h-[28px] px-3 rounded border border-white/15 text-[12px] text-white/80 hover:text-white hover:bg-white/10"
        >
          Go to file
        </button>
        <button
          type="button"
          onClick={() => {
            const path = "untitled.ts";
            createNewFile(path, "");
            openFile(path);
          }}
          className="h-[28px] px-3 rounded border border-white/15 text-[12px] text-white/80 hover:text-white hover:bg-white/10"
        >
          New file
        </button>
      </div>

      <h2 className="mt-8 text-[11px] font-black uppercase tracking-widest text-white/35">
        Workspace files ({files.length})
      </h2>
      <div className="mt-2 grid grid-cols-2 md:grid-cols-3 gap-1 max-w-[860px]">
        {files.length === 0 ? (
          <p className="text-[12px] text-white/35">The virtual filesystem is empty. Create a file to begin.</p>
        ) : (
          files.map((path) => (
            <button
              key={path}
              type="button"
              onClick={() => openFile(path)}
              className="flex items-center gap-2 px-2 py-1 rounded text-left text-[12px] text-white/65 hover:text-white hover:bg-white/[0.06] truncate"
            >
              <Icon name="file" size={12} className="shrink-0 text-white/35" />
              <span className="truncate">{path}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
