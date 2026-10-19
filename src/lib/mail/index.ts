/**
 * Xakteir Mail — domain layer barrel
 * ============================================================================
 * Every surface of Xakteir Mail — the web client under `src/app/mail/**`, the
 * API routes under `src/app/api/mail/**`, and (by port, in C++) the VoltraMax
 * desktop app — shares this one module. Importing `@/lib/mail` gives the whole
 * mailbox domain: the record types, the Firestore layout, the MIME codec, the
 * search index, the security analysis, the rules engine, the delivery adapters
 * and the sync protocol.
 *
 * The layers, and why they are split
 * ----------------------------------
 *
 *   types.ts        no imports. Every other file depends on it.
 *   schema.ts       Firestore paths, indexes, limits, server-owned fields.
 *   address.ts      RFC 2047 / 5322 address and encoded-word handling.
 *   mime.ts         MIME build + parse. The only place that knows about parts.
 *   threading.ts    JWZ reconstruction. Pure; no Firestore.
 *   search.ts       Inverted BM25 index and the query grammar. Pure.
 *   phishing.ts     RFC 8601 auth verdicts and link/threat analysis. Pure.
 *   priority.ts     Relationship scoring and the daily triage plan. Pure.
 *   rules.ts        The filter rule DSL. Pure: returns mutations, never applies.
 *   mailbox.ts      Virtual folders, query composition, sorting, grouping.
 *   templates.ts    Merge fields, signatures, built-in templates. Pure.
 *   ics.ts          iCalendar parse/generate. Pure.
 *   export.ts       .eml / mbox / CSV / vCard in and out. Pure.
 *   contacts.ts     Derived address book and recipient autocomplete. Pure.
 *   outbox.ts       Snooze / schedule / recall planning. Pure planner.
 *   settings.ts     Defaults, migration, clamping, capability derivation.
 *   delivery.ts     The delivery-adapter interface and its five transports.
 *   crypto.ts       AES-256-GCM over Web Crypto, non-extractable keys.
 *   vault.ts        The Authenticator-vault client Mail consumes.
 *   sync-client.ts  The only client that knows the `/api/mail/sync` wire shape.
 *
 * Rules that hold for every file in this directory
 * -----------------------------------------------
 *   1. Nothing in here reads `window`, `document` or `localStorage`. The pure
 *      modules are importable from a route handler, a Node worker or the Qt
 *      port without modification.
 *   2. Nothing in here performs network I/O except `delivery.ts`, `vault.ts` and
 *      `sync-client.ts`, and those take an injectable `fetch` so tests and the
 *      native bridge can substitute their own.
 *   3. Nothing in here contains placeholder or fabricated data. If a value
 *      cannot be derived from real input, the function returns `null` or an
 *      explicit "unknown" and says so.
 *
 * Naming collisions are resolved explicitly rather than silently: `search.ts`
 * owns `escapeHtml` (snippet highlighting), `templates.ts` owns
 * `escapeTemplateHtml` (merge-field substitution), and `export.ts` owns
 * `forwardSubject` while `templates.ts` exports `templateForwardSubject`.
 */

export * from "./types";
export * from "./schema";
export * from "./address";
export * from "./mime";
export * from "./threading";
export * from "./search";
export * from "./phishing";
export * from "./priority";
export * from "./rules";
export * from "./mailbox";
export * from "./templates";
export * from "./ics";
export * from "./export";
export * from "./contacts";
export * from "./outbox";
export * from "./settings";
export * from "./delivery";
export * from "./crypto";
export * from "./vault";
export * from "./sync-client";

/* ------------------------------------------------------------------------- */
/* Composed entry points                                                      */
/* ------------------------------------------------------------------------- */

