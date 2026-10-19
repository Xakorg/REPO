/**
 * Xakteir Mail — Domain Types
 * ============================================================================
 * Every record in the Xakteir mailbox is account-scoped under
 * `users/{uid}/mail/...`. These types are the single source of truth shared by:
 *
 *   - the Next.js web client      (src/app/mail, src/components/mail)
 *   - the Next.js API routes      (src/app/api/mail)
 *   - the VoltraMax desktop app   (Voltramax/.../Apps/Mail)
 *
 * The native C++ engine mirrors these shapes 1:1 in
 * `Voltramax/VoltraOS_Builder/desktop_environment/Apps/Mail/MailTypes.h`.
 *
 * Nothing in this file talks to Firestore. Persistence lives in `schema.ts`
 * (paths + field contracts) and `sync-client.ts` (transport).
 */

import type { Timestamp } from "firebase/firestore";

/* ------------------------------------------------------------------------- */
/* Primitive unions                                                           */
/* ------------------------------------------------------------------------- */

/**
 * Physical mailboxes are stored as `folder` on the message document.
 * `VirtualFolderId` names the computed, query-composed views instead.
 */
export type MailFolder =
  | "inbox"
  | "sent"
  | "drafts"
  | "archive"
  | "spam"
  | "trash"
  | "outbox"
  | "snoozed"
  | "scheduled";

/** Computed views. Never stored — always derived by `composeMailboxQuery`. */
export type VirtualFolderId =
  | "inbox"
  | "unified"
  | "unread"
  | "starred"
  | "pinned"
  | "priority"
  | "snoozed"
  | "scheduled"
  | "sent"
  | "drafts"
  | "archive"
  | "spam"
  | "trash"
  | "awaiting-reply"
  | "needs-triage";

/** Per-message flags. Boolean columns in Firestore so they can be `where`d. */
export interface MailFlags {
  isRead: boolean;
  isStarred: boolean;
  isPinned: boolean;
  isDeleted: boolean;
  isEncrypted: boolean;
  requestReadReceipt: boolean;
  /** Set when we sent this message and are still waiting on the far side. */
  awaitingReply: boolean;
  /** Set once the scheduled dispatcher has handed the message to transport. */
  wasFlattened: boolean;
}

/** SPF/DKIM/DMARC verdict as published by the receiving MTA's headers. */
export type AuthVerdict = "pass" | "fail" | "softfail" | "neutral" | "none" | "tempered" | "unknown";

export interface MailAuthResults {
  spf: AuthVerdict;
  spfRecord?: string;
  dkim: AuthVerdict;
  dkimDomain?: string;
  dkimSelector?: string;
  dmarc: AuthVerdict;
  dmarcPolicy?: string;
  /** Reverse-DNS alignment (RFC 7208 §3.1) result, when derivable. */
  reverseAlignment?: AuthVerdict;
  /** True when the From domain matches the visible sending host's domain. */
  alignedFromHost?: boolean;
}

/** A single attachment record, stored under `users/{uid}/mail/attachments`. */
export interface MailAttachment {
  id: string;
  ownerUid: string;
  messageId: string | null;
  /** Firebase Storage object path — the download URL is derived, never stored. */
  storagePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  /** `cid:` value when the attachment is referenced inline from the HTML part. */
  contentId?: string | null;
  /** SHA-256 (hex) of the uploaded bytes, for integrity verification on pull. */
  sha256?: string | null;
  uploadedAt: number;
  /** 0..100, reported live during `uploadBytesResumable`. */
  progress?: number;
  /** Transient client-only error text. Never persisted. */
  error?: string | null;
}

/** Envelope addresses. Parsed by `parseAddressList` in `address.ts`. */
export interface MailAddress {
  /** `local@domain`, lowercased for storage. */
  address: string;
  /** Original local-part casing, preserved for display of sent mail. */
  rawAddress?: string;
  /** `Display Name`, already RFC 2047-decoded. */
  name?: string | null;
  /** Lowercased registrable-ish domain, `null` for malformed input. */
  domain?: string | null;
}

