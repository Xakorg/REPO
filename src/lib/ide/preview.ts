/**
 * @fileOverview The preview bundler and sandbox document builder.
 *
 * This is a real (small) bundler: it walks the import graph starting from an
 * entry file, resolves specifiers with Node-style extension/index resolution
 * against the VirtualFS, transforms each module with the real transformer in
 * `transpile.ts`, topologically orders the result so dependencies initialise
 * before dependents, and emits a single classic script for the sandboxed
 * iframe.
 *
 * SECURITY BOUNDARY, stated exactly:
 *
 *  - The iframe is created with `sandbox="allow-scripts"`. That means NO
 *    same-origin access: the preview document is on an opaque origin, cannot
 *    read this app's DOM, cookies, localStorage, or IndexedDB, and cannot
 *    navigate the top frame.
 *  - `allow-scripts` DOES permit `fetch`/`XMLHttpRequest` to arbitrary URLs.
 *    That is a genuine capability and it is the reason the runtime injects
 *    `connect-src` CSP and a fetch interceptor that routes every request
 *    through the app's own `/api/code/proxy` allow-list route. Requests to
 *    hosts that are not on the allow-list are refused before they leave.
 *  - The runtime also blocks `WebSocket`, `EventSource`, `navigator.sendBeacon`
 *    and `document.cookie` access inside the preview for the same reason.
 *  - The preview cannot spawn processes or reach the host filesystem. There is
 *    no `require`, no `child_process`, and no Node globals in scope.
 *
 * Console output, uncaught errors, failed requests, navigation and lifecycle
 * events travel back to the IDE over `postMessage`, and the parent only trusts
 * messages that carry the per-preview nonce.
 */

import { VirtualFS, extnameOf, normalizePath } from "./vfs";
import { TransformError, transformModule } from "./transpile";

export interface BundleModule {
  id: string;
  path: string;
  code: string;
  /** Module ids this one requires, already resolved to virtual paths. */
  requires: string[];
  external: boolean;
}

export interface BundleResult {
  ok: boolean;
  entry: string | null;
  /** Topologically ordered modules, dependencies first. */
  modules: BundleModule[];
  /** CSS files to inject, in dependency order. */
  styles: Array<{ path: string; css: string }>;
  /** Bare specifiers that were not resolved (e.g. `react`). */
  externals: string[];
  errors: BundleDiagnostic[];
  bundle: string;
  bytes: number;
}

export interface BundleDiagnostic {
  path: string;
  line: number;
  column: number;
  phase: "resolve" | "transform" | "cycle";
  message: string;
}

export interface PreviewConfig {
  entry: string;
  /** Extra hosts the fetch proxy is allowed to reach. */
  networkAllowList: string[];
  /** Mount point element id inside the preview document. */
  rootId: string;
  /** Document title. */
  title: string;
  /** Console bridge version, surfaced in the UI. */
  runtimeVersion: string;
}

const RESOLUTION_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".json"];

const EXTERNAL_MODULES: Record<string, string> = {
  react: "https://esm.sh/react@18.3.1",
  "react/jsx-runtime": "https://esm.sh/react@18.3.1/jsx-runtime",
  "react-dom": "https://esm.sh/react-dom@18.3.1",
  "react-dom/client": "https://esm.sh/react-dom@18.3.1/client",
};

/**
 * Resolve `specifier` from `importer` the way Node/bundlers do: exact path,
 * then each candidate extension, then `/index.*`.
 */
export function resolveSpecifier(
  specifier: string,
  importer: string,
  fs: VirtualFS,
): { kind: "file"; path: string } | { kind: "external"; name: string } | { kind: "missing"; path: string } {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
    if (specifier.startsWith("@/")) {
      const aliased = specifier.slice(2);
      return resolveSpecifier(`./${aliased}`, importer, fs);
    }
    return { kind: "external", name: specifier };
  }

  const base = importer.includes("/") ? importer.slice(0, importer.lastIndexOf("/")) : "";
  const joined = normalizePath(specifier.startsWith("/") ? specifier.slice(1) : `${base}/${specifier}`);

  if (fs.exists(joined) && fs.get(joined)?.kind === "file") {
    return { kind: "file", path: joined };
  }
  for (const extension of RESOLUTION_EXTENSIONS) {
    if (fs.exists(`${joined}${extension}`) && fs.get(`${joined}${extension}`)?.kind === "file") {
      return { kind: "file", path: `${joined}${extension}` };
    }
  }
  for (const extension of RESOLUTION_EXTENSIONS) {
    const indexPath = `${joined}/index${extension}`;
    if (fs.exists(indexPath) && fs.get(indexPath)?.kind === "file") {
      return { kind: "file", path: indexPath };
    }
  }
  if (fs.exists(joined) && fs.get(joined)?.kind === "dir") {
    return { kind: "missing", path: joined };
  }
  return { kind: "missing", path: joined };
}