import {
  MAIL_LIMITS,
  SYSTEM_LABELS,
  XAKTEIR_MAIL_DOMAIN,
  accountColorForIndex,
  assertKnownCollection,
  assertMessageWithinLimits,
} from "./schema";
import { buildRelationshipStats, buildTriagePlan, rescoreAll } from "./priority";
import { folderCounts, groupMessages } from "./mailbox";
import { defaultSettings } from "./settings";
import type {
  MailAddress,
  MailCollectionId,
  MailLabel,
  MailMessage,
  MailRule,
  MailThread,
} from "./types";

/**
 * The subset of a Firebase user record the bootstrap needs. Declared here rather
 * than in `types.ts` because nothing else in the domain layer reads it — only
 * the sync route and this bootstrap do.
 */
export interface MailUserIdentity {
  uid: string;
  email: string | null;
  displayName: string | null;
}

/**
 * Everything a freshly created mailbox needs, produced from the uid alone.
 *
 * This is what the sync route calls when `users/{uid}/mail/settings/main` does
 * not exist yet. It is deliberately *not* a fake inbox: it creates the settings
 * document, the default account record, the system labels and the default
 * rules. There is not one sample message in it, because a sample message would
 * be indistinguishable from real mail once it is in Firestore.
 */
export interface MailboxBootstrap {
  settings: Record<string, unknown>;
  accounts: Array<Record<string, unknown>>;
  labels: Array<Record<string, unknown>>;
  rules: Array<Record<string, unknown>>;
  /** Told to the caller what it must NOT do, so nobody "fixes" it later. */
  notes: string[];
}

export function buildMailboxBootstrap(user: MailUserIdentity, now = Date.now()): MailboxBootstrap {
  const uid = user.uid;
  const address = user.email ?? `${uid}@${XAKTEIR_MAIL_DOMAIN}`;
  const settings = defaultSettings(uid, now) as unknown as Record<string, unknown>;
  settings.createdAt = now;
  settings.defaultAccountId = `acc_${uid}`;

  const account = {
    id: `acc_${uid}`,
    ownerUid: uid,
    kind: "xakteir" as const,
    label: "Xakteir Mail",
    address,
    displayName: user.displayName ?? address.split("@")[0] ?? address,
    replyTo: null,
    color: accountColorForIndex(0),
    enabled: true,
    credentialId: null,
    signatureId: null,
    pollIntervalSeconds: 120,
    lastSyncAt: null,
    lastSyncError: null,
    config: {},
    createdAt: now,
    updatedAt: now,
  };

  const bounceRule: Partial<MailRule> = {
    id: `rule_${uid}_mailer_daemon`,
    ownerUid: uid,
    name: "File bounces and delivery notices",
    enabled: true,
    stopProcessing: false,
    order: 0,
    conditions: {
      match: "all",
      conditions: [{ field: "from", operator: "is", value: "mailer-daemon" }],
    },
    actions: [{ type: "label", labelId: "updates" }],
    createdAt: now,
    updatedAt: now,
  };

  const primaryRule: Partial<MailRule> = {
    id: `rule_${uid}_star_primary`,
    ownerUid: uid,
    name: "Star primary mail addressed to me",
    enabled: true,
    stopProcessing: false,
    order: 1,
    conditions: {
      match: "all",
      conditions: [
        { field: "to", operator: "contains", value: address },
        { field: "category", operator: "is", value: "primary" },
      ],
    },
    actions: [{ type: "star", value: null }],
    createdAt: now,
    updatedAt: now,
  };

  return {
    settings,
    accounts: [account as unknown as Record<string, unknown>],
    labels: SYSTEM_LABELS.map(
      (label, index): Record<string, unknown> => ({
        id: label.id,
        ownerUid: uid,
        name: label.name,
        color: label.color,
        kind: label.id === "starred" || label.id === "important" ? "system" : "user",
        autoFiled: false,
        messageCount: 0,
        unreadCount: 0,
        order: index,
        createdAt: now,
        updatedAt: now,
      }),
    ),
    rules: [bounceRule, primaryRule] as unknown as Array<Record<string, unknown>>,
    notes: [
      "This bootstrap creates structure only. No message is fabricated.",
      "Delivery settings live in delivery.ts; the bootstrap picks no adapter, so a new mailbox reports `spool` until an operator configures a transport.",
      `The first message written to this mailbox must pass assertMessageWithinLimits (subject ${MAIL_LIMITS.maxSubjectLength} chars, ${MAIL_LIMITS.maxRecipientsPerMessage} recipients, ${MAIL_LIMITS.maxAttachmentBytes} bytes of attachment).`,
    ],
  };
}

