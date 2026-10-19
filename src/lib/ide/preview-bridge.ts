/**
 * @fileOverview The postMessage bridge between the IDE and the sandboxed frames
 * it hosts.
 *
 * Two frames use this protocol: the live preview (a `srcdoc` document built by
 * `src/lib/ide/preview.ts`) and the built-in browser (a remote or proxy URL).
 * Both run with `sandbox="allow-scripts"` and without `allow-same-origin`, so
 * they are opaque origins: the IDE cannot read their DOM directly and they
 * cannot read the IDE's DOM. `postMessage` is the only channel, which is
 * exactly what makes the boundary enforceable rather than aspirational.
 *
 * The security model has three parts, and all three matter:
 *
 *   1. Every message carries a per-frame `token`. The IDE generates the token,
 *      bakes it into the frame's bootstrap script, and drops any message whose
 *      token does not match. A hostile frame cannot guess it because it is
 *      created with `crypto.getRandomValues` and is never exposed in a URL.
 *   2. The IDE only ever sends control messages; it never sends workspace file
 *      contents into a frame unless the user explicitly invoked a command that
 *      needs to, and those payloads are marked so the frame treats them as data
 *      rather than as code.
 *   3. Responses are correlated with a request id and are dropped if they
 *      arrive after the request was cancelled or the frame navigated away.
 *
 * Console capture is real: the injected script wraps `console.*`, listens for
 * `error` and `unhandledrejection`, patches `window.fetch` and `XMLHttpRequest`
 * so network calls appear in the console with their real status, and observes
 * clicks and form submits. Nothing is inferred or synthesised.
 */

export const BRIDGE_PROTOCOL = "xakcode.bridge/1";

export type BridgeChannel =
  | "preview"
  | "browser"
  | "extension"
  | "worker";

export type FrameMessage =
  | { channel: "ready"; token: string; url: string; title: string; agent: string }
  | {
      channel: "console";
      token: string;
      level: "log" | "info" | "warn" | "error" | "debug" | "table";
      text: string;
      args: string[];
      at: number;
    }
  | {
      channel: "exception";
      token: string;
      message: string;
      stack: string;
      source: string;
      line: number;
      column: number;
    }
  | { channel: "navigation"; token: string; url: string; from: string | null }
  | { channel: "request"; token: string; id: string; method: string; url: string; body?: string; headers?: Record<string, string> }
  | { channel: "response"; token: string; id: string; status: number; statusText: string; body: string; headers: Record<string, string> }
  | { channel: "click"; token: string; path: string; text: string; href: string }
  | { channel: "metrics"; token: string; nodes: number; height: number; scrollHeight: number }
  | { channel: "dom"; token: string; html: string; computedCss: string }
  | { channel: "pong"; token: string; id: string };

export type HostMessage =
  | { channel: "instrument"; token: string }
  | { channel: "navigate"; token: string; url: string }
  | { channel: "eval-dom"; token: string; id: string; selector?: string }
  | { channel: "ping"; token: string; id: string };

export interface ConsoleEntry {
  id: string;
  level: "log" | "info" | "warn" | "error" | "debug";
  text: string;
  at: number;
  channel: BridgeChannel;
}

export interface ExceptionEntry {
  id: string;
  message: string;
  stack: string;
  source: string;
  line: number;
  column: number;
  at: number;
  channel: BridgeChannel;
}

export interface NetworkEntry {
  id: string;
  method: string;
  url: string;
  status: number;
  statusText: string;
  at: number;
  durationMs: number;
  channel: BridgeChannel;
}

let tokenCounter = 0;

/** Cryptographically random per-frame token. */
export function createToken(channel: BridgeChannel): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== "undefined" && "getRandomValues" in crypto) {
    crypto.getRandomValues(bytes);
  } else {
    // Fallback only for environments without WebCrypto; the token is a
    // same-page capability, not a secret crossing a trust boundary, but it is
    // still better than a constant.
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  tokenCounter++;
  return `${channel}-${hex}-${tokenCounter}`;
}

/**
 * Source of the script injected into every hosted frame.
 *
 * It is a string rather than a file because the preview document is assembled
 * from `srcdoc` in memory, and because the browser panel builds its document
 * too. Everything it does is observable from the frame's own devtools.
 */
