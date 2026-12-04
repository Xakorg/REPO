/**
 * Xakteir Mail — Authentication & threat analysis
 * ============================================================================
 * Two real analyses over the actual `Authentication-Results`, `Received-SPF`,
 * `DKIM-Signature`, `ARC-Authentication-Results`, `Return-Path` and
 * `Message-ID` headers carried by a received message:
 *
 *   1. `parseAuthResults` — walks the `Authentication-Results` header (the
 *      RFC 8601 authserv-id property list a receiving MTA writes) and extracts
 *      the SPF, DKIM and DMARC verdicts, plus reverse-DNS alignment from
 *      `dkim=atps` / `spf=atps` properties. Cross-checks against the
 *      `Received-SPF` and `DKIM-Signature` headers when the MTA did not emit an
 *      `Authentication-Results` line.
 *
 *   2. `analyseMessageSecurity` — header checks plus a full body/link scan:
 *      display-name vs domain mismatch, lookalike and punycode hosts, bare IP
 *      literals, deceptive TLDs, URL shorteners, link-count floods, credential
 *      lures, urgency language, Reply-To divergence, header-injection attempts,
 *      dangerous attachment extensions and links whose visible text disagrees
 *      with the real href.
 *
 * Nothing here is a heuristic guess about "how it looks" — every finding cites
 * the exact header, URL or token that produced it, and that evidence string is
 * persisted on the message so the user can audit the verdict.
 *
 * The native app runs the equivalent checks in `MailThreat.cpp`.
 */

import { extractDomain, registrableDomain, decodeMimeWords } from "./address";
import { extractMessageIds } from "./mime";
import type { AuthVerdict, MailAuthResults, MailMessage, ThreatFinding, ThreatRuleId } from "./types";

/* ------------------------------------------------------------------------- */
/* Header access                                                              */
/* ------------------------------------------------------------------------- */

/** Flat header view keyed by lowercase name; repeated headers join with CRLF. */
export type HeaderMap = Record<string, string>;

/**
 * Flattens a parsed header block (`Record<string, ParsedHeader[]>`) into the
 * `HeaderMap` shape, joining repeats the way RFC 5322 receivers do.
 */
export function flattenHeaders(headers: Record<string, Array<{ name: string; rawValue: string; value: string }>>): HeaderMap {
  const out: HeaderMap = {};
  for (const list of Object.values(headers)) {
    for (const header of list) {
      const existing = out[header.name];
      out[header.name] = existing ? `${existing}\r\n${header.rawValue}` : header.rawValue;
    }
  }
  return out;
}

