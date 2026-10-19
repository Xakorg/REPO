/**
 * Xakteir Mail — Sync client
 * ============================================================================
 * The single transport between any surface (web tab, VoltraMax, VoltraPlay) and
 * `POST /api/mail/sync`. It is deliberately the only place in the client that
 * knows the wire shape, so a change to the route's contract shows up in one file.
 *
 * Protocol
 * --------
 * A surface keeps a monotonic `cursor` (the account's change counter). Each sync
 * is one round trip carrying:
 *
 *   { cursor, surface, deviceId, limit, mutations[], settings?, dispatch?: bool }
 *
 * and receiving:
 *
 *   { cursor, serverTime, changes[], tombstones[], advanced{}, hasMore, applied[] }
 *
 * Properties the client guarantees, because the route enforces them too:
 *
 *   - **Idempotency.** Every mutation carries a client uuid. Replaying a
 *     mutation the server already applied is a no-op, so an interrupted request
 *     can be retried verbatim.
 *   - **Monotonic cursor.** `cursor` never moves backwards, even if a server
 *     restart resets the counter; the route clamps it.
 *   - **No full re-sync in normal operation.** Only `changes` since `cursor`
 *     come back. `forceFullResync()` exists for recovery and is explicit.
 *   - **Backpressure.** `limit` is honoured; `hasMore` tells the caller to come
 *     straight back rather than waiting for its poll timer.
 *
 * Errors are typed so the UI can distinguish "you are offline" (retry, show the
 * outbox) from "the server rejected this" (surface the message, do not retry).
 */

import { MAIL_LIMITS } from "./schema";
import type {
  MailCollectionId,
  MailMutation,
  MailRemoteChange,
  MailSettings,
  MailSyncPullResult,
} from "./types";

/* ------------------------------------------------------------------------- */
/* Errors                                                                     */
/* ------------------------------------------------------------------------- */

export type SyncErrorKind =
  | "offline"
  | "unauthorized"
  | "forbidden"
  | "rate-limited"
  | "conflict"
  | "validation"
  | "server"
  | "malformed";

export class SyncError extends Error {
  readonly kind: SyncErrorKind;

  readonly httpStatus: number | null;

  readonly retryable: boolean;

  /** Server-provided field problems, for the UI to render inline. */
  readonly problems: Array<{ field: string; message: string }>;

  constructor(
    kind: SyncErrorKind,
    message: string,
    options: { httpStatus?: number | null; problems?: Array<{ field: string; message: string }> } = {},
  ) {
    super(message);
    this.name = "SyncError";
    this.kind = kind;
    this.httpStatus = options.httpStatus ?? null;
    this.retryable = kind === "offline" || kind === "rate-limited" || kind === "server";
    this.problems = options.problems ?? [];
  }
}

/* ------------------------------------------------------------------------- */
/* Client                                                                     */
/* ------------------------------------------------------------------------- */

export type MailSurface = "web" | "voltramax" | "voltraplay";

export interface SyncClientOptions {
  /** Firebase ID token. Refreshed by the caller before each call if needed. */
  getIdToken: () => Promise<string | null>;
  /** Base URL; defaults to same-origin. */
  baseUrl?: string;
  /** Injectable fetch for tests and for the native bridge. */
  fetchImpl?: typeof fetch;
  /** Reported to the server so the Account Manager can list devices. */
  surface: MailSurface;
  /** Stable per-installation id, used for `lastWriter` conflict resolution. */
  deviceId: string;
  /** Called when the server reports connectivity problems. */
  onConnectivityChange?: (online: boolean) => void;
}

export interface SyncRequest {
  cursor: number;
  mutations?: MailMutation[];
  /** Patch the client wants applied server-side. */
  settingsPatch?: Record<string, unknown>;
  /** Ask the server to run the dispatcher as part of this round trip. */
  requestDispatch?: boolean;
  /** Page size for the pull half. */
  limit?: number;
  /** Set when the client believes its local state is unusable. */
  fullResync?: boolean;
}

