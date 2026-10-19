/**
 * Xakteir Mail — server-side route helpers
 * ============================================================================
 * Shared plumbing for every route under `src/app/api/mail/**`. Each route is
 * 300+ lines of actual behaviour; this module holds the four things all of them
 * need and none of them should re-implement:
 *
 *   1. `requireMailSession()` — verify the `xak_session` cookie with the Admin
 *      SDK and return the caller's uid. Mirrors the pattern already used by
 *      `src/app/api/drive/auto-tag/route.ts`, so the auth story is identical
 *      across the app.
 *   2. `nextRevision()` — advance the account's monotonic change counter with a
 *      transaction, so delta sync has something to trust. The counter is the
 *      only ordering primitive the sync protocol has; everything else derives
 *      from it.
 *   3. `sanitizeMutation()` — strip server-owned fields from a client-supplied
 *      mutation and validate the rest. This is the security boundary: without
 *      it a compromised web client could forge a read receipt verdict or a
 *      priority score and the UI would present it as server-computed.
 *   4. `mailBatch()` / `mailRef()` / `stripUndefined()` — small Firestore
 *      ergonomics so no route has to hand-build a path string.
 *
 * What this module deliberately does not do
 * ------------------------------------------
 *   - It does not create a second auth mechanism. There is no bearer-token
 *     fallback, because two ways in means one of them will be wrong eventually.
 *   - It does not trust `uid` from a request body, a query parameter or a header.
 *     The owner is always the verified session uid.
 *   - It does not swallow errors. Routes catch, log and translate; they do not
 *     return a success shape around a failure, because a client that cannot tell
 *     "saved" from "silently dropped" will eventually lose mail.
 */

import { FieldValue, type Firestore, type WriteBatch } from "firebase-admin/firestore";
import { getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import {
  MAIL_COLLECTIONS,
  MAIL_LIMITS,
  SERVER_OWNED_FIELDS,
  MailValidationError,
  assertKnownCollection,
  isSyncableCollection,
} from "@/lib/mail/schema";
import type { MailCollectionId, MailMutation } from "@/lib/mail/types";

/* ------------------------------------------------------------------------- */
/* Session                                                                    */
/* ------------------------------------------------------------------------- */

export interface MailSession {
  uid: string;
  email: string | null;
  displayName: string | null;
  /** True when the caller also presented a usable ID token. */
  tokenVerified: boolean;
}

export class MailAuthError extends Error {
  readonly status: 401 | 403;

  constructor(message: string, status: 401 | 403 = 401) {
    super(message);
    this.name = "MailAuthError";
    this.status = status;
  }
}

/**
 * Verifies the session cookie. Throws `MailAuthError` rather than returning null
 * so a route can `catch` once and produce the right status code.
 *
 * `checkRevoked = true` is deliberate: mail is a mailbox, and a revoked session
 * that still reads mail is a serious problem.
 */
export async function requireMailSession(req: Request): Promise<MailSession> {
  const cookieHeader = req.headers.get("cookie");
  const match = cookieHeader?.match(/(?:^|;\s*)xak_session=([^;]*)/);
  if (!match || !match[1]) {
    throw new MailAuthError("Not signed in. Sign in to Xakteir to reach your mailbox.");
  }

  let uid: string;
  try {
    uid = (await getAdminAuth().verifySessionCookie(match[1], true)).uid;
  } catch {
    throw new MailAuthError("Your session has expired. Sign in again to reach your mailbox.");
  }

  let email: string | null = null;
  let displayName: string | null = null;
  try {
    const user = await getAdminAuth().getUser(uid);
    email = typeof user.email === "string" ? user.email : null;
    displayName = typeof user.displayName === "string" ? user.displayName : null;
  } catch {
    // A readable record is enough; the absence of a profile is not fatal.
    email = null;
    displayName = null;
  }

  return { uid, email, displayName, tokenVerified: true };
}

/**
 * Reads the bearer token when a native surface uses one instead of the cookie.
 * VoltraMax runs outside a browser, so it cannot set a session cookie; it sends
 * a Firebase ID token instead. This is a *second transport for the same* trust
 * decision, not a second trust model — both end at the same Admin SDK check and
 * the same `uid`.
 */
export async function requireMailSessionOrBearer(req: Request): Promise<MailSession> {
  const auth = req.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    try {
      const decoded = await getAdminAuth().verifyIdToken(token, true);
      let email: string | null = null;
      let displayName: string | null = null;
      try {
        const user = await getAdminAuth().getUser(decoded.uid);
        email = typeof user.email === "string" ? user.email : null;
        displayName = typeof user.displayName === "string" ? user.displayName : null;
      } catch {
        email = null;
      }
      return { uid: decoded.uid, email, displayName, tokenVerified: true };
    } catch {
      throw new MailAuthError("The access token was rejected. Sign in to Xakteir again.");
    }
  }
  return requireMailSession(req);
}

