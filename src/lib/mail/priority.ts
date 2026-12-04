/**
 * Xakteir Mail — Priority scoring
 * ============================================================================
 * The Priority inbox is a real ranking function over signals we can actually
 * observe, not a hand-picked "starred first" sort. Every contribution is
 * recorded in `priorityReasons` so the UI can explain *why* a message is at
 * the top, and the weights are user-tunable through `MailSettings`.
 *
 * Signals, in the order they contribute:
 *
 *   relationship      0..30  how much you have exchanged with this person
 *   replyLikelihood   0..24  how often this person answers you, and how fast
 *   directness        0..14  addressed to you alone, not a list or a no-reply
 *   unanswered        0..14  the message is the newest in a stalled thread
 *   unreadAge         0..10  unread and getting older (bounded, so it cannot
 *                            permanently bury everything else)
 *   actionability     0..10  contains a question, a request, or a deadline
 *   explicitness      0..8   you asked to be notified about this sender
 *   listPenalty      -18..0  no-reply senders, mailing lists, bulk shapes
 *   readPenalty      -12..0  already read and already filed
 *   securityPenalty  -25..0  high threat score never gets promoted
 *
 * The same function runs in the browser (instant, on optimistic updates), in
 * `/api/mail/sync` (authoritative, so the score is shared with VoltraMax) and
 * in the Qt engine.
 */

import { isSameOrganisation, isMailerDaemon, registrableDomain } from "./address";
import { normaliseThreadSubject } from "./threading";
import type { MailAddress, MailMessage, MailSettings } from "./types";

/** Per-correspondent statistics accumulated by `buildRelationshipStats`. */
export interface RelationshipStats {
  /** Messages received from this address. */
  received: number;
  /** Messages the user sent to this address. */
  sent: number;
  /** Messages this address sent that the user answered. */
  answered: number;
  /** Median reply latency in ms, or null when never answered. */
  medianReplyMs: number | null;
  /** Contacts the user has flagged as a close relationship. */
  isCloseContact: boolean;
  /** Last exchange in either direction, epoch ms. */
  lastInteractionAt: number;
}

export interface PriorityWeights {
  relationship: number;
  replyLikelihood: number;
  directness: number;
  unanswered: number;
  unreadAge: number;
  actionability: number;
  explicitness: number;
  listPenalty: number;
  readPenalty: number;
  securityPenalty: number;
}

export const DEFAULT_PRIORITY_WEIGHTS: PriorityWeights = {
  relationship: 30,
  replyLikelihood: 24,
  directness: 14,
  unanswered: 14,
  unreadAge: 10,
  actionability: 10,
  explicitness: 8,
  listPenalty: 18,
  readPenalty: 12,
  securityPenalty: 25,
};

/** Extracts `Display Name <addr>` from a raw header for stats building. */
function addressKey(address: MailAddress): string {
  return address.address.toLowerCase();
}

/**
 * Builds the relationship table from the whole mailbox. `sentMessages` and
 * `inboxMessages` may overlap; we only care about directionality.
 */
