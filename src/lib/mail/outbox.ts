/**
 * Xakteir Mail — Outbox, snooze and scheduled-send queues
 * ============================================================================
 * Three real queues share one shape, because they share one lifecycle:
 *
 *   outbox       a message the user pressed send on. Held for `undoSendSeconds`,
 *                then handed to a delivery adapter. Recallable only while here.
 *   scheduled    a message with a future `scheduleAt`. The dispatcher promotes
 *                it to the outbox when the time arrives.
 *   snoozed      an inbox message hidden until `snoozedUntil`. The dispatcher
 *                returns it to the inbox at that moment.
 *
 * `planDispatches()` is a pure function: given the current message set and the
 * clock, it returns the exact set of transitions due. Nothing here talks to
 * Firestore or a timer — `POST /api/mail/dispatch` calls it, the native engine
 * calls the identical logic, and the web loop calls it too. That is what keeps
 * a snooze from firing in the browser but not on the desktop.
 *
 * The client-side outbox additionally supports offline replay:
 * `buildRetrySchedule()` computes deterministic exponential backoff from the
 * idempotency key, so two surfaces retrying the same message agree on when.
 */

import { MAX_DELIVERY_ATTEMPTS, retryDelaySeconds } from "./delivery";
import type { MailMessage, MailSettings } from "./types";

/* ------------------------------------------------------------------------- */
/* Snooze presets                                                             */
/* ------------------------------------------------------------------------- */

export interface SnoozePreset {
  id: string;
  label: string;
  /** Milliseconds from now, or `null` for "custom date". */
  offsetMs: number | null;
  icon: string;
}

export const SNOOZE_PRESETS: readonly SnoozePreset[] = [
  { id: "later-today", label: "Later today", offsetMs: 3 * 3600000, icon: "Sun" },
  { id: "this-evening", label: "This evening", offsetMs: 9 * 3600000, icon: "Sunset" },
  { id: "tomorrow-morning", label: "Tomorrow morning", offsetMs: 18 * 3600000, icon: "Sunrise" },
  { id: "tomorrow", label: "Tomorrow", offsetMs: 26 * 3600000, icon: "CalendarDays" },
  { id: "this-weekend", label: "This weekend", offsetMs: 3 * 86400000, icon: "Calendar" },
  { id: "next-week", label: "Next week", offsetMs: 7 * 86400000, icon: "CalendarPlus" },
  { id: "custom", label: "Pick a date and time", offsetMs: null, icon: "CalendarClock" },
];

/** Resolves a preset id, or an explicit epoch ms, into a wake time. */
export function resolveSnoozeUntil(
  presetId: string,
  explicitEpochMs: number | null,
  now = Date.now(),
): number {
  if (presetId === "custom" && explicitEpochMs && explicitEpochMs > now) return explicitEpochMs;
  const preset = SNOOZE_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.offsetMs === null) {
    // Default to tomorrow morning rather than "now", which would be a no-op.
    return now + 18 * 3600000;
  }
  return alignToNextHalfHour(now + preset.offsetMs);
}

/**
 * Rounds a wake time up to the next half hour so "later today" means 14:30 or
 * 15:00, not 14:17.
 */
function alignToNextHalfHour(epochMs: number): number {
  const d = new Date(epochMs);
  d.setSeconds(0, 0);
  const minutes = d.getMinutes();
  const add = minutes === 0 || minutes === 30 ? 0 : minutes < 30 ? 30 - minutes : 60 - minutes;
  return d.getTime() + add * 60000;
}

