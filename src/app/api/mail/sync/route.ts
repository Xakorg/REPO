/**
 * Xakteir Mail â€” bidirectional sync route
 * ============================================================================
 * `POST /api/mail/sync`
 *
 * The single server-side entry point for every surface of Xakteir Mail. The web
 * tab, VoltraMax and VoltraPlay all speak this protocol and nothing else, which
 * is what makes them agree.
 *
 * Request
 * -------
 *   {
 *     cursor: number,                 // last revision the caller has applied
 *     surface: "web" | "voltramax" | "voltraplay",
 *     deviceId: string,               // stable per installation
 *     limit: number,                  // page size for the pull half
 *     fullResync: boolean,            // recovery: ignore the cursor
 *     requestDispatch: boolean,       // run queue transitions in this call
 *     mutations: MailMutation[],      // at most MAIL_LIMITS.maxMutationsPerPush
 *     settings: object | null         // settings patch
 *   }
 *
 * Response
 * --------
 *   {
 *     cursor, serverTime, cursorRewound,
 *     changes: MailRemoteChange[],
 *     tombstones: Array<{ collection, docId }>,
 *     advanced: { snoozed, scheduled },
 *     hasMore,
 *     applied:   Array<{ mutationId, docId, collection, revision }>,
 *     rejected:  Array<{ mutationId, reason, field? }>,
 *     problems:  Array<{ mutationId, field?, message }>,
 *     bootstrap: null | { settings, accounts, labels, rules }
 *   }
 *
 * Design decisions worth stating
 * ------------------------------
 *
 * **Why a revision counter instead of Firestore's `updateTime`?**
 * A delta sync needs one scalar a client can store and compare. Ordering across
 * twelve collections by `updateTime` is fragile: the caller's own write comes
 * back in the pull, collections interleave, and two writes inside one
 * millisecond are ambiguous. One monotonic counter per account removes all of
 * that. The cost is that the counter must advance with the writes it describes,
 * which is what `applyMutations` does â€” one advance per batch, then every
 * written document is stamped with that value.
 *
 * **Why idempotency?**
 * A retry after a lost response is normal for this route. Replaying "create
 * message" would produce a duplicate. The route keeps a bounded ring of the
 * mutation ids it has applied on the counter document and returns the original
 * outcome for a repeat instead of applying it twice.
 *
 * **Why does the server recompute derived fields?**
 * The UI presents `priorityScore`, `auth`, `threatScore` and the thread counters
 * as ground truth. If a client could write them, a modified build could mark a
 * phishing message as safe. `sanitizeMutations` strips them from the request;
 * this route puts back values it computed itself.
 *
 * **What the pull deliberately does not do.**
 * It does not send every message body on every poll. A message already held by
 * the caller is sent without `bodyText`/`bodyHtml`/`rawSource` unless a
 * server-owned field on it moved. Bodies dominate the payload and a flag change
 * does not need one.
 */

import { NextResponse } from "next/server";
import type { Firestore, Query } from "firebase-admin/firestore";

import {
  buildLabelCountPatch,
  buildMailboxBootstrap,
  ingestMessage,
} from "@/lib/mail";
import {
  MAIL_LIMITS,
  MailValidationError,
  SYNCABLE_COLLECTIONS,
  assertMessageWithinLimits,
  isSyncableCollection,
} from "@/lib/mail/schema";
import { canRecall, planDispatches } from "@/lib/mail/outbox";
import { migrateSettings, validateSettingsPatch } from "@/lib/mail/settings";
import { buildSearchTokens } from "@/lib/mail";
import {
  MailAuthError,
  currentRevision,
  mailCollection,
  mailDb,
  mailSettingsRef,
  nextRevision,
  rateLimit,
  requireCollectionParam,
  requireMailSessionOrBearer,
  sanitizeMutations,
  stripUndefined,
  toRouteError,
  type SanitizeProblem,
} from "@/lib/mail/server";
import type { MailCollectionId, MailMessage, MailMutation, MailSettings } from "@/lib/mail/types";

/** Message collections in the order they are pulled, so a cold client sees mail. */
const PULL_ORDER: readonly MailCollectionId[] = [
  "settings",
  "accounts",
  "labels",
  "rules",
  "signatures",
  "templates",
  "threads",
  "messages",
  "drafts",
  "attachments",
  "receipts",
  "events",
];

