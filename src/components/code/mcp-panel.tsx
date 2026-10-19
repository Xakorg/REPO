"use client";

/**
 * MCP panel: configure servers, watch the real handshake, inspect discovered
 * tools.
 *
 * The state shown here is the state of `McpClient` in `src/lib/ide/mcp-client.ts`,
 * which speaks JSON-RPC 2.0 over three transports:
 *
 *   proxy  - stdio. The client POSTs JSON-RPC frames to
 *            `/api/code/mcp`, and that route spawns the real command with
 *            `child_process.spawn`, writes frames to its stdin and reads frames
 *            from its stdout. This is the transport that runs a real MCP server
 *            process on the server host.
 *   http   - streamable HTTP: POST a JSON-RPC frame, read a JSON response (or an
 *            SSE stream when the server answers with `text/event-stream`).
 *   sse    - the legacy two-endpoint transport: GET the SSE stream, read the
 *            `endpoint` event, then POST messages to that URL.
 *
 * The panel performs the real `initialize`, then `tools/list`, `resources/list`
 * and `prompts/list`, and shows the server's own name, version and capabilities
 * as they came back. A server that fails to answer is reported with its actual
 * error text, not a placeholder.
 */

import { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { parseMcpConfig, type McpServerConfig, type McpTransport } from "@/lib/ide/mcp-client";
import { fuzzyRank } from "@/lib/ide/fuzzy";
import { Icon } from "./icons";
import { formatDuration } from "@/lib/code/panel-utils";

const TRANSPORTS: Array<{ id: McpTransport; label: string; blurb: string }> = [
  {
    id: "proxy",
    label: "stdio via proxy",
    blurb:
      "Spawns a real child process on the server host. JSON-RPC frames go to its stdin and come back on stdout through /api/code/mcp.",
  },
  { id: "http", label: "Streamable HTTP", blurb: "POSTs JSON-RPC frames to a URL and reads JSON or an SSE response." },
  { id: "sse", label: "HTTP + SSE", blurb: "Legacy transport: a GET SSE stream announces the POST endpoint for messages." },
];

const STATUS_TONE: Record<string, string> = {
  disconnected: "text-white/45",
  connecting: "text-amber-300",
  ready: "text-emerald-300",
  error: "text-rose-300",
  disabled: "text-white/30",
};

function defaultConfig(transport: McpTransport): McpServerConfig {
  const base: McpServerConfig = {
    id: `server-${Date.now().toString(36)}`,
    name: "new server",
    transport,
    enabled: true,
    timeoutMs: 20_000,
    authHeader: "none",
  };
  if (transport === "proxy") {
    return { ...base, name: "filesystem", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "."] };
  }
  return { ...base, name: "remote server", url: "https://example.invalid/mcp" };
}

