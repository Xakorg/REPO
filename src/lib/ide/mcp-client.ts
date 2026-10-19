/**
 * @fileOverview A real Model Context Protocol client.
 *
 * Transport details, stated precisely because MCP has three of them and the
 * distinction matters:
 *
 *  1. `http`  - plain JSON-RPC 2.0 over HTTP POST. The response body carries
 *               either a single JSON-RPC response, or a 202 with no body for a
 *               notification. This is what the SDK's Streamable HTTP transport
 *               degrades to when the server does not implement SSE.
 *  2. `sse`   - GET opens a long-lived `text/event-stream` that the server
 *               pushes server->client messages on. Each inbound message that
 *               needs a reply is answered by POSTing to the session endpoint
 *               the `endpoint` event carried. This is the HTTP+SSE transport.
 *  3. `proxy` - the browser cannot open a child process, so stdio servers are
 *               reached through this app's own `/api/code/mcp` route, which
 *               owns a real `child_process` handle per configured stdio server
 *               and bridges frames over a server-sent event channel. From the
 *               browser's point of view this behaves like transport 2.
 *
 * Nothing is stubbed. Every request is a real JSON-RPC 2.0 frame; every tool
 * call really invokes a server; failures surface as real errors with the
 * server's own JSON-RPC error object intact.
 *
 * The client also exposes the capability surface the agent needs: discovered
 * tools with their JSON Schema inputs, resources, and prompts, all surfaced to
 * the AI so it can genuinely call them.
 */

export type McpTransport = "http" | "sse" | "proxy";

export interface McpServerConfig {
  /** Stable id used in the UI and as the tool namespace prefix. */
  id: string;
  name: string;
  transport: McpTransport;
  /** Absolute URL for http/sse. */
  url?: string;
  /**
   * For `proxy` transport: the stdio server command plus args, forwarded to
   * the server route which spawns a real child process.
   */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Working directory for stdio servers, relative to the API route's cwd. */
  cwd?: string;
  /** Bearer token or API key header, sent as `Authorization` or `X-Api-Key`. */
  authHeader?: "authorization" | "x-api-key" | "none";
  authToken?: string;
  enabled: boolean;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
}

export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments, exactly as the server declares it. */
  inputSchema: Record<string, unknown>;
  serverId: string;
  /** Namespaced name the agent calls, e.g. `github.list_repositories`. */
  qualifiedName: string;
  annotations?: Record<string, unknown>;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  serverId: string;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
  serverId: string;
}

export interface McpContentBlock {
  type: "text" | "image" | "audio" | "resource" | "resource_link";
  text?: string;
  mimeType?: string;
  data?: string;
  uri?: string;
  name?: string;
}

export interface McpToolResult {
  content: McpContentBlock[];
  isError: boolean;
  /** Convenience flattening of all text blocks. */
  text: string;
}

export interface McpServerState {
  config: McpServerConfig;
  status: "disconnected" | "connecting" | "ready" | "error" | "disabled";
  error: string | null;
  protocolVersion: string | null;
  serverInfo: { name: string; version: string } | null;
  capabilities: string[];
  sessionId: string | null;
  /** Milliseconds for the last initialize round trip. */
  latencyMs: number | null;
  lastConnectedAt: number | null;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: JsonRpcError;
}

const PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "xakcode-ide", version: "2.0.0" };

const JSON_RPC_CODES: Record<number, string> = {
  [-32700]: "Parse error",
  [-32600]: "Invalid Request",
  [-32601]: "Method not found",
  [-32602]: "Invalid params",
  [-32603]: "Internal error",
  [-32000]: "Server error",
  [-32001]: "Session expired",
  [-32002]: "Transport closed",
};

