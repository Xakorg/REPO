/**
 * Xakteir Mail — MIME construction & parsing
 * ============================================================================
 * Real RFC 2045 / 2046 / 2047 / 5322 handling. This module builds the exact
 * byte stream that gets handed to a delivery adapter and parses raw MIME back
 * into the `MailMessage` shape.
 *
 * Supported on the way out:
 *   - header folding at 78 columns (RFC 5322 §2.1.1)
 *   - RFC 2047 encoded words for display names, subjects and filenames
 *   - `multipart/alternative` (text + html) and `multipart/mixed` with
 *     attachments; `multipart/related` for inline `cid:` images
 *   - `Content-Transfer-Encoding`: 7bit, quoted-printable, base64
 *   - `Message-ID`, `Date`, `References`, `In-Reply-To`, `MIME-Version`
 *
 * Supported on the way in:
 *   - header block unfolding, RFC 2047 decoding, case-insensitive header names
 *   - `multipart/*` boundary splitting with nested multipart recursion
 *   - base64 / quoted-printable / 7bit / 8bit / binary decoding
 *   - `Content-Disposition: attachment` capture with filename + size
 *
 * The Qt implementation lives in `MailMime.h` / `MailMime.cpp`.
 */

import {
  base64ToBytes,
  bytesToBase64,
  decodeMimeWords,
  dedupeAddresses,
  encodeMimeWord,
  formatAddressHeaderValue,
  parseAddressList,
  parseFromAddress,
} from "./address";
import type { MailAddress, MailAttachment, MailMessage } from "./types";

/* ------------------------------------------------------------------------- */
/* Low-level transfer encodings                                               */
/* ------------------------------------------------------------------------- */