/* ------------------------------------------------------------------------- */
/* Folder counts                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Recomputes every folder's unread and total counts and returns the label patch
 * rows the sync route writes. Counts are always derived from the message
 * documents, never incremented in place, so two surfaces cannot drift.
 */
export function buildLabelCountPatch(
  messages: MailMessage[],
  labels: Array<Pick<MailLabel, "id" | "kind">>,
  now = Date.now(),
): Array<{ id: string; messageCount: number; unreadCount: number; updatedAt: number }> {
  const counts = folderCounts(messages, labels as MailLabel[], now);
  const live = messages.filter((m) => !m.deletedAt);

  return labels.map((label) => {
    // Folder labels report the folder total from `folderCounts`. User labels get
    // their own tally computed here, because `folderCounts` only tracks totals
    // per label id, not unread per label id, and guessing would be wrong.
    if (label.kind === "system") {
      const total = counts.byFolder[label.id] ?? 0;
      const unread = label.id === "inbox" ? counts.totalUnread : unreadInFolder(live, label.id);
      return { id: label.id, messageCount: total, unreadCount: unread, updatedAt: now };
    }
    const withLabel = live.filter((m) => m.labels.includes(label.id));
    return {
      id: label.id,
      messageCount: withLabel.length,
      unreadCount: withLabel.filter((m) => !m.isRead).length,
      updatedAt: now,
    };
  });
}

function unreadInFolder(messages: MailMessage[], folder: string): number {
  if (folder === "starred") return messages.filter((m) => m.isStarred && !m.isRead).length;
  return messages.filter((m) => m.folder === folder && !m.isRead).length;
}

/** Order-sensitive comparison, because the reasons are rendered as a list. */
function sameReasons(before: string[], after: string[]): boolean {
  if (before.length !== after.length) return false;
  return before.every((value, index) => value === after[index]);
}

/* ------------------------------------------------------------------------- */
/* Ingest pipeline                                                            */
/* ------------------------------------------------------------------------- */

export interface IngestOptions {
  /** The user's own addresses, so self-sent mail is not counted as inbound. */
  ownAddresses?: string[];
  /** Domains treated as internal for the triage plan. */
  ownDomains?: string[];
  /** Senders the user marked as close contacts. */
  closeContacts?: string[];
  /** Minutes the triage plan may schedule. */
  budgetMinutes?: number;
  now?: number;
}

export interface IngestOutcome {
  thread: MailThread;
  plan: ReturnType<typeof buildTriagePlan>;
  /** Field patches the caller should persist, keyed by message id. */
  patches: Array<{ messageId: string; patch: Record<string, unknown> }>;
}

/**
 * Runs the real ingest pipeline for one newly stored message: it validates the
 * record against the documented limits, rebuilds the conversation row from every
 * message already in that thread, and computes the triage plan.
 *
 * Synchronous and pure on purpose, so the identical function can be called from
 * a route handler, from a Firestore trigger and from the native engine's
 * background worker without behavioural drift between surfaces.
 */