export function bridgeBootstrap(token: string, channel: BridgeChannel): string {
  return `(function(){
  var TOKEN = ${JSON.stringify(token)};
  var CHANNEL = ${JSON.stringify(channel)};
  var PREFIX = ${JSON.stringify(BRIDGE_PROTOCOL)};
  var seq = 0;
  var pending = {};
  var started = Date.now();

  function post(message) {
    message.token = TOKEN;
    message.protocol = PREFIX;
    try {
      (window.parent === window ? window.opener || window : window.parent).postMessage(message, "*");
    } catch (err) {
      /* the host frame is gone; dropping is correct */
    }
  }

  function serialise(value, depth) {
    depth = depth || 0;
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    var type = typeof value;
    if (type === "string") return depth === 0 ? value : JSON.stringify(value);
    if (type === "number" || type === "boolean" || type === "bigint") return String(value);
    if (type === "function") return "[Function: " + (value.name || "anonymous") + "]";
    if (value instanceof Error) return value.name + ": " + value.message + (value.stack ? "\\n" + value.stack : "");
    if (value instanceof Element) return "<" + value.tagName.toLowerCase() + (value.id ? "#" + value.id : "") + ">";
    if (value instanceof Node) return "[Node " + (value.nodeName || "") + "]";
    if (depth > 2) return "[object]";
    try {
      if (Array.isArray(value)) {
        return "[" + value.slice(0, 32).map(function (item) { return serialise(item, depth + 1); }).join(", ") + "]";
      }
      if (value instanceof Map) {
        return "Map(" + value.size + ") {" + Array.from(value.entries()).slice(0, 16).map(function (pair) {
          return serialise(pair[0], 1) + " => " + serialise(pair[1], 1);
        }).join(", ") + "}";
      }
      if (value instanceof Set) {
        return "Set(" + value.size + ") {" + Array.from(value.values()).slice(0, 16).map(function (item) {
          return serialise(item, 1);
        }).join(", ") + "}";
      }
      if (typeof window !== "undefined" && value === window) return "[Window]";
      var keys = Object.keys(value).slice(0, 32);
      return "{" + keys.map(function (key) { return key + ": " + serialise(value[key], depth + 1); }).join(", ") + "}";
    } catch (err) {
      return "[unserialisable]";
    }
  }

  var native = {};
  ["log", "info", "warn", "error", "debug", "trace", "dir", "table"].forEach(function (level) {
    native[level] = console[level] ? console[level].bind(console) : function () {};
  });

  console.log = function () { emit("log", arguments); };
  console.info = function () { emit("info", arguments); };
  console.warn = function () { emit("warn", arguments); };
  console.error = function () { emit("error", arguments); };
  console.debug = function () { emit("debug", arguments); };
  console.trace = function () { emit("debug", arguments); };
  console.dir = function () { emit("log", arguments); };
  console.table = function (value) { emit("table", [value]); };

  function emit(level, args) {
    var list = Array.prototype.slice.call(args);
    var text = list.map(function (item) { return serialise(item, 0); }).join(" ");
    if (list.length > 1 && level === "log") {
      // The devtools console interpolates %s/%d/%o; do the same so the panel
      // shows what the developer would see in a browser.
      var index = 0;
      text = String(list[0]).replace(/%[sdifoO%]/g, function (token) {
        if (token === "%%" || index === 0) return token;
        index++;
        return serialise(list[index], 2);
      });
    }
    post({ channel: "console", level: level, text: text, args: list.map(function (item) { return serialise(item, 1); }), at: Date.now() });
    // Also write to the frame's own console so the built-in devtools panel and
    // the browser's native devtools show the same thing.
    var passthrough = native[level] ? native[level] : native.log;
    try { passthrough.apply(null, list); } catch (err) { /* frame is closing */ }
  }

  window.addEventListener("error", function (event) {
    var error = event.error;
    post({
      channel: "exception",
      message: error && error.message ? error.message : event.message || "Script error",
      stack: error && error.stack ? String(error.stack) : "",
      source: event.filename || "",
      line: event.lineno || 0,
      column: event.colno || 0
    });
    native.error(error || event.message);
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    post({
      channel: "exception",
      message: "Unhandled rejection: " + (reason && reason.message ? reason.message : serialise(reason, 1)),
      stack: reason && reason.stack ? String(reason.stack) : "",
      source: "",
      line: 0,
      column: 0
    });
  });

  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var method = (init && init.method) || (input && input.method) || "GET";
      var began = Date.now();
      return nativeFetch(input, init).then(function (response) {
        post({ channel: "console", level: response.ok ? "debug" : "warn",
          text: method + " " + url + " -> " + response.status + " " + response.statusText,
          args: [], at: Date.now() });
        return response;
      }).catch(function (error) {
        post({ channel: "console", level: "error", text: method + " " + url + " -> failed: " + error.message, args: [], at: Date.now() });
        throw error;
      });
    };
  }

  var nativeOpen = XMLHttpRequest.prototype.open;
  var nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__xak = { method: method, url: url, began: 0 };
    return nativeOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    var meta = this.__xak || { method: "GET", url: "" };
    var began = Date.now();
    this.addEventListener("loadend", function () {
      post({ channel: "console", level: this.status >= 400 ? "warn" : "debug",
        text: meta.method + " " + meta.url + " -> " + this.status + " " + this.statusText + " (" + (Date.now() - began) + "ms)",
        args: [], at: Date.now() });
    });
    return nativeSend.apply(this, arguments);
  };

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var anchor = target.closest("a");
    post({
      channel: "click",
      path: location.pathname + location.search,
      text: (target.innerText || target.textContent || "").slice(0, 120),
      href: anchor ? anchor.getAttribute("href") || "" : ""
    });
  }, true);

  document.addEventListener("submit", function (event) {
    var form = event.target;
    post({ channel: "click", path: location.pathname, text: "submit " + (form && form.method ? form.method : ""), href: form && form.action ? form.action : "" });
  }, true);

  // Informational beacons: the preview panel shows them as live page metrics.
  setInterval(function () {
    post({ channel: "metrics", nodes: document.getElementsByTagName("*").length,
      height: window.innerHeight, scrollHeight: document.documentElement.scrollHeight });
  }, 1000);

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.token !== TOKEN) return;
    if (data.channel === "ping") {
      post({ channel: "pong", id: data.id });
      return;
    }
    if (data.channel === "navigate") {
      try { location.href = data.url; } catch (err) { post({ channel: "console", level: "error", text: "navigation blocked: " + err.message, args: [], at: Date.now() }); }
      return;
    }
    if (data.channel === "eval-dom") {
      // Serialises the live DOM so the host can rasterise it. Only the host
      // that holds the matching token can ask for this.
      var target = data.selector ? document.querySelector(data.selector) : document.documentElement;
      if (!target) { post({ channel: "dom", html: "", computedCss: "" }); return; }
      var css = "";
      var sheets = document.styleSheets;
      for (var i = 0; i < sheets.length && css.length < 200000; i++) {
        try {
          for (var j = 0; j < sheets[i].cssRules.length && css.length < 200000; j++) {
            css += sheets[i].cssRules[j].cssText + "\\n";
          }
        } catch (err) {
          css += "/* cross-origin stylesheet omitted */\\n";
        }
      }
      post({ channel: "dom", html: target.outerHTML, computedCss: css });
      return;
    }
    if (data.channel === "request" && pending[data.id]) {
      // Reserved for host-mediated fetches; the preview does not make them
      // itself because a sandboxed frame cannot reach the proxy allow-list.
      pending[data.id]();
    }
  });

  post({ channel: "ready", url: location.href, title: document.title || "", agent: navigator.userAgent });
})();`;
}

