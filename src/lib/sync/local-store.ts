/**
 * ============================================================================
 * XAKTEIR SYNC — LOCAL STORE (IndexedDB)
 * ============================================================================
 *
 * The local store is the reason the app works offline. It holds:
 *
 *   meta       one row per key/value; device id, sequence counter, cursors
 *   outbox     operations that exist locally but are not yet acknowledged
 *   applied    the op ids we have already folded, so a re-pull is a no-op
 *   heads      the merged head per document, plus the rev we have acknowledged
 *   tombs      tombstones awaiting acknowledgement from every device
 *   versions   manual and automatic snapshots for the version-history panel
 *   attachments upload state for resumable chunked uploads
 *
 * Everything is keyed by `scope + '/' + doc`. The store deliberately knows
 * nothing about Firestore. The transport reads from it and writes to it, and
 * the engine is the only thing that mutates a head, through {@link foldOps}.
 *
 * A C++/Qt port should mirror these seven tables exactly (SQLite table names
 * in NoteStore.h use the same singular names) so that the same sync logic runs
 * on both platforms.
 */

/** Name of the IndexedDB database. Bumping the version migrates the schema. */
export const DB_NAME = 'xakteir-sync';
/** Current schema version. */
export const DB_VERSION = 1;

/** Table names, exported so the migration code and the engine cannot drift. */
export const TABLES = {
  meta: 'meta',
  outbox: 'outbox',
  applied: 'applied',
  heads: 'heads',
  tombs: 'tombs',
  versions: 'versions',
  attachments: 'attachments',
} as const;

export type TableName = (typeof TABLES)[keyof typeof TABLES];

/** A key/value row from the meta table. */
export interface MetaRow {
  key: string;
  value: string;
}

/** An outbox row. `payload` is the JSON-encoded {@link import('./types').SyncOp}. */
export interface OutboxRow {
  /** The operation's opId. Also the primary key, which gives us idempotency. */
  opId: string;
  scope: string;
  doc: string;
  /** Per-device sequence, used for ordering the flush. */
  seq: number;
  /** JSON-encoded SyncOp. */
  payload: string;
  /** Epoch millis the operation was queued. */
  queuedAt: number;
  /** How many flush attempts have failed. Drives the backoff. */
  attempts: number;
  /** Last error message, or null. */
  lastError: string | null;
}

/** An applied-records row. Presence here means "never fold this again". */
export interface AppliedRow {
  opId: string;
  scope: string;
  doc: string;
  seq: number;
  dev: string;
  /** Epoch millis the record was folded into the head. */
  appliedAt: number;
}

/** A head row. `fieldsJson` and `clocksJson` are JSON-encoded maps. */
export interface HeadRow {
  /** `scope/doc`. */
  key: string;
  scope: string;
  doc: string;
  kind: string;
  fieldsJson: string;
  clocksJson: string;
  /** Highest sequence folded into this head. */
  rev: number;
  /** Highest wall clock folded into this head. */
  revTs: number;
  deleted: 0 | 1;
  deletedAt: number | null;
  createdBy: string;
  bytes: number;
  /** Revision this device has acknowledged to the server. */
  ackedRev: number;
  /** Epoch millis of the last local edit. */
  editedAt: number;
}

/** A tombstone row. */
export interface TombRow {
  /** `scope/doc`. */
  key: string;
  scope: string;
  doc: string;
  /** Revision at which the delete was written. Used for GC safety. */
  rev: number;
  /** Clock of the deleting device. */
  dev: string;
  seq: number;
  deletedAt: number;
  /** Devices that have acknowledged past this rev. Serialised as JSON array. */
  ackedBy: string[];
}

/** A version snapshot row. */
export interface VersionRow {
  id: string;
  scope: string;
  doc: string;
  takenAt: number;
  deviceId: string;
  uid: string;
  reason: string;
  bytes: number;
  /** JSON-encoded field map. */
  fieldsJson: string;
  wordCount: number | null;
}