export function ingestMessage(
  existing: MailMessage[],
  incoming: MailMessage,
  options: IngestOptions = {},
): IngestOutcome {
  assertMessageWithinLimits(incoming);
  const now = options.now ?? Date.now();
  const combined = existing.some((m) => m.id === incoming.id) ? existing : [...existing, incoming];
  const threadMembers = combined
    .filter((m) => m.threadId === incoming.threadId && !m.deletedAt)
    .sort((a, b) => a.sentAt - b.sentAt);

  if (threadMembers.length === 0) {
    throw new Error(
      `ingestMessage: the incoming message ${incoming.id} is not in thread ${incoming.threadId} after merge.`,
    );
  }

  const latest = threadMembers[threadMembers.length - 1] as MailMessage;
  const row = groupMessages(combined).find((r) => r.threadId === incoming.threadId);

  // Participant list, de-duplicated by address, in first-seen order.
  const seen = new Set<string>();
  const participants: MailAddress[] = [];
  for (const member of threadMembers) {
    const key = member.from.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const match = participants.find((p) => p.address === key);
    if (!match) participants.push({ ...member.from });
    else if (!match.name && member.from.name) match.name = member.from.name;
  }

  const thread: MailThread = {
    id: incoming.threadId,
    ownerUid: incoming.ownerUid,
    accountId: latest.accountId,
    subject: row?.subject ?? incoming.threadSubject,
    messageCount: threadMembers.length,
    unreadCount: threadMembers.filter((m) => !m.isRead).length,
    hasAttachments: threadMembers.some((m) => m.attachmentIds.length > 0),
    isStarred: threadMembers.some((m) => m.isStarred),
    isPinned: threadMembers.some((m) => m.isPinned),
    labels: Array.from(new Set(threadMembers.flatMap((m) => m.labels))),
    category: latest.category,
    participants,
    latestMessageId: latest.id,
    latestAt: latest.sentAt,
    oldestAt: threadMembers[0].sentAt,
    priorityScore: threadMembers.reduce((max, m) => Math.max(max, m.priorityScore), 0),
    lastSenderAddress: latest.from.address,
    lastSenderName: latest.from.name ?? latest.from.address.split("@")[0] ?? latest.from.address,
    snippet: latest.snippet,
    revision: threadMembers.reduce((max, m) => Math.max(max, m.revision ?? 0), 0),
    updatedAt: now,
    deletedAt: null,
  };

  // Relationship stats decide who counts as a close contact for triage.
  const inbox = combined.filter((m) => m.folder === "inbox" && !m.deletedAt);
  const sent = combined.filter((m) => m.folder === "sent" && !m.deletedAt);
  const relationshipStats = buildRelationshipStats(inbox, sent, options.closeContacts ?? []);

  // Score every inbox message against the sender's real history, then hand the
  // caller only the rows whose score actually moved.
  const scored = rescoreAll(inbox, {
    inbox,
    sent,
    ownAddresses: options.ownAddresses ?? [],
    closeContacts: options.closeContacts ?? [],
    now,
  });
  const patches: Array<{ messageId: string; patch: Record<string, unknown> }> = [];
  for (const message of inbox) {
    const entry = scored.get(message.id);
    if (!entry) continue;
    const reasons = entry.contributions.map((c) => `${c.signal}: ${c.detail}`);
    if (message.priorityScore === entry.score && sameReasons(message.priorityReasons, reasons)) continue;
    patches.push({
      messageId: message.id,
      patch: { priorityScore: entry.score, priorityReasons: reasons },
    });
  }

  return {
    thread,
    plan: buildTriagePlan(inbox, {
      budgetMinutes: options.budgetMinutes ?? 30,
      now,
      protectedSenders: Array.from(relationshipStats.keys()),
    }),
    patches,
  };
}

/* ------------------------------------------------------------------------- */
/* Collection guards                                                          */
/* ------------------------------------------------------------------------- */

/**
 * Re-exported so route handlers reach `assertKnownCollection` from one place.
 * It throws `MailValidationError` for anything outside the documented set, so a
 * hostile `collection` field in a request body can never reach the Firestore SDK.
 */
export function assertWritableCollection(collection: string): asserts collection is MailCollectionId {
  assertKnownCollection(collection);
}

/** The schema revision the Qt README records and the native build asserts. */
export const MAIL_SCHEMA_REVISION = 3;

/** Product string written into outgoing MIME and generated `.ics` files. */
export const MAIL_PRODID = "-//Xakteir//Xakteir Mail 1.0//EN";