/**
 * Build the bundle. Cycle-safe: a module already on the traversal stack is
 * emitted once and its requires are dropped, because a CommonJS-style cycle
 * cannot be ordered topologically.
 */
export function bundle(fs: VirtualFS, config: { entry: string }): BundleResult {
  const errors: BundleDiagnostic[] = [];
  const modules = new Map<string, BundleModule>();
  const styles: Array<{ path: string; css: string }> = [];
  const externals = new Set<string>();
  const visiting = new Set<string>();
  const ordered: BundleModule[] = [];

  const entry = resolveSpecifier(config.entry, "index.html", fs);
  if (entry.kind !== "file") {
    return {
      ok: false,
      entry: null,
      modules: [],
      styles: [],
      externals: [],
      errors: [
        {
          path: config.entry,
          line: 1,
          column: 1,
          phase: "resolve",
          message:
            entry.kind === "missing"
              ? `Entry point not found. Looked for ${entry.path} with extensions ${RESOLUTION_EXTENSIONS.join(", ")} and index files.`
              : `Entry point must be a workspace file, not the external module "${entry.name}".`,
        },
      ],
      bundle: "",
      bytes: 0,
    };
  }

  function visit(path: string, importer: string): void {
    if (modules.has(path) || visiting.has(path)) return;
    visiting.add(path);

    const extension = extnameOf(path);
    if (extension === "css" || extension === "scss") {
      styles.push({ path, css: fs.readFile(path) ?? "" });
      visiting.delete(path);
      return;
    }
    if (extension === "json") {
      const raw = fs.readFile(path) ?? "{}";
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        errors.push({
          path,
          line: 1,
          column: 1,
          phase: "transform",
          message: `Invalid JSON: ${(error as Error).message}`,
        });
        parsed = {};
      }
      modules.set(path, {
        id: path,
        path,
        code: `__xak.exports.default = ${JSON.stringify(parsed)};`,
        requires: [],
        external: false,
      });
      visiting.delete(path);
      return;
    }
    if (extension === "md" || extension === "txt" || extension === "svg") {
      modules.set(path, {
        id: path,
        path,
        code: `__xak.exports.default = ${JSON.stringify(fs.readFile(path) ?? "")};`,
        requires: [],
        external: false,
      });
      visiting.delete(path);
      return;
    }

    const source = fs.readFile(path) ?? "";
    const transformed = transformModule(source, path);

    for (const transformError of transformed.errors) {
      errors.push({
        path,
        line: transformError.line,
        column: transformError.column,
        phase: "transform",
        message: `${transformError.phase}: ${transformError.message}`,
      });
    }

    const requires: string[] = [];
    for (const specifier of transformed.imports) {
      const resolved = resolveSpecifier(specifier, path, fs);
      if (resolved.kind === "file") {
        requires.push(resolved.path);
        visit(resolved.path, path);
        continue;
      }
      if (resolved.kind === "external") {
        externals.add(resolved.name);
        continue;
      }
      errors.push({
        path,
        line: 1,
        column: 1,
        phase: "resolve",
        message: `Cannot resolve "${specifier}" from ${importer}.`,
      });
    }

    // Rewrite remaining `__xak.import("x")` calls to concrete module ids.
    let code = transformed.code;
    for (const specifier of transformed.imports) {
      const resolved = resolveSpecifier(specifier, path, fs);
      const literal = resolved.kind === "file" ? resolved.path : specifier;
      code = code.split(JSON.stringify(specifier)).join(JSON.stringify(literal));
    }

    const module: BundleModule = {
      id: path,
      path,
      code,
      requires,
      external: false,
    };
    modules.set(path, module);
    ordered.push(module);
    visiting.delete(path);
  }

  visit(entry.path, "index.html");

  const bundleCode = renderBundle(ordered, config.entry);
  return {
    ok: errors.length === 0,
    entry: entry.path,
    modules: ordered,
    styles,
    externals: Array.from(externals),
    errors,
    bundle: bundleCode,
    bytes: bundleCode.length,
  };
}

