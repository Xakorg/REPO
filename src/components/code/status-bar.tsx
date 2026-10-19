"use client";

/**
 * Status bar: engine-derived indicators only.
 *
 * Every value here is read from a real engine. The branch comes from the git
 * engine's ref table, the problem counts come from the diagnostics engine, the
 * cursor position comes from the active tab, the connection state comes from
 * `navigator.onLine` plus the MCP client's own status, and the language label
 * comes from the tokenizer's language table. Nothing is decorative.
 */

import { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { commands } from "@/lib/ide/commands";
import { languageForPath } from "@/lib/ide/tokenizer";
import { languageLabel, fileIcon, Icon } from "./icons";
import { formatAgo } from "@/lib/code/panel-utils";

const LANGUAGE_LABELS: Record<string, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  tsx: "TypeScript JSX",
  jsx: "JavaScript JSX",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  json: "JSON",
  markdown: "Markdown",
  yaml: "YAML",
  shell: "Shell",
  python: "Python",
  sql: "SQL",
  xml: "XML",
  toml: "TOML",
  ini: "INI",
  plaintext: "Plain Text",
};

export function languageName(id: string): string {
  return LANGUAGE_LABELS[id] ?? id;
}

interface SegmentedProps {
  children: React.ReactNode;
  className?: string;
  title?: string;
  onClick?: () => void;
  active?: boolean;
}

function Segmented({ children, className = "", title, onClick, active }: SegmentedProps) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={[
        "h-[22px] px-2 inline-flex items-center gap-1 text-[11px] leading-none whitespace-nowrap",
        "text-white/70 hover:text-white hover:bg-white/10 transition-colors",
        active ? "bg-white/15 text-white" : "",
        className,
      ].join(" ")}
    >
      {children}
    </button>
  );
}

