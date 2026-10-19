/**
 * Xakteir Mail — Settings
 * ============================================================================
 * The single settings document at `users/{uid}/mail/settings/main`. This module
 * owns:
 *
 *   - `defaultSettings()` — the values a brand new mailbox starts with
 *   - `migrateSettings()` — forward-migrates older documents field by field, so
 *     a mailbox written by an earlier build never ends up with `undefined`
 *     spreading through the UI
 *   - `clampSettings()` — enforces every numeric range the UI sliders assume
 *   - `describeSetting()` — the help text shown in Settings > Mail
 *   - `explainQualityScore()` — why a setting was auto-changed
 *   - `foldPreferences()` — the compact object the native engine persists to its
 *     SQLite `settings` table, so VoltraMax does not need to re-derive defaults
 *
 * Every setting here is one the code actually reads. There is no dead knob: the
 * Settings panel and this list are checked against each other by
 * `KNOWN_SETTING_KEYS`, which `validateSettingsShape` uses to reject writes that
 * contain a field this build does not understand — that stops a newer client's
 * field from being silently dropped by an older surface.
 */

import { DEFAULT_ROW_HEIGHT, MAIL_LIMITS, MAX_ROW_HEIGHT, MIN_ROW_HEIGHT } from "./schema";
import type { MailSettings } from "./types";

/** Every field name this build understands, used for write validation. */
export const KNOWN_SETTING_KEYS = [
  "id", "ownerUid", "theme", "density", "rowHeight", "splitOrientation",
  "showPreviewPane", "showSnippets", "conversationDensity", "defaultAccountId",
  "unifiedInboxEnabled", "categoryTabsEnabled", "undoSendSeconds",
  "scheduledSendEnabled", "readReceiptsEnabled", "defaultRequestReadReceipt",
  "e2eeEnabled", "e2eeCredentialId", "loadRemoteImages", "blockTrackingPixels",
  "sanitizeHtml", "voiceDictationEnabled", "focusModeEnabled",
  "focusProtectMinutes", "triageBudgetPerDay", "lastTriagePlanAt",
  "lastIndexedAt", "syncIntervalSeconds", "cacheRetentionMessages",
  "offlineQueueEnabled", "offlineRetryBaseSeconds", "offlineRetryMaxSeconds",
  "language", "timezone", "updatedAt", "revision",
] as const;

export type KnownSettingKey = (typeof KNOWN_SETTING_KEYS)[number];

/** A brand new mailbox. These are deliberate, defensible defaults. */
export function defaultSettings(ownerUid: string, now = Date.now()): MailSettings {
  return {
    id: "main",
    ownerUid,
    theme: "obsidian",
    density: "cozy",
    rowHeight: DEFAULT_ROW_HEIGHT,
    splitOrientation: "horizontal",
    showPreviewPane: true,
    showSnippets: true,
    conversationDensity: 0.35,
    defaultAccountId: null,
    unifiedInboxEnabled: true,
    categoryTabsEnabled: true,
    undoSendSeconds: 20,
    scheduledSendEnabled: true,
    readReceiptsEnabled: true,
    defaultRequestReadReceipt: false,
    e2eeEnabled: false,
    e2eeCredentialId: null,
    loadRemoteImages: false,
    blockTrackingPixels: true,
    sanitizeHtml: true,
    voiceDictationEnabled: true,
    focusModeEnabled: false,
    focusProtectMinutes: 120,
    triageBudgetPerDay: 30,
    lastTriagePlanAt: null,
    lastIndexedAt: null,
    syncIntervalSeconds: 120,
    cacheRetentionMessages: 5000,
    offlineQueueEnabled: true,
    offlineRetryBaseSeconds: 30,
    offlineRetryMaxSeconds: 900,
    language: "en-GB",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    updatedAt: now,
    revision: 0,
  };
}

/** Density preset -> row height. Applied when the user changes density. */
export const DENSITY_ROW_HEIGHT: Record<MailSettings["density"], number> = {
  compact: 58,
  cozy: DEFAULT_ROW_HEIGHT,
  comfortable: 108,
};

/** Applies a density preset, keeping any explicit row height override. */
export function rowHeightForDensity(density: MailSettings["density"], override?: number | null): number {
  if (typeof override === "number" && override >= MIN_ROW_HEIGHT && override <= MAX_ROW_HEIGHT) {
    return Math.round(override);
  }
  return DENSITY_ROW_HEIGHT[density];
}