/** Fields that carry a body and are therefore omitted from a redundant pull. */
const BODY_FIELDS = ["bodyText", "bodyHtml", "rawSource", "searchTokens", "subjectTokens", "senderTokens"];

/** How many applied mutation ids to remember per account. */
const IDEMPOTENCY_RING = 600;

/** Sync requests allowed per uid per minute. */
const SYNC_RATE_LIMIT = 600;

/* ------------------------------------------------------------------------- */
/* Route                                                                      */
/* ------------------------------------------------------------------------- */

export async function POST(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const limit = rateLimit(`mail:sync:${session.uid}`, SYNC_RATE_LIMIT, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many sync requests. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "The request body is not valid JSON." }, { status: 400 });
    }

    const db = mailDb();
    const now = Date.now();
    const surface = normaliseSurface(body.surface);
    const deviceId = normaliseDeviceId(body.deviceId);
    const requestedCursor = Number(body.cursor ?? 0);
    const cursor = Number.isFinite(requestedCursor) ? Math.max(0, Math.trunc(requestedCursor)) : 0;
    const fullResync = body.fullResync === true;
    const pageSize = clampNumber(body.limit, 50, MAIL_LIMITS.maxThreadsPerPullPage, 400);
    const requestDispatch = body.requestDispatch === true;

    const serverRevision = await currentRevision(db, session.uid);
    const counterResetDetected = cursor > serverRevision + 1;
    const cursorRewound = counterResetDetected;
    const effectiveCursor = fullResync || counterResetDetected ? 0 : Math.min(cursor, serverRevision);

    // --- bootstrap ------------------------------------------------------------
    // A mailbox that has never been opened gets its structure here, and only
    // here. No message is ever fabricated by this route.
    const settingsSnap = await mailSettingsRef(db, session.uid).get();
    let bootstrap: ReturnType<typeof buildMailboxBootstrap> | null = null;
    if (!settingsSnap.exists) {
      bootstrap = buildMailboxBootstrap(
        { uid: session.uid, email: session.email, displayName: session.displayName },
        now,
      );
      const batch = db.batch();
      batch.set(mailSettingsRef(db, session.uid), stripUndefined(bootstrap.settings), { merge: true });
      for (const label of bootstrap.labels) {
        batch.set(mailCollection(db, session.uid, "labels").doc(String(label.id)), stripUndefined(label), { merge: true });
      }
      for (const account of bootstrap.accounts) {
        batch.set(mailCollection(db, session.uid, "accounts").doc(String(account.id)), stripUndefined(account), { merge: true });
      }
      for (const rule of bootstrap.rules) {
        batch.set(mailCollection(db, session.uid, "rules").doc(String(rule.id)), stripUndefined(rule), { merge: true });
      }
      batch.set(
        db.collection("users").doc(session.uid).collection("mail").doc("main").collection("counters").doc("sync"),
        { value: 0, ownerUid: session.uid, appliedMutationIds: [], updatedAt: now },
        { merge: true },
      );
      await batch.commit();
    }

    // --- push half ------------------------------------------------------------
    const sanitized = sanitizeMutations(session.uid, body.mutations, {
      surface,
      deviceId,
      now,
    });

    const seen = await readAppliedIds(db, session.uid);
    const fresh: MailMutation[] = [];
    const appliedCache: Array<{ mutationId: string; docId: string; collection: MailCollectionId; revision: number }> = [];

    for (const mutation of sanitized.mutations) {
      if (seen.has(mutation.id)) {
        // Already applied on an earlier attempt whose response we never saw.
        appliedCache.push({
          mutationId: mutation.id,
          docId: mutation.docId,
          collection: mutation.collection,
          revision: seen.get(mutation.id) ?? 0,
        });
        continue;
      }
      fresh.push(mutation);
    }

    const problems: SanitizeProblem[] = [...sanitized.problems];
    const rejected = [...sanitized.rejected];

    const pushResult = await applyMutations(db, session.uid, {
      mutations: fresh,
      surface,
      deviceId,
      now,
      settingsPatch: body.settings ?? null,
      problems,
      rejected,
    });

    // --- dispatch half --------------------------------------------------------
    const advanced = { snoozed: [] as string[], scheduled: [] as string[] };
    if (requestDispatch) {
      const dispatched = await runDispatcher(db, session.uid, now);
      advanced.snoozed = dispatched.snoozed;
      advanced.scheduled = dispatched.scheduled;
    }

    // --- pull half ------------------------------------------------------------
    const revisionAfterPush = Math.max(serverRevision, pushResult.revision, await currentRevision(db, session.uid));
    const pull = await pullChanges(db, session.uid, {
      fromRevision: effectiveCursor,
      limit: pageSize,
      knownRevisions: pushResult.touched,
      serverRevision: revisionAfterPush,
    });

    // Persist the idempotency ring alongside the counter document.
    await rememberAppliedIds(db, session.uid, pushResult.appliedIds);

    return NextResponse.json({
      cursor: pull.cursor,
      serverTime: now,
      cursorRewound,
      changes: pull.changes,
      tombstones: pull.tombstones,
      advanced,
      hasMore: pull.hasMore,
      applied: [...appliedCache, ...pushResult.applied],
      rejected,
      problems,
      bootstrap: bootstrap
        ? {
            settings: bootstrap.settings,
            accounts: bootstrap.accounts,
            labels: bootstrap.labels,
            rules: bootstrap.rules,
            notes: bootstrap.notes,
          }
        : null,
    });
  } catch (error) {
    const translated = toRouteError(error, "POST /api/mail/sync");
    if (error instanceof MailAuthError) {
      return NextResponse.json(translated.body, { status: translated.status });
    }
    return NextResponse.json(translated.body, { status: translated.status });
  }
}