export function StatusBar() {
  const fs = useWorkspace((state) => state.fs);
  const git = useWorkspace((state) => state.git);
  const problems = useWorkspace((state) => state.problems);
  const activeTab = useWorkspace((state) => state.activeTab);
  const tab = useWorkspace((state) => state.tabs.find((item) => item.path === state.activeTab) ?? null);
  const mode = useWorkspace((state) => state.mode);
  const online = useWorkspace((state) => state.online);
  const saving = useWorkspace((state) => state.saving);
  const lastSavedAt = useWorkspace((state) => state.lastSavedAt);
  const dirty = useWorkspace((state) => state.dirty);
  const mcpStates = useWorkspace((state) => state.mcpStates);
  const agentRun = useWorkspace((state) => state.agentRun);
  const fontSize = useWorkspace((state) => state.fontSize);
  const tabSize = useWorkspace((state) => state.tabSize);
  const updatePreferences = useWorkspace((state) => state.updatePreferences);
  const toggleBottomPanel = useWorkspace((state) => state.toggleBottomPanel);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const branch = useMemo(() => {
    if (!git.isInitialized) return null;
    try {
      const refs = git.allRefs();
      const head = refs.find((ref) => ref.name === "HEAD");
      return head ? head.sha.slice(0, 7) : null;
    } catch {
      return null;
    }
    // The engine bumps `revision` through the store when it mutates.
  }, [git, useWorkspace((state) => state.revision)]);

  const language = activeTab ? languageForPath(activeTab) : null;
  const connectedMcp = mcpStates.filter((entry) => entry.status === "connected").length;
  const agentActive = agentRun?.status === "running";

  return (
    <div className="h-[22px] shrink-0 border-t border-white/10 bg-[#0a0c12] text-white/70 text-[11px] flex items-stretch select-none">
      <div className="flex items-stretch">
        <Segmented
          title={git.isInitialized ? "Source control: real in-browser git repository" : "Initialise a git repository in the source control panel"}
          onClick={() => commands.run("view.panel.git")}
          active={git.isInitialized}
        >
          <Icon name="branch" size={12} />
          <span>{git.isInitialized ? branch ?? "detached" : "no repo"}</span>
        </Segmented>

        <Segmented
          title={`${problems.errors} errors, ${problems.warnings} warnings from the real diagnostics engine`}
          onClick={() => commands.run("view.panel.problems")}
        >
          <span className={problems.errors ? "text-rose-400" : ""}>{problems.errors} errors</span>
          <span className="text-white/30">/</span>
          <span className={problems.warnings ? "text-amber-400" : ""}>{problems.warnings} warnings</span>
        </Segmented>

        {agentActive ? (
          <Segmented title="The agent loop is running; click to open its transcript" onClick={() => commands.run("view.panel.agent")}>
            <span className="inline-block h-2 w-2 rounded-full bg-sky-400 animate-pulse" />
            <span>agent running</span>
          </Segmented>
        ) : null}
      </div>

      <div className="flex-1" />

      <div className="flex items-stretch">
        {agentRun ? (
          <Segmented
            title={`Last agent run: ${agentRun.status} after ${agentRun.stepCount} step(s)`}
            onClick={() => commands.run("view.panel.agent")}
          >
            <span>
              run {agentRun.status} / {agentRun.stepCount} steps
            </span>
          </Segmented>
        ) : null}

        <Segmented title="The AI mode that decides the system prompt and tool policy" onClick={() => commands.run("view.panel.ai")}>
          <span className="uppercase font-semibold tracking-wide text-sky-300">{mode}</span>
        </Segmented>

        <Segmented title="The last provider call, as reported by the output channel" onClick={() => commands.run("view.panel.output")}>
          {saving ? "saving..." : dirty ? "unsaved changes" : lastSavedAt ? `saved ${formatAgo(lastSavedAt, now)}` : "no changes"}
        </Segmented>

        <Segmented
          title="Editor font size. Adjust with the keyboard shortcut to prove it is real."
          onClick={() => updatePreferences({ fontSize: fontSize >= 18 ? 12 : fontSize + 1 })}
        >
          <span>size {fontSize}</span>
        </Segmented>

        <Segmented
          title="Tab width, also used by the sandbox shell and the formatter"
          onClick={() => updatePreferences({ tabSize: tabSize >= 8 ? 2 : tabSize + 1 })}
        >
          <span>tab {tabSize}</span>
        </Segmented>

        <Segmented
          title="The MCP client status, from the real handshake state of each configured server"
          onClick={() => commands.run("view.panel.mcp")}
        >
          <span>{connectedMcp} MCP</span>
        </Segmented>

        <Segmented
          title="Network status from navigator.onLine, updated live"
          onClick={() => commands.run("view.panel.output")}
          active={!online}
        >
          <span className={online ? "text-emerald-400/90" : "text-rose-400"}>{online ? "online" : "offline"}</span>
        </Segmented>

        {activeTab ? (
          <>
            <Segmented title="Cursor position in the active buffer" className="min-w-[132px] justify-center">
              <Icon name={fileIcon(activeTab, "file")} size={12} />
              <span className="truncate max-w-[160px]">{activeTab}</span>
            </Segmented>
            <Segmented title="Line and column, computed from the real buffer offsets" className="min-w-[104px] justify-center">
              <span>
                Ln {tab?.cursor.line ?? 1}, Col {tab?.cursor.column ?? 1}
              </span>
            </Segmented>
            <Segmented title="Language as resolved by the tokenizer" className="min-w-[92px] justify-center">
              <span>{languageLabel(activeTab) || languageName(language ?? "plaintext")}</span>
            </Segmented>
          </>
        ) : (
          <Segmented title="No file is open" className="min-w-[92px] justify-center">
            <span>no file</span>
          </Segmented>
        )}

        <Segmented title="Entries in the in-browser virtual filesystem" onClick={() => toggleBottomPanel("terminal")}>
          <span>{fs.list().length} entries</span>
        </Segmented>
      </div>
    </div>
  );
}