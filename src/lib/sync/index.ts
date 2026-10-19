/**
 * ============================================================================
 * XAKTEIR SYNC — PUBLIC API
 * ============================================================================
 *
 * One import surface for the whole sync layer. Apps should import from here
 * rather than reaching into individual modules, so the internals can move
 * without touching product code.
 *
 * Quick start:
 *
 *   import { createSyncEngine, useSyncStatus, useSyncDocuments } from '@/lib/sync';
 *
 *   const engine = createSyncEngine({ firestore, storage, uid: user.uid, ... });
 *   await engine.start();
 *
 *   await engine.setText('user', 'note_abc', 'note', 'title', 'Hello');
 *   const status = useSyncStatus(engine);
 */

// Core types
export type {
  AttachmentRecord,
  ConflictRegion,
  ConflictReport,
  DeviceRecord,
  DocumentKind,
  DocHead,
  FieldClock,
  FieldKind,
  FieldMergeResult,
  FieldOp,
  FieldValue,
  HeadMergeResult,
  LocalDoc,
  LocalWrite,
  PresenceRecord,
  PushResult,
  PullResult,
  SyncChannel,
  SyncEngineConfig,
  SyncId,
  SyncListener,
  SyncOp,
  SyncScope,
  SyncStatus,
  SyncStatusSnapshot,
  Unsubscribe,
  VersionRecord,
} from './types';

export {
  SHARED_COLLECTIONS,
  SHARED_SUBCOLLECTIONS,
  SYNC_COLLECTIONS,
  SYNC_PROTOCOL_VERSION,
} from './types';

// Operation log
export {
  applyTextDelta,
  base64ToBytes,
  boolField,
  buildOpId,
  bytesField,
  bytesToBase64,
  compactOps,
  compressText,
  contentHash,
  decodeTextField,
  encodeTextField,
  estimateOpBytes,
  isTomb,
  isValidDeviceId,
  jsonField,
  newDeviceId,
  newSyncId,
  nullField,
  numField,
  readField,
  strField,
  tombField,
  utf8Length,
  validateOp,
  type TextDelta,
  type WireTextField,
} from './oplog';

// Merge
export {
  alignLines,
  assembleTrimmed,
  buildReport,
  canGcTombstone,
  clockWins,
  collectGarbage,
  compareClock,
  CONFLICT_CLOSE,
  CONFLICT_OPEN,
  emptyHead,
  foldOps,
  joinLines,
  laterClock,
  mergeField,
  splitLines,
  threeWayMerge,
  trimAffixes as trimTextAffixes,
  type ThreeWayInput,
  type ThreeWayResult,
} from './merge';

// Local store
export {
  DB_NAME,
  DB_VERSION,
  MemoryStore,
  openStore,
  SyncLocalStore,
  TABLES,
  isIndexedDbAvailable,
  type AttachmentRow,
  type AppliedRow,
  type HeadRow,
  type MetaRow,
  type OutboxRow,
  type SyncStore,
  type TableName,
  type TombRow,
  type VersionRow,
} from './local-store';

// Transport
export {
  backoffDelay,
  classifyError,
  DEFAULT_RETRY,
  FirestoreTransport,
  pullOps,
  sleep,
  TransportError,
  withRetry,
  type PullCursor,
  type RetryPolicy,
  type TransportFailure,
} from './transport';

// Attachments
export {
  AttachmentUploader,
  chunkPath,
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  UploadAbortedError,
  type AttachmentTransformer,
  type UploadOptions,
  type UploadOutcome,
  type UploadProgress,
} from './attachments';

// Crypto
export {
  buildLockedBody,
  DecryptionError,
  deriveKeys,
  ENVELOPE_VERSION,
  estimatePassphraseStrength,
  extractEnvelope,
  generateTransportKey,
  isCryptoAvailable,
  isWrappedPayload,
  KEY_BYTES,
  NONCE_BYTES,
  looksLikeEnvelope,
  openString,
  PBKDF2_ITERATIONS,
  PBKDF2_MIN_ITERATIONS,
  readLockedHeader,
  SALT_BYTES,
  sealString,
  TAG_BYTES,
  unwrapTransportPayload,
  wrapTransportPayload,
  type CipherAlgorithm,
  type KdfAlgorithm,
  type SealedEnvelope,
  type TransportKey,
} from './crypto';

// React bindings
export {
  STATUS_STYLE,
  SyncEngineProvider,
  useDebouncedCallback,
  useEvent,
  usePresence,
  useSyncChannel,
  useSyncDocument,
  useSyncDocuments,
  useSyncEngine,
  useSyncEngineSingleton,
  useSyncField,
  useSyncStatus,
  useSyncSubscription,
  type UseSyncEngineOptions,
} from './react';

// Convenience
export { SyncEngine } from './engine';
import { SyncEngine } from './engine';
import type { SyncEngineConfig, SyncStatusSnapshot } from './types';
import { STATUS_STYLE } from './react';

