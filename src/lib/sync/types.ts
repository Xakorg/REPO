/**
 * ============================================================================
 * XAKTEIR SYNC — WIRE TYPES
 * ============================================================================
 *
 * This file is the single source of truth for every structure that crosses the
 * device boundary. Web (TypeScript), VoltraMax (C++/Qt) and VoltraPlay all
 * agree on these shapes. Anything not declared here is local-only.
 *
 * Design rules:
 *   1. No `undefined` on the wire. Absence is expressed as a null or as an
 *      explicit tombstone record. A C++ port reading JSON must never have to
 *      reason about "key present but undefined".
 *   2. All timestamps are UTC epoch milliseconds as integers. Firestore
 *      server timestamps are resolved to epoch millis on read so the native
 *      port does not need to understand Firestore's Timestamp protobuf.
 *   3. All numbers are IEEE-754 doubles, encoded as JSON numbers. Sequences are
 *      guaranteed to stay below 2^53 so JavaScript's `number` is exact.
 *   4. Documents are flat field maps. Nested structures are stored as JSON
 *      strings under a single field so a merge never has to walk a tree.
 *
 * See SYNC_WIRE_FORMAT.md for the normative description of these structures.
 */

/** Wire protocol version. Bumped only for breaking changes. */
export const SYNC_PROTOCOL_VERSION = 1;

/** Collection name suffix used under `users/{uid}` for every sync table. */
export const SYNC_COLLECTIONS = {
  /** Head snapshot (merged field map + merge metadata) per document. */
  docs: 'sync_docs',
  /** Append-only operation log. The only thing that is ever written. */
  ops: 'sync_ops',
  /** Deletion tombstones, retained until every device has acknowledged. */
  tombs: 'sync_tombs',
  /** Device registry. One record per device that has ever touched this account. */
  devices: 'sync_devices',
  /** Presence heartbeats. Expiring documents, never queried for history. */
  presence: 'sync_presence',
  /** Attachment metadata. Blob bytes live in Firebase Storage. */
  attachments: 'sync_attachments',
  /** Manual and automatic version snapshots. */
  versions: 'sync_versions',
} as const;

/** Top level (non user-scoped) collections, used for shared documents. */
export const SHARED_COLLECTIONS = {
  heads: 'shared_docs',
  ops: 'shared_ops',
  acl: 'shared_acl',
  audit: 'shared_audit',
  links: 'shared_links',
} as const;

/** Firestore subcollections of a shared document head. */
export const SHARED_SUBCOLLECTIONS = {
  ops: 'ops',
  acl: 'acl',
  audit: 'audit',
} as const;

/**
 * Where a document physically lives. This is part of the document id so that
 * an operation log entry is self-describing: a peer never has to be told
 * separately which root collection to write into.
 */
export type SyncScope = 'user' | 'shared';

/**
 * Document kinds. `note` and the four suite document kinds all share the same
 * engine; the kind only changes default field sets and which app renders it.
 */
export type DocumentKind =
  | 'note'
  | 'notebook'
  | 'suite.write'
  | 'suite.slides'
  | 'suite.sheets'
  | 'suite.forms'
  | 'suite.asset'
  | 'suite.formula'
  | 'settings';

/**
 * A stable, printable identifier. Firestore document ids are limited to 1500
 * bytes and cannot contain `/`. We use URL-safe base64url of a 128-bit random
 * value for user generated ids and a readable prefix for readability.
 */
export type SyncId = string;

/**
 * Value kinds carried by a single field operation.
 *  - `str`   UTF-8 text. May be merged with a three-way text merge.
 *  - `num`   Finite number.
 *  - `bool`  True/false.
 *  - `json`  JSON-encoded string holding an arbitrary structure.
 *  - `bytes` base64 encoded binary blob (ink strokes, cached thumbnails).
 *  - `null`  Explicit null. Distinct from an absent field.
 */
export type FieldKind = 'str' | 'num' | 'bool' | 'json' | 'bytes' | 'null';

/** The payload half of a field operation. Exactly one is meaningful. */
export interface FieldValue {
  /** Discriminates the shape of the other members. */
  k: FieldKind;
  /** Meaningful when k === 'str'. */
  s?: string;
  /** Meaningful when k === 'num'. */
  n?: number;
  /** Meaningful when k === 'bool'. */
  b?: boolean;
  /** Meaningful when k === 'json'. A JSON document encoded as text. */
  j?: string;
  /** Meaningful when k === 'bytes'. base64 of the raw bytes. */
  y?: string;
  /** Hash of the value, used to detect no-op writes without transferring. */
  h: string;
}

