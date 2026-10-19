/**
 * Xakteir Mail — Firestore Schema & Path Helpers
 * ============================================================================
 * One account-scoped mailbox model shared by web, VoltraMax and VoltraPlay.
 *
 *   users/{uid}
 *     └── mail/
 *           └── main/                                  (the one parent document)
 *                 ├── settings/main                    (single doc, id = "main")
 *                 ├── accounts/{accountId}
 *                 ├── messages/{messageId}
 *                 ├── threads/{threadId}
 *                 ├── labels/{labelId}
 *                 ├── drafts/{draftId}
 *                 ├── attachments/{attachmentId}
 *                 ├── receipts/{receiptId}
 *                 ├── templates/{templateId}
 *                 ├── signatures/{signatureId}
 *                 ├── events/{eventId}
 *                 ├── rules/{ruleId}
 *                 └── counters/sync                    (monotonic change counter)
 *
 * Firestore alternates collection, document, collection, document. Because a
 * collection cannot sit directly under another collection, the logical root
 * `users/{uid}/mail/{collection}` is realised as
 * `users/{uid}/mail/main/{collection}`: `mail` is a collection, `main` is its
 * sole document, and every domain collection is a subcollection of `main`.
 *
 * Everything hangs off `users/{uid}` so a single `isOwner(userId)` rule covers
 * the whole mailbox — see README.md for the exact firestore.rules block.
 *
 * Firestore cannot do full-text search, join threads, or rank by score, so:
 *   - `searchTokens` / `snippet` on messages power client-side inverted indexing
 *   - `threadId` is denormalised onto every message by `assignThreadId`
 *   - `priorityScore` is computed server-side and stored, so lists sort cheaply
 *   - `revision` is a monotonic per-account counter for delta sync
 */

import type { Firestore } from "firebase/firestore";
import { collection, doc } from "firebase/firestore";

import type {
  MailAccount,
  MailAttachment,
  MailCollectionId,
  MailDraft,
  MailEvent,
  MailLabel,
  MailMessage,
  MailReceipt,
  MailRule,
  MailSettings,
  MailSignature,
  MailTemplate,
  MailThread,
} from "./types";

/** Root of the per-user mail subtree. */
export const MAIL_ROOT = "mail" as const;

/** Subcollection names. Kept in one place so rules + native code can align. */
export const MAIL_COLLECTIONS = {
  settings: "settings",
  accounts: "accounts",
  messages: "messages",
  threads: "threads",
  labels: "labels",
  drafts: "drafts",
  attachments: "attachments",
  receipts: "receipts",
  templates: "templates",
  signatures: "signatures",
  events: "events",
  rules: "rules",
  counters: "counters",
} as const;

/**
 * Collection ids that participate in delta sync. `counters` is server-owned and
 * therefore excluded — clients never push to it.
 */
export const SYNCABLE_COLLECTIONS: readonly MailCollectionId[] = [
  "settings",
  "accounts",
  "labels",
  "rules",
  "signatures",
  "templates",
  "messages",
  "threads",
  "drafts",
  "attachments",
  "receipts",
  "events",
];

