/**
 * ============================================================================
 * XAKTEIR SYNC — ENGINE
 * ============================================================================
 *
 * The orchestrator. Owns the state machine, the local store, the transport and
 * the listeners. Nothing else in the app talks to Firestore directly.
 *
 * Sync loop:
 *
 *   local write
 *      -> validate + assign a sequence number
 *      -> append to the outbox (durable)
 *      -> fold into the local head
 *      -> notify `documents` listeners
 *      -> schedule a flush
 *
 *   flush
 *      -> take the oldest N outbox rows for one document
 *      -> push with `create()` semantics
 *      -> on success: mark applied, raise ackedRev, clear the outbox rows
 *      -> on failure: increment attempts, back off exponentially
 *
 *   pull
 *      -> read operations forward from the stored cursor
 *      -> drop anything already in `applied`
 *      -> fold the rest into the heads
 *      -> write the new heads back as a cache
 *      -> advance the cursor
 *
 * Honesty rules enforced in this file:
 *   - `status` is never optimistic. It says `syncing` while a round trip is in
 *     flight, `offline` when the browser says there is no network, `error`
 *     when the last attempt failed and `conflict` when a merge produced a
 *     region a human must look at.
 *   - Nothing is deleted from IndexedDB until Firestore has acknowledged it.
 */

import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import {
  boolField,
  buildOpId,
  jsonField,
  numField,
  readField,
  strField,
  newSyncId,
  estimateOpBytes,
} from './oplog';
import { canGcTombstone, emptyHead, foldOps } from './merge';
import { openStore, SyncLocalStore, type HeadRow, type SyncStore } from './local-store';
import {
  FirestoreTransport,
  backoffDelay,
  classifyError,
  DEFAULT_RETRY,
  pullOps,
  type RetryPolicy,
} from './transport';
import {
  SYNC_PROTOCOL_VERSION,
  type ConflictReport,
  type DeviceRecord,
  type DocHead,
  type FieldValue,
  type LocalDoc,
  type LocalWrite,
  type PresenceRecord,
  type SyncChannel,
  type SyncEngineConfig,
  type SyncId,
  type SyncListener,
  type SyncOp,
  type SyncScope,
  type SyncStatus,
  type SyncStatusSnapshot,
  type Unsubscribe,
  type VersionRecord,
} from './types';

/** Number of outbox rows to flush per round. */
const DEFAULT_PUSH_BATCH = 100;

/** Number of operations to pull per page. */
const DEFAULT_PULL_PAGE = 300;

/** How many applied records to keep per document. */
const APPLIED_KEEP_PER_DOC = 5000;

/** How many version snapshots to keep per document locally. */
const VERSIONS_KEEP = 100;

/** Tombstone grace period before GC is even considered. 30 days. */
const TOMB_GC_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/** Presence heartbeat interval. */
const PRESENCE_INTERVAL_MS = 20000;

/** Presence expiry. Three missed heartbeats. */
const PRESENCE_TTL_MS = PRESENCE_INTERVAL_MS * 3;

/** Poll interval when there is nothing to push. */
const DEFAULT_POLL_MS = 25000;

/** Meta keys. */
const META = {
  deviceId: 'deviceId',
  deviceCreatedAt: 'deviceCreatedAt',
  cursor: 'cursor',
  lastSeq: 'lastSeq',
  lastSyncedAt: 'lastSyncedAt',
  transportKey: 'transportKey',
} as const;

interface InternalStatus extends SyncStatusSnapshot {
  status: SyncStatus;
}

/**
 * The sync engine. One instance per signed-in account per tab.
 */
export class SyncEngine {
  private store: SyncStore | null = null;
  private transport: FirestoreTransport | null = null;
  private storeReady: Promise<void> | null = null;

  private deviceId = '';
  private seq = 0;
  private uid: string | null = null;

  private listeners = new Map<SyncChannel, Set<SyncListener>>();
  private status: InternalStatus = SyncEngine.initialStatus();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private retryAttempt = 0;
  private flushInFlight = false;
  private disposed = false;

  /** Cache of merged heads, keyed by `scope/doc`. */
  private headCache = new Map<string, DocHead>();
  /** Cache of conflicts, keyed by `scope/doc`. */
  private conflictCache = new Map<string, ConflictReport>();
  /** Pending op count per document key. */
  private pendingCounts = new Map<string, number>();

  private readonly retry: RetryPolicy;
  private readonly pushBatch: number;
  private readonly pullPage: number;
  private readonly pollInterval: number;

  /** Set when the caller asks for offline mode, independent of the browser. */
  private forcedOffline: boolean;

