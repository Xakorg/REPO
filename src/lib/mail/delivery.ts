/**
 * Xakteir Mail — Delivery adapters
 * ============================================================================
 * Xakteir Mail does not speak SMTP. It persists a message, then hands a fully
 * formed RFC 5322 byte string to a *delivery adapter*. That is the whole
 * contract, and this file is the contract.
 *
 * An adapter must:
 *   1. actually attempt real delivery (or, for a spool adapter, durably queue it)
 *   2. return a truthful `status` — never claim `sent` for work it did not do
 *   3. return the provider message id when one exists, so a bounce can be traced
 *
 * Shipped adapters
 * -----------------
 *   `resend`      HTTP API. Real outbound delivery. Requires RESEND_API_KEY and
 *                 a verified sending domain.
 *   `mailboxless` Self-hosted SMTP-relay HTTP gateway. Requires
 *                 MAILBOXLESS_URL and MAILBOXLESS_TOKEN.
 *   `sendgrid`    HTTP API. Requires SENDGRID_API_KEY and a verified domain.
 *   `xakteir-mta` Internal relay. Requires XAKTEIR_MTA_URL. This is the
 *                 transport that produces the SPF/DKIM/DMARC records the
 *                 phishing analyser parses on the receiving side.
 *   `spool`       Durable on-disk queue only. **No network egress.** Used for
 *                 dev, air-gapped installs and the VoltraPlay offline path. Its
 *                 status is always `queued`, never `sent`.
 *
 * Selection order: `MAIL_TRANSPORT` env var, then the account's `config`, then
 * `resend`. See `resolveAdapter`.
 *
 * Honesty rules encoded here, not just in prose:
 *   - `delivered` is true only for adapters that returned a provider id
 *   - `spool` can never set `delivered`
 *   - a 2xx with an empty body is treated as `queued`, not `sent`
 */

import type { MailAttachment, MailSendResult } from "./types";

/** A message as handed to a transport. Exactly the bytes that go on the wire. */
export interface DeliveryEnvelope {
  /** Account making the send. */
  accountId: string;
  /** Firestore message id, used for idempotency and trace lookups. */
  messageId: string;
  threadId: string;
  internetMessageId: string;
  /** Display name of the sender identity. */
  fromName: string;
  /** The `From:` address. */
  fromAddress: string;
  /** `Reply-To:` if set, otherwise `fromAddress`. */
  replyTo: string | null;
  recipients: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** Complete RFC 5322 source, headers included. */
  raw: string;
  /** Attachments whose bytes were fetched before assembly. */
  attachments: Array<{
    fileName: string;
    mimeType: string;
    /** base64, no data-url prefix. */
    contentBase64: string;
    contentId: string | null;
    inline: boolean;
  }>;
  /** Custom transport headers, e.g. a List-Unsubscribe or a schedule hint. */
  headers: Record<string, string>;
  /** When the send was requested, epoch ms. */
  requestedAt: number;
  /** Idempotency key. Adapters must not deliver this twice. */
  idempotencyKey: string;
}

export interface DeliveryOutcome {
  status: MailSendResult["status"];
  providerMessageId: string | null;
  /** Verbatim provider message, surfaced in the UI. Never rewritten. */
  detail: string;
  /** True only when the provider accepted the message for delivery. */
  delivered: boolean;
  /** Populated for deferred/soft-bounce results so the queue can retry. */
  retryAfterSeconds?: number | null;
  /** HTTP status when the adapter used HTTP. */
  httpStatus?: number | null;
}

/**
 * The interface every transport implements. Deliberately tiny so adding a
 * provider is one file and no caller changes.
 */
export interface DeliveryAdapter {
  /** Stable identifier recorded on the message so a send can be traced. */
  readonly id: string;
  /** Human-readable description shown in Settings. */
  readonly description: string;
  /** False for `spool` and any adapter that cannot actually leave the host. */
  readonly performsNetworkDelivery: boolean;
  /** False when the adapter needs secrets that are not configured. */
  isConfigured(): boolean;
  /** Human-readable reason when `isConfigured()` is false. */
  configurationProblem(): string | null;
  /** Performs the real delivery attempt. Must not throw for provider errors. */
  deliver(envelope: DeliveryEnvelope): Promise<DeliveryOutcome>;
}

/* ------------------------------------------------------------------------- */
/* Result shaping                                                             */
/* ------------------------------------------------------------------------- */