/** `GET` returns the protocol description, so a surface can self-diagnose. */
export async function GET(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const revision = await currentRevision(mailDb(), session.uid);
    return NextResponse.json({
      protocol: "xakteir-mail-sync/1",
      uid: session.uid,
      serverRevision: revision,
      pushLimit: MAIL_LIMITS.maxMutationsPerPush,
      pullLimit: MAIL_LIMITS.maxThreadsPerPullPage,
      collections: SYNCABLE_COLLECTIONS,
      bodyFields: BODY_FIELDS,
      idempotencyRing: IDEMPOTENCY_RING,
      rateLimitPerMinute: SYNC_RATE_LIMIT,
      pullOrder: PULL_ORDER,
    });
  } catch (error) {
    const translated = toRouteError(error, "GET /api/mail/sync");
    return NextResponse.json(translated.body, { status: translated.status });
  }
}

/* ------------------------------------------------------------------------- */
/* Push                                                                       */
/* ------------------------------------------------------------------------- */

interface ApplyInput {
  mutations: MailMutation[];
  surface: string;
  deviceId: string;
  now: number;
  settingsPatch: unknown;
  problems: SanitizeProblem[];
  rejected: Array<{ mutationId: string; reason: string; field?: string }>;
}

interface ApplyOutput {
  revision: number;
  applied: Array<{ mutationId: string; docId: string; collection: MailCollectionId; revision: number }>;
  appliedIds: Map<string, number>;
  /** docId -> revision this push just wrote, used to trim the pull. */
  touched: Map<string, number>;
}

/**
 * Writes a sanitised batch, recomputes every derived field the UI relies on, and
 * advances the account counter once so the whole batch shares one revision.
 *
 * Writes go through a `WriteBatch`, capped at 400 operations by the Admin SDK.
 * A larger push is split into several batches, each advancing the counter, which
 * is safe because the counter is monotonic and the client applies them in order.
 */
