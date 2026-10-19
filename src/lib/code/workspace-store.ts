/**
 * @fileOverview The single workspace store for the IDE.
 *
 * One zustand store owns the real state: the VirtualFS, the git engine, the
 * MCP client, the shell session, open tabs, diagnostics, and the agent run.
 * Components read slices and dispatch actions; no component holds its own copy
 * of file contents, which is what keeps the editor, explorer, git panel and
 * diff view consistent with each other.
 */

"use client";

import { create } from "zustand";
import { VirtualFS, type VfsNode } from "@/lib/ide/vfs";
import { GitEngine } from "@/lib/ide/git";
import { Shell, type ShellEnv } from "@/lib/ide/shell";
import { McpClient, type McpServerConfig, type McpServerState, type McpTool } from "@/lib/ide/mcp-client";
import { Agent, type AgentRun, type AgentBudget, type AgentTranscriptEntry } from "@/lib/ide/agent";
import { Diagnostic, analyzeWorkspace, summarize, type ProblemsSummary } from "@/lib/ide/diagnostics";
import { DiffResult, diffLines } from "@/lib/ide/diff";
import {
  DEFAULT_PROJECT_ID,
  StoredChat,
  StoredMessage,
  StoredProject,
  createProject,
  createSnapshot,
  exportProjectJson,
  importProjectJson,
  loadChats,
  loadGit,
  loadMcpServers,
  loadProject,
  loadShellState,
  saveChats,
  saveGit,
  saveMcpServers,
  saveProject,
  saveShellState,
  listSnapshots,
  deleteSnapshot,
  type StoredSnapshot,
} from "@/lib/ide/persistence";
import {
  AiModeId,
  GenkitProvider,
  buildContext,
  describePatch,
  extractPatches,
  getMode,
} from "@/lib/code/ai-modes";
import { PreviewConfig, buildPreview } from "@/lib/ide/preview";
import { readSelectionContext } from "@/lib/code/selection";

export type BottomPanelId = "terminal" | "problems" | "output" | "debug-console" | "git" | "preview" | "browser";
export type SidePanelId = "explorer" | "search" | "git" | "mcp" | "outline" | "ai";
export type PreviewLayout = "none" | "bottom" | "right" | "full";

export interface TerminalLine {
  id: string;
  kind: "input" | "stdout" | "stderr" | "meta" | "command";
  text: string;
  at: number;
  cwd?: string;
  exitCode?: number;
  ms?: number;
}

export interface OutputLine {
  id: string;
  channel: string;
  level: "info" | "warn" | "error" | "success";
  text: string;
  at: number;
}

export interface DebugLine {
  id: string;
  level: "log" | "info" | "warn" | "error";
  text: string;
  at: number;
  source?: string;
  line?: number;
}

export interface EditorTab {
  path: string;
  /** Buffer content, which may differ from the file when dirty. */
  content: string;
  /** Content at last save or external change, for dirty detection. */
  saved: string;
  scrollTop: number;
  cursor: { line: number; column: number; offset: number };
  /**
   * Live selection as absolute buffer offsets, written by the editor on every
   * `selectionchange`. `selectionStart === selectionEnd` means a bare caret.
   */
  selectionStart: number;
  selectionEnd: number;
  preview: boolean;
}

export interface PanelSizes {
  activityBar: number;
  sidePanel: number;
  bottomPanel: number;
  preview: number;
}

export interface ChatSession {
  id: string;
  title: string;
  mode: AiModeId;
  messages: StoredMessage[];
  createdAt: number;
  updatedAt: number;
  busy: boolean;
  /** Real provider call currently in flight, if any. */
  pendingSince: number | null;
  /** Session-list presentation state, persisted alongside the messages. */
  pinned: boolean;
  archived: boolean;
}

export interface WorkspaceState {
  // -- engine instances (stable identities, never replaced) ----------------
  fs: VirtualFS;
  git: GitEngine;
  shell: Shell;
  mcp: McpClient;
  agent: Agent;
  provider: GenkitProvider;
  abort: AbortController | null;

  // -- lifecycle -----------------------------------------------------------
  ready: boolean;
  bootError: string | null;
  projectId: string;
  projectName: string;
  entryPoint: string;
  revision: number;
  dirty: boolean;
  saving: boolean;
  lastSavedAt: number | null;

  // -- editor --------------------------------------------------------------
  tabs: EditorTab[];
  activeTab: string | null;
  expandedDirs: Set<string>;
  selectedPath: string | null;
  findVisible: boolean;
  findQuery: string;
  findReplace: string;
  findMatchCount: number;

  // -- panels --------------------------------------------------------------
  activeSidePanel: SidePanelId;
  /** False when the side panel is collapsed to the activity bar. */
  sidePanelOpen: boolean;
  activeBottomPanel: BottomPanelId;
  bottomPanelOpen: boolean;
  previewLayout: PreviewLayout;
  previewHtml: string;
  previewNonce: string;
  previewBusy: boolean;
  previewErrors: string[];
  previewMountedAt: number | null;
  panelSizes: PanelSizes;
  commandPaletteOpen: boolean;
  commandPaletteQuery: string;
  settingsOpen: boolean;
  theme: string;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  lineNumbers: boolean;

  // -- language intelligence ------------------------------------------------
  diagnostics: Diagnostic[];
  problems: ProblemsSummary;
  diffPreview: DiffResult | null;
  diffBasePath: string | null;

  // -- shell / output -------------------------------------------------------
  terminalLines: TerminalLine[];
  shellCwd: string;
  shellEnv: ShellEnv;
  outputLines: OutputLine[];
  debugLines: DebugLine[];