/** Parsed `Received:` chain, newest first. */
export interface ReceivedHop {
  from: string | null;
  by: string | null;
  with: string | null;
  timestamp: number | null;
  /** Raw value including any `for <recipient>` clause. */
  raw: string;
}

export interface MailMessage extends MailFlags {
  /** Firestore document id. Stable across web + native. */
  id: string;
  ownerUid: string;

  /* ---- envelope ---- */
  accountId: string;
  subject: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];

  /**
   * The physical mailbox this message lives in.
   *
   * Stored as a plain string rather than only derivable from `labels`, because
   * every list query in `mailbox.ts` filters on it and a client-side `arrayUnion`
   * for "moved to archive" would make the primary index useless. `snoozed` and
   * `scheduled` are real folders here, not virtual views: the dispatcher moves a
   * document between them, and `deletedAt` is the tombstone, not `folder`.
   */
  folder: MailFolder;

  /* ---- content ---- */
  bodyText: string;
  bodyHtml: string;
  /** Full serialized RFC 5322 source, used for `.eml` export and re-sync. */
  rawSource?: string | null;
  /** Size of `rawSource` in bytes, so clients can lazily skip it. */
  rawSizeBytes?: number | null;

  /* ---- threading (RFC 5322 §3.6.4) ---- */
  /** RFC 5322 `Message-ID`. Locally-generated messages use `<xakteir-...@...>`. */
  internetMessageId: string;
  /** Ordered ancestor chain, oldest first, minus self. */
  references: string[];
  /** Single parent id, or null for a conversation root. */
  inReplyTo: string | null;
  /** Denormalised conversation key so a thread query needs no client stitching. */
  threadId: string;
  threadSubject: string;
  threadMessageCount: number;

  /* ---- timestamps ---- */
  /** `Date:` header, epoch ms. */
  sentAt: number;
  /** When this client wrote the record, epoch ms. */
  createdAt: number;
  updatedAt: number;
  /** When we first marked it read, epoch ms or null. */
  readAt: number | null;
  /** Set while snoozed; the dispatcher flips `folder` back to `inbox` at this time. */
  snoozedUntil: number | null;
  /** Scheduled-send time in epoch ms; null means send immediately. */
  scheduleAt: number | null;
  /** Undo-send deadline in epoch ms; past this the recall is refused. */
  recallDeadline: number | null;

  /* ---- classification ---- */
  labels: string[];
  /** `inbox`-tab style folding: primary | social | promotions | notifications | finance. */
  category: MailCategory;
  /** 0..100, recomputed by `scoreMessage`. Stored so lists sort without JS work. */
  priorityScore: number;
  /** Human-readable reasons behind `priorityScore`. */
  priorityReasons: string[];

  /* ---- security ---- */
  auth: MailAuthResults;
  /** 0..100 phishing confidence from `analyseMessageSecurity`. */
  threatScore: number;
  threatFindings: ThreatFinding[];
  /** Base64 ciphertext when `isEncrypted`. `bodyText`/`bodyHtml` hold the envelope. */
  ciphertext?: string | null;
  iv?: string | null;
  /** Which key wrapped the message; a JWK thumbprint. */
  keyId?: string | null;

  /* ---- attachments ---- */
  attachmentIds: string[];
  /** Denormalised metadata so the list view needs no extra read. */
  attachmentSummaries: MailAttachment[];
  /** Inline `cid:` map, decoded lazily from Storage. */
  inlineImages: Record<string, string>;

  /* ---- search ---- */
  /** Space-separated tokens produced by `tokenizeForIndex`. */
  searchTokens: string[];
  /** First 240 chars of plain text, used for list previews without a full read. */
  snippet: string;
  /** RFC 2047 subject tokens, so search hits the decoded subject. */
  subjectTokens: string[];
  senderTokens: string[];

  /* ---- receipts & events ---- */
  /** Populated when `requestReadReceipt` was set by the sender. */
  receiptIds: string[];
  /** Detected calendar events, populated by `detectCalendarEvents`. */
  eventIds: string[];
  /** ics attachment ids we recognised as calendar invites. */
  calendarInvitationIds: string[];

  /* ---- delivery bookkeeping ---- */
  /**
   * Stable key that makes a send replay-safe.
   *
   * `/api/mail/send` refuses to hand the same key to a transport twice, so a
   * client that retries after a dropped response gets the original verdict back
   * instead of a second copy in the recipient's inbox.
   */
  idempotencyKey: string;
  /**
   * The adapter that last took this message, e.g. `resend` or `spool`.
   *
   * Recorded on the document rather than only in the response so an exported
   * `.eml` still says how it left the building, and so the dispatcher knows
   * whether a retry is meaningful.
   */
  deliveryAdapter: string | null;
  /**
   * The transport's verdict, verbatim. `delivered` is true only when a real
   * provider accepted the message; with the default spool transport it is false
   * and the message is still sitting on disk. Never inferred by a client.
   */
  sendResult: MailSendResult | null;
  /** Epoch ms a transport accepted this message, or null if it never did. */
  deliveredAt: number | null;
  /** Bytes of `rawSource`, so clients can skip re-downloading large bodies. */
  rawBytes: number | null;

  /* ---- housekeeping ---- */
  /** Sync bookkeeping: monotonic per-account change counter. */
  revision: number;
  /** Client id that last wrote this record (web session id or native device id). */
  lastWriter: string;
  /** Tombstone marker so deletions propagate without leaking bodies. */
  deletedAt?: number | null;
}

