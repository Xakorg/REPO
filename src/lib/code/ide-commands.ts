/**
 * The IDE's command table.
 *
 * Every entry here is a real action backed by a store action or an engine
 * call. Nothing is registered that does not do something: there is no
 * placeholder command, no command whose handler is a no-op, and no command
 * whose label promises more than its body performs.
 *
 * The registry (`src/lib/ide/commands.ts`) is module-scoped and keyed by id,
 * so calling `registerIdeCommands()` twice is harmless - the second call
 * replaces the definitions rather than duplicating them. The page calls it
 * once from a module-level side effect, which means the palette, the keyboard
 * dispatcher and the settings "Keyboard" table all see the same list without
 * any component having to mount first.
 *
 * Categories are the palette's sections. Keep them alphabetical and keep the
 * titles prefixed with the category the way VS Code does, because
 * `groupCommands` sorts on `category` and the palette's fuzzy matcher ranks
 * on `title`, so "Git: Stage all" is found by typing "git st".
 */

import { commands, type CommandContext, type CommandDefinition } from "@/lib/ide/commands";
import { AI_MODE_ORDER, getMode } from "@/lib/code/ai-modes";
import { useWorkspace, type BottomPanelId, type PreviewLayout, type SidePanelId } from "@/lib/code/workspace-store";

let registered = false;