  // -- mcp ------------------------------------------------------------------
  mcpServers: McpServerConfig[];
  mcpStates: McpServerState[];
  mcpTools: McpTool[];

  // -- ai -------------------------------------------------------------------
  chats: ChatSession[];
  activeChatId: string | null;
  mode: AiModeId;
  agentRun: AgentRun | null;
  agentTranscribing: boolean;

  // -- misc ----------------------------------------------------------------
  history: Array<{ action: string; at: number }>;
  snapshots: StoredSnapshot[];
  online: boolean;
}

export interface WorkspaceActions {
  boot(): Promise<void>;
  setMode(mode: AiModeId): void;
  openFile(path: string, preview?: boolean): void;
  closeTab(path: string): void;
  closeOtherTabs(path: string): void;
  closeAllTabs(): void;
  setActiveTab(path: string): void;
  updateBuffer(path: string, content: string): void;
  saveFile(path?: string): Promise<void>;
  saveAll(): Promise<void>;
  createNewFile(path: string, content?: string): void;
  createDirectory(path: string): void;
  deletePath(path: string): void;
  renamePath(from: string, to: string): void;
  duplicatePath(path: string): void;
  toggleDirectory(path: string): void;
  selectPath(path: string | null): void;
  setCursor(path: string, cursor: EditorTab["cursor"]): void;
  setSelection(path: string, start: number, end: number): void;
  setFind(visible: boolean, query?: string, replace?: string): void;
  refreshDiagnostics(): void;
  showDiff(path: string): void;
  clearDiff(): void;

  runShell(command: string): Promise<void>;
  setShellCwd(path: string): void;
  clearTerminal(): void;
  pushOutput(channel: string, level: OutputLine["level"], text: string): void;
  pushDebug(line: Omit<DebugLine, "id" | "at">): void;
  clearOutput(): void;
  clearDebug(): void;

  refreshPreview(): void;
  setPreviewLayout(layout: PreviewLayout): void;
  reloadPreview(): void;

  addMcpServer(config: McpServerConfig): Promise<void>;
  removeMcpServer(serverId: string): Promise<void>;
  updateMcpServer(serverId: string, patch: Partial<McpServerConfig>): Promise<void>;
  connectAllMcp(): Promise<void>;
  disconnectAllMcp(): Promise<void>;

  newChat(mode?: AiModeId): void;
  selectChat(id: string): void;
  deleteChat(id: string): void;
  /** Rename a session in place; persisted with the rest of the chats. */
  renameChat(id: string, title: string): void;
  /** Pin a session to the top of the session list. */
  toggleChatPin(id: string): void;
  /** Archive a session so it is hidden from the list but not deleted. */
  toggleChatArchive(id: string): void;
  sendChat(text: string): Promise<void>;
  stopChat(): void;
  runAgentTask(prompt: string): Promise<void>;
  stopAgent(): void;
  applyPatch(path: string, content: string): void;
  setTranscripting(value: boolean): void;

  setSidePanel(panel: SidePanelId): void;
  setBottomPanel(panel: BottomPanelId): void;
  toggleBottomPanel(panel?: BottomPanelId): void;
  setPanelSize(key: keyof PanelSizes, value: number): void;
  toggleCommandPalette(open?: boolean): void;
  setCommandPaletteQuery(query: string): void;
  toggleSettings(open?: boolean): void;
  updatePreferences(patch: Partial<StoredProject>): void;

  pushHistory(action: string): void;
  takeSnapshot(label: string): Promise<void>;
  refreshSnapshots(): Promise<void>;
  restoreSnapshot(id: string): Promise<void>;
  removeSnapshot(id: string): Promise<void>;
  exportWorkspace(): string;
  importWorkspace(text: string): Promise<void>;
  fileMap(): Record<string, string>;
  listFiles(): VfsNode[];
}

export type WorkspaceStore = WorkspaceState & WorkspaceActions;

const TERMINAL_LIMIT = 2000;
const OUTPUT_LIMIT = 1000;

let tabCounter = 0;
let lineCounter = 0;
function nextId(prefix: string): string {
  lineCounter++;
  return `${prefix}-${Date.now()}-${lineCounter}`;
}

const fs = new VirtualFS();
const git = new GitEngine(fs);
const shellEnv: ShellEnv = { TERM: "xterm-256color", XAKCODE: "2.0.0", LANG: "C.UTF-8" };
const shellHost = {
  fs,
  git,
  cwd: "",
  env: shellEnv,
  history: [] as string[],
  onOpenPath: (path: string) => {
    useWorkspace.getState().openFile(path);
  },
  onRunPreview: () => {
    useWorkspace.getState().refreshPreview();
  },
  onClear: () => {
    useWorkspace.getState().clearTerminal();
  },
};
const shell = new Shell(shellHost);
const mcp = new McpClient();
const provider = new GenkitProvider();

const initialProject = createProject();

