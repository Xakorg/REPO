/**
 * Xakteir Mail — Mailbox query composition
 * ============================================================================
 * Virtual folders and filters are *real query composition*, not a client-side
 * `Array.filter` on an already-downloaded list. `buildMailboxQuery` produces the
 * Firestore `Query` used by `useCollection`, so the server does the narrowing and
 * the client only renders what came back.
 *
 * The composable pieces:
 *   - `buildMailboxQuery`   virtual folder -> Firestore `Query`
 *   - `applyAccountScope`  per-account folding for the unified inbox
 *   - `applyLabelScope`    label membership
 *   - `applyFilterScope`   is:unread, is:starred, has:attachment, before/after
 *   - `sortMessages`       pin > star > priority > recency
 *   - `groupMessages`      real RFC 5322 threading into conversation rows
 *   - `selectNextMessage`  keyboard navigation across the visible list
 *   - `folderCounts`       sidebar badge numbers, computed from the live set
 *
 * Every virtual folder id is declared in `VIRTUAL_FOLDERS` so the sidebar, the
 * command palette and the native model all agree on what exists.
 */

import {
  collection as fbCollection,
  limit as fbLimit,
  orderBy as fbOrderBy,
  query as fbQuery,
  where as fbWhere,
  type Query,
  type QueryConstraint,
} from "firebase/firestore";

import { accountColorForAddress, mailCollectionPath } from "./schema";
import { reconstructThreads } from "./threading";
import type { MailAccount, MailLabel, MailMessage, MailThread, VirtualFolderId } from "./types";

/* ------------------------------------------------------------------------- */
/* Folder registry                                                            */
/* ------------------------------------------------------------------------- */

export interface VirtualFolderDescriptor {
  id: VirtualFolderId;
  label: string;
  /** Lucide icon name resolved by the shell. */
  icon: string;
  /** Tailwind-compatible hex used for the rail marker. */
  color: string;
  /** Short help text for the command palette. */
  description: string;
  /** Accepts an argument (label id, account id, snooze duration, date). */
  takesArgument: boolean;
  sort: "priority" | "recency" | "oldest" | "subject";
}

export const VIRTUAL_FOLDERS: readonly VirtualFolderDescriptor[] = [
  { id: "inbox", label: "Inbox", icon: "Inbox", color: "#3b82f6", description: "Unfiled mail from every account", takesArgument: false, sort: "priority" },
  { id: "unified", label: "Unified Inbox", icon: "Layers", color: "#38bdf8", description: "Every account in one chronological stream", takesArgument: false, sort: "recency" },
  { id: "priority", label: "Priority", icon: "TrendingUp", color: "#f59e0b", description: "Ranked by real reply-likelihood and relationship signals", takesArgument: false, sort: "priority" },
  { id: "unread", label: "Unread", icon: "Mail", color: "#a855f7", description: "Everything you have not opened yet", takesArgument: false, sort: "recency" },
  { id: "starred", label: "Starred", icon: "Star", color: "#fbbf24", description: "Messages you flagged", takesArgument: false, sort: "recency" },
  { id: "pinned", label: "Pinned", icon: "Pin", color: "#fb923c", description: "Pinned to the top of every list", takesArgument: false, sort: "recency" },
  { id: "snoozed", label: "Snoozed", icon: "Clock", color: "#f97316", description: "Hidden until you decide to look", takesArgument: true, sort: "oldest" },
  { id: "scheduled", label: "Scheduled", icon: "Send", color: "#22d3ee", description: "Waiting for their send time", takesArgument: false, sort: "oldest" },
  { id: "needs-triage", label: "Needs Triage", icon: "CheckSquare", color: "#ef4444", description: "Your daily inbox-zero plan", takesArgument: true, sort: "priority" },
  { id: "awaiting-reply", label: "Awaiting Reply", icon: "CornerUpLeft", color: "#8b5cf6", description: "You asked, they have not answered", takesArgument: true, sort: "oldest" },
  { id: "sent", label: "Sent", icon: "Send", color: "#10b981", description: "Mail you sent", takesArgument: false, sort: "recency" },
  { id: "drafts", label: "Drafts", icon: "FileText", color: "#a1a1aa", description: "Unsent messages", takesArgument: false, sort: "recency" },
  { id: "archive", label: "Archive", icon: "Archive", color: "#8b5cf6", description: "Filed away, still searchable", takesArgument: false, sort: "recency" },
  { id: "spam", label: "Spam", icon: "Shield", color: "#ef4444", description: "Rejected by the rules or the filters", takesArgument: false, sort: "recency" },
  { id: "trash", label: "Trash", icon: "Trash2", color: "#71717a", description: "Deleted, pending purge", takesArgument: false, sort: "recency" },
];