/** RFC 2045 §6.7 quoted-printable. Soft line breaks at 76 chars. */
export function encodeQuotedPrintable(input: string, eol = "\r\n"): string {
  const bytes = new TextEncoder().encode(input);
  const out: string[] = [];
  let line = "";

  const flush = () => {
    out.push(line.replace(/[ \t]+$/, ""));
    line = "";
  };

  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    const ch = String.fromCharCode(b);
    const printable = b >= 33 && b <= 126 && b !== 61;
    const spaceLike = b === 32 || b === 9;

    if (printable) {
      line += ch;
    } else if (spaceLike) {
      line += ch;
    } else {
      line += `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }

    if (line.length >= 73) {
      // Leave room for the trailing soft break "=".
      line += "=";
      flush();
    }
  }
  flush();
  return out.join(eol);
}

export function decodeQuotedPrintable(input: string): string {
  const withoutSoftBreaks = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < withoutSoftBreaks.length; i += 1) {
    if (withoutSoftBreaks[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(withoutSoftBreaks.slice(i + 1, i + 3))) {
      bytes.push(parseInt(withoutSoftBreaks.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    const code = withoutSoftBreaks.codePointAt(i) ?? 0;
    if (code > 0xff) {
      for (const b of new TextEncoder().encode(String.fromCodePoint(code))) bytes.push(b);
      i += String.fromCodePoint(code).length - 1;
    } else {
      bytes.push(code);
      i += code > 0xffff ? 1 : 0;
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

export function encodeBase64Lines(input: Uint8Array | string, lineLength = 76): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const b64 = bytesToBase64(bytes);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += lineLength) lines.push(b64.slice(i, i + lineLength));
  return lines.join("\r\n");
}

export function decodeBase64Body(input: string): Uint8Array {
  return base64ToBytes(input.replace(/[^A-Za-z0-9+/=]/g, ""));
}

/** Normalises any line ending to CRLF, as required on the wire. */
export function toCrLf(input: string): string {
  return input.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
}

/* ------------------------------------------------------------------------- */
/* Header folding                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Folds a header at 78 columns on whitespace, never inside an encoded word.
 * Continuation lines start with a single space (RFC 5322 §2.1.1).
 */
export function foldHeader(name: string, value: string): string {
  const prefix = `${name}: `;
  const tokens = value.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return `${name}:`;

  const lines: string[] = [];
  let current = prefix;
  for (const token of tokens) {
    // Encoded words must not be split; they are already self-delimiting.
    const atomic = token.startsWith("=?") && token.endsWith("?=");
    if (!atomic && current.length + token.length + 1 > 76 && current.trim() !== name + ":") {
      lines.push(current.trimEnd());
      current = ` ${token}`;
    } else {
      current += current.endsWith(": ") || current.endsWith(" ") ? token : ` ${token}`;
      current = current.trimEnd() + " ";
    }
  }
  lines.push(current.trimEnd());
  return lines.join("\r\n");
}

/* ------------------------------------------------------------------------- */
/* Boundaries                                                                 */
/* ------------------------------------------------------------------------- */

/** Monotonic sequence for the no-WebCrypto fallback path. */
let boundarySequence = 0;

/** Cryptographically random boundary, `=_`-prefixed so it never appears in text. */
export function generateBoundary(seed?: string): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    if (seed) {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= seed.charCodeAt(i % seed.length) & 0xff;
    }
  } else {
    // Deterministic fallback (no Web Crypto available). The counter is
    // essential: two boundaries from the SAME message — the top level and the
    // nested multipart/related — must never be equal, because a receiver that
    // sees the nested delimiter identical to the outer one stops at the first
    // `--boundary--` and silently drops every part after it (all attachments).
    boundarySequence += 1;
    const stamp = (Date.now() ^ Math.imul(boundarySequence, 0x9e3779b9)) >>> 0;
    for (let i = 0; i < bytes.length; i += 1) {
      const seedByte = seed ? seed.charCodeAt(i % seed.length) : 0;
      bytes[i] = (i * 37 + 11 + (stamp >>> ((i % 4) * 8)) + seedByte) & 0xff;
    }
  }
  const hex = bytesToBase64(bytes).replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
  return `=_Xakteir_${hex}`;
}

/* ------------------------------------------------------------------------- */
/* Building a message                                                         */
/* ------------------------------------------------------------------------- */

export interface BuildMimeInput {
  from: MailAddress;
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  replyTo?: MailAddress[];
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  attachments?: MailAttachment[];
  /** Attachments referenced by `cid:` in the HTML — emitted as `related`. */
  inlineAttachments?: MailAttachment[];
  internetMessageId: string;
  date: Date;
  references?: string[];
  inReplyTo?: string | null;
  /** Extra headers, e.g. `List-Unsubscribe` or a delivery confirmation header. */
  extraHeaders?: Array<[string, string]>;
  /** Attach the full RFC 822 message as `message/rfc822`. */
  embedRawSource?: string | null;
}

/**
 * Builds the complete RFC 5322 byte string. Bcc recipients are deliberately NOT
 * emitted into the transmitted headers — that is what makes Bcc work.
 */
export function buildMimeMessage(input: BuildMimeInput): string {
  const attachments = input.attachments ?? [];
  const inline = input.inlineAttachments ?? [];
  const hasHtml = Boolean(input.bodyHtml && input.bodyHtml.trim().length > 0);
  const hasAttachments = attachments.length > 0 || inline.length > 0 || Boolean(input.embedRawSource);

  const topBoundary = generateBoundary();
  const relatedBoundary = generateBoundary();

  const topHeaders: Array<[string, string]> = [
    ["Date", input.date.toUTCString()],
    ["From", formatAddressHeaderValue(input.from)],
    ["To", input.to.map(formatAddressHeaderValue).join(", ")],
  ];
  if (input.cc && input.cc.length > 0) {
    topHeaders.push(["Cc", input.cc.map(formatAddressHeaderValue).join(", ")]);
  }
  if (input.replyTo && input.replyTo.length > 0) {
    topHeaders.push(["Reply-To", input.replyTo.map(formatAddressHeaderValue).join(", ")]);
  }
  topHeaders.push(["Subject", encodeMimeWord(input.subject)]);
  topHeaders.push(["Message-ID", input.internetMessageId]);
  if (input.references && input.references.length > 0) {
    topHeaders.push(["References", input.references.join(" ")]);
  }
  if (input.inReplyTo) {
    topHeaders.push(["In-Reply-To", input.inReplyTo]);
  }
  topHeaders.push(["MIME-Version", "1.0"]);

  const parts: string[] = [];

  if (!hasAttachments) {
    topHeaders.push(["Content-Type", hasHtml
      ? `multipart/alternative; boundary="${topBoundary}"`
      : `text/plain; charset="utf-8"`]);
    if (!hasHtml) {
      topHeaders.push(["Content-Transfer-Encoding", "quoted-printable"]);
    }
  } else if (inline.length > 0) {
    topHeaders.push(["Content-Type", `multipart/mixed; boundary="${topBoundary}"`]);
  } else {
    topHeaders.push(["Content-Type", `multipart/mixed; boundary="${topBoundary}"`]);
  }

  for (const [key, value] of input.extraHeaders ?? []) {
    topHeaders.push([key, value]);
  }

  if (!hasAttachments) {
    if (hasHtml) {
      parts.push(makeAlternativePart(topBoundary, input.bodyText, input.bodyHtml as string));
    } else {
      parts.push(encodeQuotedPrintable(toCrLf(input.bodyText)));
    }
  } else {
    const relatedParts: string[] = [];
    relatedParts.push(makeAlternativePart(
      relatedBoundary,
      input.bodyText,
      hasHtml ? (input.bodyHtml as string) : "",
    ));
    for (const att of inline) {
      relatedParts.push(makeAttachmentPart(att, relatedBoundary, true));
    }
    const relatedChunk = joinParts(
      relatedBoundary,
      // The nested chunk becomes the FIRST SEGMENT of the top-level
      // multipart/mixed, so it must be a complete MIME entity: a
      // `Content-Type` HEADER line (a bare `multipart/related; ...` line has
      // no colon, so parsers skip it as malformed) that names its OWN
      // boundary, otherwise receivers cannot descend into the related part.
      `Content-Type: multipart/related; type="multipart/alternative"; boundary="${relatedBoundary}"`,
      relatedParts,
    );

    const mixedParts: string[] = [relatedChunk];
    for (const att of attachments) {
      mixedParts.push(makeAttachmentPart(att, topBoundary, false));
    }
    if (input.embedRawSource) {
      const rawBoundary = generateBoundary();
      mixedParts.push(
        `--${rawBoundary}\r\n` +
        `Content-Type: message/rfc822; name="original.eml"\r\n` +
        `Content-Disposition: attachment; filename="original.eml"\r\n` +
        `Content-Transfer-Encoding: 7bit\r\n\r\n` +
        toCrLf(input.embedRawSource),
      );
    }
    // The top level's `Content-Type: multipart/mixed; boundary=...` is already
    // in `topHeaders`, so the body starts directly at the first delimiter.
    // Passing a content-type here would prepend a headerless junk line before
    // `--boundary`, which is a preamble at best and a broken segment header at
    // worst. `null` emits nothing.
    parts.push(joinParts(topBoundary, null, mixedParts));
  }

  const headerBlock = topHeaders
    .map(([key, value]) => foldHeader(key, value))
    .join("\r\n");

  return `${headerBlock}\r\n\r\n${parts.join("\r\n")}\r\n`;
}

function makeAlternativePart(boundary: string, text: string, html: string): string {
  const lines = [`--${boundary}`];
  if (!html) {
    lines.push(
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      encodeQuotedPrintable(toCrLf(text)),
    );
    return lines.join("\r\n");
  }
  lines.push(
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    encodeQuotedPrintable(toCrLf(text || htmlToText(html))),
  );
  lines.push(`--${boundary}`);
  lines.push(
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    encodeQuotedPrintable(toCrLf(html)),
  );
  return lines.join("\r\n");
}

function joinParts(boundary: string, contentType: string | null, parts: string[]): string {
  const body = parts.map((p) => (p.startsWith(`--${boundary}`) ? p : `--${boundary}\r\n${p}`)).join("\r\n");
  const header = contentType ? `${contentType}\r\n\r\n` : "";
  return `${header}${body}\r\n--${boundary}--`;
}

function makeAttachmentPart(att: MailAttachment, boundary: string, inline: boolean): string {
  const filename = encodeMimeWord(att.fileName);
  const disposition = inline
    ? `inline${att.contentId ? `; filename="${filename}"` : ""}`
    : `attachment; filename="${filename}"`;
  const cidHeader = inline && att.contentId ? `\r\nContent-ID: <${att.contentId}>` : "";
  // Firestore Storage URLs are fetched by the transport before assembly, so the
  // engine hands us a data URL here. Strip the prefix and keep the raw bytes.
  const payload = att.inlineImages?.[att.contentId ?? ""] ?? "";
  return (
    `--${boundary}\r\n` +
    `Content-Type: ${att.mimeType || "application/octet-stream"}; name="${filename}"${cidHeader}\r\n` +
    `Content-Disposition: ${disposition}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    encodeBase64Lines(stripDataUrl(payload))
  );
}