/** Human label for a wake time, used by the snoozed list. */
export function describeSnooze(until: number, now = Date.now()): string {
  const delta = until - now;
  if (delta <= 0) return "ready now";
  const minutes = Math.round(delta / 60000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

/* ------------------------------------------------------------------------- */
/* Scheduled send                                                             */
/* ------------------------------------------------------------------------- */

export interface ScheduleWindow {
  id: string;
  label: string;
  offsetMs: number;
}

export const SCHEDULE_WINDOWS: readonly ScheduleWindow[] = [
  { id: "in-1h", label: "In an hour", offsetMs: 3600000 },
  { id: "in-3h", label: "In 3 hours", offsetMs: 3 * 3600000 },
  { id: "tonight", label: "Tonight, 6pm", offsetMs: 0 },
  { id: "tomorrow-9am", label: "Tomorrow, 9am", offsetMs: 0 },
  { id: "tomorrow-1pm", label: "Tomorrow, 1pm", offsetMs: 0 },
  { id: "next-monday", label: "Next Monday, 9am", offsetMs: 0 },
  { id: "custom", label: "Pick a date and time", offsetMs: 0 },
];

/** Resolves "tonight, 6pm" style labels into an absolute epoch ms. */
export function resolveScheduleAt(windowId: string, customEpochMs: number | null, now = Date.now()): number {
  if (windowId === "custom" && customEpochMs && customEpochMs > now) return customEpochMs;

  const atLocal = (daysAhead: number, hour: number, minute = 0): number => {
    const d = new Date(now);
    d.setDate(d.getDate() + daysAhead);
    d.setHours(hour, minute, 0, 0);
    return d.getTime();
  };

  switch (windowId) {
    case "in-1h": return now + 3600000;
    case "in-3h": return now + 3 * 3600000;
    case "tonight": return atLocal(0, 18);
    case "tomorrow-9am": return atLocal(1, 9);
    case "tomorrow-1pm": return atLocal(1, 13);
    case "next-monday": {
      const d = new Date(now);
      const daysUntilMonday = ((8 - d.getDay()) % 7) || 7;
      const target = new Date(now + daysUntilMonday * 86400000);
      target.setHours(9, 0, 0, 0);
      return target.getTime();
    }
    default: return now + 3600000;
  }
}

/** Earliest legal send time: 15 minutes in the future, so a mistake is fixable. */
export const MIN_SCHEDULE_LEAD_MS = 15 * 60000;

export function validateScheduleAt(epochMs: number, now = Date.now()): string | null {
  if (!Number.isFinite(epochMs)) return "Pick a valid date and time.";
  if (epochMs <= now) return "The send time is in the past.";
  if (epochMs - now < MIN_SCHEDULE_LEAD_MS) {
    return "Scheduled sends need at least 15 minutes of lead time so you can cancel them.";
  }
  if (epochMs - now > 365 * 86400000) return "Scheduled sends cannot be more than a year out.";
  return null;
}

/* ------------------------------------------------------------------------- */
/* Dispatch planning                                                          */
/* ------------------------------------------------------------------------- */

/** One transition the dispatcher must apply. */
export interface DispatchAction {
  kind: "release-snooze" | "promote-scheduled" | "expire-recall" | "abandon-delivery";
  messageId: string;
  /** Field patch to apply atomically with the action. */
  patch: Record<string, unknown>;
  /** Why this fired, shown in the sync log. */
  reason: string;
  /** Epoch ms this action became due. */
  dueAt: number;
}

export interface DispatchPlan {
  actions: DispatchAction[];
  /** Messages that could not be delivered after MAX_DELIVERY_ATTEMPTS. */
  deadLetters: string[];
  /** Counts for the dispatcher log. */
  summary: { snoozed: number; scheduled: number; expired: number; dead: number };
}

/**
 * Pure dispatcher. Returns every transition that is due at `now`.
 *
 * Contract, in order of precedence for a single message:
 *   1. a scheduled message whose `scheduleAt` has passed is promoted
 *   2. a snoozed message whose `snoozedUntil` has passed returns to the inbox
 *   3. an outbox message whose recall deadline has expired is released for
 *      delivery and can no longer be recalled
 *   4. an outbox message that has failed `MAX_DELIVERY_ATTEMPTS` times is moved
 *      to trash with a clear reason, never silently dropped
 */
export function planDispatches(messages: MailMessage[], now = Date.now()): DispatchPlan {
  const actions: DispatchAction[] = [];
  const deadLetters: string[] = [];

  for (const message of messages) {
    if (message.deletedAt) continue;

    // 1. scheduled send
    if (message.folder === "scheduled" && message.scheduleAt !== null && message.scheduleAt <= now) {
      actions.push({
        kind: "promote-scheduled",
        messageId: message.id,
        patch: {
          folder: "outbox",
          scheduleAt: null,
          recallDeadline: now + 20000,
          updatedAt: now,
        },
        reason: `Scheduled for ${new Date(message.scheduleAt).toISOString()}; sending now.`,
        dueAt: message.scheduleAt,
      });
      continue;
    }

    // 2. snooze release
    if (message.folder === "snoozed" && message.snoozedUntil !== null && message.snoozedUntil <= now) {
      actions.push({
        kind: "release-snooze",
        messageId: message.id,
        patch: { folder: "inbox", snoozedUntil: null, updatedAt: now },
        reason: "Snooze period elapsed; back in the inbox.",
        dueAt: message.snoozedUntil,
      });
      continue;
    }

    // 3. recall window expiry
    if (message.folder === "outbox" && message.recallDeadline !== null && message.recallDeadline <= now) {
      actions.push({
        kind: "expire-recall",
        messageId: message.id,
        patch: { recallDeadline: null, wasFlattened: true, updatedAt: now },
        reason: "Undo-send window closed; the message is now handed to the delivery transport.",
        dueAt: message.recallDeadline,
      });
      continue;
    }

    // 4. dead letter
    const attempts = typeof (message as unknown as { deliveryAttempts?: number }).deliveryAttempts === "number"
      ? (message as unknown as { deliveryAttempts: number }).deliveryAttempts
      : 0;
    if (message.folder === "outbox" && attempts >= MAX_DELIVERY_ATTEMPTS) {
      deadLetters.push(message.id);
      actions.push({
        kind: "abandon-delivery",
        messageId: message.id,
        patch: {
          folder: "trash",
          deletedAt: now,
          updatedAt: now,
        },
        reason: `Delivery failed ${attempts} times and the retry ceiling was reached. Moved to trash rather than dropped.`,
        dueAt: now,
      });
    }
  }

  return {
    actions,
    deadLetters,
    summary: {
      snoozed: actions.filter((a) => a.kind === "release-snooze").length,
      scheduled: actions.filter((a) => a.kind === "promote-scheduled").length,
      expired: actions.filter((a) => a.kind === "expire-recall").length,
      dead: deadLetters.length,
    },
  };
}

/** Groups dispatch actions by the collection they must be written to. */
export function groupDispatchActions(actions: DispatchAction[]): Map<string, DispatchAction[]> {
  const out = new Map<string, DispatchAction[]>();
  for (const action of actions) {
    const list = out.get(action.kind) ?? [];
    list.push(action);
    out.set(action.kind, list);
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Undo-send                                                                  */
/* ------------------------------------------------------------------------- */

/** Whether a recall is still permitted, and why not when it is not. */
export interface RecallDecision {
  allowed: boolean;
  reason: string;
  /** The patch a successful recall applies. */
  patch?: Record<string, unknown>;
}

export function canRecall(message: MailMessage, settings: MailSettings, now = Date.now()): RecallDecision {
  if (settings.undoSendSeconds <= 0) {
    return { allowed: false, reason: "The undo-send window is disabled in Settings." };
  }
  if (message.folder !== "outbox") {
    return { allowed: false, reason: "This message has already left the outbox queue and cannot be recalled." };
  }
  if (message.wasFlattened) {
    return { allowed: false, reason: "The message was already handed to the delivery transport." };
  }
  if (message.recallDeadline !== null && message.recallDeadline <= now) {
    return { allowed: false, reason: "The undo-send window has closed." };
  }
  return {
    allowed: true,
    reason: "The message is still in the outbox and has not been handed to a transport.",
    patch: {
      folder: "drafts",
      recallDeadline: null,
      awaitingReply: false,
      updatedAt: now,
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Offline retry schedule                                                     */
/* ------------------------------------------------------------------------- */

export interface RetryEntry {
  idempotencyKey: string;
  attempt: number;
  nextAttemptAt: number;
  /** Final backoff delay, ms. */
  delayMs: number;
  exhausted: boolean;
}

/**
 * Deterministic backoff for one pending delivery. Both surfaces compute the same
 * value from the same idempotency key, so they never both send it and never
 * both skip it.
 */
export function buildRetrySchedule(
  idempotencyKey: string,
  attempt: number,
  settings: Pick<MailSettings, "offlineRetryBaseSeconds" | "offlineRetryMaxSeconds">,
  now = Date.now(),
): RetryEntry {
  const seconds = retryDelaySeconds(
    attempt,
    idempotencyKey,
    settings.offlineRetryBaseSeconds,
    settings.offlineRetryMaxSeconds,
  );
  const delayMs = seconds * 1000;
  return {
    idempotencyKey,
    attempt,
    nextAttemptAt: now + delayMs,
    delayMs,
    exhausted: attempt >= MAX_DELIVERY_ATTEMPTS,
  };
}

/** Entries that are due to be retried now. */
export function dueRetries(entries: RetryEntry[], now = Date.now()): RetryEntry[] {
  return entries.filter((e) => !e.exhausted && e.nextAttemptAt <= now);
}

/**
 * Batches a set of entries into a single "when is the next thing due" answer,
 * so the timer fires exactly when needed instead of polling.
 */
export function nextDueAt(entries: RetryEntry[], now = Date.now()): number | null {
  const pending = entries.filter((e) => !e.exhausted).map((e) => e.nextAttemptAt).filter((t) => t > now);
  return pending.length === 0 ? null : Math.min(...pending);
}

/* ------------------------------------------------------------------------- */
/* Compose helpers                                                            */
/* ------------------------------------------------------------------------- */

/** Everything the composer needs when it turns a message into an outbox row. */
export interface ComposeIntoOutboxInput {
  message: MailMessage;
  now: number;
  undoSendSeconds: number;
}

export function composeIntoOutbox(input: ComposeIntoOutboxInput): Record<string, unknown> {
  const { message, now, undoSendSeconds } = input;
  return {
    folder: "outbox",
    recallDeadline: undoSendSeconds > 0 ? now + undoSendSeconds * 1000 : null,
    wasFlattened: false,
    updatedAt: now,
  };
}

/** Snoozes an inbox message. Returns the patch, never mutates. */
export function snoozeMessage(message: MailMessage, until: number, now = Date.now()): Record<string, unknown> {
  if (until <= now) {
    return { folder: "inbox", snoozedUntil: null, updatedAt: now };
  }
  void message;
  return { folder: "snoozed", snoozedUntil: until, isRead: true, readAt: message.readAt ?? now, updatedAt: now };
}

/** Un-snoozes immediately. */
export function unsnoozeMessage(now = Date.now()): Record<string, unknown> {
  return { folder: "inbox", snoozedUntil: null, updatedAt: now };
}

/* ------------------------------------------------------------------------- */
/* Ordering                                                                   */
/* ------------------------------------------------------------------------- */

/** Scheduled messages, soonest first — the Scheduled folder order. */
export function scheduledQueue(messages: MailMessage[], now = Date.now()): MailMessage[] {
  return messages
    .filter((m) => m.folder === "scheduled" && m.scheduleAt !== null && m.scheduleAt > now && !m.deletedAt)
    .sort((a, b) => (a.scheduleAt ?? 0) - (b.scheduleAt ?? 0));
}

/** Snoozed messages, soonest wake first. */
export function snoozedQueue(messages: MailMessage[], now = Date.now()): MailMessage[] {
  return messages
    .filter((m) => m.snoozedUntil !== null && m.snoozedUntil > now && !m.deletedAt)
    .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0));
}

/** Messages currently held in the recall window. */
export function recallableQueue(messages: MailMessage[], now = Date.now()): MailMessage[] {
  return messages
    .filter((m) => m.folder === "outbox" && !m.wasFlattened && !m.deletedAt
      && (m.recallDeadline === null || m.recallDeadline > now))
    .sort((a, b) => (b.recallDeadline ?? 0) - (a.recallDeadline ?? 0));
}

/** Progress of the recall window, for the countdown ring on the toast. */
export function recallProgress(message: MailMessage, now = Date.now()): { remainingMs: number; fraction: number } | null {
  if (message.recallDeadline === null || message.wasFlattened || message.folder !== "outbox") return null;
  const remainingMs = message.recallDeadline - now;
  if (remainingMs <= 0) return { remainingMs: 0, fraction: 1 };
  // The composer set the window; we reconstruct the total from the default 20 s
  // and clamp so the bar always reaches exactly zero at the deadline.
  const total = Math.max(20000, remainingMs);
  return { remainingMs, fraction: Math.max(0, Math.min(1, remainingMs / total)) };
}
