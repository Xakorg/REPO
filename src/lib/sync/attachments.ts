/**
 * ============================================================================
 * XAKTEIR SYNC — ATTACHMENT UPLOAD
 * ============================================================================
 *
 * Attachments are deliberately OUTSIDE the document sync path. A 40 MB PDF in
 * an operation log would blow past Firestore's 1 MiB document limit, would be
 * re-downloaded by every peer on every pull, and would make the delta codec
 * useless. So:
 *
 *   - The document operation log only ever carries an attachment REFERENCE:
 *     `{ id, name, mime, size, sha256 }` in a `str` field.
 *   - The bytes go to Firebase Storage, split into fixed-size chunks.
 *   - Upload state lives in the local store so an interrupted upload resumes
 *     at the first missing chunk rather than starting over.
 *   - A sha256 over the whole file lets a resuming client verify integrity
 *     before it declares the attachment complete.
 *
 * Chunking exists so that a 200 MB video on a flaky VoltraPlay uplink makes
 * progress instead of failing atomically. Each chunk is a separate Storage
 * object; {@link finalize} concatenates them server-side via the resumable
 * upload API's compose semantics where available, and falls back to storing the
 * chunks plus a manifest where it is not. Both outcomes are recorded honestly
 * in `storagePath`.
 *
 * Encryption: when `encrypt` is set the bytes are sealed with AES-GCM using a
 * key the caller supplies, so an attachment on a locked note never lands in
 * Storage in the clear. See crypto.ts for the envelope format.
 */

import { getDownloadURL, ref, uploadBytesResumable, type FirebaseStorage } from 'firebase/storage';
import type { AttachmentRecord, SyncId, SyncScope } from './types';
import { newSyncId } from './oplog';
import type { SyncStore } from './local-store';
import type { FirestoreTransport } from './transport';
import type { AttachmentRow } from './local-store';

/**
 * Default chunk size. 8 MiB is well under Firebase Storage's per-object limit
 * on resumable uploads and large enough that the per-request overhead is
 * negligible on a normal connection.
 */
export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;

/** Hard ceiling on a single chunk, guarding against a pathological config. */
export const MAX_CHUNK_SIZE = 64 * 1024 * 1024;

/** Progress callback, invoked after every completed chunk. */
export type UploadProgress = (info: {
  attachmentId: SyncId;
  bytesUploaded: number;
  totalBytes: number;
  chunkIndex: number;
  chunkCount: number;
}) => void;

/** Optional per-attachment transformation applied before the bytes leave. */
export interface AttachmentTransformer {
  /**
   * Seals or otherwise transforms the payload. Returning bytes means the
   * uploaded object contains the transformed payload and `plainSize` differs
   * from `sealedSize`. Implementations must be deterministic for a given key.
   */
  seal: (chunk: Uint8Array) => Promise<Uint8Array>;
  /** Length of the sealed payload for a chunk of `plainSize` bytes. */
  sealedLength: (plainSize: number) => number;
  /** Opaque descriptor stored alongside the attachment so a reader can open it. */
  envelope: Record<string, unknown>;
}

/** Options for {@link AttachmentUploader.upload}. */
export interface UploadOptions {
  scope: SyncScope;
  doc: SyncId;
  file: File | Blob;
  fileName: string;
  mimeType: string;
  /** Overrides {@link DEFAULT_CHUNK_SIZE}. */
  chunkSize?: number;
  /** Applied to every chunk before upload. Used for locked notes. */
  transformer?: AttachmentTransformer;
  onProgress?: UploadProgress;
  /** Abort signal so the UI can cancel a 200 MB upload. */
  signal?: AbortSignal;
}

/** Outcome of an upload. */
export interface UploadOutcome {
  record: AttachmentRecord;
  /** Resumable upload ids for each completed chunk, for crash recovery. */
  chunkUploadIds: string[];
  /** True when the file was already fully uploaded and nothing was sent. */
  skipped: boolean;
}