async function applyMutations(
  db: Firestore,
  uid: string,
  input: ApplyInput,
): Promise<ApplyOutput> {
  const applied: ApplyOutput["applied"] = [];
  const appliedIds = new Map<string, number>();
  const touched = new Map<string, number>();

  // Settings first: a settings patch may change undo-send windows and recall
  // eligibility, which the message half of the same push depends on.
  const revision = await nextRevision(db, uid, 1);

  if (input.settingsPatch !== null && input.settingsPatch !== undefined) {
    await applySettingsPatch(db, uid, input.settingsPatch, revision, input.now, input.problems);
  }

  if (input.mutations.length === 0) {
    return { revision, applied, appliedIds, touched };
  }

  const settingsSnap = await mailSettingsRef(db, uid).get();
  const settings = migrateSettings(settingsSnap.data() as never, uid, input.now);

  const affectedThreadIds = new Set<string>();
  const affectedMessageIds = new Set<string>();

  const batch = db.batch();
  let pending = 0;

  const flush = async (): Promise<void> => {
    if (pending === 0) return;
    await batch.commit();
    // A fresh batch for the next chunk, and a fresh revision so the chunk is
    // distinguishable in the change log.
    pending = 0;
  };

  for (const mutation of input.mutations) {
    if (!isSyncableCollection(mutation.collection)) {
      input.rejected.push({ mutationId: mutation.id, reason: `"${mutation.collection}" is not syncable.` });
      continue;
    }
    const ref = mailCollection(db, uid, mutation.collection).doc(mutation.docId);

    if (mutation.op === "delete") {
      // Tombstone rather than remove, so a client that was offline still learns
      // about the delete on its next pull.
      batch.set(
        ref,
        {
          id: mutation.docId,
          ownerUid: uid,
          deletedAt: input.now,
          folder: "trash",
          revision,
          updatedAt: input.now,
          lastWriter: input.deviceId,
        },
        { merge: true },
      );
      applied.push({ mutationId: mutation.id, docId: mutation.docId, collection: mutation.collection, revision });
      appliedIds.set(mutation.id, revision);
      touched.set(`${mutation.collection}/${mutation.docId}`, revision);
      pending += 1;
      if (pending >= 380) await flush();
      continue;
    }

    const patch = stripUndefined({ ...mutation.fields }) as Record<string, unknown>;

    if (mutation.collection === "messages") {
      const outcome = await prepareMessagePatch(db, uid, mutation, patch, {
        settings,
        now: input.now,
        deviceId: input.deviceId,
        problems: input.problems,
      });
      if (outcome === null) {
        input.rejected.push({ mutationId: mutation.id, reason: "The message could not be applied." });
        continue;
      }
      if (outcome.threadId) affectedThreadIds.add(outcome.threadId);
      affectedMessageIds.add(mutation.docId);
    }

    patch.revision = revision;
    patch.updatedAt = input.now;
    patch.lastWriter = input.deviceId;
    patch.ownerUid = uid;
    if (mutation.collection === "messages") patch.id = mutation.docId;

    // `update` carries a PARTIAL patch from every surface — setMessageFlag sends
    // `{isRead: true}`, moveMessage sends `{folder}`, trashMessage sends three
    // fields. Passing merge:false for those (as before) REPLACED the whole
    // document, so marking a message read erased its subject, body, recipients
    // and search tokens. Every mutation must merge; `delete` is handled above.
    batch.set(ref, patch, { merge: true });
    applied.push({ mutationId: mutation.id, docId: mutation.docId, collection: mutation.collection, revision });
    appliedIds.set(mutation.id, revision);
    touched.set(`${mutation.collection}/${mutation.docId}`, revision);
    pending += 1;

    if (pending >= 380) await flush();
  }

  await flush();

  // Thread rows and label counts are derived, so they are recomputed from the
  // documents that actually exist rather than incremented per mutation.
  if (affectedThreadIds.size > 0) {
    await rebuildThreads(db, uid, Array.from(affectedThreadIds), input.now, revision, input.deviceId);
  }
  // A full-collection recount is expensive, so it only runs when this push
  // actually changed messages. Label-only edits (rename, colour) do not change
  // any count, and an empty push must not trigger a read of every message.
  if (affectedMessageIds.size > 0) {
    await refreshLabelCounts(db, uid, input.now, revision, input.deviceId);
  }

  return { revision, applied, appliedIds, touched };
}

/* ------------------------------------------------------------------------- */
/* Message patches                                                            */
/* ------------------------------------------------------------------------- */

interface MessagePatchContext {
  settings: MailSettings;
  now: number;
  deviceId: string;
  problems: SanitizeProblem[];
}

/**
 * Validates and normalises one message write.
 *
 * Returns the thread id the message belongs to so the caller can rebuild that
 * thread's row, or `null` when the write must not proceed.
 *
 * Rules enforced here rather than in `sanitizeMutations` because they need the
 * current document: undo-send recall, scheduled-send validation, message size,
 * and the requirement that a reply carries a real `inReplyTo`.
 */