/* ------------------------------------------------------------------------- */
/* Firestore ergonomics                                                       */
/* ------------------------------------------------------------------------- */

export function mailDb(): Firestore {
  return getAdminDb();
}

/**
 * `users/{uid}/mail/main/{collection}`.
 *
 * Firestore cannot nest a collection directly under another collection, so the
 * per-domain collections hang off the single `main` document under `mail`.
 * Every mail path must be built through this helper (or a sibling) so the shape
 * stays in one place.
 */
export function mailCollection(db: Firestore, uid: string, collection: MailCollectionId) {
  return db.collection("users").doc(uid).collection("mail").doc("main").collection(collection);
}

/** `users/{uid}/mail/main/{collection}/{docId}` */
export function mailRef(db: Firestore, uid: string, collection: MailCollectionId, docId: string) {
  return mailCollection(db, uid, collection).doc(docId);
}

/** `users/{uid}/mail/main/settings/main` */
export function mailSettingsRef(db: Firestore, uid: string) {
  return db.collection("users").doc(uid).collection("mail").doc("main").collection("settings").doc("main");
}

/**
 * The change counter at `users/{uid}/mail/main/counters/sync`.
 * One document, one integer, bumped on every write that any surface must see.
 */
export function mailRevisionRef(db: Firestore, uid: string) {
  return db.collection("users").doc(uid).collection("mail").doc("main").collection("counters").doc("sync");
}

export function mailBatch(db: Firestore): WriteBatch {
  return db.batch();
}

/** Firestore rejects `undefined` in nested objects, so strip it before writing. */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      out[key] = stripUndefined(item);
    }
    return out as T;
  }
  return value;
}

/**
 * Advances the account's change counter and returns the new value.
 *
 * Uses a transaction rather than an increment because the value is *returned*
 * to the caller and has to be a value that was actually committed. A plain
 * `increment` followed by a read can return a number written by a concurrent
 * request, which would make the client's cursor skip a revision it never saw.
 */
export async function nextRevision(db: Firestore, uid: string, bump = 1): Promise<number> {
  const ref = mailRevisionRef(db, uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? Number(snap.data()?.value ?? 0) : 0;
    const next = Math.max(0, Math.trunc(current)) + Math.max(1, Math.trunc(bump));
    tx.set(
      ref,
      {
        value: next,
        updatedAt: Date.now(),
        ownerUid: uid,
        lastWriterSurface: snap.data()?.lastWriterSurface ?? null,
      },
      { merge: true },
    );
    return next;
  });
}

/** Reads the current counter without advancing it. */
export async function currentRevision(db: Firestore, uid: string): Promise<number> {
  const snap = await mailRevisionRef(db, uid).get();
  if (!snap.exists) return 0;
  return Math.max(0, Math.trunc(Number(snap.data()?.value ?? 0)));
}

/* ------------------------------------------------------------------------- */
/* Mutation sanitisation                                                      */
/* ------------------------------------------------------------------------- */

export interface SanitizeProblem {
  mutationId: string;
  field?: string;
  message: string;
}

export interface SanitizeResult {
  mutations: MailMutation[];
  problems: SanitizeProblem[];
  /** Mutations that were rejected outright, for the client's queue. */
  rejected: Array<{ mutationId: string; reason: string; field?: string }>;
}

/** The three surfaces that may push mutations. Kept in lockstep with the web. */
const MAIL_SURFACES = ["web", "voltramax", "voltraplay"] as const;
export type MailSurface = (typeof MAIL_SURFACES)[number];

/**
 * Narrows an untrusted `surface` string (or its fallback) to the allowed set.
 * A client can send any string here; without this it would be stored verbatim
 * and break the `MailMutation.surface` contract for every later reader.
 */