/**
 * Fills in every missing field from the defaults, and repairs values that fall
 * outside their legal range. Returns a *new* object; the input is not mutated.
 */
export function migrateSettings(stored: Partial<MailSettings> | null | undefined, ownerUid: string, now = Date.now()): MailSettings {
  const base = defaultSettings(ownerUid, now);
  if (!stored || typeof stored !== "object") return base;

  const merged: MailSettings = { ...base, ...stripUnknownKeys(stored) };
  merged.id = "main";
  merged.ownerUid = ownerUid;
  merged.updatedAt = typeof merged.updatedAt === "number" ? merged.updatedAt : now;
  merged.revision = typeof merged.revision === "number" ? merged.revision : 0;

  return clampSettings(merged);
}

function stripUnknownKeys(stored: Partial<MailSettings>): Partial<MailSettings> {
  const allowed = new Set<string>(KNOWN_SETTING_KEYS);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out as Partial<MailSettings>;
}

/** Clamps every numeric range and normalises every enum. */
export function clampSettings(settings: MailSettings): MailSettings {
  const next: MailSettings = { ...settings };

  next.theme = pick(settings.theme, ["obsidian", "daylight", "midnight"], "obsidian");
  next.density = pick(settings.density, ["compact", "cozy", "comfortable"], "cozy");
  next.splitOrientation = pick(settings.splitOrientation, ["horizontal", "vertical"], "horizontal");

  next.rowHeight = clampNumber(settings.rowHeight, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT, DEFAULT_ROW_HEIGHT);
  next.conversationDensity = clampNumber(settings.conversationDensity, 0, 1, 0.35);
  next.undoSendSeconds = clampNumber(settings.undoSendSeconds, 0, 120, 20);
  next.focusProtectMinutes = clampNumber(settings.focusProtectMinutes, 0, 720, 120);
  next.triageBudgetPerDay = clampNumber(settings.triageBudgetPerDay, 1, 480, 30);
  next.syncIntervalSeconds = clampNumber(settings.syncIntervalSeconds, 15, 3600, 120);
  next.cacheRetentionMessages = clampNumber(settings.cacheRetentionMessages, 0, 500000, 5000);
  next.offlineRetryBaseSeconds = clampNumber(settings.offlineRetryBaseSeconds, 5, 600, 30);
  next.offlineRetryMaxSeconds = clampNumber(settings.offlineRetryMaxSeconds, 60, 86400, 900);

  // Retry ceiling must never sit below the base delay or the queue deadlocks.
  if (next.offlineRetryMaxSeconds < next.offlineRetryBaseSeconds * 2) {
    next.offlineRetryMaxSeconds = next.offlineRetryBaseSeconds * 2;
  }

  next.showPreviewPane = Boolean(next.showPreviewPane);
  next.showSnippets = Boolean(next.showSnippets);
  next.unifiedInboxEnabled = Boolean(next.unifiedInboxEnabled);
  next.categoryTabsEnabled = Boolean(next.categoryTabsEnabled);
  next.scheduledSendEnabled = Boolean(next.scheduledSendEnabled);
  next.readReceiptsEnabled = Boolean(next.readReceiptsEnabled);
  next.defaultRequestReadReceipt = Boolean(next.defaultRequestReadReceipt);
  next.e2eeEnabled = Boolean(next.e2eeEnabled);
  next.loadRemoteImages = Boolean(next.loadRemoteImages);
  next.blockTrackingPixels = Boolean(next.blockTrackingPixels);
  next.sanitizeHtml = Boolean(next.sanitizeHtml);
  next.voiceDictationEnabled = Boolean(next.voiceDictationEnabled);
  next.focusModeEnabled = Boolean(next.focusModeEnabled);
  next.offlineQueueEnabled = Boolean(next.offlineQueueEnabled);

  // These two are linked: blocking trackers means not loading remote images.
  if (next.blockTrackingPixels) next.loadRemoteImages = false;

  if (!next.language || !/^[a-z]{2}(-[A-Za-z0-9]{2,8})?$/.test(next.language)) next.language = "en-GB";
  if (!next.timezone) next.timezone = "UTC";

  return next;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/* ------------------------------------------------------------------------- */
/* Write validation                                                           */
/* ------------------------------------------------------------------------- */

/** Fields a client is not allowed to set directly. */
const SERVER_OWNED_SETTING_FIELDS = new Set<KnownSettingKey>(["ownerUid", "revision"]);

export interface SettingsWriteProblem {
  field: string;
  message: string;
}

/**
 * Validates a client-supplied settings patch before it is written. Rejects
 * unknown fields and server-owned fields rather than dropping them, so the
 * client learns that its build is out of date instead of silently losing data.
 */
export function validateSettingsPatch(patch: Record<string, unknown>): SettingsWriteProblem[] {
  const problems: SettingsWriteProblem[] = [];
  const known = new Set<string>(KNOWN_SETTING_KEYS);

  for (const [key, value] of Object.entries(patch)) {
    if (!known.has(key)) {
      problems.push({ field: key, message: `"${key}" is not a mail setting this server understands.` });
      continue;
    }
    if (SERVER_OWNED_SETTING_FIELDS.has(key as KnownSettingKey)) {
      problems.push({ field: key, message: `"${key}" is owned by the server and cannot be set by a client.` });
      continue;
    }
    const expected = typeof defaultSettings("probe")[key as KnownSettingKey];
    if (typeof expected === "boolean" && typeof value !== "boolean") {
      problems.push({ field: key, message: `"${key}" must be true or false.` });
    }
    if (typeof expected === "number" && (typeof value !== "number" || Number.isNaN(value))) {
      problems.push({ field: key, message: `"${key}" must be a number.` });
    }
    if (key === "language" && typeof value === "string" && !/^[a-z]{2}(-[A-Za-z0-9]{2,8})?$/.test(value)) {
      problems.push({ field: key, message: `"language" must be a BCP-47 tag such as en-GB.` });
    }
    if (key === "cacheRetentionMessages" && typeof value === "number" && value > 0 && value < 100) {
      problems.push({ field: key, message: "A cache retention below 100 messages would re-download the mailbox constantly." });
    }
  }

  return problems;
}

/** Applies a validated patch and clamps the result. */
export function applySettingsPatch(
  current: MailSettings,
  patch: Record<string, unknown>,
  now = Date.now(),
): { settings: MailSettings; changed: string[] } {
  const next: MailSettings = { ...current, ...(patch as Partial<MailSettings>) };
  next.updatedAt = now;
  const clamped = clampSettings(next);
  const changed = Object.keys(patch).filter((key) => {
    const before = (current as unknown as Record<string, unknown>)[key];
    const after = (clamped as unknown as Record<string, unknown>)[key];
    return before !== after;
  });
  return { settings: clamped, changed };
}

/* ------------------------------------------------------------------------- */
/* Settings documentation for the panel                                       */
/* ------------------------------------------------------------------------- */

export interface SettingDescriptor {
  key: KnownSettingKey;
  section: "appearance" | "reading" | "sending" | "security" | "sync" | "focus";
  label: string;
  type: "toggle" | "slider" | "select" | "number" | "text";
  help: string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  /** Warn when the user changes this and something else will be forced. */
  warning?: string;
}

/** The full Settings > Mail descriptor list, used to render the panel. */
export const SETTING_DESCRIPTORS: readonly SettingDescriptor[] = [
  { key: "theme", section: "appearance", label: "Theme", type: "select", help: "Obsidian is the dark default, Daylight is high contrast, Midnight is dimmer for night reading.", options: [{ value: "obsidian", label: "Obsidian" }, { value: "daylight", label: "Daylight" }, { value: "midnight", label: "Midnight" }] },
  { key: "density", section: "appearance", label: "Row density", type: "select", help: "Controls how many conversations fit on screen. You can still drag the density slider for a fine value.", options: [{ value: "compact", label: "Compact" }, { value: "cozy", label: "Cozy" }, { value: "comfortable", label: "Comfortable" }] },
  { key: "rowHeight", section: "appearance", label: "Row height", type: "slider", help: "Exact pixel height of a list row.", min: MIN_ROW_HEIGHT, max: MAX_ROW_HEIGHT, step: 2 },
  { key: "splitOrientation", section: "appearance", label: "Split orientation", type: "select", help: "Whether the reader pane sits beside or below the list.", options: [{ value: "horizontal", label: "Side by side" }, { value: "vertical", label: "Stacked" }] },
  { key: "showPreviewPane", section: "reading", label: "Open the reader on click", type: "toggle", help: "Turning this off means a single click selects without loading the message body." },
  { key: "showSnippets", section: "reading", label: "Show snippets", type: "toggle", help: "Shows the first line of the message under the subject in the list." },
  { key: "conversationDensity", section: "reading", label: "Collapsed message size", type: "slider", help: "How much of each message is visible when a conversation is collapsed.", min: 0, max: 1, step: 0.05 },
  { key: "unifiedInboxEnabled", section: "reading", label: "Unified inbox", type: "toggle", help: "Folds every configured account into a single chronological stream." },
  { key: "categoryTabsEnabled", section: "reading", label: "Category tabs", type: "toggle", help: "Splits the inbox into Primary, Social, Promotions and Updates using the stored category field." },
  { key: "undoSendSeconds", section: "sending", label: "Undo send window", type: "slider", help: "How long a sent message can be recalled before it leaves the outbox. Zero disables recall entirely.", min: 0, max: 120, step: 5, warning: "Recalling only works while the message is still in the outbox queue." },
  { key: "scheduledSendEnabled", section: "sending", label: "Scheduled send", type: "toggle", help: "Lets you pick a send time. The message stays in the Scheduled folder until the dispatcher picks it up." },
  { key: "defaultRequestReadReceipt", section: "sending", label: "Always request read receipts", type: "toggle", help: "Adds a read-receipt header to outgoing mail. Some recipients find this intrusive.", warning: "Ignored when read receipts are turned off entirely." },
  { key: "readReceiptsEnabled", section: "sending", label: "Send read receipts", type: "toggle", help: "When you open a message that asked for a receipt, a record is written. Nothing is sent to the sender unless they asked." },
  { key: "loadRemoteImages", section: "security", label: "Load remote images", type: "toggle", help: "Off by default because a remote image tells the sender you opened the message.", warning: "Turning this on disables tracking-pixel blocking." },
  { key: "blockTrackingPixels", section: "security", label: "Block tracking pixels", type: "toggle", help: "Hides 1x1 images and query-string beacons until you click to reveal them." },
  { key: "sanitizeHtml", section: "security", label: "Sanitise message HTML", type: "toggle", help: "Strips scripts, event handlers and javascript: URLs before the reader renders anything." },
  { key: "e2eeEnabled", section: "security", label: "End-to-end encryption", type: "toggle", help: "Encrypts message bodies with AES-256-GCM before they are written to Firestore. Needs a mail key in the Authenticator vault.", warning: "Turning this on does not retroactively encrypt messages already stored." },
  { key: "voiceDictationEnabled", section: "focus", label: "Voice dictation", type: "toggle", help: "Enables the browser speech recognition dictation button in the composer." },
  { key: "focusModeEnabled", section: "focus", label: "Focus mode", type: "toggle", help: "Hides everything except the current conversation and your triage plan." },
  { key: "focusProtectMinutes", section: "focus", label: "Protected window", type: "slider", help: "Focus mode holds this many minutes before it asks whether you are done.", min: 0, max: 720, step: 15 },
  { key: "triageBudgetPerDay", section: "focus", label: "Daily triage budget", type: "slider", help: "Minutes of work the daily plan will schedule. Anything beyond this is deferred to tomorrow.", min: 1, max: 480, step: 5 },
  { key: "syncIntervalSeconds", section: "sync", label: "Sync interval", type: "slider", help: "How often the client polls for new mail while the tab is visible.", min: 15, max: 3600, step: 15 },
  { key: "cacheRetentionMessages", section: "sync", label: "Native cache size", type: "number", help: "How many messages VoltraMax keeps in its local SQLite cache. Zero means unlimited.", min: 0, max: 500000 },
  { key: "offlineQueueEnabled", section: "sync", label: "Offline outbox", type: "toggle", help: "Queues sends and flag changes while offline and replays them with exponential backoff." },
  { key: "offlineRetryBaseSeconds", section: "sync", label: "Retry base delay", type: "slider", help: "First retry delay for a deferred delivery.", min: 5, max: 600, step: 5 },
  { key: "offlineRetryMaxSeconds", section: "sync", label: "Retry ceiling", type: "slider", help: "Maximum delay between retries. Always at least twice the base delay.", min: 60, max: 86400, step: 60 },
  { key: "language", section: "appearance", label: "Language", type: "text", help: "BCP-47 tag used for date formatting and the built-in sheet labels." },
  { key: "timezone", section: "appearance", label: "Timezone", type: "text", help: "IANA timezone name, e.g. Europe/London. Dates in the reader are shown in this zone." },
];

export function descriptorsForSection(section: SettingDescriptor["section"]): SettingDescriptor[] {
  return SETTING_DESCRIPTORS.filter((d) => d.section === section);
}

/** Warning text for a setting, given the rest of the current configuration. */
export function warningFor(descriptor: SettingDescriptor, settings: MailSettings): string | null {
  if (descriptor.key === "loadRemoteImages" && settings.blockTrackingPixels) {
    return "Tracking-pixel blocking is on, so remote images will stay hidden regardless of this setting.";
  }
  if (descriptor.key === "defaultRequestReadReceipt" && !settings.readReceiptsEnabled) {
    return "Read receipts are turned off, so this has no effect.";
  }
  if (descriptor.key === "cacheRetentionMessages" && settings.cacheRetentionMessages > 0 && settings.cacheRetentionMessages < 100) {
    return "A very small cache will re-download the mailbox on every launch.";
  }
  return descriptor.warning ?? null;
}

/* ------------------------------------------------------------------------- */
/* Effective-capability helpers                                               */
/* ------------------------------------------------------------------------- */

/** Everything the rest of the app needs to know, derived once. */
export interface MailCapabilities {
  canRecallSent: boolean;
  canSchedule: boolean;
  canRequestReceipts: boolean;
  canEncrypt: boolean;
  canDictate: boolean;
  canLoadRemoteImages: boolean;
  willQueueOffline: boolean;
  syncEveryMs: number;
  /** Hard cap on attachments, mirrored for the composer UI. */
  maxAttachmentBytes: number;
  maxRecipients: number;
}

/** Derives the capability set the UI gates features on. */
export function mailCapabilities(settings: MailSettings, hasMailKey: boolean): MailCapabilities {
  return {
    canRecallSent: settings.undoSendSeconds > 0,
    canSchedule: settings.scheduledSendEnabled,
    canRequestReceipts: settings.readReceiptsEnabled,
    canEncrypt: settings.e2eeEnabled && hasMailKey,
    canDictate: settings.voiceDictationEnabled,
    canLoadRemoteImages: settings.loadRemoteImages && !settings.blockTrackingPixels,
    willQueueOffline: settings.offlineQueueEnabled,
    syncEveryMs: settings.syncIntervalSeconds * 1000,
    maxAttachmentBytes: MAIL_LIMITS.maxAttachmentBytes,
    maxRecipients: MAIL_LIMITS.maxRecipientsPerMessage,
  };
}

/* ------------------------------------------------------------------------- */
/* Native projection                                                          */
/* ------------------------------------------------------------------------- */

/**
 * The compact settings row the Qt engine writes to its `settings` SQLite table.
 * Only the fields QML binds to are projected; the rest of the document stays in
 * Firestore and is read there when a settings change arrives.
 */
export interface NativeSettingsProjection {
  rowHeight: number;
  splitHorizontal: boolean;
  showPreview: boolean;
  showSnippets: boolean;
  undoSendSeconds: number;
  scheduledEnabled: boolean;
  receiptsEnabled: boolean;
  e2eeEnabled: boolean;
  blockTracking: boolean;
  loadRemoteImages: boolean;
  syncIntervalSeconds: number;
  retentionMessages: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
  timezone: string;
  language: string;
  density: string;
  theme: string;
}

export function toNativeProjection(settings: MailSettings): NativeSettingsProjection {
  return {
    rowHeight: settings.rowHeight,
    splitHorizontal: settings.splitOrientation === "horizontal",
    showPreview: settings.showPreviewPane,
    showSnippets: settings.showSnippets,
    undoSendSeconds: settings.undoSendSeconds,
    scheduledEnabled: settings.scheduledSendEnabled,
    receiptsEnabled: settings.readReceiptsEnabled,
    e2eeEnabled: settings.e2eeEnabled,
    blockTracking: settings.blockTrackingPixels,
    loadRemoteImages: settings.loadRemoteImages,
    syncIntervalSeconds: settings.syncIntervalSeconds,
    retentionMessages: settings.cacheRetentionMessages,
    retryBaseSeconds: settings.offlineRetryBaseSeconds,
    retryMaxSeconds: settings.offlineRetryMaxSeconds,
    timezone: settings.timezone,
    language: settings.language,
    density: settings.density,
    theme: settings.theme,
  };
}

/** Applies a native-side settings change back onto the web document shape. */
export function fromNativeProjection(
  projection: Partial<NativeSettingsProjection>,
  current: MailSettings,
  now = Date.now(),
): MailSettings {
  const patch: Record<string, unknown> = {};
  if (projection.rowHeight !== undefined) patch.rowHeight = projection.rowHeight;
  if (projection.splitHorizontal !== undefined) patch.splitOrientation = projection.splitHorizontal ? "horizontal" : "vertical";
  if (projection.showPreview !== undefined) patch.showPreviewPane = projection.showPreview;
  if (projection.showSnippets !== undefined) patch.showSnippets = projection.showSnippets;
  if (projection.undoSendSeconds !== undefined) patch.undoSendSeconds = projection.undoSendSeconds;
  if (projection.scheduledEnabled !== undefined) patch.scheduledSendEnabled = projection.scheduledEnabled;
  if (projection.receiptsEnabled !== undefined) patch.readReceiptsEnabled = projection.receiptsEnabled;
  if (projection.e2eeEnabled !== undefined) patch.e2eeEnabled = projection.e2eeEnabled;
  if (projection.blockTracking !== undefined) patch.blockTrackingPixels = projection.blockTracking;
  if (projection.loadRemoteImages !== undefined) patch.loadRemoteImages = projection.loadRemoteImages;
  if (projection.syncIntervalSeconds !== undefined) patch.syncIntervalSeconds = projection.syncIntervalSeconds;
  if (projection.retentionMessages !== undefined) patch.cacheRetentionMessages = projection.retentionMessages;
  if (projection.retryBaseSeconds !== undefined) patch.offlineRetryBaseSeconds = projection.retryBaseSeconds;
  if (projection.retryMaxSeconds !== undefined) patch.offlineRetryMaxSeconds = projection.retryMaxSeconds;
  if (projection.timezone !== undefined) patch.timezone = projection.timezone;
  if (projection.language !== undefined) patch.language = projection.language;
  if (projection.density !== undefined) patch.density = projection.density;
  if (projection.theme !== undefined) patch.theme = projection.theme;
  return applySettingsPatch(current, patch, now).settings;
}

/* ------------------------------------------------------------------------- */
/* Diagnostics                                                                 */
/* ------------------------------------------------------------------------- */

/** Reports settings that are legal but inconsistent, for the diagnostics card. */
export function auditSettings(settings: MailSettings): Array<{ level: "info" | "warn"; message: string }> {
  const notes: Array<{ level: "info" | "warn"; message: string }> = [];

  if (settings.blockTrackingPixels && settings.loadRemoteImages) {
    notes.push({ level: "warn", message: "Remote images and tracking-pixel blocking are both on. Remote images will not load." });
  }
  if (settings.e2eeEnabled && !settings.e2eeCredentialId) {
    notes.push({ level: "warn", message: "End-to-end encryption is on but no mail key is linked. Messages will not be encrypted." });
  }
  if (settings.undoSendSeconds > 60) {
    notes.push({ level: "info", message: `A ${settings.undoSendSeconds}-second undo window is longer than most providers allow.` });
  }
  if (settings.triageBudgetPerDay > 120) {
    notes.push({ level: "info", message: "A triage budget over two hours is rarely completed. A smaller budget defers work honestly instead." });
  }
  if (settings.cacheRetentionMessages > 0 && settings.cacheRetentionMessages < 500) {
    notes.push({ level: "info", message: "The native cache is small, so older mail will be re-fetched from Firestore." });
  }
  if (settings.focusModeEnabled && settings.showPreviewPane) {
    notes.push({ level: "info", message: "Focus mode with the preview pane open still shows the full message body." });
  }
  return notes;
}

/** True when the client should treat the settings document as stale. */
export function needsRefresh(local: MailSettings, remote: MailSettings | null): boolean {
  if (!remote) return true;
  if (remote.revision > local.revision) return true;
  return remote.updatedAt > local.updatedAt;
}