export function McpPanel() {
  const mcp = useWorkspace((state) => state.mcp);
  const servers = useWorkspace((state) => state.mcpServers);
  const states = useWorkspace((state) => state.mcpStates);
  const tools = useWorkspace((state) => state.mcpTools);
  const addMcpServer = useWorkspace((state) => state.addMcpServer);
  const removeMcpServer = useWorkspace((state) => state.removeMcpServer);
  const updateMcpServer = useWorkspace((state) => state.updateMcpServer);
  const connectAllMcp = useWorkspace((state) => state.connectAllMcp);
  const disconnectAllMcp = useWorkspace((state) => state.disconnectAllMcp);
  const pushOutput = useWorkspace((state) => state.pushOutput);

  const [draft, setDraft] = useState<McpServerConfig>(() => defaultConfig("proxy"));
  const [configText, setConfigText] = useState("");
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => {
    const map = new Map<string, (typeof states)[number]>();
    for (const state of states) map.set(state.config.id, state);
    return map;
  }, [states]);

  const visibleTools = useMemo(() => {
    if (!filter.trim()) return tools;
    return fuzzyRank(filter.trim(), tools, (tool) => `${tool.serverId}.${tool.name}`).map((hit) => hit.item);
  }, [tools, filter]);

  const connected = states.filter((state) => state.status === "ready").length;

  useEffect(() => {
    if (states.length) return;
    if (!servers.length) return;
    void connectAllMcp();
    // Only on the first render where a server exists but no state was reported.
  }, [states.length, servers.length, connectAllMcp]);

  const registerDraft = async () => {
    setBusy(true);
    try {
      await addMcpServer(draft);
      pushOutput("mcp", "success", `Registered ${draft.name} over ${draft.transport}.`);
    } catch (error) {
      pushOutput("mcp", "error", `${draft.name}: ${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const importConfig = async () => {
    try {
      const raw: unknown = JSON.parse(configText);
      const parsed = parseMcpConfig(raw);
      if (!parsed.length) {
        pushOutput("mcp", "warn", "That configuration contained no server definitions.");
        return;
      }
      for (const config of parsed) await addMcpServer(config);
      pushOutput("mcp", "success", `Imported ${parsed.length} server(s).`);
      setConfigText("");
    } catch (error) {
      pushOutput("mcp", "error", `Config import failed: ${(error as Error).message}`);
    }
  };

  const patchDraft = (next: Partial<McpServerConfig>) => setDraft((current) => ({ ...current, ...next }));

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <header className="h-[30px] px-3 flex items-center gap-2 border-b border-white/10 shrink-0">
        <Icon name="mcp" size={13} className="text-white/50" />
        <h2 className="text-[10px] font-black uppercase tracking-widest text-white/50">Model Context Protocol</h2>
        <span className="ml-auto text-[10px] text-white/35 tabular-nums">
          {connected}/{states.length || servers.length} ready / {tools.length} tools
        </span>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="px-3 py-2 border-b border-white/5">
          <div className="flex items-center gap-1 mb-2">
            <button
              type="button"
              onClick={() => void connectAllMcp()}
              className="h-[22px] px-2 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-bold uppercase text-emerald-200 hover:bg-emerald-500/25"
            >
              Connect all
            </button>
            <button
              type="button"
              onClick={() => void disconnectAllMcp()}
              className="h-[22px] px-2 rounded bg-white/5 border border-white/10 text-[10px] font-bold uppercase hover:bg-white/15"
            >
              Disconnect
            </button>
          </div>
          <textarea
            value={configText}
            onChange={(event) => setConfigText(event.target.value)}
            rows={4}
            placeholder={'Paste mcpServers JSON, for example:\n{"mcpServers":{"docs":{"url":"https://host/mcp"}}}'.replace(/\\n/g, "\n")}
            className="w-full bg-[#07090e] border border-white/15 rounded px-2 py-1 text-[10px] font-mono outline-none focus:border-sky-500/70 resize-y placeholder:text-white/25"
          />
          <button
            type="button"
            onClick={() => void importConfig()}
            disabled={!configText.trim()}
            className="mt-1 w-full h-[24px] rounded border border-white/15 bg-white/5 text-[10px] font-bold uppercase hover:bg-sky-500/20 disabled:opacity-35"
          >
            Import configuration
          </button>
        </div>

        {states.length === 0 ? (
          <div className="px-3 py-4 text-[11px] text-white/35 space-y-2">
            <p className="text-white/55 font-semibold">No servers configured.</p>
            <p>
              Add one below. A stdio server runs as a real process on the Next.js host through the MCP route; an HTTP server is
              contacted directly from the route as well, so bearer tokens never reach the browser.
            </p>
          </div>
        ) : null}

        {states.map((state) => {
          const config = state.config;
          const isOpen = expanded === config.id;
          return (
            <section key={config.id} className="border-b border-white/5">
              <div className="flex items-center gap-1.5 px-2 h-[26px] hover:bg-white/5 group">
                <button type="button" onClick={() => setExpanded(isOpen ? null : config.id)} className="flex items-center gap-1.5 flex-1 min-w-0 text-left">
                  <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={11} className="text-white/40" />
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      state.status === "ready"
                        ? "bg-emerald-400"
                        : state.status === "connecting"
                          ? "bg-amber-400 animate-pulse"
                          : state.status === "error"
                            ? "bg-rose-400"
                            : "bg-white/25"
                    }`}
                  />
                  <span className="text-[11px] truncate">{config.name}</span>
                  <span className="text-[9px] uppercase text-white/30 shrink-0">{config.transport}</span>
                  <span className={`text-[9px] uppercase shrink-0 ${STATUS_TONE[state.status]}`}>{state.status}</span>
                </button>
                <button
                  type="button"
                  title={config.enabled ? "Disable this server" : "Enable this server"}
                  onClick={() => void updateMcpServer(config.id, { enabled: !config.enabled })}
                  className="opacity-0 group-hover:opacity-100 text-[9px] font-bold uppercase text-white/50 hover:text-white shrink-0"
                >
                  {config.enabled ? "off" : "on"}
                </button>
                <button
                  type="button"
                  title="Remove this server"
                  onClick={() => void removeMcpServer(config.id)}
                  className="opacity-0 group-hover:opacity-100 text-rose-300/80 hover:text-rose-300 shrink-0"
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>

              {isOpen ? (
                <div className="px-3 pb-2 space-y-1.5 text-[10px]">
                  <Row label="protocol" value={state.protocolVersion ?? "-"} />
                  <Row label="server" value={state.serverInfo ? `${state.serverInfo.name} ${state.serverInfo.version}` : "-"} />
                  <Row label="capabilities" value={state.capabilities.length ? state.capabilities.join(", ") : "-"} />
                  <Row label="session" value={state.sessionId ? `${state.sessionId.slice(0, 12)}...` : "-"} />
                  <Row label="initialize" value={state.latencyMs === null ? "-" : formatDuration(state.latencyMs)} />
                  <Row
                    label="target"
                    value={config.transport === "proxy" ? [config.command, ...(config.args ?? [])].filter(Boolean).join(" ") : (config.url ?? "-")}
                  />
                  {state.error ? (
                    <div className="text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded px-2 py-1 font-mono break-words">
                      {state.error}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          );
        })}

        <div className="px-3 py-2 border-b border-white/5">
          <h3 className="text-[10px] font-black uppercase tracking-widest text-white/45 mb-1.5">Add a server</h3>
          <div className="flex gap-1 mb-1.5">
            {TRANSPORTS.map((transport) => (
              <button
                key={transport.id}
                type="button"
                title={transport.blurb}
                onClick={() => setDraft(defaultConfig(transport.id))}
                className={[
                  "flex-1 h-[24px] rounded border text-[9px] font-bold uppercase leading-tight px-1",
                  draft.transport === transport.id
                    ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                    : "border-white/10 bg-white/5 text-white/45 hover:text-white/80",
                ].join(" ")}
              >
                {transport.label}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-white/30 mb-1.5 leading-snug">{TRANSPORTS.find((t) => t.id === draft.transport)?.blurb}</p>

          <input
            value={draft.name}
            onChange={(event) => patchDraft({ name: event.target.value })}
            placeholder="display name"
            className="w-full h-[24px] mb-1 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] outline-none focus:border-sky-500/70"
          />

          {draft.transport === "proxy" ? (
            <>
              <input
                value={draft.command ?? ""}
                onChange={(event) => patchDraft({ command: event.target.value })}
                placeholder="command, e.g. npx or uvx"
                className="w-full h-[24px] mb-1 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
              />
              <input
                value={(draft.args ?? []).join(" ")}
                onChange={(event) => patchDraft({ args: event.target.value.split(/\s+/).filter(Boolean) })}
                placeholder="arguments, space separated"
                className="w-full h-[24px] mb-1 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
              />
            </>
          ) : (
            <input
              value={draft.url ?? ""}
              onChange={(event) => patchDraft({ url: event.target.value })}
              placeholder="https://host/mcp"
              className="w-full h-[24px] mb-1 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] font-mono outline-none focus:border-sky-500/70"
            />
          )}

          <input
            value={draft.authToken ?? ""}
            onChange={(event) => patchDraft({ authToken: event.target.value })}
            placeholder="auth token (optional, sent from the server route only)"
            type="password"
            className="w-full h-[24px] mb-1.5 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] outline-none focus:border-sky-500/70"
          />

          <button
            type="button"
            onClick={() => void registerDraft()}
            disabled={busy || (draft.transport === "proxy" ? !draft.command : !draft.url)}
            className="w-full h-[26px] rounded bg-sky-500/20 border border-sky-500/50 text-[10px] font-bold uppercase text-sky-200 hover:bg-sky-500/30 disabled:opacity-35"
          >
            {busy ? "connecting..." : "Register and handshake"}
          </button>
        </div>

        <div className="px-3 py-2">
          <div className="flex items-center gap-1.5 mb-1.5">
            <h3 className="text-[10px] font-black uppercase tracking-widest text-white/45">Discovered tools</h3>
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="filter"
              className="ml-auto w-[80px] h-[20px] bg-[#07090e] border border-white/15 rounded px-1.5 text-[10px] outline-none focus:border-sky-500/70"
            />
          </div>
          {visibleTools.length === 0 ? (
            <p className="text-[10px] text-white/30 italic">
              No tools yet. A server only reports tools after a successful initialize plus tools/list.
            </p>
          ) : (
            <ul className="space-y-1">
              {visibleTools.map((tool) => (
                <li key={`${tool.serverId}.${tool.name}`} className="text-[10px]">
                  <div className="flex items-baseline gap-1.5">
                    <Icon name="plug" size={10} className="text-white/35 shrink-0" />
                    <span className="font-mono text-sky-300/90 truncate">{tool.qualifiedName ?? `${tool.serverId}.${tool.name}`}</span>
                  </div>
                  {tool.description ? <p className="text-white/35 pl-4 leading-snug">{tool.description}</p> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[10px] text-white/25 leading-snug">
            Discovered tools are added to the agent's tool policy automatically, so an agent run can call them through the real
            MCP route.
          </p>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <span className="text-white/30 w-[70px] shrink-0 uppercase tracking-wide">{label}</span>
      <span className="text-white/70 font-mono break-all">{value}</span>
    </div>
  );
}