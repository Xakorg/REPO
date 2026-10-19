/**
 * ============================================================================
 * XAKTEIR SUITE — SHARED DOCUMENT MODEL (WIRE TYPES)
 * ============================================================================
 *
 * One document model for all five suite applications: Write, Slides, Sheets,
 * Forms and the shared Asset Library. This file declares the shapes that cross
 * the device boundary and therefore has to agree with `src/lib/suite/ot.ts`, the
 * sync wire types in `src/lib/sync/types.ts`, and the native port documented in
 * `Voltramax/.../Apps/Suite/README.md`.
 *
 * ---------------------------------------------------------------------------
 * WHY ONE MODEL INSTEAD OF FIVE
 * ---------------------------------------------------------------------------
 *
 * The suite's cross-app features are the whole point of it: a Write document
 * becomes a Slides deck, a Sheets range is embedded in a slide, a Forms
 * response becomes a Sheets row. None of that is possible if each app owns a
 * private schema, because a conversion would then be a lossy translation
 * between two schemas rather than a projection of one.
 *
 * So: every suite document is a **SuiteDoc**. `kind` decides which projection
 * is active and which fields carry meaning, but the identity, ownership,
 * permission, revision and history machinery is identical for all five. A
 * conversion (Write -> Slides) therefore never rewrites a document; it creates a
 * new one that *references* the original, so the deck never goes stale relative
 * to the prose it was made from. See `engine.ts` -> `convertWriteToDeck`.
 *
 * ---------------------------------------------------------------------------
 * THE CONCURRENCY MODEL, STATED PLAINLY
 * ---------------------------------------------------------------------------
 *
 * Two different mechanisms, deliberately separated by concern:
 *
 * 1. **At rest (Firestore, between sessions).** Field-granularity
 *    last-writer-wins with a (deviceId, seq) tiebreak, plus a real three-way
 *    text merge for text fields that need it. This is implemented once, in
 *    `src/lib/sync/merge.ts`, and documented in `SYNC_WIRE_FORMAT.md`. It is
 *    what guarantees two devices that have both been offline converge.
 *
 * 2. **Live (two cursors in one document, in one session).** Operational
 *    Transformation over a shared text body, implemented in `src/lib/suite/ot.ts`.
 *    An incoming concurrent operation is *transformed against every operation
 *    this client has sent but not yet seen acknowledged*, so both clients apply
 *    operations in the same order and end up with byte-identical text. This is
 *    genuinely conflict-free for text; there is no conflict banner because there
 *    is no conflict.
 *
 * We did not use a CRDT (Yjs is already a dependency and would have been less
 * code). The reason is stated in the README: OT keeps the wire format identical
 * to the sync layer's flat string fields, so a C++ client that can read a
 * `SuiteDoc` can also participate in a live session, whereas a CRDT would
 * require porting a binary update format to Qt before VoltraMax could co-edit a
 * deck. That trade is revisit-able; shipping a wire format VoltraMax cannot read
 * is not.
 *
 * Everything structural (reordering slides, resizing a grid, moving a form
 * question) is LWW at field granularity, which is correct because those edits are
 * discrete: two people dragging the same slide to different positions is a
 * decision, not a merge, and the later decision wins.
 */

import type { DocumentKind, FieldValue, SyncId } from '@/lib/sync/types';

// ---------------------------------------------------------------------------
// Identity and ownership
// ---------------------------------------------------------------------------

/**
 * The five suite applications plus the asset library.
 *
 * These map one-to-one onto {@link DocumentKind} values `suite.*`. The mapping
 * is a function rather than a cast so that adding an app is a compile error in
 * exactly one place.
 */
export type SuiteAppId = 'write' | 'slides' | 'sheets' | 'forms' | 'assets';

/** Every suite app, in the order the hub renders them. */
export const SUITE_APPS: readonly SuiteAppId[] = ['write', 'slides', 'sheets', 'forms', 'assets'];

/** Document kinds that belong to the suite, as opposed to notes. */
export type SuiteDocKind = Extract<DocumentKind, `suite.${string}`>;