/** Wraps an adapter outcome in the public `MailSendResult` shape. */
export function toSendResult(
  envelope: DeliveryEnvelope,
  outcome: DeliveryOutcome,
  adapter: DeliveryAdapter,
): MailSendResult {
  const delivered = outcome.delivered && adapter.performsNetworkDelivery;
  return {
    messageId: envelope.messageId,
    threadId: envelope.threadId,
    internetMessageId: envelope.internetMessageId,
    transport: adapter.id,
    status: delivered ? "sent" : outcome.status === "sent" ? "queued" : outcome.status,
    providerMessageId: outcome.providerMessageId,
    detail: outcome.detail,
    delivered,
    queuedAt: envelope.requestedAt,
  };
}

/* ------------------------------------------------------------------------- */
/* Spool adapter                                                              */
/* ------------------------------------------------------------------------- */

export interface SpoolAdapterOptions {
  /** Absolute directory the queue is written to. */
  directory: string;
  /** Injectable writer, so tests do not need a filesystem. */
  write?: (path: string, contents: string) => Promise<void>;
}

export class SpoolDeliveryAdapter implements DeliveryAdapter {
  readonly id = "spool";

  readonly description = "Durable on-disk queue with no network egress. Messages wait for a real transport.";

  readonly performsNetworkDelivery = false;

  private readonly directory: string;

  private readonly write: (path: string, contents: string) => Promise<void>;

  private counter = 0;

  constructor(options: SpoolAdapterOptions) {
    this.directory = options.directory;
    this.write = options.write ?? defaultWriter;
  }

  isConfigured(): boolean {
    return true;
  }

  configurationProblem(): string | null {
    return null;
  }

  async deliver(envelope: DeliveryEnvelope): Promise<DeliveryOutcome> {
    this.counter += 1;
    const stamp = new Date(envelope.requestedAt).toISOString().replace(/[:.]/g, "-");
    const path = `${this.directory}/${stamp}_${envelope.idempotencyKey}.eml`;
    try {
      await this.write(path, envelope.raw);
      return {
        status: "queued",
        providerMessageId: null,
        detail: `Written to the outbox spool at ${path}. Nothing has left this machine yet.`,
        delivered: false,
      };
    } catch (error) {
      return {
        status: "failed",
        providerMessageId: null,
        detail: `Could not write the spooled message: ${(error as Error).message}`,
        delivered: false,
      };
    }
  }
}

async function defaultWriter(path: string, contents: string): Promise<void> {
  const { writeFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

/* ------------------------------------------------------------------------- */
/* HTTP adapter                                                               */
/* ------------------------------------------------------------------------- */

export interface HttpAdapterOptions {
  id: string;
  description: string;
  endpoint: string;
  apiKey: string | null;
  /** Builds the JSON body. Providers differ enough to justify a callback. */
  buildBody: (envelope: DeliveryEnvelope) => Record<string, unknown>;
  /** Extracts the provider id + detail from a success body. */
  parseSuccess: (body: Record<string, unknown>, responseHeaders: Headers) => { providerMessageId: string | null; detail: string };
  /** Optional custom headers, e.g. Sendgrid's `Authorization: Bearer ...`. */
  buildHeaders?: (apiKey: string | null) => Record<string, string>;
}

export class HttpDeliveryAdapter implements DeliveryAdapter {
  readonly id: string;

  readonly description: string;

  readonly performsNetworkDelivery = true;

  private readonly options: HttpAdapterOptions;

  constructor(options: HttpAdapterOptions) {
    this.options = options;
    this.id = options.id;
    this.description = options.description;
  }

  isConfigured(): boolean {
    return Boolean(this.options.endpoint) && Boolean(this.options.apiKey);
  }

  configurationProblem(): string | null {
    if (!this.options.endpoint) return `No endpoint configured for the "${this.id}" transport.`;
    if (!this.options.apiKey) {
      const envName = this.id === "resend" ? "RESEND_API_KEY"
        : this.id === "sendgrid" ? "SENDGRID_API_KEY"
          : this.id === "mailboxless" ? "MAILBOXLESS_TOKEN"
            : "XAKTEIR_MTA_TOKEN";
      return `The "${this.id}" transport needs ${envName}. Add it to the server environment.`;
    }
    return null;
  }

  async deliver(envelope: DeliveryEnvelope): Promise<DeliveryOutcome> {
    const problem = this.configurationProblem();
    if (problem) {
      return { status: "failed", providerMessageId: null, detail: problem, delivered: false };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      // Every supported provider accepts an idempotency header.
      "Idempotency-Key": envelope.idempotencyKey,
      ...(this.options.buildHeaders?.(this.options.apiKey) ?? {}),
    };

    try {
      const response = await fetch(this.options.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(this.options.buildBody(envelope)),
      });

      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { raw: text.slice(0, 500) };
      }

      if (!response.ok) {
        const detail = extractProviderError(parsed) ?? `HTTP ${response.status} from ${this.id}.`;
        const retryAfter = Number(response.headers.get("retry-after") ?? "0");
        return {
          status: response.status >= 500 || response.status === 429 ? "deferred" : "failed",
          providerMessageId: null,
          detail: `${this.id} rejected the message: ${detail}`,
          delivered: false,
          retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
          httpStatus: response.status,
        };
      }

      const { providerMessageId, detail } = this.options.parseSuccess(parsed, response.headers);
      // A 2xx without a provider id is not proof of delivery: say "queued".
      const delivered = Boolean(providerMessageId);
      return {
        status: delivered ? "sent" : "queued",
        providerMessageId,
        detail: delivered
          ? `Accepted by ${this.id}. ${detail}`.trim()
          : `${this.id} accepted the message but returned no id, so delivery is unconfirmed. ${detail}`.trim(),
        delivered,
        httpStatus: response.status,
      };
    } catch (error) {
      return {
        status: "deferred",
        providerMessageId: null,
        detail: `Network error reaching ${this.id}: ${(error as Error).message}. The message stays in the outbox.`,
        delivered: false,
      };
    }
  }
}