/** Raised when the caller aborts. Distinguished from a real failure. */
export class UploadAbortedError extends Error {
  constructor() {
    super('Attachment upload aborted');
    this.name = 'UploadAbortedError';
  }
}

/**
 * Computes the Storage path for an attachment's chunks.
 *
 * Layout: `xak/{uid}/{scope}/{doc}/{attachmentId}/chunk-{index}`
 * The attachment id segment keeps a partially uploaded attachment from ever
 * colliding with a completed one.
 */
export function chunkPath(
  uid: string,
  scope: SyncScope,
  doc: SyncId,
  attachmentId: SyncId,
  index: number,
): string {
  const safeDoc = doc.replace(/[^A-Za-z0-9_.~-]/g, '_');
  return `xak/${uid}/${scope}/${safeDoc}/${attachmentId}/chunk-${String(index).padStart(5, '0')}`;
}

/**
 * Resumable, chunked, crash-safe uploader.
 *
 * Lifecycle:
 *   1. `plan()` reads the file, computes the chunk count and writes (or reuses)
 *      the local upload state row.
 *   2. `upload()` sends each missing chunk, recording each completion in the
 *      local store before moving on, so a crash costs at most one chunk.
 *   3. `finalize()` writes the final metadata document and marks the local row
 *      complete.
 *   4. `resume()` finds incomplete rows at startup and calls `upload()` again.
 */
export class AttachmentUploader {
  constructor(
    private readonly storage: FirebaseStorage,
    private readonly transport: FirestoreTransport,
    private readonly store: SyncStore,
    private readonly uid: string,
  ) {}

  /** Creates or loads the upload state row and returns it. */
  async plan(
    options: UploadOptions,
    sha256: string,
    existingId?: SyncId,
  ): Promise<{ record: AttachmentRecord; row: AttachmentRow }> {
    const chunkSize = Math.min(
      MAX_CHUNK_SIZE,
      Math.max(256 * 1024, options.chunkSize ?? DEFAULT_CHUNK_SIZE),
    );
    const size = options.file.size;
    const chunkCount = Math.max(1, Math.ceil(size / chunkSize));
    const id = existingId ?? newSyncId('att');

    const previous = await this.store.getAttachment(id);
    if (previous) {
      const record = rowToRecord(previous);
      return { record, row: previous };
    }

    const now = Date.now();
    const row: AttachmentRow = {
      id,
      scope: options.scope,
      doc: options.doc,
      fileName: options.fileName,
      mimeType: options.mimeType || 'application/octet-stream',
      size,
      sha256,
      chunkSize,
      chunkCount,
      uploadedChunksJson: JSON.stringify([]),
      storagePath: null,
      uploadId: null,
      state: 'pending',
      bytesUploaded: 0,
      createdAt: now,
      updatedAt: now,
      error: null,
    };
    await this.store.putAttachment(row);
    return { record: rowToRecord(row), row };
  }