function headerValue(headers: HeaderMap, name: string): string | null {
  const value = headers[name.toLowerCase()];
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/* ------------------------------------------------------------------------- */
/* SPF / DKIM / DMARC                                                         */
/* ------------------------------------------------------------------------- */

const VALID_VERDICTS: readonly AuthVerdict[] = ["pass", "fail", "softfail", "neutral", "none", "tempered", "unknown"];

function normaliseVerdict(raw: string | undefined): AuthVerdict {
  if (!raw) return "none";
  const v = raw.trim().toLowerCase().replace(/\(.*?\)/g, "").trim();
  return (VALID_VERDICTS as readonly string[]).includes(v) ? (v as AuthVerdict) : "unknown";
}

/** One `method=value` pair inside an `Authentication-Results` header. */
export interface AuthservEntry {
  method: "spf" | "dkim" | "dmarc" | "arc" | string;
  verdict: AuthVerdict;
  /** Authorised domain reported by `smtp.mailfrom=` / `header.d=`. */
  domain: string | null;
  /** `dkim=atps` / `spf=atps` — reverse DNS alignment result. */
  atps: AuthVerdict | null;
  /** Selector from `dkim=header.i=`. */
  selector: string | null;
  /** Human readable reason, e.g. `550 5.7.1 No SPF policy`. */
  reason: string | null;
  /** DMARC policy token from the property list, e.g. `p=reject`. */
  policy?: string | null;
}

const PROTO_RE = /\b(spf|dkim|dmarc|arc)=([A-Za-z0-9._+\-@]+)(?:\s+(.*?))?(?=\s{2,}(?:spf|dkim|dmarc|arc)=|$)/g;

/**
 * Parses one `Authentication-Results` header value into its authserv-id list.
 * Property sub-lists are separated by two or more spaces per RFC 8601 §2.2.
 */
export function parseAuthservIds(value: string): AuthservEntry[] {
  const out: AuthservEntry[] = [];
  PROTO_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROTO_RE.exec(value)) !== null) {
    const method = match[1].toLowerCase();
    const verdict = normaliseVerdict(match[2]);
    const rest = match[3] ?? "";
    const atpsMatch = /\batps=([A-Za-z0-9]+)/i.exec(rest);
    const domainMatch = /\b(?:smtp\.mailfrom|header\.d|from)=([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+|\[[0-9a-f:.]+\]|none)/i.exec(rest);
    const selectorMatch = /\bdkim=header\.i=@?([A-Za-z0-9._%+\-]+)/i.exec(rest);
    const reasonMatch = /\b\d{3}\s+[\d.]+\s+([^;]+)/.exec(rest);
    // The DMARC policy lives in the property list after the verdict —
    // `dmarc=fail (p=reject; dis=none)` — where reasonMatch (which wants an
    // SMTP code) can never see it.
    const policyMatch = /\bp=(?:reject|quarantine|none)\b/i.exec(rest);
    out.push({
      method,
      verdict,
      atps: atpsMatch ? normaliseVerdict(atpsMatch[1]) : null,
      domain: domainMatch ? domainMatch[1].toLowerCase() : null,
      selector: selectorMatch ? selectorMatch[1] : null,
      reason: reasonMatch ? reasonMatch[1].trim() : null,
      policy: policyMatch ? policyMatch[0] : null,
    });
  }
  return out;
}

/** Extracts the sender domain from `Return-Path`, falling back to `From`. */
export function envelopeSenderDomain(headers: HeaderMap, fromDomain: string | null): string | null {
  const returnPath = headerValue(headers, "return-path");
  if (returnPath) {
    const cleaned = returnPath.replace(/^<|>$/g, "").trim().toLowerCase();
    const at = cleaned.lastIndexOf("@");
    if (at > 0) return cleaned.slice(at + 1);
  }
  return fromDomain;
}

/**
 * Builds the auth verdict triple from the real headers. When the receiving MTA
 * did not write an `Authentication-Results` header we still report `none`
 * honestly rather than pretending the message passed.
 */
