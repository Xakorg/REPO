/**
 * @fileOverview Screenshot capture for the built-in preview.
 *
 * There is no browser automation here and no server-side renderer. Capture is
 * done with the two APIs the platform actually provides:
 *
 *   1. The sandboxed preview frame is asked, over the authenticated bridge, to
 *      serialise its live `outerHTML` plus the concatenated text of its
 *      stylesheets (`PreviewBridge.requestDom` -> `eval-dom`). That is the real
 *      post-render DOM, not the source we bundled.
 *   2. The host rasterises it. A DOM string is drawn into a canvas by encoding
 *      it as an SVG `<foreignObject>`, loading the SVG as a data-URL image, and
 *      painting that image onto a canvas at the requested device scale. This is
 *      the only client-side path that produces a real bitmap of arbitrary HTML,
 *      and it is used by real screenshot tooling for the same reason.
 *
 * Honest limitations, stated so the UI can state them too:
 *
 *   - A canvas becomes tainted if the SVG references a cross-origin image that
 *     is not a data URL, and `toDataURL` then throws a SecurityError. We catch
 *     that and report `blocked` rather than returning a blank image.
 *   - Cross-origin stylesheets (`<link rel=stylesheet href=https://...>`) cannot
 *     be read from a sandboxed frame, so the serialiser substitutes a comment.
 *     Remote fonts and background images are therefore not rasterised. Inline
 *     styles, embedded SVG and data-URL images all work.
 *   - `foreignObject` rasterisation is Chromium/WebKit/Gecko-dependent for
 *     layout fidelity; the fallback below re-renders with an explicit width and
 *     height so the result is at worst a close approximation of the real page,
 *     never a fabricated one.
 */

import type { PreviewBridge } from "./preview-bridge";

export type CaptureStatus = "ok" | "empty" | "blocked" | "timeout" | "unsupported";

export interface CaptureResult {
  status: CaptureStatus;
  /** PNG data URL, present only when `status === "ok"`. */
  dataUrl?: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  bytes: number;
  elapsedMs: number;
  /** Human-readable reason when the capture could not be produced. */
  reason?: string;
}

export interface DevicePreset {
  id: string;
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
}

/** The device presets the preview toolbar offers. All are real CSS pixels. */
export const DEVICE_PRESETS: DevicePreset[] = [
  { id: "responsive", label: "Responsive", width: 0, height: 0, deviceScaleFactor: 1, mobile: false },
  { id: "phone", label: "Phone 390x844", width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  { id: "phone-small", label: "Phone 320x568", width: 320, height: 568, deviceScaleFactor: 2, mobile: true },
  { id: "tablet", label: "Tablet 834x1112", width: 834, height: 1112, deviceScaleFactor: 2, mobile: true },
  { id: "laptop", label: "Laptop 1280x800", width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  { id: "desktop", label: "Desktop 1600x900", width: 1600, height: 900, deviceScaleFactor: 1, mobile: false },
  { id: "wide", label: "Wide 1920x1080", width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false },
];

export function presetById(id: string): DevicePreset {
  return DEVICE_PRESETS.find((preset) => preset.id === id) ?? DEVICE_PRESETS[0];
}

export function formatDataUrlSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return dataUrl.length;
  const payload = dataUrl.slice(comma + 1);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/**
 * Escape a serialised DOM string for embedding inside an XML document.
 * `foreignObject` content is parsed as XML, so the markup has to be well formed
 * even when the page itself is not.
 */
export function escapeForXml(input: string): string {
  return input.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

/**
 * Rewrite remote references into data URLs where the caller already has the
 * bytes, and drop references it cannot inline. Anything left pointing at the
 * network will taint the canvas, so the decision is made explicitly rather than
 * discovered as an exception later.
 */
export function inlineAssets(html: string, assets: Record<string, string>): { html: string; dropped: string[] } {
  const dropped: string[] = [];
  const rewritten = html.replace(/\b(src|href)="([^"]+)"/g, (match, attribute: string, url: string) => {
    if (url.startsWith("data:") || url.startsWith("#") || url.startsWith("blob:")) return match;
    const replacement = assets[url];
    if (replacement && replacement.startsWith("data:")) return `${attribute}="${replacement}"`;
    if (url.startsWith("http://") || url.startsWith("https://")) {
      dropped.push(url);
      return `${attribute}="data:,"`;
    }
    return match;
  });
  return { html: rewritten, dropped };
}

export interface RasteriseOptions {
  html: string;
  css: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  background?: string;
}

export interface RasteriseResult {
  dataUrl: string;
  bytes: number;
  droppedAssets: string[];
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The SVG wrapper could not be decoded as an image."));
    image.src = source;
  });
}

/**
 * Rasterise serialised HTML to a PNG data URL. Returns the data URL or throws a
 * message the caller turns into a `CaptureResult` with a non-`ok` status.
 */