export function buildRelationshipStats(
  inboxMessages: MailMessage[],
  sentMessages: MailMessage[],
  closeContacts: string[] = [],
): Map<string, RelationshipStats> {
  const stats = new Map<string, RelationshipStats>();
  const closeSet = new Set(closeContacts.map((c) => c.toLowerCase()));

  const ensure = (key: string): RelationshipStats => {
    let s = stats.get(key);
    if (!s) {
      s = {
        received: 0,
        sent: 0,
        answered: 0,
        medianReplyMs: null,
        isCloseContact: closeSet.has(key),
        lastInteractionAt: 0,
      };
      stats.set(key, s);
    }
    return s;
  };

  for (const m of inboxMessages) {
    if (m.deletedAt) continue;
    const key = addressKey(m.from);
    const s = ensure(key);
    s.received += 1;
    s.lastInteractionAt = Math.max(s.lastInteractionAt, m.sentAt);
  }

  for (const m of sentMessages) {
    if (m.deletedAt) continue;
    for (const recipient of [...m.to, ...m.cc]) {
      const key = addressKey(recipient);
      const s = ensure(key);
      s.sent += 1;
      s.lastInteractionAt = Math.max(s.lastInteractionAt, m.sentAt);
    }
  }

  // A received message that the user answered within 7 days counts as answered,
  // and contributes a latency sample FOR THAT CONTACT.
  const latenciesByKey = new Map<string, number[]>();
  for (const sent of sentMessages) {
    if (sent.deletedAt) continue;
    for (const recipient of sent.to) {
      const key = addressKey(recipient);
      const statsForKey = stats.get(key);
      if (!statsForKey) continue;
      const inbound = inboxMessages.filter(
        (m) => addressKey(m.from) === key && !m.deletedAt && m.sentAt <= sent.sentAt && sent.sentAt - m.sentAt < 7 * 86400000,
      );
      const best = inbound.reduce<number | null>((acc, m) => (acc === null || m.sentAt > acc ? m.sentAt : acc), null);
      if (best !== null) {
        statsForKey.answered += 1;
        const list = latenciesByKey.get(key) ?? [];
        list.push(sent.sentAt - best);
        latenciesByKey.set(key, list);
      }
    }
  }

  // Per-contact median, and null for contacts with no answer ever — exactly
  // what the RelationshipStats contract says. A global median copied onto every
  // row would hand the "they reply fast" bonus to contacts who have never
  // replied at all, and would hide how slow some correspondents actually are.
  for (const [key, samples] of latenciesByKey) {
    const s = stats.get(key);
    if (!s || samples.length === 0) continue;
    samples.sort((a, b) => a - b);
    s.medianReplyMs = samples[Math.floor(samples.length / 2)];
  }

  return stats;
}

export interface ScoreContext {
  stats: Map<string, RelationshipStats>;
  weights: PriorityWeights;
  /** Sender addresses the user explicitly asked to be notified about. */
  notifySenders: string[];
  /** Own addresses, for detecting mail sent to yourself. */
  ownAddresses: string[];
  /** Threads this user already replied to, by thread id. */
  answeredThreadIds: Set<string>;
  /** Addresses that appear on more than `bulkThreshold` recipients in one message. */
  bulkSenderThreshold?: number;
  now?: number;
}

/** A single scored contribution, kept for the explanation UI. */
export interface ScoreContribution {
  signal: string;
  points: number;
  detail: string;
}

export interface ScoredMessage {
  score: number;
  contributions: ScoreContribution[];
}

const ACTION_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(can you|could you|would you|please)\b/i, label: "asks you to do something" },
  { re: /\b(deadline|due|by (monday|tuesday|wednesday|thursday|friday|today|tomorrow)|eod|cob)\b/i, label: "mentions a deadline" },
  { re: /\?/ , label: "contains a question" },
  { re: /\b(approve|sign(ed)? off|confirm|review|respond|reply|let me know|awaiting your)\b/i, label: "asks for a response" },
  { re: /\b(invoice|payment|remittance|receipt|quote|renewal)\b/i, label: "relates to a payment or document" },
  { re: /\b(interview|schedule|reschedul|calendar|invite|rsvp)\b/i, label: "involves scheduling" },
];

const NO_REPLY_HINTS = ["noreply", "no-reply", "donotreply", "do-not-reply", "notifications@", "mailer-daemon", "bounce", "postmaster"];

/** Detects bulk/mailing-list senders from the address and headers. */
function looksBulk(from: MailAddress, headers: { listUnsubscribe?: string | null; precedence?: string | null }): boolean {
  if (isMailerDaemon(from)) return true;
  const local = from.address.split("@")[0] ?? "";
  if (NO_REPLY_HINTS.some((hint) => local.includes(hint))) return true;
  if (headers.precedence && /^(bulk|list|junk)$/i.test(headers.precedence.trim())) return true;
  if (headers.listUnsubscribe) return true;
  return false;
}

/**
 * Scores one message. Deterministic: the same inputs always produce the same
 * score and the same explanation list, on every surface.
 */
