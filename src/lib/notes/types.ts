/**
 * ============================================================================
 * XAKTEIR NOTES — DOMAIN MODEL
 * ============================================================================
 *
 * The note model, expressed as sync fields.
 *
 * WHY FIELDS AND NOT A BLOB. A note's fields map is flat. Every user-visible
 * facet (title, body, tags, colour, checklist state, ink index) is its own
 * field so the merge in `lib/sync/merge.ts` can resolve them independently.
 * Two people renaming a notebook and two people editing a note body never
 * interact. Ink goes one stroke per field for the same reason.
 *
 * The one deliberate exception is `checklist`, which is a `json` field. A
 * checklist is a small ordered array and splitting it into fields would produce
 * dozens of tombstones per reorder. A checklist is treated as an opaque scalar
 * and resolved by LWW, which is the correct trade-off at this size.
 *
 * Field names are namespaced by prefix so the flattened map stays readable in
 * the Firebase console and so a native client can filter by prefix cheaply.
 */

/** Prefix for ink strokes. One field per stroke. */
export const INK_PREFIX = 'ink/';

/** Prefix for checklist item completion flags. */
export const CHECK_PREFIX = 'check/';

/** Prefix for attachment references. */
export const ATTACH_PREFIX = 'attachments/';

/** Prefix for embedded object references. */
export const EMBED_PREFIX = 'embeds/';

/** Every field name a note can have, with its kind. Kept in one place. */
export const NOTE_FIELDS = {
  title: 'str',
  body: 'str',
  /** HTML or markdown depending on the editor mode the user last used. */
  bodyFormat: 'str',
  notebookId: 'str',
  /** JSON array of tag strings, lowercase, sorted. */
  tags: 'json',
  /** Hex colour, or empty for "no colour". */
  colour: 'str',
  /** Epoch millis of the user's last local edit. Advisory; the head's revTs wins. */
  editedAt: 'num',
  /** Epoch millis this note was pinned. Zero means not pinned. */
  pinnedAt: 'num',
  /** JSON array of ids of notes that link here. Maintained by backlinks.ts. */
  links: 'json',
  /** JSON array of resolved link targets, for the graph view. */
  backlinks: 'json',
  /** 1 when the body is a sealed envelope rather than readable text. */
  locked: 'num',
  /** PBKDF2 iteration count for the sealed envelope. */
  lockIterations: 'num',
  /** JSON array of checklist items. */
  checklist: 'json',
  /** JSON array of table cells. */
  table: 'json',
  /** YYYY-MM-DD when this is a daily note. */
  dailyDate: 'str',
  /** JSON array of embedded link previews, keyed by url. */
  linkPreviews: 'json',
  /** Estimated reading time in minutes, computed on save. */
  readingMinutes: 'num',
  /** JSON array of sibling ids for manual ordering within a notebook. */
  order: 'json',
} as const;

/** A checklist item. Stored inside the `checklist` json field. */
export interface ChecklistItem {
  /** Stable within the note. */
  id: string;
  text: string;
  done: boolean;
  /** Position, 0-based. Redundant with array order but survives a merge. */
  position: number;
  /** Epoch millis. */
  updatedAt: number;
}

/** A table stored inside a note, for quick reference tables. */
export interface NoteTable {
  /** Header row. */
  header: string[];
  /** Body rows. All rows have `header.length` cells. */
  rows: string[][];
  /** Whether the first column is a row label. */
  rowHeaders: boolean;
}

/** An embedded object. Either a URL preview or a synced asset. */
export interface Embed {
  /** URL for a link preview, or `xak:{attachmentId}` for a synced asset. */
  target: string;
  /** Cached title. */
  title: string;
  /** Cached description. */
  description: string;
  /** Cached image URL. */
  image: string;
  /** Site name for a link preview. */
  siteName: string;
  /** Epoch millis the preview was fetched. Zero when never fetched. */
  fetchedAt: number;
  /** True when the target is a synced asset rather than a URL. */
  internal: boolean;
}