export interface SyncResponse extends MailSyncPullResult {
  /** Server echo of the mutations it actually applied. */
  applied: Array<{ mutationId: string; docId: string; collection: MailCollectionId; revision: number }>;
  /** Mutations the server refused, with the reason. */
  rejected: Array<{ mutationId: string; reason: string; field?: string }>;
  /** True when the server had to clamp our cursor (counter reset detected). */
  cursorRewound: boolean;
}

export class MailSyncClient {
  private readonly options: SyncClientOptions;

  private inFlight: Promise<SyncResponse> | null = null;

  private lastCursor = 0;

  private consecutiveFailures = 0;

  constructor(options: SyncClientOptions) {
    this.options = options;
  }

  get cursor(): number {
    return this.lastCursor;
  }

  /** Restores the cursor from local persistence after a reload. */
  restoreCursor(cursor: number): void {
    if (Number.isFinite(cursor) && cursor > this.lastCursor) this.lastCursor = Math.trunc(cursor);
  }

  get failureCount(): number {
    return this.consecutiveFailures;
  }

  /**
   * Performs one sync round trip. Concurrent callers share the in-flight
   * request rather than issuing a second one, which is what stops a burst of
   * Firestore listeners from stampeding the route.
   */
  async sync(request: SyncRequest): Promise<SyncResponse> {
    if (this.inFlight) return this.inFlight;
    const run = this.performSync(request).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async performSync(request: SyncRequest): Promise<SyncResponse> {
    const doFetch = this.options.fetchImpl ?? fetch;
    const url = `${this.options.baseUrl ?? ""}/api/mail/sync`;
    const token = await this.options.getIdToken().catch(() => null);

    if (!token) {
      this.consecutiveFailures += 1;
      this.options.onConnectivityChange?.(false);
      throw new SyncError("unauthorized", "Not signed in to Xakteir, so the mailbox cannot be synced.");
    }

    const body = {
      cursor: request.fullResync ? 0 : request.cursor ?? this.lastCursor,
      surface: this.options.surface,
      deviceId: this.options.deviceId,
      limit: clamp(request.limit ?? 400, 1, MAIL_LIMITS.maxThreadsPerPullPage),
      fullResync: request.fullResync ?? false,
      requestDispatch: request.requestDispatch ?? false,
      mutations: (request.mutations ?? []).slice(0, MAIL_LIMITS.maxMutationsPerPush),
      settings: request.settingsPatch ?? null,
    };

    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": `${this.options.deviceId}:${body.cursor}`,
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      this.consecutiveFailures += 1;
      this.options.onConnectivityChange?.(false);
      throw new SyncError("offline", `Could not reach the Xakteir mail service: ${(error as Error).message}`);
    }

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new SyncError("malformed", "The mail service returned a response that is not valid JSON.");
    }

    if (!response.ok) {
      this.consecutiveFailures += 1;
      throw toSyncError(response.status, parsed, response.headers);
    }

    this.consecutiveFailures = 0;
    this.options.onConnectivityChange?.(true);

    const cursor = typeof parsed.cursor === "number" ? parsed.cursor : this.lastCursor;
    const cursorRewound = parsed.cursorRewound === true || cursor < this.lastCursor;
    // Never move backwards; a server counter reset is repaired on the next
    // full resync rather than by rewinding our view of the world.
    this.lastCursor = Math.max(this.lastCursor, cursor);

