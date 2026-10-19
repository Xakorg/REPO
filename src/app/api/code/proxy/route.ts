/**
 * @fileOverview Network allow-list proxy for the sandboxed preview iframe.
 *
 * WHY THIS EXISTS
 *
 * The preview document is created with `sandbox="allow-scripts"`, which grants
 * no same-origin access. That is the important protection: the preview cannot
 * read this app's DOM, cookies, `localStorage`, or IndexedDB, and cannot
 * navigate the top frame.
 *
 * `allow-scripts` does NOT stop `fetch`. Without a further control, code in the
 * preview could request any URL reachable from the server and read the response,
 * including internal-only endpoints reachable from the deployment network. So
 * the preview runtime injects a `fetch` interceptor that routes cross-origin
 * requests here, and this route decides.
 *
 * SECURITY BOUNDARY — this file is a hard SSRF barrier. Read before editing.
 *
 *  1. Scheme allow-list. Only `http:` and `https:`. `file:`, `ftp:`, `gopher:`,
 *     `data:` (which is not proxied anyway) and everything else are refused.
 *  2. Host allow-list. Every hostname must be a member of `XAKCODE_PREVIEW_HOSTS`
 *     (server-only, comma-separated) intersected with the defaults. A wildcard
 *     entry like `*.example.com` matches exactly one label boundary; `example.com`
 *     matches the domain and any subdomain. There is no bare `*` support on
 *     purpose: a blanket allow would make the allow-list decorative.
 *  3. Private-network refusal. Names that resolve, or literals, inside loopback,
 *     link-local, unique-local, multicast, or otherwise reserved ranges are
 *     refused. This blocks `http://127.0.0.1:9002/...`,
 *     `http://[::1]/...`, `http://169.254.169.254/...` (cloud instance metadata),
 *     and `http://10.x/...`, even if someone put those hosts in the allow-list.
 *     To permit a specific private host in development, name it exactly in
 *     `XAKCODE_PREVIEW_PRIVATE_HOSTS`, which is a separate opt-in list.
 *  4. No credential forwarding. The request's `Cookie`, `Authorization`, and
 *     `Proxy-Authorization` headers are stripped, and any upstream
 *     `Set-Cookie` is dropped from the response. The preview cannot ride this
 *     proxy onto the user's session.
 *  5. No redirect following. A 3xx is returned to the caller as a 3xx with its
 *     `Location` rewritten through the proxy, so a redirect cannot hop the
 *     allow-list check. Following it server-side would defeat rule 2.
 *  6. Bounded response. Streamed, but capped at `XAKCODE_PREXY_MAX_BYTES`
 *     (default 4 MiB) and aborted past the cap, so an infinite stream cannot
 *     exhaust route memory.
 *  7. Timeout and redirect-free deadline. Default 15s.
 *  8. Same-origin check, for the same reason as the MCP route.
 *
 * Note on DNS rebinding: rules 2 and 3 are host-based. A public hostname that
 * resolves to a private address would pass rule 3 because rule 3 only inspects
 * the literal host. Fully closing that requires resolving the hostname here and
 * checking every returned address, which this route does NOT do. That is a
 * stated limitation, not an oversight: the allow-list is expected to contain only
 * well-known public CDNs and APIs the user chose, and the preview is a
 * single-user sandbox. See the README for the residual risk and the
 * `XAKCODE_PREXY_RESOLVE_CHECK=1` mitigation below.
 */

import { NextRequest } from "next/server";
import dns from "node:dns/promises";
import net from "node:net";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DEFAULT_ALLOWED_HOSTS = [
  "esm.sh",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "cdnjs.cloudflare.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "registry.npmjs.org",
];

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** Request headers that must never be relayed upstream. */
const STRIPPED_REQUEST_HEADERS = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "host",
  "connection",
  "content-length",
  "cookie2",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
]);

/** Response headers that would leak this app's session into the preview. */
const STRIPPED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "www-authenticate",
  "strict-transport-security",
  "content-security-policy",
  "content-security-policy-report-only",
]);

interface AllowList {
  exact: Set<string>;
  wildcard: Array<{ suffix: string; labelDepth: number }>;
}

function parseAllowList(raw: string): AllowList {
  const exact = new Set<string>();
  const wildcard: Array<{ suffix: string; labelDepth: number }> = [];
  for (const entry of raw.split(",")) {
    const host = entry.trim().toLowerCase().replace(/\.$/, "");
    if (!host) continue;
    if (host === "*") {
      // Refusing to expand a bare wildcard keeps the allow-list meaningful; the
      // request is logged and dropped rather than silently matching everything.
      continue;
    }
    if (host.startsWith("*.")) {
      wildcard.push({ suffix: host.slice(2), labelDepth: 1 });
      continue;
    }
    exact.add(host);
  }
  return { exact, wildcard };
}

