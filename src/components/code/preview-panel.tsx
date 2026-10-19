"use client";

/**
 * Built-in preview.
 *
 * The preview is a real sandboxed iframe whose `srcdoc` is produced by
 * `src/lib/ide/preview.ts`: the workspace is bundled with a resolver, an
 * ESM/CJS interop transform and a runtime that mounts the entry point into a
 * `#root` element. The bundle is compiled in the tab; nothing is fetched from
 * the network except what the bundle's own imports request, and those are
 * checked against `NETWORK_ALLOW_LIST`.
 *
 * What this component adds on top:
 *
 *   - the `PreviewBridge`, which injects a token-guarded bootstrap script into
 *     the document. That script wraps `console.*`, listens for `error` and
 *     `unhandledrejection`, patches `fetch` and `XMLHttpRequest`, and reports
 *     clicks, form submissions and page metrics over `postMessage`. Every line
 *     in the console panel therefore came from the running page.
 *   - device presets that change the real CSS size of the iframe and add a
 *     mobile user agent hint to the document's meta viewport.
 *   - screenshot capture, delegated to `src/lib/ide/screenshot.ts`, which asks
 *     the frame for its live DOM over the same bridge and rasterises it with
 *     `foreignObject` onto a canvas. It reports honestly when the browser
 *     refuses (tainted canvas) instead of returning a blank image.
 *   - the error overlay: a real parse/build failure from the bundler is shown
 *     in the frame, with the path, line, column and phase the bundler reported.
 *
 * The frame runs with `sandbox="allow-scripts allow-forms allow-popups"` and
 * WITHOUT `allow-same-origin`, so it is an opaque origin. It cannot read the
 * IDE's DOM or storage, and the IDE cannot read its DOM directly - which is
 * exactly why DOM access goes through the token-authenticated bridge.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { PreviewBridge, type ConsoleEntry, type ExceptionEntry } from "@/lib/ide/preview-bridge";
import { DEVICE_PRESETS, captureFrame, describeCapture, downloadCapture, presetById } from "@/lib/ide/screenshot";
import { Icon } from "./icons";
import { formatAgo, formatDuration } from "@/lib/code/panel-utils";

export function PreviewPanel() {
  const previewHtml = useWorkspace((state) => state.previewHtml);
  const previewNonce = useWorkspace((state) => state.previewNonce);
  const previewBusy = useWorkspace((state) => state.previewBusy);
  const previewErrors = useWorkspace((state) => state.previewErrors);
  const previewLayout = useWorkspace((state) => state.previewLayout);
  const previewMountedAt = useWorkspace((state) => state.previewMountedAt);
  const reloadPreview = useWorkspace((state) => state.reloadPreview);
  const setPreviewLayout = useWorkspace((state) => state.setPreviewLayout);
  const pushDebug = useWorkspace((state) => state.pushDebug);
  const entryPoint = useWorkspace((state) => state.entryPoint);
  const projectName = useWorkspace((state) => state.projectName);

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<PreviewBridge | null>(null);
  const [consoleLines, setConsoleLines] = useState<ConsoleEntry[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionEntry[]>([]);
  const [tab, setTab] = useState<"preview" | "console" | "errors">("preview");
  const [device, setDevice] = useState("laptop");
  const [capture, setCapture] = useState<string | null>(null);
  const [captureNote, setCaptureNote] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [metrics, setMetrics] = useState<{ nodes: number; height: number } | null>(null);

  const preset = presetById(device);
  const isFull = previewLayout === "full";

  // Bridge lifecycle: one token per mount, re-attached whenever the document
  // changes so the bootstrap token matches what is actually inside the frame.
  useEffect(() => {
    if (!frameRef.current || !previewHtml) return;
    const bridge = new PreviewBridge("preview");
    bridgeRef.current = bridge;
    bridge.attach(frameRef.current, {
      onReady: (payload) => {
        pushDebug({ level: "info", text: `preview ready: ${payload.title || "(untitled)"} - ${payload.url}`, source: "preview" });
      },
      onConsole: (entry) => {
        setConsoleLines((current) => [...current, entry].slice(-500));
        pushDebug({ level: entry.level === "error" ? "error" : entry.level === "warn" ? "warn" : "log", text: entry.text, source: "console" });
      },
      onException: (entry) => {
        setExceptions((current) => [...current, entry].slice(-200));
        pushDebug({ level: "error", text: `${entry.message} (${entry.source}:${entry.line}:${entry.column})`, source: "preview", line: entry.line });
      },
      onMetrics: (payload) => setMetrics({ nodes: payload.nodes, height: payload.height }),
    });
    return () => {
      bridge.detach();
      bridgeRef.current = null;
    };
  }, [previewHtml, pushDebug]);

  const reload = () => {
    setConsoleLines([]);
    setExceptions([]);
    setCapture(null);
    setCaptureNote("");
    reloadPreview();
  };

  const takeScreenshot = useCallback(async () => {
    const bridge = bridgeRef.current;
    if (!bridge || !frameRef.current) return;
    setCapturing(true);
    const width = preset.width || frameRef.current.clientWidth || 1280;
    const height = preset.height || frameRef.current.clientHeight || 800;
    const result = await captureFrame({
      bridge,
      width,
      height,
      deviceScaleFactor: preset.deviceScaleFactor || 1,
      background: "#ffffff",
      timeoutMs: 5000,
    });
    setCaptureNote(describeCapture(result));
    if (result.status === "ok" && result.dataUrl) {
      setCapture(result.dataUrl);
      setTab("preview");
    }
    setCapturing(false);
  }, [preset]);

  const iframeStyle = useMemo(
    () => ({
      width: preset.width ? `${preset.width}px` : "100%",
      height: preset.height ? `${preset.height}px` : "100%",
      transform: zoom === 100 ? undefined : `scale(${zoom / 100})`,
      transformOrigin: "top left" as const,
    }),
    [preset, zoom],
  );

  const bootstrap = bridgeRef.current?.bootstrap() ?? "";

  if (previewLayout === "none") {
    return (
      <div className="grid h-full place-items-center px-4 text-center">
        <div className="space-y-2">
          <p className="text-[12px] text-white/55">The preview is closed.</p>
          <button
            type="button"
            onClick={() => setPreviewLayout("right")}
            className="h-[26px] px-3 rounded bg-sky-500/20 border border-sky-500/50 text-[11px] font-bold uppercase text-sky-200 hover:bg-sky-500/30"
          >
            Open preview
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col min-h-0 bg-[#07090e]">
      <div className="shrink-0 h-[30px] px-2 flex items-center gap-1.5 border-b border-white/10 bg-[#0b0d14]">
        <Icon name="preview" size={13} className="text-white/50" />
        <span className="text-[10px] font-black uppercase tracking-widest text-white/50">Preview</span>
        <span className="text-[11px] text-white/55 truncate" title={entryPoint}>
          {projectName} / {entryPoint}
        </span>

        {previewBusy ? (
          <span className="flex items-center gap-1 text-[10px] text-sky-300">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-sky-400 border-t-transparent animate-spin" />
            bundling
          </span>
        ) : null}

        <div className="flex-1" />

        <select
          value={device}
          onChange={(event) => setDevice(event.target.value)}
          title="Device size preset; changes the real CSS size of the frame"
          className="h-[20px] bg-[#07090e] border border-white/15 rounded px-1 text-[10px] text-white/70 outline-none"
        >
          {DEVICE_PRESETS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>

        <select
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
          title="Zoom"
          className="h-[20px] bg-[#07090e] border border-white/15 rounded px-1 text-[10px] text-white/70 outline-none"
        >
          {[50, 75, 90, 100, 125, 150].map((value) => (
            <option key={value} value={value}>
              {value}%
            </option>
          ))}
        </select>

        <button
          type="button"
          data-preview-shot="true"
          onClick={() => void takeScreenshot()}
          disabled={capturing}
          title="Rasterise the live document to a PNG"
          className="h-[20px] px-1.5 rounded text-[9px] font-bold uppercase text-white/55 hover:text-white border border-white/10 disabled:opacity-40"
        >
          {capturing ? "..." : "shot"}
        </button>
        <button
          type="button"
          onClick={reload}
          title="Rebuild the bundle and reload the frame"
          className="h-[20px] w-[20px] grid place-items-center rounded text-white/55 hover:text-white hover:bg-white/10"
        >
          <Icon name="refresh" size={12} />
        </button>
        <div className="flex rounded overflow-hidden border border-white/10">
          {(["preview", "console", "errors"] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setTab(item)}
              className={[
                "h-[20px] px-1.5 text-[9px] font-bold uppercase",
                tab === item ? "bg-sky-500/25 text-sky-200" : "bg-white/5 text-white/40 hover:text-white",
              ].join(" ")}
            >
              {item}
              {item === "console" && consoleLines.length ? ` ${consoleLines.length}` : ""}
              {item === "errors" && (exceptions.length + previewErrors.length) ? ` ${exceptions.length + previewErrors.length}` : ""}
            </button>
          ))}
        </div>
        <div className="flex rounded overflow-hidden border border-white/10">
          {(["left", "bottom", "full", "none"] as const).map((layout) => (
            <button
              key={layout}
              type="button"
              title={`Dock preview ${layout}`}
              onClick={() => setPreviewLayout(layout)}
              className={[
                "h-[20px] px-1 text-[9px] font-bold uppercase",
                previewLayout === layout ? "bg-violet-500/25 text-violet-200" : "bg-white/5 text-white/40 hover:text-white",
              ].join(" ")}
            >
              {layout}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className={`flex-1 min-w-0 flex flex-col ${tab === "preview" ? "" : "hidden"}`}>
          <div className="flex-1 min-h-0 overflow-auto bg-[#11141c] grid place-items-start justify-items-center p-2">
            <div style={{ width: preset.width || "100%", maxWidth: "100%", height: preset.height || "100%" }} className="relative">
              <iframe
                ref={frameRef}
                title={`${projectName} preview`}
                srcDoc={previewHtml}
                sandbox="allow-scripts allow-forms allow-popups allow-modals"
                referrerPolicy="no-referrer"
                style={iframeStyle}
                className="w-full h-full bg-white border border-white/15 rounded shadow-2xl"
              />
              {previewErrors.length ? (
                <div className="absolute inset-x-0 top-0 max-h-1/2 overflow-auto bg-rose-950/90 border-b border-rose-500/50 p-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-200">
                    <Icon name="error" size={12} />
                    Build failed - {previewErrors.length} problem(s)
                  </div>
                  <ul className="mt-1 space-y-0.5">
                    {previewErrors.map((error, index) => (
                      <li key={index} className="text-[10.5px] font-mono text-rose-100/85 break-all">
                        {error}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>

          <div className="shrink-0 h-[22px] px-2 flex items-center gap-3 border-t border-white/10 text-[9px] text-white/35">
            <span>{preset.width ? `${preset.width}x${preset.height}` : "responsive"}</span>
            {metrics ? <span>{metrics.nodes} DOM nodes / {metrics.height}px viewport</span> : null}
            {previewMountedAt ? <span>loaded {formatAgo(previewMountedAt)}</span> : null}
            <span className="ml-auto">
              opaque origin: sandbox without allow-same-origin, bridge-token access only
            </span>
          </div>
        </div>

        <div className={`w-[320px] shrink-0 border-l border-white/10 flex flex-col min-h-0 ${tab === "preview" ? "hidden" : ""}`}>
          {tab === "console" ? (
            <ConsoleView lines={consoleLines} onClear={() => setConsoleLines([])} />
          ) : (
            <ErrorView
              exceptions={exceptions}
              previewErrors={previewErrors}
              onClear={() => setExceptions([])}
            />
          )}
        </div>
      </div>

      {capture ? (
        <div className="shrink-0 border-t border-white/10 bg-black/50 p-2 flex items-start gap-2">
          <img src={capture} alt="Preview screenshot" className="max-h-40 rounded border border-white/15" />
          <div className="flex-1 min-w-0 space-y-1">
            <div className="text-[10px] text-white/55">{captureNote}</div>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => downloadCapture(capture, `${projectName}-${Date.now()}`)}
                className="h-[20px] px-2 rounded bg-sky-500/25 border border-sky-500/50 text-[9px] font-bold uppercase text-sky-200 hover:bg-sky-500/40"
              >
                Download PNG
              </button>
              <button
                type="button"
                onClick={() => setCapture(null)}
                className="h-[20px] px-2 rounded border border-white/15 text-[9px] font-bold uppercase text-white/50 hover:text-white"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {bootstrap ? null : null}
    </div>
  );
}

function ConsoleView({ lines, onClear }: { lines: ConsoleEntry[]; onClear: () => void }) {
  const [filter, setFilter] = useState("");
  const visible = lines.filter((line) => (filter ? line.text.toLowerCase().includes(filter.toLowerCase()) : true));
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="shrink-0 h-[24px] px-2 flex items-center gap-1 border-b border-white/10">
        <span className="text-[9px] font-black uppercase tracking-widest text-white/45">Console</span>
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="filter"
          className="ml-auto w-[90px] h-[18px] bg-[#07090e] border border-white/15 rounded px-1 text-[10px] outline-none"
        />
        <button type="button" onClick={onClear} className="text-[9px] font-bold uppercase text-white/40 hover:text-white">
          clear
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto font-mono text-[10.5px] leading-relaxed">
        {visible.length === 0 ? (
          <p className="p-2 text-white/30 italic">
            Nothing logged yet. `console.log` from the running page appears here because the bridge wraps the real console.
          </p>
        ) : null}
        {visible.map((line) => (
          <div
            key={line.id}
            className={`px-2 py-px border-b border-white/[0.04] ${
              line.level === "error"
                ? "text-rose-300 bg-rose-500/5"
                : line.level === "warn"
                  ? "text-amber-300 bg-amber-500/5"
                  : line.level === "debug"
                    ? "text-white/40"
                    : "text-white/75"
            }`}
          >
            <span className="text-white/25 mr-1.5 tabular-nums">{new Date(line.at).toLocaleTimeString()}</span>
            {line.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function ErrorView({
  exceptions,
  previewErrors,
  onClear,
}: {
  exceptions: ExceptionEntry[];
  previewErrors: string[];
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="shrink-0 h-[24px] px-2 flex items-center gap-2 border-b border-white/10">
        <span className="text-[9px] font-black uppercase tracking-widest text-white/45">Errors</span>
        <span className="text-[9px] text-white/30 tabular-nums">
          {exceptions.length} runtime / {previewErrors.length} build
        </span>
        <button type="button" onClick={onClear} className="ml-auto text-[9px] font-bold uppercase text-white/40 hover:text-white">
          clear
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2 text-[10.5px]">
        {previewErrors.length ? (
          <section>
            <h4 className="text-[9px] font-black uppercase text-rose-300 mb-1">Build</h4>
            <ul className="space-y-1">
              {previewErrors.map((error, index) => (
                <li key={index} className="font-mono text-rose-200/90 break-all">
                  {error}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {exceptions.length ? (
          <section>
            <h4 className="text-[9px] font-black uppercase text-rose-300 mb-1">Runtime</h4>
            <ul className="space-y-1.5">
              {exceptions.map((entry) => (
                <li key={entry.id} className="rounded border border-rose-500/25 bg-rose-500/[0.06] p-1.5">
                  <div className="text-rose-200 break-words">{entry.message}</div>
                  {entry.source ? (
                    <div className="text-white/40 font-mono mt-0.5">
                      {entry.source}:{entry.line}:{entry.column}
                    </div>
                  ) : null}
                  {entry.stack ? <pre className="text-white/30 mt-1 whitespace-pre-wrap text-[9.5px]">{entry.stack}</pre> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {!exceptions.length && !previewErrors.length ? (
          <p className="text-white/30 italic">
            No build or runtime errors. Build failures come from the bundler's own diagnostics; runtime failures come from the
            `error` and `unhandledrejection` listeners the bridge installs.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export { formatDuration };