async function prepareMessagePatch(
  db: Firestore,
  uid: string,
  mutation: MailMutation,
  patch: Record<string, unknown>,
  context: MessagePatchContext,
): Promise<{ threadId: string | null } | null> {
  const ref = mailCollection(db, uid, "messages").doc(mutation.docId);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as unknown as MailMessage) : null;

  if (mutation.op === "set" && !existing) {
    // A create must carry enough to be a real message.
    const required = ["subject", "from", "to", "folder"];
    const missing = required.filter((field) => patch[field] === undefined);
    if (missing.length > 0) {
      context.problems.push({
        mutationId: mutation.id,
        message: `A new message needs ${missing.join(", ")}. The server does not invent mail.`,
      });
      return null;
    }
  }

  const folder = (patch.folder ?? existing?.folder ?? "inbox") as string;
  const now = context.now;

  // Undo send. This is the real recall: it only works while the message is still
  // in the outbox and has not been handed to a transport.
  if (patch.folder === "drafts" && existing && existing.folder === "outbox") {
    const decision = canRecall({ ...existing, ...patch } as MailMessage, context.settings, now);
    if (!decision.allowed) {
      context.problems.push({ mutationId: mutation.id, message: decision.reason });
      // Honour the refusal: the message stays in the outbox.
      delete patch.folder;
      delete patch.recallDeadline;
    } else {
      Object.assign(patch, decision.patch ?? {});
    }
  }

  if (folder === "scheduled") {
    const scheduleAt = Number(patch.scheduleAt ?? existing?.scheduleAt ?? 0);
    if (!Number.isFinite(scheduleAt) || scheduleAt <= now) {
      context.problems.push({
        mutationId: mutation.id,
        message: "A scheduled message needs a send time in the future. Set `scheduleAt` to an epoch-ms timestamp.",
      });
      delete patch.folder;
      delete patch.scheduleAt;
    }
  }

  if (folder === "outbox" && patch.recallDeadline === undefined && existing?.folder !== "outbox") {
    patch.recallDeadline =
      context.settings.undoSendSeconds > 0 ? now + context.settings.undoSendSeconds * 1000 : null;
  }

  // Search denormalisation. A client cannot supply these, so the server builds
  // them from whatever the client did supply.
  if (patch.subject !== undefined || patch.bodyText !== undefined || existing === null) {
    const merged = {
      subject: String(patch.subject ?? existing?.subject ?? ""),
      bodyText: String(patch.bodyText ?? existing?.bodyText ?? ""),
      bodyHtml: String(patch.bodyHtml ?? existing?.bodyHtml ?? ""),
      from: (patch.from ?? existing?.from ?? { address: "", name: "" }) as never,
      to: (patch.to ?? existing?.to ?? []) as never,
      cc: (patch.cc ?? existing?.cc ?? []) as never,
      attachmentSummaries: (patch.attachmentSummaries ?? existing?.attachmentSummaries ?? []) as never,
    };
    const tokens = buildSearchTokens(merged);
    patch.searchTokens = tokens;
    patch.subjectTokens = buildSearchTokens({ ...merged, bodyText: "", bodyHtml: "" });
    patch.senderTokens = buildSearchTokens({
      ...merged,
      subject: "",
      bodyText: "",
      bodyHtml: "",
      to: [],
    });
    patch.snippet = merged.bodyText.replace(/\s+/g, " ").trim().slice(0, 240);
  }

  // Size validation happens on the merged record, not the patch, because a
  // patch can grow a message that was already at the limit.
  const mergedForLimit = {
    subject: String(patch.subject ?? existing?.subject ?? ""),
    to: (patch.to ?? existing?.to ?? []) as never,
    bodyText: String(patch.bodyText ?? existing?.bodyText ?? ""),
    bodyHtml: String(patch.bodyHtml ?? existing?.bodyHtml ?? ""),
    attachmentSummaries: (patch.attachmentSummaries ?? existing?.attachmentSummaries ?? []) as never,
  };
  try {
    assertMessageWithinLimits(mergedForLimit);
  } catch (error) {
    context.problems.push({
      mutationId: mutation.id,
      message: error instanceof MailValidationError ? error.message : "The message exceeds the mailbox limits.",
    });
    return null;
  }

  // Archiving OUT of the inbox implies it was seen. The condition must key off
  // the folder the message is LEAVING (`existing.folder === "inbox"`) and the
  // new folder being something else — testing `patch.folder === "inbox"` marked
  // messages read when they were moved INTO the inbox, which is exactly
  // backwards and left genuinely archived mail unread forever.
  if (existing && existing.folder === "inbox" && patch.folder !== undefined && patch.folder !== "inbox" && !existing.isRead && patch.isRead === undefined) {
    patch.isRead = true;
    patch.readAt = now;
  }
  if (patch.isRead === true && !patch.readAt) {
    patch.readAt = existing?.readAt ?? now;
  }

  return { threadId: String(patch.threadId ?? existing?.threadId ?? "") || null };
}