function seedWorkspace(): void {
  if (fs.list().length > 0) return;
  fs.writeFile(
    "README.md",
    [
      "# Xakcode sandbox workspace",
      "",
      "This is a real in-browser virtual filesystem. The terminal operates on it, git tracks it,",
      "and the preview bundles from it. Nothing here touches your host disk.",
      "",
      "Try:",
      "",
      "```",
      "git init && git add . && git commit -m \"initial workspace\"",
      "ls -l src",
      "grep -rn \"function\" src",
      "```",
    ].join("\n"),
  );
  fs.writeFile(
    "src/main.tsx",
    [
      "import { Counter } from \"./counter\";",
      "import { formatCount } from \"./format\";",
      "",
      "export function mount() {",
      "  let value = 0;",
      "  const root = document.getElementById(\"root\");",
      "  if (!root) throw new Error(\"missing #root\");",
      "  const render = () => {",
      "    root.textContent = formatCount(value);",
      "  };",
      "  const counter = Counter(0, (next) => {",
      "    value = next;",
      "    render();",
      "  });",
      "  root.appendChild(counter);",
      "  render();",
      "}",
    ].join("\n"),
  );
  fs.writeFile(
    "src/counter.ts",
    [
      "/**",
      " * Creates a button that steps a counter.",
      " *",
      " * @param start - the initial value",
      " * @param onChange - called with each new value",
      " */",
      "export function Counter(start: number, onChange: (value: number) => void): HTMLElement {",
      "  let value = start;",
      "  const button = document.createElement(\"button\");",
      "  button.textContent = `count: ${value}`;",
      "  button.addEventListener(\"click\", () => {",
      "    value += 1;",
      "    button.textContent = `count: ${value}`;",
      "    onChange(value);",
      "  });",
      "  return button;",
      "}",
    ].join("\n"),
  );
  fs.writeFile(
    "src/format.ts",
    [
      "export function formatCount(value: number): string {",
      "  if (!Number.isFinite(value)) {",
      "    return \"count: invalid\";",
      "  }",
      "  return `count: ${Math.trunc(value)}`;",
      "}",
    ].join("\n"),
  );
  fs.writeFile(
    "styles.css",
    [
      "body {",
      "  margin: 0;",
      "  display: grid;",
      "  place-items: center;",
      "  min-height: 100vh;",
      "  font-family: ui-sans-serif, system-ui, sans-serif;",
      "  background: #0b0d12;",
      "  color: #e6e9ef;",
      "}",
      "button {",
      "  padding: 10px 18px;",
      "  border-radius: 10px;",
      "  border: 1px solid #2a3040;",
      "  background: #151a24;",
      "  color: inherit;",
      "  cursor: pointer;",
      "}",
    ].join("\n"),
  );
  fs.writeFile(
    "package.json",
    JSON.stringify(
      {
        name: "xakcode-sandbox",
        private: true,
        version: "0.1.0",
        type: "module",
        description: "A sandbox workspace for the Xakcode AI IDE. No install step; the preview bundles it directly.",
      },
      null,
      2,
    ) + "\n",
  );
}

function newChatSession(mode: AiModeId, title?: string): ChatSession {
  const now = Date.now();
  return {
    id: nextId("chat"),
    title: title ?? `New ${getMode(mode).label.toLowerCase()} chat`,
    mode,
    messages: [],
    createdAt: now,
    updatedAt: now,
    busy: false,
    pendingSince: null,
    pinned: false,
    archived: false,
  };
}