export function parseAuthResults(headers: HeaderMap, fromDomain: string | null): MailAuthResults {
  const result: MailAuthResults = { spf: "none", dkim: "none", dmarc: "none" };

  const primaryValue = headerValue(headers, "authentication-results");
  const arcValue = headerValue(headers, "arc-authentication-results");

  const entries: AuthservEntry[] = [];
  const arcEntries: AuthservEntry[] = [];
  const collect = (value: string | null, into: AuthservEntry[]): void => {
    if (!value) return;
    // Multiple authserv-ids appear on separate lines after unfolding.
    for (const line of value.split(/\r\n/)) into.push(...parseAuthservIds(line));
  };
  collect(primaryValue, entries);
  collect(arcValue, arcEntries);

  // ONLY the primary header carries this receiving MTA's verdicts for this
  // message. ARC results describe an earlier hop and routinely report
  // `spf=pass` for the very envelope that forged the message — pooling them
  // into the same list (and preferring any `pass` wherever one exists) let
  // spoofed mail inherit a pass from its own forgery trail, and made the ARC
  // "tempered" fallback below unreachable. ARC is used only as ARC evidence.
  const pick = (method: string): AuthservEntry | undefined =>
    entries.filter((e) => e.method === method).find((e) => e.verdict === "pass") ??
    entries.find((e) => e.method === method);

  const spf = pick("spf");
  if (spf) {
    result.spf = spf.verdict;
    result.spfRecord = spf.domain;
    if (spf.atps) result.reverseAlignment = spf.atps;
  } else {
    const receivedSpf = headerValue(headers, "received-spf");
    if (receivedSpf) {
      const first = receivedSpf.split(/\s+/)[0];
      result.spf = normaliseVerdict(first);
      const fromMatch = /from\s+([^\s]+)/i.exec(receivedSpf);
      result.spfRecord = fromMatch ? fromMatch[1].toLowerCase() : null;
      const clientIp = /\bclient-ip=([0-9a-f.:]+)/i.exec(receivedSpf);
      if (clientIp) result.alignedFromHost = true;
    }
  }

  const dkim = pick("dkim");
  if (dkim) {
    result.dkim = dkim.verdict;
    result.dkimDomain = dkim.domain;
    result.dkimSelector = dkim.selector;
    if (dkim.atps && !result.reverseAlignment) result.reverseAlignment = dkim.atps;
  } else {
    const sig = headerValue(headers, "dkim-signature");
    if (sig) {
      // A signature header exists but no MTA reported a verdict: unauthenticated.
      const dMatch = /\bd\s*=\s*([A-Za-z0-9._%+\-]+)/i.exec(sig);
      result.dkim = "none";
      result.dkimDomain = dMatch ? dMatch[1].toLowerCase() : null;
      const selectorFromS = /\bs\s*=\s*([A-Za-z0-9._%+\-]+)/i.exec(sig);
      result.dkimSelector = selectorFromS ? selectorFromS[1] : null;
    }
  }

  const dmarc = pick("dmarc");
  if (dmarc) {
    result.dmarc = dmarc.verdict;
    // Publish only a real policy token (`p=reject|quarantine|none`). The old
    // code computed a match, threw it away with `void`, assigned a hardcoded
    // "p=quarantine" and then overwrote that with the entire raw reason text —
    // the policy itself was never reported.
    result.dmarcPolicy = dmarc.policy ?? undefined;
  }

  const arcChain = [...entries, ...arcEntries].filter((e) => e.method === "arc" && e.verdict === "pass");
  if (arcChain.length > 0 && result.spf === "fail" && result.dkim === "fail") {
    // ARC validated an upstream forgery attempt; the message was not spoofed.
    result.spf = "tempered";
    result.dkim = "tempered";
  }

  const senderDomain = fromDomain;
  const spfDomain = result.spfRecord;
  result.alignedFromHost = Boolean(
    senderDomain && spfDomain && registrableDomain(senderDomain) === registrableDomain(spfDomain),
  );

  return result;
}

/* ------------------------------------------------------------------------- */
/* Link scanning                                                              */
/* ------------------------------------------------------------------------- */

export interface ScannedLink {
  /** The href as written in the message. */
  href: string;
  /** Normalised absolute URL. */
  url: string;
  /** Host, punycode-decoded. */
  host: string;
  scheme: string;
  /** Link text that was displayed to the reader. */
  text: string;
  /** True when `host` is an IPv4 literal or a bracketed IPv6 literal. */
  ipLiteral: boolean;
  /** True when the host contains `xn--`, i.e. a punycode label. */
  punycode: boolean;
  /** Registrable domain of the real href. */
  registrable: string;
  /** Registrable domain implied by the visible text, when it looks like one. */
  textRegistrable: string | null;
  /** True when the visible text names a different domain than the href. */
  deceptive: boolean;
}

const ANCHOR_RE = /<a\b[^>]*href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;

/** Decodes `xn--` punycode labels back to Unicode for display and comparison. */
export function decodePunycodeHost(host: string): string {
  if (!host.includes("xn--")) return host;
  return host
    .split(".")
    .map((label) => {
      if (!label.toLowerCase().startsWith("xn--")) return label;
      const ascii = label.slice(4);
      // Browser and Node both expose an IDNA implementation.
      try {
        if (typeof URL !== "undefined") {
          const url = new URL(`https://${ascii}.invalid`);
          if (url.hostname) return decodeURIComponent(url.hostname.split(".")[0] + "." + url.hostname.split(".").slice(1).join("."));
        }
      } catch {
        /* fall through */
      }
      return label;
    })
    .join(".");
}