export function isSyncableCollection(value: string): value is MailCollectionId {
  return (SYNCABLE_COLLECTIONS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------------- */
/* Path builders                                                              */
/* ------------------------------------------------------------------------- */

export const MAIL_PARENT_DOC = "main" as const;

export const mailPath = (uid: string) => `users/${uid}/${MAIL_ROOT}` as const;

/** `users/{uid}/mail/main` — the document that hosts every mail subcollection. */
export const mailParentPath = (uid: string) => `${mailPath(uid)}/${MAIL_PARENT_DOC}` as const;

export function mailSettingsPath(uid: string): string {
  return `${mailParentPath(uid)}/${MAIL_COLLECTIONS.settings}/${MAIL_PARENT_DOC}`;
}

export function mailRevisionPath(uid: string): string {
  return `${mailParentPath(uid)}/${MAIL_COLLECTIONS.counters}/sync`;
}

/** `users/{uid}/mail/main/{collectionId}` for a syncable collection. */
export function mailCollectionPath(uid: string, collectionId: MailCollectionId): string {
  return `${mailParentPath(uid)}/${collectionId}`;
}

export function mailDocPath(uid: string, collectionId: MailCollectionId, docId: string): string {
  return `${mailCollectionPath(uid, collectionId)}/${docId}`;
}

/* ------------------------------------------------------------------------- */
/* Firebase SDK references (typed, memoised by the caller via useMemoFirebase) */
/* ------------------------------------------------------------------------- */

export function mailRootRef(firestore: Firestore, uid: string) {
  return doc(firestore, "users", uid, MAIL_ROOT, MAIL_PARENT_DOC);
}

export function mailSettingsRef(firestore: Firestore, uid: string) {
  return doc(firestore, "users", uid, MAIL_ROOT, MAIL_PARENT_DOC, MAIL_COLLECTIONS.settings, MAIL_PARENT_DOC);
}

export function mailRevisionRef(firestore: Firestore, uid: string) {
  return doc(firestore, "users", uid, MAIL_ROOT, MAIL_PARENT_DOC, MAIL_COLLECTIONS.counters, "sync");
}

export function mailCollectionRef<T>(firestore: Firestore, uid: string, collectionId: MailCollectionId) {
  return collection(firestore, "users", uid, MAIL_ROOT, MAIL_PARENT_DOC, collectionId) as import("firebase/firestore").CollectionReference<T>;
}

export function mailDocRef<T>(
  firestore: Firestore,
  uid: string,
  collectionId: MailCollectionId,
  docId: string,
) {
  return doc(firestore, "users", uid, MAIL_ROOT, MAIL_PARENT_DOC, collectionId, docId) as import("firebase/firestore").DocumentReference<T>;
}

export const settingsRefFor = mailSettingsRef;
export const messagesRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailMessage>(firestore, uid, "messages");
export const threadsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailThread>(firestore, uid, "threads");
export const labelsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailLabel>(firestore, uid, "labels");
export const accountsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailAccount>(firestore, uid, "accounts");
export const draftsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailDraft>(firestore, uid, "drafts");
export const attachmentsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailAttachment>(firestore, uid, "attachments");
export const receiptsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailReceipt>(firestore, uid, "receipts");
export const templatesRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailTemplate>(firestore, uid, "templates");
export const signaturesRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailSignature>(firestore, uid, "signatures");
export const eventsRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailEvent>(firestore, uid, "events");
export const rulesRefFor = (firestore: Firestore, uid: string) => mailCollectionRef<MailRule>(firestore, uid, "rules");

/* ------------------------------------------------------------------------- */
/* Doc type map                                                               */
/* ------------------------------------------------------------------------- */

export interface MailDocTypeMap {
  settings: MailSettings;
  accounts: MailAccount;
  messages: MailMessage;
  threads: MailThread;
  labels: MailLabel;
  drafts: MailDraft;
  attachments: MailAttachment;
  receipts: MailReceipt;
  templates: MailTemplate;
  signatures: MailSignature;
  events: MailEvent;
  rules: MailRule;
  counters: { uid: string; value: number; updatedAt: number };
}

export type MailDocOf<C extends MailCollectionId> = MailDocTypeMap[C];

/* ------------------------------------------------------------------------- */
/* Field contracts                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Searchable / indexable fields per collection, plus the orderBy/where pairs we
 * actually issue. The native SQLite cache mirrors these indexes.
 */
export const MAIL_INDEXES = {
  messages: [
    { fields: ["folder", "deletedAt"], note: "base mailbox listing" },
    { fields: ["accountId", "sentAt"], note: "per-account chronological list" },
    { fields: ["threadId", "sentAt"], note: "reader pane ordering" },
    { fields: ["recipientAddresses", "sentAt"], note: "sent-mailbox search by address" },
    { fields: ["snoozedUntil"], note: "dispatcher scan for due snoozes" },
    { fields: ["scheduleAt"], note: "dispatcher scan for due scheduled sends" },
    { fields: ["recallDeadline"], note: "undo-send window expiry" },
    { fields: ["priorityScore"], note: "priority inbox ordering" },
    { fields: ["threatScore"], note: "quarantine ordering" },
    { fields: ["isRead", "sentAt"], note: "unread view" },
  ],
  threads: [
    { fields: ["accountId", "latestAt"], note: "unified inbox folding" },
    { fields: ["unreadCount"], note: "unread counts in the sidebar" },
    { fields: ["priorityScore"], note: "priority thread ordering" },
  ],
  labels: [{ fields: ["ownerUid", "order"], note: "sidebar ordering" }],
  accounts: [{ fields: ["enabled"], note: "enabled identities only" }],
  rules: [{ fields: ["enabled", "priority"], note: "rules evaluation order" }],
  drafts: [{ fields: ["updatedAt"], note: "drafts list ordering" }],
  events: [{ fields: ["startsAt"], note: "upcoming event detection" }],
  receipts: [{ fields: ["messageId"], note: "receipt lookup per message" }],
  attachments: [{ fields: ["messageId"], note: "attachments per message" }],
  templates: [],
  signatures: [],
  settings: [],
  counters: [],
} as const satisfies Record<keyof MailDocTypeMap, ReadonlyArray<{ fields: string[]; note: string }>>;

/**
 * Fields that MUST NEVER be written by a client sync push, because the server
 * owns them. `sanitizeMutation` in `src/app/api/mail/sync/route.ts` enforces this
 * with an allowlist derived from here, so a compromised web client cannot forge
 * a delivery receipt or rewrite its own auth verdicts.
 */
export const SERVER_OWNED_FIELDS: Record<MailCollectionId, readonly string[]> = {
  messages: ["revision", "priorityScore", "priorityReasons", "auth", "threatScore", "threatFindings", "threadId", "threadSubject", "searchTokens", "subjectTokens", "senderTokens", "snippet"],
  threads: ["revision", "threadMessageCount", "unreadCount", "latestAt", "latestMessageId", "priorityScore", "snippet"],
  labels: ["revision", "messageCount", "unreadCount"],
  accounts: ["revision", "lastSyncAt", "lastSyncError"],
  drafts: ["revision"],
  attachments: ["sha256", "uploadedAt"],
  receipts: [],
  templates: [],
  signatures: [],
  rules: ["revision", "runCount", "lastRunAt"],
  events: ["vevent", "uid"],
  settings: ["revision"],
};

/* ------------------------------------------------------------------------- */
/* Defaults                                                                   */
/* ------------------------------------------------------------------------- */

/** System labels created on first mailbox open. */
export const SYSTEM_LABELS: ReadonlyArray<{ id: string; name: string; color: string }> = [
  { id: "inbox", name: "Inbox", color: "#3b82f6" },
  { id: "starred", name: "Starred", color: "#f59e0b" },
  { id: "snoozed", name: "Snoozed", color: "#f97316" },
  { id: "sent", name: "Sent", color: "#10b981" },
  { id: "drafts", name: "Drafts", color: "#a1a1aa" },
  { id: "archive", name: "Archive", color: "#8b5cf6" },
  { id: "spam", name: "Spam", color: "#ef4444" },
  { id: "trash", name: "Trash", color: "#71717a" },
  { id: "important", name: "Important", color: "#ec4899" },
  { id: "receipts", name: "Receipts", color: "#14b8a6" },
];

export const DEFAULT_ROW_HEIGHT = 76;
export const MIN_ROW_HEIGHT = 56;
export const MAX_ROW_HEIGHT = 128;

/** Xakteir's own sending domain. Custom dev domains are supported per account. */
export const XAKTEIR_MAIL_DOMAIN = "mail.xakteir.com";

/**
 * Per-account colours used by unified-inbox folding. Deterministic so the web
 * list, the native model and the VoltraPlay pane all render the same dot colour
 * without an extra round trip.
 */
export const ACCOUNT_COLORS: readonly string[] = [
  "#38bdf8",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#fb7185",
  "#22d3ee",
  "#c084fc",
  "#4ade80",
  "#f97316",
  "#60a5fa",
  "#f472b6",
  "#2dd4bf",
];

export function accountColorForIndex(index: number): string {
  const n = Math.abs(Math.trunc(index));
  return ACCOUNT_COLORS[n % ACCOUNT_COLORS.length];
}

/** Stable colour from an address so an unknown account still folds consistently. */
export function accountColorForAddress(address: string): string {
  let hash = 0;
  const lower = (address || "").toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    hash = (hash << 5) - hash + lower.charCodeAt(i);
    hash |= 0;
  }
  return ACCOUNT_COLORS[Math.abs(hash) % ACCOUNT_COLORS.length];
}

/* ------------------------------------------------------------------------- */
/* Guard rails                                                                */
/* ------------------------------------------------------------------------- */

/** Hard caps enforced by both the client and `/api/mail/sync`. */
export const MAIL_LIMITS = {
  maxRecipientsPerMessage: 100,
  maxAttachmentsPerMessage: 25,
  maxAttachmentBytes: 25 * 1024 * 1024,
  maxSubjectLength: 998,
  maxBodyBytes: 2 * 1024 * 1024,
  maxDraftsRetained: 500,
  maxThreadsPerPullPage: 400,
  maxMutationsPerPush: 400,
  maxRules: 200,
  maxLabels: 200,
  maxSignatureBytes: 512 * 1024,
} as const;

export class MailValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "MailValidationError";
    this.field = field;
  }
}