function stripDataUrl(value: string): Uint8Array {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(value);
  if (!match) return new TextEncoder().encode(value);
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  return isBase64 ? base64ToBytes(payload) : new TextEncoder().encode(decodeURIComponent(payload));
}

/** Very small HTML-to-text used for the alternative plain-text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[image: $1]")
    .replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    // `&amp;` MUST be decoded last: decoding it first would turn the literal
    // text `&amp;lt;` into `&lt;` and then into `<`, corrupting content that
    // legitimately contains entity names.
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------------- */
/* Parsing                                                                     */
/* ------------------------------------------------------------------------- */

export interface ParsedHeader {
  name: string;
  /** Raw, still-encoded value with folding whitespace collapsed. */
  rawValue: string;
  /** RFC 2047 decoded value. */
  value: string;
}

export interface ParsedMimePart {
  headers: Record<string, string>;
  contentType: string;
  charset: string;
  transferEncoding: string;
  disposition: string;
  filename: string | null;
  contentId: string | null;
  /** Decoded payload bytes. */
  bytes: Uint8Array;
  /** Payload interpreted as UTF-8 text. */
  text: string;
  parts: ParsedMimePart[];
}

export interface ParsedMimeMessage {
  headers: Record<string, ParsedHeader[]>;
  subject: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  date: Date;
  messageId: string;
  references: string[];
  inReplyTo: string | null;
  text: string;
  html: string;
  attachments: Array<{ filename: string; mimeType: string; bytes: Uint8Array; contentId: string | null }>;
}

