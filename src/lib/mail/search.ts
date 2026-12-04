/**
 * Xakteir Mail — Full-text search
 * ============================================================================
 * Firestore has no full-text index, so Xakteir Mail ships its own. Two real
 * indexes over the same corpus:
 *
 *   - `MailSearchIndex`  — an inverted index built in memory from the real
 *     message bodies, subjects, senders and attachment filenames. Supports
 *     quoted phrases, `field:` scoping, `-exclusion`, `from:`, `to:`,
 *     `has:attachment`, `is:unread`, `is:starred`, `before:`/`after:` and
 *     prefix matching. Produces scored hits with highlighted snippets.
 *
 *   - `buildSearchTokens` — the per-message token list persisted on the message
 *     document as `searchTokens` / `subjectTokens` / `senderTokens`, so a
 *     surface that only has metadata (list rows, native cache without bodies)
 *     can still filter and rank.
 *
 * The native Qt app implements the same query grammar against an SQLite FTS5
 * table in `MailSearchIndex` (`MailStore.cpp`).
 */

import type { MailMessage } from "./types";

/* ------------------------------------------------------------------------- */
/* Tokenisation                                                               */
/* ------------------------------------------------------------------------- */

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "if", "in", "into",
  "is", "it", "no", "not", "of", "on", "or", "such", "that", "the", "their",
  "then", "there", "these", "they", "this", "to", "was", "will", "with", "i",
  "me", "my", "we", "our", "you", "your", "he", "him", "his", "she", "her",
]);

/** Email-aware tokenizer: keeps `user@host.tld` and `#tag` as single tokens. */
export function tokenizeForIndex(input: string, keepStopWords = false): string[] {
  if (!input) return [];
  const lowered = input.toLowerCase();
  const raw = lowered.match(/[a-z0-9](?:[a-z0-9._%+\-']*[a-z0-9])?(?:@[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?)+)?|#\w+|[\w']+|[^\s]/g);
  if (!raw) return [];

  const out: string[] = [];
  for (const token of raw) {
    if (token.length === 1 && !/[0-9]/.test(token)) continue;
    if (token.startsWith("-") || token.length === 0) continue;
    const trimmed = token.replace(/^[._']+|[._']+$/g, "");
    if (!trimmed) continue;
    if (!keepStopWords && STOP_WORDS.has(trimmed) && trimmed.length <= 4) continue;
    out.push(trimmed);
  }
  return out;
}

/** Stems the handful of suffixes that matter for recall, crudely but stably. */
export function stemToken(token: string): string {
  if (token.length <= 4) return token;
  for (const suffix of ["ations", "ation", "ingly", "edly", "ings", "ing", "ies", "ied", "ers", "er", "ed", "ly", "es", "s"]) {
    if (token.length - suffix.length >= 3 && token.endsWith(suffix)) {
      return token.slice(0, token.length - suffix.length);
    }
  }
  return token;
}

/** The persisted token list for a message, already stemmed and deduped. */
export function buildSearchTokens(message: {
  subject: string;
  bodyText: string;
  bodyHtml: string;
  from: { address: string; name?: string | null };
  to: Array<{ address: string; name?: string | null }>;
  cc?: Array<{ address: string; name?: string | null }>;
  attachmentSummaries?: Array<{ fileName: string }>;
}): string[] {
  const parts: string[] = [
    message.subject,
    message.bodyText,
    message.from.address,
    message.from.name ?? "",
    ...message.to.map((t) => t.address),
    ...(message.cc ?? []).map((c) => c.address),
    ...(message.attachmentSummaries ?? []).map((a) => a.fileName),
  ];
  const all = tokenizeForIndex(parts.join(" "), true).map(stemToken);
  return Array.from(new Set(all)).slice(0, 2048);
}

/* ------------------------------------------------------------------------- */
/* Query parsing                                                              */
/* ------------------------------------------------------------------------- */

export type QueryOperator =
  | "term"
  | "phrase"
  | "field"
  | "exclude"
  | "prefix"
  | "has"
  | "is"
  | "before"
  | "after"
  | "older"
  | "newer";

export interface QueryTerm {
  op: QueryOperator;
  /** Raw text as typed. */
  value: string;
  /** For `field:` — the field name lowercased. */
  field?: string;
  /** For `is:` / `has:` — the state name lowercased. */
  state?: string;
  /** Epoch ms for date operators. */
  timestamp?: number;
}

export interface ParsedQuery {
  terms: QueryTerm[];
  /** Original query text, kept for display. */
  raw: string;
  hasErrors: string[];
}

const FIELD_ALIASES: Record<string, string> = {
  from: "from",
  sender: "from",
  to: "to",
  cc: "cc",
  bcc: "bcc",
  subject: "subject",
  subj: "subject",
  body: "body",
  text: "body",
  has: "has",
  is: "is",
  label: "label",
  account: "account",
  filename: "attachment",
  file: "attachment",
  before: "before",
  after: "after",
  older: "older",
  newer: "newer",
};

/**
 * Parses the supported query grammar. Unrecognised syntax is reported rather than
 * silently dropped, so the UI can tell the user their query was wrong.
 */
export function parseQuery(input: string, now = Date.now()): ParsedQuery {
  const raw = input ?? "";
  const hasErrors: string[] = [];
  const terms: QueryTerm[] = [];

  // Quoted phrases first, so spaces inside them are preserved.
  const tokenRegex = /(-)?(?:(\w+):)?(?:"([^"]*)"|'([^']*)'|(\S+))/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(raw)) !== null) {
    const negated = Boolean(match[1]);
    const field = match[2]?.toLowerCase();
    const quoted = match[3] ?? match[4];
    const bare = match[5];

    const value = (quoted ?? bare ?? "").trim();
    if (!value) continue;

    const normalisedField = field ? FIELD_ALIASES[field] : undefined;
    if (field && !normalisedField) {
      hasErrors.push(`Unknown search field "${field}".`);
    }

    if (negated) {
      terms.push({ op: "exclude", value });
      continue;
    }

    if (normalisedField === "has") {
      terms.push({ op: "has", value: value.toLowerCase(), state: value.toLowerCase() });
      continue;
    }
    if (normalisedField === "is") {
      terms.push({ op: "is", value: value.toLowerCase(), state: value.toLowerCase() });
      continue;
    }
    if (normalisedField === "before" || normalisedField === "older") {
      const ts = parseDateToken(value, now);
      if (ts === null) hasErrors.push(`Could not read "${value}" as a date.`);
      else terms.push({ op: normalisedField === "before" ? "before" : "older", value, timestamp: ts });
      continue;
    }
    if (normalisedField === "after" || normalisedField === "newer") {
      const ts = parseDateToken(value, now);
      if (ts === null) hasErrors.push(`Could not read "${value}" as a date.`);
      else terms.push({ op: normalisedField === "after" ? "after" : "newer", value, timestamp: ts });
      continue;
    }
    if (normalisedField) {
      terms.push({ op: "field", value, field: normalisedField });
      continue;
    }
    if (quoted) {
      terms.push({ op: "phrase", value });
      continue;
    }
    terms.push({ op: "term", value });
  }

  return { terms, raw, hasErrors };
}