/** Narrowing helper. True when a document kind is managed by the suite engine. */
export function isSuiteKind(kind: string): kind is SuiteDocKind {
  return kind === 'suite.write' || kind === 'suite.slides' || kind === 'suite.sheets' ||
    kind === 'suite.forms' || kind === 'suite.asset';
}

/** Maps a suite app id to the document kind it stores. */
export function kindForApp(app: SuiteAppId): SuiteDocKind {
  switch (app) {
    case 'write':
      return 'suite.write';
    case 'slides':
      return 'suite.slides';
    case 'sheets':
      return 'suite.sheets';
    case 'forms':
      return 'suite.forms';
    case 'assets':
      return 'suite.asset';
    default: {
      // Exhaustiveness guard. Adding a member to SuiteAppId without a case here
      // is a type error, which is the point.
      const never: never = app;
      throw new Error(`Unknown suite app: ${String(never)}`);
    }
  }
}

/** Maps a document kind back to the app that renders it. */
export function appForKind(kind: string): SuiteAppId | null {
  switch (kind) {
    case 'suite.write':
      return 'write';
    case 'suite.slides':
      return 'slides';
    case 'suite.sheets':
      return 'sheets';
    case 'suite.forms':
      return 'forms';
    case 'suite.asset':
      return 'assets';
    default:
      return null;
  }
}

/** Display metadata for one suite app. Used by the hub and the command palette. */
export interface SuiteAppMeta {
  id: SuiteAppId;
  name: string;
  /** One line, in the user's terms. */
  blurb: string;
  /** Route on the web build. */
  route: string;
  /** Tailwind-ish accent token, used for borders and icons. */
  accent: string;
  /** Whether a document of this kind can be the target of a conversion. */
  convertible: boolean;
}

/** The app registry. One source of truth for the hub, palette and native port. */
export const SUITE_APP_META: Record<SuiteAppId, SuiteAppMeta> = {
  write: {
    id: 'write',
    name: 'Write',
    blurb: 'Long-form documents with an outline, comments and revision history.',
    route: '/write',
    accent: '#3b82f6',
    convertible: true,
  },
  slides: {
    id: 'slides',
    name: 'Slides',
    blurb: 'Decks that can pull live text and live Sheets ranges from other documents.',
    route: '/slides',
    accent: '#eab308',
    convertible: true,
  },
  sheets: {
    id: 'sheets',
    name: 'Sheets',
    blurb: 'Grids with formulas, named ranges and per-range share permissions.',
    route: '/sheets',
    accent: '#22c55e',
    convertible: true,
  },
  forms: {
    id: 'forms',
    name: 'Forms',
    blurb: 'Surveys whose responses land as Sheets rows without an export step.',
    route: '/forms',
    accent: '#a855f7',
    convertible: true,
  },
  assets: {
    id: 'assets',
    name: 'Assets',
    blurb: 'One library of images, templates and snippets used by all four apps.',
    route: '/suite?panel=assets',
    convertible: false,
  },
};

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/**
 * Suite permissions. Deliberately the same four levels the notes share engine
 * uses, plus `owner`, so a permission check written once works for both domains.
 */
export type SuitePermission = 'none' | 'view' | 'comment' | 'edit' | 'owner';

/** Ascending order of privilege. Used for every comparison. */
export const PERMISSION_RANK: Record<SuitePermission, number> = {
  none: 0,
  view: 1,
  comment: 2,
  edit: 3,
  owner: 4,
};

/** True when `held` is at least as strong as `required`. */
export function permits(held: SuitePermission, required: SuitePermission): boolean {
  return PERMISSION_RANK[held] >= PERMISSION_RANK[required];
}

/** One entry in a document's access control list. */
export interface SuiteAclEntry {
  /** A uid, an email, or the literal `anyone`. */
  principal: string;
  permission: SuitePermission;
  /** Who granted it. */
  grantedBy: string;
  grantedAt: number;
  /** Optional expiry. Null never expires. */
  expiresAt: number | null;
}

/** Whether a named principal identifies a person or the public. */
export function principalKind(principal: string): 'anyone' | 'email' | 'uid' {
  if (principal === 'anyone') return 'anyone';
  return principal.includes('@') ? 'email' : 'uid';
}

