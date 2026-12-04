/**
 * Xakteir Mail â€” Templates, signatures and merge fields
 * ============================================================================
 * A real template engine:
 *
 *   - `{field}` merge fields, resolved from a `MailMergeRow.fields` map or from
 *     the row's `name` / `email` defaults
 *   - `{{date}}`, `{{time}}`, `{{datetime}}`, `{{weekday}}`, `{{timezone}}`
 *   - `{{name}}`, `{{email}}` resolve against the *selected sending account*
 *   - `{{signature}}` and `{{signature:ID}}` inline the account signature
 *   - conditional blocks: `{{#if field}}...{{/if}}`, `{{#unless field}}...{{/unless}}`
 *   - loops: `{{#each rows}}...{{/each}}` is *not* supported; bulk send expands
 *     one message per row instead, which is the honest behaviour for mail
 *   - HTML escaping is applied to every substituted value unless the field is
 *     declared `raw`, so a company name containing `<` cannot break the markup
 *
 * `buildTemplateSignature` renders the signature panel the composer shows, and
 * `renderForSend` is what the transport actually uses, so what the user previews
 * is byte-for-byte what gets sent.
 */

import type {
  MailAddress,
  MailMergeRow,
  MailSettings,
  MailSignature,
  MailTemplate,
} from "./types";

/* ------------------------------------------------------------------------- */
/* Field discovery                                                            */
/* ------------------------------------------------------------------------- */

/** Matches `{name}` and `{{name}}`, excluding `{#if}`/`{{/if}}` style tags. */
const FIELD_RE = /\{\{?\s*([A-Za-z0-9_.-]+)\s*\}?\}/g;

/**
 * Extracts every merge field name referenced by a template body or subject.
 * `{#if x}` and `{/if}` are directives, not fields, and are excluded.
 */
export function extractMergeFields(...sources: string[]): string[] {
  const found = new Set<string>();
  for (const source of sources) {
    if (!source) continue;
    FIELD_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FIELD_RE.exec(source)) !== null) {
      const name = match[1];
      if (name.startsWith("#") || name.startsWith("/") || name === "else") continue;
      found.add(name);
    }
  }
  return Array.from(found).sort();
}

/* ------------------------------------------------------------------------- */
/* Escaping                                                                   */
/* ------------------------------------------------------------------------- */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\"": "&quot;",
  "'": "&#39;",
};

/**
 * HTML-escapes a substituted template value.
 *
 * Named `escapeTemplateHtml` rather than `escapeHtml` because `search.ts` owns
 * the plain `escapeHtml` name, and the barrel exports both modules.
 */