function parseDateToken(value: string, now: number): number | null {
  const v = value.toLowerCase();
  const relative = /^(\d+)([dmy]|days?|months?|years?|w|weeks?)$/.exec(v);
  if (relative) {
    const n = Number(relative[1]);
    const unit = relative[2][0];
    const ms = unit === "d" ? 86400000 : unit === "w" ? 604800000 : unit === "m" ? 2592000000 : unit === "y" ? 31536000000 : 0;
    if (ms === 0) return null;
    return now - n * ms;
  }
  const parsed = Date.parse(v);
  return Number.isNaN(parsed) ? null : parsed;
}

/* ------------------------------------------------------------------------- */
/* Index                                                                      */
/* ------------------------------------------------------------------------- */

interface Posting {
  docId: string;
  /** Term frequency within the field group the posting belongs to. */
  frequency: number;
  /** 1 subject, 2 sender, 4 body, 8 attachment. Bitmask. */
  fields: number;
}

export interface SearchHit {
  docId: string;
  score: number;
  /** Highlighted snippet with `<mark>` around matches. */
  snippet: string;
  matchedFields: string[];
}

export interface SearchOptions {
  /** Documents to search. Bodies are read from `bodyText`/`bodyHtml`. */
  messages: MailMessage[];
  /** Current time for relative date operators. */
  now?: number;
  /** Cap on returned hits. */
  limit?: number;
  /** Per-field weights. Defaults favour subject and sender. */
  weights?: { subject: number; sender: number; body: number; attachment: number };
}

const FIELD_BIT = { subject: 1, sender: 2, body: 4, attachment: 8 } as const;

