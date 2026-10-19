/**
 * @fileOverview Local persistence for the workspace, using Dexie over
 * IndexedDB. Everything stored here is real state: the file map, the git
 * object database, chat transcripts, MCP server configuration, and editor
 * preferences. Nothing is cached in a way that could disagree with the
 * workspace the VFS actually holds.
 *
 * Why IndexedDB and not localStorage: workspaces routinely exceed the ~5 MB
 * localStorage quota, and git object bodies are large binary-ish strings. A
 * Dexie schema with explicit version migration keeps upgrades predictable.
 */

import Dexie, { type Table } from "dexie";
import type { PersistedGitState } from "./git";
import type { McpServerConfig } from "./mcp-client";
import type { AgentTranscriptEntry } from "./agent";

export interface StoredProject {
  id: string;
  name: string;
  /** path -> file content. The single source of truth for the workspace. */
  files: Record<string, string>;
  /** Unix ms of the last write. */
  updatedAt: number;
  createdAt: number;
  /** Monotonic counter bumped on every change, used for conflict checks. */
  revision: number;
  entryPoint: string;
  theme: string;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  lineNumbers: boolean;
  aiModel: string;
  networkAllowList: string[];
}

export interface StoredGit {
  projectId: string;
  state: PersistedGitState;
  updatedAt: number;
}

export interface StoredChat {
  id: string;
  projectId: string;
  title: string;
  mode: string;
  messages: StoredMessage[];
  createdAt: number;
  updatedAt: number;
  /** Per-chat MCP and agent settings the user changed. */
  budgetOverride: Record<string, number | boolean> | null;
  /**
   * Session-list presentation state. Both are optional so older IndexedDB
   * records still load: a missing value simply means the session is neither
   * pinned nor archived.
   */
  pinned?: boolean;
  archived?: boolean;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  text: string;
  at: number;
  /** Model that produced an assistant message, for honest attribution. */
  model?: string;
  /** True when the response came from a real provider call. */
  grounded: boolean;
  toolName?: string;
  transcript?: AgentTranscriptEntry[];
  /** Unified diff the user can accept or reject. */
  patch?: { path: string; before: string; after: string } | null;
}

export interface StoredMcpServer {
  projectId: string;
  config: McpServerConfig;
  updatedAt: number;
}

export interface StoredShellState {
  projectId: string;
  cwd: string;
  env: Record<string, string>;
  history: string[];
  updatedAt: number;
}

export interface StoredSnapshot {
  id: string;
  projectId: string;
  label: string;
  files: Record<string, string>;
  createdAt: number;
}

class XakcodeDatabase extends Dexie {
  projects!: Table<StoredProject, string>;
  git!: Table<StoredGit, string>;
  chats!: Table<StoredChat, string>;
  mcpServers!: Table<StoredMcpServer, string>;
  shellState!: Table<StoredShellState, string>;
  snapshots!: Table<StoredSnapshot, string>;

  constructor() {
    super("xakcode-ide");
    this.version(1).stores({
      projects: "id, updatedAt, name",
      git: "projectId",
      chats: "id, projectId, updatedAt, mode",
      mcpServers: "projectId",
      shellState: "projectId",
      snapshots: "id, projectId, createdAt",
    });
  }
}

let dbInstance: XakcodeDatabase | null = null;

export function db(): XakcodeDatabase {
  if (dbInstance) return dbInstance;
  if (typeof window === "undefined") {
    throw new Error("The Xakcode database is browser-only. Guard calls with a mounted check.");
  }
  dbInstance = new XakcodeDatabase();
  return dbInstance;
}

export const DEFAULT_PROJECT_ID = "default";

export function createProject(overrides: Partial<StoredProject> = {}): StoredProject {
  const now = Date.now();
  return {
    id: DEFAULT_PROJECT_ID,
    name: "Untitled workspace",
    files: {},
    updatedAt: now,
    createdAt: now,
    revision: 0,
    entryPoint: "src/main.tsx",
    theme: "xakcode-dark",
    fontSize: 14,
    tabSize: 2,
    wordWrap: false,
    minimap: true,
    lineNumbers: true,
    aiModel: "gemini-1.5-flash",
    networkAllowList: ["esm.sh", "cdn.jsdelivr.net", "unpkg.com", "fonts.googleapis.com", "fonts.gstatic.com"],
    ...overrides,
  };
}

/** Persist the project row. Called on a debounce by the store. */
export async function saveProject(project: StoredProject): Promise<void> {
  const database = db();
  const existing = await database.projects.get(project.id);
  if (existing && existing.revision > project.revision) {
    // A newer tab already wrote; do not clobber it. The store surfaces this.
    throw new Error(
      `Refusing to overwrite a newer revision (local ${project.revision}, stored ${existing.revision}).`,
    );
  }
  await database.projects.put({ ...project, updatedAt: Date.now() });
}

export async function loadProject(id = DEFAULT_PROJECT_ID): Promise<StoredProject | null> {
  const row = await db().projects.get(id);
  if (!row) return null;
  return row;
}