/**
 * Creates and starts an engine. Returns the instance; the caller decides when
 * to dispose it. Used by the API routes and by the app shell.
 *
 * `start()` is fire-and-forget on purpose. The engine reports readiness through
 * its status channel rather than by blocking, because a caller that awaited
 * `start()` before rendering would show a blank screen during the initial pull,
 * and the initial pull can be slow on a large account. Rendering against a
 * partially-populated local store is the correct behaviour: the user sees their
 * notes immediately and the status badge shows progress.
 *
 * The `catch` is belt and braces. `start()` already routes its own failures into
 * the status channel, so the user still sees them; without this the same failure
 * would also appear as an unhandled rejection with no explanation attached.
 */
export function createSyncEngine(config: SyncEngineConfig): SyncEngine {
  const engine = new SyncEngine(config);
  engine.start().catch((error: unknown) => {
    console.error('[sync] engine failed to start:', (error as Error).message);
  });
  return engine;
}

// ---------------------------------------------------------------------------
// Status presentation
// ---------------------------------------------------------------------------

/**
 * A short label for each status, plus what the user can actually do about it.
 *
 * `action` is null when there is nothing useful for the user to do, which is
 * the honest answer for `upToDate` and for `idle`. Showing a "Retry" button on a
 * healthy engine is noise.
 */
export const STATUS_DETAIL: Record<
  SyncStatusSnapshot['status'],
  { label: string; action: 'retry' | 'resolve' | 'signin' | null; help: string }
> = {
  idle: {
    label: 'Ready',
    action: null,
    help: 'Local changes are being saved. Nothing has been sent yet.',
  },
  syncing: {
    label: 'Syncing',
    action: null,
    help: 'Sending and receiving changes. You can keep working.',
  },
  offline: {
    label: 'Offline',
    action: null,
    help:
      'No network. Changes are queued on this device and will be sent when the ' +
      'connection returns. Nothing is lost and nothing needs your attention.',
  },
  error: {
    label: 'Sync problem',
    action: 'retry',
    help: 'The last attempt failed and will be retried automatically. Retry now if it looks stuck.',
  },
  conflict: {
    label: 'Needs review',
    action: 'resolve',
    help:
      'Two devices changed the same text in a way that could not be merged. ' +
      'Both versions are kept in the note and you choose which to keep.',
  },
  upToDate: {
    label: 'Up to date',
    action: null,
    help: 'Everything on this device is on the server and vice versa.',
  },
};

/** The one-line label for a status. */
export function statusLabel(snapshot: SyncStatusSnapshot): string {
  return STATUS_DETAIL[snapshot.status].label;
}

/**
 * A full sentence combining the label, the detail the engine produced, and
 * anything queued. This is what the sync badge renders as its tooltip.
 */
export function statusSentence(snapshot: SyncStatusSnapshot): string {
  const detail = STATUS_DETAIL[snapshot.status];
  const parts = [detail.label];
  if (snapshot.detail && snapshot.detail !== detail.label) parts.push(snapshot.detail);
  if (snapshot.pendingOps > 0) {
    parts.push(`${snapshot.pendingOps} change${snapshot.pendingOps === 1 ? '' : 's'} queued`);
  }
  if (snapshot.nextRetryInMs !== null && snapshot.nextRetryInMs > 0) {
    parts.push(`retrying in ${Math.ceil(snapshot.nextRetryInMs / 1000)}s`);
  }
  return `${parts.join(' — ')}.`;
}

/** The css-safe colour for a status, reusing the hook's palette. */
export function statusColour(snapshot: SyncStatusSnapshot): string {
  return STATUS_STYLE[snapshot.status]?.colour ?? '#a1a1aa';
}

/**
 * True when the engine is in a state where a write will not reach the server any
 * time soon. This is the only time the UI should bother telling someone "your
 * change is not on the server yet".
 */