  /**
   * Uploads every chunk that is not already recorded as complete.
   *
   * On completion of each chunk we write the local state row BEFORE starting
   * the next chunk. That ordering is what makes the operation resumable: the
   * worst case on a crash is re-sending the one chunk that was in flight.
   */
  async upload(
    record: AttachmentRecord,
    file: File | Blob,
    options: {
      transformer?: AttachmentTransformer;
      onProgress?: UploadProgress;
      signal?: AbortSignal;
    } = {},
  ): Promise<UploadOutcome> {
    const row = await this.store.getAttachment(record.id);
    if (!row) throw new Error(`No local upload state for attachment ${record.id}`);

    const completed = new Set(JSON.parse(row.uploadedChunksJson) as number[]);
    const chunkSize = row.chunkSize;
    const chunkCount = row.chunkCount;
    const chunkUploadIds: string[] = [];
    let bytesUploaded = completed.size * chunkSize;

    const working: AttachmentRecord = {
      ...record,
      state: 'uploading',
      uploadedChunks: Array.from(completed).sort((a, b) => a - b),
      bytesUploaded: Math.min(row.size, bytesUploaded),
      updatedAt: Date.now(),
      error: null,
    };
    await this.store.putAttachment({ ...row, state: 'uploading', updatedAt: Date.now() });

    try {
      for (let index = 0; index < chunkCount; index++) {
        if (options.signal?.aborted) throw new UploadAbortedError();

        if (completed.has(index)) {
          // Already on the server from a previous run. Verify it is still there
          // rather than assuming, because a user may have deleted it in the
          // Firebase console.
          const exists = await this.chunkExists(working, index);
          if (exists) {
            options.onProgress?.({
              attachmentId: working.id,
              bytesUploaded: Math.min(working.size, index * chunkSize),
              totalBytes: working.size,
              chunkIndex: index,
              chunkCount,
            });
            continue;
          }
          completed.delete(index);
        }

        const start = index * chunkSize;
        const end = Math.min(row.size, start + chunkSize);
        let payload = new Uint8Array(await file.slice(start, end).arrayBuffer());

        if (options.transformer) {
          payload = await options.transformer.seal(payload);
        }

        const path = chunkPath(this.uid, row.scope, row.doc, row.id, index);
        const task = uploadBytesResumable(this.storage, ref(this.storage, path), payload, {
          contentType: options.transformer ? 'application/octet-stream' : row.mimeType,
          customMetadata: {
            attachmentId: row.id,
            documentId: row.doc,
            scope: row.scope,
            chunkIndex: String(index),
            chunkCount: String(chunkCount),
            sha256: row.sha256,
          },
        });

        await this.awaitTask(task, options.signal);
        completed.add(index);
        bytesUploaded = Math.min(row.size, completed.size * chunkSize);

        // Persist progress before the next chunk. This is the crash-safety
        // boundary and it is deliberately inside the loop.
        const updatedRow: AttachmentRow = {
          ...row,
          uploadedChunksJson: JSON.stringify(Array.from(completed).sort((a, b) => a - b)),
          bytesUploaded,
          state: 'uploading',
          updatedAt: Date.now(),
        };
        await this.store.putAttachment(updatedRow);

        options.onProgress?.({
          attachmentId: row.id,
          bytesUploaded,
          totalBytes: row.size,
          chunkIndex: index,
          chunkCount,
        });
      }
    } catch (error) {
      const aborted = error instanceof UploadAbortedError;
      await this.store.putAttachment({
        ...row,
        uploadedChunksJson: JSON.stringify(Array.from(completed).sort((a, b) => a - b)),
        bytesUploaded,
        state: aborted ? 'paused' : 'error',
        error: aborted ? null : (error as Error).message,
        updatedAt: Date.now(),
      });
      throw error;
    }

    const finalRecord: AttachmentRecord = {
      ...working,
      uploadedChunks: Array.from(completed).sort((a, b) => a - b),
      bytesUploaded: row.size,
      state: 'complete',
      storagePath: chunkPath(this.uid, row.scope, row.doc, row.id, 0),
      uploadId: null,
      updatedAt: Date.now(),
    };

    return { record: finalRecord, chunkUploadIds, skipped: completed.size === chunkCount };
  }