/**
 * An inverted index over message bodies. Build once per corpus change, then
 * query repeatedly as the user types.
 */
export class MailSearchIndex {
  private readonly postings = new Map<string, Posting[]>();

  private readonly docFreq = new Map<string, number>();

  private readonly docs = new Map<string, MailMessage>();

  private readonly fieldTokens = new Map<string, Set<string>>();

  private docCount = 0;

  constructor(messages: MailMessage[] = []) {
    if (messages.length > 0) this.build(messages);
  }

  get size(): number {
    return this.docCount;
  }

  /** Rebuilds the whole index. `clear()` is implicit. */
  build(messages: MailMessage[]): void {
    this.postings.clear();
    this.docFreq.clear();
    this.docs.clear();
    this.fieldTokens.clear();
    this.docCount = 0;

    for (const message of messages) {
      if (!message || message.deletedAt) continue;
      this.add(message);
    }
  }

  /** Incremental add, used by the sync loop for a single new message. */
  add(message: MailMessage): void {
    if (!message || this.docs.has(message.id)) return;
    this.docs.set(message.id, message);
    this.docCount += 1;

    const groups: Array<{ bits: number; text: string }> = [
      { bits: FIELD_BIT.subject, text: `${message.subject} ${message.subjectTokens.join(" ")}` },
      {
        bits: FIELD_BIT.sender,
        text: `${message.from.name ?? ""} ${message.from.address} ${message.senderTokens.join(" ")} ${message.to.map((t) => t.address).join(" ")}`,
      },
      { bits: FIELD_BIT.body, text: `${message.bodyText} ${stripHtml(message.bodyHtml)}` },
      {
        bits: FIELD_BIT.attachment,
        text: (message.attachmentSummaries ?? []).map((a) => a.fileName).join(" "),
      },
    ];

    const docTokens = new Set<string>();
    for (const group of groups) {
      const tokens = tokenizeForIndex(group.text, true).map(stemToken);
      const localFreq = new Map<string, number>();
      for (const token of tokens) localFreq.set(token, (localFreq.get(token) ?? 0) + 1);
      for (const [token, freq] of localFreq) {
        const list = this.postings.get(token) ?? [];
        list.push({ docId: message.id, frequency: freq, fields: group.bits });
        this.postings.set(token, list);
        this.docFreq.set(token, (this.docFreq.get(token) ?? 0) + 1);
        docTokens.add(token);
      }
    }
    this.fieldTokens.set(message.id, docTokens);
  }

  /** Removes a document from the index. */
  remove(docId: string): void {
    if (!this.docs.has(docId)) return;
    this.docs.delete(docId);
    this.docCount -= 1;
    this.fieldTokens.delete(docId);
    for (const [token, list] of this.postings) {
      const next = list.filter((p) => p.docId !== docId);
      if (next.length === 0) {
        this.postings.delete(token);
        this.docFreq.delete(token);
      } else {
        this.postings.set(token, next);
        this.docFreq.set(token, next.length);
      }
    }
  }

  /** BM25 idf. Smoothed so a term present in every document never divides by 0. */
  private idf(token: string): number {
    const df = this.docFreq.get(token) ?? 0;
    if (df === 0) return 0;
    return Math.log(1 + (this.docCount - df + 0.5) / (df + 0.5));
  }