// ---------------------------------------------------------------------------
// Write documents
// ---------------------------------------------------------------------------

/**
 * A Write document.
 *
 * `body` is deliberately the canonical text and `bodyFormat` says how to render
 * it. Slides embeds read `body` directly, so Write and Slides share one string
 * rather than one HTML blob, which is what makes "create in write, present in
 * slides" a projection instead of a copy.
 */
export interface WriteDoc {
  id: SyncId;
  title: string;
  /** Canonical text. Format given by bodyFormat. */
  body: string;
  bodyFormat: 'html' | 'md';
  /** Heading outline, recomputed on save. Drives the outline panel and decks. */
  outline: OutlineEntry[];
  /** Words in the body, computed not trusted. */
  wordCount: number;
  /** Which template produced this document, if any. */
  templateId: string;
  /** Drive document, so Sheets and Drive can offer "open the source". */
  driveFileId: string;
  createdAt: number;
  editedAt: number;
  editedBy: string;
}

/** One heading in a document outline. */
export interface OutlineEntry {
  /** 1 for h1 through 6 for h6. */
  level: number;
  text: string;
  /** Character offset of the heading in the canonical body. */
  offset: number;
  /** Stable slug, used as a slide anchor. */
  anchor: string;
}

// ---------------------------------------------------------------------------
// Slides documents
// ---------------------------------------------------------------------------

/**
 * One slide.
 *
 * A slide's content is a list of *blocks*. Blocks may be literal or borrowed:
 * a borrowed block names a source document and a path into it, and is resolved
 * at render time. That indirection is what makes a deck stay current with the
 * document it was generated from.
 */
export interface Slide {
  id: string;
  /** Slide kind. `title` and `section` get their own layouts. */
  layout: 'title' | 'section' | 'content' | 'quote' | 'image' | 'embed' | 'blank';
  title: string;
  blocks: SlideBlock[];
  /** Speaker notes. Also convertible back into a Write outline. */
  notes: string;
  /** Background colour token, not an arbitrary hex, so themes stay coherent. */
  background: string;
  /** Seconds. Zero means "use the presenter's pace". */
  durationSec: number;
  /** Sort key. Lexicographic, so reordering never rewrites other slides. */
  order: string;
  /** True while a borrowed block on this slide cannot be resolved. */
  broken: boolean;
}

/** A piece of slide content. */
export type SlideBlock =
  | { kind: 'text'; text: string; source: BlockSource }
  | { kind: 'bullets'; items: string[]; source: BlockSource }
  | { kind: 'image'; assetId: string; alt: string; source: BlockSource }
  | { kind: 'sheetsRange'; docId: SyncId; range: string; source: BlockSource }
  | { kind: 'chart'; docId: SyncId; range: string; series: string[]; source: BlockSource }
  | { kind: 'embed'; url: string; title: string; source: BlockSource };

/**
 * Where a block's bytes come from.
 *
 * `literal` means the bytes are in this document. A `ref` means they live in
 * another document and are resolved on read, which is why a deck never needs
 * regenerating when its source prose changes.
 */
export type BlockSource =
  | { type: 'literal' }
  | { type: 'ref'; docId: SyncId; path: string; anchor: string; snapshotted: string };

/** True when the block is borrowed from another document. */
export function isBorrowed(source: BlockSource): boolean {
  return source.type === 'ref';
}

/** A deck. */
export interface SlidesDoc {
  id: SyncId;
  title: string;
  slides: Slide[];
  theme: string;
  aspect: '16:9' | '4:3';
  /** Document this deck was converted from, so the conversion is traceable. */
  convertedFrom: SyncId | null;
  createdAt: number;
  editedAt: number;
  editedBy: string;
}

// ---------------------------------------------------------------------------
// Sheets documents
// ---------------------------------------------------------------------------