    return {
      cursor: this.lastCursor,
      serverTime: typeof parsed.serverTime === "number" ? parsed.serverTime : Date.now(),
      changes: (parsed.changes as MailRemoteChange[]) ?? [],
      tombstones: (parsed.tombstones as Array<{ collection: MailCollectionId; docId: string }>) ?? [],
      advanced: (parsed.advanced as MailSyncPullResult["advanced"]) ?? { snoozed: [], scheduled: [] },
      hasMore: parsed.hasMore === true,
      applied: (parsed.applied as SyncResponse["applied"]) ?? [],
      rejected: (parsed.rejected as SyncResponse["rejected"]) ?? [],
      cursorRewound,
    };
  }

  /**
   * Drains every pending page. Used after a long offline period so the mailbox
   * catches up before the user starts reading.
   */
  async syncUntilCaughtUp(
    request: SyncRequest,
    maxPages = 20,
  ): Promise<{ pages: number; changes: MailRemoteChange[]; mutations: MailMutation[]; tombstones: Array<{ collection: MailCollectionId; docId: string }> }> {
    const changes: MailRemoteChange[] = [];
    const tombstones: Array<{ collection: MailCollectionId; docId: string }> = [];
    let cursor = request.cursor;
    let pages = 0;
    // Only the first page carries mutations; later pages just pull.
    let pending = request.mutations ?? [];
    let settingsPatch = request.settingsPatch;

    while (pages < maxPages) {
      pages += 1;
      const response = await this.sync({
        ...request,
        cursor,
        mutations: pending,
        settingsPatch,
        fullResync: pages === 1 ? request.fullResync : false,
      });
      changes.push(...response.changes);
      tombstones.push(...response.tombstones);
      cursor = response.cursor;
      pending = [];
      settingsPatch = undefined;
      if (!response.hasMore) break;
    }

    return { pages, changes, mutations: request.mutations ?? [], tombstones };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toSyncError(status: number, body: Record<string, unknown>, headers: Headers): SyncError {
  const detail = typeof body.error === "string" ? body.error : `HTTP ${status}`;
  const problems = Array.isArray(body.problems)
    ? (body.problems as Array<{ field: string; message: string }>)
    : [];

  if (status === 401) return new SyncError("unauthorized", detail, { httpStatus: status });
  if (status === 403) {
    return new SyncError(
      "forbidden",
      `${detail} The mailbox is account-scoped, so the signed-in uid must match the owner of these documents.`,
      { httpStatus: status, problems },
    );
  }
  if (status === 409) return new SyncError("conflict", detail, { httpStatus: status, problems });
  if (status === 422 || status === 400) return new SyncError("validation", detail, { httpStatus: status, problems });
  if (status === 429) {
    const retryAfter = Number(headers.get("retry-after") ?? "30");
    return new SyncError("rate-limited", `${detail} Retry in ${retryAfter} s.`, { httpStatus: status });
  }
  if (status >= 500) return new SyncError("server", detail, { httpStatus: status });
  return new SyncError("malformed", detail, { httpStatus: status });
}

/* ------------------------------------------------------------------------- */
/* Mutation construction                                                      */
/* ------------------------------------------------------------------------- */

let mutationCounter = 0;

/** Builds an outbound mutation. The id doubles as the idempotency key. */
export function buildMutation(
  ownerUid: string,
  collection: MailCollectionId,
  docId: string,
  op: MailMutation["op"],
  fields: Record<string, unknown>,
  options: { baseRevision?: number; surface?: MailSurface; now?: number } = {},
): MailMutation {
  mutationCounter += 1;
  const now = options.now ?? Date.now();
  return {
    id: `mut_${now.toString(36)}_${mutationCounter.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    ownerUid,
    collection,
    docId,
    op,
    fields,
    baseRevision: options.baseRevision ?? 0,
    clientTs: now,
    surface: options.surface ?? "web",
  };
}

/** Batch of mutations with a shared owner and base revision. */
export class MailOutbox {
  private readonly ownerUid: string;

  private readonly surface: MailSurface;

  private readonly deviceId: string;

  private queue: MailMutation[] = [];

  private seen = new Set<string>();

  private baseRevision = 0;

  constructor(ownerUid: string, deviceId: string, surface: MailSurface = "web") {
    this.ownerUid = ownerUid;
    this.deviceId = deviceId;
    this.surface = surface;
  }

  get size(): number {
    return this.queue.length;
  }

  setBaseRevision(revision: number): void {
    this.baseRevision = revision;
  }

  /** Queues a mutation, collapsing repeated writes to the same document. */
  push(
    collection: MailCollectionId,
    docId: string,
    op: MailMutation["op"],
    fields: Record<string, unknown>,
  ): MailMutation {
    // Collapse: the newest write to a document supersedes the queued one.
    this.queue = this.queue.filter((m) => !(m.collection === collection && m.docId === docId));
    const mutation = buildMutation(this.ownerUid, collection, docId, op, { ...fields, lastWriter: this.deviceId }, {
      baseRevision: this.baseRevision,
      surface: this.surface,
    });
    this.queue.push(mutation);
    this.seen.add(mutation.id);
    return mutation;
  }

  /** Sets a flag on a message, the most common operation by far. */
  setMessageFlag(docId: string, field: string, value: unknown): MailMutation {
    return this.push("messages", docId, "update", { [field]: value });
  }

  /** Moves a message to a folder. */
  moveMessage(docId: string, folder: string): MailMutation {
    const patch: Record<string, unknown> = { folder, updatedAt: Date.now() };
    if (folder !== "inbox") patch.snoozedUntil = null;
    return this.push("messages", docId, "update", patch);
  }

  /** Trashes a message with a tombstone so the delete propagates. */
  trashMessage(docId: string, now = Date.now()): MailMutation {
    return this.push("messages", docId, "update", { deletedAt: now, folder: "trash", updatedAt: now });
  }

  /** Soft-deletes for good: sets `deletedAt`, which the pull side treats as a tombstone. */
  purge(docId: string, now = Date.now()): MailMutation {
    return this.push("messages", docId, "delete", { deletedAt: now });
  }

  /** Drains the queue for a sync push. */
  drain(): MailMutation[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }

  /** Puts a failed push back at the front so ordering is preserved on retry. */
  requeue(mutations: MailMutation[]): void {
    const known = new Set(this.queue.map((m) => m.id));
    for (const mutation of mutations) {
      if (!known.has(mutation.id)) this.queue.push(mutation);
    }
  }

  /** Serialises for persistence so a reload does not lose queued writes. */
  toJSON(): string {
    return JSON.stringify({ baseRevision: this.baseRevision, queue: this.queue });
  }

  /** Restores a persisted queue. Duplicates are dropped. */
  restore(json: string | null): void {
    if (!json) return;
    try {
      const parsed = JSON.parse(json) as { baseRevision?: number; queue?: MailMutation[] };
      this.baseRevision = Number(parsed.baseRevision ?? 0);
      const restored = (parsed.queue ?? []).filter((m) => m && typeof m.id === "string" && !this.seen.has(m.id));
      this.queue.push(...restored);
      for (const mutation of restored) this.seen.add(mutation.id);
    } catch {
      this.queue = [];
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Applying a pull                                                            */
/* ------------------------------------------------------------------------- */

export interface ApplyResult {
  /** Messages upserted. */
  upserted: number;
  /** Local documents that the server said no longer exist. */
  removed: number;
  /** Settings document replaced, if the pull carried one. */
  settings: MailSettings | null;
  /** Ids that need re-scoring because a dependency changed. */
  rescore: string[];
  /** Thread ids whose materialised row must be recomputed. */
  rebuildThreads: string[];
}

/**
 * Applies a pull to a local store. Takes plain record maps rather than the
 * Firestore SDK so it works identically against an in-memory cache, a Dexie
 * table or the native SQLite mirror.
 */
export function applyPull(
  local: {
    messages: Map<string, Record<string, unknown>>;
    threads: Map<string, Record<string, unknown>>;
    labels: Map<string, Record<string, unknown>>;
    accounts: Map<string, Record<string, unknown>>;
    drafts: Map<string, Record<string, unknown>>;
    attachments: Map<string, Record<string, unknown>>;
    receipts: Map<string, Record<string, unknown>>;
    events: Map<string, Record<string, unknown>>;
    rules: Map<string, Record<string, unknown>>;
    templates: Map<string, Record<string, unknown>>;
    signatures: Map<string, Record<string, unknown>>;
  },
  pull: SyncResponse,
  options: { now?: number } = {},
): ApplyResult {
  const now = options.now ?? Date.now();
  const rescore = new Set<string>();
  const rebuild = new Set<string>();
  let settings: MailSettings | null = null;

  for (const change of pull.changes) {
    const record = change as unknown as Record<string, unknown>;
    switch (change.collection) {
      case "messages": {
        const previous = local.messages.get(change.docId);
        local.messages.set(change.docId, { ...previous, ...record, id: change.docId });
        if (previous && previous.threadId !== record.threadId) rebuild.add(String(record.threadId ?? previous.threadId));
        rescore.add(change.docId);
        break;
      }
      case "threads": {
        const previous = local.threads.get(change.docId);
        local.threads.set(change.docId, { ...previous, ...record, id: change.docId });
        rebuild.add(change.docId);
        break;
      }
      case "labels":
        local.labels.set(change.docId, { ...local.labels.get(change.docId), ...record, id: change.docId });
        break;
      case "accounts":
        local.accounts.set(change.docId, { ...local.accounts.get(change.docId), ...record, id: change.docId });
        break;
      case "drafts":
        local.drafts.set(change.docId, { ...local.drafts.get(change.docId), ...record, id: change.docId });
        break;
      case "attachments":
        local.attachments.set(change.docId, { ...local.attachments.get(change.docId), ...record, id: change.docId });
        break;
      case "receipts":
        local.receipts.set(change.docId, { ...local.receipts.get(change.docId), ...record, id: change.docId });
        break;
      case "events":
        local.events.set(change.docId, { ...local.events.get(change.docId), ...record, id: change.docId });
        break;
      case "rules":
        local.rules.set(change.docId, { ...local.rules.get(change.docId), ...record, id: change.docId });
        break;
      case "templates":
        local.templates.set(change.docId, { ...local.templates.get(change.docId), ...record, id: change.docId });
        break;
      case "signatures":
        local.signatures.set(change.docId, { ...local.signatures.get(change.docId), ...record, id: change.docId });
        break;
      case "settings":
        settings = record as unknown as MailSettings;
        break;
      default:
        break;
    }
  }

  let removed = 0;
  for (const tombstone of pull.tombstones) {
    const map = mapForCollection(local, tombstone.collection);
    if (!map) continue;
    if (map.delete(tombstone.docId)) removed += 1;
  }

  return {
    upserted: pull.changes.length,
    removed,
    settings,
    rescore: Array.from(rescore),
    rebuildThreads: Array.from(rebuild).filter(Boolean),
  };
}

function mapForCollection(
  local: Record<string, Map<string, Record<string, unknown>> | unknown>,
  collection: MailCollectionId,
): Map<string, Record<string, unknown>> | null {
  const key = `${collection}`;
  const candidate = (local as Record<string, Map<string, Record<string, unknown>> | unknown>)[key];
  return candidate instanceof Map ? candidate : null;
}

/* ------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* ------------------------------------------------------------------------- */

export function describeSyncState(client: MailSyncClient, lastSuccessAt: number | null): {
  status: "idle" | "syncing" | "offline" | "error";
  text: string;
} {
  if (client.inFlight) return { status: "syncing", text: "Syncing" };
  if (client.failureCount === 0 && lastSuccessAt) {
    const seconds = Math.round((Date.now() - lastSuccessAt) / 1000);
    return { status: "idle", text: seconds < 60 ? "Synced just now" : `Synced ${Math.round(seconds / 60)} min ago` };
  }
  if (client.failureCount > 0) {
    return { status: "offline", text: `Offline, ${client.failureCount} failed attempt${client.failureCount === 1 ? "" : "s"}` };
  }
  return { status: "idle", text: "Not synced yet" };
}

/** Poll interval with backoff, so a long outage does not hammer the route. */
export function nextPollDelayMs(failures: number, baseSeconds = 120, maxSeconds = 900): number {
  if (failures <= 0) return baseSeconds * 1000;
  const seconds = Math.min(maxSeconds, baseSeconds * 2 ** Math.min(6, failures - 1));
  return seconds * 1000;
}