  /** Runs a parsed query and returns ranked hits. */
  search(parsed: ParsedQuery, options: SearchOptions = {}): SearchHit[] {
    const weights = options.weights ?? { subject: 4, sender: 3, body: 1, attachment: 2 };
    const limit = options.limit ?? 100;
    const positive: QueryTerm[] = [];
    const negative: QueryTerm[] = [];
    for (const term of parsed.terms) {
      if (term.op === "exclude") negative.push({ op: "term", value: term.value });
      else positive.push(term);
    }
    if (positive.length === 0) return [];

    const scores = new Map<string, { score: number; fields: Set<string> }>();

    const bump = (docId: string, score: number, fieldName: string) => {
      const entry = scores.get(docId) ?? { score: 0, fields: new Set<string>() };
      entry.score += score;
      entry.fields.add(fieldName);
      scores.set(docId, entry);
    };

    for (const term of positive) {
      switch (term.op) {
        case "term": {
          const stem = stemToken(term.value.toLowerCase());
          // The index stores STEMMED tokens, so the exact lookup and its idf
          // must use the stem: looking up the raw value would miss every
          // plural/past-tense form (the index holds "report" for a document
          // saying "reports"), and the prefix pass below deliberately skips
          // `token === stem`, so those documents would score nothing at all.
          const exact = this.postings.get(stem);
          if (exact) {
            for (const posting of exact) {
              bump(posting.docId, this.idf(stem) * (1 + Math.log(posting.frequency)) * fieldMultiplier(posting.fields, weights), "all");
            }
          }
          for (const [token, postings] of this.postings) {
            if (token === stem || !token.startsWith(stem)) continue;
            // Prefix expansion, scored lower than an exact match.
            for (const posting of postings) {
              bump(posting.docId, this.idf(token) * 0.45 * fieldMultiplier(posting.fields, weights), "prefix");
            }
          }
          break;
        }
        case "phrase": {
          const needle = term.value.toLowerCase().replace(/\s+/g, " ").trim();
          // idf must be looked up with the STEMMED first word: the index only
          // stores stems, so a raw lookup ("meetings" vs stored "meet")
          // returns df 0 → score 0 → the hit would be dropped by the
          // `score > 0` filter below and the phrase would appear to match
          // nothing at all.
          const firstWordStem = stemToken(needle.split(" ")[0] ?? "");
          for (const [docId, message] of this.docs) {
            const haystack = `${message.subject}\n${stripHtml(message.bodyHtml)}\n${message.bodyText}`.toLowerCase();
            const hits = countOccurrences(haystack, needle);
            if (hits > 0) bump(docId, this.idf(firstWordStem) * 2.2 * (1 + Math.log(hits)), "phrase");
          }
          break;
        }
        case "field": {
          for (const [docId, message] of this.docs) {
            if (matchesField(message, term.field as string, term.value)) {
              bump(docId, this.idf(stemToken(term.value.toLowerCase())) * 1.6 + 2, term.field as string);
            }
          }
          break;
        }
        case "has": {
          for (const [docId, message] of this.docs) {
            if (matchesHasState(message, term.state as string)) bump(docId, 3.2, "has");
          }
          break;
        }
        case "is": {
          for (const [docId, message] of this.docs) {
            if (matchesIsState(message, term.state as string)) bump(docId, 3.6, "is");
          }
          break;
        }
        case "before":
        case "after":
        case "older":
        case "newer": {
          const cutoff = term.timestamp ?? 0;
          for (const [docId, message] of this.docs) {
            const before = message.sentAt < cutoff;
            const after = message.sentAt > cutoff;
            const older = message.sentAt < cutoff;
            const newer = message.sentAt > cutoff;
            const ok =
              term.op === "before" ? before
                : term.op === "after" ? after
                  : term.op === "older" ? older
                    : newer;
            if (ok) bump(docId, 2.4, term.op);
          }
          break;
        }
        default:
          break;
      }
    }

    // Exclusions remove hits outright rather than merely lowering the score.
    for (const term of negative) {
      const needle = stemToken(term.value.toLowerCase());
      for (const docId of Array.from(scores.keys())) {
        const tokens = this.fieldTokens.get(docId);
        const message = this.docs.get(docId);
        if (!tokens || !message) continue;
        if (tokens.has(term.value.toLowerCase()) || tokens.has(needle)) {
          scores.delete(docId);
        }
      }
    }

    const hits: SearchHit[] = Array.from(scores.entries())
      .filter(([, entry]) => entry.score > 0)
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit);

    return hits.map(([docId, entry]) => {
      const message = this.docs.get(docId) as MailMessage;
      return {
        docId,
        score: Number(entry.score.toFixed(4)),
        matchedFields: Array.from(entry.fields),
        snippet: buildSnippet(message, parsed.terms, 220),
      };
    });
  }

  /** Convenience wrapper: parse then search. */
  query(text: string, options: SearchOptions = {}): { hits: SearchHit[]; errors: string[] } {
    const parsed = parseQuery(text, options.now ?? Date.now());
    return { hits: this.search(parsed, options), errors: parsed.hasErrors };
  }
}