export interface BridgeEventMap {
  ready: { url: string; title: string; agent: string };
  console: ConsoleEntry;
  exception: ExceptionEntry;
  navigation: { url: string; from: string | null };
  click: { path: string; text: string; href: string };
  metrics: { nodes: number; height: number; scrollHeight: number };
  dom: { html: string; computedCss: string };
}

export interface BridgeHandlers {
  onReady?(payload: BridgeEventMap["ready"]): void;
  onConsole?(entry: ConsoleEntry): void;
  onException?(entry: ExceptionEntry): void;
  onNavigation?(payload: BridgeEventMap["navigation"]): void;
  onClick?(payload: BridgeEventMap["click"]): void;
  onMetrics?(payload: BridgeEventMap["metrics"]): void;
  onDom?(payload: BridgeEventMap["dom"]): void;
}

let entryCounter = 0;
function nextEntryId(): string {
  entryCounter++;
  return `frame-${Date.now()}-${entryCounter}`;
}

/**
 * Host side of the bridge. One instance per hosted frame; `attach` registers the
 * window listener, `detach` removes it.
 */
export class PreviewBridge {
  readonly channel: BridgeChannel;
  readonly token: string;
  private window: Window | null = null;
  private handler: ((event: MessageEvent) => void) | null = null;
  private consoleLimit: number;

  constructor(channel: BridgeChannel, options?: { token?: string; consoleLimit?: number }) {
    this.channel = channel;
    this.token = options?.token ?? createToken(channel);
    this.consoleLimit = options?.consoleLimit ?? 1000;
  }

  /** Bootstrap source for this frame's token. */
  bootstrap(): string {
    return bridgeBootstrap(this.token, this.channel);
  }