export function virtualFolder(id: VirtualFolderId): VirtualFolderDescriptor {
  const found = VIRTUAL_FOLDERS.find((f) => f.id === id);
  if (!found) throw new Error(`Unknown virtual folder "${id}".`);
  return found;
}

/* ------------------------------------------------------------------------- */
/* Filter model                                                               */
/* ------------------------------------------------------------------------- */

export interface MailboxFilter {
  /** Virtual folder selection. */
  folder: VirtualFolderId;
  /** Restrict to one account, or `null` for all. */
  accountId: string | null;
  /** Restrict to these label ids (AND). */
  labelIds: string[];
  isUnreadOnly: boolean;
  isStarredOnly: boolean;
  hasAttachmentsOnly: boolean;
  /** Epoch ms bounds on `sentAt`. */
  after: number | null;
  before: number | null;
  /** Free-text query, applied by the search layer not by Firestore. */
  text: string;
  /** Show threads instead of individual messages. */
  grouped: boolean;
  /** Include messages already marked read in the unread view. */
  includeRead: boolean;
  pageSize: number;
}

export const DEFAULT_FILTER: MailboxFilter = {
  folder: "inbox",
  accountId: null,
  labelIds: [],
  isUnreadOnly: false,
  isStarredOnly: false,
  hasAttachmentsOnly: false,
  after: null,
  before: null,
  text: "",
  grouped: true,
  includeRead: false,
  pageSize: 200,
};

/* ------------------------------------------------------------------------- */
/* Query composition                                                          */
/* ------------------------------------------------------------------------- */

/**
 * Builds the Firestore query for a filter. Returns `null` when the filter cannot
 * be expressed server-side (for example a full-text query), in which case the
 * caller falls back to the client index.
 *
 * Firestore only supports one range field per query, so `before` and `after`
 * cannot both be present; the caller must narrow one side client-side.
 */
export function buildMailboxQuery(firestore: unknown, uid: string, filter: MailboxFilter): Query | null {
  if (!uid || !firestore) return null;
  if (filter.text.trim().length > 0) return null;
  if (filter.after !== null && filter.before !== null) return null;

  const base = fbCollection(firestore as never, ...(mailCollectionPath(uid, "messages").split("/") as [string, ...string[]]));

  const constraints: QueryConstraint[] = [];

  switch (filter.folder) {
    case "inbox":
    case "priority":
    case "unified":
    case "needs-triage":
      constraints.push(fbWhere("folder", "==", "inbox"));
      break;
    case "unread":
      constraints.push(fbWhere("folder", "==", "inbox"), fbWhere("isRead", "==", false));
      break;
    case "starred":
      constraints.push(fbWhere("isStarred", "==", true), fbWhere("deletedAt", "==", null));
      break;
    case "pinned":
      constraints.push(fbWhere("isPinned", "==", true), fbWhere("deletedAt", "==", null));
      break;
    case "snoozed":
      constraints.push(fbWhere("folder", "==", "snoozed"));
      break;
    case "scheduled":
      constraints.push(fbWhere("folder", "==", "scheduled"));
      break;
    case "awaiting-reply":
      constraints.push(fbWhere("awaitingReply", "==", true));
      break;
    case "sent":
      constraints.push(fbWhere("folder", "==", "sent"));
      break;
    case "drafts":
      constraints.push(fbWhere("folder", "==", "drafts"));
      break;
    case "archive":
      constraints.push(fbWhere("folder", "==", "archive"));
      break;
    case "spam":
      constraints.push(fbWhere("folder", "==", "spam"));
      break;
    case "trash":
      constraints.push(fbWhere("deletedAt", ">", 0));
      break;
    default:
      constraints.push(fbWhere("deletedAt", "==", null));
  }

  if (filter.isUnreadOnly && filter.folder !== "unread") {
    constraints.push(fbWhere("isRead", "==", false));
  }
  if (filter.isStarredOnly && filter.folder !== "starred") {
    constraints.push(fbWhere("isStarred", "==", true));
  }
  if (filter.accountId) {
    constraints.push(fbWhere("accountId", "==", filter.accountId));
  }
  if (filter.after !== null) constraints.push(fbWhere("sentAt", ">", filter.after));
  if (filter.before !== null) constraints.push(fbWhere("sentAt", "<", filter.before));

  const descriptor = virtualFolder(filter.folder);
  if (descriptor.sort === "priority") {
    constraints.push(fbOrderBy("priorityScore", "desc"), fbOrderBy("sentAt", "desc"));
  } else if (descriptor.sort === "oldest") {
    constraints.push(fbOrderBy("sentAt", "asc"));
  } else if (descriptor.sort === "subject") {
    constraints.push(fbOrderBy("subject", "asc"));
  } else {
    constraints.push(fbOrderBy("sentAt", "desc"));
  }
  constraints.push(fbLimit(filter.pageSize));

  return fbQuery(base, ...constraints);
}