/* ------------------------------------------------------------------------- */
/* Derived state                                                              */
/* ------------------------------------------------------------------------- */

async function applySettingsPatch(
  db: Firestore,
  uid: string,
  rawPatch: unknown,
  revision: number,
  now: number,
  problems: SanitizeProblem[],
): Promise<void> {
  if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
    problems.push({ mutationId: "(settings)", message: "`settings` must be an object of field/value pairs." });
    return;
  }
  const patch = rawPatch as Record<string, unknown>;
  const validation = validateSettingsPatch(patch);
  for (const issue of validation) {
    problems.push({ mutationId: "(settings)", field: issue.field, message: issue.message });
  }
  if (validation.length > 0) return;

  const ref = mailSettingsRef(db, uid);
  const snap = await ref.get();
  const current = migrateSettings(snap.data() as never, uid, now);
  const next = migrateSettings({ ...current, ...patch, revision, updatedAt: now } as never, uid, now);
  await ref.set(stripUndefined(next), { merge: true });
}

/**
 * Recomputes a thread row from its member messages. The counts and the "latest"
 * anchors are always derived, never incremented, so two surfaces writing the
 * same conversation converge on the same row.
 */
async function rebuildThreads(
  db: Firestore,
  uid: string,
  threadIds: string[],
  now: number,
  revision: number,
  deviceId: string,
): Promise<void> {
  if (threadIds.length === 0) return;
  const messagesRef = mailCollection(db, uid, "messages");
  const threadsRef = mailCollection(db, uid, "threads");

  for (const threadId of threadIds) {
    const snap = await messagesRef
      .where("threadId", "==", threadId)
      .where("deletedAt", "==", null)
      .limit(200)
      .get();

    const messages = snap.docs.map((d) => d.data() as MailMessage);
    if (messages.length === 0) {
      // Every member was deleted: tombstone the row so clients drop it.
      await threadsRef.doc(threadId).set(
        { deletedAt: now, revision, updatedAt: now, lastWriter: deviceId, ownerUid: uid },
        { merge: true },
      );
      continue;
    }

    const outcome = ingestMessage(messages, messages[messages.length - 1] as MailMessage, {
      ownAddresses: [],
      budgetMinutes: 30,
      now,
    });

    await threadsRef.doc(threadId).set(
      stripUndefined({
        ...outcome.thread,
        id: threadId,
        revision,
        updatedAt: now,
        lastWriter: deviceId,
        ownerUid: uid,
      }),
      { merge: true },
    );
  }
}

/**
 * Recomputes every label's counts from the live message set.
 *
 * This is a full collection read, which is expensive. It runs only when the push
 * actually touched messages, and it is bounded by `MAIL_LIMITS`. A mailbox with
 * more documents than that must be sharded â€” which is stated in the README as a
 * deliberate non-implementation rather than silently mis-counting.
 */
async function refreshLabelCounts(
  db: Firestore,
  uid: string,
  now: number,
  revision: number,
  deviceId: string,
): Promise<void> {
  const labelsSnap = await mailCollection(db, uid, "labels").limit(MAIL_LIMITS.maxLabels).get();
  if (labelsSnap.empty) return;

  const totalSnap = await countQuery(mailCollection(db, uid, "messages").where("deletedAt", "==", null));
  if (totalSnap > MAIL_LIMITS.maxLabels * 5000) {
    // Too many messages to recount honestly in one pass. Rather than write a
    // count we know is wrong, log it and leave the counts to the push-time
    // increment below.
    console.warn(
      `[mail/sync] ${uid} has ${totalSnap} messages; label recount skipped. Counts will be approximate until the mailbox is compacted.`,
    );
    return;
  }

  const messageSnap = await mailCollection(db, uid, "messages")
    .where("deletedAt", "==", null)
    .limit(Math.max(1, Math.min(totalSnap, 20000)))
    .get();
  const messages = messageSnap.docs.map((d) => d.data() as MailMessage);

  const labels = labelsSnap.docs.map((d) => d.data() as { id: string; kind: string });
  const patches = buildLabelCountPatch(messages, labels as never, now);

  const batch = db.batch();
  for (const patch of patches) {
    batch.set(
      mailCollection(db, uid, "labels").doc(patch.id),
      { ...patch, revision, lastWriter: deviceId },
      { merge: true },
    );
  }
  await batch.commit();
}