/** A backlink, resolved. */
export interface Backlink {
  /** Note that contains the link. */
  fromId: string;
  fromTitle: string;
  /** Text of the link as the author wrote it. */
  label: string;
  /** Character offset in the source body, for scroll-to. */
  offset: number;
  /** Context snippet around the link. */
  context: string;
}

/** One node of the note graph. */
export interface GraphNode {
  id: string;
  title: string;
  /** Undirected degree. */
  degree: number;
  colour: string;
  pinned: boolean;
  /** True when the note has no inbound links. */
  orphan: boolean;
}

/** One edge of the note graph. */
export interface GraphEdge {
  from: string;
  to: string;
  /** Number of distinct mentions. */
  weight: number;
}

/** A note, as the UI consumes it. */
export interface Note {
  /** Document id. Stable for the note's whole life. */
  id: string;
  title: string;
  body: string;
  /** 'html' or 'md'. The editor reads and writes this. */
  bodyFormat: 'html' | 'md';
  notebookId: string;
  tags: string[];
  colour: string;
  pinnedAt: number;
  links: string[];
  backlinks: string[];
  locked: boolean;
  lockIterations: number;
  checklist: ChecklistItem[];
  table: NoteTable | null;
  dailyDate: string;
  linkPreviews: Record<string, Embed>;
  readingMinutes: number;
  /** Epoch millis. From the head's revTs, which is the honest "last touched". */
  editedAt: number;
  createdAt: number;
  /** Operations still queued for this note. */
  pending: number;
  /** True when a conflict report is open on this note. */
  conflicted: boolean;
  /** True when the note is in the trash. */
  trashed: boolean;
  /** Decrypted title when locked and unlocked in this session. */
  decryptedTitle: string | null;
}

/** A notebook. `parentId` empty means top level. */
export interface Notebook {
  id: string;
  name: string;
  parentId: string;
  /** Sort key within the parent. Decimal string so it lexically sorts. */
  order: string;
  /** Hex colour, or empty. */
  colour: string;
  /** Lucide icon name, or empty for the folder default. */
  icon: string;
  /** JSON notebook settings: default colour, new note template, ink preset. */
  settings: NotebookSettings;
  noteCount: number;
  childCount: number;
  pending: number;
}

/** Per-notebook settings, stored as json. */
export interface NotebookSettings {
  /** Applied to new notes in this notebook. */
  defaultColour: string;
  /** Template id used for new notes here. */
  templateId: string;
  /** Ink smoothing preset: 'smooth' | 'balanced' | 'responsive'. */
  inkSmoothing: 'smooth' | 'balanced' | 'responsive';
  /** Default nib tool for new notes. */
  inkTool: string;
  /** Whether new notes in this notebook are locked. */
  lockedByDefault: boolean;
  /** Show sub-notebook notes in this notebook's list. */
  includeChildren: boolean;
}

/** How the note list is sorted. */
export type NoteSort =
  | 'edited-desc'
  | 'edited-asc'
  | 'created-desc'
  | 'created-asc'
  | 'title-asc'
  | 'title-desc'
  | 'manual';

/** The notes app's view state. Purely local, never synced. */
export interface NotesViewState {
  selectedNoteId: string | null;
  selectedNotebookId: string | null;
  /** 'note' shows the editor, 'graph' the graph, 'calendar' the calendar. */
  pane: 'note' | 'graph' | 'calendar' | 'search';
  sort: NoteSort;
  /** Ascending false means descending. */
  ascending: boolean;
  query: string;
  showTrash: boolean;
  showPinned: boolean;
  tagFilter: string[];
  /** Ink canvas visible on the current note. */
  inkMode: boolean;
  outlineOpen: boolean;
  backlinksOpen: boolean;
  focusMode: boolean;
  theme: 'dark' | 'light';
  /** Sidebar width in px, persisted per user preference. */
  sidebarWidth: number;
  /** Whether the daily note for today has been created. */
  dailyNoteOpen: boolean;
}

/** Word and character statistics for the focus mode readout. */
export interface NoteStats {
  words: number;
  characters: number;
  charactersNoSpaces: number;
  sentences: number;
  paragraphs: number;
  readingMinutes: number;
  /** Words written today across all notes. */
  wordsToday: number;
  /** Goal set by the user, zero when unset. */
  goal: number;
}