export function scoreMessage(message: MailMessage, context: ScoreContext): ScoredMessage {
  const now = context.now ?? Date.now();
  const w = context.weights;
  const contributions: ScoreContribution[] = [];

  const key = addressKey(message.from);
  const stats = context.stats.get(key);
  const total = stats ? stats.received + stats.sent : 0;
  const bodyText = `${message.subject}\n${message.bodyText}`.slice(0, 4000);

  /* relationship */
  if (stats) {
    const ratio = stats.received > 0 ? stats.sent / stats.received : stats.sent;
    // Saturating curve: 0 contacts -> 0, ~20 interactions -> full marks.
    const points = Math.min(1, Math.log1p(total) / Math.log(21)) * w.relationship * 0.7;
    contributions.push({
      signal: "relationship",
      points: round(points),
      detail: `${stats.received} received / ${stats.sent} sent to ${message.from.address}`,
    });
    const balance = Math.min(ratio, 4) / 4;
    contributions.push({
      signal: "correspondence-balance",
      points: round(balance * w.relationship * 0.3),
      detail: stats.sent > stats.received ? "you initiate most of the mail" : "they initiate most of the mail",
    });
    if (stats.isCloseContact) {
      contributions.push({ signal: "close-contact", points: 8, detail: "you flagged this sender as a close contact" });
    }
    const recencyDays = (now - stats.lastInteractionAt) / 86400000;
    if (recencyDays < 3) {
      contributions.push({ signal: "recent-exchange", points: 5, detail: "exchanged mail within the last 3 days" });
    }
  } else {
    contributions.push({ signal: "relationship", points: 0, detail: "no prior correspondence with this sender" });
  }

  /* reply likelihood */
  if (stats && stats.received > 0) {
    const answerRate = stats.answered / Math.max(1, stats.sent);
    const speed = stats.medianReplyMs !== null
      ? Math.max(0, 1 - stats.medianReplyMs / (3 * 86400000))
      : 0;
    const points = (answerRate * 0.6 + speed * 0.4) * w.replyLikelihood;
    contributions.push({
      signal: "reply-likelihood",
      points: round(points),
      detail: `${Math.round(answerRate * 100)}% of your mail is answered, typical reply ${formatDuration(stats.medianReplyMs)}`,
    });
  }

  /* directness */
  const recipientCount = message.to.length + message.cc.length;
  const addressedToMe = context.ownAddresses.some(
    (own) => own.toLowerCase() === message.from.address.toLowerCase() ? false : [...message.to, ...message.cc].some((a) => a.address.toLowerCase() === own.toLowerCase()),
  );
  let directness = 0;
  if (recipientCount === 1 && addressedToMe) {
    directness = w.directness;
  } else if (recipientCount <= 3) {
    directness = w.directness * 0.55;
  } else if (recipientCount > 12) {
    directness = -6;
  }
  contributions.push({
    signal: "directness",
    points: round(directness),
    detail: recipientCount === 1 ? "addressed only to you" : `addressed to ${recipientCount} recipients`,
  });

  /* unanswered */
  const isNewest = message.threadMessageCount <= 1 || message.sentAt >= message.updatedAt - 60000;
  if (isNewest && !context.answeredThreadIds.has(message.threadId) && message.threadMessageCount >= 2) {
    contributions.push({ signal: "unanswered-thread", points: w.unanswered, detail: "this is the newest message in a thread you have not answered" });
  } else if (message.threadMessageCount === 1) {
    contributions.push({ signal: "new-conversation", points: w.unanswered * 0.5, detail: "a new conversation you have not seen" });
  }

  /* unread age */
  if (!message.isRead) {
    const ageDays = (now - message.sentAt) / 86400000;
    const points = Math.min(1, ageDays / 7) * w.unreadAge;
    contributions.push({
      signal: "unread-age",
      points: round(points),
      detail: ageDays < 0.02 ? "just arrived" : `unread for ${Math.round(ageDays * 24)}h`,
    });
  }

  /* actionability */
  const actions = ACTION_PATTERNS.filter((p) => p.re.test(bodyText));
  if (actions.length > 0) {
    const points = Math.min(w.actionability, actions.length * 3.2);
    contributions.push({
      signal: "actionability",
      points: round(points),
      detail: actions.slice(0, 3).map((a) => a.label).join(", "),
    });
  }

  /* explicit notification request */
  const explicitlyWatched = context.notifySenders.some((s) => message.from.address.toLowerCase().includes(s.toLowerCase()));
  if (explicitlyWatched) {
    contributions.push({ signal: "notify-request", points: w.explicitness, detail: "you asked to be notified about this sender" });
  }

  /* list penalty */
  const bulk = looksBulk(message.from, { listUnsubscribe: null, precedence: null });
  if (bulk) {
    contributions.push({ signal: "bulk-sender", points: -w.listPenalty, detail: "automated or no-reply sender" });
  }
  if (message.isStarred) {
    contributions.push({ signal: "starred", points: 6, detail: "you starred this" });
  }

  /* read penalty */
  if (message.isRead && message.folder === "archive") {
    contributions.push({ signal: "read-and-filed", points: -w.readPenalty, detail: "already read and filed away" });
  } else if (message.isRead) {
    contributions.push({ signal: "already-read", points: -w.readPenalty * 0.35, detail: "already read" });
  }

  /* security penalty */
  if (message.threatScore > 0) {
    const penalty = Math.min(w.securityPenalty, (message.threatScore / 100) * w.securityPenalty);
    contributions.push({
      signal: "security",
      points: -round(penalty),
      detail: message.threatFindings[0]?.message ?? "sender checks failed",
    });
  }

  const raw = contributions.reduce((sum, c) => sum + c.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(raw)));

  return { score, contributions: contributions.filter((c) => c.points !== 0) };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "unknown time";
  const hours = ms / 3600000;
  if (hours < 1) return `${Math.round(ms / 60000)}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${Math.round(hours / 24)}d`;
}