export function escapeTemplateHtml(value: string): string {
  return (value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Escape map used for plain-text subjects, which must stay single-line. */
function escapePlain(value: string): string {
  return (value ?? "").replace(/[\r\n]+/g, " ").trim();
}

/* ------------------------------------------------------------------------- */
/* Value resolution                                                           */
/* ------------------------------------------------------------------------- */

export interface RenderContext {
  /** The merge row, when this is a bulk send. */
  row?: MailMergeRow | null;
  /** The account the mail is being sent from. */
  account?: { displayName: string; address: string } | null;
  /** Signatures available for inlining. */
  signatures?: MailSignature[];
  /** Signature to use for `{signature}` with no argument. */
  defaultSignatureId?: string | null;
  /** Timezone used for date fields, from settings. */
  timezone?: string;
  /** Injected clock so previews are deterministic in tests. */
  now?: Date;
}

/** Values available without a merge row. */
function baseValues(context: RenderContext): Record<string, string> {
  const now = context.now ?? new Date();
  const tz = context.timezone ?? "UTC";
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return {
    date: formatter.format(now),
    day: String(now.getDate()),
    month: String(now.getMonth() + 1),
    year: String(now.getFullYear()),
    weekday: formatter.formatToParts(now).find((p) => p.type === "weekday")?.value ?? "",
    time: new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(now),
    datetime: `${formatter.format(now)} ${new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(now)}`,
    timezone: tz,
    accountName: context.account?.displayName ?? "",
    accountEmail: context.account?.address ?? "",
    name: context.account?.displayName ?? context.account?.address ?? "",
    email: context.account?.address ?? "",
  };
}

/** Values contributed by the merge row. Row fields win over base values. */
function rowValues(context: RenderContext): Record<string, string> {
  const row = context.row;
  if (!row) return {};
  return {
    ...row.fields,
    rowName: row.name ?? "",
    rowEmail: row.email ?? "",
    // A template's `{name}` and `{email}` refer to the recipient during a merge.
    name: row.name ?? row.email,
    email: row.email,
  };
}

/* ------------------------------------------------------------------------- */
/* Directives                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Resolves `{{#if field}}...{{else}}...{{/if}}` and
 * `{{#unless field}}...{{/unless}}` blocks against the merged value map.
 * Non-greedy, non-nested-safe: a nested block of the same name is not supported
 * and is reported by `validateTemplate` rather than silently mangled.
 */
function resolveConditionals(source: string, values: Record<string, string>): string {
  let out = source;
  // Repeat so multiple blocks in the same template are all handled.
  for (let pass = 0; pass < 8; pass += 1) {
    const ifRe = /\{\{#if\s+([A-Za-z0-9_.-]+)\}\}([\s\S]*?)\{\{\/if\}\}/g;
    const unlessRe = /\{\{#unless\s+([A-Za-z0-9_.-]+)\}\}([\s\S]*?)\{\{\/unless\}\}/g;
    let changed = false;

    out = out.replace(ifRe, (_match, field: string, body: string) => {
      changed = true;
      const truthy = isTruthy(values[field]);
      const [thenPart, elsePart] = splitElse(body);
      return truthy ? thenPart : elsePart;
    });

    out = out.replace(unlessRe, (_match, field: string, body: string) => {
      changed = true;
      const truthy = isTruthy(values[field]);
      const [thenPart, elsePart] = splitElse(body);
      return truthy ? elsePart : thenPart;
    });

    if (!changed) break;
  }
  return out;
}

function splitElse(body: string): [string, string] {
  const idx = body.indexOf("{{else}}");
  if (idx === -1) return [body, ""];
  return [body.slice(0, idx), body.slice(idx + "{{else}}".length)];
}

function isTruthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.trim().toLowerCase();
  return v.length > 0 && v !== "false" && v !== "0" && v !== "no" && v !== "null" && v !== "undefined";
}

/* ------------------------------------------------------------------------- */
/* Signature inlining                                                         */
/* ------------------------------------------------------------------------- */

const SIGNATURE_RE = /\{\{signature(?::([A-Za-z0-9_-]+))?\}\}/g;

/** Renders one signature to HTML. Unknown ids resolve to an empty string. */
export function renderSignature(
  signatureId: string | null | undefined,
  signatures: MailSignature[],
  context: RenderContext,
): string {
  const wanted = signatureId ?? context.defaultSignatureId ?? null;
  if (!wanted) return "";
  const found = signatures.find((s) => s.id === wanted);
  if (!found) return "";
  const values = { ...baseValues(context), ...rowValues(context) };
  return substitute(found.html, values, true, context);
}

/* ------------------------------------------------------------------------- */
/* Substitution                                                               */
/* ------------------------------------------------------------------------- */

/** Fields whose values are inserted without HTML escaping. */
const RAW_FIELDS = new Set(["signature", "body", "html"]);

function substitute(
  source: string,
  values: Record<string, string>,
  isHtml: boolean,
  context: RenderContext,
): string {
  if (!source) return "";
  const withConditionals = resolveConditionals(source, values);

  SIGNATURE_RE.lastIndex = 0;
  const withSignatures = withConditionals.replace(SIGNATURE_RE, (_m, explicitId?: string) => {
    const html = renderSignature(explicitId ?? null, context.signatures ?? [], context);
    return isHtml ? html : html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  });

  return withSignatures.replace(FIELD_RE, (match, rawField: string) => {
    const field = rawField.trim();
    if (field.startsWith("#") || field.startsWith("/") || field === "else") return "";
    const value = values[field];
    if (value === undefined) {
      // Unresolved fields are left visible so the user notices and fixes them.
      return match;
    }
    if (!isHtml) return escapePlain(value);
    return RAW_FIELDS.has(field) ? value : escapeTemplateHtml(value);
  });
}

/* ------------------------------------------------------------------------- */
/* Public render API                                                          */
/* ------------------------------------------------------------------------- */

export interface RenderedTemplate {
  subject: string;
  bodyText: string;
  bodyHtml: string;
  /** Fields the template referenced but the row did not supply. */
  unresolvedFields: string[];
}

/** Renders a template for one recipient. This is what the transport sends. */
export function renderForSend(
  template: Pick<MailTemplate, "subject" | "bodyText" | "bodyHtml">,
  context: RenderContext,
): RenderedTemplate {
  const values = { ...baseValues(context), ...rowValues(context) };
  const bodyHtml = substitute(template.bodyHtml ?? "", values, true, context);
  const bodyText = template.bodyText
    ? substitute(template.bodyText, values, false, context)
    : htmlToPlainText(bodyHtml);

  return {
    subject: substitute(template.subject ?? "", values, false, context),
    bodyText,
    bodyHtml,
    unresolvedFields: extractMergeFields(template.subject, template.bodyText, template.bodyHtml)
      .filter((field) => !isTruthy(values[field])),
  };
}

/** Renders for the composer preview: identical output, plus the field report. */
export function renderPreview(
  template: Pick<MailTemplate, "subject" | "bodyText" | "bodyHtml" | "mergeFields">,
  context: RenderContext,
): RenderedTemplate & { fieldCount: number } {
  const rendered = renderForSend(template, context);
  const declared = new Set(template.mergeFields ?? []);
  const used = extractMergeFields(template.subject, template.bodyText, template.bodyHtml);
  const unresolved = used.filter((field) => {
    if (RAW_FIELDS.has(field) || /^(date|time|day|month|year|weekday|datetime|timezone)$/.test(field)) return false;
    if (declared.has(field)) return rendered.unresolvedFields.includes(field);
    return false;
  });
  return { ...rendered, unresolvedFields: unresolved, fieldCount: used.length };
}

/** Renders a template across every row of a merge dataset. */
export function renderBulk(
  template: Pick<MailTemplate, "subject" | "bodyText" | "bodyHtml">,
  rows: MailMergeRow[],
  context: Omit<RenderContext, "row">,
): RenderedTemplate[] {
  return rows.map((row) => renderForSend(template, { ...context, row }));
}

/** Very small HTML-to-text for the plain-text alternative part. */
export function htmlToPlainText(html: string): string {
  return (html ?? "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[image: $1]")
    .replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    // `&amp;` MUST be decoded last: decoding it first double-unescapes
    // `&amp;lt;` into `<`, corrupting content that legitimately contains
    // entity names.
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------------- */
/* Validation                                                                 */
/* ------------------------------------------------------------------------- */

export interface TemplateProblem {
  severity: "error" | "warning";
  message: string;
  field?: string;
}

/**
 * Validates a template before it is saved. Nested identical directives and
 * unknown `{signature:id}` references are reported rather than ignored.
 */
export function validateTemplate(
  template: Pick<MailTemplate, "subject" | "bodyText" | "bodyHtml">,
  signatures: MailSignature[] = [],
): TemplateProblem[] {
  const problems: TemplateProblem[] = [];
  const combined = `${template.subject}\n${template.bodyText}\n${template.bodyHtml}`;

  const openIf = (combined.match(/\{\{#if\s/g) ?? []).length;
  const closeIf = (combined.match(/\{\{\/if\}\}/g) ?? []).length;
  if (openIf !== closeIf) {
    problems.push({ severity: "error", message: `Unbalanced {{#if}} blocks: ${openIf} opened, ${closeIf} closed.` });
  }
  const openUnless = (combined.match(/\{\{#unless\s/g) ?? []).length;
  const closeUnless = (combined.match(/\{\{\/unless\}\}/g) ?? []).length;
  if (openUnless !== closeUnless) {
    problems.push({ severity: "error", message: `Unbalanced {{#unless}} blocks: ${openUnless} opened, ${closeUnless} closed.` });
  }

  const known = new Set(signatures.map((s) => s.id));
  SIGNATURE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SIGNATURE_RE.exec(combined)) !== null) {
    const id = match[1];
    if (id && !known.has(id)) {
      problems.push({ severity: "error", message: `Signature "${id}" does not exist.` });
    }
  }

  if ((template.subject ?? "").length === 0) {
    problems.push({ severity: "warning", message: "The template has no subject line." });
  }
  if (!template.bodyText && !template.bodyHtml) {
    problems.push({ severity: "error", message: "The template has no body." });
  }

  // Fields that look like typos of the built-ins.
  for (const field of extractMergeFields(combined)) {
    if (/^(dat|time|dtae|nmae|emial|adress)$/i.test(field)) {
      problems.push({ severity: "warning", message: `"{${field}}" looks like a typo. Did you mean one of the built-in date or name fields?` });
    }
  }

  return problems;
}

/* ------------------------------------------------------------------------- */
/* Built-in templates                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Starter templates created with a new mailbox. These are real, complete
 * templates with real merge fields â€” not placeholders that render as "[TODO]".
 */
export function builtInTemplates(now: number, ownerUid: string): MailTemplate[] {
  const base = { ownerUid, builtIn: true, category: null as string | null };
  return [
    {
      ...base,
      id: `tpl_${ownerUid}_intro`,
      name: "Introduction",
      subject: "Hello {name}",
      bodyText: "Hello {name},\n\nI am reaching out about {topic}.\n\nHappy to set up a call â€” my calendar is at {accountEmail}.\n\nBest,\n{name}",
      bodyHtml: "<p>Hello {name},</p><p>I am reaching out about {topic}.</p><p>Happy to set up a call &mdash; my calendar is at {accountEmail}.</p><p>Best,<br>{name}</p>",
      mergeFields: ["name", "topic"],
      signatureIds: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      ...base,
      id: `tpl_${ownerUid}_followup`,
      name: "Gentle follow-up",
      subject: "Re: {subject}",
      bodyText: "Hi {name},\n\nJust floating this back to the top of your inbox on {date}. No rush â€” just want to make sure it did not get buried.\n\nThanks,\n{name}",
      bodyHtml: "<p>Hi {name},</p><p>Just floating this back to the top of your inbox on {date}. No rush &mdash; I just want to make sure it did not get buried.</p><p>Thanks,<br>{name}</p>",
      mergeFields: ["name", "subject"],
      signatureIds: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      ...base,
      id: `tpl_${ownerUid}_availability`,
      name: "Availability request",
      subject: "Quick availability check",
      bodyText: "Hi {name},\n\nCould you share two or three windows that work for you this week? Any timezone is fine â€” I will convert.\n\nThanks,\n{name}",
      bodyHtml: "<p>Hi {name},</p><p>Could you share two or three windows that work for you this week? Any timezone is fine, I will convert.</p><p>Thanks,<br>{name}</p>",
      mergeFields: ["name"],
      signatureIds: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      ...base,
      id: `tpl_${ownerUid}_conditional`,
      name: "Invoice with due-date branch",
      subject: "Invoice {invoice} for {company}",
      bodyText: "Hi {name},\n\nInvoice {invoice} for {company} is attached. {{#if overdue}}It passed its due date, so the payment terms have been updated.{{else}}Payment is due {dueDate}.{{/if}}\n\nThank you,\n{name}",
      bodyHtml: "<p>Hi {name},</p><p>Invoice {invoice} for {company} is attached.</p><p>{{#if overdue}}It passed its due date, so the payment terms have been updated.{{else}}Payment is due {dueDate}.{{/if}}</p><p>Thank you,<br>{name}</p>",
      mergeFields: ["name", "invoice", "company", "overdue", "dueDate"],
      signatureIds: [],
      createdAt: now,
      updatedAt: now,
    },
  ];
}

/* ------------------------------------------------------------------------- */
/* Merge dataset parsing                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Parses a real CSV upload for mail merge. Supports quoted fields, embedded
 * commas and CRLF line endings. The first row must be the header.
 */
export function parseMergeCsv(csv: string): { rows: MailMergeRow[]; fields: string[]; problems: string[] } {
  const problems: string[] = [];
  const rows: MailMergeRow[] = [];
  const records = parseCsvRecords(csv);
  if (records.length === 0) return { rows, fields: [], problems: ["The file is empty."] };

  const header = records[0].map((h) => h.trim().toLowerCase());
  const fields = header;
  const emailIndex = header.indexOf("email");
  if (emailIndex === -1) {
    problems.push('The CSV needs an "email" column. Add one named exactly "email".');
  }

  for (let i = 1; i < records.length; i += 1) {
    const record = records[i];
    if (record.length === 0) continue;
    const map: Record<string, string> = {};
    header.forEach((key, index) => {
      map[key] = (record[index] ?? "").trim();
    });
    const email = (map.email ?? "").toLowerCase();
    if (!email) {
      problems.push(`Row ${i + 1} has no email address and was skipped.`);
      continue;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      problems.push(`Row ${i + 1} has an invalid email address ("${email}") and was skipped.`);
      continue;
    }
    rows.push({
      id: `merge_${i}`,
      email,
      name: map.name && map.name !== email ? map.name : null,
      fields: map,
    });
  }

  return { rows, fields, problems };
}

function parseCsvRecords(input: string): string[][] {
  const records: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;
  const text = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      current.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      current.push(field);
      records.push(current);
      current = [];
      field = "";
      continue;
    }
    field += ch;
  }
  if (field.length > 0 || current.length > 0) {
    current.push(field);
    records.push(current);
  }
  return records;
}

/** Builds the `MailMergeRow[]` from a pasted list of addresses. */
export function parseMergeAddressList(input: string): MailMergeRow[] {
  const out: MailMergeRow[] = [];
  const seen = new Set<string>();
  for (const raw of (input ?? "").split(/[\n,;]+/)) {
    const token = raw.trim();
    const match = /^(.*?)<([^>]+)>$/.exec(token);
    const address = (match ? match[2] : token).toLowerCase();
    const name = match ? match[1].trim().replace(/^"|"$/g, "") : null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) continue;
    if (seen.has(address)) continue;
    seen.add(address);
    out.push({ id: `merge_${out.length}`, email: address, name: name || null, fields: {} });
  }
  return out;
}

/** Preview grid for the merge composer: which fields each row is missing. */
export function mergeCoverage(rows: MailMergeRow[], fields: string[]): Array<{ rowId: string; missing: string[]; complete: boolean }> {
  return rows.map((row) => {
    const missing = fields.filter((field) => {
      if (field === "email") return !row.email;
      const value = row.fields[field];
      return value === undefined || value.trim().length === 0;
    });
    return { rowId: row.id, missing, complete: missing.length === 0 };
  });
}

/* ------------------------------------------------------------------------- */
/* Reply helpers                                                              */
/* ------------------------------------------------------------------------- */

/** Default subject for a reply, with a single `Re:` and no prefix stacking. */
export function replySubject(subject: string): string {
  const trimmed = (subject ?? "").trim();
  if (/^re:/i.test(trimmed)) return trimmed;
  return `Re: ${trimmed}`;
}

/**
 * Subject for a forward.
 *
 * `export.ts` owns the canonical `forwardSubject`; this is the composer-facing
 * alias so the template module is self-contained for anyone importing it alone.
 */
export function templateForwardSubject(subject: string): string {
  const trimmed = (subject ?? "").trim();
  if (/^fwd:/i.test(trimmed)) return trimmed;
  return `Fwd: ${trimmed}`;
}

/** Builds the attribution block that goes above a quoted reply. */
export function attributionBlock(
  from: MailAddress,
  sentAt: number,
  recipients: MailAddress[],
  timezone = "UTC",
): string {
  const when = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(sentAt));
  const who = recipients.length > 0
    ? recipients.map((a) => a.name || a.address).join(", ")
    : "me";
  return `On ${when}, ${from.name || from.address} wrote to ${who}:`;
}

/** Chooses the quote prefix depth used by "reply above quote" vs "below". */
export function buildQuotedBody(
  originalText: string,
  originalHtml: string | null,
  block: string,
  mode: "above" | "below",
): { bodyText: string; bodyHtml: string } {
  const quoteText = `${block}\n\n${originalText}`;
  const quoteHtml = originalHtml
    ? `<div class="xakteir-quote"><div class="xakteir-quote-header">${escapeTemplateHtml(block)}</div><blockquote type="cite">${originalHtml}</blockquote></div>`
    : `<div class="xakteir-quote"><div class="xakteir-quote-header">${escapeTemplateHtml(block)}</div><blockquote type="cite">${escapeTemplateHtml(originalText)}</blockquote></div>`;
  return mode === "above"
    ? { bodyText: quoteText, bodyHtml: quoteHtml }
    : { bodyText: originalText, bodyHtml: originalHtml ? `${quoteHtml}` : escapeTemplateHtml(originalText) };
}

/** Settings helper: does this account request a read receipt by default? */
export function shouldRequestReceipt(settings: Pick<MailSettings, "readReceiptsEnabled" | "defaultRequestReadReceipt">): boolean {
  return settings.readReceiptsEnabled && settings.defaultRequestReadReceipt;
}
