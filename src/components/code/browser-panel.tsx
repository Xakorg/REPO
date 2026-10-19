"use client";

/**
 * Built-in browser.
 *
 * Navigation path, end to end:
 *
 *   1. The address bar input is turned into an absolute URL by
 *      `normaliseAddress` (a dotted host becomes https://, anything else
 *      becomes a search query, which is what every real browser does).
 *   2. The parent document fetches `/api/code/proxy?url=...` itself. That
 *      route is a hard SSRF barrier: http/https only, an explicit host
 *      allow-list, refusal of loopback/link-local/metadata addresses, no
 *      cookie or Authorization forwarding, no server-side redirect following,
 *      and a byte cap. A refusal comes back as JSON with the real reason, and
 *      this panel prints that reason verbatim instead of showing a blank
 *      frame. That is why a blocked page reads "Host x is not on the preview
 *      network allow-list" here rather than a generic error.
 *   3. On success the HTML is rewritten: every `src`, `href`, `srcset` and
 *      inline `url(...)` pointing at an absolute http(s) URL is repointed at
 *      the proxy, so subresources are checked by the same allow-list as the
 *      document. A `<base>` tag is removed so relative URLs resolve against
 *      the rewritten absolute ones rather than escaping the proxy.
 *   4. The rewritten document is handed to the iframe as `srcdoc` with
 *      `sandbox="allow-scripts allow-forms allow-popups"` and NO
 *      `allow-same-origin`. The page therefore runs in an opaque origin: it
 *      cannot read this app's DOM, cookies, localStorage or IndexedDB, and
 *      cannot navigate the top frame.
 *   5. `PreviewBridge` on the `browser` channel is injected alongside the
 *      document, so `console.*`, uncaught errors, `unhandledrejection`, link
 *      clicks and page metrics arrive over `postMessage` and appear in the
 *      console drawer below. This is why the panel can show a page's real
 *      console output without ever reading the frame's DOM.
 *
 * What is honestly not covered: requests the page issues at runtime through
 * `fetch`/`XMLHttpRequest` to a host that was not rewritten, and dynamic DOM
 * the page creates after load with absolute URLs, are subject to the opaque
 * origin's CORS rules and are not proxied. They fail closed (the page cannot
 * read them), they do not fail open.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserHistory, PreviewBridge, normaliseAddress, prettyUrl, type ConsoleEntry, type ExceptionEntry } from "@/lib/ide/preview-bridge";
import { useWorkspace } from "@/lib/code/workspace-store";
import { Icon } from "./icons";

interface Bookmark {
  url: string;
  title: string;
}

const START_URL = "https://example.com/";

export function BrowserPanel() {
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const pushDebug = useWorkspace((state) => state.pushDebug);

  const [address, setAddress] = useState("");
  const [activeUrl, setActiveUrl] = useState("");
  const [pageTitle, setPageTitle] = useState("");
  const [document_, setDocument] = useState("");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ kind: "idle" | "ok" | "error"; text: string }>({
    kind: "idle",
    text: "Enter a URL to browse. Requests go through the allow-list proxy.",
  });
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [consoleLines, setConsoleLines] = useState<ConsoleEntry[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionEntry[]>([]);
  const [drawer, setDrawer] = useState<"page" | "console">("page");
  const [blockedCount, setBlockedCount] = useState(0);

  const historyRef = useRef(new BrowserHistory(100));
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<PreviewBridge | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const addressRef = useRef<HTMLInputElement | null>(null);

  const history = historyRef.current;

  const navigate = useCallback(
    async (raw: string, options: { push?: boolean } = {}) => {
      const target = normaliseAddress(raw);
      if (!target) return;
      setAddress(prettyUrl(target));
      setLoading(true);
      setDrawer("page");

      if (!/^https?:\/\//i.test(target)) {
        setLoading(false);
        setStatus({ kind: "error", text: `Refused non-http scheme: ${target.slice(0, 40)}` });
        return;
      }

      try {
        const response = await fetch(`/api/code/proxy?url=${encodeURIComponent(target)}`, {
          credentials: "omit",
          redirect: "manual",
        });
        const contentType = response.headers.get("content-type") ?? "";
        const body = await response.text();

        if (!response.ok) {
          let reason = body;
          try {
            const parsed = JSON.parse(body) as { error?: string };
            if (parsed.error) reason = parsed.error;
          } catch {
            // Not JSON: show the raw body, which is what the server sent.
          }
          setStatus({ kind: "error", text: `${response.status}: ${reason}` });
          pushOutput("browser", "error", `${target} -> ${response.status} ${reason}`);
          setLoading(false);
          return;
        }

        if (!contentType.includes("html") && !contentType.includes("xhtml")) {
          setStatus({ kind: "error", text: `The proxy returned ${contentType || "an unknown content type"}, which this panel does not render. Open the URL directly instead.` });
          setLoading(false);
          return;
        }

        const rewritten = rewriteDocument(body, target);
        const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.trim() ?? prettyUrl(target);

        setDocument(rewritten);
        setActiveUrl(target);
        setPageTitle(title);
        setStatus({ kind: "ok", text: `Loaded ${prettyUrl(target)} via /api/code/proxy` });
        if (options.push !== false) history.push(target, title);
        setHistoryTick((value) => value + 1);
        pushOutput("browser", "success", `${target} -> ${response.status} (${body.length} bytes)`);
      } catch (error) {
        setStatus({ kind: "error", text: (error as Error).message });
        pushOutput("browser", "error", `${target} failed: ${(error as Error).message}`);
      } finally {
        setLoading(false);
      }
    },
    [pushOutput],
  );

  // Bridge lifecycle: one per rendered document, torn down on replacement.
  useEffect(() => {
    if (!frameRef.current || !document_) return;
    const bridge = new PreviewBridge("browser");
    bridgeRef.current = bridge;
    bridge.attach(frameRef.current, {
      onReady: (payload) => {
        setPageTitle(payload.title || payload.url);
        history.updateCurrent(payload.title || prettyUrl(payload.url));
        setHistoryTick((value) => value + 1);
      },
      onConsole: (entry) => {
        setConsoleLines((current) => [...current, entry].slice(-400));
        if (entry.level === "error") setBlockedCount((value) => value + 1);
      },
      onException: (entry) => {
        setExceptions((current) => [...current, entry].slice(-100));
        pushDebug({ level: "error", text: `${entry.message} (${entry.source}:${entry.line})`, source: "browser" });
      },
      onClick: (payload) => {
        if (payload.href && /^https?:/i.test(payload.href)) void navigate(payload.href);
      },
      onMetrics: (payload) => {
        void payload;
      },
    });
    return () => {
      bridge.detach();
      bridgeRef.current = null;
    };
  }, [document_, navigate, history, pushDebug]);

  // Bookmarks persist with the rest of the IDE preferences through
  // localStorage; they are a convenience, not workspace state.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("xakcode.browser.bookmarks");
      if (raw) setBookmarks(JSON.parse(raw) as Bookmark[]);
    } catch {
      // A corrupt bookmark file must not stop the panel from opening.
    }
  }, []);

  const persistBookmarks = (next: Bookmark[]) => {
    setBookmarks(next);
    try {
      window.localStorage.setItem("xakcode.browser.bookmarks", JSON.stringify(next));
    } catch {
      // Storage can be full or disabled; the in-memory list still works.
    }
  };

  const go = () => void navigate(address);
  const back = () => {
    const entry = history.back();
    setHistoryTick((value) => value + 1);
    if (entry) void navigate(entry.url, { push: false });
  };
  const forward = () => {
    const entry = history.forward();
    setHistoryTick((value) => value + 1);
    if (entry) void navigate(entry.url, { push: false });
  };

  const isBookmarked = useMemo(
    () => bookmarks.some((item) => item.url === activeUrl),
    [bookmarks, activeUrl],
  );

  const toggleBookmark = () => {
    if (!activeUrl) return;
    if (isBookmarked) persistBookmarks(bookmarks.filter((item) => item.url !== activeUrl));
    else persistBookmarks([...bookmarks, { url: activeUrl, title: pageTitle || activeUrl }]);
  };

  void historyTick;

  return (
    <div className="flex h-full flex-col min-h-0 text-white bg-[#07090e]">
      <header className="shrink-0 border-b border-white/10 bg-[#0b0d14]">
        <div className="flex items-center gap-1.5 px-2 h-[30px]">
          <button
            type="button"
            onClick={back}
            disabled={!history.canGoBack}
            title="Back"
            className="h-[20px] w-[20px] grid place-items-center rounded text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-25"
          >
            <Icon name="chevron-right" size={13} className="rotate-180" />
          </button>
          <button
            type="button"
            onClick={forward}
            disabled={!history.canGoForward}
            title="Forward"
            className="h-[20px] w-[20px] grid place-items-center rounded text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-25"
          >
            <Icon name="chevron-right" size={13} />
          </button>
          <button
            type="button"
            onClick={() => activeUrl && void navigate(activeUrl)}
            disabled={!activeUrl || loading}
            title="Reload"
            className="h-[20px] w-[20px] grid place-items-center rounded text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-25"
          >
            <Icon name="refresh" size={12} className={loading ? "animate-spin" : undefined} />
          </button>

          <div className="flex-1 flex items-center gap-1.5 h-[22px] rounded border border-white/15 bg-[#07090e] px-2 focus-within:border-sky-500/70">
            <Icon name="shield" size={11} className="text-emerald-400/80" />
            <input
              ref={addressRef}
              value={address}
              spellCheck={false}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") go();
              }}
              placeholder="example.com  or  a search term"
              className="flex-1 bg-transparent outline-none text-[12px] font-mono placeholder:text-white/25"
            />
            {loading ? <span className="h-2.5 w-2.5 rounded-full border-2 border-sky-400 border-t-transparent animate-spin" /> : null}
          </div>

          <button
            type="button"
            onClick={toggleBookmark}
            disabled={!activeUrl}
            title={isBookmarked ? "Remove bookmark" : "Bookmark this page"}
            className="h-[20px] w-[20px] grid place-items-center rounded hover:bg-white/10 disabled:opacity-25"
          >
            <Icon
              name="pin"
              size={12}
              className={isBookmarked ? "text-amber-300" : "text-white/45"}
            />
          </button>
          <button
            type="button"
            onClick={() => setShowBookmarks((value) => !value)}
            title="Bookmarks"
            className={`h-[20px] px-1.5 rounded text-[9px] font-bold uppercase border ${showBookmarks ? "border-sky-500/50 text-sky-300" : "border-white/10 text-white/45"}`}
          >
            {bookmarks.length}
          </button>
          <div className="flex rounded overflow-hidden border border-white/10">
            {(["page", "console"] as const).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setDrawer(item)}
                className={[
                  "h-[20px] px-1.5 text-[9px] font-bold uppercase",
                  drawer === item ? "bg-sky-500/25 text-sky-200" : "bg-white/5 text-white/40 hover:text-white",
                ].join(" ")}
              >
                {item}
                {item === "console" && consoleLines.length ? ` ${consoleLines.length}` : ""}
              </button>
            ))}
          </div>
        </div>

        <div
          className={[
            "flex items-start gap-1.5 px-2 py-1 text-[10px] border-t",
            status.kind === "error"
              ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
              : status.kind === "ok"
                ? "border-emerald-500/20 bg-emerald-500/[0.06] text-emerald-200/90"
                : "border-white/5 bg-white/[0.02] text-white/45",
          ].join(" ")}
        >
          <Icon name={status.kind === "error" ? "error" : status.kind === "ok" ? "check" : "info"} size={11} className="mt-[2px] shrink-0" />
          <span className="flex-1 break-words">{status.text}</span>
          {exceptions.length ? (
            <span className="shrink-0 text-rose-300">{exceptions.length} uncaught</span>
          ) : null}
        </div>

        {showBookmarks ? (
          <div className="border-t border-white/10 px-2 py-1 flex flex-wrap gap-1">
            {bookmarks.length === 0 ? (
              <span className="text-[10px] text-white/30">No bookmarks yet.</span>
            ) : (
              bookmarks.map((item) => (
                <span key={item.url} className="group flex items-center gap-1 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px]">
                  <button type="button" onClick={() => void navigate(item.url)} className="text-white/70 hover:text-white" title={item.url}>
                    {item.title || prettyUrl(item.url)}
                  </button>
                  <button
                    type="button"
                    onClick={() => persistBookmarks(bookmarks.filter((entry) => entry.url !== item.url))}
                    className="text-white/30 hover:text-rose-300"
                    title="Remove"
                  >
                    <Icon name="close" size={9} />
                  </button>
                </span>
              ))
            )}
          </div>
        ) : null}
      </header>

      <div className="flex-1 min-h-0 flex">
        <div className={`flex-1 min-w-0 flex flex-col ${drawer === "page" ? "" : "hidden"}`}>
          {document_ ? (
            <iframe
              ref={frameRef}
              title="Xakcode built-in browser"
              srcDoc={document_}
              sandbox="allow-scripts allow-forms allow-popups allow-modals"
              referrerPolicy="no-referrer"
              className="w-full h-full bg-white"
            />
          ) : (
            <div className="flex-1 grid place-items-center px-6 text-center">
              <div className="space-y-3 max-w-lg">
                <Icon name="external" size={26} className="mx-auto text-white/25" />
                <p className="text-[13px] text-white/65">The built-in browser</p>
                <p className="text-[11.5px] text-white/40 leading-relaxed">
                  Every request is routed through <code className="text-emerald-300">/api/code/proxy</code>, which refuses
                  anything outside the host allow-list and refuses loopback, link-local and cloud metadata addresses
                  unconditionally. Cookies and Authorization headers are stripped, so nothing you are logged into leaks into
                  the page. The frame runs in an opaque origin, so the page cannot read this IDE.
                </p>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {["example.com", "developer.mozilla.org", "github.com", "registry.npmjs.org"].map((host) => (
                    <button
                      key={host}
                      type="button"
                      onClick={() => void navigate(host)}
                      className="h-[24px] px-2 rounded border border-white/15 text-[11px] text-white/65 hover:bg-white/10 hover:text-white"
                    >
                      {host}
                    </button>
                  ))}
                </div>
                <p className="text-[10.5px] text-white/25 leading-relaxed">
                  Hosts outside the allow-list are refused with the server's own reason shown in the status bar. Add hosts
                  with the <code>XAKCODE_PREVIEW_HOSTS</code> environment variable.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className={`w-[300px] shrink-0 border-l border-white/10 flex flex-col min-h-0 ${drawer === "page" ? "hidden" : ""}`}>
          <div className="shrink-0 h-[24px] px-2 flex items-center gap-2 border-b border-white/10">
            <span className="text-[9px] font-black uppercase tracking-widest text-white/45">Frame console</span>
            <span className="text-[9px] text-white/25 tabular-nums">{consoleLines.length}</span>
            <button
              type="button"
              onClick={() => {
                setConsoleLines([]);
                setExceptions([]);
                setBlockedCount(0);
              }}
              className="ml-auto text-[9px] font-bold uppercase text-white/40 hover:text-white"
            >
              clear
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto font-mono text-[10.5px] leading-relaxed">
            {consoleLines.length === 0 && exceptions.length === 0 ? (
              <p className="p-2 text-white/30 italic">
                Nothing captured yet. Console output and uncaught errors from the page arrive here over the postMessage
                bridge, which is injected with the document.
              </p>
            ) : null}
            {exceptions.map((entry) => (
              <div key={entry.id} className="px-2 py-1 border-b border-rose-500/15 bg-rose-500/[0.07] text-rose-300 break-words">
                {entry.message}
                <span className="block text-white/30">{entry.source}:{entry.line}:{entry.column}</span>
              </div>
            ))}
            {consoleLines.map((line) => (
              <div
                key={line.id}
                className={[
                  "px-2 py-px border-b border-white/[0.04] break-words",
                  line.level === "error"
                    ? "text-rose-300"
                    : line.level === "warn"
                      ? "text-amber-300"
                      : line.level === "debug"
                        ? "text-white/40"
                        : "text-white/75",
                ].join(" ")}
              >
                {line.text}
              </div>
            ))}
          </div>
          {blockedCount > 0 ? (
            <div className="shrink-0 border-t border-white/10 px-2 py-1 text-[9px] text-amber-300/80">
              {blockedCount} error-level line(s)
            </div>
          ) : null}
        </div>
      </div>

      <footer className="shrink-0 h-[22px] px-2 flex items-center gap-3 border-t border-white/10 text-[9px] text-white/30">
        <span>{pageTitle || "no page"}</span>
        <span className="truncate font-mono" title={activeUrl}>{activeUrl}</span>
        <span className="ml-auto">opaque origin, proxied subresources, allow-list enforced server-side</span>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Document rewriting
// ---------------------------------------------------------------------------

/**
 * Repoint every absolute http(s) URL in the document at the proxy, and drop
 * `<base>` so relative references resolve against those rewritten URLs.
 *
 * This is a text rewrite rather than a DOM parse on purpose: parsing and
 * re-serialising the document would execute nothing but would silently drop
 * comments, doctypes and foreign content. The rewrite is deliberately narrow
 * - it only touches quoted attribute values and `url(...)` - and anything it
 * misses stays a direct request from an opaque origin, which the browser's
 * own CORS rules then block. Failing closed is the correct direction.
 */