/** Splits a raw message into unfolded headers and the body. */
export function splitHeaderBody(raw: string): { headers: string; body: string } {
  const normalised = toCrLf(raw);
  const idx = normalised.indexOf("\r\n\r\n");
  if (idx === -1) return { headers: normalised, body: "" };
  return { headers: normalised.slice(0, idx), body: normalised.slice(idx + 4) };
}

/** Unfolds continuation lines and groups repeated headers. */
export function parseHeaderBlock(headerBlock: string): Record<string, ParsedHeader[]> {
  const unfolded = headerBlock.replace(/\r\n[ \t]+/g, " ");
  const out: Record<string, ParsedHeader[]> = {};
  for (const line of unfolded.split("\r\n")) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const rawValue = line.slice(colon + 1).trim();
    const entry: ParsedHeader = { name, rawValue, value: decodeMimeWords(rawValue) };
    (out[name] ??= []).push(entry);
  }
  return out;
}

export function firstHeader(headers: Record<string, ParsedHeader[]>, name: string): ParsedHeader | null {
  const list = headers[name.toLowerCase()];
  return list && list.length > 0 ? list[0] : null;
}

/** Extracts `<id>` tokens from a `References` / `In-Reply-To` header. */
export function extractMessageIds(value: string): string[] {
  const out: string[] = [];
  const re = /<([^<>@\s]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) out.push(`<${match[1]}>`);
  return out;
}