export type MailCategory =
  | "primary"
  | "social"
  | "promotions"
  | "notifications"
  | "finance"
  | "updates"
  | "travel";

/* ------------------------------------------------------------------------- */
/* Threads, labels, accounts                                                   */
/* ------------------------------------------------------------------------- */

/** Materialised conversation row under `users/{uid}/mail/threads`. */
export interface MailThread {
  id: string;
  ownerUid: string;
  accountId: string;
  subject: string;
  /** Count of non-deleted messages in the thread. */
  messageCount: number;
  unreadCount: number;
  hasAttachments: boolean;
  isStarred: boolean;
  isPinned: boolean;
  labels: string[];
  category: MailCategory;
  participants: MailAddress[];
  /** Newest member message id — the anchor for the reader pane. */
  latestMessageId: string;
  /** Newest member `sentAt`, epoch ms. Drives list ordering. */
  latestAt: number;
  oldestAt: number;
  priorityScore: number;
  lastSenderAddress: string;
  lastSenderName: string;
  snippet: string;
  revision: number;
  updatedAt: number;
  deletedAt?: number | null;
}

/** A user-defined label. `system` labels cannot be renamed or deleted. */
export interface MailLabel {
  id: string;
  ownerUid: string;
  name: string;
  /** Hex colour, `#rrggbb`. */
  color: string;
  /** `system | user`. System labels ship pre-created. */
  kind: "system" | "user";
  /** Auto-apply rules engine output lands here. */
  autoFiled: boolean;
  messageCount: number;
  unreadCount: number;
  order: number;
  createdAt: number;
  updatedAt: number;
}

/** A configured sending/receiving identity. `kind` distinguishes capability. */
export interface MailAccount {
  id: string;
  ownerUid: string;
  kind: "xakteir" | "imap" | "smtp-relay" | "gmail-oauth";
  label: string;
  /** The address this account sends from. */
  address: string;
  displayName: string;
  replyTo: string | null;
  /** Stable per-account colour used by the unified inbox folding. */
  color: string;
  enabled: boolean;
  /** Credential id in the Xakteir vault, for imap/smtp kinds. Never the secret. */
  credentialId: string | null;
  signatureId: string | null;
  /** Seconds between background polls for this account. */
  pollIntervalSeconds: number;
  /** Last successful sync, epoch ms. */
  lastSyncAt: number | null;
  lastSyncError: string | null;
  /** Provider specific config (host/port/username) — secrets come from the vault. */
  config: MailAccountConfig;
  createdAt: number;
  updatedAt: number;
}

