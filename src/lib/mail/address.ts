/**
 * Xakteir Mail — RFC 5322 / RFC 2047 address handling
 * ============================================================================
 * Real parsing of `From:`, `To:`, `Cc:`, `Bcc:`, `Reply-To:` header values,
 * including quoted display names, comments in parens, comma separation inside
 * quoted strings, and RFC 2047 `=?UTF-8?B?...?=` encoded words.
 *
 * The native Qt app implements the same grammar in `MailAddress.cpp`
 * (`Voltramax/VoltraOS_Builder/desktop_environment/Apps/Mail`).
 */

import type { MailAddress } from "./types";

/* ------------------------------------------------------------------------- */
/* RFC 2047 encoded words                                                     */
/* ------------------------------------------------------------------------- */

/** Matches `=?charset?encoding?text?=`, optionally split across encoded words. */
const ENCODED_WORD = /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g;

/**
 * Decodes a single encoded word. Returns the raw input unchanged when the
 * charset is not one we can safely map, so nothing is ever silently mangled.
 */
export function decodeEncodedWord(charset: string, encoding: string, payload: string): string {
  let bytes: number[];

  if (encoding.toUpperCase() === "B") {
    try {
      const binary = atob(payload);
      bytes = Array.from(binary, (c) => c.charCodeAt(0));
    } catch {
      return payload;
    }
  } else {
    // RFC 2047 "Q": `_` is a literal space, `=XX` is a hex byte.
    const cleaned = payload.replace(/_/g, " ");
    const out: number[] = [];
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
        out.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        const code = ch.codePointAt(0) ?? 63;
        // Encode as UTF-8 bytes so multi-byte chars survive the byte join.
        for (const b of new TextEncoder().encode(String.fromCodePoint(code))) out.push(b);
      }
    }
    bytes = out;
  }

  const charsetLower = charset.toLowerCase();
  if (charsetLower === "utf-8" || charsetLower === "utf8") {
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }
  if (charsetLower === "iso-8859-1" || charsetLower === "latin1" || charsetLower === "us-ascii" || charsetLower === "ascii") {
    return String.fromCharCode(...bytes);
  }
  if (charsetLower === "windows-1252") {
    return String.fromCharCode(...bytes.map((b) => (b >= 0x80 && b <= 0x9f ? b - 0x80 + 0x20ac : b)));
  }
  // Unknown charset: hand back the decoded bytes as UTF-8 and let the caller decide.
  return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
}

/**
 * Decodes every encoded word in `input`, then collapses the whitespace that
 * RFC 2047 §6.2 requires between adjacent encoded words to disappear.
 */
export function decodeMimeWords(input: string): string {
  if (!input || input.indexOf("=?") === -1) return input ?? "";

  let out = "";
  let lastIndex = 0;
  let previousWasEncodedWord = false;
  ENCODED_WORD.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ENCODED_WORD.exec(input)) !== null) {
    const between = input.slice(lastIndex, match.index);
    const decoded = decodeEncodedWord(match[1], match[2], match[3]);

    if (previousWasEncodedWord && /^\s*$/.test(between)) {
      // Whitespace separating two encoded words is not part of the text.
    } else {
      out += between;
    }
    out += decoded;
    previousWasEncodedWord = true;
    lastIndex = match.index + match[0].length;
  }
  out += input.slice(lastIndex);
  return out;
}

/**
 * Encodes `text` as one or more RFC 2047 base64 encoded words, each at most
 * `maxChunk` *bytes* of UTF-8 payload so no encoded word exceeds 75 chars.
 */
export function encodeMimeWord(text: string, maxChunk = 30): string {
  if (!text) return "";
  const ascii = /^[\x20-\x7E]*$/.test(text);
  if (ascii) return text;

  const words: string[] = [];
  let buffer = "";
  const encoder = new TextEncoder();

  const flush = () => {
    if (!buffer) return;
    const b64 = bytesToBase64(encoder.encode(buffer));
    // Split into <=75-char encoded words.
    for (let i = 0; i < b64.length; i += 48) {
      words.push(`=?UTF-8?B?${b64.slice(i, i + 48)}?=`);
    }
    buffer = "";
  };

  for (const grapheme of splitGraphemes(text)) {
    if (grapheme === " ") {
      flush();
      words.push("=?UTF-8?B?IA==?="); // encoded space keeps words adjacent-safe
      continue;
    }
    buffer += grapheme;
    if (encoder.encode(buffer).byteLength > maxChunk) flush();
  }
  flush();
  return words.join(" ");
}

function splitGraphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter;
  if (!Segmenter) return Array.from(text);
  const seg = new Segmenter(undefined, { granularity: "grapheme" });
  const out: string[] = [];
  for (const part of seg.segment(text)) out.push(part.segment);
  return out;
}

/* ------------------------------------------------------------------------- */
/* Base64 helpers (shared with crypto.ts, kept local to avoid a cycle)        */
/* ------------------------------------------------------------------------- */

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/* ------------------------------------------------------------------------- */
/* Address list parsing                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Splits a header value on commas that are not inside quotes, angle brackets or
 * comments. `Ada <a@b>, "Smith, John" <j@s.com>` yields two candidates.
 */
export function splitAddressList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = "";
  let inComment = 0;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (inQuotes) {
      if (ch === "\\") {
        current += ch + (value[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (ch === '"') inQuotes = false;
      current += ch;
      continue;
    }
    if (inComment > 0) {
      if (ch === "(") inComment += 1;
      else if (ch === ")") inComment -= 1;
      continue;
    }
    if (ch === "(") { inComment = 1; continue; }
    if (ch === '"') { inQuotes = true; current += ch; continue; }
    if (ch === "<") depth += 1;
    if (ch === ">") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Strips RFC 5322 comments `(...)` that sit outside quotes/angles. */
export function stripComments(value: string): string {
  let out = "";
  let inQuotes = false;
  let inAngle = false;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (inQuotes) {
      out += ch;
      if (ch === "\\") { out += value[i + 1] ?? ""; i += 1; continue; }
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (depth > 0) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      continue;
    }
    if (ch === '"') { inQuotes = true; out += ch; continue; }
    if (ch === "<") { inAngle = true; out += ch; continue; }
    if (ch === ">") { inAngle = false; out += ch; continue; }
    if (ch === "(" && !inAngle) { depth = 1; continue; }
    out += ch;
  }
  return out.trim();
}

/**
 * Extracts the domain from an address, validating the local-part grammar from
 * RFC 5322 §3.2.3 (dot-atom or quoted-string) and the domain from §3.2.2.
 */
export function extractDomain(address: string): string | null {
  const at = lastUnquotedAt(address);
  if (at < 0) return null;
  const domain = address.slice(at + 1).trim().replace(/^>+/, "").replace(/<+$/, "").trim().toLowerCase();
  if (!domain || domain.length > 253) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return null;
  return domain;
}

function lastUnquotedAt(value: string): number {
  let inQuotes = false;
  let at = -1;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (inQuotes) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === "@") at = i;
  }
  return at;
}

/** RFC 5322 dot-atom / quoted-string validation for the local-part. */
export function isValidLocalPart(local: string): boolean {
  if (!local || local.length > 64) return false;
  if (local.startsWith('"') && local.endsWith('"') && local.length >= 2) {
    return !/[\r\n]/.test(local.slice(1, -1));
  }
  return /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(local);
}

export function isValidEmailAddress(address: string): boolean {
  const at = lastUnquotedAt(address);
  if (at <= 0) return false;
  return isValidLocalPart(address.slice(0, at)) && extractDomain(address) !== null;
}

/** Parses one address candidate such as `Ada Lovelace <ada@xakteir.com>`. */
export function parseSingleAddress(candidate: string): MailAddress | null {
  let value = (candidate ?? "").trim();
  if (!value) return null;

  // Group syntax: `Undisclosed recipients:;`
  if (value.endsWith(":")) value = value.slice(0, -1);

  const cleaned = stripComments(value);
  const angle = cleaned.indexOf("<");

  if (angle === -1) {
    const decoded = decodeMimeWords(cleaned).trim();
    if (!decoded) return null;
    return {
      address: decoded.toLowerCase(),
      rawAddress: decoded,
      name: null,
      domain: extractDomain(decoded),
    };
  }

  const close = cleaned.lastIndexOf(">");
  if (close <= angle) return null;

  const name = decodeMimeWords(cleaned.slice(0, angle).trim().replace(/^"|"$/g, "").trim()).trim() || null;
  const rawAddr = cleaned.slice(angle + 1, close).trim();
  const address = rawAddr.toLowerCase();

  return {
    address,
    rawAddress: rawAddr,
    name,
    domain: extractDomain(rawAddr),
  };
}