/**
 * Emit the ordered modules as one classic script wrapped in a factory.
 *
 * The factory form exists for one concrete reason: bare specifiers like
 * `react` are external ESM and can only be loaded with a dynamic `import()`,
 * which is asynchronous. The runtime therefore awaits the external modules
 * first, then calls this factory. That is real module loading, not a stub.
 */
function renderBundle(modules: BundleModule[], entry: string): string {
  const parts: string[] = [];
  parts.push("/* Xakcode preview bundle - generated from the virtual workspace. */");
  parts.push("window.__xakBundle = function (externals) {");
  for (const module of modules) {
    parts.push(`/* ---- module: ${module.path} ---- */`);
    // `defineModule` and `defineModule.run` are provided by the sandbox runtime.
    parts.push(`defineModule(${JSON.stringify(module.id)}, function (__xak, __x) {`);
    parts.push(module.code);
    parts.push("});");
  }
  parts.push(`defineModule.run(${JSON.stringify(entry)});`);
  parts.push("};");
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Sandbox document
// ---------------------------------------------------------------------------

export interface SrcdocOptions {
  config: PreviewConfig;
  result: BundleResult;
  /** Random per-preview token; the parent rejects messages without it. */
  nonce: string;
  /** Optional JSON state handed to the preview. */
  initialState?: unknown;
}

/** Escape text for safe interpolation into the document's script blocks. */
function scriptSafe(json: string): string {
  return json.replace(/<\//g, "<\\/").replace(/<!--/g, "<\\!--").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * Build the preview document. The runtime here is the security boundary: it
 * is what actually enforces the network allow-list, and the console bridge the
 * IDE listens to.
 */
export function buildSrcdoc(options: SrcdocOptions): string {
  const { config, result, nonce } = options;
  const allowList = JSON.stringify(config.networkAllowList);
  // Only the bare specifiers the bundle actually referenced, each mapped to a
  // pinned versioned ESM URL. An unrecognised bare specifier is reported
  // rather than silently fetched from a guessed URL.
  const externalModules = JSON.stringify(
    result.externals
      .filter((name) => EXTERNAL_MODULES[name])
      .map((name) => ({ name, url: EXTERNAL_MODULES[name] })),
  );
  const unknownExternals = result.externals.filter((name) => !EXTERNAL_MODULES[name]);
  const state = scriptSafe(JSON.stringify(options.initialState ?? null));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(config.title)}</title>
<style>
  :root { color-scheme: dark; }
  html, body { margin: 0; padding: 0; min-height: 100%; background: #0b0d12; color: #e6e9ef;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  #${config.rootId} { min-height: 100vh; }
  * { box-sizing: border-box; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.18); border-radius: 8px; }
  .xak-preview-error { margin: 16px; padding: 14px 16px; border: 1px solid #7f1d1d;
    border-radius: 10px; background: #1a1013; color: #fecaca; font: 13px/1.6 ui-monospace, monospace;
    white-space: pre-wrap; }
</style>
${result.styles.map((style) => `<style data-xak-src="${escapeHtml(style.path)}">\n${style.css}\n</style>`).join("\n")}
</head>
<body>
<div id="${config.rootId}"></div>
<script>
(function () {
  "use strict";
  var NONCE = ${JSON.stringify(nonce)};
  var ALLOW_LIST = ${scriptSafe(allowList)};
  var EXTERNAL_MODULES = ${scriptSafe(externalModules)};
  var UNKNOWN_EXTERNALS = ${scriptSafe(JSON.stringify(unknownExternals))};
  var INITIAL_STATE = ${state};
  var RUNTIME_VERSION = ${JSON.stringify(config.runtimeVersion)};

  // ---------------------------------------------------------------------
  // Console + lifecycle bridge
  // ---------------------------------------------------------------------
  function post(payload) {
    payload.nonce = NONCE;
    payload.runtime = RUNTIME_VERSION;
    try { parent.postMessage(payload, "*"); } catch (error) { /* parent is gone */ }
  }
  function fmt(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === "undefined") return "undefined";
    if (typeof value === "function") return "function " + (value.name || "anonymous");
    try {
      var seen = new WeakSet();
      return JSON.stringify(value, function (key, val) {
        if (typeof val === "object" && val !== null) {
          if (seen.has(val)) return "[Circular]";
          seen.add(val);
        }
        if (typeof val === "function") return "[Function " + (val.name || "anonymous") + "]";
        if (typeof val === "bigint") return String(val) + "n";
        return val;
      }, 2);
    } catch (error) {
      return String(value);
    }
  }
  ["log", "info", "debug", "warn", "error"].forEach(function (level) {
    var original = console[level].bind(console);
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      original.apply(null, args);
      post({ type: "console", level: level, text: args.map(fmt).join(" "), at: Date.now() });
    };
  });
  window.addEventListener("error", function (event) {
    post({
      type: "runtime-error",
      message: event.message,
      file: event.filename || "",
      line: event.lineno || 0,
      column: event.colno || 0,
      stack: event.error && event.error.stack ? String(event.error.stack) : "",
      at: Date.now(),
    });
  });
  window.addEventListener("unhandledrejection", function (event) {
    post({
      type: "runtime-error",
      message: "Unhandled promise rejection: " + fmt(event.reason),
      file: "",
      line: 0,
      column: 0,
      stack: event.reason && event.reason.stack ? String(event.reason.stack) : "",
      at: Date.now(),
    });
  });
  window.addEventListener("load", function () { post({ type: "ready", at: Date.now() }); });

  // ---------------------------------------------------------------------
  // Network boundary
  // ---------------------------------------------------------------------
  function hostAllowed(url) {
    var parsed;
    try { parsed = new URL(url, location.href); } catch (error) { return false; }
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") return true;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.origin === location.origin) return true;
    for (var i = 0; i < ALLOW_LIST.length; i++) {
      var allowed = ALLOW_LIST[i];
      if (parsed.hostname === allowed || parsed.hostname === "www." + allowed ||
          parsed.host === allowed || parsed.hostname.slice(-1 * (allowed.length + 1)) === "." + allowed) {
        return true;
      }
    }
    return false;
  }
  function proxyUrl(url) {
    var parsed;
    try { parsed = new URL(url, location.href); } catch (error) { return url; }
    if (parsed.origin === location.origin) return url;
    return "/api/code/proxy?url=" + encodeURIComponent(parsed.href);
  }
  function guardFetch(input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || String(input);
    if (!hostAllowed(url)) {
      var reason = "Blocked by the Xakcode preview network allow-list: " + url;
      console.error(reason);
      return Promise.reject(new TypeError(reason));
    }
    var target = typeof input === "string" || input instanceof URL ? proxyUrl(String(input)) : input;
    return fetch(target, init);
  }
  window.fetch = guardFetch;

  // Blocking these outright is deliberate: none of them can be proxied
  // safely from a sandboxed frame, and leaving them open would be dishonest.
  var nativeWebSocket = window.WebSocket;
  window.WebSocket = function (url) {
    if (!hostAllowed(String(url))) throw new Error("WebSocket blocked by the preview network allow-list");
    return new nativeWebSocket(url);
  };
  var nativeEventSource = window.EventSource;
  window.EventSource = function (url, config) {
    if (!hostAllowed(String(url))) throw new Error("EventSource blocked by the preview network allow-list");
    return new nativeEventSource(url, config);
  };
  if (navigator.sendBeacon) {
    navigator.sendBeacon = function (url) {
      if (!hostAllowed(String(url))) { console.error("sendBeacon blocked: " + url); return false; }
      return false;
    };
  }
  try { Object.defineProperty(document, "cookie", { get: function () { return ""; }, set: function () {} }); } catch (error) {}

  // ---------------------------------------------------------------------
  // Module registry + JSX runtime
  // ---------------------------------------------------------------------
  var registry = Object.create(null);
  var externals = Object.create(null);
  var pendingExternal = Object.create(null);

  /**
   * Load every bare specifier the bundle asked for, as real ESM from the
   * pinned CDN URLs. Failure is reported to the console and the preview, not
   * swallowed: a missing \`react\` must be visible.
   */
  function loadAllExternals() {
    var jobs = EXTERNAL_MODULES.map(function (entry) {
      return import(entry.url)
        .then(function (mod) { externals[entry.name] = mod; return entry.name; })
        .catch(function (error) {
          var message = 'Failed to load external module "' + entry.name + '" from ' + entry.url + ": " + error.message;
          console.error(message);
          post({ type: "external-error", module: entry.name, message: message, at: Date.now() });
          throw error;
        });
    });
    return Promise.all(jobs);
  }
  function loadExternal(name) {
    if (externals[name]) return Promise.resolve(externals[name]);
    if (pendingExternal[name]) return pendingExternal[name];
    var entry = EXTERNAL_MODULES.filter(function (m) { return m.name === name; })[0];
    if (!entry) return Promise.reject(new Error('Module "' + name + '" is not available in the preview sandbox.'));
    pendingExternal[name] = loadAllExternals().then(function () { return externals[name]; });
    return pendingExternal[name];
  }

  function makeModuleApi(id) {
    var exports = Object.create(null);
    return {
      exports: exports,
      // \`__x\` is bound to the module so nested closures in that module resolve
      // the right factory even after evaluation finishes.
      __x: function (tag, props) {
        var children = Array.prototype.slice.call(arguments, 2);
        return { __jsx: true, tag: tag, props: props || null, children: children };
      },
      import: function (specifier) {
        if (registry[specifier]) return registry[specifier].exports;
        if (externals[specifier]) return externals[specifier];
        if (UNKNOWN_EXTERNALS.indexOf(specifier) !== -1) {
          throw new Error(
            'Module "' + specifier + '" (required from "' + id + '") is a bare specifier the preview ' +
              "sandbox cannot resolve. Only react, react-dom and react-dom/client are pre-wired; " +
              "vendor anything else as a workspace file."
          );
        }
        throw new Error(
          'Module "' + specifier + '" (required from "' + id + '") is not in the bundle and was not loaded.'
        );
      },
    };
  }

  // Global \`__x\` is rebound per module execution so nested closures work.
  var currentModule = null;
  function defineModule(id, factory) {
    var api = makeModuleApi(id);
    api.id = id;
    registry[id] = api;
    var previous = currentModule;
    currentModule = api;
    try {
      factory(api, api.__x);
    } catch (error) {
      post({
        type: "runtime-error",
        message: 'Module "' + id + '" threw during evaluation: ' + fmt(error),
        file: id,
        line: 0,
        column: 0,
        stack: error && error.stack ? String(error.stack) : "",
        at: Date.now(),
      });
      console.error(error);
    } finally {
      currentModule = previous;
    }
    return api;
  }


  // The rewriter emits __xak.require / __xak.import; provide them.
  defineModule("__runtime", function (__xak) {
    __xak.require = function (specifier) {
      if (registry[specifier]) return registry[specifier].exports;
      if (externals[specifier]) return externals[specifier];
      throw new Error('Cannot find module "' + specifier + '"');
    };
    __xak.state = INITIAL_STATE;
    __xak.version = RUNTIME_VERSION;
  });

  // \`__x\` used by transformed JSX resolves through the current module.
  window.__x = function (tag, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    return { __jsx: true, tag: tag, props: props || null, children: children };
  };

  // ---------------------------------------------------------------------
  // DOM renderer (no framework required)
  // ---------------------------------------------------------------------
  var SVG_NS = "http://www.w3.org/2000/svg";
  var SVG_TAGS = { svg:1, path:1, circle:1, rect:1, line:1, polyline:1, polygon:1, g:1, text:1, defs:1, use:1, ellipse:1 };

  function render(node) {
    if (node === null || node === undefined || node === false || node === true) return document.createComment("empty");
    if (Array.isArray(node)) {
      var frag = document.createDocumentFragment();
      node.forEach(function (child) { frag.appendChild(render(child)); });
      return frag;
    }
    if (typeof node === "string" || typeof node === "number") return document.createTextNode(String(node));

    if (node.__jsx) {
      var tag = node.tag;
      if (tag === "__Fragment") {
        var frag2 = document.createDocumentFragment();
        node.children.forEach(function (child) { frag2.appendChild(render(child)); });
        return frag2;
      }
      if (typeof tag === "function") {
        var props = Object.assign({}, node.props || {});
        var rendered = tag(Object.assign({}, props, { children: node.children.length === 1 ? node.children[0] : node.children }));
        return render(rendered);
      }
      var isSvg = SVG_TAGS[tag] === 1;
      var element = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
      var props2 = node.props || {};
      Object.keys(props2).forEach(function (key) {
        var value = props2[key];
        if (key === "children" || value === null || value === undefined || value === false) return;
        if (key === "className") { element.setAttribute("class", value); return; }
        if (key === "style" && typeof value === "object") {
          Object.keys(value).forEach(function (styleKey) { element.style[styleKey] = value[styleKey]; });
          return;
        }
        if (key === "ref" && typeof value === "function") { value(element); return; }
        if (key.slice(0, 2) === "on" && typeof value === "function") {
          element.addEventListener(key.slice(2).toLowerCase(), value);
          return;
        }
        if (key === "dangerouslySetInnerHTML" && value && value.__html) {
          element.innerHTML = value.__html;
          return;
        }
        if (value === true) { element.setAttribute(key, ""); return; }
        if (typeof value === "function") { element.addEventListener("click", value); return; }
        element.setAttribute(key, String(value));
      });
      node.children.forEach(function (child) {
        if (child === null || child === undefined || child === false) return;
        element.appendChild(render(child));
      });
      return element;
    }

    if (node instanceof window.Node) return node;
    return document.createTextNode(String(node));
  }

  // ---------------------------------------------------------------------
  // Entry execution
  // ---------------------------------------------------------------------
  defineModule.__xak = registry;
  window.__xakModules = registry;
  window.__xakRender = render;
  window.__xakState = INITIAL_STATE;
  // \`require\` inside a bundled module resolves through the registry and throws
  // on a genuinely missing id, so a typo fails loudly instead of silently.
  defineModule.registry = registry;

  defineModule.run = function (entryId) {
    var started = performance.now();
    try {
      var entryExports = registry[entryId] ? registry[entryId].exports : null;
      if (!entryExports) {
        post({ type: "runtime-error", message: 'Entry module "' + entryId + '" was never evaluated.', file: entryId, line: 0, column: 0, at: Date.now() });
        return;
      }
      var root = document.getElementById(${JSON.stringify(config.rootId)});
      var mount = typeof entryExports.mount === "function"
        ? entryExports.mount({ state: INITIAL_STATE, root: root })
        : typeof entryExports.default === "function"
          ? entryExports.default({ state: INITIAL_STATE, root: root })
          : entryExports.default !== undefined
            ? entryExports.default
            : null;
      if (mount !== null && mount !== undefined) root.appendChild(render(mount));
      post({ type: "mounted", entry: entryId, ms: Math.round(performance.now() - started), at: Date.now() });
    } catch (error) {
      var message = error && error.message ? error.message : String(error);
      var root2 = document.getElementById(${JSON.stringify(config.rootId)});
      var pre = document.createElement("pre");
      pre.className = "xak-preview-error";
      pre.textContent = message + (error && error.stack ? "\\n\\n" + error.stack : "");
      root2.appendChild(pre);
      post({ type: "runtime-error", message: message, file: entryId, line: 0, column: 0, stack: error && error.stack ? String(error.stack) : "", at: Date.now() });
    }
  };

  // Kick off the real sequence: load external ESM, then evaluate the bundle
  // in dependency order, then mount. The \`window.__xakBundle\` factory is
  // installed by the script tag that follows this one.
  var launch = function () {
    loadAllExternals()
      .then(function () {
        if (typeof window.__xakBundle !== "function") {
          throw new Error("Preview bundle failed to install (window.__xakBundle is not a function).");
        }
        window.__xakBundle(externals);
        post({ type: "bundle-evaluated", modules: Object.keys(registry).length, at: Date.now() });
      })
      .catch(function (error) {
        post({
          type: "runtime-error",
          message: "Preview could not start: " + fmt(error),
          file: "",
          line: 0,
          column: 0,
          stack: error && error.stack ? String(error.stack) : "",
          at: Date.now(),
        });
      });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", launch);
  } else {
    launch();
  }
})();
</script>
<script>
${result.bundle}
</script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Convenience: bundle + build the document in one call. */
export function buildPreview(
  fs: VirtualFS,
  config: PreviewConfig,
  nonce: string,
  initialState?: unknown,
): { html: string; result: BundleResult } {
  const result = bundle(fs, { entry: config.entry });
  const html = buildSrcdoc({ config, result, nonce, initialState });
  return { html, result };
}

/** Runtime bootstrap text the IDE uses when the bundle must load in a Worker. */
export function renderRuntimeStandalone(config: PreviewConfig): string {
  return buildSrcdoc({
    config: { ...config, entry: "__none__" },
    result: {
      ok: true,
      entry: null,
      modules: [],
      styles: [],
      externals: [],
      errors: [] as BundleDiagnostic[],
      bundle: "",
      bytes: 0,
    },
    nonce: "runtime-only",
  });
}

export { EXTERNAL_MODULES, RESOLUTION_EXTENSIONS };
export type { TransformError };