/**
 * A single field assignment. This is the atom of the whole system: every
 * mutation of every document is expressed as one or more of these.
 *
 * `ts` is the local wall clock of the writing device and is therefore only
 * ever used for ordering within a single device. Cross-device ordering uses
 * the (deviceId, seq) tiebreak described in SYNC_WIRE_FORMAT.md, because
 * wall clocks between a laptop, a phone and VoltraMax are not comparable.
 */
export interface FieldOp {
  /** Field name. Dotted paths address nested slots inside a `json` field. */
  f: string;
  /** The new value. */
  v: FieldValue;
  /**
   * True when this operation deletes the field. The value is still present so
   * that a peer which has never seen the field can converge on "absent"
   * without needing a separate mechanism.
   */
  d: boolean;
  /** Local wall clock, epoch millis. Advisory only. */
  ts: number;
}

/**
 * One durable mutation. The engine appends these to the outbox, flushes them
 * to Firestore and never rewrites them. Heads can always be rebuilt by folding
 * the log, which is what makes the system resilient to a corrupted head.
 */
export interface SyncOp {
  /** Wire protocol version of the record itself. */
  v: number;
  /** Monotonic per-device sequence number, starting at 1. */
  seq: number;
  /** Stable device identifier. 24 lowercase hex characters. */
  dev: string;
  /** Which root the document lives under. */
  scope: SyncScope;
  /** Document identifier, unique within the scope. */
  doc: SyncId;
  /** Document kind. Only the first operation for a document is authoritative. */
  kind: DocumentKind;
  /** Fields touched by this operation. */
  ops: FieldOp[];
  /** Epoch millis at which the device produced the operation. */
  ts: number;
  /**
   * Idempotency key. `${scope}/${doc}/${seq}/${dev}` percent-encoded into a
   * Firestore-safe id. A retried flush writes the same id, so Firestore's
   * create-if-absent semantics make retries free of duplicates.
   */
  opId: string;
  /**
   * Set when the operation deletes the whole document. A document deletion is
   * an operation rather than a hard Firestore delete so that it can propagate
   * to offline devices.
   */
  tomb?: boolean;
}

/**
 * Per-field merge metadata kept inside a head document. Required for
 * last-writer-wins to be deterministic across devices.
 */
export interface FieldClock {
  /** Device that wrote the current value. */
  dev: string;
  /** Sequence number of that device when it wrote the value. */
  seq: number;
  /** Wall clock of that device when it wrote the value. */
  ts: number;
}

/**
 * The merged document head. This is a derived cache: it can always be
 * recomputed from the operation log, and a peer that disagrees about a head
 * can rebuild it. Nothing in the system treats the head as authoritative.
 */
export interface DocHead {
  /** Document id, unique within the scope. */
  id: SyncId;
  /** Physical location. */
  scope: SyncScope;
  /** Document kind. */
  kind: DocumentKind;
  /** Merged field values. Field name -> value. */
  fields: Record<string, FieldValue>;
  /** Field name -> clock of the write that produced the value. */
  clocks: Record<string, FieldClock>;
  /** Highest sequence observed from any device. Merge watermark. */
  rev: number;
  /** Highest wall clock observed from any device. Advisory. */
  revTs: number;
  /** True when a tombstone has won for this document. */
  deleted: boolean;
  /** Epoch millis of the tombstone. Null while the document is live. */
  deletedAt: number | null;
  /** Device that created the document. */
  createdBy: string;
  /** Approximate size of the encoded operation log in bytes. */
  bytes: number;
}

/**
 * A document as seen by the UI: the head plus local-only decorations that are
 * never synced (dirty flag, pending op count, local lock state).
 */
export interface LocalDoc {
  head: DocHead;
  /** Operations produced locally that have not been acknowledged by Firestore. */
  pending: number;
  /** True when the local copy differs from the last acknowledged remote copy. */
  dirty: boolean;
  /** Set when a merge produced a result the user must review. */
  conflict: ConflictReport | null;
  /** Wall clock of the last local edit. */
  editedAt: number;
}

/** One unresolved divergence discovered during a three-way text merge. */
export interface ConflictRegion {
  /** Zero based index into the merged string where the divergence starts. */
  offset: number;
  /** Local text that the merge could not reconcile. */
  local: string;
  /** Remote text that the merge could not reconcile. */
  remote: string;
  /** Human readable explanation, used verbatim in the UI. */
  reason: string;
}