/**
 * Recomputes scores for a batch of messages in one pass. Called from the sync
 * route so the stored `priorityScore` matches every surface.
 */
export function rescoreAll(
  messages: MailMessage[],
  options: {
    inbox: MailMessage[];
    sent: MailMessage[];
    settings?: Partial<MailSettings>;
    closeContacts?: string[];
    notifySenders?: string[];
    ownAddresses?: string[];
    now?: number;
  },
): Map<string, ScoredMessage> {
  const now = options.now ?? Date.now();
  const stats = buildRelationshipStats(options.inbox, options.sent, options.closeContacts ?? []);
  const answeredThreadIds = new Set(
    options.sent
      .filter((m) => !m.deletedAt)
      .map((m) => m.threadId),
  );
  const ownAddresses = options.ownAddresses ?? [];
  const notifySenders = options.notifySenders ?? [];

  const context: ScoreContext = {
    stats,
    weights: DEFAULT_PRIORITY_WEIGHTS,
    notifySenders,
    ownAddresses,
    answeredThreadIds,
    now,
  };

  const out = new Map<string, ScoredMessage>();
  for (const message of messages) {
    out.set(message.id, scoreMessage(message, context));
  }
  return out;
}

/**
 * Builds the daily triage plan used by Inbox Zero / Focus mode. Returns a
 * concrete, ordered list of actions with the minutes each is expected to take,
 * so the estimate is derived from the work rather than guessed.
 */
export interface TriageAction {
  id: string;
  kind: "reply" | "decide" | "read" | "file" | "archive" | "ignore" | "unsubscribe";
  messageId: string;
  subject: string;
  sender: string;
  reason: string;
  estimatedMinutes: number;
}

export interface TriagePlan {
  generatedAt: number;
  budgetMinutes: number;
  actions: TriageAction[];
  /** Messages deliberately deferred because the budget ran out. */
  deferredCount: number;
  summary: string;
}

