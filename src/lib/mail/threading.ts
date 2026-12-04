/**
 * Xakteir Mail — Conversation reconstruction (RFC 5322 §3.6.4)
 * ============================================================================
 * Threads are rebuilt from the real `References` chain and `In-Reply-To` parent
 * pointer, using the JWZ algorithm shape:
 *
 *   1. every message id becomes a container
 *   2. a `References` list that does not yet exist is back-filled with empty
 *      placeholder containers so gaps in the chain do not split a conversation
 *   3. the first reference becomes the child of the next, the last reference
 *      becomes the parent of this message
 *   4. `In-Reply-To` is used when it is not already implied by `References`
 *   5. roots with no parent are empty-subject conversation seeds
 *   6. messages that arrive with no usable header are unioned by a normalised
 *      subject + participant fingerprint, so a stripped-header message still
 *      lands in the right conversation
 *
 * Because `threadId` is stored denormalised on every message, the list view
 * never has to run this; this module is what keeps that stored value correct on
 * the server (`/api/mail/sync`) and in the native engine.
 */

import { extractMessageIds } from "./mime";
import { registrableDomain } from "./address";
import type { MailAddress, MailThread, MailMessage } from "./types";

/** A node in the reconstructed conversation tree. */
export interface ThreadContainer {
  id: string;
  messageIds: string[];
  /** Direct children containers. */
  children: ContainerId[];
  parent: ContainerId | null;
  /** True for placeholder nodes back-filled from a References chain. */
  placeholder: boolean;
  /** Email addresses seen anywhere in this subtree. */
  participants: Set<string>;
  /** Replies that expect a response, used by the priority model. */
  awaitingReplyCount: number;
  unreadCount: number;
  attachmentCount: number;
  star: boolean;
  pin: boolean;
  labelIds: Set<string>;
  latestAt: number;
  oldestAt: number;
}

type ContainerId = string;

export interface ThreadableInput {
  id: string;
  internetMessageId: string;
  references: string[];
  inReplyTo: string | null;
  subject: string;
  sentAt: number;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  isRead: boolean;
  isStarred: boolean;
  isPinned: boolean;
  labels: string[];
  attachmentCount: number;
  awaitingReply: boolean;
  isDeleted: boolean;
}

export interface ReconstructedThread {
  threadId: string;
  rootMessageId: string;
  /** Ordered oldest-first. */
  messageIds: string[];
  participants: MailAddress[];
  subject: string;
  latestAt: number;
  oldestAt: number;
  unreadCount: number;
  hasAttachments: boolean;
  star: boolean;
  pin: boolean;
  labelIds: string[];
  awaitingReplyCount: number;
}

/**
 * Strips reply/forward prefixes and normalises whitespace and case so subject
 * based unioning is stable. `Re: Fwd: Re[2]:` all collapse to the base subject.
 */
