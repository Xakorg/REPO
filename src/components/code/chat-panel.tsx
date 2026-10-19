"use client";

/**
 * Chat panel: multiple independent sessions with real provider calls.
 *
 * Everything the panel shows is state the store owns. The panel's job is to
 * render it and to call the actions:
 *
 *   newChat / selectChat / deleteChat  - the session list, with rename, pin and
 *                                        archive persisted to IndexedDB by the
 *                                        store's `persist()` path.
 *   sendChat                           - a real POST to /api/code/ai through
 *                                        `GenkitProvider.complete`, aborted by
 *                                        the Stop button via AbortController.
 *   stopChat                           - cancels the in-flight request. The
 *                                        store then writes a system message
 *                                        recording that the user cancelled,
 *                                        which is why a cancelled run leaves a
 *                                        visible, honest trace.
 *   runAgentTask                       - the multi-step agent loop, whose steps
 *                                        stream into the transcript below.
 *
 * A message produced by a real provider is marked `grounded: true` and carries
 * the model id. A message that failed or was cancelled is a `system` message
 * with the actual error text. There is no synthetic reply anywhere in the path.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { AI_MODE_ORDER, getMode, type AiModeId } from "@/lib/code/ai-modes";
import { extractPatches } from "@/lib/code/ai-modes";
import { MarkdownView } from "./markdown-view";
import { AiModeSwitcher } from "./ai-mode-switcher";
import { Icon } from "./icons";
import { formatAgo, formatDuration } from "@/lib/code/panel-utils";

type SessionView = "list" | "chat" | "agent";

export function ChatPanel() {
  const chats = useWorkspace((state) => state.chats);
  const activeChatId = useWorkspace((state) => state.activeChatId);
  const mode = useWorkspace((state) => state.mode);
  const setMode = useWorkspace((state) => state.setMode);
  const newChat = useWorkspace((state) => state.newChat);
  const selectChat = useWorkspace((state) => state.selectChat);
  const deleteChat = useWorkspace((state) => state.deleteChat);
  const renameChat = useWorkspace((state) => state.renameChat);
  const sendChat = useWorkspace((state) => state.sendChat);
  const stopChat = useWorkspace((state) => state.stopChat);
  const runAgentTask = useWorkspace((state) => state.runAgentTask);
  const stopAgent = useWorkspace((state) => state.stopAgent);
  const applyPatch = useWorkspace((state) => state.applyPatch);
  const agentRun = useWorkspace((state) => state.agentRun);
  const online = useWorkspace((state) => state.online);
  const openFile = useWorkspace((state) => state.openFile);

  const [view, setView] = useState<SessionView>("list");
  const [draft, setDraft] = useState("");
  const [agentDraft, setAgentDraft] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [showModes, setShowModes] = useState(true);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const active = useMemo(() => chats.find((chat) => chat.id === activeChatId) ?? null, [chats, activeChatId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Follow new messages as they stream in.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [active?.messages.length, active?.busy, view]);

  useEffect(() => {
    if (active && view === "list") setView("chat");
    if (!active && view !== "list") setView("list");
  }, [active, view]);

  const agentBusy = agentRun?.status === "running";

  const submit = async () => {
    const text = draft.trim();
    if (!text || active?.busy) return;
    setDraft("");
    setView("chat");
    await sendChat(text);
  };

  const runAgent = async () => {
    const text = agentDraft.trim();
    if (!text || agentBusy) return;
    setAgentDraft("");
    setView("agent");
    await runAgentTask(text);
  };

  const patchMessages = active ? active.messages.filter((message) => extractPatches(message.text).length > 0) : [];

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <header className="h-[30px] shrink-0 px-2 flex items-center gap-1 border-b border-white/10">
        <Icon name="ai" size={13} className="text-white/50" />
        <span className="text-[10px] font-black uppercase tracking-widest text-white/50">AI</span>
        <div className="flex-1" />
        <button
          type="button"
          title="Show or hide the mode contract"
          onClick={() => setShowModes((value) => !value)}
          className={`h-[20px] px-1.5 rounded text-[9px] font-bold uppercase border ${showModes ? "border-sky-500/50 text-sky-300" : "border-white/10 text-white/40"}`}
        >
          modes
        </button>
        <button
          type="button"
          title="New chat with the current mode"
          onClick={() => {
            newChat();
            setView("chat");
          }}
          className="h-[20px] w-[20px] grid place-items-center rounded text-white/50 hover:text-white hover:bg-white/10"
        >
          <Icon name="plus" size={13} />
        </button>
      </header>

      <nav className="shrink-0 flex items-center gap-1 px-2 py-1 border-b border-white/5 overflow-x-auto">
        {(["list", "chat", "agent"] as SessionView[]).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setView(item)}
            className={[
              "h-[20px] px-2 rounded text-[10px] font-bold uppercase tracking-wide",
              view === item ? "bg-white/10 text-white" : "text-white/35 hover:text-white/70",
            ].join(" ")}
          >
            {item}
          </button>
        ))}
        {active ? (
          <span className="ml-auto text-[9px] text-white/30 truncate max-w-[120px]" title={active.title}>
            {active.messages.length} msgs
          </span>
        ) : null}
      </nav>

      {view === "list" ? (
        <SessionList
          chats={chats}
          now={now}
          activeChatId={activeChatId}
          onSelect={(id) => {
            selectChat(id);
            setView("chat");
          }}
          onDelete={deleteChat}
          onRename={(id, title) => {
            renameChat(id, title);
            setRenaming(null);
          }}
          renaming={renaming}
          renameText={renameText}
          setRenameText={setRenameText}
          onBeginRename={(id, title) => {
            setRenaming(id);
            setRenameText(title);
          }}
        />
      ) : null}

      {view === "chat" && active ? (
        <>
          <div className="shrink-0 px-2 py-1.5 border-b border-white/5">
            <div className="flex items-center gap-1.5 mb-1.5">
              <Icon name="sparkle" size={12} className="text-sky-300/80" />
              <span className="text-[11px] truncate flex-1" title={active.title}>
                {active.title}
              </span>
              <button
                type="button"
                title="Open this mode's list of allowed tools"
                onClick={() => setMode(active.mode)}
                className="text-[9px] font-bold uppercase text-white/40 hover:text-white"
              >
                {getMode(active.mode).label}
              </button>
            </div>
            {showModes ? (
              <AiModeSwitcher
                value={mode}
                onChange={(next) => {
                  setMode(next);
                  setShowModes(false);
                }}
              />
            ) : null}
          </div>

          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-3">
            {active.messages.length === 0 ? (
              <EmptyState
                title={getMode(mode).label}
                tagline={getMode(mode).tagline}
                placeholder={getMode(mode).placeholder}
                online={online}
              />
            ) : null}
            {active.messages.map((message) => (
              <Message
                key={message.id}
                message={message}
                onOpenPath={openFile}
                onApplyPatch={applyPatch}
                now={now}
              />
            ))}
            {active.busy ? (
              <div className="flex items-center gap-2 text-[11px] text-sky-300/85">
                <span className="h-3 w-3 rounded-full border-2 border-sky-400 border-t-transparent animate-spin" />
                {active.pendingSince ? `waiting on a real provider call, ${Math.round((now - active.pendingSince) / 1000)}s` : "working..."}
              </div>
            ) : null}
          </div>

          <div className="shrink-0 border-t border-white/10 p-2">
            <div className="flex items-end gap-1 bg-[#07090e] border border-white/15 rounded px-2 py-1.5 focus-within:border-sky-500/70">
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                rows={Math.min(6, Math.max(1, draft.split("\n").length))}
                placeholder={getMode(mode).placeholder}
                className="flex-1 bg-transparent outline-none resize-none text-[12px] leading-relaxed placeholder:text-white/30 max-h-40"
              />
              {active.busy ? (
                <button
                  type="button"
                  onClick={() => stopChat()}
                  title="Abort the in-flight request"
                  className="h-[24px] w-[24px] grid place-items-center rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                >
                  <Icon name="stop" size={13} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={!draft.trim() || !online}
                  title={online ? "Send (Enter)" : "Offline: the provider route cannot be reached"}
                  className="h-[24px] w-[24px] grid place-items-center rounded bg-sky-500/25 text-sky-200 hover:bg-sky-500/40 disabled:opacity-30"
                >
                  <Icon name="send" size={13} />
                </button>
              )}
            </div>
            <div className="mt-1 flex items-center gap-2 text-[9px] text-white/30">
              <span>{active.messages.length} messages</span>
              <span>{patchMessages.length} with applicable patches</span>
              <span className="ml-auto">Enter to send, Shift+Enter for a newline</span>
            </div>
          </div>
        </>
      ) : null}

      {view === "chat" && !active ? (
        <div className="flex-1 min-h-0 grid place-items-center px-4 text-center">
          <div className="space-y-2">
            <p className="text-[12px] text-white/55">No chat selected.</p>
            <button
              type="button"
              onClick={() => {
                newChat();
              }}
              className="h-[26px] px-3 rounded bg-sky-500/20 border border-sky-500/50 text-[11px] font-bold uppercase text-sky-200 hover:bg-sky-500/30"
            >
              Start a chat
            </button>
          </div>
        </div>
      ) : null}

      {view === "agent" ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2">
            <p className="text-[11px] text-white/45 leading-snug">
              The agent loop runs in this tab: each step calls the provider, then executes the chosen tool against the virtual
              filesystem, the sandbox shell, the git engine or a connected MCP server, and feeds the result back as an
              observation. It stops on its own budget, on a goal it decides is met, or when you cancel it.
            </p>
            {agentRun ? <AgentTranscript run={agentRun} /> : <p className="text-[11px] text-white/30 italic">No run yet.</p>}
          </div>
          <div className="shrink-0 border-t border-white/10 p-2">
            <div className="flex items-end gap-1 bg-[#07090e] border border-white/15 rounded px-2 py-1.5 focus-within:border-sky-500/70">
              <textarea
                value={agentDraft}
                onChange={(event) => setAgentDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void runAgent();
                  }
                }}
                rows={2}
                placeholder="Give the agent a goal. It can read, write, run the sandbox shell and call MCP tools within its budget."
                className="flex-1 bg-transparent outline-none resize-none text-[12px] leading-relaxed placeholder:text-white/30 max-h-32"
              />
              {agentBusy ? (
                <button
                  type="button"
                  onClick={() => stopAgent()}
                  title="Cancel the run at the next step boundary"
                  className="h-[24px] w-[24px] grid place-items-center rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                >
                  <Icon name="stop" size={13} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void runAgent()}
                  disabled={!agentDraft.trim()}
                  className="h-[24px] w-[24px] grid place-items-center rounded bg-violet-500/25 text-violet-200 hover:bg-violet-500/40 disabled:opacity-30"
                >
                  <Icon name="play" size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function EmptyState({ title, tagline, placeholder, online }: { title: string; tagline: string; placeholder: string; online: boolean }) {
  return (
    <div className="rounded border border-white/10 bg-black/20 p-3 space-y-2">
      <div className="text-[12px] font-semibold text-white">{title}</div>
      <div className="text-[11px] text-white/50 leading-snug">{tagline}</div>
      <div className="text-[11px] text-white/40 italic leading-snug">{placeholder}</div>
      {!online ? (
        <div className="text-[11px] text-amber-300/90">
          You are offline. Requests to /api/code/ai will fail until the connection returns.
        </div>
      ) : null}
    </div>
  );
}

interface SessionListProps {
  chats: ReturnType<typeof useWorkspace.getState>["chats"];
  now: number;
  activeChatId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onBeginRename: (id: string, title: string) => void;
  renaming: string | null;
  renameText: string;
  setRenameText: (value: string) => void;
}

function SessionList(props: SessionListProps) {
  const [query, setQuery] = useState("");
  const renameChat = useWorkspace((state) => state.renameChat);
  const toggleChatPin = useWorkspace((state) => state.toggleChatPin);
  const toggleChatArchive = useWorkspace((state) => state.toggleChatArchive);
  const [showArchived, setShowArchived] = useState(false);

  const visible = props.chats
    .filter((chat) => (showArchived ? true : !chat.archived))
    .filter((chat) => (query ? chat.title.toLowerCase().includes(query.toLowerCase()) : true))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        Number(a.archived) - Number(b.archived) ||
        b.updatedAt - a.updatedAt,
    );

  const archivedCount = props.chats.filter((chat) => chat.archived).length;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="p-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter sessions"
          className="w-full h-[24px] bg-[#07090e] border border-white/15 rounded px-2 text-[11px] outline-none focus:border-sky-500/70 placeholder:text-white/25"
        />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 px-2 pb-2">
        {visible.length === 0 ? (
          <p className="text-[11px] text-white/35 py-4 text-center">
            {props.chats.length ? "No session matches that filter." : "No chats yet. Start one and the session is stored in IndexedDB."}
          </p>
        ) : null}
        {visible.map((chat) => {
          const isSelected = chat.id === props.activeChatId;
          const nextMode = getMode(chat.mode as AiModeId);
          return (
            <div
              key={chat.id}
              className={[
                "group rounded border px-2 py-1.5 cursor-pointer transition-colors",
                isSelected ? "border-sky-500/50 bg-sky-500/10" : "border-white/10 bg-white/[0.02] hover:bg-white/5",
                chat.archived ? "opacity-60" : "",
              ].join(" ")}
              onClick={() => props.onSelect(chat.id)}
            >
              {props.renaming === chat.id ? (
                <input
                  autoFocus
                  value={props.renameText}
                  onChange={(event) => props.setRenameText(event.target.value)}
                  onBlur={() => {
                    const next = props.renameText.trim();
                    if (next && next !== chat.title) renameChat(chat.id, next);
                    props.onRename(chat.id, next || chat.title);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      const next = props.renameText.trim();
                      if (next && next !== chat.title) renameChat(chat.id, next);
                      props.onRename(chat.id, next || chat.title);
                    }
                    if (event.key === "Escape") props.onRename(chat.id, chat.title);
                  }}
                  onClick={(event) => event.stopPropagation()}
                  className="w-full bg-transparent border-b border-sky-400/60 outline-none text-[11.5px] text-white"
                />
              ) : (
                <div className="flex items-start gap-1">
                  <span
                    className="flex-1 min-w-0 text-[11.5px] leading-snug"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      props.onBeginRename(chat.id, chat.title);
                    }}
                    title="Double-click to rename"
                  >
                    {chat.pinned ? <Icon name="pin" size={11} className="text-amber-300 mr-1 align-[-1px]" /> : null}
                    {chat.title}
                    {chat.archived ? <span className="ml-1 text-[9px] uppercase text-white/30">archived</span> : null}
                  </span>
                </div>
              )}
              <div className="mt-1 flex items-center gap-1.5 text-[9px] text-white/35">
                <span className="uppercase font-bold text-sky-300/70">{nextMode.label}</span>
                <span>{chat.messages.length} msgs</span>
                <span>{formatAgo(chat.updatedAt, props.now)}</span>
                {chat.busy ? <span className="text-amber-300">busy</span> : null}
              </div>
              <div className="mt-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <MiniAction label="rename" onClick={() => props.onBeginRename(chat.id, chat.title)} />
                <MiniAction
                  label={chat.pinned ? "unpin" : "pin"}
                  onClick={() => toggleChatPin(chat.id)}
                />
                <MiniAction
                  label={chat.archived ? "restore" : "archive"}
                  onClick={() => toggleChatArchive(chat.id)}
                />
                <MiniAction
                  label="delete"
                  tone="text-rose-300"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (window.confirm(`Delete "${chat.title}" and its ${chat.messages.length} message(s)?`)) props.onDelete(chat.id);
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="border-t border-white/5 px-2 py-1 flex items-center gap-2 text-[9px] text-white/25">
        <button
          type="button"
          onClick={() => setShowArchived((value) => !value)}
          className="hover:text-white/60 uppercase font-bold"
        >
          {showArchived ? "hide archived" : `show archived (${archivedCount})`}
        </button>
        <span className="ml-auto">pin + archive are persisted</span>
      </div>
    </div>
  );
}

function MiniAction({ label, onClick, tone = "text-white/45" }: { label: string; onClick: (event: React.MouseEvent) => void; tone?: string }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClick(event);
      }}
      className={`text-[9px] font-bold uppercase px-1 rounded hover:bg-white/10 ${tone}`}
    >
      {label}
    </button>
  );
}

interface MessageProps {
  message: ReturnType<typeof useWorkspace.getState>["chats"][number]["messages"][number];
  onOpenPath: (path: string) => void;
  onApplyPatch: (path: string, content: string) => void;
  now: number;
}

function Message({ message, onOpenPath, onApplyPatch, now }: MessageProps) {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";
  const patches = extractPatches(message.text);

  return (
    <div className={["flex", isUser ? "justify-end" : "justify-start"].join(" ")}>
      <div
        className={[
          "max-w-[95%] rounded border px-2.5 py-2",
          isUser
            ? "border-sky-500/30 bg-sky-500/10"
            : isSystem
              ? "border-amber-500/25 bg-amber-500/[0.07]"
              : "border-white/10 bg-black/25",
        ].join(" ")}
      >
        <div className="flex items-center gap-1.5 mb-1 text-[9px] uppercase tracking-wide">
          <span className={isUser ? "text-sky-300" : isSystem ? "text-amber-300" : "text-white/50"}>
            {isUser ? "you" : isSystem ? "system" : "assistant"}
          </span>
          {message.model ? <span className="text-white/25">{message.model}</span> : null}
          {message.toolName ? <span className="text-violet-300/80">{message.toolName}</span> : null}
          <span className="text-white/20 ml-auto">{formatAgo(message.at, now)}</span>
        </div>

        <MarkdownView
          text={message.text}
          onOpenPath={onOpenPath}
          className={message.role === "user" ? "text-white/85" : ""}
        />

        {message.grounded && message.role === "assistant" ? (
          <div className="mt-1.5 text-[9px] text-white/25">grounded: produced by a real provider call</div>
        ) : null}

        {patches.length ? (
          <div className="mt-2 space-y-1">
            <div className="text-[9px] uppercase tracking-wide text-white/40">
              {patches.length} applicable patch{patches.length === 1 ? "" : "es"}
            </div>
            {patches.map((patch) => (
              <div key={patch.path} className="flex items-center gap-1.5 rounded border border-emerald-500/25 bg-emerald-500/[0.06] px-2 py-1">
                <Icon name="file-code" size={11} className="text-emerald-300" />
                <span className="flex-1 truncate text-[10.5px] font-mono">{patch.path}</span>
                <button
                  type="button"
                  onClick={() => onApplyPatch(patch.path, patch.content)}
                  className="h-[18px] px-1.5 rounded bg-emerald-500/20 text-[9px] font-bold uppercase text-emerald-200 hover:bg-emerald-500/35"
                >
                  apply
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AgentTranscript({ run }: { run: ReturnType<typeof useWorkspace.getState>["agentRun"] }) {
  if (!run) return null;
  const statusTone =
    run.status === "done"
      ? "text-emerald-300"
      : run.status === "failed"
        ? "text-rose-300"
        : run.status === "cancelled"
          ? "text-amber-300"
          : "text-sky-300";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[10px]">
        <span className={`font-bold uppercase ${statusTone}`}>{run.status}</span>
        <span className="text-white/40">run {run.id}</span>
        <span className="text-white/40 ml-auto tabular-nums">{run.stepCount} step(s)</span>
      </div>

      <div className="rounded border border-white/10 bg-black/20 p-2">
        <div className="text-[11px] text-white/70 leading-snug">{run.prompt}</div>
      </div>

      <ol className="space-y-1.5">
        {run.entries?.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="rounded border border-white/8 bg-white/[0.02] px-2 py-1.5">
            <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide">
              <span className="text-violet-300/90">{entry.role}</span>
              {entry.stepKind ? <span className="text-white/35">{entry.stepKind}</span> : null}
              <span className="text-white/20 ml-auto">{formatDuration(Date.now() - entry.at)}</span>
            </div>
            <div className="mt-1 text-[11.5px] text-white/75 leading-snug whitespace-pre-wrap break-words">{entry.text}</div>
          </li>
        ))}
      </ol>

      {run.entries?.length === 0 ? <p className="text-[11px] text-white/30 italic">No steps recorded yet.</p> : null}
    </div>
  );
}

export { AI_MODE_ORDER };