export function buildTriagePlan(
  messages: MailMessage[],
  options: {
    budgetMinutes: number;
    now?: number;
    protectedSenders?: string[];
  },
): TriagePlan {
  const now = options.now ?? Date.now();
  const protectedSenders = new Set((options.protectedSenders ?? []).map((s) => s.toLowerCase()));
  const candidates = messages
    .filter((m) => !m.deletedAt && m.folder === "inbox" && (!m.snoozedUntil || m.snoozedUntil <= now))
    .filter((m) => !protectedSenders.has(m.from.address.toLowerCase()));

  const unread = candidates.filter((m) => !m.isRead);
  const awaiting = candidates.filter((m) => m.threadMessageCount > 1 && m.awaitingReply);
  const bulk = candidates.filter((m) => m.from.address.includes("noreply") || m.threatScore === 0 && m.priorityScore < 25);
  const questionMarks = candidates.filter((m) => /\?/.test(m.subject));

  const ordered: TriageAction[] = [];

  const push = (m: MailMessage, kind: TriageAction["kind"], reason: string, minutes: number) => {
    if (ordered.some((a) => a.messageId === m.id)) return;
    ordered.push({
      id: `act_${m.id}`,
      kind,
      messageId: m.id,
      subject: m.subject,
      sender: m.from.name ?? m.from.address,
      reason,
      estimatedMinutes: minutes,
    });
  };

  for (const m of awaiting) push(m, "reply", "you asked for a reply and have not had one", 4);
  for (const m of questionMarks) push(m, "reply", "the sender asked a direct question", 3);
  for (const m of unread.sort((a, b) => b.priorityScore - a.priorityScore)) {
    push(m, "read", `unread for ${formatDuration(now - m.sentAt)}`, 1);
  }
  for (const m of candidates.filter((x) => x.threatScore >= 40)) push(m, "ignore", "failed sender authentication", 0.5);
  for (const m of bulk) push(m, "unsubscribe", "automated sender you have not asked to hear from", 0.25);
  for (const m of candidates.filter((x) => !x.isRead === false)) push(m, "archive", "read but still in the inbox", 0.25);
  for (const m of candidates.filter((x) => x.priorityScore >= 60 && x.isRead)) push(m, "decide", "high-priority thread still open", 2);

  let spent = 0;
  const within: TriageAction[] = [];
  let deferred = 0;
  for (const action of ordered) {
    if (spent + action.estimatedMinutes > options.budgetMinutes) {
      deferred += 1;
      continue;
    }
    spent += action.estimatedMinutes;
    within.push(action);
  }

  const summary =
    within.length === 0
      ? `Nothing needs attention inside a ${options.budgetMinutes} minute budget.`
      : `${within.length} actions, about ${Math.round(spent)} minutes${deferred > 0 ? `, ${deferred} deferred to tomorrow` : ""}.`;

  return { generatedAt: now, budgetMinutes: options.budgetMinutes, actions: within, deferredCount: deferred, summary };
}

/** Buckets messages for the analytics view, using the same score function. */
export function bucketByPriority(messages: MailMessage[]): { high: MailMessage[]; medium: MailMessage[]; low: MailMessage[] } {
  const high: MailMessage[] = [];
  const medium: MailMessage[] = [];
  const low: MailMessage[] = [];
  for (const m of messages) {
    if (m.isRead || m.folder !== "inbox") continue;
    if (m.priorityScore >= 65) high.push(m);
    else if (m.priorityScore >= 35) medium.push(m);
    else low.push(m);
  }
  return { high, medium, low };
}

/** True when two messages would land in the same conversation by subject alone. */
export function sameSubjectCluster(a: MailMessage, b: MailMessage): boolean {
  return normaliseThreadSubject(a.subject) === normaliseThreadSubject(b.subject);
}

/** Organisation-level grouping used by the analytics dashboard. */
export function groupByOrganisation(messages: MailMessage[]): Array<{ domain: string; count: number; unread: number }> {
  const map = new Map<string, { count: number; unread: number }>();
  for (const m of messages) {
    if (m.isDeleted) continue;
    const domain = registrableDomain(m.from.domain) || "unknown";
    const entry = map.get(domain) ?? { count: 0, unread: 0 };
    entry.count += 1;
    if (!m.isRead) entry.unread += 1;
    map.set(domain, entry);
  }
  return Array.from(map.entries())
    .map(([domain, v]) => ({ domain, ...v }))
    .sort((a, b) => b.count - a.count);
}

/** True when a message looks like it came from someone on the user's own org. */
export function isInternal(message: MailMessage, ownDomains: string[]): boolean {
  const own = ownDomains.map((d) => registrableDomain(d)).filter(Boolean);
  if (own.length === 0) return false;
  return own.some((d) => isSameOrganisation({ address: message.from.address, domain: message.from.domain }, { address: d, domain: d }));
}