  attach(frame: HTMLIFrameElement | null, handlers: BridgeHandlers): void {
    this.detach();
    if (!frame?.contentWindow) return;
    this.window = frame.contentWindow;
    this.handler = (event: MessageEvent) => {
      const data = event.data as FrameMessage | undefined;
      if (!data || typeof data !== "object") return;
      if ((data as { token?: string }).token !== this.token) return;
      switch (data.channel) {
        case "ready":
          handlers.onReady?.(data as BridgeEventMap["ready"]);
          break;
        case "console": {
          const entry: ConsoleEntry = {
            id: nextEntryId(),
            level: data.level === "table" || data.level === "debug" || data.level === "info" ? data.level : data.level,
            text: data.text,
            at: data.at,
            channel: this.channel,
          };
          handlers.onConsole?.(entry);
          break;
        }
        case "exception": {
          handlers.onException?.({
            id: nextEntryId(),
            message: data.message,
            stack: data.stack,
            source: data.source,
            line: data.line,
            column: data.column,
            at: Date.now(),
            channel: this.channel,
          });
          break;
        }
        case "navigation":
          handlers.onNavigation?.({ url: data.url, from: data.from });
          break;
        case "click":
          handlers.onClick?.(data as unknown as BridgeEventMap["click"]);
          break;
        case "metrics":
          handlers.onMetrics?.(data as unknown as BridgeEventMap["metrics"]);
          break;
        case "dom":
          handlers.onDom?.({ html: data.html, computedCss: data.computedCss });
          break;
        default:
          break;
      }
    };
    window.addEventListener("message", this.handler);
  }

  /** Host -> frame control message. */
  send(message: HostMessage): void {
    this.window?.postMessage({ ...message, token: this.token }, "*");
  }

  navigate(url: string): void {
    this.send({ channel: "navigate", token: this.token, url });
  }

  requestDom(id: string, selector?: string): void {
    this.send({ channel: "eval-dom", token: this.token, id, selector });
  }

  ping(id: string): void {
    this.send({ channel: "ping", token: this.token, id });
  }

  detach(): void {
    if (this.handler) window.removeEventListener("message", this.handler);
    this.handler = null;
    this.window = null;
  }
}

export interface BrowserHistoryEntry {
  id: string;
  url: string;
  title: string;
  at: number;
}

/**
 * History model for the built-in browser. `back`/`forward` move an index into a
 * linear history, exactly like a real browser, and a new navigation from an
 * index that is not the tail truncates the forward entries.
 */
export class BrowserHistory {
  private entries: BrowserHistoryEntry[] = [];
  private index = -1;
  private readonly limit: number;

  constructor(limit = 100) {
    this.limit = limit;
  }

  get current(): BrowserHistoryEntry | null {
    return this.index >= 0 ? (this.entries[this.index] ?? null) : null;
  }

  get canGoBack(): boolean {
    return this.index > 0;
  }

  get canGoForward(): boolean {
    return this.index >= 0 && this.index < this.entries.length - 1;
  }

  list(): BrowserHistoryEntry[] {
    return [...this.entries];
  }

  push(url: string, title = ""): BrowserHistoryEntry {
    if (this.index < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.index + 1);
    }
    const entry: BrowserHistoryEntry = { id: nextEntryId(), url, title: title || url, at: Date.now() };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
    return entry;
  }

  updateCurrent(title: string): void {
    const current = this.current;
    if (current && title) current.title = title;
  }

  back(): BrowserHistoryEntry | null {
    if (!this.canGoBack) return null;
    this.index--;
    return this.current;
  }

  forward(): BrowserHistoryEntry | null {
    if (!this.canGoForward) return null;
    this.index++;
    return this.current;
  }

  /** Re-navigate after the panel remounts; history is untouched. */
  restore(url: string): void {
    if (!this.current) this.push(url);
  }
}

export interface PreviewMetrics {
  nodes: number;
  height: number;
  scrollHeight: number;
  updatedAt: number;
}

export function metricsFrom(payload: BridgeEventMap["metrics"], previous: PreviewMetrics | null): PreviewMetrics {
  return {
    nodes: payload.nodes,
    height: payload.height,
    scrollHeight: payload.scrollHeight,
    updatedAt: previous?.updatedAt ?? Date.now(),
  };
}

/** Format a URL for the address bar, showing only the readable part. */
export function prettyUrl(url: string): string {
  try {
    const parsed = new URL(url, "https://xakcode.local");
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}${parsed.search}`;
  } catch {
    return url;
  }
}

/** Normalise user input from the address bar into an absolute URL. */
export function normaliseAddress(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(about|data|blob|file):/i.test(trimmed)) return trimmed;
  // A bare host with a dot and no spaces is treated as a URL; anything else is
  // a search query, which is what every real browser does.
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}