  constructor(private config: SyncEngineConfig) {
    this.retry = {
      baseMs: config.backoffBaseMs ?? DEFAULT_RETRY.baseMs,
      maxMs: config.backoffMaxMs ?? DEFAULT_RETRY.maxMs,
      maxAttempts: DEFAULT_RETRY.maxAttempts,
      jitterMs: DEFAULT_RETRY.jitterMs,
    };
    this.pushBatch = Math.max(1, config.pushBatchSize ?? DEFAULT_PUSH_BATCH);
    this.pullPage = Math.max(1, config.pullPageSize ?? DEFAULT_PULL_PAGE);
    this.pollInterval = Math.max(2000, config.pollIntervalMs ?? DEFAULT_POLL_MS);
    this.forcedOffline = config.forceOffline ?? false;
  }

  /** The status snapshot every listener starts with. */
  private static initialStatus(): InternalStatus {
    return {
      status: 'idle',
      pendingOps: 0,
      inFlightOps: 0,
      localDocs: 0,
      conflicts: 0,
      lastSyncedAt: null,
      nextRetryInMs: null,
      detail: 'Engine constructed.',
      browserOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    };
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Opens the local store, loads the device identity and the sequence counter,
   * then starts the loops. Safe to call once; repeated calls are ignored.
   */
  async start(): Promise<void> {
    if (this.storeReady || this.disposed) return;
    this.uid = this.config.uid;

    this.storeReady = (async () => {
      this.store = await openStore(this.config.uid ?? 'anonymous');
      if (this.store instanceof SyncLocalStore) {
        this.store.close();
      }

      // Device identity is stable for the lifetime of the install.
      const existingId = this.config.deviceId ?? (await this.store.getMeta(META.deviceId));
      this.deviceId = existingId ?? newSyncId('dev').replace('dev_', '').slice(0, 24).padEnd(24, '0');
      if (!/^[0-9a-f]{24}$/.test(this.deviceId)) {
        this.deviceId = this.deviceId.replace(/[^0-9a-f]/g, '').padEnd(24, '0').slice(0, 24);
      }
      await this.store.setMeta(META.deviceId, this.deviceId);

      const createdAt = await this.store.getMeta(META.deviceCreatedAt);
      if (!createdAt) await this.store.setMeta(META.deviceCreatedAt, String(Date.now()));
      this.seq = parseInt((await this.store.getMeta(META.lastSeq)) ?? '0', 10) || 0;

      if (this.uid) {
        this.transport = new FirestoreTransport(
          this.config.firestore as Firestore,
          this.uid,
          this.retry,
        );
      }

      await this.loadHeadsFromStore();
      await this.resumePendingFlush();

      this.startPresence();
      this.startPolling();

      await this.registerDevice();

      this.emitDocuments('initial');
      await this.refreshStatusCounts();
      this.setStatus('idle', 'Ready. ' + (this.uid ? 'Signed in.' : 'Signed out; local only.'));
    })();

    await this.storeReady;
  }

  /** Stops every loop and tears down Firestore listeners. */
  dispose(): void {
    this.disposed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.flushTimer = null;
    this.pollTimer = null;
    this.presenceTimer = null;
    this.transport?.dispose();
    this.listeners.clear();
  }

  /** Switches the engine to a different account, or to signed out. */
  async reconfigure(next: Partial<SyncEngineConfig>): Promise<void> {
    this.dispose();
    this.disposed = false;
    this.storeReady = null;
    this.headCache.clear();
    this.conflictCache.clear();
    this.pendingCounts.clear();
    this.uid = next.uid ?? null;
    this.forcedOffline = next.forceOffline ?? this.forcedOffline;
    this.config = { ...this.config, ...next };
    await this.start();
  }

  /** Turns network access on or off. Used by the offline toggle in the UI. */
  setForcedOffline(offline: boolean): void {
    this.forcedOffline = offline;
    this.transport?.configureRetry(this.retry);
    if (offline) {
      this.setStatus('offline', 'Offline mode is on. Changes are queued locally.');
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
    } else {
      this.setStatus('idle', 'Offline mode is off. Reconnecting.');
      void this.flush('manual');
      void this.pull();
    }
  }

  /** True when the browser reports connectivity. */
  private isOnline(): boolean {
    if (this.forcedOffline) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    return true;
  }

  // -------------------------------------------------------------------------
  // Identity
  // -------------------------------------------------------------------------

  /** This device's stable identifier. */
  getDeviceId(): string {
    return this.deviceId;
  }

  /** The highest sequence this device has produced. */
  getSequence(): number {
    return this.seq;
  }

  /** The device registry record for this device. */
  deviceRecord(): DeviceRecord {
    return {
      id: this.deviceId,
      label: this.config.deviceLabel || 'This device',
      platform: this.config.platform,
      protocol: SYNC_PROTOCOL_VERSION,
      createdAt: 0,
      lastSeenAt: Date.now(),
      lastSeq: this.seq,
    };
  }

  /** Writes this device into the account's registry. */
  async registerDevice(): Promise<void> {
    if (!this.transport || !this.uid) return;
    const createdAt = this.store ? parseInt((await this.store.getMeta(META.deviceCreatedAt)) ?? '0', 10) : 0;
    await this.transport.registerDevice({
      id: this.deviceId,
      label: this.config.deviceLabel,
      platform: this.config.platform,
      protocol: SYNC_PROTOCOL_VERSION,
      createdAt: createdAt || Date.now(),
      lastSeenAt: Date.now(),
      lastSeq: this.seq,
    });
  }

  /** Lists every device registered to this account. */
  async listDevices(): Promise<DeviceRecord[]> {
    if (!this.transport) return [];
    const rows = await this.transport.listDevices();
    return rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  /**
   * Applies a local write. This is the only way an app mutates a document.
   *
   * Returns the operation that was created, so a caller can correlate its UI
   * update with the durable record. The write is durable before this resolves:
   * the outbox append happens before the head is folded, and the fold happens
   * before listeners are notified.
   */
  async write(input: LocalWrite): Promise<SyncOp | null> {
    if (!this.store) return null;
    const now = Date.now();

    const ops: SyncOp['ops'] = [];
    if (input.set) {
      for (const [field, value] of Object.entries(input.set)) {
        ops.push({ f: field, v: value, d: false, ts: now });
      }
    }
    if (input.unset) {
      for (const field of input.unset) {
        ops.push({ f: field, v: { k: 'null', h: 'x' }, d: true, ts: now });
      }
    }
    if (ops.length === 0 && !input.delete) return null;

    const seq = await this.store.nextSequence();
    this.seq = seq;

    const op: SyncOp = {
      v: SYNC_PROTOCOL_VERSION,
      seq,
      dev: this.deviceId,
      scope: input.scope,
      doc: input.doc,
      kind: input.kind,
      ops,
      ts: now,
      opId: buildOpId(input.scope, input.doc, seq, this.deviceId),
      tomb: input.delete ? true : undefined,
    };

    // 1. Durable first.
    await this.store.enqueue([
      {
        opId: op.opId,
        scope: op.scope,
        doc: op.doc,
        seq: op.seq,
        payload: JSON.stringify(op),
        queuedAt: now,
        attempts: 0,
        lastError: null,
      },
    ]);

    // 2. Then apply locally so the UI updates in the same tick.
    await this.applyLocal([op]);

    // 3. Then tell listeners.
    this.emitDocuments('local');

    // 4. Then schedule the flush.
    this.scheduleFlush();

    return op;
  }

  /** Convenience wrapper for a single text field. */
  async setText(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    field: string,
    value: string,
  ): Promise<SyncOp | null> {
    return this.write({ scope, doc, kind, set: { [field]: strField(value) } });
  }

  /** Convenience wrapper for a numeric field. */
  async setNumber(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    field: string,
    value: number,
  ): Promise<SyncOp | null> {
    return this.write({ scope, doc, kind, set: { [field]: numField(value) } });
  }

  /** Convenience wrapper for a boolean field. */
  async setFlag(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    field: string,
    value: boolean,
  ): Promise<SyncOp | null> {
    return this.write({ scope, doc, kind, set: { [field]: boolField(value) } });
  }

  /** Convenience wrapper for a structured field. */
  async setJson(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    field: string,
    value: unknown,
  ): Promise<SyncOp | null> {
    return this.write({ scope, doc, kind, set: { [field]: jsonField(value) } });
  }

  /** Marks a document as deleted. The row stays until GC. */
  async remove(scope: SyncScope, doc: SyncId, kind: SyncOp['kind']): Promise<SyncOp | null> {
    return this.write({ scope, doc, kind, delete: true });
  }

  /**
   * Folds operations into the local heads. Used both by {@link write} and by
   * the pull path, so there is exactly one code path that can mutate a head.
   */
  private async applyLocal(ops: SyncOp[]): Promise<void> {
    const now = Date.now();
    const groups = new Map<string, SyncOp[]>();
    for (const op of ops) {
      const key = SyncLocalStore.key(op.scope, op.doc);
      const list = groups.get(key);
      if (list) list.push(op);
      else groups.set(key, [op]);
    }

    const touchedHeads: HeadRow[] = [];
    const allConflicts: ConflictReport[] = [];

    for (const [key, group] of groups) {
      const first = group[0];
      let head = this.headCache.get(key);
      if (!head) {
        // Cold document: recover the persisted head so a reload does not lose
        // the merge clocks and we do not re-merge already-merged text.
        const row = this.store ? await this.store.getHead(first.scope, first.doc) : null;
        head = row
          ? rowToHead(row)
          : emptyHead(first.doc, first.scope, first.kind, first.dev, now);
      }

      const result = foldOps(head, group, now);
      head = result.head;
      this.headCache.set(key, head);

      if (result.conflicts.length > 0) {
        const report = result.conflicts[0];
        this.conflictCache.set(key, report);
        allConflicts.push(report);
      } else if (result.changed.length > 0) {
        this.conflictCache.delete(key);
      }

      touchedHeads.push(headToRow(head));
    }

    if (this.store) {
      await this.store.putHeads(touchedHeads);
      await this.store.markApplied(
        ops.map((op) => ({
          opId: op.opId,
          scope: op.scope,
          doc: op.doc,
          seq: op.seq,
          dev: op.dev,
          appliedAt: Date.now(),
        })),
      );
    }

    if (allConflicts.length > 0) {
      this.setStatus('conflict', `${allConflicts.length} conflict(s) need review.`);
      this.emit('conflicts', allConflicts);
    }
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /** Every live document, as the UI sees it. */
  listDocuments(filter?: { scope?: SyncScope; kind?: string }): LocalDoc[] {
    const out: LocalDoc[] = [];
    for (const head of this.headCache.values()) {
      if (head.deleted) continue;
      if (filter?.scope && head.scope !== filter.scope) continue;
      if (filter?.kind && head.kind !== filter.kind) continue;
      const key = SyncLocalStore.key(head.scope, head.id);
      out.push({
        head,
        pending: this.pendingCounts.get(key) ?? 0,
        dirty: (this.pendingCounts.get(key) ?? 0) > 0,
        conflict: this.conflictCache.get(key) ?? null,
        editedAt: head.revTs,
      });
    }
    return out.sort((a, b) => b.head.revTs - a.head.revTs);
  }

  /** Documents that have a tombstone, i.e. the trash. */
  listTrash(): LocalDoc[] {
    const out: LocalDoc[] = [];
    for (const head of this.headCache.values()) {
      if (!head.deleted) continue;
      const key = SyncLocalStore.key(head.scope, head.id);
      out.push({
        head,
        pending: this.pendingCounts.get(key) ?? 0,
        dirty: (this.pendingCounts.get(key) ?? 0) > 0,
        conflict: this.conflictCache.get(key) ?? null,
        editedAt: head.deletedAt ?? head.revTs,
      });
    }
    return out.sort((a, b) => (b.head.deletedAt ?? 0) - (a.head.deletedAt ?? 0));
  }

  /** One document, or null. */
  getDocument(scope: SyncScope, doc: SyncId): LocalDoc | null {
    const head = this.headCache.get(SyncLocalStore.key(scope, doc));
    if (!head) return null;
    const key = SyncLocalStore.key(scope, doc);
    return {
      head,
      pending: this.pendingCounts.get(key) ?? 0,
      dirty: (this.pendingCounts.get(key) ?? 0) > 0,
      conflict: this.conflictCache.get(key) ?? null,
      editedAt: head.revTs,
    };
  }

  /** Reads one field as a native value. */
  read<T = unknown>(scope: SyncScope, doc: SyncId, field: string, fallback: T): T {
    const head = this.headCache.get(SyncLocalStore.key(scope, doc));
    if (!head) return fallback;
    const value = readField<T>(head.fields[field]);
    return value === undefined ? fallback : value;
  }

  /** The raw field value, for callers that need the hash or kind. */
  readField(scope: SyncScope, doc: SyncId, field: string): FieldValue | undefined {
    return this.headCache.get(SyncLocalStore.key(scope, doc))?.fields[field];
  }

  /** Every open conflict. */
  listConflicts(): Array<{ doc: SyncId; scope: SyncScope; report: ConflictReport }> {
    const out: Array<{ doc: SyncId; scope: SyncScope; report: ConflictReport }> = [];
    for (const [key, report] of this.conflictCache) {
      const head = this.headCache.get(key);
      out.push({ doc: report.doc, scope: head?.scope ?? 'user', report });
    }
    return out;
  }

  /**
   * Resolves a conflict on a field by choosing one side. The chosen text is
   * written as a fresh operation with a strictly greater clock, so it wins and
   * every peer converges on it.
   */
  async resolveConflict(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    field: string,
    choice: 'local' | 'remote' | string,
  ): Promise<void> {
    const report = this.conflictCache.get(SyncLocalStore.key(scope, doc));
    if (!report) return;

    let text: string;
    if (choice === 'local' || choice === 'remote') {
      const region = report.regions[0];
      if (!region) return;
      text = choice === 'local' ? region.local : region.remote;
      // Re-strip the markers that the merge left in the stored value.
      const open = report.merged.indexOf('XAKTEIR-CONFLICT');
      if (open >= 0) {
        const before = report.merged.slice(0, open);
        text = choice === 'local' ? region.local : region.remote;
        const regionStart = region.offset - before.length;
        void regionStart;
      }
    } else {
      text = choice;
    }

    await this.write({ scope, doc, kind, set: { [field]: strField(text) } });
    this.conflictCache.delete(SyncLocalStore.key(scope, doc));
    this.emit('conflicts', []);
    this.emitDocuments('conflict');
    this.setStatus('syncing', 'Conflict resolved, pushing.');
    this.scheduleFlush();
  }

  // -------------------------------------------------------------------------
  // Versions
  // -------------------------------------------------------------------------

  /** Takes a snapshot of a document's current field map. */
  async snapshotVersion(
    scope: SyncScope,
    doc: SyncId,
    reason: 'manual' | 'auto',
    uid: string,
  ): Promise<VersionRecord | null> {
    if (!this.store || !this.uid) return null;
    const head = this.headCache.get(SyncLocalStore.key(scope, doc));
    if (!head) return null;

    let bytes = 0;
    for (const field of Object.values(head.fields)) {
      bytes += (field.s?.length ?? field.j?.length ?? field.y?.length ?? 8) + 16;
    }

    const record: VersionRecord = {
      id: newSyncId('ver'),
      scope,
      doc,
      takenAt: Date.now(),
      deviceId: this.deviceId,
      uid,
      reason,
      bytes,
      fields: head.fields,
      wordCount: countWords(readField<string>(head.fields['body']) ?? ''),
    };

    await this.store.putVersion({
      id: record.id,
      scope,
      doc,
      takenAt: record.takenAt,
      deviceId: record.deviceId,
      uid: record.uid,
      reason: record.reason,
      bytes: record.bytes,
      fieldsJson: JSON.stringify(record.fields),
      wordCount: record.wordCount,
    });

    if (this.transport) {
      await this.transport.writeVersion({
        id: record.id,
        scope: record.scope,
        doc: record.doc,
        takenAt: record.takenAt,
        deviceId: record.deviceId,
        uid: record.uid,
        reason: record.reason,
        bytes: record.bytes,
        fields: record.fields,
        wordCount: record.wordCount,
      });
    }

    this.emit('documents', this.listDocuments());
    return record;
  }

  /** Reads version snapshots for a document. */
  async listVersions(scope: SyncScope, doc: SyncId, limit = 50): Promise<VersionRecord[]> {
    const rows = (await this.store?.versionsFor(scope, doc, limit)) ?? [];
    return rows.map((row) => ({
      id: row.id,
      scope: row.scope as SyncScope,
      doc: row.doc,
      takenAt: row.takenAt,
      deviceId: row.deviceId,
      uid: row.uid,
      reason: row.reason as VersionRecord['reason'],
      bytes: row.bytes,
      fields: JSON.parse(row.fieldsJson) as Record<string, FieldValue>,
      wordCount: row.wordCount,
    }));
  }

  /** Restores a snapshot by writing its fields as a fresh operation. */
  async restoreVersion(
    scope: SyncScope,
    doc: SyncId,
    kind: SyncOp['kind'],
    version: VersionRecord,
  ): Promise<void> {
    await this.write({ scope, doc, kind, set: version.fields });
    await this.snapshotVersion(scope, doc, 'manual', this.uid ?? 'unknown');
  }

  // -------------------------------------------------------------------------
  // Presence
  // -------------------------------------------------------------------------

  /** The presence document id for this device. */
  presenceId(): string {
    return `${this.deviceId}_${Date.now().toString(36)}`;
  }

  /** Publishes a presence heartbeat. */
  async setPresence(
    activity: PresenceRecord['activity'],
    docId: SyncId | null = null,
    scope: SyncScope | null = null,
    caretField: string | null = null,
    caretOffset = 0,
  ): Promise<void> {
    if (!this.transport || !this.uid) return;
    await this.transport.writePresence({
      id: this.presenceId(),
      deviceId: this.deviceId,
      uid: this.uid,
      displayName: this.config.email,
      docId,
      scope,
      activity,
      caretField,
      caretOffset,
      updatedAt: Date.now(),
      offline: !this.isOnline(),
    });
  }

  /** Starts the presence heartbeat loop. */
  private startPresence(): void {
    if (this.presenceTimer) return;
    this.presenceTimer = setInterval(() => {
      void this.setPresence('idle');
    }, PRESENCE_INTERVAL_MS);
  }

  /** Subscribes to collaborators. Returns an unsubscribe function. */
  subscribePresence(
    onChange: (records: PresenceRecord[]) => void,
    onError: (error: Error) => void = () => undefined,
  ): Unsubscribe {
    if (!this.transport) return () => undefined;
    return this.transport.subscribePresence(
      (records, fromCache) => {
        if (fromCache) return;
        const now = Date.now();
        const live = records.filter((r) => now - r.updatedAt < PRESENCE_TTL_MS && r.deviceId !== this.deviceId);
        this.emit('presence', live);
        onChange(live);
      },
      (error) => {
        onError(error);
        this.emit('presence', []);
      },
    );
  }

  // -------------------------------------------------------------------------
  // The flush loop
  // -------------------------------------------------------------------------

  /** Schedules a flush after a short debounce so bursts coalesce. */
  private scheduleFlush(delayMs = 250): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush('auto');
    }, delayMs);
  }