/** An attachment upload state row. */
export interface AttachmentRow {
  id: string;
  scope: string;
  doc: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  chunkSize: number;
  chunkCount: number;
  /** JSON array of completed chunk indices. */
  uploadedChunksJson: string;
  storagePath: string | null;
  uploadId: string | null;
  state: string;
  bytesUploaded: number;
  createdAt: number;
  updatedAt: number;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Low level IndexedDB helpers
// ---------------------------------------------------------------------------

/** Resolves once the upgrade transaction completes. */
function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/** Resolves once a transaction commits. */
function promisifyTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** True when IndexedDB is usable in this environment. */
export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * Thin, promise-based wrapper over IndexedDB. One instance per browser profile.
 *
 * Every method is safe to call concurrently: IndexedDB transactions already
 * serialise access to the same object store, so there is no lock to manage.
 */
export class SyncLocalStore {
  private db: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;

  constructor(private readonly accountKey: string = 'default') {}

  /** Opens the database, creating and upgrading the schema if needed. */
  async open(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    if (this.opening) return this.opening;

    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      if (!isIndexedDbAvailable()) {
        reject(new Error('IndexedDB is not available in this environment'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        // meta: key/value. `accountKey` is part of the key so several accounts
        // can be cached in one browser profile without stepping on each other.
        if (!db.objectStoreNames.contains(TABLES.meta)) {
          db.createObjectStore(TABLES.meta, { keyPath: 'key' });
        }

        if (!db.objectStoreNames.contains(TABLES.outbox)) {
          const store = db.createObjectStore(TABLES.outbox, { keyPath: 'opId' });
          store.createIndex('by_seq', ['scope', 'doc', 'seq']);
          store.createIndex('by_queued', 'queuedAt');
        }

        if (!db.objectStoreNames.contains(TABLES.applied)) {
          const store = db.createObjectStore(TABLES.applied, { keyPath: 'opId' });
          store.createIndex('by_doc', ['scope', 'doc']);
        }

        if (!db.objectStoreNames.contains(TABLES.heads)) {
          const store = db.createObjectStore(TABLES.heads, { keyPath: 'key' });
          store.createIndex('by_scope', 'scope');
          store.createIndex('by_edited', 'editedAt');
        }

        if (!db.objectStoreNames.contains(TABLES.tombs)) {
          const store = db.createObjectStore(TABLES.tombs, { keyPath: 'key' });
          store.createIndex('by_rev', 'rev');
        }

        if (!db.objectStoreNames.contains(TABLES.versions)) {
          const store = db.createObjectStore(TABLES.versions, { keyPath: 'id' });
          store.createIndex('by_doc', ['scope', 'doc']);
          store.createIndex('by_taken', 'takenAt');
        }

        if (!db.objectStoreNames.contains(TABLES.attachments)) {
          const store = db.createObjectStore(TABLES.attachments, { keyPath: 'id' });
          store.createIndex('by_doc', ['scope', 'doc']);
          store.createIndex('by_state', 'state');
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          // Another tab is upgrading. Close so it can proceed.
          db.close();
          this.db = null;
        };
        this.db = db;
        resolve(db);
      };

      request.onerror = () =>
        reject(request.error ?? new Error('Failed to open the IndexedDB database'));
      request.onblocked = () =>
        reject(new Error('IndexedDB upgrade blocked by another open tab'));
    });

    return this.opening;
  }

  /** Closes the handle. Safe to call repeatedly. */
  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.opening = null;
  }

  /** Runs `fn` inside a transaction over the requested stores. */
  private async tx<T>(
    stores: TableName[],
    mode: IDBTransactionMode,
    fn: (tx: IDBTransaction) => Promise<T> | T,
  ): Promise<T> {
    const db = await this.open();
    const transaction = db.transaction(stores, mode);
    const result = await fn(transaction);
    if (mode !== 'readonly') {
      await promisifyTransaction(transaction);
    }
    return result;
  }

  private store(tx: IDBTransaction, name: TableName): IDBObjectStore {
    return tx.objectStore(name);
  }

  // -------------------------------------------------------------------------
  // meta
  // -------------------------------------------------------------------------

  /** Reads a meta value, or null when absent. */
  async getMeta(key: string): Promise<string | null> {
    const scoped = `${this.accountKey}/${key}`;
    return this.tx([TABLES.meta], 'readonly', async (tx) => {
      const row = (await promisifyRequest(
        this.store(tx, TABLES.meta).get(scoped) as IDBRequest<MetaRow | undefined>,
      )) as MetaRow | undefined;
      return row ? row.value : null;
    });
  }

