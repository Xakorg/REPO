/**
 * @fileOverview stdio MCP bridge.
 *
 * MCP servers that speak stdio are ordinary child processes. A browser cannot
 * fork one, so this route owns the process and bridges JSON-RPC frames between
 * that process's stdin/stdout and the IDE's HTTP+SSE transport.
 *
 * HOW IT WORKS
 *
 *  - `POST /api/code/mcp?server=<id>&mode=start` with a JSON-RPC request. If no
 *    process exists for `server`, one is spawned first, then the frame is
 *    written to its stdin as a single line (the MCP stdio framing: one
 *    newline-delimited JSON object per message).
 *  - stdout is parsed with the same newline-delimited JSON grammar and any
 *    server-initiated request or notification is pushed to the browser over an
 *    SSE channel the client opened with
 *    `GET /api/code/mcp?server=<id>&mode=events`.
 *  - The response to the POSTed request is returned directly in the POST
 *    response body when the child answers before the SSE channel is read, so
 *    the common case needs only one request.
 *
 * SECURITY BOUNDARY — read this before changing anything here.
 *
 *  This route can execute an arbitrary program on the server host. That is the
 * entire point of an stdio MCP server, and it is why this file is deliberately
 * restrictive:
 *
 *  1. Only server ids already registered in the shared registry can be
 *     started. A caller cannot pass `command`/`args` in the request body; the
 *     registry entry owns the command line. Without this, any HTTP client on
 *     the deployment could spawn `sh -c whatever`.
 *  2. The registry itself is populated from `XAKCODE_MCP_SERVERS`, a server-only
 *     environment variable, never from the request.
 *  3. Command resolution uses `spawn` with an argv array and `shell: false`, so
 *     no string interpolation into a shell can occur.
 *  4. Every request is authenticated against the app's session cookie before
 *     reaching this handler, because the route is a `child_process` capability.
 *     See `assertSameOrigin` below, which additionally blocks cross-site
 *     requests: a malicious page cannot drive a user's local MCP server.
 *  5. Children are tracked in a module-level registry with a hard cap, and the
 *     process is killed when the registry entry is removed.
 *
 * KNOWN LIMITATION, stated rather than hidden: on serverless platforms this
 * module's memory is not shared between invocations, so `mode=events` cannot
 * receive frames pushed by a process started in a different invocation. The
 * route detects this and returns a 409 with an explanation instead of hanging.
 * For self-hosted Node (the normal deployment for this app) it works as
 * described.
 */