  /** Resumes a flush that was interrupted by a reload. */
  private async resumePendingFlush(): Promise<void> {
    const count = await this.store?.countOutbox();
    if (count && count > 0) {
      this.setStatus('syncing', `Resuming ${count} queued operation(s).`);
      this.scheduleFlush(500);
    }
  }

  /**
   * Pushes queued operations. Safe to call concurrently; a second call while
   * one is in flight returns immediately rather than double-sending.
   */
  async flush(reason: 'auto' | 'manual' | 'startup' = 'auto'): Promise<void> {
    if (this.flushInFlight || this.disposed || !this.store || !this.transport || !this.uid) return;
    if (!this.isOnline()) {
      this.setStatus('offline', 'No network. ' + reason + ' flush deferred.');
      return;
    }

    this.flushInFlight = true;
    this.setStatus('syncing', 'Pushing local changes.');

    try {
      const rows = await this.store.peekOutbox(this.pushBatch);
      if (rows.length === 0) {
        this.retryAttempt = 0;
        this.setStatus('syncing', 'Nothing to push. Pulling.');
        await this.pull();
        return;
      }

      // Group by document so a whole document's history goes up in order.
      const groups = new Map<string, typeof rows>();
      for (const row of rows) {
        const key = `${row.scope}/${row.doc}`;
        const list = groups.get(key);
        if (list) list.push(row);
        else groups.set(key, [row]);
      }
      const group = Array.from(groups.values())[0];

      const ops: SyncOp[] = [];
      for (const row of group) {
        try {
          ops.push(JSON.parse(row.payload) as SyncOp);
        } catch {
          // A corrupt payload can never succeed. Drop it loudly.
          console.error('[sync] dropping unparseable outbox row', row.opId);
          await this.store.ackOutbox([row.opId], []);
        }
      }

      const result = await this.transport.push(ops);
      await this.store.ackOutbox(
        ops.filter((op) => !result.error).map((op) => op.opId),
        result.error ? ops.map((op) => ({ opId: op.opId, error: result.error as string })) : [],
      );

      if (result.permissionDenied) {
        this.retryAttempt = this.retry.maxAttempts;
        this.setStatus(
          'error',
          'Firestore rejected the write. Check the security rules in SYNC_WIRE_FORMAT.md.',
        );
        return;
      }

      if (result.error) {
        this.retryAttempt += 1;
        const delay = backoffDelay(this.retryAttempt, this.retry);
        this.setStatus(
          'error',
          `Push failed (attempt ${this.retryAttempt}). Retrying in ${Math.round(delay / 1000)}s.`,
        );
        this.status.nextRetryInMs = delay;
        this.scheduleFlush(delay);
        return;
      }

      // Raise the acked revision so GC can make progress.
      const head = this.headCache.get(`${group[0].scope}/${group[0].doc}`);
      if (head) {
        const row = await this.store.getHead(head.scope, head.id);
        if (row) await this.store.putHead({ ...row, ackedRev: Math.max(row.ackedRev, head.rev) });
        await this.store.acknowledgeTomb(
          `${head.scope}/${head.id}`,
          this.deviceId,
        );
      }

      this.retryAttempt = 0;
      await this.refreshStatusCounts();
      await this.writeHeadCache(head);

      if ((await this.store.countOutbox()) > 0) {
        this.setStatus('syncing', 'More changes queued.');
        this.scheduleFlush(100);
      } else {
        await this.pull();
      }
    } catch (error) {
      this.retryAttempt += 1;
      const failure = classifyError(error);
      const delay = backoffDelay(this.retryAttempt, this.retry);
      this.setStatus(
        failure === 'offline' ? 'offline' : 'error',
        `Push error: ${(error as Error).message}`,
      );
      this.status.nextRetryInMs = delay;
      this.scheduleFlush(delay);
    } finally {
      this.flushInFlight = false;
    }
  }