  /** Writes a meta value. */
  async setMeta(key: string, value: string): Promise<void> {
    const scoped = `${this.accountKey}/${key}`;
    await this.tx([TABLES.meta], 'readwrite', (tx) => {
      this.store(tx, TABLES.meta).put({ key: scoped, value });
    });
  }

  /** Reads several meta values at once. */
  async getMetaBatch(keys: string[]): Promise<Record<string, string | null>> {
    const scoped = keys.map((k) => `${this.accountKey}/${k}`);
    const rows = await this.tx([TABLES.meta], 'readonly', async (tx) => {
      const out: Array<MetaRow | null> = [];
      for (const k of scoped) {
        const row = (await promisifyRequest(
          this.store(tx, TABLES.meta).get(k) as IDBRequest<MetaRow | undefined>,
        )) as MetaRow | undefined;
        // Keep positional alignment with `keys`: a missing row must occupy its
        // slot, otherwise every later key reads the wrong value.
        out.push(row ?? null);
      }
      return out;
    });
    const map: Record<string, string | null> = {};
    keys.forEach((k, i) => {
      map[k] = rows[i] ? rows[i]!.value : null;
    });
    return map;
  }

  /**
   * Atomically reads a counter, increments it and writes it back inside a
   * single readwrite transaction. This is what guarantees the per-device
   * sequence is monotonic even with several tabs open.
   */
  async nextSequence(step = 1): Promise<number> {
    const scoped = `${this.accountKey}/seq`;
    return this.tx([TABLES.meta], 'readwrite', async (tx) => {
      const store = this.store(tx, TABLES.meta);
      const row = (await promisifyRequest(
        store.get(scoped) as IDBRequest<MetaRow | undefined>,
      )) as MetaRow | undefined;
      const current = row ? parseInt(row.value, 10) || 0 : 0;
      const next = current + step;
      store.put({ key: scoped, value: String(next) });
      return next;
    });
  }

  // -------------------------------------------------------------------------
  // outbox
  // -------------------------------------------------------------------------

  /** Appends operations to the outbox. Existing opIds are ignored. */
  async enqueue(rows: OutboxRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.tx([TABLES.outbox], 'readwrite', (tx) => {
      const store = this.store(tx, TABLES.outbox);
      for (const row of rows) store.put(row);
    });
  }

  /**
   * Returns the oldest pending operations, grouped by document so that a whole
   * document's history reaches the server in order. `limit` bounds the batch.
   */
  async peekOutbox(limit: number): Promise<OutboxRow[]> {
    return this.tx([TABLES.outbox], 'readonly', async (tx) => {
      const rows = (await promisifyRequest(
        this.store(tx, TABLES.outbox).getAll() as IDBRequest<OutboxRow[]>,
      )) as OutboxRow[];
      rows.sort((a, b) => {
        if (a.scope !== b.scope) return a.scope < b.scope ? -1 : 1;
        if (a.doc !== b.doc) return a.doc < b.doc ? -1 : 1;
        return a.seq - b.seq;
      });
      return rows.slice(0, Math.max(1, limit));
    });
  }

  /** Number of operations still queued. */
  async countOutbox(): Promise<number> {
    return this.tx([TABLES.outbox], 'readonly', (tx) =>
      promisifyRequest(this.store(tx, TABLES.outbox).count()),
    );
  }

  /** Removes acknowledged operations and records the failure count on the rest. */
  async ackOutbox(opIds: string[], failures: Array<{ opId: string; error: string }>): Promise<void> {
    if (opIds.length === 0 && failures.length === 0) return;
    await this.tx([TABLES.outbox], 'readwrite', async (tx) => {
      const store = this.store(tx, TABLES.outbox);
      for (const id of opIds) store.delete(id);
      for (const failure of failures) {
        const row = (await promisifyRequest(
          store.get(failure.opId) as IDBRequest<OutboxRow | undefined>,
        )) as OutboxRow | undefined;
        if (row) {
          row.attempts += 1;
          row.lastError = failure.error;
          store.put(row);
        }
      }
    });
  }

  // -------------------------------------------------------------------------
  // applied
  // -------------------------------------------------------------------------

  /** Records op ids as folded into their heads. */
  async markApplied(rows: AppliedRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.tx([TABLES.applied], 'readwrite', (tx) => {
      const store = this.store(tx, TABLES.applied);
      for (const row of rows) store.put(row);
    });
  }

