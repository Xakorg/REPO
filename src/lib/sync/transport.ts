/**
 * ============================================================================
 * XAKTEIR SYNC — FIRESTORE TRANSPORT
 * ============================================================================
 *
 * The only file in the sync layer that imports from `firebase/firestore`.
 *
 * Responsibilities:
 *   - Write operations to the append-only log with `create()` semantics so a
 *     retry is a no-op rather than a duplicate.
 *   - Read operations forward from a cursor, page by page.
 *   - Persist and read head snapshots (a derived cache, never authoritative).
 *   - Maintain the device registry.
 *   - Publish and read presence heartbeats.
 *   - Retry with exponential backoff plus jitter, and classify failures.
 *
 * What it deliberately does NOT do: resolve conflicts, merge, or interpret the
 * document model. All of that lives in merge.ts and engine.ts so the same logic
 * can be reused by a native client talking to Firestore over REST.
 */

import {
  collection,
  create,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit as fsLimit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  startAfter,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import type {
  AttachmentRecord,
  DeviceRecord,
  PresenceRecord,
  PullResult,
  PushResult,
  SyncOp,
  SyncScope,
} from './types';
import { SHARED_COLLECTIONS, SHARED_SUBCOLLECTIONS, SYNC_COLLECTIONS } from './types';
import { validateOp } from './oplog';

/** Firestore error codes we handle explicitly. */
const PERMISSION_DENIED = 'permission-denied';
const UNAVAILABLE = 'unavailable';
const DEADLINE = 'deadline-exceeded';
const RESOURCE_EXHAUSTED = 'resource-exhausted';
const NOT_FOUND = 'not-found';
const ALREADY_EXISTS = 'already-exists';

/** Classification of a Firestore failure. Drives the backoff and the status. */
export type TransportFailure = 'permission' | 'transient' | 'fatal' | 'offline' | 'unknown';

export interface RetryPolicy {
  /** First delay in milliseconds. */
  baseMs: number;
  /** Ceiling for the delay. */
  maxMs: number;
  /** Attempts before giving up for this round. */
  maxAttempts: number;
  /** Fixed jitter budget added to each delay. */
  jitterMs: number;
}

/** Default policy: roughly 1s, 2s, 4s, 8s, 16s, 30s, 30s... */
export const DEFAULT_RETRY: RetryPolicy = {
  baseMs: 1000,
  maxMs: 30000,
  maxAttempts: 7,
  jitterMs: 400,
};

/**
 * Classifies a Firestore error. `offline` is a real category rather than a
 * flavour of transient because the UI needs to say "you are offline" instead
 * of "something went wrong".
 */
export function classifyError(error: unknown): TransportFailure {
  const code = (error as { code?: string } | undefined)?.code ?? '';
  const message = (error as { message?: string } | undefined)?.message ?? '';
  if (code === PERMISSION_DENIED || message.includes('insufficient permissions')) {
    return 'permission';
  }
  if (code === UNAVAILABLE || code === DEADLINE || code === RESOURCE_EXHAUSTED) {
    return 'transient';
  }
  if (code === NOT_FOUND) {
    return 'fatal';
  }
  if (
    typeof navigator !== 'undefined' &&
    navigator.onLine === false
  ) {
    return 'offline';
  }
  if (
    message.includes('offline') ||
    message.includes('Failed to fetch') ||
    message.includes('NetworkError') ||
    message.includes('ERR_INTERNET_DISCONNECTED')
  ) {
    return 'offline';
  }
  if (code === ALREADY_EXISTS) {
    return 'transient';
  }
  return 'unknown';
}

/**
 * Computes the delay before attempt `attempt` (1-based), using exponential
 * backoff with full jitter. Jitter matters because a dozen devices that all
 * lost connectivity at the same moment would otherwise reconnect in lockstep
 * and hammer the same shard.
 */
export function backoffDelay(attempt: number, policy: RetryPolicy, random = Math.random): number {
  const exponential = Math.min(policy.maxMs, policy.baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.floor(random() * policy.jitterMs);
  return Math.min(policy.maxMs, exponential + jitter);
}

/** Sleeps for `ms`, used between retries. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Raised when a transport operation exhausts its retries. */
export class TransportError extends Error {
  constructor(
    message: string,
    readonly failure: TransportFailure,
    readonly code: string,
    readonly attempts: number,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

/**
 * Runs `attempt` with retries. Returns the value, or throws a TransportError.
 * `shouldRetry` lets the caller veto a retry for a failure it wants surfaced
 * immediately (permission errors, for example, will never fix themselves).
 */
export async function withRetry<T>(
  operation: string,
  policy: RetryPolicy,
  attempt: (index: number) => Promise<T>,
  shouldRetry: (failure: TransportFailure, error: unknown) => boolean = (failure) =>
    failure === 'transient' || failure === 'offline',
): Promise<T> {
  let lastError: unknown = null;
  let lastFailure: TransportFailure = 'unknown';
  for (let i = 1; i <= policy.maxAttempts; i++) {
    try {
      return await attempt(i);
    } catch (error) {
      lastError = error;
      lastFailure = classifyError(error);
      if (!shouldRetry(lastFailure, error) || i === policy.maxAttempts) break;
      await sleep(backoffDelay(i, policy));
    }
  }
  const code = (lastError as { code?: string } | undefined)?.code ?? 'unknown';
  throw new TransportError(
    `${operation} failed after ${policy.maxAttempts} attempt(s): ${
      (lastError as { message?: string } | undefined)?.message ?? String(lastError)
    }`,
    lastFailure,
    code,
    policy.maxAttempts,
  );
}

/** Cursor identifying where the last pull stopped. */
export interface PullCursor {
  /** `ts` of the newest operation seen. */
  ts: number;
  /** `opId` of the newest operation seen, used to break timestamp ties. */
  opId: string;
}

/** Serialises a Firestore snapshot back into a {@link SyncOp}. */
function decodeOp(snap: QueryDocumentSnapshot): SyncOp | null {
  const data = snap.data() as Record<string, unknown>;
  const candidate: SyncOp = {
    v: data.v as number,
    seq: data.seq as number,
    dev: data.dev as string,
    scope: data.scope as SyncScope,
    doc: data.doc as string,
    kind: data.kind as SyncOp['kind'],
    ops: (data.ops as SyncOp['ops']) ?? [],
    ts: data.ts as number,
    opId: data.opId as string,
    tomb: data.tomb === true ? true : undefined,
  };
  return validateOp(candidate) ? candidate : null;
}

/** Serialises an operation into the Firestore field shape. */
function encodeOp(op: SyncOp): Record<string, unknown> {
  return {
    v: op.v,
    seq: op.seq,
    dev: op.dev,
    scope: op.scope,
    doc: op.doc,
    kind: op.kind,
    ops: op.ops,
    ts: op.ts,
    opId: op.opId,
    ...(op.tomb ? { tomb: true } : {}),
  };
}

/**
 * The Firestore-backed transport.
 *
 * All methods assume the caller already has a user id; there is no anonymous
 * path, because every document in the system belongs to an account.
 */
export class FirestoreTransport {
  private retry: RetryPolicy;
  /** Active `onSnapshot` listeners, keyed by a caller-supplied name. */
  private liveListeners = new Map<string, () => void>();

  constructor(
    private readonly firestore: Firestore,
    private readonly uid: string,
    retry: Partial<RetryPolicy> = {},
  ) {
    this.retry = { ...DEFAULT_RETRY, ...retry };
  }

  /** Overrides the retry policy. */
  configureRetry(policy: Partial<RetryPolicy>): void {
    this.retry = { ...this.retry, ...policy };
  }

  // -------------------------------------------------------------------------
  // Path helpers. These mirror the layout documented in SYNC_WIRE_FORMAT.md.
  // -------------------------------------------------------------------------

  /** Collection reference for the user-scoped operation log. */
  private opsCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.ops);
  }

  /** Collection reference for user-scoped heads. */
  private headsCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.docs);
  }

  /** Collection reference for tombstones. */
  private tombsCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.tombs);
  }

  /** Collection reference for the device registry. */
  private devicesCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.devices);
  }

  /** Collection reference for presence heartbeats. */
  private presenceCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.presence);
  }

  /** Collection reference for attachment metadata. */
  private attachmentsCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.attachments);
  }

  /** Collection reference for version snapshots. */
  private versionsCollection() {
    return collection(this.firestore, 'users', this.uid, SYNC_COLLECTIONS.versions);
  }

  /**
   * Resolves the destination reference for one operation. User-scoped
   * documents live under `users/{uid}`; shared documents live under a shared
   * head with an `ops` subcollection, so a share link grants access to the log
   * as well as the head.
   */
  private opRef(op: SyncOp) {
    if (op.scope === 'user') {
      return doc(this.opsCollection(), op.opId);
    }
    return doc(
      this.firestore,
      SHARED_COLLECTIONS.heads,
      op.doc,
      SHARED_SUBCOLLECTIONS.ops,
      op.opId,
    );
  }

  /** Resolves the head reference for a document. */
  private headRef(scope: SyncScope, docId: string) {
    if (scope === 'user') {
      return doc(this.headsCollection(), docId);
    }
    return doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
  }

  // -------------------------------------------------------------------------
  // Push
  // -------------------------------------------------------------------------

  /**
   * Writes a batch of operations.
   *
   * Uses `create()` so a retried write collides with the existing document and
   * is treated as success. This is what makes the outbox safe: the same batch
   * can be flushed any number of times.
   *
   * Returns per-operation outcomes so the engine can retry only the failures.
   */
  async push(ops: SyncOp[]): Promise<PushResult> {
    const started = Date.now();
    if (ops.length === 0) {
      return {
        pushed: 0,
        failed: 0,
        elapsedMs: 0,
        error: null,
        permissionDenied: false,
      };
    }

    const failures: Array<{ opId: string; error: string }> = [];
    let permissionDenied = false;

    await withRetry(
      'push',
      this.retry,
      async () => {
        failures.length = 0;
        let batchError: unknown = null;
        // Firestore caps a batch at 500 writes. Our default batch is 100, but
        // we chunk defensively so a caller can pass more.
        const CHUNK = 400;
        for (let i = 0; i < ops.length; i += CHUNK) {
          const slice = ops.slice(i, i + CHUNK);
          for (const op of slice) {
            try {
              await create(this.opRef(op))(encodeOp(op));
            } catch (error) {
              const code = (error as { code?: string } | undefined)?.code ?? '';
              if (code === ALREADY_EXISTS) {
                // Already there. The write landed on a previous attempt.
                continue;
              }
              batchError = error;
              throw error;
            }
          }
        }
        void batchError;
        return true;
      },
      (failure) => failure === 'transient' || failure === 'offline',
    ).catch((error: TransportError) => {
      // Every operation in the batch is still pending; report them individually.
      for (const op of ops) {
        failures.push({ opId: op.opId, error: error.message });
      }
      permissionDenied = error.failure === 'permission';
    });

    const failedIds = new Set(failures.map((f) => f.opId));
    const pushed = ops.filter((op) => !failedIds.has(op.opId)).length;

    return {
      pushed,
      failed: failures.length,
      elapsedMs: Date.now() - started,
      error: failures.length > 0 ? failures[0].error : null,
      permissionDenied,
    };
  }

  // -------------------------------------------------------------------------
  // Pull
  // -------------------------------------------------------------------------

  /**
   * Reads operations newer than `cursor`, oldest first.
   *
   * Firestore has no "greater than or equal" on a composite key, so we page by
   * `ts` and then filter op ids locally. Ties on `ts` across devices are rare
   * (millisecond resolution) and the filter makes them safe.
   */
  async pull(cursor: PullCursor | null, pageSize: number): Promise<PullResult> {
    const started = Date.now();
    const result: PullResult = {
      pulled: 0,
      skipped: 0,
      headsChanged: 0,
      elapsedMs: 0,
      error: null,
      readTime: null,
    };

    try {
      await withRetry('pull', this.retry, async () => {
        result.pulled = 0;
        result.skipped = 0;
        result.headsChanged = 0;

        const seen = new Set<string>();
        const ops: SyncOp[] = [];

        // Two roots: our own private log and every shared document we can read.
        const roots = [this.opsCollection()];
        const sharedQuery = query(
          collection(this.firestore, SHARED_COLLECTIONS.heads),
          fsLimit(50),
        );
        const sharedHeads = await getDocs(sharedQuery);
        for (const head of sharedHeads.docs) {
          const data = head.data() as Record<string, unknown>;
          if (data.ownerId === this.uid || Array.isArray(data.editors) && data.editors.includes(this.uid)) {
            roots.push(
              collection(this.firestore, SHARED_COLLECTIONS.heads, head.id, SHARED_SUBCOLLECTIONS.ops),
            );
          }
        }

        for (const root of roots) {
          let pageQuery = query(root, orderBy('ts', 'asc'), fsLimit(pageSize));
          if (cursor) {
            pageQuery = query(
              root,
              where('ts', '>=', cursor.ts),
              orderBy('ts', 'asc'),
              fsLimit(pageSize),
            );
          }
          const snap = await getDocs(pageQuery);
          for (const docSnap of snap.docs) {
            const opId = docSnap.id;
            if (seen.has(opId)) {
              result.skipped += 1;
              continue;
            }
            seen.add(opId);
            if (cursor && opId === cursor.opId) {
              result.skipped += 1;
              continue;
            }
            const op = decodeOp(docSnap);
            if (op) ops.push(op);
            else result.skipped += 1;
          }
          // Cursor paging for a full second page.
          if (snap.docs.length === pageSize) {
            const last = snap.docs[snap.docs.length - 1];
            const lastData = last.data() as Record<string, unknown>;
            const nextQuery = query(
              root,
              where('ts', '>=', lastData.ts as number),
              orderBy('ts', 'asc'),
              startAfter(last),
              fsLimit(pageSize),
            );
            const nextSnap = await getDocs(nextQuery);
            for (const docSnap of nextSnap.docs) {
              const opId = docSnap.id;
              if (seen.has(opId)) continue;
              seen.add(opId);
              const op = decodeOp(docSnap);
              if (op) ops.push(op);
            }
          }
        }

        // Apply the cursor filter here rather than trusting the query, because
        // `>=` plus tie-breaking is where off-by-one bugs live.
        const fresh = ops.filter((op) => {
          if (!cursor) return true;
          if (op.ts > cursor.ts) return true;
          if (op.ts < cursor.ts) return false;
          return op.opId > cursor.opId;
        });

        // Hand them back through a transient field so the caller can read them
        // without a second round trip. `pull` returns counts only, so we stash
        // the ops on the result object as a non-enumerable extra.
        Object.defineProperty(result, 'ops', { value: fresh, enumerable: false });
        result.pulled = fresh.length;
        result.readTime = Date.now();
        return true;
      });
    } catch (error) {
      result.error = (error as Error).message;
    }

    result.elapsedMs = Date.now() - started;
    return result;
  }

  // -------------------------------------------------------------------------
  // Heads. A cache, not the truth. Written after a successful fold.
  // -------------------------------------------------------------------------

  /** Uploads a head snapshot. */
  async writeHead(scope: SyncScope, docId: string, data: Record<string, unknown>): Promise<void> {
    await withRetry('writeHead', this.retry, async () => {
      await setDoc(this.headRef(scope, docId), data, { merge: true });
      return true;
    });
  }

  /** Reads every head in a scope. Used on a cold start with an empty cache. */
  async readHeads(scope: SyncScope): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
    const out: Array<{ id: string; data: Record<string, unknown> }> = [];
    try {
      await withRetry('readHeads', this.retry, async () => {
        out.length = 0;
        if (scope === 'user') {
          const snap = await getDocs(this.headsCollection());
          for (const d of snap.docs) out.push({ id: d.id, data: d.data() as Record<string, unknown> });
        } else {
          const snap = await getDocs(
            query(
              collection(this.firestore, SHARED_COLLECTIONS.heads),
              where('editors', 'array-contains', this.uid),
              fsLimit(200),
            ),
          );
          for (const d of snap.docs) out.push({ id: d.id, data: d.data() as Record<string, unknown> });
        }
        return true;
      });
    } catch {
      // A read failure on the cache is not fatal; the log is authoritative.
      return out;
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Tombstones
  // -------------------------------------------------------------------------

  /** Publishes a tombstone so offline devices learn about the deletion. */
  async writeTomb(docId: string, data: Record<string, unknown>): Promise<void> {
    await withRetry('writeTomb', this.retry, async () => {
      await setDoc(doc(this.tombsCollection(), docId), data, { merge: true });
      return true;
    });
  }

  /** Removes a tombstone that has passed GC. */
  async deleteTomb(docId: string): Promise<void> {
    try {
      await deleteDoc(doc(this.tombsCollection(), docId));
    } catch (error) {
      if (classifyError(error) !== 'fatal') throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Devices
  // -------------------------------------------------------------------------

  /** Registers or refreshes this device. Called on start and every 5 minutes. */
  async registerDevice(record: DeviceRecord): Promise<void> {
    try {
      await withRetry('registerDevice', this.retry, async () => {
        await setDoc(
          doc(this.devicesCollection(), record.id),
          {
            id: record.id,
            label: record.label,
            platform: record.platform,
            protocol: record.protocol,
            createdAt: record.createdAt,
            lastSeenAt: record.lastSeenAt,
            lastSeq: record.lastSeq,
          },
          { merge: true },
        );
        return true;
      });
    } catch (error) {
      // The registry is advisory. A device that cannot register can still sync.
      console.warn('[sync] device registration failed:', (error as Error).message);
    }
  }

  /** Lists every device registered to this account. */
  async listDevices(): Promise<DeviceRecord[]> {
    try {
      const snap = await getDocs(this.devicesCollection());
      return snap.docs.map((d) => d.data() as unknown as DeviceRecord);
    } catch {
      return [];
    }
  }

  /** Publishes a presence heartbeat. */
  async writePresence(record: PresenceRecord): Promise<void> {
    try {
      await setDoc(
        doc(this.presenceCollection(), record.id),
        {
          id: record.id,
          deviceId: record.deviceId,
          uid: record.uid,
          displayName: record.displayName,
          docId: record.docId,
          scope: record.scope,
          activity: record.activity,
          caretField: record.caretField,
          caretOffset: record.caretOffset,
          updatedAt: record.updatedAt,
          offline: record.offline,
        },
        { merge: true },
      );
    } catch (error) {
      // Presence is best effort; never let it fail a sync round.
      if (classifyError(error) === 'permission') {
        console.warn('[sync] presence write denied by security rules');
      }
    }
  }

  /** Deletes this device's presence heartbeat on sign out. */
  async clearPresence(id: string): Promise<void> {
    try {
      await deleteDoc(doc(this.presenceCollection(), id));
    } catch {
      // Best effort.
    }
  }

  /**
   * Subscribes to presence for an account. Returns an unsubscribe function.
   * `onSnapshot` with `includeMetadataChanges` lets us show "connecting"
   * honestly rather than displaying stale collaborators as live.
   */
  subscribePresence(
    onChange: (records: PresenceRecord[], fromCache: boolean) => void,
    onError: (error: Error) => void,
  ): () => void {
    try {
      const unsubscribe = onSnapshot(
        query(this.presenceCollection(), fsLimit(50)),
        { includeMetadataChanges: true },
        (snap) => {
          const records = snap.docs.map((d) => d.data() as unknown as PresenceRecord);
          onChange(records, snap.metadata.fromCache);
        },
        (error) => onError(error as Error),
      );
      return unsubscribe;
    } catch (error) {
      onError(error as Error);
      return () => undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Attachments and versions
  // -------------------------------------------------------------------------

  /** Writes attachment metadata. The bytes go to Storage separately. */
  async writeAttachment(record: AttachmentRecord): Promise<void> {
    await withRetry('writeAttachment', this.retry, async () => {
      await setDoc(doc(this.attachmentsCollection(), record.id), { ...record }, { merge: true });
      return true;
    });
  }

  /** Reads attachment metadata for a document. */
  async readAttachments(scope: SyncScope, docId: string): Promise<AttachmentRecord[]> {
    try {
      const snap = await getDocs(
        query(
          this.attachmentsCollection(),
          where('doc', '==', docId),
          fsLimit(200),
        ),
      );
      return snap.docs
        .map((d) => d.data() as unknown as AttachmentRecord)
        .filter((r) => r.scope === scope);
    } catch {
      return [];
    }
  }

  /** Writes a version snapshot. */
  async writeVersion(record: Record<string, unknown>): Promise<void> {
    await withRetry('writeVersion', this.retry, async () => {
      await setDoc(doc(this.versionsCollection(), record.id as string), record, { merge: true });
      return true;
    });
  }

  /** Reads version snapshots for a document, newest first. */
  async readVersions(scope: SyncScope, docId: string, limit = 50): Promise<Record<string, unknown>[]> {
    try {
      const snap = await getDocs(
        query(
          this.versionsCollection(),
          where('doc', '==', docId),
          orderBy('takenAt', 'desc'),
          fsLimit(limit),
        ),
      );
      return snap.docs.map((d) => d.data() as Record<string, unknown>);
    } catch {
      return [];
    }
  }

  /** Reads a single head. Used when a share link points at one document. */
  async readHead(scope: SyncScope, docId: string): Promise<Record<string, unknown> | null> {
    try {
      const snap = await getDoc(this.headRef(scope, docId));
      return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** Disposes every live listener. */
  dispose(): void {
    for (const unsubscribe of this.liveListeners.values()) {
      try {
        unsubscribe();
      } catch {
        // Listener teardown must never throw.
      }
    }
    this.liveListeners.clear();
  }

  /** Registers a listener so {@link dispose} can tear it down. */
  trackListener(name: string, unsubscribe: () => void): void {
    this.liveListeners.get(name)?.();
    this.liveListeners.set(name, unsubscribe);
  }
}

/**
 * The operations returned by the most recent {@link FirestoreTransport.pull},
 * reachable without widening the public result type. Typed helper so the
 * property lookup is checked rather than a string cast.
 */
export function pullOps(result: PullResult): SyncOp[] {
  return ((result as unknown as { ops?: SyncOp[] }).ops ?? []) as SyncOp[];
}