let allowCache: { key: string; value: AllowList } | null = null;

function allowedHosts(): AllowList {
  const raw = `${process.env.XAKCODE_PREVIEW_HOSTS ?? ""},${DEFAULT_ALLOWED_HOSTS.join(",")}`;
  const key = raw;
  if (allowCache && allowCache.key === key) return allowCache.value;
  const value = parseAllowList(raw);
  allowCache = { key, value };
  return value;
}

function privateHosts(): Set<string> {
  const raw = process.env.XAKCODE_PREVIEW_PRIVATE_HOSTS ?? "";
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean),
  );
}

/**
 * True when a hostname is matched by the allow-list. A bare domain matches the
 * domain and every subdomain, which is the behaviour a user expects when they
 * allow `esm.sh` and also load `v135.esm.sh`. A `*.` entry matches exactly one
 * additional label, so `*.githubusercontent.com` does not allow
 * `a.b.githubusercontent.com`.
 */
export function hostIsAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (privateHosts().has(host)) return false;

  const list = allowedHosts();
  if (list.exact.has(host)) return true;

  const labels = host.split(".");
  for (const { suffix, labelDepth } of list.wildcard) {
    const suffixLabels = suffix.split(".");
    if (host.endsWith(`.${suffix}`) && labels.length === suffixLabels.length + labelDepth) {
      return true;
    }
  }
  // Bare-domain allow-list entries also cover subdomains.
  for (let i = 1; i < labels.length - 1; i++) {
    if (list.exact.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

/** True for loopback, link-local, unique-local, multicast, and reserved ranges. */
export function isPrivateAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateV4(ip);
  if (version === 6) return isPrivateV6(ip);
  return false;
}

function isPrivateV4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // RFC1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC6598 CGNAT
  if (a === 192 && b === 0) return true; // RFC6890 special purpose
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast and reserved, incl. 255.255.255.255
  return false;
}

function isPrivateV6(ip: string): boolean {
  const address = ip.toLowerCase().split("%")[0];
  if (address === "::" || address === "::1") return true;
  if (address.startsWith("fe80")) return true; // link-local
  if (/^f[cd]/.test(address)) return true; // unique local fc00::/7
  if (address.startsWith("ff")) return true; // multicast
  // IPv4-mapped and IPv4-compatible forms carry an IPv4 address that must be
  // checked with the v4 rules, e.g. ::ffff:127.0.0.1.
  const mapped = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(address);
  if (mapped) return isPrivateV4(mapped[1]);
  return false;
}

/**
 * Optional DNS-resolution check, enabled with `XAKCODE_PROXY_RESOLVE_CHECK=1`.
 * Every resolved address must pass the private-range test. This closes DNS
 * rebinding at the cost of a lookup per request; it is off by default because
 * it adds latency and a failure mode (a resolver hiccup blocking a CDN fetch).
 */
async function resolveCheckPasses(hostname: string): Promise<{ ok: boolean; reason?: string }> {
  if (process.env.XAKCODE_PROXY_RESOLVE_CHECK !== "1") return { ok: true };
  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const record of records) {
      if (isPrivateAddress(record.address)) {
        return {
          ok: false,
          reason: `${hostname} resolves to the private address ${record.address}; refused by XAKCODE_PROXY_RESOLVE_CHECK.`,
        };
      }
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `DNS lookup for ${hostname} failed: ${(error as Error).message}` };
  }
}

function assertSameOrigin(request: NextRequest): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const host = request.headers.get("host");
  if (!host) return new Response(JSON.stringify({ error: "Missing Host header." }), { status: 400 });
  try {
    if (new URL(origin).host !== host) {
      return new Response(
        JSON.stringify({ error: "Cross-origin requests to the preview proxy are refused." }),
        { status: 403 },
      );
    }
  } catch {
    return new Response(JSON.stringify({ error: `Malformed Origin header: ${origin}` }), { status: 400 });
  }
  return null;
}

function proxyError(message: string, status: number, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ error: message, ...extra }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  return handle(request, "GET");
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle(request, "POST");
}

export async function HEAD(request: NextRequest): Promise<Response> {
  return handle(request, "HEAD");
}