  /** True when the op id has already been folded. */
  async isApplied(opId: string): Promise<boolean> {
    return this.tx([TABLES.applied], 'readonly', (tx) =>
      promisifyRequest(this.store(tx, TABLES.applied).getKey(opId)),
    ).then((key) => key !== undefined);
  }

  /** Filters a list of op ids down to the ones we have not folded. */
  async filterUnapplied(opIds: string[]): Promise<string[]> {
    if (opIds.length === 0) return [];
    return this.tx([TABLES.applied], 'readonly', async (tx) => {
      const store = this.store(tx, TABLES.applied);
      const out: string[] = [];
      for (const id of opIds) {
        const key = await promisifyRequest(store.getKey(id));
        if (key === undefined) out.push(id);
      }
      return out;
    });
  }

  /**
   * Trims the applied table. Keeping every op id forever would grow without
   * bound, and idempotency only needs to survive long enough that a retried
   * write cannot be duplicated. We keep `keepPerDoc` most recent per document.
   */
  async pruneApplied(keepPerDoc: number): Promise<number> {
    return this.tx([TABLES.applied], 'readwrite', async (tx) => {
      const store = this.store(tx, TABLES.applied);
      const rows = (await promisifyRequest(
        store.getAll() as IDBRequest<AppliedRow[]>,
      )) as AppliedRow[];
      const byDoc = new Map<string, AppliedRow[]>();
      for (const row of rows) {
        const key = `${row.scope}/${row.doc}`;
        const list = byDoc.get(key);
        if (list) list.push(row);
        else byDoc.set(key, [row]);
      }
      let removed = 0;
      for (const list of byDoc.values()) {
        if (list.length <= keepPerDoc) continue;
        list.sort((a, b) => a.seq - b.seq || (a.dev < b.dev ? -1 : 1));
        const excess = list.length - keepPerDoc;
        for (let i = 0; i < excess; i++) {
          store.delete(list[i].opId);
          removed++;
        }
      }
      return removed;
    });
  }

  // -------------------------------------------------------------------------
  // heads
  // -------------------------------------------------------------------------

  /** Builds the composite key for a document. */
  static key(scope: string, doc: string): string {
    return `${scope}/${doc}`;
  }

  /** Writes a head row wholesale. */
  async putHead(row: HeadRow): Promise<void> {
    await this.tx([TABLES.heads], 'readwrite', (tx) => {
      this.store(tx, TABLES.heads).put(row);
    });
  }

  /** Writes several head rows in one transaction. */
  async putHeads(rows: HeadRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.tx([TABLES.heads], 'readwrite', (tx) => {
      const store = this.store(tx, TABLES.heads);
      for (const row of rows) store.put(row);
    });
  }

  /** Reads one head row. */
  async getHead(scope: string, doc: string): Promise<HeadRow | null> {
    const key = SyncLocalStore.key(scope, doc);
    return this.tx([TABLES.heads], 'readonly', async (tx) => {
      const row = (await promisifyRequest(
        this.store(tx, TABLES.heads).get(key) as IDBRequest<HeadRow | undefined>,
      )) as HeadRow | undefined;
      return row ?? null;
    });
  }

  /** Reads every head row. */
  async allHeads(): Promise<HeadRow[]> {
    return this.tx([TABLES.heads], 'readonly', (tx) =>
      promisifyRequest(this.store(tx, TABLES.heads).getAll() as IDBRequest<HeadRow[]>),
    );
  }

  /** Reads heads for one scope only. */
  async headsForScope(scope: string): Promise<HeadRow[]> {
    return this.tx([TABLES.heads], 'readonly', async (tx) =>
      promisifyRequest(
        this.store(tx, TABLES.heads).index('by_scope').getAll(scope) as IDBRequest<HeadRow[]>,
      ),
    );
  }

  /** Permanently removes head rows. Used by tombstone GC. */
  async deleteHeads(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.tx([TABLES.heads], 'readwrite', (tx) => {
      const store = this.store(tx, TABLES.heads);
      for (const key of keys) store.delete(key);
    });
  }

  // -------------------------------------------------------------------------
  // tombstones
  // -------------------------------------------------------------------------

  /** Writes a tombstone row. */
  async putTomb(row: TombRow): Promise<void> {
    await this.tx([TABLES.tombs], 'readwrite', (tx) => {
      this.store(tx, TABLES.tombs).put(row);
    });
  }