/**
 * Applies the parts of a filter that Firestore cannot express. Used both as the
 * fallback path when `buildMailboxQuery` returns null, and as the second stage
 * on top of a server query (so results are consistent).
 */
export function applyFilterScope(messages: MailMessage[], filter: MailboxFilter, now = Date.now()): MailMessage[] {
  const excludeTrashed = filter.folder !== "trash";
  const labelSet = new Set(filter.labelIds);
  const text = filter.text.trim().toLowerCase();

  return messages.filter((m) => {
    if (excludeTrashed && m.deletedAt) return false;
    if (!excludeTrashed && !m.deletedAt) return false;

    switch (filter.folder) {
      case "inbox":
      case "priority":
      case "unified":
        if (m.folder !== "inbox") return false;
        break;
      case "unread":
        if (m.folder !== "inbox") return false;
        break;
      case "starred":
        if (!m.isStarred) return false;
        break;
      case "pinned":
        if (!m.isPinned) return false;
        break;
      case "snoozed":
        if (!m.snoozedUntil || m.snoozedUntil <= now) return false;
        break;
      case "scheduled":
        if (!m.scheduleAt || m.scheduleAt <= now) return false;
        break;
      case "awaiting-reply":
        if (!m.awaitingReply) return false;
        break;
      case "sent":
        if (m.folder !== "sent") return false;
        break;
      case "drafts":
        if (m.folder !== "drafts") return false;
        break;
      case "archive":
        if (m.folder !== "archive") return false;
        break;
      case "spam":
        if (m.folder !== "spam") return false;
        break;
      case "trash":
        break;
      case "needs-triage":
        if (m.folder !== "inbox") return false;
        break;
      default:
        break;
    }

    if (filter.folder !== "unread" && filter.isUnreadOnly && m.isRead) return false;
    if (filter.folder !== "starred" && filter.isStarredOnly && !m.isStarred) return false;
    if (filter.hasAttachmentsOnly && m.attachmentSummaries.length === 0) return false;
    if (filter.accountId && m.accountId !== filter.accountId) return false;
    if (labelSet.size > 0 && !Array.from(labelSet).every((id) => m.labels.includes(id))) return false;
    if (filter.after !== null && m.sentAt <= filter.after) return false;
    if (filter.before !== null && m.sentAt >= filter.before) return false;

    // A snoozed message stays hidden until its wake time even in the inbox view.
    if (filter.folder !== "snoozed" && m.snoozedUntil && m.snoozedUntil > now && m.folder === "inbox") return false;

    if (text.length > 0) {
      const haystack = `${m.subject}\n${m.from.name ?? ""}\n${m.from.address}\n${m.snippet}\n${m.senderTokens.join(" ")}`;
      if (!haystack.toLowerCase().includes(text)) return false;
    }

    return true;
  });
}

/* ------------------------------------------------------------------------- */
/* Account scope                                                              */
/* ------------------------------------------------------------------------- */

export interface AccountBadge {
  accountId: string;
  label: string;
  address: string;
  color: string;
  unread: number;
  total: number;
}

/** Unified-inbox folding: per-account counts from one live message set. */
export function foldByAccount(messages: MailMessage[], accounts: MailAccount[]): AccountBadge[] {
  const byId = new Map<string, AccountBadge>();
  for (const account of accounts) {
    byId.set(account.id, {
      accountId: account.id,
      label: account.label,
      address: account.address,
      color: account.color || accountColorForAddress(account.address),
      unread: 0,
      total: 0,
    });
  }
  for (const message of messages) {
    if (message.deletedAt) continue;
    let badge = byId.get(message.accountId);
    if (!badge) {
      badge = {
        accountId: message.accountId,
        label: message.accountId,
        address: message.from.address,
        color: accountColorForAddress(message.from.address),
        unread: 0,
        total: 0,
      };
      byId.set(message.accountId, badge);
    }
    badge.total += 1;
    if (!message.isRead) badge.unread += 1;
  }
  return Array.from(byId.values());
}

/* ------------------------------------------------------------------------- */
/* Sorting                                                                    */
/* ------------------------------------------------------------------------- */