export interface MailAccountConfig {
  imapHost?: string;
  imapPort?: number;
  imapSecurity?: "none" | "ssl" | "starttls";
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: "none" | "ssl" | "starttls";
  username?: string;
  /** Gmail refresh-token credential id (vault). */
  oauthCredentialId?: string;
}

/** Draft row under `users/{uid}/mail/drafts`. */
export interface MailDraft {
  id: string;
  ownerUid: string;
  accountId: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachmentIds: string[];
  templateId: string | null;
  mergeRows: MailMergeRow[];
  scheduleAt: number | null;
  /** True while inside the undo-send window. */
  recalling: boolean;
  /** Auto-save stamp, epoch ms. */
  updatedAt: number;
  revision: number;
  lastWriter: string;
}

/** One row of a mail-merge dataset. Keys must match the template's merge fields. */
export interface MailMergeRow {
  id: string;
  email: string;
  name: string | null;
  fields: Record<string, string>;
}

/** Read / delivery receipt under `users/{uid}/mail/receipts`. */
export interface MailReceipt {
  id: string;
  ownerUid: string;
  messageId: string;
  threadId: string;
  kind: "read" | "delivered" | "opened-link";
  /** Display name of the observing party. */
  observerAddress: string;
  observerName: string;
  observedAt: number;
  /** Client that reported it (web / native-device-id). */
  surface: "web" | "voltramax" | "voltraplay";
  /** Set when the observer used a link-tracking pixel or redirect. */
  linkUrl?: string | null;
}

/** Detected calendar event, sourced from real `VEVENT` / natural-language scan. */
export interface MailEvent {
  id: string;
  ownerUid: string;
  messageId: string;
  threadId: string;
  uid: string;
  title: string;
  /** ISO-8601 with offset, or floating local time when the source had no zone. */
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  timezone: string | null;
  location: string | null;
  organizer: MailAddress | null;
  attendees: MailAddress[];
  description: string | null;
  /** `ics-part` when parsed from an attached .ics, `text-scan` when inferred. */
  source: "ics-part" | "attachment" | "text-scan";
  /** iCalendar METHOD if the source declared one. */
  method: string | null;
  status: string | null;
  /** Serialised VEVENT so we can hand back a byte-faithful .ics. */
  vevent: string;
}

/* ------------------------------------------------------------------------- */
/* Settings, rules, templates, signatures                                       */
/* ------------------------------------------------------------------------- */

/** Single settings doc at `users/{uid}/mail/settings/main`. */
export interface MailSettings {
  id: "main";
  ownerUid: string;
  theme: "obsidian" | "daylight" | "midnight";
  density: "compact" | "cozy" | "comfortable";
  /** Per-folder row height in px, derived from density but overridable. */
  rowHeight: number;
  splitOrientation: "horizontal" | "vertical";
  showPreviewPane: boolean;
  showSnippets: boolean;
  conversationDensity: number;
  defaultAccountId: string | null;
  unifiedInboxEnabled: boolean;
  categoryTabsEnabled: boolean;
  /** Seconds for the undo-send recall window. 0 disables recall. */
  undoSendSeconds: number;
  scheduledSendEnabled: boolean;
  readReceiptsEnabled: boolean;
  /** Ask the sender for a receipt on outgoing mail by default. */
  defaultRequestReadReceipt: boolean;
  e2eeEnabled: boolean;
  /** Vault credential id holding the mail encryption key. */
  e2eeCredentialId: string | null;
  /** Download + parse remote images in the reader. Off = tracker blocking. */
  loadRemoteImages: boolean;
  blockTrackingPixels: boolean;
  sanitizeHtml: boolean;
  voiceDictationEnabled: boolean;
  focusModeEnabled: boolean;
  /** Minutes of the day that focus mode starts protecting. */
  focusProtectMinutes: number;
  /** Inbox-zero budget: target unread count for the daily triage plan. */
  triageBudgetPerDay: number;
  /** Last time the triage plan was generated, epoch ms. */
  lastTriagePlanAt: number | null;
  /** Index freshness stamp for the client-side full-text index. */
  lastIndexedAt: number | null;
  syncIntervalSeconds: number;
  /** Max messages the native cache will retain; 0 = unlimited. */
  cacheRetentionMessages: number;
  offlineQueueEnabled: boolean;
  offlineRetryBaseSeconds: number;
  offlineRetryMaxSeconds: number;
  language: string;
  timezone: string;
  updatedAt: number;
  revision: number;
}