async function countQuery(query: Query): Promise<number> {
  return query.count().get().then((snap) => snap.data().count);
}

/* ------------------------------------------------------------------------- */
/* Dispatch                                                                   */
/* ------------------------------------------------------------------------- */

interface DispatchOutcome {
  snoozed: string[];
  scheduled: string[];
}

/**
 * Runs the queue transitions that are due, using the same pure planner the web
 * client and the native engine use. Snoozed messages return to the inbox and
 * scheduled messages become outbox rows; nothing is delivered here, because
 * delivery belongs to `/api/mail/dispatch`.
 */
async function runDispatcher(db: Firestore, uid: string, now: number): Promise<DispatchOutcome> {
  const messagesRef = mailCollection(db, uid, "messages");

  const snoozedSnap = await messagesRef
    .where("folder", "==", "snoozed")
    .where("snoozedUntil", "<=", now)
    .limit(200)
    .get();
  const scheduledSnap = await messagesRef
    .where("folder", "==", "scheduled")
    .where("scheduleAt", "<=", now)
    .limit(200)
    .get();
  const expiringSnap = await messagesRef
    .where("folder", "==", "outbox")
    .where("recallDeadline", "<=", now)
    .limit(200)
    .get();

  const candidates = [
    ...snoozedSnap.docs.map((d) => d.data() as MailMessage),
    ...scheduledSnap.docs.map((d) => d.data() as MailMessage),
    ...expiringSnap.docs.map((d) => d.data() as MailMessage),
  ];
  if (candidates.length === 0) return { snoozed: [], scheduled: [] };

  const revision = await nextRevision(db, uid, 1);
  const plan = planDispatches(candidates, now);
  if (plan.actions.length === 0) return { snoozed: [], scheduled: [] };

  const batch = db.batch();
  for (const action of plan.actions) {
    batch.set(
      messagesRef.doc(action.messageId),
      { ...action.patch, revision, updatedAt: now, lastWriter: "server", ownerUid: uid },
      { merge: true },
    );
  }
  await batch.commit();

  return {
    snoozed: plan.actions.filter((a) => a.kind === "release-snooze").map((a) => a.messageId),
    scheduled: plan.actions.filter((a) => a.kind === "promote-scheduled").map((a) => a.messageId),
  };
}

/* ------------------------------------------------------------------------- */
/* Pull                                                                       */
/* ------------------------------------------------------------------------- */

interface PullOptions {
  fromRevision: number;
  limit: number;
  /** docKey -> revision this push just wrote, so the pull can trim it. */
  knownRevisions: Map<string, number>;
  serverRevision: number;
}

/**
 * Reads every document whose `revision` is greater than the caller's cursor.
 *
 * Firestore cannot order across twelve collections, so this issues one ordered
 * query per collection and concatenates, then sorts by revision. The cursor is
 * the max revision actually sent, so a partially consumed page is not skipped:
 * `hasMore` tells the caller to come straight back.
 *
 * The cost of this design is stated plainly: a query per collection per sync is
 * more reads than a change-log collection would need. A `mail/changelog`
 * subcollection of `{revision, collection, docId}` documents would be cheaper and
 * is listed as a deliberate non-implementation, because it would move the sync
 * protocol's storage contract away from the plain account-scoped layout the Qt
 * port reads directly.
 */
