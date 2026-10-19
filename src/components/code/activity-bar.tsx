"use client";

/**
 * Activity bar and side-panel host.
 *
 * The activity bar is the only place the side panel can be switched, so the
 * mapping from an icon to a panel lives here and nowhere else. Each panel below
 * is a real view over an engine:
 *
 *   explorer  - the virtual filesystem, with real create/rename/delete
 *   search    - real substring and glob search over every file's contents
 *   git       - the git engine's own status, index and log
 *   mcp       - the MCP client's real handshake state and discovered tools
 *   outline   - symbols from the symbol engine, with go-to and rename
 *   ai        - the chat sessions and the AI mode switcher
 *
 * The bar also renders the live badge counts, and those come from the engines,
 * not from a counter kept by hand.
 */

import { useEffect, useMemo, useState } from "react";
import { useWorkspace, type SidePanelId } from "@/lib/code/workspace-store";
import { Icon, type IconName } from "./icons";
import { ExplorerPanel } from "./explorer-panel";
import { SearchPanel } from "./search-panel";
import { GitPanel } from "./git-panel";
import { McpPanel } from "./mcp-panel";
import { OutlinePanel } from "./outline-panel";
import { ChatPanel } from "./chat-panel";

interface BarItem {
  id: SidePanelId;
  icon: IconName;
  title: string;
  hint: string;
}

const BAR_ITEMS: BarItem[] = [
  { id: "explorer", icon: "files", title: "Explorer", hint: "Files in the in-browser workspace" },
  { id: "search", icon: "search", title: "Search", hint: "Search real file contents" },
  { id: "git", icon: "source-control", title: "Source Control", hint: "Real in-browser git repository" },
  { id: "mcp", icon: "mcp", title: "Model Context Protocol", hint: "Configured MCP servers and their tools" },
  { id: "outline", icon: "outline", title: "Outline", hint: "Symbols from the symbol engine" },
  { id: "ai", icon: "ai", title: "AI", hint: "Chats, modes and the agent loop" },
];

export function ActivityBar() {
  const activeSidePanel = useWorkspace((state) => state.activeSidePanel);
  const sidePanelOpen = useWorkspace((state) => state.sidePanelOpen);
  const setSidePanel = useWorkspace((state) => state.setSidePanel);
  const panelSizes = useWorkspace((state) => state.panelSizes);
  const setPanelSize = useWorkspace((state) => state.setPanelSize);
  const problems = useWorkspace((state) => state.problems);
  const git = useWorkspace((state) => state.git);
  const mcpStates = useWorkspace((state) => state.mcpStates);
  const mcpTools = useWorkspace((state) => state.mcpTools);
  const revision = useWorkspace((state) => state.revision);
  const chats = useWorkspace((state) => state.chats);

  const [dragging, setDragging] = useState(false);

  const gitChanges = useMemo(() => {
    if (!git.isInitialized) return 0;
    try {
      return git.statusEntries().filter((entry) => entry.indexState !== " " || entry.worktreeState !== " ").length;
    } catch {
      return 0;
    }
  }, [git, revision]);

  const connectedMcp = mcpStates.filter((entry) => entry.status === "connected").length;
  const activeChat = chats.find((chat) => chat.busy);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: MouseEvent) => {
      setPanelSize("sidePanel", event.clientX - 56);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [dragging, setPanelSize]);

  const badges: Partial<Record<SidePanelId, { count: number; tone: string }>> = {
    git: gitChanges ? { count: gitChanges, tone: "bg-sky-500/90 text-white" } : undefined,
    problems: undefined,
    mcp: connectedMcp ? { count: connectedMcp, tone: "bg-emerald-500/90 text-white" } : undefined,
    ai: activeChat ? { count: 1, tone: "bg-amber-500/90 text-white" } : undefined,
    outline: undefined,
    search: undefined,
    explorer: undefined,
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="w-14 shrink-0 bg-[#0b0d14] border-r border-white/10 flex flex-col items-center py-1 gap-0.5">
        {BAR_ITEMS.map((item) => {
          const active = activeSidePanel === item.id && sidePanelOpen;
          const badge = badges[item.id];
          return (
            <button
              key={item.id}
              type="button"
              title={`${item.title} - ${item.hint}`}
              onClick={() => setSidePanel(item.id)}
              className={[
                "relative w-12 h-12 rounded-lg grid place-items-center transition-colors",
                active ? "text-white bg-white/10" : "text-white/45 hover:text-white/80 hover:bg-white/5",
              ].join(" ")}
            >
              {active ? <span className="absolute left-[-6px] top-1/2 -translate-y-1/2 h-6 w-[2px] bg-sky-400 rounded-full" /> : null}
              <Icon name={item.icon} size={19} />
              {badge ? (
                <span
                  className={[
                    "absolute right-1 bottom-1 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-bold grid place-items-center",
                    badge.tone,
                  ].join(" ")}
                >
                  {badge.count}
                </span>
              ) : null}
            </button>
          );
        })}

        <div className="flex-1" />

        {problems.total > 0 ? (
          <div className="text-[9px] font-bold text-white/30 mb-1" title={`${problems.total} diagnostics`}>
            {problems.total}
          </div>
        ) : null}
        {mcpTools.length ? (
          <div className="text-[9px] font-bold text-white/30 mb-2" title="Discovered MCP tools">
            {mcpTools.length}t
          </div>
        ) : null}
      </div>

      {sidePanelOpen ? (
        <>
          <div
            className="w-1 shrink-0 cursor-col-resize bg-white/5 hover:bg-sky-400/60 transition-colors"
            onMouseDown={() => setDragging(true)}
            title="Drag to resize the side panel"
          />
          <div className="shrink-0 bg-[#0d1017] border-r border-white/10 overflow-hidden" style={{ width: panelSizes.sidePanel }}>
            {activeSidePanel === "explorer" ? <ExplorerPanel /> : null}
            {activeSidePanel === "search" ? <SearchPanel /> : null}
            {activeSidePanel === "git" ? <GitPanel /> : null}
            {activeSidePanel === "mcp" ? <McpPanel /> : null}
            {activeSidePanel === "outline" ? <OutlinePanel /> : null}
            {activeSidePanel === "ai" ? <ChatPanel /> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}