export function rewriteDocument(html: string, baseUrl: string): string {
  const proxied = (url: string): string => {
    if (!/^https?:\/\//i.test(url)) return url;
    return `/api/code/proxy?url=${encodeURIComponent(url)}`;
  };

  let out = html;

  // <base href="..."> would send relative URLs straight past the proxy.
  out = out.replace(/<base\b[^>]*>/gi, "");

  // Quoted attributes that carry a URL.
  out = out.replace(
    /\b(src|href|poster|action|data-src)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (_match, attr: string, _quoted: string, double: string | undefined, single: string | undefined) => {
      const value = double ?? single ?? "";
      if (!value || value.startsWith("#") || value.startsWith("data:") || value.startsWith("javascript:")) {
        return `${attr}="${escapeAttr(value)}"`;
      }
      const absolute = absolutise(value, baseUrl);
      return `${attr}="${escapeAttr(proxied(absolute))}"`;
    },
  );

  // srcset carries one URL per candidate, separated by commas.
  out = out.replace(/\bsrcset\s*=\s*"([^"]*)"/gi, (_match, value: string) => {
    const rewritten = value
      .split(",")
      .map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return "";
        const [url, ...rest] = trimmed.split(/\s+/);
        const absolute = absolutise(url, baseUrl);
        return [proxied(absolute), ...rest].join(" ");
      })
      .filter(Boolean)
      .join(", ");
    return `srcset="${escapeAttr(rewritten)}"`;
  });

  // Inline style url(...) references.
  out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_match, _quote: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed.startsWith("data:") || trimmed.startsWith("#")) return `url("${trimmed}")`;
    return `url("${proxied(absolutise(trimmed, baseUrl))}")`;
  });

  return out;
}

function absolutise(value: string, baseUrl: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