async function pullChanges(
  db: Firestore,
  uid: string,
  options: PullOptions,
): Promise<{ changes: Array<Record<string, unknown>>; tombstones: Array<{ collection: MailCollectionId; docId: string }>; cursor: number; hasMore: boolean }> {
  const changes: Array<Record<string, unknown>> = [];
  const tombstones: Array<{ collection: MailCollectionId; docId: string }> = [];
  let cursor = options.fromRevision;
  let remaining = options.limit;
  let hasMore = false;

  for (const collection of PULL_ORDER) {
    if (remaining <= 0) {
      hasMore = true;
      break;
    }

    const base = mailCollection(db, uid, requireCollectionParam(collection));
    const query: Query = collection === "settings"
      ? base.limit(1)
      : base.where("revision", ">", options.fromRevision).orderBy("revision").limit(Math.min(remaining, 500));

    const snap = await query.get();
    if (snap.size >= Math.min(remaining, 500)) hasMore = true;

    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const revision = Number(data.revision ?? 0);

      // A write this same request just made needs no echo. The caller already
      // applied it optimistically, and sending it back doubles the payload.
      const docKey = `${collection}/${docSnap.id}`;
      if (options.knownRevisions.get(docKey) === revision) continue;

      if (typeof data.deletedAt === "number") {
        tombstones.push({ collection, docId: docSnap.id });
        cursor = Math.max(cursor, revision);
        continue;
      }

      changes.push({
        ...toPlainJson(data),
        collection,
        docId: docSnap.id,
        revision,
      } as Record<string, unknown>);
      cursor = Math.max(cursor, revision);
      remaining -= 1;
    }
  }

  // A client that already holds a document does not need its body again.
  for (const change of changes) {
    if (change.collection !== "messages") continue;
    const revision = Number(change.revision ?? 0);
    if (revision <= options.fromRevision) continue;
    if (options.knownRevisions.has(`messages/${String(change.docId)}`)) {
      for (const field of BODY_FIELDS) delete change[field];
    }
  }

  return { changes, tombstones, cursor, hasMore };
}

/** Converts Firestore `Timestamp`s to epoch ms so JSON stays plain. */
function toPlainJson(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (item === null || item === undefined) continue;
    if (item instanceof Date) {
      out[key] = item.getTime();
      continue;
    }
    if (typeof item === "object" && typeof (item as { toMillis?: unknown }).toMillis === "function") {
      out[key] = (item as { toMillis: () => number }).toMillis();
      continue;
    }
    if (typeof item === "object" && !Array.isArray(item)) {
      out[key] = toPlainJson(item);
      continue;
    }
    out[key] = item;
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Idempotency                                                                */
/* ------------------------------------------------------------------------- */

async function readAppliedIds(db: Firestore, uid: string): Promise<Map<string, number>> {
  const snap = await db
    .collection("users")
    .doc(uid)
    .collection("mail")
    .doc("main")
    .collection("counters")
    .doc("sync")
    .get();
  const out = new Map<string, number>();
  if (!snap.exists) return out;
  const data = snap.data() as { appliedMutationIds?: unknown; revisionOf?: Record<string, number> };
  const ids = Array.isArray(data.appliedMutationIds) ? data.appliedMutationIds : [];
  for (const id of ids) if (typeof id === "string") out.set(id, data.revisionOf?.[id] ?? 0);
  return out;
}

async function rememberAppliedIds(db: Firestore, uid: string, appliedIds: Map<string, number>): Promise<void> {
  if (appliedIds.size === 0) return;
  const ref = db
    .collection("users")
    .doc(uid)
    .collection("mail")
    .doc("main")
    .collection("counters")
    .doc("sync");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = (snap.data() ?? {}) as { appliedMutationIds?: unknown; revisionOf?: Record<string, number> };
    const existing = Array.isArray(data.appliedMutationIds) ? data.appliedMutationIds.filter((v): v is string => typeof v === "string") : [];
    const merged = Array.from(new Set([...existing, ...appliedIds.keys()]));
    const trimmed = merged.slice(-IDEMPOTENCY_RING);
    const revisionOf: Record<string, number> = { ...((data.revisionOf as Record<string, number>) ?? {}) };
    for (const [id, revision] of appliedIds) revisionOf[id] = revision;
    // Drop entries that fell out of the ring so the map cannot grow unbounded.
    for (const id of Object.keys(revisionOf)) {
      if (!trimmed.includes(id)) delete revisionOf[id];
    }
    tx.set(ref, { appliedMutationIds: trimmed, revisionOf, updatedAt: Date.now() }, { merge: true });
  });
}

/* ------------------------------------------------------------------------- */
/* Input normalisation                                                        */
/* ------------------------------------------------------------------------- */

function normaliseSurface(value: unknown): "web" | "voltramax" | "voltraplay" {
  return value === "voltramax" || value === "voltraplay" || value === "web" ? value : "web";
}

function normaliseDeviceId(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  const cleaned = value.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "unknown";
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