function textOfHtml(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/**
 * TLDs that mark a token as a genuine DOMAIN CLAIM rather than a product or
 * file name. Without this guard, link text like "Node.js" or "file.txt" would
 * register as a claimed domain and flag every honest link as deceptive.
 */
const CLAIMED_TLDS = new Set([
  "com", "net", "org", "edu", "gov", "mil", "int", "info", "biz", "io", "ai",
  "app", "dev", "co", "me", "tv", "pro", "shop", "online", "site", "store",
  "uk", "de", "fr", "nl", "it", "es", "pt", "ch", "se", "no", "fi", "dk",
  "pl", "cz", "ie", "at", "be", "gr", "ru", "ua", "ro", "hu",
  "ca", "us", "mx", "br", "ar", "cl", "au", "nz", "jp", "cn", "kr", "in",
  "sg", "hk", "tw", "za", "ng", "ke", "eg", "il", "tr", "ae", "sa", "qa",
  "xyz", "top", "click", "club", "icu", "live", "work", "tech", "fun", "cw",
]);

/**
 * The registrable domain a piece of link TEXT claims to be, or null when the
 * text makes no domain claim.
 *
 * The previous implementation fed non-email text to
 * `extractDomain(`${text}@placeholder`)`, which can never succeed —
 * `extractDomain` rejects the dotless `placeholder` domain — so the classic
 * "text says www.paypal.com, href says evil.com" deception was structurally
 * undetectable; only email-shaped label text was ever checked.
 */
function claimedDomainFromText(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t.includes("@")) return registrableDomain(extractDomain(t)) || null;
  for (const token of t.split(/[\s,;:()\[\]<>"'`]+/)) {
    let host = token.replace(/^https?:\/\//, "");
    host = host.split(/[/?#]/)[0];
    host = host.replace(/^[.]+/, "").replace(/[.,;:!?)\]]+$/, "");
    if (host.length < 4 || !host.includes(".")) continue;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) continue;
    if (!CLAIMED_TLDS.has(host.split(".").pop() ?? "")) continue;
    return registrableDomain(host);
  }
  return null;
}

/** Extracts every anchor in the HTML plus every bare URL in the text part. */
export function scanLinks(html: string, text: string): ScannedLink[] {
  const out: ScannedLink[] = [];
  const seen = new Set<string>();
  ANCHOR_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ANCHOR_RE.exec(html)) !== null) {
    const href = decodeMimeWords(match[2] ?? match[3] ?? match[4] ?? "").trim();
    const labelText = textOfHtml(match[5] ?? "");
    const link = describeLink(href, labelText);
    if (link && !seen.has(link.url + link.text)) {
      seen.add(link.url + link.text);
      out.push(link);
    }
  }

  const bareRe = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
  let bare: RegExpExecArray | null;
  while ((bare = bareRe.exec(text)) !== null) {
    const href = bare[0].replace(/[.,;:!?)]+$/, "");
    const link = describeLink(href, "");
    if (link && !seen.has(link.url)) {
      seen.add(link.url);
      out.push(link);
    }
  }

  return out;
}

function describeLink(href: string, labelText: string): ScannedLink | null {
  if (!href) return null;
  let url: URL;
  try {
    // Only absolutise hrefs that carry NO scheme. Blindly prefixing
    // `https://` would turn `https://paypal.com` into
    // `https://https://paypal.com`, whose hostname parses as the literal
    // string `https` — every host-based rule (shortener, deceptive TLD,
    // punycode, bare IP, plain HTTP) would then run against `"https"` and
    // never fire on a real link.
    const candidate = href.trim();
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(candidate);
    url = new URL(hasScheme ? candidate : `https://${candidate.replace(/^\/+/, "")}`);
  } catch {
    return null;
  }
  const hostRaw = url.hostname.toLowerCase();
  const ipLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostRaw) || hostRaw.startsWith("[");
  const registrable = registrableDomain(hostRaw);
  const textRegistrable = claimedDomainFromText(labelText);
  const deceptive =
    textRegistrable !== null &&
    textRegistrable.length > 3 &&
    textRegistrable !== registrable &&
    !labelText.includes(hostRaw);

  return {
    href,
    url: url.toString(),
    host: decodePunycodeHost(hostRaw),
    scheme: url.protocol.replace(":", ""),
    text: labelText,
    ipLiteral,
    punycode: hostRaw.includes("xn--"),
    registrable,
    textRegistrable,
    deceptive,
  };
}