function parseContentType(value: string | undefined): { type: string; params: Record<string, string> } {
  if (!value) return { type: "text/plain", params: {} };
  const [rawType, ...paramChunks] = value.split(";");
  const params: Record<string, string> = {};
  for (const chunk of paramChunks) {
    const eq = chunk.indexOf("=");
    if (eq === -1) continue;
    const key = chunk.slice(0, eq).trim().toLowerCase();
    let param = chunk.slice(eq + 1).trim();
    if (param.startsWith('"') && param.endsWith('"')) param = param.slice(1, -1);
    params[key] = decodeMimeWords(param);
  }
  return { type: (rawType || "text/plain").trim().toLowerCase(), params };
}

/** Parses one MIME entity, recursing into `multipart/*`. */
export function parseMimeEntity(raw: string): ParsedMimePart {
  const { headers: headerBlock, body } = splitHeaderBody(raw);
  const headers = parseHeaderBlock(headerBlock);
  const ct = parseContentType(firstHeader(headers, "content-type")?.rawValue);
  const cd = parseContentType(firstHeader(headers, "content-disposition")?.rawValue);
  const cte = (firstHeader(headers, "content-transfer-encoding")?.value ?? "7bit").trim().toLowerCase();
  const charset = ct.params.charset ?? "utf-8";

  const part: ParsedMimePart = {
    headers,
    contentType: ct.type,
    charset,
    transferEncoding: cte,
    disposition: cd.type || "inline",
    filename: cd.params.filename ?? ct.params.name ?? null,
    contentId: (firstHeader(headers, "content-id")?.value ?? "").replace(/^<|>$/g, "") || null,
    bytes: new Uint8Array(0),
    text: "",
    parts: [],
  };

  if (ct.type.startsWith("multipart/")) {
    const boundary = ct.params.boundary;
    if (boundary) {
      const segments = splitBoundary(body, boundary);
      for (const segment of segments) {
        part.parts.push(parseMimeEntity(segment));
      }
      return part;
    }
  }

  part.bytes = decodeTransferEncoding(body, cte);
  part.text = new TextDecoder(charset === "us-ascii" ? "utf-8" : charset, { fatal: false }).decode(part.bytes);
  return part;
}

function splitBoundary(body: string, boundary: string): string[] {
  const marker = `--${boundary}`;
  const segments: string[] = [];
  const lines = toCrLf(body).split("\r\n");
  let current: string[] = [];
  let sawBoundary = false;

  for (const line of lines) {
    if (line === marker) {
      if (sawBoundary) segments.push(current.join("\r\n"));
      current = [];
      sawBoundary = true;
      continue;
    }
    if (line === `${marker}--`) {
      if (sawBoundary) segments.push(current.join("\r\n"));
      current = [];
      sawBoundary = false;
      break;
    }
    if (sawBoundary) current.push(line);
  }
  if (sawBoundary && current.length > 0) segments.push(current.join("\r\n"));
  return segments.filter((s) => s.trim().length > 0 || segments.length === 1);
}

function decodeTransferEncoding(body: string, cte: string): Uint8Array {
  switch (cte) {
    case "base64":
      return decodeBase64Body(body);
    case "quoted-printable":
      return new TextEncoder().encode(decodeQuotedPrintable(body));
    default:
      return new TextEncoder().encode(body);
  }
}