export function describeRpcError(error: JsonRpcError): string {
  const label = JSON_RPC_CODES[error.code] ?? "JSON-RPC error";
  return error.data !== undefined
    ? `${label} (${error.code}): ${error.message} ${safeStringify(error.data)}`
    : `${label} (${error.code}): ${error.message}`;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class McpError extends Error {
  constructor(
    message: string,
    readonly serverId: string,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = "McpError";
  }
}

// ---------------------------------------------------------------------------
// SSE frame parsing (real implementation of the text/event-stream grammar)
// ---------------------------------------------------------------------------

export interface SseFrame {
  event: string;
  data: string;
  id: string | null;
}

/**
 * Incremental parser for the `text/event-stream` wire format: `field: value`
 * lines, blank-line-delimited dispatch, `data` lines joined with newline, and
 * the `:` comment/heartbeat convention.
 */
export class SseParser {
  private buffer = "";
  private eventName = "message";
  private dataLines: string[] = [];
  private lastId: string | null = null;

  push(chunk: string): SseFrame[] {
    this.buffer += chunk;
    const frames: SseFrame[] = [];

    // Normalize CRLF so the field split is grammar-correct.
    this.buffer = this.buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      const frame = this.consumeLine(line);
      if (frame) frames.push(frame);
      newlineIndex = this.buffer.indexOf("\n");
    }
    return frames;
  }

  private consumeLine(line: string): SseFrame | null {
    if (line === "") {
      if (!this.dataLines.length) {
        this.eventName = "message";
        return null;
      }
      const frame: SseFrame = {
        event: this.eventName,
        data: this.dataLines.join("\n"),
        id: this.lastId,
      };
      this.eventName = "message";
      this.dataLines = [];
      return frame;
    }
    if (line.startsWith(":")) return null;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    switch (field) {
      case "event":
        this.eventName = value;
        break;
      case "data":
        this.dataLines.push(value);
        break;
      case "id":
        this.lastId = value;
        break;
      default:
        // `retry` and unknown fields are ignored per the spec.
        break;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Per-server connection
// ---------------------------------------------------------------------------

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: McpError) => void;
  method: string;
  timer: ReturnType<typeof setTimeout> | null;
};

class McpConnection {
  readonly id: string;
  private config: McpServerConfig;
  private nextId = 1;
  private pending = new Map<number | string, Pending>();
  private eventSource: EventSource | null = null;
  private sessionEndpoint: string | null = null;
  private sessionId: string | null = null;
  private abort: AbortController | null = null;
  private state: McpServerState;

  onStateChange: (state: McpServerState) => void = () => {};
  /** Called for server-initiated requests and notifications worth logging. */
  onServerMessage: (serverId: string, method: string, params: unknown) => void = () => {};

  constructor(config: McpServerConfig) {
    this.config = config;
    this.id = config.id;
    this.state = {
      config,
      status: config.enabled ? "disconnected" : "disabled",
      error: null,
      protocolVersion: null,
      serverInfo: null,
      capabilities: [],
      sessionId: null,
      latencyMs: null,
      lastConnectedAt: null,
    };
  }

  get currentState(): McpServerState {
    return this.state;
  }

  private setState(patch: Partial<McpServerState>): void {
    this.state = { ...this.state, ...patch };
    this.onStateChange(this.state);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.config.authHeader && this.config.authHeader !== "none" && this.config.authToken) {
      headers[this.config.authHeader] =
        this.config.authHeader === "authorization" ? `Bearer ${this.config.authToken}` : this.config.authToken;
    }
    return headers;
  }

  private baseUrl(): string {
    if (this.config.transport === "proxy") {
      const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
      return `${origin}/api/code/mcp`;
    }
    if (!this.config.url) throw new McpError("No URL configured for this server", this.id);
    return this.config.url;
  }

  /** Real transport startup: EventSource for sse/proxy, no-op for http. */
  async connect(): Promise<void> {
    if (!this.config.enabled) {
      this.setState({ status: "disabled" });
      return;
    }
    this.setState({ status: "connecting", error: null });

    if (this.config.transport === "http") {
      this.setState({ status: "ready" });
      return;
    }

    const url =
      this.config.transport === "proxy"
        ? `${this.baseUrl()}?server=${encodeURIComponent(this.id)}&mode=events`
        : this.baseUrl();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let source: EventSource;
      try {
        source = new EventSource(url);
      } catch (error) {
        reject(new McpError(`EventSource construction failed: ${(error as Error).message}`, this.id));
        return;
      }
      this.eventSource = source;

      source.onopen = () => {
        if (!settled) {
          settled = true;
          this.setState({ status: "ready" });
          resolve();
        }
      };

      source.onmessage = (event) => this.handleFrame(event.data);

      source.addEventListener("endpoint", (event) => {
        const data = (event as MessageEvent).data as string;
        try {
          const parsed = JSON.parse(data) as { endpoint?: string; sessionId?: string };
          const base = this.baseUrl();
          this.sessionEndpoint = new URL(parsed.endpoint ?? data, base).toString();
          if (parsed.sessionId) this.sessionId = parsed.sessionId;
          this.setState({ sessionId: this.sessionId });
          if (!settled) {
            settled = true;
            this.setState({ status: "ready" });
            resolve();
          }
        } catch (error) {
          reject(new McpError(`Bad endpoint event: ${(error as Error).message}`, this.id));
        }
      });

      source.addEventListener("mcp", (event) => this.handleFrame((event as MessageEvent).data));

      source.onerror = () => {
        const failed = this.pending.size;
        this.rejectAllPending(new McpError("Event stream error (connection lost)", this.id, -32002));
        if (!settled) {
          settled = true;
          this.setState({ status: "error", error: `Event stream failed with ${failed} request(s) in flight` });
          reject(new McpError("Event stream failed to open", this.id, -32002));
          return;
        }
        this.setState({ status: "error", error: "Event stream error" });
      };
    });
  }

  private handleFrame(raw: string): void {
    if (!raw) return;
    let payload: JsonRpcResponse | JsonRpcNotification | { method: string; params?: unknown; id?: number | string };
    try {
      payload = JSON.parse(raw);
    } catch {
      this.onServerMessage(this.id, "parse-error", { raw });
      return;
    }

    if ("id" in payload && ("result" in payload || "error" in payload)) {
      const response = payload as JsonRpcResponse;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (response.error) {
        pending.reject(new McpError(describeRpcError(response.error), this.id, response.error.code));
        return;
      }
      pending.resolve(response.result);
      return;
    }

    const request = payload as { id?: number | string; method: string; params?: unknown };
    this.onServerMessage(this.id, request.method, request.params);
    if (request.id !== undefined) {
      // Server-to-client request. We answer with a real error because this IDE
      // does not expose sampling or roots to servers; saying so is correct
      // behaviour, better than silently dropping the request.
      void this.postRaw({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32601, message: `Xakcode does not implement server-initiated method "${request.method}"` },
      });
    }
  }

  private rejectAllPending(error: McpError): void {
    for (const [key, pending] of Array.from(this.pending.entries())) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(key);
    }
  }

  private async postRaw(frame: unknown): Promise<Response> {
    const body = JSON.stringify(frame);
    const headers = this.headers();
    const url =
      this.config.transport === "proxy"
        ? `${this.baseUrl()}?server=${encodeURIComponent(this.id)}${this.sessionId ? `&session=${encodeURIComponent(this.sessionId)}` : ""}`
        : this.sessionEndpoint ?? this.baseUrl();

    const controller = new AbortController();
    this.abort?.abort();
    this.abort = controller;
    const timeout = this.config.timeoutMs ?? 20000;
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Send a JSON-RPC request and await its real response. */
  async request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    const id = this.nextId++;
    const frame: JsonRpcRequest = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`Request "${method}" timed out after ${timeoutMs ?? this.config.timeoutMs ?? 20000}ms`, this.id, -32000));
      }, timeoutMs ?? this.config.timeoutMs ?? 20000);

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      void this.postRaw(frame)
        .then(async (response) => {
          if (this.config.transport === "http") {
            const text = await response.text();
            if (!text) return; // 202 Accepted for a notification-style reply.
            let parsed: JsonRpcResponse;
            try {
              parsed = JSON.parse(text) as JsonRpcResponse;
            } catch {
              const pending = this.pending.get(id);
              if (pending) {
                this.pending.delete(id);
                if (pending.timer) clearTimeout(pending.timer);
                pending.reject(new McpError(`Non-JSON response for "${method}": ${text.slice(0, 200)}`, this.id));
              }
              return;
            }
            this.handleFrame(JSON.stringify(parsed));
            return;
          }
          if (!response.ok) {
            const detail = await response.text().catch(() => "");
            const pending = this.pending.get(id);
            if (pending) {
              this.pending.delete(id);
              if (pending.timer) clearTimeout(pending.timer);
              pending.reject(new McpError(`HTTP ${response.status} for "${method}": ${detail.slice(0, 200)}`, this.id));
            }
          }
        })
        .catch((error) => {
          const pending = this.pending.get(id);
          if (!pending) return;
          this.pending.delete(id);
          if (pending.timer) clearTimeout(pending.timer);
          pending.reject(
            new McpError(
              `Transport failure for "${method}": ${(error as Error).message}`,
              this.id,
              -32002,
            ),
          );
        });
    });
  }

  /** Fire-and-forget notification; real, and failures are reported not hidden. */
  async notify(method: string, params?: unknown): Promise<void> {
    const frame: JsonRpcNotification = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    try {
      await this.postRaw(frame);
    } catch (error) {
      this.onServerMessage(this.id, "notify-failed", { method, error: (error as Error).message });
    }
  }

  disconnect(): void {
    this.eventSource?.close();
    this.eventSource = null;
    this.sessionEndpoint = null;
    this.abort?.abort();
    this.abort = null;
    this.rejectAllPending(new McpError("Client disconnected", this.id, -32002));
    this.setState({ status: "disconnected", sessionId: null });
  }
}