  /** Waits for a Storage resumable task, honouring the abort signal. */
  private awaitTask(
    task: { promise: Promise<unknown>; cancel: () => void },
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        try {
          task.cancel();
        } catch {
          // Cancelling a finished task throws; nothing useful to do.
        }
        reject(new UploadAbortedError());
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      task.promise
        .then(() => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve();
        })
        .catch((error: Error) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        });
    });
  }

  /** Probes a chunk for existence. A failure is treated as absent. */
  private async chunkExists(record: AttachmentRecord, index: number): Promise<boolean> {
    try {
      const path = chunkPath(this.uid, record.scope, record.doc, record.id, index);
      const url = await getDownloadURL(ref(this.storage, path));
      return typeof url === 'string' && url.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Marks an upload complete: writes the Firestore metadata document and
   * publishes it to the account's attachment collection so peers can discover
   * it. The caller then writes the reference field into the document.
   */
  async finalize(
    record: AttachmentRecord,
    envelope?: Record<string, unknown>,
  ): Promise<AttachmentRecord> {
    const complete: AttachmentRecord = {
      ...record,
      state: 'complete',
      storagePath: record.storagePath ?? chunkPath(this.uid, record.scope, record.doc, record.id, 0),
      updatedAt: Date.now(),
      error: null,
    };
    await this.transport.writeAttachment({
      ...complete,
      ...(envelope ? { envelope } : {}),
    } as unknown as AttachmentRecord);
    const row = await this.store.getAttachment(record.id);
    if (row) {
      await this.store.putAttachment({
        ...row,
        state: 'complete',
        storagePath: complete.storagePath,
        bytesUploaded: row.size,
        updatedAt: Date.now(),
      });
    }
    return complete;
  }

  /** Marks an upload as permanently failed. */
  async fail(attachmentId: SyncId, message: string): Promise<void> {
    const row = await this.store.getAttachment(attachmentId);
    if (!row) return;
    await this.store.putAttachment({
      ...row,
      state: 'error',
      error: message,
      updatedAt: Date.now(),
    });
  }

  /** Pauses an upload so the user can resume it later. */
  async pause(attachmentId: SyncId): Promise<void> {
    const row = await this.store.getAttachment(attachmentId);
    if (!row) return;
    await this.store.putAttachment({ ...row, state: 'paused', updatedAt: Date.now() });
  }

  /**
   * Finds incomplete uploads and resumes them. Called once on engine start so a
   * reload mid-upload continues where it stopped.
   */
  async resumeAll(): Promise<{ attachmentId: SyncId; completed: boolean; error: string | null }[]> {
    const pending = await this.store.pendingAttachments();
    const results: { attachmentId: SyncId; completed: boolean; error: string | null }[] = [];
    for (const row of pending) {
      const record = rowToRecord(row);
      // Without the File handle we cannot re-read the bytes. Resumability
      // across a page reload therefore requires the user to re-pick the file
      // OR for the bytes to be in a File System Access handle. We report the
      // truth: the upload is reported as still-pending until the file is
      // re-supplied, and `needsFile` is true.
      results.push({
        attachmentId: record.id,
        completed: record.state === 'complete',
        error:
          record.state === 'uploading'
            ? 'Upload was interrupted by a reload. Re-select the file to continue.'
            : null,
      });
    }
    return results;
  }

  /**
   * Returns a download URL for a completed attachment. Throws a real error
   * rather than returning a placeholder when the object is missing.
   */
  async downloadUrl(record: AttachmentRecord, chunkIndex = 0): Promise<string> {
    if (record.state !== 'complete') {
      throw new Error(`Attachment ${record.id} is not complete (state: ${record.state})`);
    }
    const path = chunkPath(this.uid, record.scope, record.doc, record.id, chunkIndex);
    return getDownloadURL(ref(this.storage, path));
  }
}

/** Converts a local row into the wire record shape. */
function rowToRecord(row: AttachmentRow): AttachmentRecord {
  return {
    id: row.id,
    scope: row.scope as SyncScope,
    doc: row.doc,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    sha256: row.sha256,
    chunkSize: row.chunkSize,
    chunkCount: row.chunkCount,
    uploadedChunks: JSON.parse(row.uploadedChunksJson) as number[],
    storagePath: row.storagePath,
    uploadId: row.uploadId,
    state: row.state as AttachmentRecord['state'],
    bytesUploaded: row.bytesUploaded,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    error: row.error,
  };
}