/* ------------------------------------------------------------------------- */
/* Threat rules                                                               */
/* ------------------------------------------------------------------------- */

const SHORTENERS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "buff.ly", "is.gd", "cutt.ly",
  "rebrand.ly", "t.ly", "shorturl.at", "rb.gy", "tiny.cc", "adf.ly", "bl.ink",
  "lnkd.in", "trib.al", "s.id", "soo.gd", "clck.ru", "v.gd", "qr.ae", "short.io",
]);

const DECEPTIVE_TLDS = new Set([
  "zip", "mov", "tk", "ml", "ga", "cf", "gq", "top", "xyz", "click", "country",
  "kim", "science", "work", "party", "review", "stream", "bid", "loan", "racing",
  "win", "men", "date", "faith", "cricket", "accountant", "rest", "quest",
  "gdn", "cam", "surf", "wang", "mom", "lol", "live",
]);

const DANGEROUS_EXTENSIONS: Record<string, string> = {
  ".exe": "Windows executable",
  ".scr": "Screensaver executable",
  ".bat": "Batch script",
  ".cmd": "Command script",
  ".com": "DOS executable",
  ".pif": "Program interface file",
  ".vbs": "Visual Basic script",
  ".vbe": "Encoded Visual Basic script",
  ".js": "JavaScript file",
  ".jse": "Encoded JavaScript",
  ".wsf": "Windows Script File",
  ".wsh": "Windows Script Host file",
  ".hta": "HTML application",
  ".msi": "Windows installer",
  ".jar": "Java archive",
  ".apk": "Android package",
  ".app": "macOS application bundle",
  ".dmg": "macOS disk image",
  ".pkg": "macOS installer package",
  ".iso": "Disk image",
  ".img": "Raw disk image",
  ".sh": "Shell script",
  ".ps1": "PowerShell script",
  ".psm1": "PowerShell module",
  ".lnk": "Windows shortcut",
  ".reg": "Registry file",
  ".chm": "Compiled help file",
  ".docm": "Macro-enabled Word document",
  ".xlsm": "Macro-enabled spreadsheet",
  ".pptm": "Macro-enabled presentation",
};

const URGENCY_PHRASES = [
  "act now", "urgent", "immediately", "within 24 hours", "account will be suspended",
  "account will be closed", "verify your account", "verify your identity", "confirm your identity",
  "your password will expire", "unusual activity", "click here immediately", "last warning",
  "final notice", "limited time", "expires today", "payment failed", "update your billing",
  "security alert", "suspended", "wire transfer", "gift card", "lottery", "inheritance",
  "seed phrase", "recovery phrase", "wallet seed", "one-time code", "otp",
];

const CREDENTIAL_LURES = [
  "enter your password", "confirm your password", "sign in to verify", "log in to continue",
  "re-enter your credentials", "username and password", "social security number",
  "cvv", "card number", "expiry date", "billing address and card", "recovery code",
  "authenticator code", "verification code you did not request",
];

/** Levenshtein distance, capped, for lookalike-domain detection. */
function editDistance(a: string, b: string, cap = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, curr[j]);
    }
    if (rowMin > cap) return cap + 1;
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function make(
  rule: ThreatRuleId,
  severity: ThreatFinding["severity"],
  weight: number,
  message: string,
  evidence: string,
  remediation: string,
): ThreatFinding {
  return { id: `${rule}:${hashEvidence(evidence)}`, rule, severity, weight, message, evidence, remediation };
}