export const useWorkspace = create<WorkspaceStore>((set, get) => {
  const agent = new Agent({
    provider: provider.asAgentProvider() as never,
    env: {
      fs,
      git,
      mcp,
      snapshot: () => get().fileMap(),
      runShell: async (command) => {
        const result = await shell.run(command);
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
      },
    },
    onRunUpdate: (run) => set({ agentRun: run }),
    // Every step the agent actually produces is appended to the active chat, so
    // the transcript is the run itself rather than a summary written afterwards.
    onStep: (entry: AgentTranscriptEntry) => {
      const state = get();
      if (!state.activeChatId) return;
      const message: StoredMessage = {
        id: nextId("msg"),
        role: entry.role,
        text: entry.text,
        at: entry.at,
        grounded: true,
        ...(entry.stepKind ? { toolName: entry.stepKind } : {}),
      };
      set({
        chats: state.chats.map((chat) =>
          chat.id === state.activeChatId
            ? { ...chat, messages: [...chat.messages, message], updatedAt: entry.at }
            : chat,
        ),
      });
    },
  });

  const scheduleDiagnostics = () => {
    const files = get().fileMap();
    const diagnostics = analyzeWorkspace(files);
    set({ diagnostics, problems: summarize(diagnostics) });
  };

  const persist = async () => {
    const state = get();
    set({ saving: true });
    const project: StoredProject = {
      id: state.projectId,
      name: state.projectName,
      files: state.fileMap(),
      updatedAt: Date.now(),
      createdAt: Date.now(),
      revision: state.revision + 1,
      entryPoint: state.entryPoint,
      theme: state.theme,
      fontSize: state.fontSize,
      tabSize: state.tabSize,
      wordWrap: state.wordWrap,
      minimap: state.minimap,
      lineNumbers: state.lineNumbers,
      aiModel: AI_MODEL,
      networkAllowList: NETWORK_ALLOW_LIST,
    };
    try {
      await saveProject(project);
      await saveGit(state.projectId, git.serialize());
      await saveChats(
        state.projectId,
        state.chats.map((chat) => ({
          id: chat.id,
          projectId: state.projectId,
          title: chat.title,
          mode: chat.mode,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          budgetOverride: null,
          pinned: chat.pinned,
          archived: chat.archived,
          messages: chat.messages.map(({ pendingStep: _pending, ...message }) => message),
        })),
      );
      await saveShellState({
        projectId: state.projectId,
        cwd: state.shellCwd,
        env: state.shellEnv,
        history: state.terminalLines.filter((line) => line.kind === "command").map((line) => line.text),
      });
      set({ saving: false, dirty: false, revision: project.revision, lastSavedAt: Date.now() });
    } catch (error) {
      set({ saving: false });
      get().pushOutput("persistence", "error", `Save failed: ${(error as Error).message}`);
    }
  };

  return {
    fs,
    git,
    shell,
    mcp,
    agent,
    provider,
    abort: null,

    ready: false,
    bootError: null,
    projectId: DEFAULT_PROJECT_ID,
    projectName: initialProject.name,
    entryPoint: initialProject.entryPoint,
    revision: 0,
    dirty: false,
    saving: false,
    lastSavedAt: null,

    tabs: [],
    activeTab: null,
    expandedDirs: new Set(["src"]),
    selectedPath: null,
    findVisible: false,
    findQuery: "",
    findReplace: "",
    findMatchCount: 0,

    activeSidePanel: "explorer",
    sidePanelOpen: true,
    activeBottomPanel: "terminal",
    bottomPanelOpen: true,
    previewLayout: "bottom",
    previewHtml: "",
    previewNonce: "",
    previewBusy: false,
    previewErrors: [],
    previewMountedAt: null,
    panelSizes: { activityBar: 52, sidePanel: 260, bottomPanel: 260, preview: 420 },
    commandPaletteOpen: false,
    commandPaletteQuery: "",
    settingsOpen: false,
    theme: initialProject.theme,
    fontSize: initialProject.fontSize,
    tabSize: initialProject.tabSize,
    wordWrap: initialProject.wordWrap,
    minimap: initialProject.minimap,
    lineNumbers: initialProject.lineNumbers,

    diagnostics: [],
    problems: { errors: 0, warnings: 0, infos: 0, hints: 0, total: 0, byFile: [], bySource: [] },
    diffPreview: null,
    diffBasePath: null,

    terminalLines: [
      {
        id: nextId("term"),
        kind: "meta",
        text: "Xakcode sandbox shell. Real interpreter over the in-browser virtual filesystem; not a host shell.",
        at: Date.now(),
      },
    ],
    shellCwd: "",
    shellEnv,
    outputLines: [],
    debugLines: [],

    mcpServers: [],
    mcpStates: [],
    mcpTools: [],

    chats: [],
    activeChatId: null,
    mode: "ask",
    agentRun: null,
    agentTranscribing: false,

    history: [],
    snapshots: [],
    online: typeof navigator === "undefined" ? true : navigator.onLine,

    // -- lifecycle -----------------------------------------------------------

    async boot() {
      try {
        set({ bootError: null });
        const stored = await loadProject(get().projectId);
        if (stored) {
          for (const [path, content] of Object.entries(stored.files)) fs.writeFile(path, content);
          git.restore(await loadGit(stored.id));
          shellHost.cwd = "";
          const shellState = await loadShellState(stored.id);
          if (shellState) {
            Object.assign(shellEnv, shellState.env);
            shellHost.history = [...shellState.history];
            set({ shellCwd: shellState.cwd });
          }
          const chats = await loadChats(stored.id);
          set({
            projectName: stored.name,
            entryPoint: stored.entryPoint,
            theme: stored.theme,
            fontSize: stored.fontSize,
            tabSize: stored.tabSize,
            wordWrap: stored.wordWrap,
            minimap: stored.minimap,
            lineNumbers: stored.lineNumbers,
            revision: stored.revision,
            chats: chats.map((chat) => ({
              id: chat.id,
              title: chat.title,
              mode: chat.mode as AiModeId,
              messages: chat.messages,
              createdAt: chat.createdAt,
              updatedAt: chat.updatedAt,
              busy: false,
              pendingSince: null,
              // Older records have no flags; absent means not pinned/archived.
              pinned: chat.pinned === true,
              archived: chat.archived === true,
            })),
          });
          if (chats.length) set({ activeChatId: chats[0].id });
        } else {
          seedWorkspace();
        }

        const configs = await loadMcpServers(get().projectId);
        set({ mcpServers: configs });
        mcp.onToolsChange = (tools) => set({ mcpTools: tools });
        mcp.onLog = (entry) => {
          get().pushOutput("mcp", entry.level === "error" ? "error" : "info", `[${entry.serverId}] ${entry.message}`);
        };

        if (fs.list().length === 0) seedWorkspace();
        scheduleDiagnostics();
        set({ ready: true });
        get().pushOutput("ide", "success", `Workspace ready: ${fs.list().length} entries.`);
        get().refreshPreview();
      } catch (error) {
        set({ ready: true, bootError: (error as Error).message });
      }
    },

    // -- editor --------------------------------------------------------------

    openFile(path, preview = false) {
      const content = fs.readFile(path);
      if (content === null) {
        get().pushOutput("ide", "error", `Cannot open ${path}: not a file.`);
        return;
      }
      const state = get();
      const existing = state.tabs.find((tab) => tab.path === path);
      if (existing) {
        set({
          tabs: state.tabs.map((tab) => (tab.path === path ? { ...tab, preview } : tab)),
          activeTab: path,
          selectedPath: path,
        });
        return;
      }
      const tab: EditorTab = {
        path,
        content,
        saved: content,
        scrollTop: 0,
        cursor: { line: 1, column: 1, offset: 0 },
        selectionStart: 0,
        selectionEnd: 0,
        preview,
      };
      set({
        tabs: [...state.tabs, tab],
        activeTab: path,
        selectedPath: path,
        activeSidePanel: "explorer",
      });
    },

    closeTab(path) {
      const state = get();
      const remaining = state.tabs.filter((tab) => tab.path !== path);
      const wasActive = state.activeTab === path;
      set({
        tabs: remaining,
        activeTab: wasActive ? (remaining[remaining.length - 1]?.path ?? null) : state.activeTab,
      });
    },

    closeOtherTabs(path) {
      const state = get();
      const keep = state.tabs.filter((tab) => tab.path === path);
      set({ tabs: keep, activeTab: keep.length ? path : null });
    },

    closeAllTabs() {
      set({ tabs: [], activeTab: null });
    },

    setActiveTab(path) {
      set({ activeTab: path, selectedPath: path });
    },

    updateBuffer(path, content) {
      const state = get();
      const tab = state.tabs.find((t) => t.path === path);
      if (!tab) return;
      const tabs = state.tabs.map((t) => (t.path === path ? { ...t, content } : t));
      set({ tabs, dirty: true });
      if (path.endsWith(".tsx") || path.endsWith(".jsx") || path.endsWith(".ts") || path.endsWith(".js")) {
        const active = state.tabs.find((t) => t.path === state.activeTab);
        if (active?.path === path) scheduleDiagnostics();
      }
    },

    async saveFile(path) {
      const state = get();
      const target = path ?? state.activeTab;
      if (!target) return;
      const tab = state.tabs.find((t) => t.path === target);
      if (!tab) return;
      fs.writeFile(target, tab.content);
      set({
        tabs: state.tabs.map((t) => (t.path === target ? { ...t, saved: t.content } : t)),
        dirty: state.tabs.some((t) => t.content !== t.saved),
      });
      scheduleDiagnostics();
      if (state.previewLayout !== "none") get().refreshPreview();
      await persist();
      get().pushOutput("ide", "info", `Saved ${target}`);
    },

    async saveAll() {
      const state = get();
      for (const tab of state.tabs) {
        if (tab.content !== tab.saved) fs.writeFile(tab.path, tab.content);
      }
      set({ tabs: state.tabs.map((t) => ({ ...t, saved: t.content })) });
      scheduleDiagnostics();
      get().refreshPreview();
      await persist();
    },

    createNewFile(path, content = "") {
      if (fs.exists(path)) {
        get().pushOutput("ide", "warn", `${path} already exists.`);
        return;
      }
      fs.writeFile(path, content);
      get().openFile(path);
      get().pushOutput("ide", "success", `Created ${path}`);
      scheduleDiagnostics();
    },

    createDirectory(path) {
      fs.createDir(path);
      scheduleDiagnostics();
    },

    deletePath(path) {
      fs.remove(path);
      const state = get();
      set({
        tabs: state.tabs.filter((tab) => tab.path !== path && !tab.path.startsWith(`${path}/`)),
        activeTab: state.tabs.some((tab) => tab.path === path) ? null : state.activeTab,
        dirty: true,
      });
      scheduleDiagnostics();
      get().pushOutput("ide", "info", `Deleted ${path}`);
    },

    renamePath(from, to) {
      try {
        fs.rename(from, to);
      } catch (error) {
        get().pushOutput("ide", "error", (error as Error).message);
        return;
      }
      const state = get();
      set({
        tabs: state.tabs.map((tab) =>
          tab.path === from
            ? { ...tab, path: to }
            : tab.path.startsWith(`${from}/`)
              ? { ...tab, path: `${to}${tab.path.slice(from.length)}` }
              : tab,
        ),
        dirty: true,
      });
      scheduleDiagnostics();
      get().pushOutput("ide", "success", `Renamed ${from} -> ${to}`);
    },

    duplicatePath(path) {
      const extensionIndex = path.lastIndexOf(".");
      const base = extensionIndex === -1 ? path : path.slice(0, extensionIndex);
      const ext = extensionIndex === -1 ? "" : path.slice(extensionIndex);
      const target = `${base}-copy${ext}`;
      if (fs.exists(target)) {
        get().pushOutput("ide", "warn", `${target} already exists.`);
        return;
      }
      const node = fs.get(path);
      if (!node) return;
      if (node.kind === "dir") fs.createDir(target);
      else fs.writeFile(target, node.content ?? "");
      get().openFile(target);
    },

    toggleDirectory(path) {
      const expanded = new Set(get().expandedDirs);
      if (expanded.has(path)) expanded.delete(path);
      else expanded.add(path);
      set({ expandedDirs: expanded });
    },

    selectPath(path) {
      set({ selectedPath: path });
    },

    setCursor(path, cursor) {
      set({ tabs: get().tabs.map((tab) => (tab.path === path ? { ...tab, cursor } : tab)) });
    },

    setSelection(path, start, end) {
      set({
        tabs: get().tabs.map((tab) =>
          tab.path === path ? { ...tab, selectionStart: start, selectionEnd: end } : tab,
        ),
      });
    },

    setFind(visible, query, replace) {
      const state = get();
      const nextQuery = query ?? state.findQuery;
      const nextReplace = replace ?? state.findReplace;
      const tab = state.tabs.find((t) => t.path === state.activeTab);
      const haystack = tab ? tab.content.toLowerCase() : "";
      const needle = nextQuery.toLowerCase();
      let count = 0;
      if (needle) {
        let index = haystack.indexOf(needle);
        while (index !== -1) {
          count++;
          index = haystack.indexOf(needle, index + needle.length);
        }
      }
      set({ findVisible: visible, findQuery: nextQuery, findReplace: nextReplace, findMatchCount: count });
    },

    refreshDiagnostics() {
      scheduleDiagnostics();
    },

    showDiff(path) {
      const state = get();
      const tab = state.tabs.find((t) => t.path === path);
      const before = tab?.saved ?? fs.readFile(path) ?? "";
      const after = tab?.content ?? before;
      set({ diffPreview: diffLines(before, after), diffBasePath: path, activeBottomPanel: "output", bottomPanelOpen: true });
    },

    clearDiff() {
      set({ diffPreview: null, diffBasePath: null });
    },

    // -- shell ---------------------------------------------------------------

    async runShell(command) {
      const state = get();
      const trimmed = command.trim();
      if (!trimmed) return;
      const cwd = state.shellCwd;
      set({
        terminalLines: [
          ...state.terminalLines,
          { id: nextId("term"), kind: "command", text: trimmed, at: Date.now(), cwd: cwd || "~" },
        ].slice(-TERMINAL_LIMIT),
      });
      try {
        const result = await shell.run(trimmed);
        const lines: TerminalLine[] = [];
        if (result.stdout) {
          lines.push({ id: nextId("term"), kind: "stdout", text: result.stdout, at: Date.now(), exitCode: result.exitCode });
        }
        if (result.stderr) {
          lines.push({ id: nextId("term"), kind: "stderr", text: result.stderr, at: Date.now(), exitCode: result.exitCode });
        }
        if (!result.stdout && !result.stderr) {
          lines.push({ id: nextId("term"), kind: "meta", text: `(no output, exit ${result.exitCode})`, at: Date.now() });
        }
        const last = result.trace[result.trace.length - 1];
        set((current) => ({
          terminalLines: [...current.terminalLines, ...lines].slice(-TERMINAL_LIMIT),
          shellCwd: shellHost.cwd,
          dirty: true,
        }));
        get().pushOutput(
          "shell",
          result.exitCode === 0 ? "info" : "warn",
          `$ ${trimmed} -> exit ${result.exitCode}${last ? ` (${last.ms}ms)` : ""}`,
        );
        scheduleDiagnostics();
        if (/^\s*(git|build|run)\b/.test(trimmed)) get().refreshPreview();
      } catch (error) {
        set((current) => ({
          terminalLines: [
            ...current.terminalLines,
            { id: nextId("term"), kind: "stderr", text: (error as Error).message, at: Date.now() },
          ].slice(-TERMINAL_LIMIT),
        }));
      }
    },

    setShellCwd(path) {
      shellHost.cwd = path;
      set({ shellCwd: path });
    },

    clearTerminal() {
      set({ terminalLines: [] });
    },

    pushOutput(channel, level, text) {
      set((state) => ({
        outputLines: [...state.outputLines, { id: nextId("out"), channel, level, text, at: Date.now() }].slice(-OUTPUT_LIMIT),
      }));
    },

    pushDebug(line) {
      set((state) => ({
        debugLines: [...state.debugLines, { ...line, id: nextId("dbg"), at: Date.now() }].slice(-OUTPUT_LIMIT),
      }));
    },

    clearOutput() {
      set({ outputLines: [] });
    },

    clearDebug() {
      set({ debugLines: [] });
    },

    // -- preview -------------------------------------------------------------

    refreshPreview() {
      const state = get();
      set({ previewBusy: true });
      const nonce = nextId("nonce");
      const config: PreviewConfig = {
        entry: state.entryPoint,
        networkAllowList: NETWORK_ALLOW_LIST,
        rootId: "root",
        title: `${state.projectName} - preview`,
        runtimeVersion: "xakcode-preview-2.0.0",
      };
      try {
        const { html, result } = buildPreview(fs, config, nonce);
        set({
          previewHtml: html,
          previewNonce: nonce,
          previewBusy: false,
          previewErrors: result.errors.map(
            (error) => `${error.path}:${error.line}:${error.column} [${error.phase}] ${error.message}`,
          ),
        });
        if (result.errors.length) {
          get().pushOutput("preview", "error", `Bundle produced ${result.errors.length} error(s).`);
        }
      } catch (error) {
        set({ previewBusy: false, previewErrors: [(error as Error).message] });
      }
    },

    setPreviewLayout(layout) {
      set({ previewLayout: layout });
      if (layout !== "none") get().refreshPreview();
    },

    reloadPreview() {
      get().refreshPreview();
    },

    // -- mcp -----------------------------------------------------------------

    async addMcpServer(config) {
      const configs = [...get().mcpServers.filter((c) => c.id !== config.id), config];
      set({ mcpServers: configs });
      await mcp.register(config);
      set({ mcpStates: mcp.states(), mcpTools: mcp.allTools() });
      await saveMcpServers(get().projectId, configs);
    },

    async removeMcpServer(serverId) {
      await mcp.unregister(serverId);
      const configs = get().mcpServers.filter((c) => c.id !== serverId);
      set({ mcpServers: configs, mcpStates: mcp.states(), mcpTools: mcp.allTools() });
      await saveMcpServers(get().projectId, configs);
    },

    async updateMcpServer(serverId, patch) {
      const configs = get().mcpServers.map((c) => (c.id === serverId ? { ...c, ...patch } : c));
      set({ mcpServers: configs });
      const target = configs.find((c) => c.id === serverId);
      if (target) await mcp.register(target);
      set({ mcpStates: mcp.states(), mcpTools: mcp.allTools() });
      await saveMcpServers(get().projectId, configs);
    },

    async connectAllMcp() {
      for (const config of get().mcpServers) {
        if (!config.enabled) continue;
        await mcp.register(config);
        set({ mcpStates: mcp.states(), mcpTools: mcp.allTools() });
      }
    },

    async disconnectAllMcp() {
      await mcp.disconnectAll();
      set({ mcpStates: mcp.states() });
    },

    // -- ai ------------------------------------------------------------------

    setMode(mode) {
      set({ mode });
      const state = get();
      const active = state.chats.find((c) => c.id === state.activeChatId);
      if (active && !active.busy) {
        set({ chats: state.chats.map((c) => (c.id === active.id ? { ...c, mode } : c)) });
      }
    },

    newChat(mode) {
      const targetMode = mode ?? get().mode;
      const session = newChatSession(targetMode);
      set((state) => ({
        chats: [...state.chats, session],
        activeChatId: session.id,
        mode: targetMode,
      }));
    },

    selectChat(id) {
      const chat = get().chats.find((c) => c.id === id);
      set({ activeChatId: id, ...(chat ? { mode: chat.mode } : {}) });
    },

    deleteChat(id) {
      const state = get();
      const chats = state.chats.filter((c) => c.id !== id);
      set({
        chats,
        activeChatId: state.activeChatId === id ? (chats[chats.length - 1]?.id ?? null) : state.activeChatId,
      });
      void persist();
    },

    renameChat(id, title) {
      const trimmed = title.trim();
      if (!trimmed) return;
      set((state) => ({
        chats: state.chats.map((chat) =>
          chat.id === id ? { ...chat, title: trimmed, updatedAt: Date.now() } : chat,
        ),
      }));
      void persist();
    },

    toggleChatPin(id) {
      set((state) => ({
        chats: state.chats.map((chat) => (chat.id === id ? { ...chat, pinned: !chat.pinned } : chat)),
      }));
      void persist();
    },

    toggleChatArchive(id) {
      set((state) => ({
        chats: state.chats.map((chat) => (chat.id === id ? { ...chat, archived: !chat.archived } : chat)),
      }));
      void persist();
    },

    async sendChat(text) {
      const state = get();
      const trimmed = text.trim();
      if (!trimmed) return;
      let chat = state.chats.find((c) => c.id === state.activeChatId);
      if (!chat) {
        get().newChat(state.mode);
        chat = get().chats[get().chats.length - 1];
      }
      if (!chat || chat.busy) return;

      const userMessage: StoredMessage = {
        id: nextId("msg"),
        role: "user",
        text: trimmed,
        at: Date.now(),
        grounded: false,
      };
      set({
        chats: get().chats.map((c) =>
          c.id === chat!.id
            ? {
                ...c,
                busy: true,
                pendingSince: Date.now(),
                title: c.messages.length === 0 ? trimmed.slice(0, 60) : c.title,
                messages: [...c.messages, userMessage],
              }
            : c,
        ),
      });

      const controller = new AbortController();
      set({ abort: controller });

      try {
        const activeTab = get().tabs.find((tab) => tab.path === get().activeTab) ?? null;
        const context = buildContext({
          mode: get().mode,
          userPrompt: trimmed,
          activePath: activeTab?.path ?? null,
          activeText: activeTab?.content ?? null,
          selection: readSelectionContext(activeTab),
          files: get().fileMap(),
          entryPoint: get().entryPoint,
          git: git.isInitialized ? git : null,
          mcp,
        });

        const response = await provider.complete(
          {
            systemPrompt: context.systemPrompt,
            userContent: context.userContent,
            model: AI_MODEL,
            temperature: 0.2,
          },
          controller.signal,
        );

        const patches = extractPatches(response.text);
        const assistantMessage: StoredMessage = {
          id: nextId("msg"),
          role: "assistant",
          text: response.text,
          at: Date.now(),
          model: response.model,
          grounded: true,
          patch: null,
        };
        set((current) => ({
          chats: current.chats.map((c) =>
            c.id === chat!.id
              ? { ...c, busy: false, pendingSince: null, updatedAt: Date.now(), messages: [...c.messages, assistantMessage] }
              : c,
          ),
          abort: null,
        }));
        get().pushOutput(
          "ai",
          "info",
          `${getMode(get().mode).label} response in ${response.elapsedMs}ms` +
            `${context.tokenEstimate ? `, ~${context.tokenEstimate} input tokens` : ""}` +
            `${patches.length ? `, ${patches.length} applicable patch(es)` : ""}`,
        );
        void persist();
      } catch (error) {
        const aborted = (error as Error).name === "AbortError";
        const message: StoredMessage = {
          id: nextId("msg"),
          role: "system",
          text: aborted ? "Request cancelled by the user." : `Request failed: ${(error as Error).message}`,
          at: Date.now(),
          grounded: false,
        };
        set((current) => ({
          chats: current.chats.map((c) =>
            c.id === chat!.id ? { ...c, busy: false, pendingSince: null, messages: [...c.messages, message] } : c,
          ),
          abort: null,
        }));
      }
    },

    stopChat() {
      get().abort?.abort();
      set({ abort: null });
    },

    applyPatch(path, content) {
      const state = get();
      const tab = state.tabs.find((t) => t.path === path);
      if (tab) {
        set({ tabs: state.tabs.map((t) => (t.path === path ? { ...t, content } : t)), dirty: true });
      } else {
        fs.writeFile(path, content);
        get().openFile(path);
      }
      scheduleDiagnostics();
      const before = tab?.saved ?? fs.readFile(path) ?? "";
      const stats = describePatch(before, content);
      get().pushOutput("ai", "success", `Applied patch to ${path}: ${stats.summary}`);
    },

    setTranscripting(value) {
      set({ agentTranscribing: value });
    },

    async runAgentTask(prompt) {
      const state = get();
      if (state.agentRun?.status === "running") return;
      const mode = getMode("agent");
      agent.setFocusPath(state.activeTab ?? undefined);
      set({ mode: "agent", agentTranscribing: true });
      const run = await agent.run(prompt, state.activeTab);
      set({ agentRun: run, agentTranscribing: false });
      scheduleDiagnostics();
      get().pushOutput(
        "agent",
        run.status === "done" ? "success" : "warn",
        `Run ${run.id} ${run.status} after ${run.stepCount} step(s).`,
      );
      void persist();
    },

    stopAgent() {
      agent.cancel();
      set({ agentTranscribing: false });
    },

    // -- panels --------------------------------------------------------------

    setSidePanel(panel) {
      // Clicking the active icon collapses the side panel, which is the
      // behaviour every IDE shares; clicking a different icon switches to it.
      const state = get();
      set({ activeSidePanel: panel, sidePanelOpen: state.activeSidePanel === panel ? !state.sidePanelOpen : true });
    },

    setBottomPanel(panel) {
      set({ activeBottomPanel: panel, bottomPanelOpen: true });
    },

    toggleBottomPanel(panel) {
      const state = get();
      const target = panel ?? state.activeBottomPanel;
      if (state.bottomPanelOpen && state.activeBottomPanel === target) {
        set({ bottomPanelOpen: false });
        return;
      }
      set({ activeBottomPanel: target, bottomPanelOpen: true });
    },

    setPanelSize(key, value) {
      const sizes = { ...get().panelSizes, [key]: Math.max(120, Math.min(900, value)) };
      set({ panelSizes: sizes });
    },

    toggleCommandPalette(open) {
      const state = get();
      const next = open ?? !state.commandPaletteOpen;
      set({ commandPaletteOpen: next, commandPaletteQuery: next ? state.commandPaletteQuery : "" });
    },

    setCommandPaletteQuery(query) {
      set({ commandPaletteQuery: query });
    },

    toggleSettings(open) {
      set({ settingsOpen: open ?? !get().settingsOpen });
    },

    updatePreferences(patch) {
      const state = get();
      set({
        ...patch,
        ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
        ...(patch.tabSize !== undefined ? { tabSize: patch.tabSize } : {}),
        ...(patch.wordWrap !== undefined ? { wordWrap: patch.wordWrap } : {}),
        ...(patch.minimap !== undefined ? { minimap: patch.minimap } : {}),
        ...(patch.lineNumbers !== undefined ? { lineNumbers: patch.lineNumbers } : {}),
        ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
        ...(patch.entryPoint !== undefined ? { entryPoint: patch.entryPoint } : {}),
        ...(patch.name !== undefined ? { projectName: patch.name } : {}),
        dirty: state.dirty,
      });
      // Persist on every preference change, not just name/entryPoint: theme,
      // font size, tab size, wrap, minimap and line numbers are all part of
      // `StoredProject`, and a preference that silently resets on reload is a
      // preference the user cannot rely on.
      void persist();
      if (patch.entryPoint) get().refreshPreview();
    },

    pushHistory(action) {
      set((state) => ({
        history: [...state.history, { action, at: Date.now() }].slice(-200),
      }));
    },

    async takeSnapshot(label) {
      const id = await createSnapshot(get().projectId, label, get().fileMap());
      get().pushOutput("ide", "success", `Snapshot ${id} created.`);
      await get().refreshSnapshots();
    },

    async refreshSnapshots() {
      set({ snapshots: await listSnapshots(get().projectId) });
    },

    async restoreSnapshot(id) {
      const snapshot = get().snapshots.find((s) => s.id === id);
      if (!snapshot) return;
      for (const [path, content] of Object.entries(snapshot.files)) fs.writeFile(path, content);
      set({ dirty: true });
      scheduleDiagnostics();
      get().refreshPreview();
      get().pushOutput("ide", "info", `Restored snapshot ${snapshot.label}.`);
    },

    async removeSnapshot(id) {
      await deleteSnapshot(id);
      await get().refreshSnapshots();
    },

    exportWorkspace() {
      const state = get();
      return exportProjectJson(
        {
          id: state.projectId,
          name: state.projectName,
          files: state.fileMap(),
          updatedAt: Date.now(),
          createdAt: Date.now(),
          revision: state.revision,
          entryPoint: state.entryPoint,
          theme: state.theme,
          fontSize: state.fontSize,
          tabSize: state.tabSize,
          wordWrap: state.wordWrap,
          minimap: state.minimap,
          lineNumbers: state.lineNumbers,
          aiModel: AI_MODEL,
          networkAllowList: NETWORK_ALLOW_LIST,
        },
        state.chats.map((chat) => ({
          id: chat.id,
          projectId: state.projectId,
          title: chat.title,
          mode: chat.mode,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          budgetOverride: null,
          pinned: chat.pinned,
          archived: chat.archived,
          messages: chat.messages,
        })),
      );
    },

    async importWorkspace(text) {
      const imported = importProjectJson(text);
      fs.replaceAll(imported.files);
      const chats: ChatSession[] = imported.chats.map((chat) => ({
        id: nextId("chat"),
        title: chat.title,
        mode: (chat.mode as AiModeId) ?? "ask",
        messages: chat.messages,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        busy: false,
        pendingSince: null,
      }));
      set({
        projectName: imported.name,
        entryPoint: imported.entryPoint,
        chats: chats.length ? chats : [newChatSession("ask")],
        activeChatId: (chats[0] ?? newChatSession("ask")).id,
        tabs: [],
        activeTab: null,
        dirty: true,
      });
      scheduleDiagnostics();
      get().refreshPreview();
      await persist();
    },

    fileMap() {
      const out: Record<string, string> = {};
      for (const node of fs.list()) {
        if (node.kind !== "file") continue;
        out[node.path] = node.content ?? "";
      }
      return out;
    },

    listFiles() {
      return fs.list();
    },
  };
});

// Module-level configuration the store reads. Kept here so the AI model and the
// preview allow-list have one definition each.
export const AI_MODEL = "gemini-1.5-flash";
export const NETWORK_ALLOW_LIST = [
  "esm.sh",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "api.github.com",
];

export type PendingMessage = StoredMessage & { pendingStep?: boolean };
export type { ChatSession as WorkspaceChat, StoredChat, AgentBudget };