/** Pin > star > priority > recency, with snoozed always pushed to the bottom. */
export function sortMessages(messages: MailMessage[], now = Date.now()): MailMessage[] {
  return [...messages].sort((a, b) => {
    const aSnoozed = a.snoozedUntil && a.snoozedUntil > now ? 1 : 0;
    const bSnoozed = b.snoozedUntil && b.snoozedUntil > now ? 1 : 0;
    if (aSnoozed !== bSnoozed) return bSnoozed - aSnoozed;
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.isStarred !== b.isStarred) return a.isStarred ? -1 : 1;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return b.sentAt - a.sentAt;
  });
}

/** Stable secondary sort used inside conversation view. */
export function sortThreadMembers(messages: MailMessage[]): MailMessage[] {
  return [...messages].sort((a, b) => a.sentAt - b.sentAt);
}

/* ------------------------------------------------------------------------- */
/* Grouping                                                                   */
/* ------------------------------------------------------------------------- */

export interface ConversationRow {
  threadId: string;
  /** Newest message, used for the list row. */
  latest: MailMessage;
  members: MailMessage[];
  messageCount: number;
  unreadCount: number;
  participants: string[];
  subject: string;
  labels: string[];
  isStarred: boolean;
  isPinned: boolean;
  hasAttachments: boolean;
  priorityScore: number;
  latestAt: number;
  /** Account ids that appear in the conversation, for unified-inbox dots. */
  accountIds: string[];
}

/** Groups messages into conversation rows using real RFC 5322 threading. */
export function groupMessages(messages: MailMessage[]): ConversationRow[] {
  const live = messages.filter((m) => !m.deletedAt);
  const reconstructed = reconstructThreads(
    live.map((m) => ({
      id: m.id,
      internetMessageId: m.internetMessageId,
      references: m.references,
      inReplyTo: m.inReplyTo,
      subject: m.subject,
      sentAt: m.sentAt,
      from: m.from,
      to: m.to,
      cc: m.cc,
      isRead: m.isRead,
      isStarred: m.isStarred,
      isPinned: m.isPinned,
      labels: m.labels,
      attachmentCount: m.attachmentSummaries.length,
      awaitingReply: m.awaitingReply,
      isDeleted: Boolean(m.deletedAt),
    })),
  );

  const byId = new Map(live.map((m) => [m.id, m]));

  const rows = reconstructed.map((thread) => {
    const members = sortThreadMembers(thread.messageIds.map((id) => byId.get(id)).filter((m): m is MailMessage => Boolean(m)));
    const latest = members[members.length - 1];
    return {
      threadId: thread.threadId,
      latest,
      members,
      messageCount: members.length,
      unreadCount: thread.unreadCount,
      participants: Array.from(new Set(members.flatMap((m) => [m.from.address.toLowerCase(), ...m.to.map((t) => t.address.toLowerCase())]))),
      subject: thread.subject,
      labels: thread.labelIds,
      isStarred: thread.star,
      isPinned: thread.pin,
      hasAttachments: thread.hasAttachments,
      priorityScore: latest?.priorityScore ?? 0,
      latestAt: thread.latestAt,
      accountIds: Array.from(new Set(members.map((m) => m.accountId))),
    } satisfies ConversationRow;
  });

  rows.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.isStarred !== b.isStarred) return a.isStarred ? -1 : 1;
    return b.latestAt - a.latestAt;
  });
  return rows;
}

/** Materialises `MailThread` docs from conversation rows, for the sync push. */
export function rowsToThreadRecords(
  rows: ConversationRow[],
  ownerUid: string,
  revision: number,
  now: number,
): MailThread[] {
  return rows.map((row) => ({
    id: row.threadId,
    ownerUid,
    accountId: row.latest.accountId,
    subject: row.subject,
    messageCount: row.messageCount,
    unreadCount: row.unreadCount,
    hasAttachments: row.hasAttachments,
    isStarred: row.isStarred,
    isPinned: row.isPinned,
    labels: row.labels,
    category: row.latest.category,
    participants: row.latest.to,
    latestMessageId: row.latest.id,
    latestAt: row.latestAt,
    oldestAt: row.members[0]?.sentAt ?? row.latestAt,
    priorityScore: row.priorityScore,
    lastSenderAddress: row.latest.from.address,
    lastSenderName: row.latest.from.name ?? row.latest.from.address,
    snippet: row.latest.snippet,
    revision,
    updatedAt: now,
    deletedAt: null,
  }));
}

/* ------------------------------------------------------------------------- */
/* Sidebar counts                                                             */
/* ------------------------------------------------------------------------- */