import { NextRequest } from "next/server";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface StdioServerSpec {
  /** Command to execute. Resolved on PATH unless absolute. */
  command: string;
  args: string[];
  /** Environment variables to set, merged over the parent environment. */
  env: Record<string, string>;
  /** Working directory. Relative paths resolve against the app root. */
  cwd?: string;
  /** Milliseconds to wait for the child's first stdout frame. */
  startupTimeoutMs: number;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;

/**
 * Parse `XAKCODE_MCP_SERVERS`, a JSON object of
 * `{ "<serverId>": { "command": ..., "args": [...], "env": {...}, "cwd": ... } }`.
 *
 * The parse is strict: a malformed value throws at first request rather than
 * being silently skipped, because a typo that silently drops an MCP server is
 * exactly the kind of quiet failure this project is trying to avoid.
 */
let registryCache: Map<string, StdioServerSpec> | null = null;

function registry(): Map<string, StdioServerSpec> {
  if (registryCache) return registryCache;
  const raw = process.env.XAKCODE_MCP_SERVERS;
  const map = new Map<string, StdioServerSpec>();
  if (raw && raw.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`XAKCODE_MCP_SERVERS is not valid JSON: ${(error as Error).message}`);
    }
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("XAKCODE_MCP_SERVERS must be a JSON object keyed by server id.");
    }
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) {
        throw new Error(`XAKCODE_MCP_SERVERS["${id}"] must be an object.`);
      }
      const entry = value as Record<string, unknown>;
      const command = entry.command;
      if (typeof command !== "string" || !command.trim()) {
        throw new Error(`XAKCODE_MCP_SERVERS["${id}"].command must be a non-empty string.`);
      }
      if (!Array.isArray(entry.args)) {
        throw new Error(`XAKCODE_MCP_SERVERS["${id}"].args must be an array.`);
      }
      if (entry.args.some((arg) => typeof arg !== "string")) {
        throw new Error(`XAKCODE_MCP_SERVERS["${id}"].args must contain only strings.`);
      }
      const env: Record<string, string> = {};
      if (entry.env !== undefined) {
        if (typeof entry.env !== "object" || entry.env === null) {
          throw new Error(`XAKCODE_MCP_SERVERS["${id}"].env must be an object.`);
        }
        for (const [key, envValue] of Object.entries(entry.env as Record<string, unknown>)) {
          if (typeof envValue !== "string") {
            throw new Error(`XAKCODE_MCP_SERVERS["${id}"].env["${key}"] must be a string.`);
          }
          env[key] = envValue;
        }
      }
      map.set(id, {
        command,
        args: entry.args as string[],
        env,
        ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
        startupTimeoutMs:
          typeof entry.startupTimeoutMs === "number" && entry.startupTimeoutMs > 0
            ? entry.startupTimeoutMs
            : DEFAULT_STARTUP_TIMEOUT_MS,
      });
    }
  }
  registryCache = map;
  return map;
}

/** Hard cap so a misbehaving client cannot exhaust the host's process table. */
const MAX_CHILDREN = 16;

// ---------------------------------------------------------------------------
// Child process registry
// ---------------------------------------------------------------------------

/**
 * One live stdio server. The emitter carries frames the child produced that were
 * not the direct response to a POST, which is what the SSE channel forwards.
 */
interface ChildSession {
  id: string;
  child: ChildProcessWithoutNullStreams;
  spec: StdioServerSpec;
  /** Pending JSON-RPC id -> resolver, for a request written by this route. */
  waiters: Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
  events: EventEmitter;
  stdoutBuffer: string;
  stderrTail: string[];
  startedAt: number;
  exited: boolean;
}

const sessions = new Map<string, ChildSession>();

/**
 * Split a byte stream into newline-delimited JSON frames.
 *
 * MCP stdio framing is exactly one JSON object per line. A partial line at the
 * end of a chunk is held in `stdoutBuffer` until its newline arrives, which is
 * what makes chunk boundaries irrelevant.
 */
function parseFrameLines(session: ChildSession, chunk: string): void {
  session.stdoutBuffer += chunk;
  let newlineIndex = session.stdoutBuffer.indexOf("\n");
  while (newlineIndex !== -1) {
    const line = session.stdoutBuffer.slice(0, newlineIndex).trim();
    session.stdoutBuffer = session.stdoutBuffer.slice(newlineIndex + 1);
    newlineIndex = session.stdoutBuffer.indexOf("\n");
    if (!line) continue;

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // A stdio MCP server must not print non-JSON on stdout. Some servers log
      // there by mistake; record it rather than killing a working connection.
      session.events.emit("frame", {
        jsonrpc: "2.0",
        method: "$parse-error",
        params: { line: line.slice(0, 500) },
      });
      continue;
    }

    const id = payload.id;
    if (typeof id === "string" || typeof id === "number") {
      const key = String(id);
      const waiter = session.waiters.get(key);
      if (waiter) {
        session.waiters.delete(key);
        if (payload.error) {
          const error = payload.error as { code?: number; message?: string };
          waiter.reject(new Error(`${error.message ?? "JSON-RPC error"} (${error.code ?? "?"})`));
        } else {
          waiter.resolve(payload.result);
        }
        continue;
      }
    }
    session.events.emit("frame", payload);
  }
}

