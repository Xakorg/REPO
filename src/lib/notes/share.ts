/**
 * ============================================================================
 * XAKTEIR NOTES — SHARING
 * ============================================================================
 *
 * Real share links, real collaborator lists, real revocation, real audit trail.
 *
 * Two distinct mechanisms, because they answer different questions:
 *
 *   1. COLLABORATOR ACCESS (`shared_docs/{docId}/acl/{uid}`). A named person
 *      with a Firebase account. Reads and writes the same operation log as the
 *      owner. Revoking removes their ACL entry and writes an audit event; their
 *      cached copy of the document goes stale until their next pull, at which
 *      point Firestore denies them the read and the client shows "you no longer
 *      have access". We do NOT try to erase their local IndexedDB — we cannot,
 *      and pretending otherwise would be dishonest.
 *
 *   2. SHARE LINKS (`shared_links/{linkId}`). A capability URL. No account
 *      required (unless `requiresAuth` is set). The link record holds NO note
 *      content: only a document id and a permission. Resolving a link gives the
 *      caller a docId and a permission, and the caller still has to pass the
 *      `shared_docs/{docId}` read rule. That second check is why a leaked link
 *      is revocable: revoking removes the capability, and the rule stops
 *      admitting new readers.
 *
 * HONEST LIMITATIONS, stated in the UI rather than hidden:
 *   - A reader who has already opened a shared note has a copy in their browser
 *     cache and in their own screenshots. Revocation stops future access.
 *   - Link ids are 128 bits of randomness, so guessing is not a threat, but
 *     anyone with the URL has the capability. There is no per-link password
 *     enforcement beyond the optional passphrase hint, which is informational.
 *   - The audit trail records actor, action and permission. It does not record
 *     note content, because an audit log full of note content is a second copy
 *     of every note you have ever shared.
 */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit as fsLimit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
  type Unsubscribe as FirestoreUnsubscribe,
} from 'firebase/firestore';
import { SHARED_COLLECTIONS, SHARED_SUBCOLLECTIONS } from '@/lib/sync/types';
import { newSyncId } from '@/lib/sync/oplog';
import type {
  AuditEvent,
  Collaborator,
  ShareLink,
  SharePermission,
} from './types';

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/** Permissions ordered least to most capable. */
export const PERMISSION_ORDER: SharePermission[] = ['view', 'comment', 'edit'];

/** A human label for each permission. */
export const PERMISSION_LABEL: Record<SharePermission, string> = {
  view: 'Can view',
  comment: 'Can comment',
  edit: 'Can edit',
};

/** A description of what each permission actually allows. */
export const PERMISSION_DETAIL: Record<SharePermission, string> = {
  view: 'Reads the note. Cannot write, comment, or see the audit trail.',
  comment: 'Reads the note and can add comment entries. Cannot change the note itself.',
  edit: 'Reads and writes the note through the same sync log the owner uses.',
};

/** True when `a` grants at least as much as `b`. */
export function permissionSatisfies(a: SharePermission, b: SharePermission): boolean {
  return PERMISSION_ORDER.indexOf(a) >= PERMISSION_ORDER.indexOf(b);
}