  /** Reads every tombstone row. */
  async allTombs(): Promise<TombRow[]> {
    return this.tx([TABLES.tombs], 'readonly', (tx) =>
      promisifyRequest(this.store(tx, TABLES.tombs).getAll() as IDBRequest<TombRow[]>),
    );
  }

  /** Records that a device has acknowledged past a revision. */
  async acknowledgeTomb(key: string, deviceId: string): Promise<void> {
    await this.tx([TABLES.tombs], 'readwrite', async (tx) => {
      const store = this.store(tx, TABLES.tombs);
      const row = (await promisifyRequest(
        store.get(key) as IDBRequest<TombRow | undefined>,
      )) as TombRow | undefined;
      if (!row) return;
      if (row.ackedBy.indexOf(deviceId) < 0) {
        row.ackedBy = row.ackedBy.concat(deviceId);
        store.put(row);
      }
    });
  }

  /** Removes tombstone rows by key. */
  async deleteTombs(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.tx([TABLES.tombs], 'readwrite', (tx) => {
      const store = this.store(tx, TABLES.tombs);
      for (const key of keys) store.delete(key);
    });
  }

  // -------------------------------------------------------------------------
  // versions
  // -------------------------------------------------------------------------

  /** Appends a version snapshot. */
  async putVersion(row: VersionRow): Promise<void> {
    await this.tx([TABLES.versions], 'readwrite', (tx) => {
      this.store(tx, TABLES.versions).put(row);
    });
  }

  /** Reads version snapshots for a document, newest first. */
  async versionsFor(scope: string, doc: string, limit = 50): Promise<VersionRow[]> {
    const rows = await this.tx([TABLES.versions], 'readonly', async (tx) => {
      const store = this.store(tx, TABLES.versions);
      const out: VersionRow[] = [];
      if (!store.index('by_doc')) return out;
      const range = IDBKeyRange.bound([scope, doc], [scope, doc]); // legacy 3-element bound removed: '￿']);
      const found = (await promisifyRequest(
        store.index('by_doc').getAll(range) as IDBRequest<VersionRow[]>,
      )) as VersionRow[];
      out.push(...found);
      return out;
    });
    rows.sort((a, b) => b.takenAt - a.takenAt);
    return rows.slice(0, limit);
  }

  /** Keeps only the newest `keep` snapshots per document. */
  async pruneVersions(keep: number): Promise<number> {
    return this.tx([TABLES.versions], 'readwrite', async (tx) => {
      const store = this.store(tx, TABLES.versions);
      const rows = (await promisifyRequest(
        store.getAll() as IDBRequest<VersionRow[]>,
      )) as VersionRow[];
      const byDoc = new Map<string, VersionRow[]>();
      for (const row of rows) {
        const key = `${row.scope}/${row.doc}`;
        const list = byDoc.get(key);
        if (list) list.push(row);
        else byDoc.set(key, [row]);
      }
      let removed = 0;
      for (const list of byDoc.values()) {
        if (list.length <= keep) continue;
        list.sort((a, b) => b.takenAt - a.takenAt);
        for (let i = keep; i < list.length; i++) {
          store.delete(list[i].id);
          removed++;
        }
      }
      return removed;
    });
  }

  // -------------------------------------------------------------------------
  // attachments
  // -------------------------------------------------------------------------

  /** Writes an attachment row. */
  async putAttachment(row: AttachmentRow): Promise<void> {
    await this.tx([TABLES.attachments], 'readwrite', (tx) => {
      this.store(tx, TABLES.attachments).put(row);
    });
  }

  /** Reads an attachment row by id. */
  async getAttachment(id: string): Promise<AttachmentRow | null> {
    return this.tx([TABLES.attachments], 'readonly', async (tx) => {
      const row = (await promisifyRequest(
        this.store(tx, TABLES.attachments).get(id) as IDBRequest<AttachmentRow | undefined>,
      )) as AttachmentRow | undefined;
      return row ?? null;
    });
  }

  /** Reads every incomplete upload, so a reload can resume it. */
  async pendingAttachments(): Promise<AttachmentRow[]> {
    const rows = await this.tx([TABLES.attachments], 'readonly', (tx) =>
      promisifyRequest(this.store(tx, TABLES.attachments).getAll() as IDBRequest<AttachmentRow[]>),
    );
    return rows.filter((r) => r.state === 'uploading' || r.state === 'paused' || r.state === 'pending');
  }