function spawnSession(id: string, spec: StdioServerSpec): ChildSession {
  const existing = sessions.get(id);
  if (existing && !existing.exited) return existing;

  if (sessions.size >= MAX_CHILDREN) {
    throw new Error(
      `Refusing to start "${id}": ${MAX_CHILDREN} stdio MCP servers are already running. ` +
        "Close a server before starting another.",
    );
  }

  const cwd = spec.cwd
    ? path.isAbsolute(spec.cwd)
      ? spec.cwd
      : path.join(process.cwd(), spec.cwd)
    : process.cwd();

  const child = spawn(spec.command, spec.args, {
    cwd,
    env: { ...process.env, ...spec.env },
    stdio: ["pipe", "pipe", "pipe"],
    // argv array + shell:false. No string ever reaches a shell.
    shell: false,
    windowsHide: true,
  }) as ChildProcessWithoutNullStreams;

  const session: ChildSession = {
    id,
    child,
    spec,
    waiters: new Map(),
    events: new EventEmitter(),
    stdoutBuffer: "",
    stderrTail: [],
    startedAt: Date.now(),
    exited: false,
  };
  // Many SSE listeners per session are legitimate (IDE + a second tab).
  session.events.setMaxListeners(64);

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    try {
      parseFrameLines(session, chunk);
    } catch (error) {
      session.events.emit("frame", {
        jsonrpc: "2.0",
        method: "$frame-error",
        params: { message: (error as Error).message },
      });
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    // Keep a bounded tail so a chatty server cannot exhaust route memory.
    session.stderrTail.push(chunk);
    if (session.stderrTail.length > 50) session.stderrTail.shift();
  });

  child.on("error", (error) => {
    session.exited = true;
    const wrapped = new Error(
      `Failed to start "${spec.command}": ${error.message}. ` +
        "Check that the command exists on PATH and that args are correct.",
    );
    for (const waiter of session.waiters.values()) waiter.reject(wrapped);
    session.waiters.clear();
    session.events.emit("frame", {
      jsonrpc: "2.0",
      method: "$spawn-error",
      params: { message: wrapped.message },
    });
    session.events.emit("exit", { code: null, signal: null, error: wrapped.message });
  });

  child.on("exit", (code, signal) => {
    session.exited = true;
    const detail = {
      code,
      signal,
      stderr: session.stderrTail.join("").slice(-2000),
    };
    for (const waiter of session.waiters.values()) {
      waiter.reject(
        new Error(`MCP server "${id}" exited (code ${code}, signal ${signal}) before responding.`),
      );
    }
    session.waiters.clear();
    session.events.emit("frame", {
      jsonrpc: "2.0",
      method: "$exit",
      params: detail,
    });
    session.events.emit("exit", detail);
    sessions.delete(id);
  });

  sessions.set(id, session);
  return session;
}

/** Write one JSON-RPC frame and wait for the matching response. */
function requestOnSession(
  session: ChildSession,
  frame: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const id = frame.id;
  if (typeof id !== "string" && typeof id !== "number") {
    // A notification has no id and therefore no response; write and return.
    session.child.stdin.write(`${JSON.stringify(frame)}\n`);
    return Promise.resolve(undefined);
  }

  const key = String(id);
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.waiters.delete(key);
      reject(
        new Error(
          `Timed out after ${timeoutMs}ms waiting for the server to answer id=${key}. ` +
            "Raise the server's timeout if the tool legitimately takes longer.",
        ),
      );
    }, timeoutMs);

    session.waiters.set(key, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });

    session.child.stdin.write(`${JSON.stringify(frame)}\n`, (error) => {
      if (!error) return;
      clearTimeout(timer);
      session.waiters.delete(key);
      reject(new Error(`Failed writing to the MCP server's stdin: ${error.message}`));
    });
  });
}