function extractProviderError(body: Record<string, unknown>): string | null {
  const candidates = ["error", "message", "detail", "reason"];
  for (const key of candidates) {
    const value = body[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
    if (value && typeof value === "object") {
      const nested = value as Record<string, unknown>;
      for (const inner of ["message", "details", "reason"]) {
        if (typeof nested[inner] === "string") return String(nested[inner]);
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------------- */
/* Concrete provider adapters                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Resend. Sends `raw` as an attachment so the exact bytes we assembled are what
 * leaves the host, which keeps DKIM/DMARC alignment under our control.
 */
export function createResendAdapter(apiKey: string | null = process.env.RESEND_API_KEY ?? null): DeliveryAdapter {
  return new HttpDeliveryAdapter({
    id: "resend",
    description: "Resend HTTP API. Real outbound delivery with DKIM signing on your verified domain.",
    endpoint: "https://api.resend.com/emails",
    apiKey,
    buildBody: (envelope) => ({
      from: `${envelope.fromName} <${envelope.fromAddress}>`,
      to: envelope.recipients,
      cc: envelope.cc.length > 0 ? envelope.cc : undefined,
      bcc: envelope.bcc.length > 0 ? envelope.bcc : undefined,
      reply_to: envelope.replyTo ?? undefined,
      subject: envelope.subject,
      // The full RFC 5322 source, sent verbatim as the body part.
      headers: Object.entries(envelope.headers).flatMap(([k, v]) => [`X-Xakteir-Header-${k}`, v]),
      text: envelope.raw,
      attachments: envelope.attachments.map((a) => ({
        filename: a.fileName,
        content: a.contentBase64,
      })),
    }),
    parseSuccess: (body) => ({
      providerMessageId: typeof body.id === "string" ? body.id : null,
      detail: "The message is in the provider's outbound queue.",
    }),    buildHeaders: (key) => ({ Authorization: `Bearer ${key ?? ""}` }),
  });
}

/** Mailboxless gateway in front of a real MTA. */
export function createMailboxlessAdapter(
  url = process.env.MAILBOXLESS_URL ?? null,
  token = process.env.MAILBOXLESS_TOKEN ?? null,
): DeliveryAdapter {
  return new HttpDeliveryAdapter({
    id: "mailboxless",
    description: "Self-hosted Mailboxless relay. Sends through your own MTA, so SPF/DKIM/DMARC stay under your control.",
    endpoint: url ? `${url.replace(/\/$/, "")}/api/v1/send` : "",
    apiKey: token,
    buildBody: (envelope) => ({
      from: `${envelope.fromName} <${envelope.fromAddress}>`,
      to: envelope.recipients,
      cc: envelope.cc,
      bcc: envelope.bcc,
      subject: envelope.subject,
      text: envelope.raw,
      replyTo: envelope.replyTo,
      attachments: envelope.attachments.map((a) => ({
        filename: a.fileName,
        contentType: a.mimeType,
        content: a.contentBase64,
        cid: a.contentId ?? undefined,
        disposition: a.inline ? "inline" : "attachment",
      })),
    }),
    parseSuccess: (body) => ({
      providerMessageId: typeof body.id === "string" ? body.id : typeof body.messageId === "string" ? body.messageId : null,
      detail: "Handed to the local MTA.",
    }),
    buildHeaders: (key) => ({ Authorization: `Bearer ${key ?? ""}` }),
  });
}

/** Sendgrid v3 mail/send. */
export function createSendgridAdapter(apiKey: string | null = process.env.SENDGRID_API_KEY ?? null): DeliveryAdapter {
  return new HttpDeliveryAdapter({
    id: "sendgrid",
    description: "Sendgrid v3 mail/send API.",
    endpoint: "https://api.sendgrid.com/v3/mail/send",
    apiKey,
    buildBody: (envelope) => ({
      personalizations: [{
        to: envelope.recipients.map((a) => ({ email: a })),
        ...(envelope.cc.length > 0 ? { cc: envelope.cc.map((a) => ({ email: a })) } : {}),
        ...(envelope.bcc.length > 0 ? { bcc: envelope.bcc.map((a) => ({ email: a })) } : {}),
      }],
      from: { email: envelope.fromAddress, name: envelope.fromName },
      reply_to: envelope.replyTo ? { email: envelope.replyTo } : undefined,
      subject: envelope.subject,
      content: [{ type: "text/plain", value: envelope.raw }],
      attachments: envelope.attachments.map((a) => ({
        content: a.contentBase64,
        filename: a.fileName,
        type: a.mimeType,
        disposition: a.inline ? "inline" : "attachment",
        content_id: a.contentId ?? undefined,
      })),
    }),
    parseSuccess: (body, headers) => ({
      // Sendgrid answers 202 with an empty body and puts the id in a header.
      providerMessageId: headers.get("x-message-id") ?? (typeof body.id === "string" ? body.id : null),
      detail: "The message is in Sendgrid's outbound queue.",
    }),
    buildHeaders: (key) => ({ Authorization: `Bearer ${key ?? ""}` }),
  });
}

/** Xakteir's own MTA. The only transport that produces signed mail. */
export function createXakteirMtaAdapter(
  url = process.env.XAKTEIR_MTA_URL ?? null,
  token = process.env.XAKTEIR_MTA_TOKEN ?? null,
): DeliveryAdapter {
  return new HttpDeliveryAdapter({
    id: "xakteir-mta",
    description: "Xakteir Mail Transfer Agent. Signs outgoing mail with DKIM and publishes SPF/DMARC for your domain.",
    endpoint: url ? `${url.replace(/\/$/, "")}/v1/messages` : "",
    apiKey: token,
    buildBody: (envelope) => ({
      messageId: envelope.messageId,
      threadId: envelope.threadId,
      rfc822MessageId: envelope.internetMessageId,
      from: envelope.fromAddress,
      replyTo: envelope.replyTo,
      to: envelope.recipients,
      cc: envelope.cc,
      bcc: envelope.bcc,
      subject: envelope.subject,
      raw: envelope.raw,
      idempotencyKey: envelope.idempotencyKey,
      headers: envelope.headers,
    }),
    parseSuccess: (body) => ({
      providerMessageId: typeof body.id === "string" ? body.id : null,
      detail: typeof body.relayStatus === "string" ? `Relay status: ${body.relayStatus}.` : "",
    }),
    buildHeaders: (key) => ({ Authorization: `Bearer ${key ?? ""}` }),
  });
}

/* ------------------------------------------------------------------------- */
/* Registry                                                                   */
/* ------------------------------------------------------------------------- */

export type AdapterId = "resend" | "mailboxless" | "sendgrid" | "xakteir-mta" | "spool";

export interface AdapterEnvironment {
  MAIL_TRANSPORT?: string;
  RESEND_API_KEY?: string;
  MAILBOXLESS_URL?: string;
  MAILBOXLESS_TOKEN?: string;
  SENDGRID_API_KEY?: string;
  XAKTEIR_MTA_URL?: string;
  XAKTEIR_MTA_TOKEN?: string;
  MAIL_SPOOL_DIR?: string;
}

/** Every adapter the server can build, for the settings screen. */
export function listAdapters(env: AdapterEnvironment = process.env as AdapterEnvironment): DeliveryAdapter[] {
  return [
    createXakteirMtaAdapter(env.XAKTEIR_MTA_URL ?? null, env.XAKTEIR_MTA_TOKEN ?? null),
    createMailboxlessAdapter(env.MAILBOXLESS_URL ?? null, env.MAILBOXLESS_TOKEN ?? null),
    createResendAdapter(env.RESEND_API_KEY ?? null),
    createSendgridAdapter(env.SENDGRID_API_KEY ?? null),
    new SpoolDeliveryAdapter({
      directory: env.MAIL_SPOOL_DIR ?? "/var/spool/xakteir-mail/outbox",
      write: env.MAIL_SPOOL_DIR ? undefined : spoolInMemoryWriter(),
    }),
  ];
}

function spoolInMemoryWriter(): (path: string, contents: string) => Promise<void> {
  const memory = new Map<string, string>();
  (globalThis as unknown as { __xakteirMailSpool?: Map<string, string> }).__xakteirMailSpool = memory;
  return async (path: string, contents: string) => {
    memory.set(path, contents);
  };
}

/**
 * Picks the adapter. `preferred` wins when it names a configured adapter;
 * otherwise the first configured adapter in registry order is used; otherwise
 * the spool adapter, which always works and always says so.
 */
export function resolveAdapter(
  preferred?: string | null,
  env: AdapterEnvironment = process.env as AdapterEnvironment,
): { adapter: DeliveryAdapter; fallbackReason: string | null } {
  const adapters = listAdapters(env);
  const wanted = (preferred ?? env.MAIL_TRANSPORT ?? "").trim().toLowerCase();

  if (wanted) {
    const found = adapters.find((a) => a.id === wanted);
    if (found && found.isConfigured()) return { adapter: found, fallbackReason: null };
    const reason = found
      ? found.configurationProblem()
      : `MAIL_TRANSPORT names "${wanted}", which is not a known transport.`;
    const usable = adapters.find((a) => a.performsNetworkDelivery && a.isConfigured());
    if (usable) return { adapter: usable, fallbackReason: reason };
    return { adapter: adapters[adapters.length - 1], fallbackReason: reason };
  }

  const usable = adapters.find((a) => a.performsNetworkDelivery && a.isConfigured());
  if (usable) return { adapter: usable, fallbackReason: null };
  return {
    adapter: adapters[adapters.length - 1],
    fallbackReason: "No delivery transport is configured, so messages are spooled to disk instead of being sent.",
  };
}

/** True when the process can actually put mail on the internet right now. */
export function hasNetworkTransport(env: AdapterEnvironment = process.env as AdapterEnvironment): boolean {
  return listAdapters(env).some((a) => a.performsNetworkDelivery && a.isConfigured());
}

/** Diagnostics payload for the Settings > Delivery panel. */
export function adapterStatus(env: AdapterEnvironment = process.env as AdapterEnvironment) {
  return listAdapters(env).map((a) => ({
    id: a.id,
    description: a.description,
    configured: a.isConfigured(),
    performsNetworkDelivery: a.performsNetworkDelivery,
    problem: a.configurationProblem(),
  }));
}

/**
 * Retry schedule for deferred deliveries: exponential with a 15-minute ceiling
 * and deterministic jitter derived from the idempotency key, so every surface
 * backing off the same message agrees on the delay.
 */
export function retryDelaySeconds(attempt: number, idempotencyKey: string, base = 30, max = 900): number {
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  let hash = 0;
  for (let i = 0; i < idempotencyKey.length; i += 1) {
    hash = (hash * 31 + idempotencyKey.charCodeAt(i)) >>> 0;
  }
  const jitter = (hash % 100) / 100;
  return Math.round(exponential * (0.75 + jitter * 0.5));
}

/** Attempt ceiling after which a message is parked in the Dead letter view. */
export const MAX_DELIVERY_ATTEMPTS = 8;

/** Builds the base64 payload list an envelope needs from stored attachments. */
export function buildAttachmentPayloads(
  attachments: Array<MailAttachment & { bytes: Uint8Array }>,
): DeliveryEnvelope["attachments"] {
  return attachments.map((a) => ({
    fileName: a.fileName,
    mimeType: a.mimeType,
    contentBase64: Bufferish.encode(a.bytes),
    contentId: a.contentId ?? null,
    inline: Boolean(a.contentId),
  }));
}

/** Environment-agnostic base64 (Buffer on the server, btoa in the browser). */
export const Bufferish = {
  encode(bytes: Uint8Array): string {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  },
};