export function isQueueing(snapshot: SyncStatusSnapshot): boolean {
  return snapshot.status === 'offline' || snapshot.status === 'error';
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * Formats a byte count for the storage panel.
 *
 * Uses 1024 rather than 1000 because this reports what IndexedDB and Firestore
 * actually hold, and both count in binary units. A storage panel that disagrees
 * with the operating system's own reporting is worse than no panel at all.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, exponent);
  return `${value >= 100 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}

/**
 * Formats an epoch-millis timestamp as a relative duration.
 *
 * Deliberately coarse. "3m ago" is enough for a sync badge and costs the reader
 * nothing; "3 minutes and 12 seconds ago" is a number nobody parses quickly.
 */
export function formatRelative(epochMs: number | null): string {
  if (!epochMs) return 'never';
  const delta = Date.now() - epochMs;
  if (delta < 1500) return 'just now';
  if (delta < 60000) return `${Math.round(delta / 1000)}s ago`;
  if (delta < 3600000) return `${Math.round(delta / 60000)}m ago`;
  if (delta < 86400000) return `${Math.round(delta / 3600000)}h ago`;
  return `${Math.round(delta / 86400000)}d ago`;
}

// ---------------------------------------------------------------------------
// Storage reporting
// ---------------------------------------------------------------------------

/** A raw row from `SyncEngine.storageReport`. */
export interface StorageReportRow {
  table: string;
  rows: number;
  bytes: number;
}

/** One row of the storage panel, plus a share of the total. */
export interface StorageRow extends StorageReportRow {
  /** Fraction of total bytes, 0 to 1. Zero when the total is zero. */
  share: number;
  /** `share` as a percentage, already rounded. */
  percent: number;
  /** A plain-language note about what this table is for. */
  purpose: string;
}

/**
 * What each local table holds, in the user's terms.
 *
 * The UI shows this verbatim. A storage panel that lists `outbox` and `applied`
 * without saying what they are is a table of abbreviations, not information.
 */
const TABLE_PURPOSE: Record<string, string> = {
  meta: 'Settings and cursors for this device.',
  outbox: 'Changes made here that have not reached the server yet.',
  applied: 'Log of changes already applied, used to ignore repeats.',
  heads: 'The current state of every document you can see.',
  tombs: 'Records of deletions, so a deleted note does not come back.',
  versions: 'Snapshots you can restore an earlier version from.',
  attachments: 'Files attached to your notes.',
};

/** Human name for a local table, falling back to the raw name. */
export function storageTableLabel(table: string): string {
  if (TABLE_PURPOSE[table] === undefined) return table;
  return `${table.charAt(0).toUpperCase()}${table.slice(1)}`;
}

/**
 * Builds the storage panel rows from a raw report, with shares and purposes.
 *
 * Rows are sorted by bytes descending so the largest consumer is at the top,
 * which is the only ordering that answers "what should I clean up".
 */
export function buildStorageRows(report: StorageReportRow[]): {
  rows: StorageRow[];
  totalBytes: number;
  totalRows: number;
} {
  const totalBytes = report.reduce((sum, row) => sum + Math.max(0, row.bytes), 0);
  const rows = report
    .map((row) => {
      const bytes = Math.max(0, row.bytes);
      const share = totalBytes > 0 ? bytes / totalBytes : 0;
      return {
        table: row.table,
        rows: Math.max(0, row.rows),
        bytes,
        share,
        percent: Math.round(share * 100),
        purpose: TABLE_PURPOSE[row.table] ?? 'No description is available for this table.',
      };
    })
    .sort((a, b) => b.bytes - a.bytes || a.table.localeCompare(b.table));
  return {
    rows,
    totalBytes,
    totalRows: rows.reduce((sum, row) => sum + row.rows, 0),
  };
}

/**
 * A sentence summarising local storage use, for the settings panel.
 *
 * `quotaBytes` comes from `navigator.storage.estimate()` where available and is
 * null when the browser does not report it. A null quota produces an explicit
 * "unknown" rather than a fabricated figure, because users act on headroom
 * numbers and a wrong one is worse than an absent one.
 */
export function describeStorage(report: StorageReportRow[], quotaBytes: number | null): string {
  const { totalBytes, totalRows } = buildStorageRows(report);
  if (totalRows === 0) {
    return 'Nothing is stored locally yet. Notes appear here once you create one.';
  }
  const size = formatBytes(totalBytes);
  if (quotaBytes === null || quotaBytes <= 0) {
    return (
      `${totalRows.toLocaleString()} local record${totalRows === 1 ? '' : 's'}, ${size}. ` +
      'The browser did not report a storage quota, so the remaining headroom is unknown.'
    );
  }
  const share = Math.round((totalBytes / quotaBytes) * 100);
  return (
    `${totalRows.toLocaleString()} local record${totalRows === 1 ? '' : 's'}, ${size} of an ` +
    `estimated ${formatBytes(quotaBytes)} allowance (${share}%).`
  );
}

/**
 * Reads the browser's storage estimate.
 *
 * Returns nulls when the Storage API is unavailable or refuses the estimate,
 * which happens in private browsing on some browsers. Callers pass the result
 * straight to {@link describeStorage}, which handles the null honestly.
 */
export async function readStorageEstimate(): Promise<{ usage: number | null; quota: number | null }> {
  const storage = (globalThis as { navigator?: Navigator }).navigator?.storage;
  if (!storage || typeof storage.estimate !== 'function') return { usage: null, quota: null };
  try {
    const estimate = await storage.estimate();
    return {
      usage: typeof estimate.usage === 'number' ? estimate.usage : null,
      quota: typeof estimate.quota === 'number' ? estimate.quota : null,
    };
  } catch {
    return { usage: null, quota: null };
  }
}