export interface FolderCounts {
  byFolder: Record<string, number>;
  byLabel: Record<string, number>;
  totalUnread: number;
  totalMessages: number;
  needsTriage: number;
}

/** Real counts computed from the live message set, never hardcoded. */
export function folderCounts(messages: MailMessage[], labels: MailLabel[] = [], now = Date.now()): FolderCounts {
  const byFolder: Record<string, number> = {};
  const byLabel: Record<string, number> = {};
  let totalUnread = 0;
  let needsTriage = 0;

  for (const message of messages) {
    if (message.deletedAt) {
      byFolder.trash = (byFolder.trash ?? 0) + 1;
      continue;
    }
    byFolder[message.folder] = (byFolder[message.folder] ?? 0) + 1;
    if (message.isStarred) byFolder.starred = (byFolder.starred ?? 0) + 1;
    if (message.isPinned) byFolder.pinned = (byFolder.pinned ?? 0) + 1;
    if (message.snoozedUntil && message.snoozedUntil > now) byFolder.snoozed = (byFolder.snoozed ?? 0) + 1;
    if (message.scheduleAt && message.scheduleAt > now) byFolder.scheduled = (byFolder.scheduled ?? 0) + 1;
    if (message.awaitingReply) byFolder["awaiting-reply"] = (byFolder["awaiting-reply"] ?? 0) + 1;
    if (!message.isRead) {
      totalUnread += 1;
      if (message.folder === "inbox") byFolder.unread = (byFolder.unread ?? 0) + 1;
    }
    if (message.folder === "inbox" && !message.isRead && message.priorityScore >= 35) needsTriage += 1;
    for (const labelId of message.labels) byLabel[labelId] = (byLabel[labelId] ?? 0) + 1;
  }

  for (const label of labels) {
    if (byLabel[label.id] === undefined) byLabel[label.id] = 0;
  }

  return {
    byFolder,
    byLabel,
    totalUnread,
    totalMessages: messages.filter((m) => !m.deletedAt).length,
    needsTriage,
  };
}

/* ------------------------------------------------------------------------- */
/* Selection helpers                                                          */
/* ------------------------------------------------------------------------- */

/** Index of the next message for j/k-style keyboard navigation. */
export function selectNextMessage(
  currentId: string | null,
  delta: number,
  ids: string[],
): string | null {
  if (ids.length === 0) return null;
  if (!currentId) return ids[delta >= 0 ? 0 : ids.length - 1];
  const index = ids.indexOf(currentId);
  if (index === -1) return ids[0];
  const next = Math.min(ids.length - 1, Math.max(0, index + delta));
  return ids[next];
}

/** Bulk-selection model: explicit add, range extend, toggle-all. */
export interface SelectionState {
  selected: Set<string>;
  anchorId: string | null;
  lastClickedId: string | null;
}

export function emptySelection(): SelectionState {
  return { selected: new Set(), anchorId: null, lastClickedId: null };
}

export function toggleSelection(state: SelectionState, id: string, orderedIds: string[], range = false): SelectionState {
  const selected = new Set(state.selected);
  if (range && state.anchorId) {
    const from = orderedIds.indexOf(state.anchorId);
    const to = orderedIds.indexOf(id);
    if (from !== -1 && to !== -1) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      for (let i = lo; i <= hi; i += 1) selected.add(orderedIds[i]);
      return { selected, anchorId: state.anchorId, lastClickedId: id };
    }
  }
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  return { selected, anchorId: id, lastClickedId: id };
}

export function selectAll(state: SelectionState, orderedIds: string[]): SelectionState {
  return { selected: new Set(orderedIds), anchorId: state.anchorId, lastClickedId: orderedIds[orderedIds.length - 1] ?? null };
}

export function clearSelection(): SelectionState {
  return emptySelection();
}

export function selectedMessages(messages: MailMessage[], state: SelectionState): MailMessage[] {
  return messages.filter((m) => state.selected.has(m.id));
}

/** True when every visible row is selected. */
export function isEverythingSelected(state: SelectionState, orderedIds: string[]): boolean {
  return orderedIds.length > 0 && orderedIds.every((id) => state.selected.has(id));
}

/* ------------------------------------------------------------------------- */
/* Triage view                                                                */
/* ------------------------------------------------------------------------- */

/** Narrows the live set to the actions in a generated triage plan. */
export function applyTriagePlan(messages: MailMessage[], actionMessageIds: string[]): MailMessage[] {
  const wanted = new Set(actionMessageIds);
  return sortMessages(messages.filter((m) => wanted.has(m.id)));
}