/** A share permission level. Ordered least to most capable. */
export type SharePermission = 'view' | 'comment' | 'edit';

/** A share link as stored in `shared_links/{linkId}`. */
export interface ShareLink {
  id: string;
  /** Document the link resolves to. */
  docId: string;
  /** Owner's uid. */
  ownerId: string;
  permission: SharePermission;
  /** Epoch millis the link was created. */
  createdAt: number;
  /** Epoch millis the link expires. Zero means never. */
  expiresAt: number;
  /** Epoch millis the link was revoked. Zero means live. */
  revokedAt: number;
  /** Number of times the link was opened. */
  openCount: number;
  /** Epoch millis of the most recent open. */
  lastOpenedAt: number;
  /** True when the link requires the viewer to be signed in. */
  requiresAuth: boolean;
  /** Optional passphrase hint. Never the passphrase itself. */
  passphraseHint: string | null;
}

/** A collaborator entry on a shared document's ACL. */
export interface Collaborator {
  uid: string;
  email: string | null;
  permission: SharePermission;
  addedAt: number;
  addedBy: string;
  /** Epoch millis of the most recent access. Zero when never opened. */
  lastAccessAt: number;
}

/** One audit trail entry. Append-only. */
export interface AuditEvent {
  id: string;
  docId: string;
  /** Actor uid. */
  uid: string;
  deviceId: string;
  /** 'link-created' | 'link-revoked' | 'link-opened' | 'acl-added' | ... */
  action: string;
  /** Permission involved, when relevant. */
  permission: SharePermission | null;
  /** Link id, when relevant. */
  linkId: string | null;
  /** Free detail. Never contains note content. */
  detail: string;
  at: number;
  /** Approximate originating IP, recorded server-side only. */
  ip: string | null;
}

// ---------------------------------------------------------------------------
// Constructors and helpers
// ---------------------------------------------------------------------------

/** The empty notebook settings. */
export const DEFAULT_NOTEBOOK_SETTINGS: NotebookSettings = {
  defaultColour: '',
  templateId: '',
  inkSmoothing: 'balanced',
  inkTool: 'pen',
  lockedByDefault: false,
  includeChildren: true,
};

/** An empty note, used before the engine has the document. */
export function emptyNote(id: string): Note {
  return {
    id,
    title: '',
    body: '',
    bodyFormat: 'html',
    notebookId: '',
    tags: [],
    colour: '',
    pinnedAt: 0,
    links: [],
    backlinks: [],
    locked: false,
    lockIterations: 0,
    checklist: [],
    table: null,
    dailyDate: '',
    linkPreviews: {},
    readingMinutes: 0,
    editedAt: 0,
    createdAt: 0,
    pending: 0,
    conflicted: false,
    trashed: false,
    decryptedTitle: null,
  };
}

/**
 * Normalises a tag: trims, collapses internal whitespace to single spaces,
 * lowercases. Applied on write so `Tags` and `tags ` are the same tag and the
 * tag cloud does not show duplicates.
 */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, 48);
}

/** Normalises and de-duplicates a tag list, sorted for stable merges. */
export function normalizeTags(raw: string[]): string[] {
  const out: string[] = [];
  for (const tag of raw) {
    const normalized = normalizeTag(tag);
    if (!normalized) continue;
    if (out.indexOf(normalized) < 0) out.push(normalized);
  }
  return out.sort();
}

/**
 * Renders a note's plain text for indexing: title plus body with markup
 * stripped. Kept separate from the markdown converter so search works on
 * locked notes too (a locked note's plaintext is only available once
 * decrypted, and we say so rather than indexing the ciphertext).
 */