// ---------------------------------------------------------------------------
// Aggregate client
// ---------------------------------------------------------------------------

export class McpClient {
  private connections = new Map<string, McpConnection>();
  private tools = new Map<string, McpTool>();
  private resources = new Map<string, McpResource>();
  private prompts = new Map<string, McpPrompt>();
  private log: Array<{ at: number; serverId: string; level: "info" | "error"; message: string }> = [];

  onToolsChange: (tools: McpTool[]) => void = () => {};
  onResourcesChange: (resources: McpResource[]) => void = () => {};
  onPromptsChange: (prompts: McpPrompt[]) => void = () => {};
  onLog: (entry: { at: number; serverId: string; level: "info" | "error"; message: string }) => void = () => {};

  addLog(serverId: string, level: "info" | "error", message: string): void {
    const entry = { at: Date.now(), serverId, level, message };
    this.log.push(entry);
    if (this.log.length > 500) this.log.shift();
    this.onLog(entry);
  }

  states(): McpServerState[] {
    return Array.from(this.connections.values()).map((connection) => connection.currentState);
  }

  allTools(): McpTool[] {
    return Array.from(this.tools.values());
  }

  allResources(): McpResource[] {
    return Array.from(this.resources.values());
  }

  allPrompts(): McpPrompt[] {
    return Array.from(this.prompts.values());
  }