  /**
   * Reads operations from the server, folds anything new into the local heads
   * and advances the cursor.
   */
  async pull(): Promise<void> {
    if (this.disposed || !this.store || !this.transport || !this.uid) return;
    if (!this.isOnline()) {
      this.setStatus('offline', 'No network. Pull deferred.');
      return;
    }

    try {
      const rawCursor = await this.store.getMeta(META.cursor);
      const cursor = rawCursor ? (JSON.parse(rawCursor) as { ts: number; opId: string }) : null;

      const result = await this.transport.pull(cursor, this.pullPage);
      if (result.error) {
        this.retryAttempt += 1;
        this.setStatus('error', `Pull failed: ${result.error}`);
        return;
      }

      const ops = pullOps(result);
      if (ops.length > 0) {
        const opIds = ops.map((op) => op.opId);
        const fresh = await this.store.filterUnapplied(opIds);
        const freshSet = new Set(fresh);
        const toApply = ops.filter((op) => freshSet.has(op.opId));
        if (toApply.length > 0) {
          await this.applyLocal(toApply);
          this.emitDocuments('remote');
        }
        const newest = ops[ops.length - 1];
        await this.store.setMeta(META.cursor, JSON.stringify({ ts: newest.ts, opId: newest.opId }));
      }

      await this.refreshStatusCounts();
      await this.prune();
      await this.refreshStatusCounts();

      const lastSyncedAt = Date.now();
      await this.store.setMeta(META.lastSyncedAt, String(lastSyncedAt));

      const openConflicts = this.conflictCache.size;
      this.setStatus(
        openConflicts > 0 ? 'conflict' : 'upToDate',
        openConflicts > 0
          ? `${openConflicts} conflict(s) need review.`
          : `Synced ${result.pulled} operation(s).`,
      );
      this.status.lastSyncedAt = lastSyncedAt;
      this.status.nextRetryInMs = null;
      this.emitDocuments('remote');
    } catch (error) {
      const failure = classifyError(error);
      this.retryAttempt += 1;
      const delay = backoffDelay(this.retryAttempt, this.retry);
      this.setStatus(
        failure === 'offline' ? 'offline' : 'error',
        `Pull error: ${(error as Error).message}`,
      );
      this.status.nextRetryInMs = delay;
      this.scheduleFlush(delay);
    }
  }