/**
 * The honest result of merging. When `regions` is non-empty the document is
 * in the `conflict` sync state and the UI must offer a resolution action.
 * We never silently discard one side of a divergent edit.
 */
export interface ConflictReport {
  /** Document id the conflict belongs to. */
  doc: SyncId;
  /** Field name. */
  field: string;
  /** The merged value that is being displayed. Divergent runs are wrapped. */
  merged: string;
  /** Every divergence we could not reconcile automatically. */
  regions: ConflictRegion[];
  /** Epoch millis. */
  detectedAt: number;
}

/** Merge result for one field. */
export interface FieldMergeResult {
  field: string;
  value: FieldValue;
  clock: FieldClock;
  conflict: ConflictReport | null;
}

/** Result of merging a batch of incoming operations into a head. */
export interface HeadMergeResult {
  head: DocHead;
  /** Fields that changed as a result of this merge. */
  changed: string[];
  /** Fields that merged cleanly into a new combined value. */
  merged: string[];
  /** Divergences that require human review. */
  conflicts: ConflictReport[];
}

/**
 * The sync state machine. Exactly one of these is active at a time and it is
 * reported verbatim to the UI. There is no "probably syncing" — the badge in
 * the toolbar is driven by this enum.
 */
export type SyncStatus =
  /** Engine constructed, nothing to do. */
  | 'idle'
  /** A push and/or pull is in flight. */
  | 'syncing'
  /** No usable network. Operations are queued locally. */
  | 'offline'
  /** The last attempt failed and will be retried with backoff. */
  | 'error'
  /** At least one document needs a human to resolve a divergence. */
  | 'conflict'
  /** Everything is pushed and the local view matches the server view. */
  | 'upToDate';

/** Full status payload handed to change listeners. */
export interface SyncStatusSnapshot {
  status: SyncStatus;
  /** Operations waiting in the outbox across all documents. */
  pendingOps: number;
  /** Operations currently in flight. */
  inFlightOps: number;
  /** Documents held locally. */
  localDocs: number;
  /** Open conflicts across all documents. */
  conflicts: number;
  /** Epoch millis of the last successful round trip, or null. */
  lastSyncedAt: number | null;
  /** Milliseconds until the next scheduled retry, or null when none. */
  nextRetryInMs: number | null;
  /** Human readable detail. Never contains a stack trace. */
  detail: string;
  /** True when the browser reports no connectivity. */
  browserOnline: boolean;
}

/** A document write request handed to the engine by an app. */
export interface LocalWrite {
  scope: SyncScope;
  doc: SyncId;
  kind: DocumentKind;
  /** Fields to assign. Unlisted fields are untouched. */
  set?: Record<string, FieldValue>;
  /** Fields to remove. Applied after `set`. */
  unset?: string[];
  /** Marks the document as a hard delete. */
  delete?: boolean;
}

/**
 * Coarse-grained per-document channel names. Change listeners subscribe with
 * one of these rather than with a raw document id so a suite app can watch
 * every write document at once.
 */
export type SyncChannel =
  | 'documents'
  | 'status'
  | 'presence'
  | 'conflicts'
  | 'attachments'
  | 'devices'
  | '*';

/** Listener signature for change subscriptions. */
export type SyncListener = (payload: unknown) => void;

/** Unsubscribe handle returned by every subscribe call. */
export type Unsubscribe = () => void;

/** A device record in the account's device registry. */
export interface DeviceRecord {
  /** 24 lowercase hex characters. Stable for the lifetime of the install. */
  id: string;
  /** Human readable name, e.g. "Ridwa's VoltraMax". */
  label: string;
  /** Which client produced the record. */
  platform: 'web' | 'voltramax' | 'voltraplay' | 'unknown';
  /** Wire protocol version the device speaks. */
  protocol: number;
  /** Epoch millis of registration. */
  createdAt: number;
  /** Epoch millis of the most recent successful sync. */
  lastSeenAt: number;
  /** Highest local sequence ever produced by this device. */
  lastSeq: number;
}

/** One connected collaborator, derived from presence heartbeats. */
export interface PresenceRecord {
  /** Firestore document id of the heartbeat. */
  id: string;
  /** Device that sent the heartbeat. */
  deviceId: string;
  /** Authenticated user id. */
  uid: string;
  /** Display name, may be null when the user has no profile yet. */
  displayName: string | null;
  /** Document the user currently has open, or null for the account view. */
  docId: SyncId | null;
  /** Scope of `docId`. */
  scope: SyncScope | null;
  /** What the user is doing. */
  activity: 'viewing' | 'editing' | 'idle';
  /** Where in the document the caret is, as a field name plus offset. */
  caretField: string | null;
  caretOffset: number;
  /** Epoch millis the heartbeat was written. */
  updatedAt: number;
  /** True when the device reports no network. */
  offline: boolean;
}