/** Throws `MailValidationError` when a composed message exceeds the wire limits.
 *
 *  `attachmentSummaries` is intentionally widened to the two fields this guard
 *  reads. The send route knows only a file name and a size until the bytes are
 *  stored, so requiring a full `MailAttachment` here would force it to invent
 *  fields it does not have. */
export function assertMessageWithinLimits(message: {
  subject: MailMessage["subject"];
  to: MailMessage["to"];
  bodyText: MailMessage["bodyText"];
  bodyHtml: MailMessage["bodyHtml"];
  attachmentSummaries?: ReadonlyArray<Pick<MailAttachment, "fileName" | "sizeBytes">>;
}): void {
  if (message.subject.length > MAIL_LIMITS.maxSubjectLength) {
    throw new MailValidationError("subject", `Subject exceeds ${MAIL_LIMITS.maxSubjectLength} characters.`);
  }
  const recipients = message.to.length;
  if (recipients > MAIL_LIMITS.maxRecipientsPerMessage) {
    throw new MailValidationError("to", `Too many recipients (${recipients}/${MAIL_LIMITS.maxRecipientsPerMessage}).`);
  }
  const bytes = new TextEncoder().encode(message.bodyText).byteLength;
  if (bytes > MAIL_LIMITS.maxBodyBytes) {
    throw new MailValidationError("bodyText", "Message body exceeds 2 MB.");
  }
  const attachments = message.attachmentSummaries?.length ?? 0;
  if (attachments > MAIL_LIMITS.maxAttachmentsPerMessage) {
    throw new MailValidationError("attachments", `Too many attachments (${attachments}/${MAIL_LIMITS.maxAttachmentsPerMessage}).`);
  }
  const oversized = (message.attachmentSummaries ?? []).filter(
    (a) => a.sizeBytes > MAIL_LIMITS.maxAttachmentBytes,
  );
  if (oversized.length > 0) {
    throw new MailValidationError("attachments", `"${oversized[0].fileName}" exceeds the 25 MB attachment limit.`);
  }
}

/** Document type guard used by the sync route to reject unknown payloads. */
export function assertKnownCollection(value: unknown): asserts value is MailCollectionId {
  if (typeof value !== "string" || !isSyncableCollection(value)) {
    throw new MailValidationError("collection", `Unknown mail collection "${String(value)}".`);
  }
}