/** Compares two permissions. Negative when `a` is weaker. */
export function comparePermissions(a: SharePermission, b: SharePermission): number {
  return PERMISSION_ORDER.indexOf(a) - PERMISSION_ORDER.indexOf(b);
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

/** Every audit action the share engine can record. */
export type AuditAction =
  | 'doc-shared'
  | 'link-created'
  | 'link-revoked'
  | 'link-opened'
  | 'link-expired'
  | 'acl-added'
  | 'acl-changed'
  | 'acl-removed'
  | 'ownership-transferred'
  | 'note-locked'
  | 'note-unlocked'
  | 'export-performed'
  | 'note-deleted';

/** A human sentence for an audit action, built from the record itself. */
export function describeAudit(event: AuditEvent): string {
  const who = event.uid === 'unknown' ? 'Someone' : event.uid.slice(0, 8);
  switch (event.action) {
    case 'doc-shared':
      return `${who} turned on sharing for this note.`;
    case 'link-created':
      return `${who} created a "${event.permission ?? 'view'}" link${
        event.linkId ? ` (${event.linkId})` : ''
      }.`;
    case 'link-revoked':
      return `${who} revoked link ${event.linkId ?? ''}.`;
    case 'link-opened':
      return `${who} opened link ${event.linkId ?? ''}.`;
    case 'link-expired':
      return `Link ${event.linkId ?? ''} expired.`;
    case 'acl-added':
      return `${who} added a collaborator with "${event.permission ?? 'view'}" access.`;
    case 'acl-changed':
      return `${who} changed a collaborator's access to "${event.permission ?? 'view'}".`;
    case 'acl-removed':
      return `${who} removed a collaborator.`;
    case 'ownership-transferred':
      return `${who} transferred ownership.`;
    case 'note-locked':
      return `${who} locked this note.`;
    case 'note-unlocked':
      return `${who} unlocked this note.`;
    case 'export-performed':
      return `${who} exported this note${event.detail ? ` (${event.detail})` : ''}.`;
    case 'note-deleted':
      return `${who} moved this note to the trash.`;
    default:
      return `${who} performed ${event.action}.`;
  }
}

// ---------------------------------------------------------------------------
// The share engine
// ---------------------------------------------------------------------------

/** Options for constructing the share engine. */
export interface ShareEngineOptions {
  firestore: Firestore;
  /** The signed in user. Null when signed out; sharing is then unavailable. */
  uid: string | null;
  /** Email of the signed in user, written into the ACL for display. */
  email: string | null;
  /** This device's id, written into audit events. */
  deviceId: string;
  /** Base URL for building shareable links, e.g. https://xakteir.com. */
  baseUrl: string;
  /** Path prefix for a public share view. */
  sharePath?: string;
}

/** Why a share operation could not be completed. */
export class ShareError extends Error {
  constructor(
    message: string,
    readonly reason:
      | 'signed-out'
      | 'not-owner'
      | 'already-shared'
      | 'not-shared'
      | 'revoked'
      | 'expired'
      | 'permission-denied'
      | 'missing-document'
      | 'invalid-permission',
  ) {
    super(message);
    this.name = 'ShareError';
  }
}

/** Result of resolving a share link. */
export interface ResolvedLink {
  link: ShareLink;
  /** Document the link points at. */
  docId: string;
  /** URL to send to someone. */
  url: string;
  /** True when the link has passed its expiry. */
  expired: boolean;
  /** True when the link was explicitly revoked. */
  revoked: boolean;
}

/**
 * The share engine. Owns the ACL, the link records and the audit trail. It does
 * NOT own the document content: that is the sync engine's job. Promoting a
 * note to shared scope moves its document between roots, which
 * {@link promoteToShared} does.
 */
export class ShareEngine {
  private listeners = new Map<string, FirestoreUnsubscribe>();
  /** Live `onSnapshot` for the ACL of the document currently open. */
  private aclUnsubscribe: FirestoreUnsubscribe | null = null;
  /** Live `onSnapshot` for the link list of the document currently open. */
  private linkUnsubscribe: FirestoreUnsubscribe | null = null;
  /** Live `onSnapshot` for the audit trail of the document currently open. */
  private auditUnsubscribe: FirestoreUnsubscribe | null = null;

  constructor(private readonly options: ShareEngineOptions) {}

  private get firestore(): Firestore {
    return this.options.firestore;
  }

  private requireUid(): string {
    if (!this.options.uid) {
      throw new ShareError('You must be signed in to share a note.', 'signed-out');
    }
    return this.options.uid;
  }

  // -------------------------------------------------------------------------
  // Promoting a document to shared scope
  // -------------------------------------------------------------------------

  /**
   * Turns sharing on for a document.
   *
   * The document itself stays where it is. Sharing adds an `editors` array and
   * an `ownerId` to the head, and the sync engine begins writing operations to
   * `shared_docs/{docId}/ops/{opId}` instead of `users/{uid}/sync_ops/{opId}`.
   * The operation log is therefore rebuilt from the private log by the
   * caller's next full push — see the migration note in the README, because this
   * is the one place where a document changes root and a hand-off is needed.
   *
   * Idempotent: calling it twice is a no-op rather than an error, because a user
   * who clicks the toggle twice should not see an error.
   */
  async promoteToShared(docId: string): Promise<void> {
    const uid = this.requireUid();
    const headRef = doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
    const existing = await getDoc(headRef);
    if (existing.exists() && existing.data().ownerId === uid) return;
    // A head that exists under a different owner must never be merged over:
    // `merge` would overwrite `ownerId`. Same rule as revokeSharing/assertOwner.
    if (existing.exists() && existing.data().ownerId !== uid) {
      throw new ShareError('Only the owner can change sharing settings.', 'not-owner');
    }

    await setDoc(
      headRef,
      {
        docId,
        ownerId: uid,
        editors: [uid],
        viewers: [],
        shared: true,
        createdAt: existing.exists() ? existing.data().createdAt ?? Date.now() : Date.now(),
        updatedAt: Date.now(),
      },
      { merge: true },
    );

    await this.writeAudit(docId, {
      action: 'doc-shared',
      permission: 'edit',
      linkId: null,
      detail: 'Sharing enabled',
    });
  }

  /** Turns sharing off. The shared head and its log are removed. */
  async revokeSharing(docId: string): Promise<void> {
    const uid = this.requireUid();
    const headRef = doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
    const existing = await getDoc(headRef);
    if (!existing.exists()) {
      throw new ShareError('This note is not shared.', 'not-shared');
    }
    if (existing.data().ownerId !== uid) {
      throw new ShareError('Only the owner can stop sharing a note.', 'not-owner');
    }

    // Remove the log, the ACL and the links. Firestore has no recursive delete,
    // so this is a bounded fan-out: the log is capped and the ACL is small.
    const ops = await getDocs(
      query(
        collection(this.firestore, SHARED_COLLECTIONS.heads, docId, SHARED_SUBCOLLECTIONS.ops),
        fsLimit(500),
      ),
    );
    for (const op of ops.docs) await deleteDoc(op.ref);

    const acl = await getDocs(
      collection(this.firestore, SHARED_COLLECTIONS.heads, docId, SHARED_SUBCOLLECTIONS.acl),
    );
    for (const entry of acl.docs) await deleteDoc(entry.ref);

    const links = await getDocs(
      query(collection(this.firestore, SHARED_COLLECTIONS.links), where('docId', '==', docId)),
    );
    for (const link of links.docs) await deleteDoc(link.ref);

    await deleteDoc(headRef);
  }

  // -------------------------------------------------------------------------
  // Collaborators
  // -------------------------------------------------------------------------

  /**
   * Adds a collaborator by email or uid.
   *
   * Firebase resolves the email to a uid server-side; there is no client-side
   * "look up user by email" call that is permitted, so we require a uid and the
   * UI obtains one through the existing user-picker component. An email is
   * accepted for display purposes only and is clearly labelled as unverified.
   */
  async addCollaborator(
    docId: string,
    principal: string,
    permission: SharePermission,
    email: string | null,
  ): Promise<Collaborator> {
    const uid = this.requireUid();
    await this.assertOwner(docId, uid);

    const collaborator: Collaborator = {
      uid: principal,
      email,
      permission,
      addedAt: Date.now(),
      addedBy: uid,
      lastAccessAt: 0,
    };

    await setDoc(
      doc(this.firestore, SHARED_COLLECTIONS.heads, docId, SHARED_SUBCOLLECTIONS.acl, principal),
      { ...collaborator, updatedAt: Date.now() },
      { merge: true },
    );

    // Sync the head's editor array with the ACL so the Firestore rule agrees
    // with it. The removal branch matters: re-adding an existing collaborator
    // with a weaker permission overwrites their ACL entry, and leaving them in
    // `editors` would silently keep their write access alive.
    const headRef = doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
    const head = await getDoc(headRef);
    const editors = new Set<string>((head.data()?.editors as string[]) ?? []);
    if (permission === 'edit') editors.add(principal);
    else editors.delete(principal);
    await setDoc(headRef, { editors: Array.from(editors) }, { merge: true });

    await this.writeAudit(docId, {
      action: 'acl-added',
      permission,
      linkId: null,
      detail: principal,
    });

    return collaborator;
  }

  /** Changes a collaborator's permission. */
  async setCollaboratorPermission(
    docId: string,
    principal: string,
    permission: SharePermission,
  ): Promise<void> {
    const uid = this.requireUid();
    await this.assertOwner(docId, uid);

    const aclRef = doc(
      this.firestore,
      SHARED_COLLECTIONS.heads,
      docId,
      SHARED_SUBCOLLECTIONS.acl,
      principal,
    );
    await setDoc(aclRef, { permission, updatedAt: Date.now() }, { merge: true });

    const headRef = doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
    const head = await getDoc(headRef);
    const editors = new Set<string>((head.data()?.editors as string[]) ?? []);
    if (permission === 'edit') editors.add(principal);
    else editors.delete(principal);
    await setDoc(headRef, { editors: Array.from(editors) }, { merge: true });

    await this.writeAudit(docId, {
      action: 'acl-changed',
      permission,
      linkId: null,
      detail: principal,
    });
  }

  /** Removes a collaborator. */
  async removeCollaborator(docId: string, principal: string): Promise<void> {
    const uid = this.requireUid();
    await this.assertOwner(docId, uid);

    await deleteDoc(
      doc(
        this.firestore,
        SHARED_COLLECTIONS.heads,
        docId,
        SHARED_SUBCOLLECTIONS.acl,
        principal,
      ),
    );

    const headRef = doc(this.firestore, SHARED_COLLECTIONS.heads, docId);
    const head = await getDoc(headRef);
    const editors = (head.data()?.editors as string[]) ?? [];
    await setDoc(
      headRef,
      { editors: editors.filter((entry) => entry !== principal) },
      { merge: true },
    );

    await this.writeAudit(docId, {
      action: 'acl-removed',
      permission: null,
      linkId: null,
      detail: principal,
    });
  }

  /** Reads the ACL. Returns an empty array when the note is not shared. */
  async listCollaborators(docId: string): Promise<Collaborator[]> {
    try {
      const snap = await getDocs(
        collection(this.firestore, SHARED_COLLECTIONS.heads, docId, SHARED_SUBCOLLECTIONS.acl),
      );
      return snap.docs
        .map((entry) => entry.data() as unknown as Collaborator)
        .sort((a, b) => b.addedAt - a.addedAt);
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // Share links
  // -------------------------------------------------------------------------

  /**
   * Creates a share link.
   *
   * `expiresAt` is an absolute timestamp chosen by the user from real options
   * (never, a day, a week, a month, 90 days). There is no default expiry,
   * because a link that silently dies is worse than a link the user chose to
   * keep, and the revoke button is always one click away.
   */
  async createLink(
    docId: string,
    permission: SharePermission,
    expiresInMs: number,
    requiresAuth: boolean,
    passphraseHint: string | null,
  ): Promise<ShareLink> {
    const uid = this.requireUid();
    await this.assertOwner(docId, uid);

    const link: ShareLink = {
      id: newSyncId('link'),
      docId,
      ownerId: uid,
      permission,
      createdAt: Date.now(),
      expiresAt: expiresInMs > 0 ? Date.now() + expiresInMs : 0,
      revokedAt: 0,
      openCount: 0,
      lastOpenedAt: 0,
      requiresAuth,
      passphraseHint,
    };

    await setDoc(doc(this.firestore, SHARED_COLLECTIONS.links, link.id), { ...link }, { merge: true });

    await this.writeAudit(docId, {
      action: 'link-created',
      permission,
      linkId: link.id,
      detail: expiresInMs > 0 ? `expires in ${Math.round(expiresInMs / 86400000)} day(s)` : 'never expires',
    });

    return link;
  }

  /**
   * Revokes a link. The record is kept with `revokedAt` set rather than deleted,
   * because the audit trail references it and a deleted record would leave a
   * dangling reference that looks like tampering.
   */
  async revokeLink(docId: string, linkId: string): Promise<void> {
    const uid = this.requireUid();
    await this.assertOwner(docId, uid);
    await setDoc(
      doc(this.firestore, SHARED_COLLECTIONS.links, linkId),
      { revokedAt: Date.now() },
      { merge: true },
    );
    await this.writeAudit(docId, {
      action: 'link-revoked',
      permission: null,
      linkId,
      detail: '',
    });
  }

  /** Lists every link for a document, newest first. */
  async listLinks(docId: string): Promise<ShareLink[]> {
    try {
      const snap = await getDocs(
        query(
          collection(this.firestore, SHARED_COLLECTIONS.links),
          where('docId', '==', docId),
          orderBy('createdAt', 'desc'),
          fsLimit(100),
        ),
      );
      return snap.docs.map((entry) => entry.data() as unknown as ShareLink);
    } catch {
      return [];
    }
  }

  /** The shareable URL for a link. */
  linkUrl(link: ShareLink): string {
    const base = this.options.baseUrl.replace(/\/$/, '');
    const prefix = this.options.sharePath ?? '/share';
    return `${base}${prefix}/${link.id}`;
  }

  /**
   * Resolves a link id, incrementing its open counter and recording the access.
   *
   * This runs for signed-out viewers too, so it must not require a uid. It does
   * require the link record to be publicly readable, which is why the security
   * rules grant `allow get: if true` on `shared_links` — and why that is safe:
   * the record contains a docId and a permission, no content.
   */
  async resolveLink(linkId: string): Promise<ResolvedLink> {
    const ref = doc(this.firestore, SHARED_COLLECTIONS.links, linkId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      throw new ShareError('This link does not exist.', 'missing-document');
    }
    const link = snap.data() as unknown as ShareLink;
    const now = Date.now();
    const expired = link.expiresAt > 0 && now > link.expiresAt;
    const revoked = link.revokedAt > 0;

    if (!expired && !revoked) {
      // Fire-and-forget: a failed counter update must not block the viewer.
      void setDoc(
        ref,
        { openCount: link.openCount + 1, lastOpenedAt: now },
        { merge: true },
      );
      void this.writeAudit(link.docId, {
        action: 'link-opened',
        permission: link.permission,
        linkId,
        detail: this.options.uid ?? 'anonymous',
      });
    }

    return {
      link,
      docId: link.docId,
      url: this.linkUrl(link),
      expired,
      revoked,
    };
  }

  /** True when a link is currently usable. */
  isLinkLive(link: ShareLink): boolean {
    if (link.revokedAt > 0) return false;
    if (link.expiresAt > 0 && Date.now() > link.expiresAt) return false;
    return true;
  }

  // -------------------------------------------------------------------------
  // Audit trail
  // -------------------------------------------------------------------------

  /** Appends an audit event. Append-only; there is no update or delete path. */
  async writeAudit(
    docId: string,
    payload: {
      action: AuditAction;
      permission: SharePermission | null;
      linkId: string | null;
      detail: string;
    },
  ): Promise<AuditEvent | null> {
    const event: AuditEvent = {
      id: newSyncId('evt'),
      docId,
      uid: this.options.uid ?? 'unknown',
      deviceId: this.options.deviceId,
      action: payload.action,
      permission: payload.permission,
      linkId: payload.linkId,
      detail: payload.detail,
      at: Date.now(),
      ip: null, // filled in server-side by /api/notes/share if it is deployed
    };

    try {
      await setDoc(
        doc(
          this.firestore,
          SHARED_COLLECTIONS.heads,
          docId,
          SHARED_SUBCOLLECTIONS.audit,
          event.id,
        ),
        { ...event, createdAt: serverTimestamp() },
        { merge: true },
      );
      return event;
    } catch (error) {
      // The audit write is important but must never block the user's action.
      // Surface it in the console and let the caller continue.
      console.warn('[notes/share] audit write failed:', (error as Error).message);
      return null;
    }
  }

  /** Reads the audit trail, newest first. */
  async listAudit(docId: string, limit = 100): Promise<AuditEvent[]> {
    try {
      const snap = await getDocs(
        query(
          collection(
            this.firestore,
            SHARED_COLLECTIONS.heads,
            docId,
            SHARED_SUBCOLLECTIONS.audit,
          ),
          orderBy('at', 'desc'),
          fsLimit(limit),
        ),
      );
      return snap.docs.map((entry) => entry.data() as unknown as AuditEvent);
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // Live subscriptions
  // -------------------------------------------------------------------------

  /**
   * Subscribes to the collaborator list for a document. Uses `onSnapshot` so a
   * collaborator removed by the owner disappears from the list immediately,
   * rather than on next page load.
   */
  subscribeAcl(
    docId: string,
    onChange: (collaborators: Collaborator[]) => void,
    onError: (error: Error) => void = () => undefined,
  ): FirestoreUnsubscribe {
    this.aclUnsubscribe?.();
    try {
      this.aclUnsubscribe = onSnapshot(
        collection(this.firestore, SHARED_COLLECTIONS.heads, docId, SHARED_SUBCOLLECTIONS.acl),
        (snap) => {
          onChange(
            snap.docs
              .map((entry) => entry.data() as unknown as Collaborator)
              .sort((a, b) => b.addedAt - a.addedAt),
          );
        },
        (error) => onError(error as Error),
      );
    } catch (error) {
      onError(error as Error);
    }
    return () => {
      this.aclUnsubscribe?.();
      this.aclUnsubscribe = null;
    };
  }

  /** Subscribes to the link list for a document. */
  subscribeLinks(
    docId: string,
    onChange: (links: ShareLink[]) => void,
    onError: (error: Error) => void = () => undefined,
  ): FirestoreUnsubscribe {
    this.linkUnsubscribe?.();
    try {
      this.linkUnsubscribe = onSnapshot(
        query(
          collection(this.firestore, SHARED_COLLECTIONS.links),
          where('docId', '==', docId),
        ),
        (snap) => {
          onChange(
            snap.docs
              .map((entry) => entry.data() as unknown as ShareLink)
              .sort((a, b) => b.createdAt - a.createdAt),
          );
        },
        (error) => onError(error as Error),
      );
    } catch (error) {
      onError(error as Error);
    }
    return () => {
      this.linkUnsubscribe?.();
      this.linkUnsubscribe = null;
    };
  }

  /** Subscribes to the audit trail for a document. */
  subscribeAudit(
    docId: string,
    onChange: (events: AuditEvent[]) => void,
    onError: (error: Error) => void = () => undefined,
  ): FirestoreUnsubscribe {
    this.auditUnsubscribe?.();
    try {
      this.auditUnsubscribe = onSnapshot(
        query(
          collection(
            this.firestore,
            SHARED_COLLECTIONS.heads,
            docId,
            SHARED_SUBCOLLECTIONS.audit,
          ),
          orderBy('at', 'desc'),
          fsLimit(100),
        ),
        (snap) => {
          onChange(snap.docs.map((entry) => entry.data() as unknown as AuditEvent));
        },
        (error) => onError(error as Error),
      );
    } catch (error) {
      onError(error as Error);
    }
    return () => {
      this.auditUnsubscribe?.();
      this.auditUnsubscribe = null;
    };
  }

  /** Reads the current permission of a user on a document. */
  async permissionFor(docId: string, uid: string): Promise<SharePermission | null> {
    try {
      const head = await getDoc(doc(this.firestore, SHARED_COLLECTIONS.heads, docId));
      if (!head.exists()) return null;
      const data = head.data() as { ownerId?: string; editors?: string[] };
      if (data.ownerId === uid) return 'edit';
      const acl = await getDoc(
        doc(
          this.firestore,
          SHARED_COLLECTIONS.heads,
          docId,
          SHARED_SUBCOLLECTIONS.acl,
          uid,
        ),
      );
      if (!acl.exists()) return null;
      return (acl.data() as { permission?: SharePermission }).permission ?? 'view';
    } catch {
      return null;
    }
  }

  /** Throws unless the caller owns the shared document. */
  private async assertOwner(docId: string, uid: string): Promise<void> {
    const head = await getDoc(doc(this.firestore, SHARED_COLLECTIONS.heads, docId));
    if (!head.exists()) {
      throw new ShareError('This note has not been shared yet.', 'not-shared');
    }
    if (head.data().ownerId !== uid) {
      throw new ShareError('Only the owner can change sharing settings.', 'not-owner');
    }
  }

  /** Disposes every live subscription. */
  dispose(): void {
    for (const unsubscribe of this.listeners.values()) {
      try {
        unsubscribe();
      } catch {
        // Teardown must never throw.
      }
    }
    this.listeners.clear();
    this.aclUnsubscribe?.();
    this.linkUnsubscribe?.();
    this.auditUnsubscribe?.();
    this.aclUnsubscribe = null;
    this.linkUnsubscribe = null;
    this.auditUnsubscribe = null;
  }
}

// ---------------------------------------------------------------------------
// Clipboard and URL helpers
// ---------------------------------------------------------------------------

/** The expiry options offered in the share dialog. */
export const EXPIRY_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: 'Never', ms: 0 },
  { label: '1 day', ms: 24 * 60 * 60 * 1000 },
  { label: '7 days', ms: 7 * 24 * 60 * 60 * 1000 },
  { label: '30 days', ms: 30 * 24 * 60 * 60 * 1000 },
  { label: '90 days', ms: 90 * 24 * 60 * 60 * 1000 },
];

/**
 * Copies text to the clipboard.
 *
 * The Clipboard API requires a secure context and can be denied by permissions
 * policy. We fall back to a hidden textarea plus `execCommand`, and if both fail
 * we return false rather than pretending the copy worked. The UI then shows the
 * text in a selectable field so the user can copy it themselves.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  try {
    if (typeof document === 'undefined') return false;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Parses a share URL back into a link id.
 * Accepts a bare id, a `/share/{id}` path, or a full URL.
 */
export function parseShareReference(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const bare = trimmed.replace(/^[a-z]+:/i, '').replace(/\?.*$/, '').replace(/\/+$/, '');
  const segments = bare.split('/').filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return null;
  if (!/^[A-Za-z0-9_.~-]{6,64}$/.test(last)) return null;
  return last;
}

/**
 * Writes a share announcement into a note's body as a real, readable block, so
 * a shared note carries its own context for the next person who opens it.
 */
export function shareAnnouncementBlock(
  linkUrl: string,
  permission: SharePermission,
  expiresAt: number,
): string {
  const expiry = expiresAt > 0 ? new Date(expiresAt).toISOString().slice(0, 10) : 'never';
  return [
    '',
    '---',
    '',
    `**Shared link** (${PERMISSION_LABEL[permission].toLowerCase()}, expires ${expiry})`,
    '',
    linkUrl,
    '',
    '> Anyone with this link can open the note at the permission shown above. Revoke it from the share panel to stop access.',
    '',
  ].join('\n');
}