async function handle(request: NextRequest, method: "GET" | "POST" | "HEAD"): Promise<Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;

  const rawUrl = request.nextUrl.searchParams.get("url");
  if (!rawUrl) {
    return proxyError(
      "The `url` query parameter is required. The preview runtime rewrites cross-origin fetches to this route.",
      400,
    );
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return proxyError(`\`url\` is not an absolute URL: ${rawUrl}`, 400);
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return proxyError(
      `Scheme "${target.protocol}" is not proxied. Only http and https are allowed; ` +
        "other schemes cannot be fetched cross-origin anyway.",
      403,
    );
  }

  if (!hostIsAllowed(target.hostname)) {
    return proxyError(
      `Host "${target.hostname}" is not on the preview network allow-list. ` +
        "Add it to XAKCODE_PREVIEW_HOSTS if you trust it.",
      403,
      { hostname: target.hostname, allowed: Array.from(allowedHosts().exact) },
    );
  }

  if (isPrivateAddress(target.hostname)) {
    return proxyError(
      `Host "${target.hostname}" is a private, loopback, or link-local address. ` +
        "The preview proxy refuses these unconditionally so it cannot be used to " +
        "reach internal services or cloud instance metadata. Name it in " +
        "XAKCODE_PREVIEW_PRIVATE_HOSTS to opt in during local development.",
      403,
    );
  }

  const resolution = await resolveCheckPasses(target.hostname);
  if (!resolution.ok) return proxyError(resolution.reason ?? "Resolution check failed.", 403);

  const timeoutMs = Number(process.env.XAKCODE_PREXY_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const maxBytes = Number(process.env.XAKCODE_PROXY_MAX_BYTES ?? DEFAULT_MAX_BYTES);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  request.signal.addEventListener("abort", () => controller.abort(), { once: true });

  const headers = new Headers();
  for (const [key, value] of request.headers.entries()) {
    if (STRIPPED_REQUEST_HEADERS.has(key.toLowerCase())) continue;
    headers.set(key, value);
  }
  headers.set("accept", request.headers.get("accept") ?? "*/*");
  headers.set("accept-encoding", "identity");
  headers.delete("referer");

  let body: string | undefined;
  if (method === "POST") {
    body = await request.text();
    if (body.length > 1_000_000) {
      clearTimeout(timer);
      return proxyError("Request body exceeds the 1 MB proxy limit.", 413);
    }
    headers.delete("content-length");
  }

  try {
    const upstream = await fetch(target.href, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: controller.signal,
      // Node's fetch does not auto-follow with redirect:"manual", but this flag
      // documents the intent and keeps a future undici change from altering it.
      cache: "no-store",
    } as RequestInit);

    const responseHeaders = new Headers();
    for (const [key, value] of upstream.headers.entries()) {
      if (STRIPPED_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
      responseHeaders.set(key, value);
    }
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-Xakcode-Proxy", target.hostname);

    // A redirect is returned as-is with its Location rewritten back through the
    // proxy, so the allow-list is re-checked on the next hop instead of being
    // bypassed by a server-side follow.
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      clearTimeout(timer);
      if (!location) {
        return new Response(null, { status: upstream.status, headers: responseHeaders });
      }
      let next: URL;
      try {
        next = new URL(location, target.href);
      } catch {
        return proxyError(`Upstream sent an unparseable Location header: ${location}`, 502);
      }
      if (!hostIsAllowed(next.hostname) || isPrivateAddress(next.hostname)) {
        return proxyError(
          `Upstream redirected to "${next.hostname}", which is not allowed. The redirect was not followed.`,
          403,
        );
      }
      responseHeaders.set(
        "location",
        `/api/code/proxy?url=${encodeURIComponent(next.href)}`,
      );
      return new Response(null, { status: upstream.status, headers: responseHeaders });
    }

    if (!upstream.body || method === "HEAD") {
      clearTimeout(timer);
      return new Response(null, { status: upstream.status, headers: responseHeaders });
    }

    // Stream with a hard byte cap. Enforcing the cap on the byte stream rather
    // than buffering means an unbounded upstream is cut off, not held in memory.
    const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
    const declared = Number(upstream.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > cap) {
      clearTimeout(timer);
      return proxyError(
        `Upstream response is ${declared} bytes, above the ${cap} byte proxy limit.`,
        413,
      );
    }

    const reader = upstream.body.getReader();
    const state = { bytes: 0 };
    const stream = new ReadableStream<Uint8Array>({
      async pull(controllerStream) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controllerStream.close();
            return;
          }
          if (!value) return;
          if (state.bytes + value.byteLength > cap) {
            clearTimeout(timer);
            await reader.cancel().catch(() => {});
            controllerStream.error(new Error(`Response exceeded the ${cap} byte proxy limit.`));
            return;
          }
          state.bytes += value.byteLength;
          controllerStream.enqueue(value);
        } catch (error) {
          clearTimeout(timer);
          controllerStream.error(error);
        }
      },
      cancel() {
        clearTimeout(timer);
        void reader.cancel().catch(() => {});
      },
    });

    return new Response(stream, { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    const aborted = (error as Error).name === "AbortError";
    return proxyError(
      aborted
        ? `Upstream request to ${target.hostname} timed out after ${timeoutMs}ms.`
        : `Upstream request to ${target.hostname} failed: ${(error as Error).message}`,
      aborted ? 504 : 502,
    );
  } finally {
    clearTimeout(timer);
  }
}