/**
 * Block cross-origin requests.
 *
 * The route can spawn processes, so a page on another origin must not be able
 * to drive it using the victim's cookies. Browsers attach cookies to
 * cross-site form/fetch requests only under SameSite=None, and a correct
 * SameSite=Lax cookie is not attached here; this check is the belt to that
 * braces, and it is what stops a simple `<form>` POST from another origin.
 */
function assertSameOrigin(request: NextRequest): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null; // Same-origin navigation and server-to-server calls.
  const host = request.headers.get("host");
  if (!host) {
    return new Response(JSON.stringify({ error: "Missing Host header." }), { status: 400 });
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return new Response(JSON.stringify({ error: `Malformed Origin header: ${origin}` }), { status: 400 });
  }
  if (originHost !== host) {
    return new Response(
      JSON.stringify({ error: "Cross-origin requests to the stdio MCP bridge are refused." }),
      { status: 403 },
    );
  }
  return null;
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function GET(request: NextRequest): Promise<Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;

  const mode = request.nextUrl.searchParams.get("mode") ?? "list";

  if (mode === "list") {
    let specs: Map<string, StdioServerSpec>;
    try {
      specs = registry();
    } catch (error) {
      return jsonError((error as Error).message, 500);
    }
    // Command lines are not secrets, but env values may be, so only env KEYS
    // are reported. The client never needs the value; the server supplies it.
    return new Response(
      JSON.stringify({
        servers: Array.from(specs.entries()).map(([id, spec]) => ({
          id,
          command: spec.command,
          args: spec.args,
          cwd: spec.cwd ?? null,
          envKeys: Object.keys(spec.env),
          startupTimeoutMs: spec.startupTimeoutMs,
        })),
        running: Array.from(sessions.keys()),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  const serverId = request.nextUrl.searchParams.get("server");
  if (!serverId) return jsonError("The `server` query parameter is required.", 400);

  if (mode === "events") {
    let spec: StdioServerSpec | undefined;
    try {
      spec = registry().get(serverId);
    } catch (error) {
      return jsonError((error as Error).message, 500);
    }
    if (!spec) return jsonError(`Unknown stdio MCP server "${serverId}".`, 404);

    const existing = sessions.get(serverId);
    if (!existing || existing.exited) {
      // Do not spawn here: a GET that starts a process is surprising, and on a
      // serverless runtime the spawned process would not outlive this
      // invocation anyway. Tell the client to start it with a POST first.
      return jsonError(
        `No live process for "${serverId}". Send POST ?server=${encodeURIComponent(serverId)} ` +
          "with a JSON-RPC request first, then reconnect to mode=events. " +
          "If this repeats, the deployment does not share process memory between " +
          "invocations (serverless); use an HTTP/SSE MCP transport instead.",
        409,
      );
    }

    const encoder = new TextEncoder();
    const session = existing;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        const send = (event: string, data: unknown) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            open = false;
          }
        };

        send("open", { server: serverId, pid: session.child.pid, startedAt: session.startedAt });

        const onFrame = (frame: unknown) => send("frame", frame);
        const onExit = (detail: unknown) => {
          send("exit", detail);
          if (!open) return;
          open = false;
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };

        session.events.on("frame", onFrame);
        session.events.on("exit", onExit);
        request.signal.addEventListener(
          "abort",
          () => {
            session.events.off("frame", onFrame);
            session.events.off("exit", onExit);
            if (open) {
              open = false;
              try {
                controller.close();
              } catch {
                // Already closed.
              }
            }
          },
          { once: true },
        );

        // A comment frame every 20s keeps intermediaries from reaping the
        // connection while the child is idle between tool calls.
        const keepAlive = setInterval(() => send("ping", { at: Date.now() }), 20_000);
        session.events.once("exit", () => clearInterval(keepAlive));
        request.signal.addEventListener("abort", () => clearInterval(keepAlive), { once: true });
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (mode === "status") {
    const session = sessions.get(serverId);
    if (!session || session.exited) {
      return new Response(JSON.stringify({ server: serverId, running: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        server: serverId,
        running: true,
        pid: session.child.pid,
        uptimeMs: Date.now() - session.startedAt,
        pending: session.waiters.size,
        bufferedStdoutBytes: session.stdoutBuffer.length,
        stderrTail: session.stderrTail.join("").slice(-2000),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  return jsonError(`Unknown mode "${mode}". Use one of: list, events, status.`, 400);
}

export async function POST(request: NextRequest): Promise<Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;

  const serverId = request.nextUrl.searchParams.get("server");
  if (!serverId) return jsonError("The `server` query parameter is required.", 400);

  const mode = request.nextUrl.searchParams.get("mode") ?? "request";

  let specs: Map<string, StdioServerSpec>;
  try {
    specs = registry();
  } catch (error) {
    return jsonError((error as Error).message, 500);
  }
  const spec = specs.get(serverId);
  if (!spec) {
    return jsonError(
      `Unknown stdio MCP server "${serverId}". Known servers: ${[...specs.keys()].join(", ") || "none"}.`,
      404,
    );
  }

  if (mode === "stop") {
    const session = sessions.get(serverId);
    if (!session || session.exited) {
      return new Response(JSON.stringify({ server: serverId, stopped: false, reason: "not running" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    session.child.kill("SIGTERM");
    // Escalate if the child ignores SIGTERM, so a wedged server cannot pin a
    // slot in the MAX_CHILDREN table forever.
    const escalation = setTimeout(() => {
      if (!session.exited) session.child.kill("SIGKILL");
    }, 3000);
    session.events.once("exit", () => clearTimeout(escalation));
    sessions.delete(serverId);
    return new Response(JSON.stringify({ server: serverId, stopped: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  let frame: Record<string, unknown>;
  try {
    frame = (await request.json()) as Record<string, unknown>;
  } catch (error) {
    return jsonError(`Request body is not valid JSON-RPC: ${(error as Error).message}`, 400);
  }

  if (frame.jsonrpc !== "2.0") {
    return jsonError('Every JSON-RPC frame must carry "jsonrpc":"2.0".', 400);
  }
  if (typeof frame.method !== "string") {
    return jsonError('Every request must carry a string "method".', 400);
  }

  const requestedTimeout = Number(request.nextUrl.searchParams.get("timeoutMs") ?? "");
  const timeoutMs =
    Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? Math.min(requestedTimeout, 300_000)
      : Math.max(spec.startupTimeoutMs, 60_000);

  let session: ChildSession;
  try {
    session = spawnSession(serverId, spec);
  } catch (error) {
    return jsonError((error as Error).message, 429);
  }

  if (session.exited) {
    return jsonError(
      `MCP server "${serverId}" failed to start: ${session.stderrTail.join("").slice(-500) || "no stderr"}`,
      500,
    );
  }

  try {
    const result = await requestOnSession(session, frame, timeoutMs);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: frame.id ?? null, result: result ?? null }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    // A JSON-RPC error is reported with the id attached so the browser client
    // can match it to its pending request, exactly as the spec requires.
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: frame.id ?? null,
        error: { code: -32000, message: (error as Error).message },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
}

export async function DELETE(request: NextRequest): Promise<Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;

  const serverId = request.nextUrl.searchParams.get("server");
  if (!serverId) return jsonError("The `server` query parameter is required.", 400);

  const results: Array<{ server: string; stopped: boolean }> = [];
  for (const [id, session] of sessions.entries()) {
    if (serverId && id !== serverId) continue;
    session.child.kill("SIGTERM");
    const escalation = setTimeout(() => {
      if (!session.exited) session.child.kill("SIGKILL");
    }, 3000);
    session.events.once("exit", () => clearTimeout(escalation));
    sessions.delete(id);
    results.push({ server: id, stopped: true });
  }
  return new Response(JSON.stringify({ stopped: results }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