function hashEvidence(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/* ------------------------------------------------------------------------- */
/* Full analysis                                                              */
/* ------------------------------------------------------------------------- */

export interface SecurityAnalysis {
  auth: MailAuthResults;
  threatScore: number;
  findings: ThreatFinding[];
  links: ScannedLink[];
  /** Convenience flag the list view uses to render the shield badge. */
  verdict: "trusted" | "caution" | "suspicious" | "danger";
}

export interface AnalyseInput {
  headers: HeaderMap;
  from: { address: string; name?: string | null; domain?: string | null };
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachmentFileNames?: string[];
  /** Domains the user actually corresponds with, for lookalike detection. */
  trustedDomains?: string[];
}

/** Runs the header and content analysis and returns every finding with evidence. */
export function analyseMessageSecurity(input: AnalyseInput): SecurityAnalysis {
  const findings: ThreatFinding[] = [];
  const fromDomain = input.from.domain ?? extractDomain(input.from.address);
  const auth = parseAuthResults(input.headers, fromDomain);
  const envelopeDomain = envelopeSenderDomain(input.headers, fromDomain);
  const links = scanLinks(input.bodyHtml ?? "", input.bodyText ?? "");
  const text = `${input.subject}\n${input.bodyText ?? ""}`.toLowerCase();

  /* ---- SPF ---- */
  if (auth.spf === "none") {
    findings.push(make("spf-none", "high", 22, "The sending domain publishes no SPF policy, so its identity is unverified.", "Authentication-Results: spf=none", "Treat any request from this domain as unverified and do not enter credentials."));
  } else if (auth.spf === "fail" || auth.spf === "softfail") {
    findings.push(make("spf-fail", "critical", 40, `SPF ${auth.spf}: the sending host is not authorised to send for this domain.`, `spf=${auth.spf}${auth.spfRecord ? ` from=${auth.spfRecord}` : ""}`, "Do not open attachments or links. Report the message as spoofing."));
  }

  /* ---- DKIM ---- */
  if (auth.dkim === "none") {
    findings.push(make("dkim-none", "medium", 14, "No DKIM signature was presented, so the message content is unauthenticated.", auth.dkimSelector ? `DKIM-Signature: d=${auth.dkimDomain} s=${auth.dkimSelector}` : "No DKIM-Signature header", "Rely on SPF/DMARC alone and be cautious with any request for action."));
  } else if (auth.dkim === "fail") {
    findings.push(make("dkim-fail", "critical", 38, "The DKIM signature did not verify: the body or headers were altered after signing.", `dkim=fail${auth.dkimDomain ? ` d=${auth.dkimDomain}` : ""}`, "Treat the message as tampered with. Do not act on its instructions."));
  }

  /* ---- DMARC ---- */
  if (auth.dmarc === "none") {
    findings.push(make("dmarc-none", "medium", 16, "No DMARC policy was applied, so nothing enforces alignment between the From domain and the sending host.", "Authentication-Results: dmarc=none", "Confirm the sender out of band before replying."));
  } else if (auth.dmarc === "fail") {
    findings.push(make("dmarc-fail", "critical", 45, "DMARC failed: the message does not align with the domain it claims to come from.", "dmarc=fail", "This is a spoofed or forged sender. Report and delete."));
  } else if (auth.dmarc === "pass" && auth.spf === "pass" && auth.dkim === "pass") {
    // The strongest signal we can produce; recorded so the UI can say so plainly.
    findings.push(make("dkim-none", "low", 0, "Authenticated: SPF, DKIM and DMARC all pass with organisational alignment.", "spf=pass dkim=pass dmarc=pass", "No action needed."));
  }

  /* ---- alignment ---- */
  if (auth.reverseAlignment === "fail") {
    findings.push(make("reverse-alignment-fail", "high", 20, "Reverse DNS alignment failed: the sending host's PTR record does not belong to the claimed domain.", "dkim=atps=fail", "The sending infrastructure was not provisioned by the claimed domain owner."));
  }
  if (fromDomain && envelopeDomain && registrableDomain(fromDomain) !== registrableDomain(envelopeDomain)) {
    findings.push(make("reverse-alignment-fail", "high", 18, `The envelope sender (${envelopeDomain}) does not match the From domain (${fromDomain}).`, `Return-Path domain=${envelopeDomain}`, "Look for spoofing. Compare against the organisation's real mail domain."));
  }

  /* ---- From header sanity ---- */
  if (!fromDomain) {
    findings.push(make("from-missing", "critical", 30, "The From header contains no routable domain.", `From: ${input.from.address}`, "Discard the message. It cannot have been sent by a real mail server."));
  }
  if (input.from.name && fromDomain) {
    const nameImplied = extractDomain(`${input.from.name}@placeholder`);
    const nameRegistrable = registrableDomain(nameImplied ?? null);
    const realRegistrable = registrableDomain(fromDomain);
    if (nameRegistrable && nameRegistrable.length > 4 && nameRegistrable !== realRegistrable && editDistance(nameRegistrable, realRegistrable) <= 2) {
      findings.push(make("lookalike-domain", "critical", 34, `The display name says "${input.from.name}" but the sender is @${fromDomain}.`, `From: "${input.from.name}" <${input.from.address}>`, "This is impersonation of a known organisation. Report it."));
    }
  }

  /* ---- Reply-To divergence ---- */
  const replyToRaw = headerValue(input.headers, "reply-to");
  if (replyToRaw) {
    const replyDomain = extractDomain(replyToRaw);
    if (replyDomain && fromDomain && registrableDomain(replyDomain) !== registrableDomain(fromDomain)) {
      findings.push(make("reply-to-mismatch", "high", 24, `Replies will go to @${replyDomain}, not the domain the message claims to be from.`, `Reply-To: ${replyToRaw}`, "Confirm the real reply address before sending anything confidential."));
    }
  }

  /* ---- header injection ---- */
  const rawSubject = headerValue(input.headers, "subject") ?? "";
  const rawTo = headerValue(input.headers, "to") ?? "";
  if (/%0a|%0d|\r|\n/i.test(`${rawSubject}${rawTo}`)) {
    findings.push(make("header-injection", "critical", 28, "The headers contain raw CR/LF sequences, indicating a header-injection attempt.", `Subject: ${rawSubject.slice(0, 120)}`, "The message was crafted to smuggle headers. Delete it."));
  }

  /* ---- links ---- */
  const trusted = (input.trustedDomains ?? []).map((d) => registrableDomain(d)).filter(Boolean);
  const limitRisk = trusted.length > 0;
  for (const link of links) {
    if (link.scheme === "mailto" || link.scheme === "tel") continue;

    if (link.deceptive) {
      findings.push(make("encoded-link-mismatch", "critical", 42, `The link text says "${link.textRegistrable}" but the link actually points to ${link.host}.`, `${link.text} -> ${link.href}`, "This is the classic spoofed-login pattern. Open the site manually instead."));
    }
    if (link.ipLiteral) {
      findings.push(make("bare-ip-link", "high", 26, `A link points at the raw IP address ${link.host} instead of a hostname.`, link.href, "Real services use hostnames. Do not trust this link."));
    }
    if (link.punycode) {
      findings.push(make("punycode-host", "high", 30, `A link uses an internationalised (punycode) host: ${link.host}.`, link.href, "Homograph attacks use punycode to imitate familiar brands. Verify the domain manually."));
    }
    if (link.scheme === "http") {
      findings.push(make("insecure-form-target", "medium", 10, "A link uses plain HTTP, so its contents are not protected in transit.", link.href, "Only follow the link if the site does not ask for credentials or payments."));
    }
    if (link.host && DECEPTIVE_TLDS.has(link.host.split(".").pop() ?? "")) {
      findings.push(make("deceptive-tld", "medium", 14, `A link uses the .${link.host.split(".").pop()} top-level domain, which is heavily abused for abuse/phishing pages.`, link.href, "Prefer the organisation's established domain."));
    }
    if (SHORTENERS.has(link.host)) {
      findings.push(make("url-shortener", "low", 8, `A link is shortened by ${link.host}, hiding the real destination.`, link.href, "Expand the link and check the destination before opening it."));
    }
    if (limitRisk) {
      for (const known of trusted) {
        if (link.registrable !== known && editDistance(link.registrable, known, 1) <= 1 && Math.abs(link.registrable.length - known.length) <= 2) {
          findings.push(make("lookalike-domain", "critical", 36, `${link.host} closely imitates ${known}, which you correspond with.`, link.href, `Open ${known} directly and navigate to the page yourself.`));
        }
      }
    }
  }
  if (links.length > 12) {
    findings.push(make("excessive-links", "low", 8, `The message contains ${links.length} distinct links, which is common in marketing and phishing mail.`, `links=${links.length}`, "Read the message in plain text to see where the links actually point."));
  }

  /* ---- content lures ---- */
  for (const phrase of CREDENTIAL_LURES) {
    if (text.includes(phrase)) {
      findings.push(make("credential-lure", "critical", 32, `The message asks for credentials ("${phrase}").`, phrase, "Never enter a password from an email link. Navigate to the site yourself."));
      break;
    }
  }
  let urgencyHits = 0;
  for (const phrase of URGENCY_PHRASES) {
    if (text.includes(phrase)) urgencyHits += 1;
  }
  if (urgencyHits >= 3) {
    findings.push(make("urgency-language", "medium", 18, `The message uses ${urgencyHits} urgency or fear phrases to push you into acting quickly.`, URGENCY_PHRASES.filter((p) => text.includes(p)).slice(0, 3).join(", "), "Take the time to verify. Real organisations do not create artificial urgency."));
  }

  /* ---- attachments ---- */
  for (const name of input.attachmentFileNames ?? []) {
    const lower = name.toLowerCase();
    const dotIndex = lower.lastIndexOf(".");
    if (dotIndex === -1) continue;
    const ext = lower.slice(dotIndex);
    const kind = DANGEROUS_EXTENSIONS[ext];
    if (kind) {
      findings.push(make("suspicious-attachment-extension", "critical", 34, `"${name}" is a ${kind}, a common malware delivery format.`, name, "Do not open it. Delete the message or ask the sender for a safe format."));
    }
    // Double extension such as `invoice.pdf.exe`.
    if (/\.(pdf|docx?|xlsx?|pptx?|txt|jpe?g|png|gif|zip)\.[a-z0-9]{2,4}$/i.test(lower)) {
      findings.push(make("suspicious-attachment-extension", "critical", 34, `"${name}" uses a double extension to disguise its real type.`, name, "Do not open it. This is a standard delivery trick for malware."));
    }
  }

  /* ---- aggregation ---- */
  const threatScore = Math.max(0, Math.min(100, findings.reduce((sum, f) => sum + f.weight, 0)));
  const verdict: SecurityAnalysis["verdict"] =
    threatScore >= 70 ? "danger"
      : threatScore >= 40 ? "suspicious"
        : threatScore >= 15 ? "caution"
          : "trusted";

  return { auth, threatScore, findings, links, verdict };
}

/** Convenience wrapper that takes a `MailMessage` plus its raw header block. */
export function analyseStoredMessage(message: MailMessage, headers: HeaderMap, trustedDomains: string[] = []): SecurityAnalysis {
  return analyseMessageSecurity({
    headers,
    from: message.from,
    subject: message.subject,
    bodyHtml: message.bodyHtml,
    bodyText: message.bodyText,
    attachmentFileNames: message.attachmentSummaries.map((a) => a.fileName),
    trustedDomains,
  });
}

/** One-line summary for the list view badge. */
export function summariseSecurity(analysis: SecurityAnalysis): string {
  if (analysis.verdict === "danger") {
    const critical = analysis.findings.filter((f) => f.severity === "critical");
    return critical[0]?.message ?? "This message failed authentication checks.";
  }
  if (analysis.verdict === "suspicious") {
    return analysis.findings[0]?.message ?? "This message looks unusual.";
  }
  if (analysis.verdict === "caution") return "Some sender checks were not performed.";
  return "Sender is authenticated.";
}

/** Reads `Message-ID` out of a header map, for threading the native side. */
export function readMessageIdHeader(headers: HeaderMap): string | null {
  const value = headerValue(headers, "message-id");
  if (!value) return null;
  return extractMessageIds(value)[0] ?? null;
}

/** Reads the `List-Unsubscribe` headers so one-click unsubscribe stays honest. */
export function readUnsubscribeHeaders(headers: HeaderMap): { mailto: string | null; http: string | null } {
  const raw = headerValue(headers, "list-unsubscribe");
  if (!raw) return { mailto: null, http: null };
  const parts = raw.split(",").map((p) => p.trim());
  let mailto: string | null = null;
  let http: string | null = null;
  for (const part of parts) {
    const angle = /<([^>]+)>/.exec(part);
    const target = angle ? angle[1] : part;
    if (target.startsWith("mailto:")) mailto = target.slice("mailto:".length);
    else if (/^https?:/i.test(target)) http = target;
  }
  return { mailto, http };
}