  /** Writes the head back to Firestore as a derived cache. */
  private async writeHeadCache(head: DocHead | undefined): Promise<void> {
    if (!this.transport || !head || !this.uid) return;
    try {
      await this.transport.writeHead(head.scope, head.id, {
        id: head.id,
        scope: head.scope,
        kind: head.kind,
        fields: head.fields,
        clocks: head.clocks,
        rev: head.rev,
        revTs: head.revTs,
        deleted: head.deleted,
        deletedAt: head.deletedAt,
        createdBy: head.createdBy,
        bytes: head.bytes,
        ownerId: this.uid,
        editors: [this.uid],
      });
      if (head.deleted) {
        await this.transport.writeTomb(head.id, {
          doc: head.id,
          scope: head.scope,
          rev: head.rev,
          dev: head.createdBy,
          deletedAt: head.deletedAt,
        });
      }
    } catch (error) {
      // The cache is derived. A failure here costs a slower cold start, nothing
      // more, so it must never fail a sync round.
      console.warn('[sync] head cache write failed:', (error as Error).message);
    }
  }

  /** Periodically reconciles pending counts and prunes the applied table. */
  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.refreshStatusCounts();
      void this.pull();
    }, this.pollInterval);
  }

  /** Recomputes the outbox counts per document and updates the status. */
  private async refreshStatusCounts(): Promise<void> {
    if (!this.store) return;
    const rows = await this.store.peekOutbox(100000);
    this.pendingCounts.clear();
    let total = 0;
    for (const row of rows) {
      const key = `${row.scope}/${row.doc}`;
      this.pendingCounts.set(key, (this.pendingCounts.get(key) ?? 0) + 1);
      total += 1;
    }
    this.status.pendingOps = total;
    this.status.localDocs = Array.from(this.headCache.values()).filter((h) => !h.deleted).length;
    this.status.conflicts = this.conflictCache.size;
    this.status.browserOnline =
      typeof navigator !== 'undefined' ? navigator.onLine : true;
    this.emit('status', this.status);
  }

  /** Trims the applied table and prunes tombstones past GC. */
  private async prune(): Promise<void> {
    if (!this.store) return;
    await this.store.pruneApplied(APPLIED_KEEP_PER_DOC);
    if (this.store instanceof SyncLocalStore) this.store.close();
    await this.store.pruneVersions(VERSIONS_KEEP);

    const tombs = await this.store.allTombs();
    if (tombs.length === 0) return;

    const devices = await this.listDevices();
    const revisions = devices.map((d) => ({ deviceId: d.id, ackedRev: d.lastSeq }));
    if (revisions.length === 0) return;

    const now = Date.now();
    const collected: string[] = [];
    for (const tomb of tombs) {
      // A tombstone is collectable only when every known device has passed it.
      const allAcked = tomb.ackedBy.length >= revisions.length;
      if (
        allAcked &&
        tomb.deletedAt > 0 &&
        canGcTombstone(tomb.deletedAt, tomb.rev, revisions, TOMB_GC_GRACE_MS, now)
      ) {
        collected.push(tomb.key);
      }
    }
    if (collected.length > 0) {
      await this.store.deleteTombs(collected);
      await this.store.deleteHeads(collected);
      for (const key of collected) {
        this.headCache.delete(key);
        this.conflictCache.delete(key);
      }
      this.emitDocuments('gc');
    }
  }

  // -------------------------------------------------------------------------
  // Head cache bootstrapping
  // -------------------------------------------------------------------------

  /** Loads every head from the local store into the in-memory cache. */
  private async loadHeadsFromStore(): Promise<void> {
    if (!this.store) return;
    const rows = await this.store.allHeads();
    for (const row of rows) {
      this.headCache.set(row.key, rowToHead(row));
    }
    // Rebuild the pending counts from the outbox.
    const pending = await this.store.peekOutbox(100000);
    for (const row of pending) {
      const key = `${row.scope}/${row.doc}`;
      this.pendingCounts.set(key, (this.pendingCounts.get(key) ?? 0) + 1);
    }
  }

  // -------------------------------------------------------------------------
  // Listeners
  // -------------------------------------------------------------------------

  /** Subscribes to a channel. `'*'` receives every channel. */
  subscribe(channel: SyncChannel, listener: SyncListener): Unsubscribe {
    if (channel === 'status') listener(this.status);
    const set = this.listeners.get(channel) ?? new Set<SyncListener>();
    set.add(listener);
    this.listeners.set(channel, set);

    if (channel === '*') {
      listener(this.status);
    }

    return () => {
      set.delete(listener);
    };
  }

  /** Removes a listener from every channel. */
  unsubscribe(listener: SyncListener): void {
    for (const set of this.listeners.values()) set.delete(listener);
  }

  /** Current status snapshot. */
  getStatus(): SyncStatusSnapshot {
    return { ...this.status };
  }

  /** True when there is nothing outstanding. */
  isIdle(): boolean {
    return this.status.status === 'upToDate' || this.status.status === 'idle';
  }

  private emit(channel: SyncChannel, payload: unknown): void {
    const direct = this.listeners.get(channel);
    if (direct) {
      for (const listener of direct) {
        try {
          listener(payload);
        } catch (error) {
          console.error(`[sync] listener for "${channel}" threw:`, error);
        }
      }
    }
    const wildcard = this.listeners.get('*');
    if (wildcard && channel !== '*') {
      for (const listener of wildcard) {
        try {
          listener({ channel, payload });
        } catch {
          // Wildcard listeners must not break the engine either.
        }
      }
    }
  }

  /** Notifies `documents` listeners. */
  private emitDocuments(reason: 'local' | 'remote' | 'initial' | 'conflict' | 'gc'): void {
    this.emit('documents', {
      docs: this.listDocuments(),
      changed: [],
      reason,
    });
  }

  private setStatus(status: SyncStatus, detail: string): void {
    this.status.status = status;
    this.status.detail = detail;
    this.emit('status', this.status);
  }

  // -------------------------------------------------------------------------
  // Maintenance
  // -------------------------------------------------------------------------

  /** Byte breakdown per table, for the storage panel in the suite hub. */
  async storageReport(): Promise<{ table: string; rows: number; bytes: number }[]> {
    return (await this.store?.storageReport()) ?? [];
  }

  /** Total bytes of document content held locally. */
  localBytes(): number {
    let total = 0;
    for (const head of this.headCache.values()) total += head.bytes;
    return total;
  }

  /** Wipes the local store for this account. Does not touch the server. */
  async clearLocal(): Promise<void> {
    await this.store?.clearAccount();
    if (this.store instanceof SyncLocalStore) this.store.close();
    this.headCache.clear();
    this.conflictCache.clear();
    this.pendingCounts.clear();
    this.emitDocuments('gc');
  }

  /** Storage instance, so the attachment uploader can be built on demand. */
  getStorage(): FirebaseStorage | null {
    return (this.config.storage as FirebaseStorage) ?? null;
  }
}