/** A Sheets document. */
export interface SheetsDoc {
  id: SyncId;
  title: string;
  /** Rows of cells, row-major. Always rectangular. */
  cells: string[][];
  /** Header row is meaningful and styled separately. */
  rowHeaders: boolean;
  /** Column letters are meaningful. */
  colHeaders: boolean;
  /** Formulas per cell. Keyed "R,C" so an empty formula costs nothing. */
  formulas: Record<string, string>;
  /** Named ranges, so a deck can embed "Revenue" rather than "A1:D12". */
  namedRanges: Record<string, string>;
  /** Frozen row/column count for the viewport. */
  frozen: { rows: number; cols: number };
  createdAt: number;
  editedAt: number;
  editedBy: string;
}

/**
 * A zero-based cell address. Row and column are integers; the wire form is the
 * A1 notation, which every other tool in the suite understands.
 */
export interface CellRef {
  row: number;
  col: number;
}

/** Parses "B3" or "B3:D9" into coordinates. Returns null on malformed input. */
export function parseRef(ref: string): { start: CellRef; end: CellRef } | null {
  const match = /^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/.exec(ref.trim());
  if (!match) return null;
  const start = { col: lettersToCol(match[1]), row: Number(match[2]) - 1 };
  const end = match[3]
    ? { col: lettersToCol(match[3]), row: Number(match[4]) - 1 }
    : { ...start };
  if (start.col < 0 || start.row < 0 || end.col < 0 || end.row < 0) return null;
  return { start, end };
}