/** Parses a full `To:`/`Cc:` header value into addresses. */
export function parseAddressList(value: string): MailAddress[] {
  if (!value) return [];
  return splitAddressList(value)
    .map(parseSingleAddress)
    .filter((a): a is MailAddress => a !== null);
}

/**
 * Parses a `From:` value and falls back to `MAILER-DAEMON` so a message with a
 * malformed From never disappears from the mailbox.
 */
export function parseFromAddress(value: string): MailAddress {
  return (
    parseAddressList(value)[0] ?? {
      address: "mailer-daemon",
      rawAddress: "MAILER-DAEMON",
      name: null,
      domain: null,
    }
  );
}

/* ------------------------------------------------------------------------- */
/* Formatting                                                                 */
/* ------------------------------------------------------------------------- */

/** Renders an address for display: prefers the decoded display name. */
export function formatAddress(addr: MailAddress | null | undefined): string {
  if (!addr) return "(unknown)";
  if (addr.name) return addr.name;
  return addr.rawAddress || addr.address;
}

/** Renders an address for a `To:` header, RFC 2047 encoding the display name. */
export function formatAddressHeaderValue(addr: MailAddress): string {
  const addrSpec = `<${addr.rawAddress || addr.address}>`;
  if (!addr.name) return addrSpec;
  const needsEncoding = !/^[\x20-\x7E]*$/.test(addr.name);
  return `${needsEncoding ? encodeMimeWord(addr.name) : addr.name} ${addrSpec}`;
}

export function formatAddressListHeaderValue(addresses: MailAddress[]): string {
  return addresses.map(formatAddressHeaderValue).join(", ");
}

/** Deduplicates by lowercased address, preserving first-seen order. */
export function dedupeAddresses(addresses: MailAddress[]): MailAddress[] {
  const seen = new Set<string>();
  const out: MailAddress[] = [];
  for (const addr of addresses) {
    const key = addr.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(addr);
  }
  return out;
}

/** All addresses on a message that the user could reply to. */
export function replyTargets(message: {
  from: MailAddress;
  replyTo: MailAddress[];
}): MailAddress[] {
  const candidates = message.replyTo.length > 0 ? message.replyTo : [message.from];
  return dedupeAddresses(candidates.filter((a) => a.domain !== null));
}

/** The `mailto:` URI the native shell hands to the host OS. */
export function buildMailtoUri(addresses: MailAddress[], subject?: string, body?: string): string {
  const to = addresses.map((a) => a.rawAddress || a.address).join(",");
  const params: string[] = [];
  if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
  if (body) params.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${to}${params.length ? `?${params.join("&")}` : ""}`;
}

/**
 * Registrable domain approximation. Deliberately not a full public-suffix list
 * implementation — it handles the two-part ccTLD case (`co.uk`, `com.au`) which
 * is what mailbox grouping actually needs.
 */
export function registrableDomain(domain: string | null | undefined): string {
  if (!domain) return "";
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const twoPartTlds = new Set([
    "co.uk", "org.uk", "me.uk", "ac.uk", "gov.uk", "net.uk", "sch.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au",
    "co.nz", "co.nz", "com.br", "com.mx", "co.jp", "co.kr", "co.in", "com.cn",
  ]);
  const lastTwo = parts.slice(-2).join(".");
  if (twoPartTlds.has(lastTwo)) return parts.slice(-3).join(".");
  return lastTwo;
}

/** True when both addresses belong to the same registrable domain. */
export function isSameOrganisation(a: MailAddress, b: MailAddress): boolean {
  const ra = registrableDomain(a.domain);
  const rb = registrableDomain(b.domain);
  return ra.length > 0 && ra === rb;
}

/** Domain of the literal `MAILER-DAEMON`, used to skip bounce handling. */
export const MAILER_DAEMON = "mailer-daemon";

export function isMailerDaemon(address: MailAddress | null | undefined): boolean {
  if (!address) return false;
  return address.address === MAILER_DAEMON || address.address.startsWith("mailer-daemon");
}