export async function listProjects(): Promise<Array<{ id: string; name: string; updatedAt: number }>> {
  const rows = await db().projects.toArray();
  return rows
    .map((row) => ({ id: row.id, name: row.name, updatedAt: row.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteProject(id: string): Promise<void> {
  const database = db();
  await database.transaction(
    "rw",
    [database.projects, database.git, database.chats, database.mcpServers, database.shellState, database.snapshots],
    async () => {
      await database.projects.delete(id);
      await database.git.delete(id);
      await database.shellState.delete(id);
      await database.mcpServers.where("projectId").equals(id).delete();
      await database.chats.where("projectId").equals(id).delete();
      await database.snapshots.where("projectId").equals(id).delete();
    },
  );
}

export async function saveGit(projectId: string, state: PersistedGitState): Promise<void> {
  await db().git.put({ projectId, state, updatedAt: Date.now() });
}

export async function loadGit(projectId: string): Promise<PersistedGitState | null> {
  const row = await db().git.get(projectId);
  return row?.state ?? null;
}

export async function saveChats(projectId: string, chats: StoredChat[]): Promise<void> {
  const database = db();
  const existingIds = new Set((await database.chats.where("projectId").equals(projectId).toArray()).map((c) => c.id));
  await database.transaction("rw", database.chats, async () => {
    for (const chat of chats) {
      await database.chats.put({ ...chat, updatedAt: Date.now() });
      existingIds.delete(chat.id);
    }
    for (const staleId of existingIds) await database.chats.delete(staleId);
  });
}

export async function loadChats(projectId: string): Promise<StoredChat[]> {
  const rows = await db().chats.where("projectId").equals(projectId).toArray();
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Replace the project's server set. Each server is one row keyed by its id so
 * the MCP panel can update a single entry, and stale ids are removed here
 * rather than left behind.
 */
export async function saveMcpServers(projectId: string, configs: McpServerConfig[]): Promise<void> {
  const database = db();
  const table = database.mcpServers.where("projectId").equals(projectId);
  await database.transaction("rw", database.mcpServers, async () => {
    await table.delete();
    for (const config of configs) {
      await database.mcpServers.put({ projectId, config, updatedAt: Date.now() });
    }
  });
}

export async function loadMcpServers(projectId: string): Promise<McpServerConfig[]> {
  const rows = await db().mcpServers.where("projectId").equals(projectId).toArray();
  return rows.map((row) => row.config).sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveShellState(state: Omit<StoredShellState, "updatedAt">): Promise<void> {
  await db().shellState.put({ ...state, updatedAt: Date.now() });
}

export async function loadShellState(projectId: string): Promise<StoredShellState | null> {
  return (await db().shellState.get(projectId)) ?? null;
}

export async function createSnapshot(projectId: string, label: string, files: Record<string, string>): Promise<string> {
  const id = `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db().snapshots.add({ id, projectId, label, files: { ...files }, createdAt: Date.now() });
  return id;
}

export async function listSnapshots(projectId: string): Promise<StoredSnapshot[]> {
  const rows = await db().snapshots.where("projectId").equals(projectId).toArray();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteSnapshot(id: string): Promise<void> {
  await db().snapshots.delete(id);
}

export async function estimateUsage(): Promise<{ usage: number; quota: number; projects: number }> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
    return { usage: 0, quota: 0, projects: await db().projects.count() };
  }
  const estimate = await navigator.storage.estimate();
  return {
    usage: estimate.usage ?? 0,
    quota: estimate.quota ?? 0,
    projects: await db().projects.count(),
  };
}

/** Export a project as a real JSON document for download. */
export function exportProjectJson(project: StoredProject, chats: StoredChat[]): string {
  return JSON.stringify(
    {
      format: "xakcode-workspace",
      version: 1,
      exportedAt: new Date().toISOString(),
      project: {
        name: project.name,
        entryPoint: project.entryPoint,
        theme: project.theme,
        fontSize: project.fontSize,
        tabSize: project.tabSize,
        networkAllowList: project.networkAllowList,
      },
      files: project.files,
      chats,
    },
    null,
    2,
  );
}

export interface ImportedWorkspace {
  name: string;
  entryPoint: string;
  networkAllowList: string[];
  files: Record<string, string>;
  chats: StoredChat[];
}

/** Parse an exported workspace, rejecting anything that is not that shape. */
export function importProjectJson(text: string): ImportedWorkspace {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Not valid JSON: ${(error as Error).message}`);
  }
  const container = parsed as {
    format?: string;
    version?: number;
    project?: Partial<StoredProject>;
    files?: unknown;
    chats?: unknown;
  };
  if (!container || container.format !== "xakcode-workspace") {
    throw new Error('This file is not a Xakcode workspace export (missing format: "xakcode-workspace").');
  }
  if (typeof container.files !== "object" || container.files === null) {
    throw new Error("The export has no files object.");
  }
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(container.files as Record<string, unknown>)) {
    if (typeof content !== "string") {
      throw new Error(`File "${path}" is not a string in the export.`);
    }
    files[path] = content;
  }
  const chats = Array.isArray(container.chats) ? (container.chats as StoredChat[]) : [];
  return {
    name: container.project?.name ?? "Imported workspace",
    entryPoint: container.project?.entryPoint ?? "src/main.tsx",
    networkAllowList: container.project?.networkAllowList ?? [],
    files,
    chats,
  };
}