/** Converts a column letter sequence to a zero-based index. */
export function lettersToCol(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

/** Converts a zero-based column index to letters. */
export function colToLetters(col: number): string {
  if (col < 0) return '';
  let n = col + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Renders a cell range in A1 notation. */
export function formatRef(range: { start: CellRef; end: CellRef }): string {
  const a = `${colToLetters(range.start.col)}${range.start.row + 1}`;
  const b = `${colToLetters(range.end.col)}${range.end.row + 1}`;
  return range.start.row === range.end.row && range.start.col === range.end.col ? a : `${a}:${b}`;
}

/** A rectangular slice of cells, with its original address so a chart can label it. */
export interface RangeValues {
  ref: string;
  rows: string[][];
  /** Resolved formulas, computed values, as strings. */
  values: string[][];
  rowCount: number;
  colCount: number;
}

// ---------------------------------------------------------------------------
// Forms documents
// ---------------------------------------------------------------------------

/** The kinds of question a form can hold. */
export type QuestionKind =
  | 'shortText'
  | 'longText'
  | 'singleChoice'
  | 'multiChoice'
  | 'rating'
  | 'date'
  | 'file'
  | 'section';

/** One question. */
export interface Question {
  id: string;
  kind: QuestionKind;
  label: string;
  help: string;
  required: boolean;
  /** Choices for the choice kinds. Empty for free text. */
  choices: string[];
  /** Bounds for `rating`. */
  min: number;
  max: number;
  /** Position. Fractional keys allow insert-without-rewrite. */
  order: string;
}

/** A form definition. */
export interface FormsDoc {
  id: SyncId;
  title: string;
  description: string;
  questions: Question[];
  /** Sheets document responses are appended to. Null until one is attached. */
  responseSheetId: SyncId | null;
  /** Sheet range responses are written into. Null until configured. */
  responseRange: string | null;
  /** Sheets columns, in order, mapping question id to column letter. */
  responseColumns: Record<string, string>;
  acceptsResponses: boolean;
  createdAt: number;
  editedAt: number;
  editedBy: string;
}

/** One submitted response, as stored in the form's own collection. */
export interface FormResponse {
  id: string;
  formId: SyncId;
  /** Question id to answer. A missing id means the question was skipped. */
  answers: Record<string, string>;
  submittedAt: number;
  /** Epoch millis, for "how long did this take". Null when unknown. */
  durationMs: number | null;
  /** Free-text comment the respondent can add to any form. */
  comment: string;
  /** Attachment ids from Firebase Storage, keyed by question id. */
  files: Record<string, string>;
  /** False once the response has been pushed into a Sheets range. */
  exported: boolean;
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

/** A shared library entry. */
export interface AssetDoc {
  id: SyncId;
  name: string;
  /** Firebase Storage path, or a data URL for tiny inline images. */
  storagePath: string;
  mimeType: string;
  bytes: number;
  /** Hex colour for non-image assets, e.g. a palette entry. */
  colour: string;
  tags: string[];
  /** Documents that reference this asset. Maintained by reference counting. */
  usedBy: SyncId[];
  createdAt: number;
  uploadedBy: string;
}

// ---------------------------------------------------------------------------
// The unified document
// ---------------------------------------------------------------------------

/**
 * A suite document as the engine holds it.
 *
 * Exactly one of the five projections is populated. `fields` is kept alongside
 * it because it is what actually gets written, and having a single structure
 * that pairs them is what stops the two from drifting apart.
 */
export interface SuiteDoc {
  id: SyncId;
  kind: SuiteDocKind;
  title: string;
  ownerId: string;
  /** Unix millis. */
  createdAt: number;
  editedAt: number;
  /** Device id of the last writer. */
  editedByDevice: string;
  /** Permissions. The owner is always present with `owner`. */
  acl: SuiteAclEntry[];
  /** Everything is a tombstone and the entry only exists so deletes propagate. */
  deleted: boolean;
  /** Operations this device has queued for this document. */
  pending: number;
  /** True when a three-way merge could not reconcile this document. */
  conflicted: boolean;
  /** Approximate encoded size, used by the storage panel. */
  bytes: number;
  /** The projection for this kind. */
  payload: WriteDoc | SlidesDoc | SheetsDoc | FormsDoc | AssetDoc;
  /** Raw field map, for the export path and for debugging a merge. */
  fields: Record<string, FieldValue>;
}

/** A suite document narrowed to one projection. */
export type SuiteDocOf<K extends SuiteDocKind> = SuiteDoc & { kind: K };

// ---------------------------------------------------------------------------
// Recent documents, templates and shortcuts
// ---------------------------------------------------------------------------

/** One entry in the hub's recent list. */
export interface RecentEntry {
  docId: SyncId;
  kind: SuiteDocKind;
  title: string;
  editedAt: number;
  /** Who last touched it. Shown as an avatar in the hub. */
  editedBy: string;
  /** True when the local copy has unsynced edits. */
  pending: number;
}

/** A suite template. */
export interface SuiteTemplate {
  id: string;
  app: SuiteAppId;
  name: string;
  description: string;
  /** Built-in templates cannot be deleted, only copied. */
  builtIn: boolean;
  /** Template body, shaped like the app's payload. */
  payload: Record<string, unknown>;
}

/** A keyboard shortcut as the palette understands it. */
export interface Shortcut {
  id: string;
  app: SuiteAppId | 'suite';
  /** Display label. */
  label: string;
  /** Human-readable chord, e.g. "Ctrl+Shift+P". */
  chord: string;
  /** Optional alternate chord, e.g. a Mac equivalent. */
  altChord: string;
  /** Group heading in the palette. */
  group: string;
  /** Keywords so the palette can find it by typing. */
  keywords: string;
}

// ---------------------------------------------------------------------------
// Formatting helpers shared by the hub and the native port
// ---------------------------------------------------------------------------

/** Coarse relative time, matching the notes layer's wording. */
export function formatRelative(epochMs: number | null): string {
  if (!epochMs) return 'never';
  const delta = Date.now() - epochMs;
  if (delta < 0) return 'in the future';
  if (delta < 1500) return 'just now';
  if (delta < 60000) return `${Math.round(delta / 1000)}s ago`;
  if (delta < 3600000) return `${Math.round(delta / 60000)}m ago`;
  if (delta < 86400000) return `${Math.round(delta / 3600000)}h ago`;
  if (delta < 2592000000) return `${Math.round(delta / 86400000)}d ago`;
  return new Date(epochMs).toLocaleDateString();
}

/** Binary byte formatting, for the storage panel. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, exponent);
  return `${value >= 100 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}

/** A document title that is never an empty string. */
export function docTitle(doc: Pick<SuiteDoc, 'title'>): string {
  const trimmed = doc.title.trim();
  return trimmed.length > 0 ? trimmed : 'Untitled';
}