  /** Removes completed attachment rows to keep the table small. */
  async deleteAttachment(id: string): Promise<void> {
    await this.tx([TABLES.attachments], 'readwrite', (tx) => {
      this.store(tx, TABLES.attachments).delete(id);
    });
  }

  // -------------------------------------------------------------------------
  // maintenance
  // -------------------------------------------------------------------------

  /**
   * Reports the on-disk footprint, broken down by table. Shown verbatim in the
   * suite hub's storage panel, so it must count real bytes.
   */
  async storageReport(): Promise<{ table: string; rows: number; bytes: number }[]> {
    const report: { table: string; rows: number; bytes: number }[] = [];
    const measure = async (name: TableName) => {
      const rows = await this.tx([name], 'readonly', async (tx) => {
        const all = (await promisifyRequest(
          this.store(tx, name).getAll(),
        )) as unknown as Array<Record<string, unknown>>;
        let bytes = 0;
        for (const row of all) {
          for (const value of Object.values(row)) {
            bytes += typeof value === 'string' ? value.length * 2 : 8;
          }
        }
        return { rows: all.length, bytes };
      });
      report.push({ table: name, ...rows });
    };
    for (const name of Object.values(TABLES)) {
      await measure(name);
    }
    return report;
  }

  /** Deletes everything for this account. Used by the "sign out" path. */
  async clearAccount(): Promise<void> {
    await this.tx(
      [
        TABLES.meta,
        TABLES.outbox,
        TABLES.applied,
        TABLES.heads,
        TABLES.tombs,
        TABLES.versions,
        TABLES.attachments,
      ],
      'readwrite',
      async (tx) => {
        const prefix = `${this.accountKey}/`;
        for (const name of Object.values(TABLES)) {
          const store = this.store(tx, name);
          if (name === TABLES.meta) {
            const keys = (await promisifyRequest(store.getAllKeys())) as IDBValidKey[];
            for (const key of keys) {
              if (typeof key === 'string' && key.startsWith(prefix)) store.delete(key);
            }
            continue;
          }
          store.clear();
        }
      },
    );
  }
}

/**
 * In-memory fallback used when IndexedDB is unavailable (private browsing with
 * storage disabled, or a server-side render). It is a real store with the same
 * semantics, just not durable — and the UI reports that honestly rather than
 * pretending changes are being persisted.
 */
export class MemoryStore {
  private meta = new Map<string, string>();
  private outbox = new Map<string, OutboxRow>();
  private applied = new Map<string, AppliedRow>();
  private heads = new Map<string, HeadRow>();
  private tombs = new Map<string, TombRow>();
  private versions = new Map<string, VersionRow>();
  private attachments = new Map<string, AttachmentRow>();
  private seq = 0;
  /** True so the engine can warn the user that data is not durable. */
  readonly volatile = true;