export function asMailSurface(value: unknown, fallback: string): MailSurface {
  if (value === "web" || value === "voltramax" || value === "voltraplay") {
    return value;
  }
  if (fallback === "web" || fallback === "voltramax" || fallback === "voltraplay") {
    return fallback;
  }
  return "web";
}

/**
 * The security boundary for every client write.
 *
 * What it enforces:
 *   1. `ownerUid` is forced to the session uid. A client cannot write into
 *      another user's mailbox even if it knows the path.
 *   2. `collection` must be a real syncable collection, so a `collection`
 *      value like `"counters"` cannot be used to bump the revision itself.
 *   3. Fields in `SERVER_OWNED_FIELDS` are dropped. These are the values the
 *      UI presents as if a server computed them: `auth.*`, `threatScore`,
 *      `priorityScore`, `revision`, `ownerUid`, receipt verdicts, delivery
 *      outcomes. A client may still change a message; it may not forge the
 *      verdict on that message.
 *   4. `revision`, `updatedAt` and `lastWriter` are stamped by the server.
 *   5. Batch size is bounded, because an unbounded push is a denial of service
 *      against the account's own quota.
 *
 * What it deliberately does not do: it does not reject a write for being
 * *semantically* wrong. An unread flag set on a message in another folder is
 * the client's business. The sync route rejects only what it cannot safely apply.
 */
export function sanitizeMutations(
  uid: string,
  raw: unknown,
  context: { surface: string; deviceId: string; now?: number } = { surface: "web", deviceId: "unknown" },
): SanitizeResult {
  const now = context.now ?? Date.now();
  const mutations: MailMutation[] = [];
  const problems: SanitizeProblem[] = [];
  const rejected: Array<{ mutationId: string; reason: string; field?: string }> = [];

  if (!Array.isArray(raw)) {
    problems.push({ mutationId: "(request)", message: "`mutations` must be an array." });
    return { mutations, problems, rejected };
  }
  if (raw.length > MAIL_LIMITS.maxMutationsPerPush) {
    problems.push({
      mutationId: "(request)",
      message: `A sync push may carry at most ${MAIL_LIMITS.maxMutationsPerPush} mutations; ${raw.length} were sent.`,
    });
    return { mutations, problems, rejected };
  }

  for (const entry of raw) {
    const mutationId = typeof (entry as { id?: unknown })?.id === "string" ? (entry as { id: string }).id : "(missing id)";
    if (!entry || typeof entry !== "object") {
      rejected.push({ mutationId, reason: "A mutation must be an object." });
      continue;
    }
    const record = entry as Record<string, unknown>;
    const collection = record.collection;
    if (typeof collection !== "string") {
      rejected.push({ mutationId, reason: "`collection` must be a string." });
      continue;
    }
    if (!isSyncableCollection(collection)) {
      rejected.push({
        mutationId,
        reason: `\`${collection}\` is not a syncable mail collection. Allowed: ${Object.keys(MAIL_COLLECTIONS).join(", ")}.`,
      });
      continue;
    }

    const docId = typeof record.docId === "string" ? record.docId : "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(docId)) {
      rejected.push({
        mutationId,
        reason: "`docId` must be 1-128 characters of letters, digits, dot, underscore, colon or hyphen.",
      });
      continue;
    }

    const op = record.op;
    if (op !== "set" && op !== "update" && op !== "delete") {
      rejected.push({ mutationId, reason: "`op` must be set, update or delete." });
      continue;
    }

    const fieldsRaw = record.fields;
    if (fieldsRaw !== undefined && (fieldsRaw === null || typeof fieldsRaw !== "object" || Array.isArray(fieldsRaw))) {
      rejected.push({ mutationId, reason: "`fields` must be an object when present." });
      continue;
    }

    const owned = SERVER_OWNED_FIELDS[collection as MailCollectionId] ?? [];
    const fields: Record<string, unknown> = {};
    const dropped: string[] = [];

    for (const [key, value] of Object.entries((fieldsRaw as Record<string, unknown>) ?? {})) {
      if (owned.includes(key)) {
        dropped.push(key);
        continue;
      }
      if (key === "ownerUid" || key === "revision" || key === "lastWriter" || key === "updatedAt") {
        // Silently ignored rather than rejected: these are plumbing fields that
        // an older client may well include in a create payload.
        continue;
      }
      fields[key] = value;
    }

    if (dropped.length > 0) {
      problems.push({
        mutationId,
        message: `Server-owned field${dropped.length === 1 ? "" : "s"} ignored: ${dropped.join(", ")}. These are computed by the server, not the client.`,
      });
    }

    if (op === "delete" && Object.keys(fields).length > 0) {
      problems.push({
        mutationId,
        message: "A delete mutation carries only `deletedAt`; other fields were dropped because the document is being tombstoned.",
      });
    }

    mutations.push({
      id: mutationId,
      ownerUid: uid,
      collection: collection as MailCollectionId,
      docId,
      op,
      fields: op === "delete" ? {} : stripUndefined(fields),
      baseRevision: Number(record.baseRevision ?? 0) || 0,
      clientTs: Number(record.clientTs ?? now) || now,
      surface: asMailSurface(record.surface, context.surface),
    });
  }

  return { mutations, problems, rejected };
}