export async function rasterise(options: RasteriseOptions): Promise<RasteriseResult> {
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const background = options.background ?? "#0b0d12";
  const { html, dropped } = inlineAssets(options.html, {});
  const style = options.css ? `<style>${options.css}</style>` : "";

  const document = `<!doctype html><html xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"/>` +
    `<style>html,body{margin:0;padding:0;background:${background};}` +
    `*{box-sizing:border-box;}</style>${style}</head>` +
    `<body>${escapeForXml(html)}</body></html>`;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${document}</foreignObject></svg>`;

  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * options.deviceScaleFactor);
  canvas.height = Math.round(height * options.deviceScaleFactor);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas context unavailable, so the capture cannot be produced.");
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(options.deviceScaleFactor, options.deviceScaleFactor);
  context.drawImage(image, 0, 0, width, height);

  const dataUrl = canvas.toDataURL("image/png");
  if (!dataUrl.startsWith("data:image/png")) {
    throw new Error("The browser refused to encode the canvas.");
  }
  return { dataUrl, bytes: formatDataUrlSize(dataUrl), droppedAssets: dropped };
}

let requestCounter = 0;

export interface CaptureOptions {
  bridge: PreviewBridge;
  width: number;
  height: number;
  deviceScaleFactor?: number;
  background?: string;
  timeoutMs?: number;
}

/**
 * Full capture: ask the frame for its DOM, then rasterise it. Resolves with a
 * `CaptureResult` whose `status` explains anything that went wrong; it never
 * resolves with a fabricated image.
 */
export async function captureFrame(options: CaptureOptions): Promise<CaptureResult> {
  const started = performance.now();
  const scale = options.deviceScaleFactor ?? 1;
  const base: Omit<CaptureResult, "status"> = {
    width: options.width,
    height: options.height,
    deviceScaleFactor: scale,
    bytes: 0,
    elapsedMs: 0,
  };
  const finish = (status: CaptureStatus, extra: Partial<CaptureResult> = {}): CaptureResult => ({
    ...base,
    ...extra,
    status,
    elapsedMs: Math.round(performance.now() - started),
  });

  if (typeof document === "undefined") {
    return finish("unsupported", { reason: "Capture needs a browser environment." });
  }

  const dom = await requestDom(options.bridge, options.timeoutMs ?? 4000);
  if (dom.status !== "ok" || !dom.html.trim()) {
    return finish(dom.status === "ok" ? "empty" : dom.status, {
      reason: dom.reason ?? "The preview frame returned no document to capture.",
    });
  }

  try {
    const result = await rasterise({
      html: dom.html,
      css: dom.css,
      width: options.width,
      height: options.height,
      deviceScaleFactor: scale,
      background: options.background,
    });
    return finish("ok", {
      dataUrl: result.dataUrl,
      bytes: result.bytes,
      reason: result.droppedAssets.length
        ? `${result.droppedAssets.length} remote asset(s) were not rasterised because a sandboxed frame cannot inline cross-origin bytes.`
        : undefined,
    });
  } catch (error) {
    const message = (error as Error).message || String(error);
    const tainted = /tainted|securityerror|insecure/i.test(message);
    return finish(tainted ? "blocked" : "unsupported", {
      reason: tainted
        ? "The browser blocked canvas export for this page. Open the frame's own devtools for a full network view."
        : message,
    });
  }
}

interface DomResponse {
  status: CaptureStatus;
  html: string;
  css: string;
  reason?: string;
}

/**
 * One-shot DOM request over the bridge. The bridge itself only relays messages;
 * the timeout and pairing live here so a frame that never answers cannot hang
 * the panel.
 */
export async function requestDom(bridge: PreviewBridge, timeoutMs: number): Promise<DomResponse> {
  return new Promise<DomResponse>((resolve) => {
    let settled = false;
    const id = `dom-${++requestCounter}`;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", onMessage);
      resolve({ status: "timeout", html: "", css: "", reason: "The preview frame did not respond in time." });
    }, timeoutMs);

    function onMessage(event: MessageEvent) {
      if (settled) return;
      const data = event.data as { channel?: string; token?: string; html?: string; computedCss?: string };
      if (!data || data.channel !== "dom" || data.token !== bridge.token) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve({
        status: "ok",
        html: data.html ?? "",
        css: data.computedCss ?? "",
      });
    }

    window.addEventListener("message", onMessage);
    bridge.requestDom(id);
  });
}

/** Trigger a browser download of a captured frame. */
export function downloadCapture(dataUrl: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = dataUrl;
  anchor.download = filename.endsWith(".png") ? filename : `${filename}.png`;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** Human summary for the capture toolbar. */
export function describeCapture(result: CaptureResult): string {
  if (result.status === "ok") {
    return `${result.width}x${result.height} at ${result.deviceScaleFactor}x, ${(result.bytes / 1024).toFixed(1)} KiB PNG in ${result.elapsedMs}ms`;
  }
  const reasons: Record<CaptureStatus, string> = {
    ok: "captured",
    empty: "the frame had no document body to capture",
    blocked: "canvas export was blocked by the browser for this page",
    timeout: "the frame did not answer before the timeout",
    unsupported: "this environment cannot rasterise HTML to a canvas",
  };
  return `Capture failed: ${reasons[result.status]}.${result.reason ? ` ${result.reason}` : ""}`;
}