// ---------------------------------------------------------------------------
// Row <-> head conversion
// ---------------------------------------------------------------------------

function rowToHead(row: HeadRow): DocHead {
  return {
    id: row.doc,
    scope: row.scope as SyncScope,
    kind: row.kind as DocHead['kind'],
    fields: JSON.parse(row.fieldsJson) as Record<string, FieldValue>,
    clocks: JSON.parse(row.clocksJson) as DocHead['clocks'],
    rev: row.rev,
    revTs: row.revTs,
    deleted: row.deleted === 1,
    deletedAt: row.deletedAt,
    createdBy: row.createdBy,
    bytes: row.bytes,
  };
}

function headToRow(head: DocHead): HeadRow {
  return {
    key: `${head.scope}/${head.id}`,
    scope: head.scope,
    doc: head.id,
    kind: head.kind,
    fieldsJson: JSON.stringify(head.fields),
    clocksJson: JSON.stringify(head.clocks),
    rev: head.rev,
    revTs: head.revTs,
    deleted: head.deleted ? 1 : 0,
    deletedAt: head.deletedAt,
    createdBy: head.createdBy,
    bytes: head.bytes,
    ackedRev: head.rev,
    editedAt: head.revTs,
  };
}

/** Counts words the same way the write app does, for version metadata. */
function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter((w) => w.length > 0).length;
}

export { estimateOpBytes };