/** A queued chunk of an attachment upload. */
export interface AttachmentChunk {
  index: number;
  /** Byte offset of the first byte in this chunk. */
  offset: number;
  size: number;
  uploaded: boolean;
}

/** Metadata for an attachment. The bytes live in Firebase Storage. */
export interface AttachmentRecord {
  id: SyncId;
  /** Document the attachment belongs to. */
  doc: SyncId;
  scope: SyncScope;
  fileName: string;
  mimeType: string;
  /** Total size in bytes. */
  size: number;
  /** SHA-256 of the whole file, lowercase hex. */
  sha256: string;
  /** Chunk size actually used for this upload. */
  chunkSize: number;
  /** Number of chunks. */
  chunkCount: number;
  /** Chunks confirmed present. Used to resume an interrupted upload. */
  uploadedChunks: number[];
  /** Firebase Storage object path once the upload completes. */
  storagePath: string | null;
  /** Resumable session id, or null when the upload is complete. */
  uploadId: string | null;
  /** State machine for the upload. */
  state: 'pending' | 'uploading' | 'paused' | 'complete' | 'error';
  /** Byte count already committed. */
  bytesUploaded: number;
  /** Epoch millis. */
  createdAt: number;
  updatedAt: number;
  /** Populated when state === 'error'. */
  error: string | null;
}

/** A snapshot version of a document. */
export interface VersionRecord {
  id: SyncId;
  scope: SyncScope;
  doc: SyncId;
  /** Epoch millis the snapshot was taken. */
  takenAt: number;
  /** Device that took it. */
  deviceId: string;
  /** Authenticated user that took it. */
  uid: string;
  /** Why it was taken: 'manual' or 'auto'. */
  reason: 'manual' | 'auto';
  /** Size of the encoded field map in bytes. */
  bytes: number;
  /** Full field map at that point in time. */
  fields: Record<string, FieldValue>;
  /** Word count for write documents, null otherwise. */
  wordCount: number | null;
}

/** Configuration for the engine. */
export interface SyncEngineConfig {
  /** Firestore instance. */
  firestore: unknown;
  /** Firebase Storage instance, used by the attachment uploader. */
  storage: unknown;
  /** Authenticated user id, or null when signed out. */
  uid: string | null;
  /** Email of the signed in user, for presence display only. */
  email: string | null;
  /** Platform tag written into the device registry. */
  platform: DeviceRecord['platform'];
  /** Human readable device label. */
  deviceLabel: string;
  /** Override the device id. Tests only. */
  deviceId?: string;
  /** Push batch size in operations. */
  pushBatchSize?: number;
  /** Pull page size in operations. */
  pullPageSize?: number;
  /** Base backoff delay in milliseconds. */
  backoffBaseMs?: number;
  /** Maximum backoff delay in milliseconds. */
  backoffMaxMs?: number;
  /** Idle poll interval in milliseconds when there is nothing to push. */
  pollIntervalMs?: number;
  /** Disable all network access. Used by the offline toggle in the UI. */
  forceOffline?: boolean;
}

/** Result of a single flush attempt. */
export interface PushResult {
  /** Operations written to Firestore. */
  pushed: number;
  /** Operations that failed and remain queued. */
  failed: number;
  /** Milliseconds the attempt took. */
  elapsedMs: number;
  /** Present when the attempt failed. */
  error: string | null;
  /** True when Firestore rejected us for permission reasons. */
  permissionDenied: boolean;
}

/** Result of a single pull. */
export interface PullResult {
  /** Operations read from Firestore. */
  pulled: number;
  /** Operations that were already applied locally. */
  skipped: number;
  /** New head versions discovered. */
  headsChanged: number;
  elapsedMs: number;
  error: string | null;
  /** Firestore's `readTime`, epoch millis. */
  readTime: number | null;
}

/** Progress payload pushed to `documents` listeners. */
export interface DocumentsChange {
  /** Full document set after the change. */
  docs: LocalDoc[];
  /** Document ids that changed in this tick. */
  changed: string[];
  reason: 'local' | 'remote' | 'initial' | 'conflict' | 'gc';
}

/** Progress payload pushed to `conflict` listeners. */
export interface ConflictsChange {
  conflicts: Array<{ doc: SyncId; report: ConflictReport }>;
}