/** A saved template under `users/{uid}/mail/templates`. */
export interface MailTemplate {
  id: string;
  ownerUid: string;
  name: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  /** Merge field names discovered in the body, e.g. `["name", "company"]`. */
  mergeFields: string[];
  category: string | null;
  /** Signature ids this template appends. */
  signatureIds: string[];
  builtIn: boolean;
  createdAt: number;
  updatedAt: number;
}

/** A signature under `users/{uid}/mail/signatures`. */
export interface MailSignature {
  id: string;
  ownerUid: string;
  name: string;
  /** Rich text. `imageDataUrl` is an optional drawn PNG signature. */
  html: string;
  imageStoragePath: string | null;
  imageSha256: string | null;
  /** `{name}`, `{email}`, `{account}`, `{date}` are expanded at send time. */
  variables: string[];
  defaultForAccountIds: string[];
  createdAt: number;
  updatedAt: number;
}

/** Rules-engine row under `users/{uid}/mail/rules`. */
export interface MailRule {
  id: string;
  ownerUid: string;
  name: string;
  enabled: boolean;
  /** Lower number wins; ties broken by `createdAt`. */
  priority: number;
  /** All conditions must hold (AND across the list). */
  conditions: RuleCondition[];
  /** All actions are applied in order. */
  actions: RuleAction[];
  /** Stop evaluating further rules when this one fires. */
  stopProcessing: boolean;
  /** Only run on messages arriving from the network, never on manual drags. */
  inboundOnly: boolean;
  runCount: number;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/* ------------------------------------------------------------------------- */
/* Rules DSL                                                                   */
/* ------------------------------------------------------------------------- */

export type RuleField =
  | "from.address"
  | "from.name"
  | "from.domain"
  | "to.address"
  | "cc.address"
  | "subject"
  | "bodyText"
  | "bodyHtml"
  | "attachment.fileName"
  | "header.<any>"
  | "auth.spf"
  | "auth.dkim"
  | "auth.dmarc"
  | "threatScore"
  | "priorityScore"
  | "sizeBytes"
  | "labelIds";

export type RuleOperator =
  | "contains"
  | "notContains"
  | "equals"
  | "notEquals"
  | "startsWith"
  | "endsWith"
  | "matches"
  | "in"
  | "notIn"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists"
  | "notExists"
  | "isTrue"
  | "isFalse";

export interface RuleCondition {
  id: string;
  field: RuleField;
  operator: RuleOperator;
  /** String for textual operators, number for numeric, array for `in`. */
  value: string | number | boolean | Array<string | number>;
  caseSensitive: boolean;
  /** Negate this single condition without changing the AND group. */
  negate: boolean;
}

export type RuleActionType =
  | "moveToFolder"
  | "addLabel"
  | "removeLabel"
  | "markRead"
  | "markUnread"
  | "star"
  | "unstar"
  | "pin"
  | "snooze"
  | "forwardTo"
  | "replyTemplate"
  | "setCategory"
  | "markSpam"
  | "neverSpam"
  | "archive"
  | "delete"
  | "blockSender"
  | "notify";

export interface RuleAction {
  id: string;
  type: RuleActionType;
  /** Target for the action: folder name, label id, address, template id, ms. */
  value: string | number | boolean | null;
}

/** Structured record of why a message looks hostile. */
export interface ThreatFinding {
  id: string;
  rule: ThreatRuleId;
  severity: "low" | "medium" | "high" | "critical";
  /** Points added to `threatScore`. */
  weight: number;
  message: string;
  /** The exact header, URL or token that triggered it. */
  evidence: string;
  remediation: string;
}

export type ThreatRuleId =
  | "spf-none"
  | "spf-fail"
  | "dkim-none"
  | "dkim-fail"
  | "dmarc-none"
  | "dmarc-fail"
  | "dmarc-policy-none"
  | "reverse-alignment-fail"
  | "from-missing"
  | "display-name-mismatch"
  | "lookalike-domain"
  | "punycode-host"
  | "ip-literal-host"
  | "deceptive-tld"
  | "url-shortener"
  | "excessive-links"
  | "credential-lure"
  | "urgency-language"
  | "reply-to-mismatch"
  | "header-injection"
  | "suspicious-attachment-extension"
  | "encoded-link-mismatch"
  | "bare-ip-link"
  | "insecure-form-target";

/* ------------------------------------------------------------------------- */
/* Sync transport                                                              */
/* ------------------------------------------------------------------------- */

/** One outbound change queued by any surface and flushed through `/api/mail/sync`. */
export interface MailMutation {
  /** Client-generated uuid. Idempotency key: re-sending is a no-op. */
  id: string;
  ownerUid: string;
  collection: MailCollectionId;
  docId: string;
  op: "set" | "update" | "delete";
  /** Firestore-shaped field map. */
  fields: Record<string, unknown>;
  /** Base client revision this mutation was computed against; enables LWW. */
  baseRevision: number;
  /** Wall clock of the mutation, epoch ms. Used to break exact revision ties. */
  clientTs: number;
  surface: "web" | "voltramax" | "voltraplay";
}

export type MailCollectionId =
  | "messages"
  | "threads"
  | "labels"
  | "accounts"
  | "drafts"
  | "attachments"
  | "receipts"
  | "templates"
  | "signatures"
  | "rules"
  | "events"
  | "settings";

/** Response envelope from `POST /api/mail/sync`. */
export interface MailSyncPullResult {
  cursor: number;
  serverTime: number;
  changes: MailRemoteChange[];
  /** Deleted doc ids the caller had never seen, so it can drop local ghosts. */
  tombstones: Array<{ collection: MailCollectionId; docId: string }>;
  /** Folders the dispatcher advanced while we were away. */
  advanced: { snoozed: string[]; scheduled: string[] };
  hasMore: boolean;
}

export interface MailRemoteChange {
  collection: MailCollectionId;
  docId: string;
  revision: number;
  /** Firestore `Timestamp`s are converted to epoch ms by the route. */
  [key: string]: unknown;
}

/** Result of a `send()` attempt, always honest about what actually happened. */
export interface MailSendResult {
  messageId: string;
  threadId: string;
  internetMessageId: string;
  /** Which adapter actually carried the message. */
  transport: string;
  status: "queued" | "sent" | "failed" | "deferred" | "recalled";
  /** Provider message id, when the adapter returned one. */
  providerMessageId: string | null;
  /** Human-readable explanation, surfaced verbatim in the UI. */
  detail: string;
  /** True only when a real provider accepted the message. */
  delivered: boolean;
  queuedAt: number;
}

/* ------------------------------------------------------------------------- */
/* Firestore conversion helpers                                                */
/* ------------------------------------------------------------------------- */

/** Recursively converts Firestore `Timestamp` / nested structures to plain JSON. */
export type FirestorePlain<T> = {
  [K in keyof T]: T[K] extends Timestamp
    ? number
    : T[K] extends Array<infer U>
      ? Array<FirestorePlain<U>>
      : T[K] extends object
        ? FirestorePlain<T[K]>
        : T[K];
};

export type Nullable<T> = { [K in keyof T]: T[K] | null };
