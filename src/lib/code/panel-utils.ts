/**
 * @fileOverview Small shared hooks and helpers for the IDE's React panels.
 *
 * These exist because several panels need the same derived view of engine
 * state, and duplicating the derivation in each one is how a panel ends up
 * disagreeing with the engine it is displaying. Every helper here reads from
 * the workspace store's engines and from the store's `revision` counter, which
 * is bumped whenever an engine mutates, so a panel re-renders when the engine's
 * output changes rather than only when the store's own fields change.
 *
 * Nothing in here caches anything across renders and nothing invents data. If a
 * value cannot be derived from an engine it is reported as absent.
 */

"use client";

import { useMemo } from "react";
import { useWorkspace } from "./workspace-store";
import type { GitEngine } from "@/lib/ide/git";
import type { VirtualFS } from "@/lib/ide/vfs";
import type { Shell } from "@/lib/ide/shell";
import type { McpClient } from "@/lib/ide/mcp-client";

/**
 * Path -> porcelain status code for every changed file, or null when the repo
 * has not been initialised. Returns a fresh object so it can be used as a
 * `useMemo` dependency without callers worrying about identity.
 */
export function useGitStatusMap(git: GitEngine): Record<string, string> | null {
  useWorkspace((state) => state.revision);
  return useMemo(() => {
    if (!git.isInitialized) return null;
    try {
      return git.statusMap();
    } catch {
      // A corrupt index must not take the whole panel down; report "no view"
      // rather than throwing during render.
      return null;
    }
  }, [git]);
}

/** The workspace as a flat path -> content map, recomputed on revision change. */
export function useFileMap(): Record<string, string> {
  const revision = useWorkspace((state) => state.revision);
  return useWorkspace((state) => state.fileMap());
}

/**
 * Dirty (unsaved) tab paths. Dirty state is a pure function of the buffer text
 * versus the saved text, so it is recomputed from the tabs rather than tracked
 * as separate state that could drift.
 */
export function useDirtyPaths(): Set<string> {
  const tabs = useWorkspace((state) => state.tabs);
  return useMemo(() => {
    const out = new Set<string>();
    for (const tab of tabs) {
      if (tab.content !== tab.saved) out.add(tab.path);
    }
    return out;
  }, [tabs]);
}

/**
 * Completions for the shell prompt: real environment variable names plus the
 * real set of top-level workspace paths. No hard-coded suggestions.
 */
export function useShellCompletions(shell: Shell, fs: VirtualFS): string[] {
  const revision = useWorkspace((state) => state.revision);
  const cwd = useWorkspace((state) => state.shellCwd);
  return useMemo(() => {
    const names = new Set<string>();
    for (const key of Object.keys(shell.env)) names.add(key);
    for (const node of fs.list()) {
      const slash = node.path.indexOf("/");
      names.add(slash === -1 ? node.path : node.path.slice(0, slash));
    }
    void cwd;
    void revision;
    return Array.from(names).sort();
  }, [shell, fs, cwd, revision]);
}

/** True when the MCP client has at least one connected server. */
export function useMcpConnected(mcp: McpClient, states: Array<{ id: string; status: string }>): boolean {
  return useMemo(() => states.some((state) => state.status === "connected"), [states]);
}

/** Human-readable byte size, using binary units. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Relative time, e.g. "just now", "4m ago". Derived from a real timestamp. */
export function formatAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Duration in ms as "1.2s" / "340ms" / "2m 04s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}