function fieldMultiplier(bits: number, weights: { subject: number; sender: number; body: number; attachment: number }): number {
  let total = 0;
  if (bits & FIELD_BIT.subject) total += weights.subject;
  if (bits & FIELD_BIT.sender) total += weights.sender;
  if (bits & FIELD_BIT.body) total += weights.body;
  if (bits & FIELD_BIT.attachment) total += weights.attachment;
  return Math.max(total, 0.25);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count += 1;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function matchesField(message: MailMessage, field: string, value: string): boolean {
  const needle = value.toLowerCase();
  switch (field) {
    case "from":
      return message.from.address.toLowerCase().includes(needle)
        || (message.from.name ?? "").toLowerCase().includes(needle);
    case "to":
      return message.to.some((a) => a.address.toLowerCase().includes(needle));
    case "cc":
      return message.cc.some((a) => a.address.toLowerCase().includes(needle));
    case "bcc":
      return message.bcc.some((a) => a.address.toLowerCase().includes(needle));
    case "subject":
      return message.subject.toLowerCase().includes(needle);
    case "body":
      return message.bodyText.toLowerCase().includes(needle) || stripHtml(message.bodyHtml).toLowerCase().includes(needle);
    case "label":
      return message.labels.includes(needle);
    case "account":
      return message.accountId.toLowerCase() === needle;
    case "attachment":
      return message.attachmentSummaries.some((a) => a.fileName.toLowerCase().includes(needle));
    default:
      return false;
  }
}

function matchesHasState(message: MailMessage, state: string): boolean {
  switch (state) {
    case "attachment":
    case "attachments":
      return message.attachmentSummaries.length > 0;
    case "link":
    case "links":
      return /https?:\/\//i.test(message.bodyHtml) || /https?:\/\//i.test(message.bodyText);
    case "image":
    case "images":
      return message.attachmentSummaries.some((a) => a.mimeType.startsWith("image/")) || /<img\b/i.test(message.bodyHtml);
    case "calendar":
      return message.calendarInvitationIds.length > 0 || message.eventIds.length > 0;
    case "event":
      return message.eventIds.length > 0;
    case "receipt":
      return message.receiptIds.length > 0;
    case "thread":
      return message.threadMessageCount > 1;
    default:
      return false;
  }
}

function matchesIsState(message: MailMessage, state: string): boolean {
  switch (state) {
    case "unread":
      return !message.isRead;
    case "read":
      return message.isRead;
    case "starred":
      return message.isStarred;
    case "pinned":
      return message.isPinned;
    case "snoozed":
      return message.snoozedUntil !== null && message.snoozedUntil > Date.now();
    case "scheduled":
      return message.scheduleAt !== null && message.scheduleAt > Date.now();
    case "encrypted":
      return message.isEncrypted;
    case "phishing":
      return message.threatScore >= 60;
    case "flagged":
      return message.threatScore >= 60 || message.priorityScore >= 70;
    case "important":
      return message.priorityScore >= 70;
    case "todo":
      return message.awaitingReply;
    default:
      return false;
  }
}

export function stripHtml(html: string): string {
  return (html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    // `&amp;` decoded LAST: decoding it first double-unescapes `&amp;lt;`
    // into `<` and corrupts content that legitimately contains entities.
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts a snippet centred on the first matched term, with `<mark>` around
 * every hit and the surrounding URL/date context preserved.
 */
export function buildSnippet(message: MailMessage, terms: QueryTerm[], maxLength = 220): string {
  const body = stripHtml(message.bodyHtml || message.bodyText) || message.bodyText || "";
  const needles: string[] = [];
  for (const term of terms) {
    if (term.op === "term" || term.op === "phrase" || term.op === "field") needles.push(term.value.toLowerCase());
    if (term.op === "has" || term.op === "is") needles.push(term.value.toLowerCase());
  }
  if (needles.length === 0) return body.slice(0, maxLength);

  const lower = body.toLowerCase();
  let firstIndex = -1;
  let matched = "";
  for (const needle of needles) {
    const idx = lower.indexOf(needle);
    if (idx !== -1 && (firstIndex === -1 || idx < firstIndex)) {
      firstIndex = idx;
      matched = needle;
    }
  }
  if (firstIndex === -1) return body.slice(0, maxLength);

  const start = Math.max(0, firstIndex - Math.floor(maxLength / 3));
  const end = Math.min(body.length, start + maxLength);
  let slice = body.slice(start, end);
  if (start > 0) slice = `…${slice}`;
  if (end < body.length) slice = `${slice}…`;

  const escaped = escapeHtml(slice);
  const pattern = new RegExp(`(${escapeRegExp(escapeHtml(matched))})`, "gi");
  return escaped.replace(pattern, "<mark>$1</mark>");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Suggestion list for the command palette search box. */
export function buildSearchSuggestions(messages: MailMessage[], limit = 8): string[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    for (const token of tokenizeForIndex(message.subject, false)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([token]) => token);
}