function walk(part: ParsedMimePart, visit: (p: ParsedMimePart) => void): void {
  visit(part);
  for (const child of part.parts) walk(child, visit);
}

/** Parses a complete RFC 5322 message into the fields the mailbox needs. */
export function parseMimeMessage(raw: string): ParsedMimeMessage {
  const root = parseMimeEntity(raw);
  let subject = "";
  let from: MailAddress | null = null;
  let to: MailAddress[] = [];
  let cc: MailAddress[] = [];
  let bcc: MailAddress[] = [];
  let replyTo: MailAddress[] = [];
  let date = new Date();
  let messageId = "";
  let references: string[] = [];
  let inReplyTo: string | null = null;
  let text = "";
  let html = "";
  const attachments: ParsedMimeMessage["attachments"] = [];

  walk(root, (part) => {
    const isMultipart = part.contentType.startsWith("multipart/");
    if (!isMultipart && part.contentType === "text/plain" && !text) {
      text = part.text;
    }
    if (!isMultipart && part.contentType === "text/html" && !html) {
      html = part.text;
    }
    if (!isMultipart && part.disposition === "attachment" && part.filename) {
      attachments.push({
        filename: part.filename,
        mimeType: part.contentType,
        bytes: part.bytes,
        contentId: part.contentId,
      });
    }
  });

  const h = root.headers;
  subject = firstHeader(h, "subject")?.value ?? "";
  from = parseFromAddress(firstHeader(h, "from")?.rawValue ?? "");
  to = parseAddressList(firstHeader(h, "to")?.rawValue ?? "");
  cc = parseAddressList(firstHeader(h, "cc")?.rawValue ?? "");
  bcc = parseAddressList(firstHeader(h, "bcc")?.rawValue ?? "");
  replyTo = parseAddressList(firstHeader(h, "reply-to")?.rawValue ?? "");

  const dateHeader = firstHeader(h, "date")?.value;
  const parsedDate = dateHeader ? new Date(dateHeader) : new Date();
  date = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

  messageId = (firstHeader(h, "message-id")?.value ?? "").trim();
  references = dedupeMessageIds(
    (h.references ?? []).flatMap((entry) => extractMessageIds(entry.rawValue)),
  );
  inReplyTo = extractMessageIds(firstHeader(h, "in-reply-to")?.rawValue ?? "")[0] ?? null;

  if (!text && html) text = htmlToText(html);

  return {
    headers: h,
    subject,
    from: from as MailAddress,
    to: dedupeAddresses(to),
    cc,
    bcc,
    replyTo,
    date,
    messageId,
    references,
    inReplyTo,
    text,
    html,
    attachments,
  };
}

function dedupeMessageIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Builds a `references` value: RFC 5322 caps a single header at 998 chars. */
export function buildReferencesHeader(ancestors: string[]): string | null {
  if (ancestors.length === 0) return null;
  let value = "";
  for (const id of ancestors) {
    if (value.length + id.length + 1 > 900) break;
    value += `${id} `;
  }
  return value.trim() || null;
}

/** Serialises a message back to `.eml` from the stored parts. */
export function exportMessageAsEml(message: Pick<MailMessage,
  "from" | "to" | "cc" | "bcc" | "subject" | "bodyText" | "bodyHtml" | "internetMessageId" | "sentAt" | "references" | "inReplyTo">): string {
  return buildMimeMessage({
    from: message.from,
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    subject: message.subject,
    bodyText: message.bodyText,
    bodyHtml: message.bodyHtml,
    attachments: [],
    internetMessageId: message.internetMessageId,
    date: new Date(message.sentAt),
    references: message.references,
    inReplyTo: message.inReplyTo,
  });
}

/** Strips `<script>`/`<style>`/event handlers before the reader ever sees HTML. */
export function stripDangerousHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object[\s\S]*?<\/object>/gi, "")
    .replace(/<embed[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "")
    .replace(/javascript:/gi, "");
}