export function notePlainText(title: string, body: string, format: 'html' | 'md'): string {
  const stripped =
    format === 'html'
      ? body
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          // `&amp;` decoded LAST so `&amp;lt;` does not collapse to `<`.
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
      : body.replace(/[#*_>`~\[\]()!-]/g, ' ');
  return `${title}\n${stripped}`.replace(/\s+/g, ' ').trim();
}

/** Computes real word and character statistics. */
export function computeStats(
  text: string,
  goal = 0,
  wordsToday = 0,
): NoteStats {
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
  const sentences = trimmed
    ? trimmed.split(/[.!?]+(?=\s|$)/).filter((s) => s.trim().length > 0).length
    : 0;
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim().length > 0).length;
  return {
    words,
    characters: text.length,
    charactersNoSpaces: text.replace(/\s/g, '').length,
    sentences,
    paragraphs,
    readingMinutes: Math.max(1, Math.round(words / 220)),
    wordsToday,
    goal,
  };
}

/** A daily note id, stable for a given date so re-opening finds the same note. */
export function dailyNoteId(date: string): string {
  return `note_daily_${date.replace(/-/g, '')}`;
}

/** True when the string looks like a YYYY-MM-DD date. */
export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Today as YYYY-MM-DD in the user's local timezone, not UTC. */
export function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Formats an ISO date as a human label. No locale dependency on purpose. */
export function formatIsoDate(iso: string): string {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  const monthIndex = parseInt(parts[1], 10) - 1;
  const month = months[monthIndex] ?? parts[1];
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
    new Date(parseInt(parts[0], 10), monthIndex, parseInt(parts[2], 10)).getDay()
  ];
  return `${weekday}, ${month} ${parseInt(parts[2], 10)}, ${parts[0]}`;
}

/** Colour palette offered for notes. Empty string means "no colour". */
export const NOTE_COLOURS = [
  '',
  '#ef4444',
  '#f97316',
  '#eab308',
  '#84cc16',
  '#22c55e',
  '#14b8a6',
  '#06b6d4',
  '#3b82f6',
  '#6366f1',
  '#a855f7',
  '#ec4899',
  '#a1a1aa',
];

/** A deterministic colour from a note id, used by the graph view. */
export function colourForId(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  const palette = NOTE_COLOURS.filter(Boolean);
  return palette[hash % palette.length];
}

/**
 * Parses the wiki-link syntax `[[note id]]` or `[[note id|label]]` out of a
 * body. This is what populates the `links` field and the graph.
 */
export function extractWikiLinks(body: string): string[] {
  const out: string[] = [];
  const pattern = /\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g;
  let match = pattern.exec(body);
  while (match) {
    const target = match[1].trim();
    if (target && out.indexOf(target) < 0) out.push(target);
    match = pattern.exec(body);
  }
  return out;
}

/** Extracts bare `[[...]]` occurrences with their offsets and labels. */
export function extractWikiLinkSpans(
  body: string,
): Array<{ target: string; label: string; offset: number }> {
  const out: Array<{ target: string; label: string; offset: number }> = [];
  const pattern = /\[\[([^\]|#]+)(?:[#|]([^\]]*))?\]\]/g;
  let match = pattern.exec(body);
  while (match) {
    const target = match[1].trim();
    if (target) {
      out.push({
        target,
        label: (match[2] ?? match[1]).trim(),
        offset: match.index,
      });
    }
    match = pattern.exec(body);
  }
  return out;
}

/** Builds the context snippet around a link for the backlinks panel. */
export function linkContext(body: string, offset: number, radius = 90): string {
  const start = Math.max(0, offset - radius);
  const end = Math.min(body.length, offset + radius);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < body.length ? '...' : '';
  return `${prefix}${body.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

/**
 * Extracts bare URLs so link previews can be fetched for them. Skips URLs
 * already inside an `href` attribute or a markdown link, because those have a
 * title from their own markup and do not need a preview.
 */
export function extractBareUrls(body: string): string[] {
  const stripped = body.replace(/\b(href|src)=["'][^"']*["']/gi, ' ');
  const pattern = /https?:\/\/[^\s<>"')\]]+/g;
  const out: string[] = [];
  let match = pattern.exec(stripped);
  while (match) {
    const url = match[0].replace(/[.,;:!?]+$/, '');
    if (out.indexOf(url) < 0) out.push(url);
    match = pattern.exec(stripped);
  }
  return out;
}

/** The body a new note starts with, given a template's body format. */
export function emptyBody(format: 'html' | 'md'): string {
  return format === 'md' ? '' : '<p></p>';
}