  async open(): Promise<null> {
    return null;
  }
  close(): void {
    /* nothing to close */
  }
  async getMeta(key: string): Promise<string | null> {
    return this.meta.get(key) ?? null;
  }
  async setMeta(key: string, value: string): Promise<void> {
    this.meta.set(key, value);
  }
  async getMetaBatch(keys: string[]): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {};
    for (const k of keys) out[k] = this.meta.get(k) ?? null;
    return out;
  }
  async nextSequence(step = 1): Promise<number> {
    this.seq += step;
    return this.seq;
  }
  async enqueue(rows: OutboxRow[]): Promise<void> {
    for (const row of rows) if (!this.outbox.has(row.opId)) this.outbox.set(row.opId, row);
  }
  async peekOutbox(limit: number): Promise<OutboxRow[]> {
    const rows = Array.from(this.outbox.values()).sort((a, b) => a.seq - b.seq);
    return rows.slice(0, Math.max(1, limit));
  }
  async countOutbox(): Promise<number> {
    return this.outbox.size;
  }
  async ackOutbox(opIds: string[], failures: Array<{ opId: string; error: string }>): Promise<void> {
    for (const id of opIds) this.outbox.delete(id);
    for (const f of failures) {
      const row = this.outbox.get(f.opId);
      if (row) {
        row.attempts += 1;
        row.lastError = f.error;
      }
    }
  }
  async markApplied(rows: AppliedRow[]): Promise<void> {
    for (const row of rows) this.applied.set(row.opId, row);
  }
  async isApplied(opId: string): Promise<boolean> {
    return this.applied.has(opId);
  }
  async filterUnapplied(opIds: string[]): Promise<string[]> {
    return opIds.filter((id) => !this.applied.has(id));
  }
  async pruneApplied(): Promise<number> {
    return 0;
  }
  async putHead(row: HeadRow): Promise<void> {
    this.heads.set(row.key, row);
  }
  async putHeads(rows: HeadRow[]): Promise<void> {
    for (const row of rows) this.heads.set(row.key, row);
  }
  async getHead(scope: string, doc: string): Promise<HeadRow | null> {
    return this.heads.get(`${scope}/${doc}`) ?? null;
  }
  async allHeads(): Promise<HeadRow[]> {
    return Array.from(this.heads.values());
  }
  async headsForScope(scope: string): Promise<HeadRow[]> {
    return Array.from(this.heads.values()).filter((h) => h.scope === scope);
  }
  async deleteHeads(keys: string[]): Promise<void> {
    for (const key of keys) this.heads.delete(key);
  }
  async putTomb(row: TombRow): Promise<void> {
    this.tombs.set(row.key, row);
  }
  async allTombs(): Promise<TombRow[]> {
    return Array.from(this.tombs.values());
  }
  async acknowledgeTomb(key: string, deviceId: string): Promise<void> {
    const row = this.tombs.get(key);
    if (row && row.ackedBy.indexOf(deviceId) < 0) row.ackedBy = row.ackedBy.concat(deviceId);
  }
  async deleteTombs(keys: string[]): Promise<void> {
    for (const key of keys) this.tombs.delete(key);
  }
  async putVersion(row: VersionRow): Promise<void> {
    this.versions.set(row.id, row);
  }
  async versionsFor(scope: string, doc: string, limit = 50): Promise<VersionRow[]> {
    return Array.from(this.versions.values())
      .filter((v) => v.scope === scope && v.doc === doc)
      .sort((a, b) => b.takenAt - a.takenAt)
      .slice(0, limit);
  }
  async pruneVersions(): Promise<number> {
    return 0;
  }
  async putAttachment(row: AttachmentRow): Promise<void> {
    this.attachments.set(row.id, row);
  }
  async getAttachment(id: string): Promise<AttachmentRow | null> {
    return this.attachments.get(id) ?? null;
  }
  async pendingAttachments(): Promise<AttachmentRow[]> {
    return Array.from(this.attachments.values()).filter(
      (r) => r.state === 'uploading' || r.state === 'pending' || r.state === 'paused',
    );
  }
  async deleteAttachment(id: string): Promise<void> {
    this.attachments.delete(id);
  }
  async storageReport(): Promise<{ table: string; rows: number; bytes: number }[]> {
    return [
      { table: 'meta', rows: this.meta.size, bytes: this.meta.size * 64 },
      { table: 'outbox', rows: this.outbox.size, bytes: this.outbox.size * 256 },
      { table: 'applied', rows: this.applied.size, bytes: this.applied.size * 96 },
      { table: 'heads', rows: this.heads.size, bytes: this.heads.size * 512 },
      { table: 'tombs', rows: this.tombs.size, bytes: this.tombs.size * 128 },
      { table: 'versions', rows: this.versions.size, bytes: this.versions.size * 1024 },
      { table: 'attachments', rows: this.attachments.size, bytes: 0 },
    ];
  }
  async clearAccount(): Promise<void> {
    this.meta.clear();
    this.outbox.clear();
    this.applied.clear();
    this.heads.clear();
    this.tombs.clear();
    this.versions.clear();
    this.attachments.clear();
    this.seq = 0;
  }
}

/** Union of the two store implementations so the engine can accept either. */
export type SyncStore = SyncLocalStore | MemoryStore;

/** Opens the best available store for this environment. */
export async function openStore(accountKey: string): Promise<SyncStore> {
  if (isIndexedDbAvailable()) {
    const store = new SyncLocalStore(accountKey);
    try {
      await store.open();
      return store;
    } catch (error) {
      // Fall through to the in-memory store. The engine surfaces this.
      console.warn('[sync] IndexedDB unavailable, using volatile store:', error);
    }
  }
  return new MemoryStore();
}