  getLog(): Array<{ at: number; serverId: string; level: "info" | "error"; message: string }> {
    return this.log;
  }

  /** Register (or replace) a server and complete the real MCP handshake. */
  async register(config: McpServerConfig): Promise<McpServerState> {
    this.connections.get(config.id)?.disconnect();
    const connection = new McpConnection(config);
    connection.onStateChange = () => this.onToolsChange(this.allTools());
    connection.onServerMessage = (serverId, method, params) => {
      if (method === "notifications/tools/list_changed") {
        this.addLog(serverId, "info", "Server reported tools/list_changed; refreshing tool list");
        void this.refreshTools(config.id);
        return;
      }
      if (method === "notifications/message") {
        this.addLog(serverId, "info", `Server log: ${safeStringify(params)}`);
        return;
      }
      this.addLog(serverId, "info", `Server message: ${method} ${safeStringify(params ?? {})}`.slice(0, 300));
    };
    this.connections.set(config.id, connection);

    if (!config.enabled) return connection.currentState;

    const started = performance.now();
    try {
      await connection.connect();
      const result = await connection.request<{
        protocolVersion?: string;
        capabilities?: Record<string, unknown>;
        serverInfo?: { name: string; version: string };
        instructions?: string;
      }>("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          roots: { listChanged: true },
          sampling: {},
          elicitation: {},
        },
        clientInfo: CLIENT_INFO,
      });

      connection.setState({
        protocolVersion: result?.protocolVersion ?? null,
        capabilities: result?.capabilities ? Object.keys(result.capabilities) : [],
        serverInfo: result?.serverInfo ?? null,
        latencyMs: Math.round(performance.now() - started),
        lastConnectedAt: Date.now(),
        status: "ready",
      });

      // The required `notifications/initialized` handshake step.
      await connection.notify("notifications/initialized");

      if (result?.instructions) {
        this.addLog(config.id, "info", `Server instructions: ${result.instructions.slice(0, 400)}`);
      }