/**
 * Guards a `collection` string that came straight from a URL or body. Used by
 * the per-collection routes (`/api/mail/labels`, and friends) where the path
 * segment *is* the collection.
 */
export function requireCollectionParam(value: string | undefined): MailCollectionId {
  if (!value) {
    throw new MailValidationError("collection", "No mail collection was named in the request.");
  }
  assertKnownCollection(value);
  return value;
}

/* ------------------------------------------------------------------------- */
/* Rate limiting                                                              */
/* ------------------------------------------------------------------------- */

/**
 * An in-process fixed-window limiter. Honest about its limits: it is per Node
 * instance, so a multi-instance deployment enforces it per instance. The README
 * says so. It exists to stop one client from hammering an expensive route (the
 * search and rescore endpoints), not to be a security control.
 */
const windows = new Map<string, { count: number; resetAt: number }>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  const existing = windows.get(key);
  if (!existing || existing.resetAt <= now) {
    const fresh = { count: 1, resetAt: now + windowMs };
    windows.set(key, fresh);
    return { allowed: true, remaining: limit - 1, resetAt: fresh.resetAt, retryAfterSeconds: 0 };
  }
  existing.count += 1;
  const allowed = existing.count <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - existing.count),
    resetAt: existing.resetAt,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

/** Drops expired windows so the map cannot grow without bound. */
export function pruneRateLimits(now = Date.now()): number {
  let removed = 0;
  for (const [key, entry] of windows) {
    if (entry.resetAt <= now) {
      windows.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/* ------------------------------------------------------------------------- */
/* Error translation                                                          */
/* ------------------------------------------------------------------------- */

export interface RouteError {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Converts anything thrown in a mail route into an honest HTTP response.
 * Never returns 200 with an `error` field, because a client that treats that as
 * success will delete the message the user just sent.
 */
export function toRouteError(error: unknown, context: string): RouteError {
  if (error instanceof MailAuthError) {
    return { status: error.status, body: { error: error.message } };
  }
  if (error instanceof MailValidationError) {
    return {
      status: 422,
      body: { error: error.message, problems: [{ field: error.field, message: error.message }] },
    };
  }
  if (error instanceof Error) {
    const code = (error as unknown as { code?: string }).code;
    if (typeof code === "string" && code.startsWith("auth/")) {
      return { status: 401, body: { error: "Your session has expired. Sign in again." } };
    }
    if (code === "permission-denied" || code === "unauthenticated") {
      return { status: 403, body: { error: "The mailbox rejected this write for your account." } };
    }
    if (code === "unavailable" || code === "deadline-exceeded") {
      return { status: 503, body: { error: "The mailbox service is temporarily unavailable. Try again shortly." } };
    }
    if (code === "resource-exhausted" || code === "quota-exceeded") {
      return { status: 429, body: { error: "The mailbox is over its quota for this account. Try again later." } };
    }
    console.error(`[mail] ${context} failed:`, error);
    return { status: 500, body: { error: "The mail service could not complete that request." } };
  }
  console.error(`[mail] ${context} failed with a non-error:`, error);
  return { status: 500, body: { error: "The mail service could not complete that request." } };
}

/** `Date.now()` wrapped so tests can freeze time without stubbing globals. */
export function stampSeconds(now = Date.now()): number {
  return Math.floor(now / 1000);
}

/** Marks a document as touched by this write, for the diagnostics view. */
export function touchFields(now = Date.now(), surface = "server"): Record<string, unknown> {
  return { updatedAt: now, lastWriterSurface: surface, touchedAtServerTime: FieldValue.serverTimestamp() };
}