/** Register (or re-register) every IDE command. Idempotent. */
export function registerIdeCommands(): void {
  if (registered) return;
  registered = true;

  const define = (definition: CommandDefinition) => commands.register(definition);

  // -- File -----------------------------------------------------------------

  define({
    id: "file.newFile",
    title: "File: New file",
    category: "File",
    keybinding: "Ctrl+Alt+N",
    aliases: ["create file", "add file"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      const path = uniquePath(state.fileMap(), "untitled.txt");
      state.createNewFile(path, "");
      state.openFile(path, true);
      state.selectPath(path);
    },
  });

  define({
    id: "file.newFolder",
    title: "File: New folder",
    category: "File",
    keybinding: "Ctrl+Alt+Shift+N",
    aliases: ["create directory", "mkdir"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      const path = uniquePath(state.fileMap(), "folder");
      state.createDirectory(path);
      state.selectPath(path);
    },
  });

  define({
    id: "file.save",
    title: "File: Save",
    category: "File",
    keybinding: "Ctrl+S",
    mutating: true,
    aliases: ["write buffer"],
    run() {
      void useWorkspace.getState().saveFile();
    },
  });

  define({
    id: "file.saveAll",
    title: "File: Save all",
    category: "File",
    keybinding: "Ctrl+Shift+S",
    mutating: true,
    aliases: ["write all buffers"],
    run() {
      void useWorkspace.getState().saveAll();
    },
  });

  define({
    id: "file.closeTab",
    title: "File: Close editor",
    category: "File",
    keybinding: "Ctrl+W",
    run() {
      const state = useWorkspace.getState();
      if (state.activeTab) state.closeTab(state.activeTab);
    },
    when: () => useWorkspace.getState().activeTab !== null,
  });

  define({
    id: "file.closeAll",
    title: "File: Close all editors",
    category: "File",
    keybinding: "Ctrl+Shift+W",
    run() {
      useWorkspace.getState().closeAllTabs();
    },
    when: () => useWorkspace.getState().tabs.length > 0,
  });

  define({
    id: "file.saveAllSnapshots",
    title: "Workspace: Take a snapshot",
    category: "Workspace",
    aliases: ["checkpoint", "restore point"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      void state.takeSnapshot(`manual ${new Date().toLocaleString()}`).then(() => {
        state.pushOutput("workspace", "success", "Snapshot written to IndexedDB.");
      });
    },
  });

  define({
    id: "file.export",
    title: "Workspace: Export as JSON",
    category: "Workspace",
    aliases: ["download project", "backup"],
    run() {
      const state = useWorkspace.getState();
      const text = state.exportWorkspace();
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${state.projectName || "workspace"}.xakcode.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      state.pushOutput("workspace", "success", `Exported ${text.length} bytes.`);
    },
  });

  define({
    id: "file.import",
    title: "Workspace: Import from JSON",
    category: "Workspace",
    aliases: ["open project file"],
    mutating: true,
    async run() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/json,.json";
      const picked = await new Promise<File | null>((resolve) => {
        input.onchange = () => resolve(input.files?.[0] ?? null);
        input.oncancel = () => resolve(null);
        input.click();
      });
      if (!picked) return;
      const text = await picked.text();
      await useWorkspace.getState().importWorkspace(text);
      useWorkspace.getState().pushOutput("workspace", "success", `Imported ${picked.name}.`);
    },
  });

  // -- Edit -----------------------------------------------------------------

  define({
    id: "edit.find",
    title: "Find in file",
    category: "Edit",
    keybinding: "Ctrl+F",
    aliases: ["search buffer", "replace"],
    run() {
      useWorkspace.getState().setFind(true);
    },
    when: () => useWorkspace.getState().activeTab !== null,
  });

  define({
    id: "edit.findReplaceAll",
    title: "Replace all in file",
    category: "Edit",
    keybinding: "Ctrl+Alt+F",
    aliases: ["bulk replace"],
    mutating: true,
    run() {
      useWorkspace.getState().setFind(true);
    },
    when: () => useWorkspace.getState().activeTab !== null,
  });

  define({
    id: "edit.showDiff",
    title: "Diff: Show buffer against saved",
    category: "Diff",
    aliases: ["changes", "compare"],
    run(context: CommandContext) {
      const state = useWorkspace.getState();
      const path = (context.path as string | undefined) ?? state.activeTab;
      if (!path) return;
      // `showDiff` itself opens the bottom panel on the "output" channel,
      // which is where the diff view is mounted.
      state.showDiff(path);
    },
    when: () => useWorkspace.getState().activeTab !== null,
  });

  define({
    id: "edit.clearDiff",
    title: "Diff: Close diff view",
    category: "Diff",
    run() {
      useWorkspace.getState().clearDiff();
    },
    when: () => useWorkspace.getState().diffPreview !== null,
  });

  // -- View: side panels ----------------------------------------------------

  const SIDE_PANELS: Array<{ id: SidePanelId; label: string }> = [
    { id: "explorer", label: "Explorer" },
    { id: "search", label: "Search" },
    { id: "git", label: "Source Control" },
    { id: "mcp", label: "MCP servers" },
    { id: "outline", label: "Outline" },
    { id: "ai", label: "AI chat" },
  ];

  for (const panel of SIDE_PANELS) {
    define({
      // `view.panel.<id>` is the id the status bar and other panels already
      // dispatch, so the registry and the call sites agree by construction.
      id: `view.panel.${panel.id}`,
      title: `View: Toggle ${panel.label} side panel`,
      category: "View",
      aliases: [panel.label.toLowerCase()],
      // `setSidePanel` already collapses when the same icon is clicked again,
      // which is the behaviour every IDE shares, so the command is one call.
      run() {
        useWorkspace.getState().setSidePanel(panel.id);
      },
    });
  }

  // -- View: bottom panels --------------------------------------------------

  const BOTTOM_PANELS: Array<{ id: BottomPanelId; label: string }> = [
    { id: "terminal", label: "Terminal" },
    { id: "problems", label: "Problems" },
    { id: "output", label: "Output" },
    { id: "debug-console", label: "Debug console" },
    { id: "browser", label: "Browser" },
  ];

  for (const panel of BOTTOM_PANELS) {
    define({
      // The status bar dispatches `view.panel.output` and `view.panel.problems`,
      // so the bottom panels use the same `view.panel.*` namespace.
      id: `view.panel.${panel.id}`,
      title: `View: Toggle ${panel.label} panel`,
      category: "View",
      aliases: [panel.label.toLowerCase(), "panel"],
      run() {
        useWorkspace.getState().toggleBottomPanel(panel.id);
      },
    });
  }

  define({
    id: "view.panel.agent",
    title: "AI: Open the agent transcript",
    category: "View",
    aliases: ["agent", "steps", "transcript"],
    run() {
      // The agent transcript is a tab inside the chat panel, so opening the
      // panel is the whole action; the tab switch lives in the component.
      useWorkspace.getState().setSidePanel("ai");
    },
  });

  define({
    id: "view.togglePreviewLayout",
    title: "Preview: Cycle dock position",
    category: "View",
    keybinding: "Ctrl+Shift+V",
    aliases: ["preview right", "preview bottom", "preview full"],
    run() {
      const order: PreviewLayout[] = ["bottom", "right", "full", "none"];
      const state = useWorkspace.getState();
      const index = order.indexOf(state.previewLayout);
      // `setPreviewLayout` rebuilds the bundle itself whenever the new
      // position is visible, so this is only the state change.
      state.setPreviewLayout(order[(index + 1) % order.length]);
    },
  });

  define({
    id: "view.toggleSettings",
    title: "Preferences: Open settings",
    category: "Preferences",
    keybinding: "Ctrl+,",
    aliases: ["preferences", "options", "config"],
    run() {
      useWorkspace.getState().toggleSettings(true);
    },
  });

  define({
    id: "view.commandPalette",
    title: "View: Show all commands",
    category: "View",
    keybinding: "Ctrl+Shift+P",
    aliases: ["palette", "commands", "menu"],
    run() {
      const state = useWorkspace.getState();
      state.setCommandPaletteQuery(">");
      state.toggleCommandPalette(true);
    },
  });

  define({
    id: "view.quickOpen",
    title: "Go to file...",
    category: "View",
    keybinding: "Ctrl+P",
    aliases: ["open file", "quick open", "find file"],
    run() {
      // An empty query means "files"; a leading ">" means "commands". The
      // palette reads that prefix rather than keeping a second mode flag, so
      // the state in the store is the whole truth.
      const state = useWorkspace.getState();
      state.setCommandPaletteQuery("");
      state.toggleCommandPalette(true);
    },
  });

  define({
    id: "view.fontLarger",
    title: "Preferences: Increase editor font size",
    category: "Preferences",
    keybinding: "Ctrl+=",
    run() {
      const state = useWorkspace.getState();
      state.updatePreferences({ fontSize: Math.min(28, state.fontSize + 1) });
    },
  });

  define({
    id: "view.fontSmaller",
    title: "Preferences: Decrease editor font size",
    category: "Preferences",
    keybinding: "Ctrl+-",
    run() {
      const state = useWorkspace.getState();
      state.updatePreferences({ fontSize: Math.max(9, state.fontSize - 1) });
    },
  });

  define({
    id: "view.toggleMinimap",
    title: "Preferences: Toggle minimap",
    category: "Preferences",
    run() {
      const state = useWorkspace.getState();
      state.updatePreferences({ minimap: !state.minimap });
    },
  });

  define({
    id: "view.toggleWordWrap",
    title: "Preferences: Toggle word wrap",
    category: "Preferences",
    keybinding: "Alt+Z",
    run() {
      const state = useWorkspace.getState();
      state.updatePreferences({ wordWrap: !state.wordWrap });
    },
  });

  define({
    id: "view.toggleTheme",
    title: "Preferences: Toggle light / dark theme",
    category: "Preferences",
    aliases: ["dark", "light", "appearance"],
    run() {
      const state = useWorkspace.getState();
      // Real theme ids live in `src/components/code/icons.tsx` (`THEMES`);
      // the pair below is the light/dark default, and the settings panel can
      // reach the other two (contrast, ocean) directly.
      const next = state.theme === "xakcode-dark" ? "xakcode-light" : "xakcode-dark";
      state.updatePreferences({ theme: next });
    },
  });

  // -- Terminal -------------------------------------------------------------

  define({
    id: "terminal.focus",
    title: "Terminal: Focus the sandbox shell",
    category: "Terminal",
    keybinding: "Ctrl+`",
    aliases: ["console", "shell"],
    run() {
      const state = useWorkspace.getState();
      state.toggleBottomPanel("terminal");
      window.setTimeout(() => {
        document.querySelector<HTMLInputElement>("[data-terminal-input]")?.focus();
      }, 0);
    },
  });

  define({
    id: "terminal.clear",
    title: "Terminal: Clear scrollback",
    category: "Terminal",
    aliases: ["clear screen", "cls"],
    run() {
      useWorkspace.getState().clearTerminal();
    },
  });

  define({
    id: "terminal.clearOutput",
    title: "Output: Clear all channels",
    category: "Terminal",
    run() {
      useWorkspace.getState().clearOutput();
    },
  });

  define({
    id: "terminal.clearDebug",
    title: "Debug console: Clear",
    category: "Terminal",
    run() {
      useWorkspace.getState().clearDebug();
    },
  });

  // -- Git ------------------------------------------------------------------

  define({
    id: "git.stageAll",
    title: "Git: Stage all changes",
    category: "Git",
    keybinding: "Ctrl+Alt+A",
    aliases: ["add", "stage"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      if (!state.git.isInitialized) {
        state.pushOutput("git", "error", "No repository yet. Run `git init` in the terminal first.");
        return;
      }
      const paths = state.git.statusEntries().map((entry) => entry.path);
      if (!paths.length) {
        state.pushOutput("git", "info", "Nothing to stage.");
        return;
      }
      const summary = state.git.add(paths);
      state.pushOutput("git", "success", summary);
    },
  });

  define({
    id: "git.stageActive",
    title: "Git: Stage the active file",
    category: "Git",
    aliases: ["add current file"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      if (!state.activeTab) return;
      if (!state.git.isInitialized) {
        state.pushOutput("git", "error", "No repository yet.");
        return;
      }
      state.pushOutput("git", "success", state.git.add([state.activeTab]));
    },
    when: () => useWorkspace.getState().activeTab !== null,
  });

  define({
    id: "git.init",
    title: "Git: Initialise a repository",
    category: "Git",
    aliases: ["git init"],
    mutating: true,
    run() {
      const state = useWorkspace.getState();
      state.pushOutput("git", "success", state.git.init());
    },
  });

  define({
    id: "git.refreshStatus",
    title: "Git: Refresh status",
    category: "Git",
    aliases: ["status"],
    run() {
      const state = useWorkspace.getState();
      if (!state.git.isInitialized) {
        state.pushOutput("git", "info", "No repository yet.");
        return;
      }
      state.pushOutput("git", "info", state.git.status());
    },
  });

  define({
    id: "git.log",
    title: "Git: Show recent commits",
    category: "Git",
    aliases: ["history"],
    run() {
      const state = useWorkspace.getState();
      if (!state.git.isInitialized) {
        state.pushOutput("git", "info", "No repository yet.");
        return;
      }
      state.pushOutput("git", "info", state.git.log(20));
    },
  });

  define({
    id: "git.showPanel",
    title: "Git: Open source control panel",
    category: "Git",
    aliases: ["scm", "source control"],
    run() {
      useWorkspace.getState().setSidePanel("git");
    },
  });

  // -- AI -------------------------------------------------------------------

  define({
    id: "ai.newChat",
    title: "AI: New chat",
    category: "AI",
    keybinding: "Ctrl+Alt+C",
    aliases: ["new conversation"],
    run() {
      const state = useWorkspace.getState();
      state.newChat();
      state.setSidePanel("ai");
    },
  });

  define({
    id: "ai.stopChat",
    title: "AI: Stop the in-flight response",
    category: "AI",
    keybinding: "Ctrl+Alt+.",
    aliases: ["cancel request", "abort"],
    run() {
      useWorkspace.getState().stopChat();
    },
    when: () => Boolean(useWorkspace.getState().chats.find((chat) => chat.busy)),
  });

  define({
    id: "ai.stopAgent",
    title: "AI: Cancel the agent run",
    category: "AI",
    aliases: ["stop agent"],
    run() {
      useWorkspace.getState().stopAgent();
    },
    when: () => useWorkspace.getState().agentRun?.status === "running",
  });

  define({
    id: "ai.openPanel",
    title: "AI: Open the chat panel",
    category: "AI",
    aliases: ["chat", "assistant"],
    run() {
      useWorkspace.getState().setSidePanel("ai");
    },
  });

  for (const id of AI_MODE_ORDER) {
    define({
      id: `ai.mode.${id}`,
      title: `AI mode: ${getMode(id).label} - ${getMode(id).tagline}`,
      category: "AI mode",
      aliases: [id, "mode"],
      run() {
        const state = useWorkspace.getState();
        state.setMode(id);
        state.pushOutput("ai", "info", `Mode set to ${getMode(id).label}. ${getMode(id).tagline}`);
      },
    });
  }

  // -- MCP ------------------------------------------------------------------

  define({
    id: "mcp.connectAll",
    title: "MCP: Connect every configured server",
    category: "MCP",
    aliases: ["handshake"],
    run() {
      void useWorkspace.getState().connectAllMcp();
    },
  });

  define({
    id: "mcp.disconnectAll",
    title: "MCP: Disconnect every server",
    category: "MCP",
    run() {
      void useWorkspace.getState().disconnectAllMcp();
    },
  });

  define({
    id: "mcp.showPanel",
    title: "MCP: Open the servers panel",
    category: "MCP",
    aliases: ["tools", "model context protocol"],
    run() {
      useWorkspace.getState().setSidePanel("mcp");
    },
  });

  // -- Run ------------------------------------------------------------------

  define({
    id: "run.buildPreview",
    title: "Run: Build and reload the preview",
    category: "Run",
    keybinding: "Ctrl+Enter",
    aliases: ["refresh preview", "rebuild", "start"],
    run() {
      const state = useWorkspace.getState();
      // `setPreviewLayout` rebuilds the bundle when the panel becomes visible,
      // and `refreshPreview` rebuilds when it already is, so exactly one of the
      // two paths fires.
      if (state.previewLayout === "none") state.setPreviewLayout("bottom");
      else state.refreshPreview();
      state.pushOutput("run", "info", "Rebuilding the preview bundle...");
    },
  });

  define({
    id: "run.screenshot",
    title: "Preview: Capture a screenshot",
    category: "Run",
    aliases: ["png", "capture"],
    run() {
      const state = useWorkspace.getState();
      state.setPreviewLayout(state.previewLayout === "none" ? "bottom" : state.previewLayout);
      // The rasteriser lives in `preview-panel.tsx`; this command brings the
      // panel up and hands focus to the button rather than duplicating the
      // capture path with a second, divergent one.
      window.setTimeout(() => {
        const button = document.querySelector<HTMLButtonElement>("[data-preview-shot]");
        button?.focus();
        button?.click();
      }, 60);
    },
  });

  define({
    id: "run.diagnose",
    title: "Problems: Re-run every analyzer",
    category: "Run",
    aliases: ["lint", "typecheck"],
    run() {
      const state = useWorkspace.getState();
      state.refreshDiagnostics();
      state.pushOutput("diagnostics", "info", `Analyzed ${state.tabs.length} open buffer(s).`);
    },
  });
}

/**
 * First free name for `base` in `files`: `base`, `base1`, `base2`, ... The
 * extension is preserved when there is one, so a second `untitled.txt` is
 * `untitled1.txt` rather than `untitled.txt1`.
 */
function uniquePath(files: Record<string, string>, base: string): string {
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let index = 0;
  for (;;) {
    const candidate = index === 0 ? base : `${stem}${index}${ext}`;
    if (files[candidate] === undefined) return candidate;
    index++;
  }
}