export function normaliseThreadSubject(subject: string): string {
  let s = (subject ?? "").trim();
  for (let guard = 0; guard < 12; guard += 1) {
    const next = s.replace(/^\s*(re|aw|fw|fwd|wg|sv|vs|antw|res|odp|r|tr)\s*(\[\d+\])?\s*[:\-]\s*/i, "");
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Deterministic fingerprint used as the fallback union key. Same participants
 * plus same normalised subject yields the same seed conversation.
 */
export function subjectUnionSeed(messages: ThreadableInput[]): string {
  const participants = new Set<string>();
  for (const m of messages) {
    participants.add(m.from.address.toLowerCase());
    for (const r of m.to) participants.add(r.address.toLowerCase());
  }
  const sorted = Array.from(participants).sort();
  return `subj:${normaliseThreadSubject(messages[0]?.subject ?? "")}|${sorted.join(",")}`;
}

/** Stable, collision-resistant thread id derived from its root message id. */
export function threadIdFromRoot(rootMessageId: string): string {
  const normalised = (rootMessageId || "").replace(/[^A-Za-z0-9@._-]/g, "");
  if (!normalised) return "th_0";
  if (normalised.length <= 120) return `th_${normalised}`;
  // FNV-1a keeps the id short while staying deterministic across surfaces.
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalised.length; i += 1) {
    hash ^= normalised.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `th_${hash.toString(36)}`;
}

/**
 * Full JWZ reconstruction. Returns one `ReconstructedThread` per conversation.
 * `messages` may arrive in any order and may contain multiple roots that later
 * turn out to be the same conversation.
 */
export function reconstructThreads(messages: ThreadableInput[]): ReconstructedThread[] {
  const containers = new Map<ContainerId, ThreadContainer>();
  const byDocId = new Map<string, ContainerId>();

  const makeContainer = (id: ContainerId, placeholder: boolean): ThreadContainer => {
    let c = containers.get(id);
    if (!c) {
      c = {
        id,
        messageIds: [],
        children: [],
        parent: null,
        placeholder,
        participants: new Set<string>(),
        awaitingReplyCount: 0,
        unreadCount: 0,
        attachmentCount: 0,
        star: false,
        pin: false,
        labelIds: new Set<string>(),
        latestAt: 0,
        oldestAt: Number.MAX_SAFE_INTEGER,
      };
      containers.set(id, c);
    }
    return c;
  };

  const link = (child: ContainerId, parent: ContainerId) => {
    const childContainer = makeContainer(child, false);
    const parentContainer = makeContainer(parent, true);
    if (childContainer.parent === parent) return;
    // Cycle guard: a corrupt or hostile References chain (A points at B while
    // B already points at A) would leave every container with a parent, so
    // groupRoots would find no roots and drop the whole conversation. Refuse
    // the closing edge and let `child` stay a root instead.
    {
      let cursor: ContainerId | null = parent;
      const seen = new Set<ContainerId>();
      while (cursor !== null && !seen.has(cursor)) {
        if (cursor === child) return;
        seen.add(cursor);
        cursor = containers.get(cursor)?.parent ?? null;
      }
    }
    if (childContainer.parent !== null) {
      const old = containers.get(childContainer.parent);
      if (old) old.children = old.children.filter((c) => c !== child);
    }
    childContainer.parent = parent;
    if (!parentContainer.children.includes(child)) parentContainer.children.push(child);
  };

  const docIdToKey = (m: ThreadableInput): ContainerId =>
    m.internetMessageId && m.internetMessageId.startsWith("<") ? m.internetMessageId : `doc:${m.id}`;

  // -- Pass 1: create containers, back-fill placeholder chains -----------------
  for (const m of messages) {
    const key = docIdToKey(m);
    byDocId.set(m.id, key);
    const container = makeContainer(key, false);

    // Walk the references list, creating any missing ancestor containers so a
    // partially delivered chain still keeps its messages together.
    let previous: ContainerId | null = null;
    for (const ref of m.references) {
      const refKey = extractMessageIds(ref)[0] ?? ref;
      const refContainer = makeContainer(refKey, true);
      if (previous !== null) link(previous, refKey);
      previous = refKey;
    }

    if (previous !== null && previous !== key) link(key, previous);
    else if (previous === null && m.inReplyTo) {
      const parentKey = extractMessageIds(m.inReplyTo)[0] ?? m.inReplyTo;
      link(key, parentKey);
    }

    container.placeholder = false;
  }

  // -- Pass 2: accumulate aggregate state up the tree -------------------------
  for (const m of messages) {
    const key = byDocId.get(m.id);
    if (!key) continue;
    const container = containers.get(key);
    if (!container) continue;
    if (!container.messageIds.includes(m.id)) container.messageIds.push(m.id);
    container.participants.add(m.from.address.toLowerCase());
    for (const r of m.to) container.participants.add(r.address.toLowerCase());
    for (const c of m.cc) container.participants.add(c.address.toLowerCase());
    if (!m.isRead) container.unreadCount += 1;
    if (m.isStarred) container.star = true;
    if (m.isPinned) container.pin = true;
    if (m.awaitingReply) container.awaitingReplyCount += 1;
    container.attachmentCount += m.attachmentCount;
    for (const label of m.labels) container.labelIds.add(label);
    container.latestAt = Math.max(container.latestAt, m.sentAt);
    container.oldestAt = Math.min(container.oldestAt, m.sentAt);
  }

  // Fold descendant aggregates up into each ancestor so root-level reads are O(1).
  const byId = new Map(messages.map((m) => [m.id, m]));
  const ordered = Array.from(containers.values()).sort((a, b) => a.latestAt - b.latestAt);
  for (const container of ordered) {
    const descendants = collectDescendants(container, containers);
    for (const child of descendants) {
      for (const p of containers.get(child)!.participants) container.participants.add(p);
      container.unreadCount += containers.get(child)!.unreadCount;
      container.star ||= containers.get(child)!.star;
      container.pin ||= containers.get(child)!.pin;
      container.awaitingReplyCount += containers.get(child)!.awaitingReplyCount;
      container.attachmentCount += containers.get(child)!.attachmentCount;
      container.latestAt = Math.max(container.latestAt, containers.get(child)!.latestAt);
      container.oldestAt = Math.min(container.oldestAt, containers.get(child)!.oldestAt);
      for (const l of containers.get(child)!.labelIds) container.labelIds.add(l);
    }
  }

  // -- Pass 3: subject-based unioning for orphaned clusters --------------------
  const clusters = groupRoots(messages, containers);

  const threads: ReconstructedThread[] = [];
  const consumed = new Set<string>();

  for (const cluster of clusters) {
    // A cluster holds ROOT container keys, but a container only stores its own
    // message — replies live in their own (non-root) containers. Collecting the
    // whole subtree here is what puts the replies into the thread; flat-mapping
    // the roots' `messageIds` directly would emit threads that contain only the
    // first message and silently drop every reply from counts and ordering.
    const clusterDocIds = cluster.flatMap((c) => collectClusterDocIds(c, containers));
    const members = clusterDocIds
      .filter((id) => !consumed.has(id))
      .map((id) => byId.get(id))
      .filter((m): m is ThreadableInput => Boolean(m) && !m.isDeleted);

    if (members.length === 0) continue;

    for (const id of clusterDocIds) consumed.add(id);

    const rootKey = cluster[0];
    const rootContainer = containers.get(rootKey)!;

    members.sort((a, b) => a.sentAt - b.sentAt);
    const rootMessage = members[0];
    const subject = pickThreadSubject(members);

    threads.push({
      threadId: threadIdFromRoot(rootContainer.messageIds[0] ?? rootKey),
      rootMessageId: rootMessage.id,
      messageIds: members.map((m) => m.id),
      participants: buildParticipantList(members),
      subject,
      latestAt: Math.max(...members.map((m) => m.sentAt)),
      oldestAt: Math.min(...members.map((m) => m.sentAt)),
      unreadCount: members.filter((m) => !m.isRead).length,
      hasAttachments: members.some((m) => m.attachmentCount > 0),
      star: members.some((m) => m.isStarred),
      pin: members.some((m) => m.isPinned),
      labelIds: Array.from(new Set(members.flatMap((m) => m.labels))),
      awaitingReplyCount: members.filter((m) => m.awaitingReply).length,
    });
  }

  threads.sort((a, b) => b.latestAt - a.latestAt);
  return threads;
}

function collectDescendants(container: ThreadContainer, all: Map<ContainerId, ThreadContainer>): ContainerId[] {
  const out: ContainerId[] = [];
  const stack = [...container.children];
  const seen = new Set<ContainerId>();
  while (stack.length > 0) {
    const next = stack.pop() as ContainerId;
    if (seen.has(next)) continue;
    seen.add(next);
    const child = all.get(next);
    if (!child) continue;
    out.push(next);
    stack.push(...child.children);
  }
  return out;
}

/**
 * Finds root containers, then merges roots that share a subject+participant
 * fingerprint. This is the pass that rescues a conversation whose first message
 * never reached us, or whose headers were stripped in transit.
 */
function groupRoots(
  messages: ThreadableInput[],
  containers: Map<ContainerId, ThreadContainer>,
): ContainerId[][] {
  const roots: ContainerId[] = [];
  for (const [key, container] of containers) {
    if (container.parent === null) roots.push(key);
  }
  roots.sort((a, b) => (containers.get(a)!.oldestAt) - (containers.get(b)!.oldestAt));

  const bucket = new Map<string, ContainerId[]>();
  const clusters: ContainerId[][] = [];

  for (const root of roots) {
    const container = containers.get(root)!;
    const docIds = collectClusterDocIds(root, containers);
    const members = docIds
      .map((id) => messages.find((m) => m.id === id))
      .filter((m): m is ThreadableInput => Boolean(m));
    if (members.length === 0) continue;

    const subject = normaliseThreadSubject(members[0].subject);
    if (subject.length === 0) {
      clusters.push([root]);
      continue;
    }

    const participants = new Set<string>();
    for (const m of members) {
      participants.add(m.from.address.toLowerCase());
      for (const r of m.to) participants.add(r.address.toLowerCase());
    }
    const key = `subj:${subject}|${Array.from(participants).sort().join(",")}`;

    const existing = bucket.get(key);
    if (existing) {
      existing.push(root);
    } else {
      const created = [root];
      bucket.set(key, created);
      clusters.push(created);
    }
  }
  return clusters;
}

function collectClusterDocIds(root: ContainerId, containers: Map<ContainerId, ThreadContainer>): string[] {
  const out: string[] = [];
  const stack: ContainerId[] = [root];
  const seen = new Set<ContainerId>();
  while (stack.length > 0) {
    const key = stack.pop() as ContainerId;
    if (seen.has(key)) continue;
    seen.add(key);
    const container = containers.get(key);
    if (!container) continue;
    out.push(...container.messageIds);
    stack.push(...container.children);
  }
  return out;
}

/** Picks the most informative subject: prefer the longest non-empty base form. */
export function pickThreadSubject(members: ThreadableInput[]): string {
  let best = "";
  let bestScore = -1;
  for (const m of members) {
    const subject = (m.subject ?? "").trim();
    if (!subject) continue;
    const isForwardPrefix = /^(re|aw|fw|fwd|wg):/i.test(subject);
    const score = normaliseThreadSubject(subject).length + (isForwardPrefix ? 0 : 25);
    if (score > bestScore) {
      bestScore = score;
      best = subject;
    }
  }
  if (best) return best;
  return members[0]?.subject ?? "";
}

/**
 * Builds a participant list for display: one entry per human, grouped so that
 * `alice@x.com` and `Alice <alice@x.com>` do not appear twice.
 */
export function buildParticipantList(members: ThreadableInput[]): MailAddress[] {
  const byAddress = new Map<string, MailAddress>();
  const counts = new Map<string, number>();

  for (const m of members) {
    const key = m.from.address.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const existing = byAddress.get(key);
    if (!existing || (!existing.name && m.from.name)) {
      byAddress.set(key, { ...m.from });
    }
  }

  return Array.from(byAddress.entries())
    // Sort by how often each person wrote, most recent voice first. The counts
    // map IS the point of this function — subtracting the address objects
    // themselves would produce NaN and silently fall back to alphabetical.
    .sort((a, b) => (counts.get(b[0]) ?? 0) - (counts.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))
    .map(([, addr]) => addr);
}

/** Materialises the stored `MailThread` row from a reconstruction result. */
export function toThreadRecord(
  ownerUid: string,
  accountId: string,
  thread: ReconstructedThread,
  messagesById: Map<string, MailMessage>,
  revision: number,
  now: number,
): MailThread {
  const last = messagesById.get(thread.messageIds[thread.messageIds.length - 1] ?? "");
  const first = messagesById.get(thread.messageIds[0] ?? "");
  return {
    id: thread.threadId,
    ownerUid,
    accountId,
    subject: thread.subject,
    messageCount: thread.messageIds.length,
    unreadCount: thread.unreadCount,
    hasAttachments: thread.hasAttachments,
    isStarred: thread.star,
    isPinned: thread.pin,
    labels: thread.labelIds,
    category: first?.category ?? "primary",
    participants: thread.participants,
    latestMessageId: last?.id ?? thread.rootMessageId,
    latestAt: thread.latestAt,
    oldestAt: thread.oldestAt,
    priorityScore: last?.priorityScore ?? 0,
    lastSenderAddress: last?.from.address ?? "",
    lastSenderName: last?.from.name ?? last?.from.address ?? "",
    snippet: (last?.snippet ?? "").slice(0, 240),
    revision,
    updatedAt: now,
    deletedAt: null,
  };
}

/** True when the address has ever written to this account (contact strength). */
export function isKnownParticipant(address: string, known: Set<string>): boolean {
  return known.has((address || "").toLowerCase());
}

/** Organisation bucket used by the priority model's relationship signal. */
export function participantOrganisation(address: MailAddress): string {
  return registrableDomain(address.domain);
}