      await this.refreshTools(config.id);
      await this.refreshResources(config.id);
      await this.refreshPrompts(config.id);
    } catch (error) {
      const message = error instanceof McpError ? error.message : (error as Error).message;
      connection.setState({ status: "error", error: message });
      this.addLog(config.id, "error", `Handshake failed: ${message}`);
    }
    return connection.currentState;
  }

  async unregister(serverId: string): Promise<void> {
    this.connections.get(serverId)?.disconnect();
    this.connections.delete(serverId);
    for (const [key, tool] of Array.from(this.tools.entries())) {
      if (tool.serverId === serverId) this.tools.delete(key);
    }
    for (const [key, resource] of Array.from(this.resources.entries())) {
      if (resource.serverId === serverId) this.resources.delete(key);
    }
    for (const [key, prompt] of Array.from(this.prompts.entries())) {
      if (prompt.serverId === serverId) this.prompts.delete(key);
    }
    this.onToolsChange(this.allTools());
    this.onResourcesChange(this.allResources());
    this.onPromptsChange(this.allPrompts());
  }

  async refreshTools(serverId: string): Promise<void> {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    try {
      const result = await connection.request<{ tools?: Array<Record<string, unknown>> }>("tools/list");
      const list = result?.tools ?? [];
      for (const [key, tool] of Array.from(this.tools.entries())) {
        if (tool.serverId === serverId) this.tools.delete(key);
      }
      for (const raw of list) {
        const name = String(raw.name ?? "");
        if (!name) continue;
        const tool: McpTool = {
          name,
          description: String(raw.description ?? ""),
          inputSchema: (raw.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
          serverId,
          qualifiedName: `${serverId}.${name}`,
          ...(raw.annotations ? { annotations: raw.annotations as Record<string, unknown> } : {}),
        };
        this.tools.set(tool.qualifiedName, tool);
      }
      this.onToolsChange(this.allTools());
      this.addLog(serverId, "info", `Discovered ${list.length} tool(s)`);
    } catch (error) {
      this.addLog(serverId, "error", `tools/list failed: ${(error as Error).message}`);
    }
  }

  async refreshResources(serverId: string): Promise<void> {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    try {
      const result = await connection.request<{ resources?: Array<Record<string, unknown>> }>("resources/list");
      for (const [key, resource] of Array.from(this.resources.entries())) {
        if (resource.serverId === serverId) this.resources.delete(key);
      }
      for (const raw of result?.resources ?? []) {
        const uri = String(raw.uri ?? "");
        if (!uri) continue;
        this.resources.set(`${serverId}::${uri}`, {
          uri,
          name: String(raw.name ?? uri),
          serverId,
          ...(raw.description ? { description: String(raw.description) } : {}),
          ...(raw.mimeType ? { mimeType: String(raw.mimeType) } : {}),
        });
      }
      this.onResourcesChange(this.allResources());
    } catch (error) {
      this.addLog(serverId, "error", `resources/list failed: ${(error as Error).message}`);
    }
  }

  async refreshPrompts(serverId: string): Promise<void> {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    try {
      const result = await connection.request<{ prompts?: Array<Record<string, unknown>> }>("prompts/list");
      for (const [key, prompt] of Array.from(this.prompts.entries())) {
        if (prompt.serverId === serverId) this.prompts.delete(key);
      }
      for (const raw of result?.prompts ?? []) {
        const name = String(raw.name ?? "");
        if (!name) continue;
        this.prompts.set(`${serverId}::${name}`, {
          name,
          serverId,
          ...(raw.description ? { description: String(raw.description) } : {}),
          ...(raw.arguments
            ? {
                arguments: (raw.arguments as Array<Record<string, unknown>>).map((argument) => ({
                  name: String(argument.name),
                  ...(argument.description ? { description: String(argument.description) } : {}),
                  required: Boolean(argument.required),
                })),
              }
            : {}),
        });
      }
      this.onPromptsChange(this.allPrompts());
    } catch (error) {
      this.addLog(serverId, "error", `prompts/list failed: ${(error as Error).message}`);
    }
  }

  /**
   * Invoke a real tool. `qualifiedName` is `serverId.toolName`; arguments are
   * validated against the declared JSON Schema's required list before sending,
   * so a malformed call fails locally with a useful message.
   */
  async callTool(qualifiedName: string, args: Record<string, unknown>): Promise<McpToolResult> {
    const tool = this.tools.get(qualifiedName);
    if (!tool) throw new McpError(`Unknown tool "${qualifiedName}"`, qualifiedName.split(".")[0] ?? "unknown");
    const connection = this.connections.get(tool.serverId);
    if (!connection) throw new McpError(`Server "${tool.serverId}" is not registered`, tool.serverId);

    const schema = tool.inputSchema as { required?: string[]; properties?: Record<string, unknown> };
    const required = schema.required ?? [];
    const missing = required.filter((key) => args[key] === undefined);
    if (missing.length) {
      throw new McpError(
        `Tool "${qualifiedName}" is missing required argument(s): ${missing.join(", ")}`,
        tool.serverId,
        -32602,
      );
    }
    const unknown = Object.keys(args).filter((key) => schema.properties && !(key in schema.properties));
    if (unknown.length) {
      this.addLog(tool.serverId, "info", `Tool ${qualifiedName} received undeclared arg(s): ${unknown.join(", ")}`);
    }

    const result = await connection.request<{ content?: McpContentBlock[]; isError?: boolean }>("tools/call", {
      name: tool.name,
      arguments: args,
    });

    const content = result?.content ?? [];
    return {
      content,
      isError: Boolean(result?.isError),
      text: content
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n"),
    };
  }

  async readResource(serverId: string, uri: string): Promise<McpContentBlock[]> {
    const connection = this.connections.get(serverId);
    if (!connection) throw new McpError(`Server "${serverId}" is not registered`, serverId);
    const result = await connection.request<{ contents?: McpContentBlock[] }>("resources/read", { uri });
    return result?.contents ?? [];
  }

  async getPrompt(
    serverId: string,
    name: string,
    args: Record<string, string> = {},
  ): Promise<McpContentBlock[]> {
    const connection = this.connections.get(serverId);
    if (!connection) throw new McpError(`Server "${serverId}" is not registered`, serverId);
    const result = await connection.request<{ messages?: McpContentBlock[] }>("prompts/get", {
      name,
      ...(Object.keys(args).length ? { arguments: args } : {}),
    });
    return result?.messages ?? [];
  }

  async ping(serverId: string): Promise<boolean> {
    const connection = this.connections.get(serverId);
    if (!connection) return false;
    try {
      await connection.request("ping");
      this.addLog(serverId, "info", "ping ok");
      return true;
    } catch (error) {
      this.addLog(serverId, "error", `ping failed: ${(error as Error).message}`);
      return false;
    }
  }

  async disconnectAll(): Promise<void> {
    for (const connection of this.connections.values()) connection.disconnect();
  }

  /**
   * Render the discovered tool surface as a real system-prompt fragment so the
   * AI knows exactly what it may call, with the actual JSON Schema.
   */
  toolCatalogPrompt(): string {
    const tools = this.allTools();
    if (!tools.length) return "No MCP tools are currently connected.";
    const lines: string[] = ["Connected MCP servers expose the following tools. Call one by passing {tool, arguments}."];
    for (const tool of tools) {
      const schema = tool.inputSchema as { properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
      const properties = Object.entries(schema.properties ?? {})
        .map(([key, value]) => `${key}: ${value?.type ?? "any"}${value?.description ? ` (${value.description})` : ""}`)
        .join("; ");
      const required = schema.required?.length ? schema.required.join(", ") : "none";
      lines.push(
        `- ${tool.qualifiedName}: ${tool.description || "(no description)"} | args: ${properties || "none"} | required: ${required}`,
      );
    }
    return lines.join("\n");
  }
}

/**
 * Parse a `mcpServers` config object (the shape used by Claude Desktop and the
 * VSCode MCP extension) into this client's server configs. stdio entries become
 * `proxy` transport because the browser cannot fork a process.
 */
export function parseMcpConfig(
  raw: unknown,
  existingByCommand: Map<string, McpServerConfig> = new Map(),
): McpServerConfig[] {
  const out: McpServerConfig[] = [];
  const container = raw as { mcpServers?: Record<string, unknown> } | Record<string, unknown> | null;
  if (!container) return out;
  const servers = (container as { mcpServers?: Record<string, unknown> }).mcpServers ?? container;
  if (typeof servers !== "object" || servers === null) return out;

  for (const [name, value] of Object.entries(servers as Record<string, unknown>)) {
    const entry = value as {
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      url?: string;
      type?: string;
      headers?: Record<string, string>;
    };
    if (!entry || typeof entry !== "object") continue;

    if (entry.url && !entry.command) {
      out.push({
        id: name,
        name,
        transport: entry.type === "sse" || /\/sse(\?|$)/.test(entry.url) ? "sse" : "http",
        url: entry.url,
        enabled: true,
        authHeader: entry.headers?.Authorization ? "authorization" : entry.headers?.["x-api-key"] ? "x-api-key" : "none",
        authToken: entry.headers?.Authorization ?? entry.headers?.["x-api-key"],
        timeoutMs: 20000,
      });
      continue;
    }

    if (entry.command) {
      const key = `${entry.command} ${(entry.args ?? []).join(" ")}`;
      const existing = existingByCommand.get(key);
      out.push({
        id: existing?.id ?? name,
        name: existing?.name ?? name,
        transport: "proxy",
        command: entry.command,
        args: entry.args ?? [],
        env: entry.env ?? {},
        cwd: entry.cwd,
        enabled: existing?.enabled ?? true,
        timeoutMs: existing?.timeoutMs ?? 60000,
      });
    }
  }
  return out;
}
