/**
 * ============================================================================
 * XAKTEIR SUITE — DOCUMENT MODEL AND STORAGE
 * ============================================================================
 *
 * The layer between `types.ts` (shapes) and the sync engine (bytes). It owns
 * two things: the field map, which decides how a `SuiteDoc` is laid out across
 * the sync layer's flat field map, and the read/write path that turns a
 * `LocalDoc` head back into a typed projection.
 *
 * ---------------------------------------------------------------------------
 * THE FIELD MAP, AND WHY IT IS NOT ONE JSON BLOB
 * ---------------------------------------------------------------------------
 *
 * It would have been much less code to serialise the whole projection into a
 * single `json` field. It would also have thrown away the concurrency model,
 * because the merge layer treats every field type differently:
 *
 *   - `str` fields get a real three-way text merge (`sync/merge.ts`). Two
 *     devices that edited the same paragraph while both offline come back with
 *     both paragraphs intact.
 *   - every other type is last-writer-wins at the granularity of the field.
 *
 * So a single `json` payload would make the entire document one LWW unit: two
 * people editing two *different* slides in the same deck would each rewrite the
 * whole deck, and one of them would lose. "Field-granularity LWW" in the design
 * notes only means something if the fields line up with the units a person
 * edits. They do here:
 *
 *   Write    `body`            str   -> three-way merge, and the OT target
 *            `templateId`      str
 *            `driveFileId`     str
 *   Slides   `deck`            json  theme, aspect, convertedFrom
 *            `slide:{id}`      json  one field per slide
 *   Sheets   `sheet`           json  headers, frozen, named ranges, dimensions
 *            `cell:{r}:{c}`    str   sparse; three-way merge per cell
 *            `formula:{r}:{c}` str   sparse
 *   Forms    `form`            json  description, response wiring
 *            `question:{id}`   json  one field per question
 *   Assets   `asset`           json
 *
 * Common to every kind: `title` (str, merged), `ownerId` (str), `createdAt`
 * (num) and `acl` (json).
 *
 * The consequence is that a deck reordered on a phone while it is being edited
 * on a laptop converges: the order lives in `deck`, the prose lives in
 * `slide:{id}`, and neither write touches the other's field.
 *
 * ---------------------------------------------------------------------------
 * WHERE OT AND THE MERGE LAYER MEET
 * ---------------------------------------------------------------------------
 *
 * `body` is both the three-way-merged field and the live OT document. Both
 * mechanisms want to be authoritative, so exactly one of them is at any moment:
 *
 *   - While a live session is running, the `TextSession` owns the text. Every
 *     local change is written to `body` alongside a `bodyPacked` field holding
 *     the packed operation and the revision it was generated against.
 *   - A peer that sees `bodyPacked.rev` equal to its own session revision can
 *     prove the incoming operation was generated against the text it currently
 *     has, and applies it with `applyRemote`. That is the fast path: correct
 *     carets, no flicker, no merge markers.
 *   - Anything else — the peer was behind, the packed operation is missing, or
 *     the session produced text that disagrees with what the merge layer
 *     settled on — falls back to `reset`. `reset` is always correct: it adopts
 *     the stored value verbatim. It just costs a caret jump.
 *
 * The fallback is not a hedge against a bug. It is what makes the two layers
 * composable: an OT participant and a plain reader of the same field always end
 * up with the same bytes, because the OT participant checks its own result
 * against the stored value and yields when they disagree.
 *
 * Nothing here talks to Firestore directly. Every write goes through
 * `SyncEngine.write`, which means every change is in the durable outbox before
 * it is visible locally.
 */

import { jsonField, newSyncId, numField, readField, strField } from '@/lib/sync';
import type { FieldValue, LocalDoc, SyncEngine, SyncId, SyncScope } from '@/lib/sync';
import { TextSession, packOperation, unpackOperation } from './ot';
import {
  appForKind,
  isSuiteKind,
  kindForApp,
  PERMISSION_RANK,
  type SuiteAppId,
  type SuiteAclEntry,
  type SuiteDoc,
  type SuiteDocKind,
  type SuitePermission,
  type SheetsDoc,
  type SlidesDoc,
  type FormsDoc,
  type AssetDoc,
  type WriteDoc,
} from './types';

// ---------------------------------------------------------------------------
// Field names
// ---------------------------------------------------------------------------

/** Fields every suite document has, regardless of kind. */
export const COMMON_FIELDS = {
  title: 'title',
  ownerId: 'ownerId',
  createdAt: 'createdAt',
  acl: 'acl',
} as const;

/** Write-only fields. */
export const WRITE_FIELDS = {
  body: 'body',
  bodyFormat: 'bodyFormat',
  templateId: 'templateId',
  driveFileId: 'driveFileId',
} as const;

/**
 * The packed form of the last live operation, written in the same operation as
 * `body` so the two can never arrive separately. Shape documented on
 * {@link LiveTextPacked}.
 */
export const LIVE_PACKED_FIELD = 'bodyPacked';

/** Per-kind structural field. */
const DECK_FIELD = 'deck';
const SHEET_FIELD = 'sheet';
const FORM_FIELD = 'form';
const ASSET_FIELD = 'asset';

/** Unit prefixes. Anything under one of these is content, not metadata. */
const UNIT_PREFIXES: Record<SuiteDocKind, readonly string[]> = {
  'suite.write': [],
  'suite.slides': ['slide:'],
  'suite.sheets': ['cell:', 'formula:'],
  'suite.forms': ['question:'],
  'suite.asset': [],
};

/**
 * True when `field` holds a unit of content for `kind`.
 *
 * Used to find fields the new payload no longer produces. A slide that was
 * deleted must have its field unset, otherwise the tombstone survives in the
 * head and the slide reappears on the next cold start.
 */
export function isUnitField(kind: SuiteDocKind, field: string): boolean {
  return UNIT_PREFIXES[kind].some((prefix) => field.startsWith(prefix));
}

/** One top-level sync field a projection is made of. */
export interface PayloadField {
  field: string;
  /** Null means "this field must be absent". */
  value: FieldValue | null;
}

// ---------------------------------------------------------------------------
// Derived values
// ---------------------------------------------------------------------------

/**
 * Heading outline for a document body.
 *
 * Derived rather than stored. `types.ts` marks `outline` "computed not
 * trusted", and that is the honest description: an outline kept in sync is an
 * outline that can disagree with the body it describes after a merge. Recomputing
 * costs a regex pass over the body, which is cheaper than being wrong.
 */
export function buildOutline(
  body: string,
  format: WriteDoc['bodyFormat'],
): WriteDoc['outline'] {
  const out: WriteDoc['outline'] = [];
  const seen = new Map<string, number>();
  const push = (level: number, raw: string, offset: number) => {
    const text = stripTags(raw).replace(/\s+/g, ' ').trim();
    if (!text) return;
    const base = slugify(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.push({ level, text, offset, anchor: count === 0 ? base : `${base}-${count}` });
  };

  if (format === 'md') {
    const pattern = /^(#{1,6})[ \t]+(.+)$/gm;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(body)) !== null) {
      push(match[1].length, match[2], match.index);
    }
    return out;
  }

  const pattern = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\s*\1\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null) {
    push(Number(match[1]), match[2], match.index);
  }
  return out;
}

/** Word count that does not count markup as words. */
export function countWords(body: string, format: WriteDoc['bodyFormat']): number {
  const text = format === 'html' ? stripTags(body).replace(/&[a-z]+;/gi, ' ') : body;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter((word) => word.length > 0).length;
}

/** Removes HTML tags and collapses the gaps they leave behind. */
function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ');
}

/** URL-safe slug. Falls back to a stable placeholder rather than an empty anchor. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'section';
}

// ---------------------------------------------------------------------------
// Payload <-> fields
// ---------------------------------------------------------------------------

/**
 * Splits a projection into the top-level sync fields that carry it.
 *
 * A null value means the field has to be removed: a cell that was cleared, a
 * slide whose content moved out of the payload. The caller diffs this against
 * the current head and writes only what changed, which is what gives the field
 * map its granularity.
 */
export function payloadFields(kind: SuiteDocKind, payload: SuiteDoc['payload']): PayloadField[] {
  switch (kind) {
    case 'suite.write':
      return writeFields(payload as WriteDoc);
    case 'suite.slides':
      return slideFields(payload as SlidesDoc);
    case 'suite.sheets':
      return sheetFields(payload as SheetsDoc);
    case 'suite.forms':
      return formFields(payload as FormsDoc);
    case 'suite.asset':
      return assetFields(payload as AssetDoc);
    default:
      throw new Error(`No field map for document kind ${kind}`);
  }
}

function writeFields(doc: WriteDoc): PayloadField[] {
  return [
    { field: WRITE_FIELDS.body, value: strField(doc.body) },
    { field: WRITE_FIELDS.bodyFormat, value: strField(doc.bodyFormat) },
    { field: WRITE_FIELDS.templateId, value: strField(doc.templateId) },
    { field: WRITE_FIELDS.driveFileId, value: strField(doc.driveFileId) },
  ];
}

function slideFields(doc: SlidesDoc): PayloadField[] {
  const out: PayloadField[] = [
    {
      field: DECK_FIELD,
      value: jsonField({
        theme: doc.theme,
        aspect: doc.aspect,
        convertedFrom: doc.convertedFrom,
      }),
    },
  ];
  for (const slide of doc.slides) {
    out.push({
      field: `slide:${slide.id}`,
      value: jsonField({
        id: slide.id,
        layout: slide.layout,
        title: slide.title,
        blocks: slide.blocks,
        notes: slide.notes,
        background: slide.background,
        durationSec: slide.durationSec,
        order: slide.order,
        broken: slide.broken,
      }),
    });
  }
  return out;
}

function sheetFields(doc: SheetsDoc): PayloadField[] {
  const out: PayloadField[] = [
    {
      field: SHEET_FIELD,
      value: jsonField({
        rowHeaders: doc.rowHeaders,
        colHeaders: doc.colHeaders,
        frozen: doc.frozen,
        namedRanges: doc.namedRanges,
        rows: doc.cells.length,
        cols: doc.cells.reduce((max, row) => Math.max(max, row.length), 0),
      }),
    },
  ];
  for (let row = 0; row < doc.cells.length; row += 1) {
    const cells = doc.cells[row];
    for (let col = 0; col < cells.length; col += 1) {
      // Sparse on purpose. An empty cell costs no field, so a 1000-row sheet
      // with twenty filled cells is twenty fields rather than twenty thousand,
      // and clearing a cell produces an explicit unset rather than a silent
      // empty string that a peer could not distinguish from "never written".
      if (cells[col] !== '') {
        out.push({ field: cellField(row, col), value: strField(cells[col]) });
      } else {
        out.push({ field: cellField(row, col), value: null });
      }
      const formula = doc.formulas[`${row},${col}`];
      out.push({
        field: formulaField(row, col),
        value: formula ? strField(formula) : null,
      });
    }
  }
  return out;
}

function formFields(doc: FormsDoc): PayloadField[] {
  const out: PayloadField[] = [
    {
      field: FORM_FIELD,
      value: jsonField({
        description: doc.description,
        responseSheetId: doc.responseSheetId,
        responseRange: doc.responseRange,
        responseColumns: doc.responseColumns,
        acceptsResponses: doc.acceptsResponses,
      }),
    },
  ];
  for (const question of doc.questions) {
    out.push({
      field: `question:${question.id}`,
      value: jsonField({
        id: question.id,
        kind: question.kind,
        label: question.label,
        help: question.help,
        required: question.required,
        choices: question.choices,
        min: question.min,
        max: question.max,
        order: question.order,
      }),
    });
  }
  return out;
}

function assetFields(doc: AssetDoc): PayloadField[] {
  return [
    {
      field: ASSET_FIELD,
      value: jsonField({
        storagePath: doc.storagePath,
        mimeType: doc.mimeType,
        bytes: doc.bytes,
        colour: doc.colour,
        tags: doc.tags,
        usedBy: doc.usedBy,
        uploadedBy: doc.uploadedBy,
      }),
    },
  ];
}

/** Sync field for one cell. */
export function cellField(row: number, col: number): string {
  return `cell:${row}:${col}`;
}

/** Sync field for one cell's formula. */
export function formulaField(row: number, col: number): string {
  return `formula:${row}:${col}`;
}

/** Parses `cell:{row}:{col}` back into coordinates, or null when it is not one. */
export function parseCellField(field: string): { row: number; col: number } | null {
  const match = /^cell:(\d+):(\d+)$/.exec(field);
  if (!match) return null;
  return { row: Number(match[1]), col: Number(match[2]) };
}

/**
 * Rebuilds a projection from a head's field map.
 *
 * `id` and `title` are passed in rather than read from `payload` because they
 * are owned by the head, not by the content. Keeping them out of the payload
 * entirely is what stops the two copies from drifting: there is only ever one.
 */
export function payloadFromFields(
  kind: SuiteDocKind,
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): SuiteDoc['payload'] {
  switch (kind) {
    case 'suite.write':
      return writeFromFields(fields, id, title);
    case 'suite.slides':
      return slidesFromFields(fields, id, title);
    case 'suite.sheets':
      return sheetsFromFields(fields, id, title);
    case 'suite.forms':
      return formsFromFields(fields, id, title);
    case 'suite.asset':
      return assetFromFields(fields, id, title);
    default:
      throw new Error(`No reader for document kind ${kind}`);
  }
}

function writeFromFields(
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): WriteDoc {
  const body = readField<string>(fields[WRITE_FIELDS.body]) ?? '';
  const bodyFormat =
    (readField<string>(fields[WRITE_FIELDS.bodyFormat]) as WriteDoc['bodyFormat'] | undefined) ??
    'html';
  return {
    id,
    title,
    body,
    bodyFormat,
    outline: buildOutline(body, bodyFormat),
    wordCount: countWords(body, bodyFormat),
    templateId: readField<string>(fields[WRITE_FIELDS.templateId]) ?? '',
    driveFileId: readField<string>(fields[WRITE_FIELDS.driveFileId]) ?? '',
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? 0,
    editedAt: 0,
    editedBy: '',
  };
}

function slidesFromFields(
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): SlidesDoc {
  const deck = readField<{
    theme: string;
    aspect: SlidesDoc['aspect'];
    convertedFrom: SyncId | null;
  }>(fields[DECK_FIELD]);

  const slides: SlidesDoc['slides'] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (!field.startsWith('slide:')) continue;
    const slide = readField<SlidesDoc['slides'][number]>(value);
    if (slide) slides.push(slide);
  }
  // The head's field order is an object key order, which is insertion order for
  // string keys but is not a contract worth relying on for a slide deck.
  slides.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));

  return {
    id,
    title,
    slides,
    theme: deck?.theme ?? 'light',
    aspect: deck?.aspect ?? '16:9',
    convertedFrom: deck?.convertedFrom ?? null,
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? 0,
    editedAt: 0,
    editedBy: '',
  };
}

function sheetsFromFields(
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): SheetsDoc {
  const meta = readField<{
    rowHeaders: boolean;
    colHeaders: boolean;
    frozen: { rows: number; cols: number };
    namedRanges: Record<string, string>;
    rows: number;
    cols: number;
  }>(fields[SHEET_FIELD]);

  const rows = meta?.rows ?? 0;
  const cols = meta?.cols ?? 0;
  const cells: string[][] = [];
  for (let row = 0; row < rows; row += 1) {
    cells.push(new Array<string>(cols).fill(''));
  }
  const formulas: Record<string, string> = {};

  for (const [field, value] of Object.entries(fields)) {
    const cell = parseCellField(field);
    if (cell) {
      const text = readField<string>(value);
      if (text !== undefined && cell.row < rows && cell.col < cols) {
        cells[cell.row][cell.col] = text;
      }
      continue;
    }
    const formula = /^formula:(\d+):(\d+)$/.exec(field);
    if (formula) {
      const text = readField<string>(value);
      if (text !== undefined) formulas[`${formula[1]},${formula[2]}`] = text;
    }
  }

  return {
    id,
    title,
    cells,
    rowHeaders: meta?.rowHeaders ?? true,
    colHeaders: meta?.colHeaders ?? true,
    formulas,
    namedRanges: meta?.namedRanges ?? {},
    frozen: meta?.frozen ?? { rows: 0, cols: 0 },
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? 0,
    editedAt: 0,
    editedBy: '',
  };
}

function formsFromFields(
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): FormsDoc {
  const meta = readField<{
    description: string;
    responseSheetId: SyncId | null;
    responseRange: string | null;
    responseColumns: Record<string, string>;
    acceptsResponses: boolean;
  }>(fields[FORM_FIELD]);

  const questions: FormsDoc['questions'] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (!field.startsWith('question:')) continue;
    const question = readField<FormsDoc['questions'][number]>(value);
    if (question) questions.push(question);
  }
  questions.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));

  return {
    id,
    title,
    description: meta?.description ?? '',
    questions,
    responseSheetId: meta?.responseSheetId ?? null,
    responseRange: meta?.responseRange ?? null,
    responseColumns: meta?.responseColumns ?? {},
    acceptsResponses: meta?.acceptsResponses ?? false,
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? 0,
    editedAt: 0,
    editedBy: '',
  };
}

function assetFromFields(
  fields: Record<string, FieldValue>,
  id: SyncId,
  title: string,
): AssetDoc {
  const meta = readField<{
    storagePath: string;
    mimeType: string;
    bytes: number;
    colour: string;
    tags: string[];
    usedBy: SyncId[];
    uploadedBy: string;
  }>(fields[ASSET_FIELD]);

  return {
    id,
    title,
    storagePath: meta?.storagePath ?? '',
    mimeType: meta?.mimeType ?? 'application/octet-stream',
    bytes: meta?.bytes ?? 0,
    colour: meta?.colour ?? '',
    tags: meta?.tags ?? [],
    usedBy: meta?.usedBy ?? [],
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? 0,
    uploadedBy: meta?.uploadedBy ?? '',
  };
}

// ---------------------------------------------------------------------------
// Head -> SuiteDoc
// ---------------------------------------------------------------------------

/** The owner entry every new document starts with. */
export function ownerAcl(uid: string, at = Date.now()): SuiteAclEntry[] {
  return [{ principal: uid, permission: 'owner', grantedBy: uid, grantedAt: at, expiresAt: null }];
}

/**
 * The device that last wrote anything in this document.
 *
 * Taken from the per-field clocks rather than from a single `editedBy` field,
 * because an `editedBy` field would itself be a field that gets overwritten and
 * would therefore answer a question the clocks can already answer exactly.
 */
function lastEditor(head: LocalDoc['head']): string {
  let best: { dev: string; seq: number; ts: number } | null = null;
  for (const clock of Object.values(head.clocks)) {
    if (
      !best ||
      clock.seq > best.seq ||
      (clock.seq === best.seq && clock.ts > best.ts)
    ) {
      best = clock;
    }
  }
  return best?.dev ?? head.createdBy;
}

/**
 * Turns a sync head into a typed suite document.
 *
 * Returns null for anything the suite does not own, so callers can filter with
 * one predicate instead of re-checking the kind at every use site.
 */
export function docFromLocal(local: LocalDoc): SuiteDoc | null {
  const { head } = local;
  if (!isSuiteKind(head.kind)) return null;
  if (head.deleted) return null;

  const fields = head.fields;
  const title = readField<string>(fields[COMMON_FIELDS.title]) ?? '';
  const ownerId = readField<string>(fields[COMMON_FIELDS.ownerId]) ?? head.createdBy;
  const acl = readField<SuiteAclEntry[]>(fields[COMMON_FIELDS.acl]) ?? ownerAcl(ownerId);
  const payload = payloadFromFields(head.kind, fields, head.id, title);

  return {
    id: head.id,
    kind: head.kind,
    title,
    ownerId,
    createdAt: readField<number>(fields[COMMON_FIELDS.createdAt]) ?? head.revTs,
    editedAt: head.revTs,
    editedByDevice: lastEditor(head),
    acl,
    deleted: false,
    pending: local.pending,
    conflicted: local.conflict !== null,
    bytes: head.bytes,
    payload,
    fields,
  };
}

/** The permission a principal holds on a document, or `none`. */
export function permissionFor(doc: SuiteDoc, principal: string): SuitePermission {
  if (principal && doc.ownerId === principal) return 'owner';
  const now = Date.now();
  let best: SuitePermission = 'none';
  for (const entry of doc.acl) {
    if (entry.expiresAt !== null && entry.expiresAt < now) continue;
    if (entry.principal === principal) {
      if (PERMISSION_RANK[entry.permission] > PERMISSION_RANK[best]) best = entry.permission;
    } else if (entry.principal === 'anyone') {
      // `anyone` grants what it says, but never ownership: a public link can
      // make a document public, it cannot make everyone its owner.
      const level: SuitePermission =
        entry.permission === 'owner' ? 'edit' : entry.permission;
      if (PERMISSION_RANK[level] > PERMISSION_RANK[best]) best = level;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

/** What a caller has to supply to create a document. */
export interface CreateSuiteDocOptions {
  kind: SuiteDocKind;
  title: string;
  ownerId: string;
  scope?: SyncScope;
  /** Overrides the generated id. Used when a template already knows it. */
  id?: SyncId;
  /** Partial projection to start from. Missing members take their default. */
  initial?: Partial<SuiteDoc['payload']>;
}

/** An empty projection for a kind. Every member is present, none are optional. */
export function emptyPayload(kind: SuiteDocKind, id: SyncId, ownerId: string): SuiteDoc['payload'] {
  const now = Date.now();
  switch (kind) {
    case 'suite.write':
      return {
        id,
        title: '',
        body: '',
        bodyFormat: 'html',
        outline: [],
        wordCount: 0,
        templateId: '',
        driveFileId: '',
        createdAt: now,
        editedAt: now,
        editedBy: ownerId,
      } satisfies WriteDoc;
    case 'suite.slides':
      return {
        id,
        title: '',
        slides: [],
        theme: 'light',
        aspect: '16:9',
        convertedFrom: null,
        createdAt: now,
        editedAt: now,
        editedBy: ownerId,
      } satisfies SlidesDoc;
    case 'suite.sheets':
      return {
        id,
        title: '',
        cells: Array.from({ length: 20 }, () => new Array<string>(8).fill('')),
        rowHeaders: true,
        colHeaders: true,
        formulas: {},
        namedRanges: {},
        frozen: { rows: 0, cols: 0 },
        createdAt: now,
        editedAt: now,
        editedBy: ownerId,
      } satisfies SheetsDoc;
    case 'suite.forms':
      return {
        id,
        title: '',
        description: '',
        questions: [],
        responseSheetId: null,
        responseRange: null,
        responseColumns: {},
        acceptsResponses: true,
        createdAt: now,
        editedAt: now,
        editedBy: ownerId,
      } satisfies FormsDoc;
    case 'suite.asset':
      return {
        id,
        name: '',
        storagePath: '',
        mimeType: 'application/octet-stream',
        bytes: 0,
        colour: '',
        tags: [],
        usedBy: [],
        createdAt: now,
        uploadedBy: ownerId,
      } satisfies AssetDoc;
    default:
      throw new Error(`No default payload for document kind ${kind}`);
  }
}

/**
 * Writes the common header and the content units for a brand new document.
 *
 * Both halves go into a single `engine.write`, so a reader can never observe a
 * document that exists but has no content units, or the other way round.
 */
export async function createSuiteDoc(
  engine: SyncEngine,
  options: CreateSuiteDocOptions,
): Promise<SuiteDoc | null> {
  const scope = options.scope ?? 'user';
  const id = options.id ?? newSyncId('doc');
  const now = Date.now();

  const base = emptyPayload(options.kind, id, options.ownerId);
  const payload = { ...base, ...(options.initial ?? {}) } as SuiteDoc['payload'];

  const set: Record<string, FieldValue> = {
    [COMMON_FIELDS.title]: strField(options.title),
    [COMMON_FIELDS.ownerId]: strField(options.ownerId),
    [COMMON_FIELDS.createdAt]: numField(now),
    [COMMON_FIELDS.acl]: jsonField(ownerAcl(options.ownerId, now)),
  };
  for (const unit of payloadFields(options.kind, payload)) {
    if (unit.value !== null) set[unit.field] = unit.value;
  }

  await engine.write({ scope, doc: id, kind: options.kind, set });
  return readSuiteDoc(engine, id, scope);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** One suite document, or null when it does not exist or is not a suite doc. */
export function readSuiteDoc(
  engine: SyncEngine,
  doc: SyncId,
  scope: SyncScope = 'user',
): SuiteDoc | null {
  const local = engine.getDocument(scope, doc);
  if (!local) return null;
  return docFromLocal(local);
}

/** Every live suite document, newest first. */
export function listSuiteDocs(
  engine: SyncEngine,
  options: { scope?: SyncScope; app?: SuiteAppId } = {},
): SuiteDoc[] {
  const scope = options.scope;
  const wantKind = options.app ? kindForApp(options.app) : null;
  const out: SuiteDoc[] = [];
  for (const local of engine.listDocuments(scope ? { scope } : undefined)) {
    const doc = docFromLocal(local);
    if (!doc) continue;
    if (wantKind && doc.kind !== wantKind) continue;
    out.push(doc);
  }
  return out.sort((a, b) => b.editedAt - a.editedAt);
}

/** Subscribes to every change that could affect the suite document list. */
export function subscribeSuiteDocs(
  engine: SyncEngine,
  onChange: (docs: SuiteDoc[]) => void,
  options: { scope?: SyncScope; app?: SuiteAppId } = {},
): () => void {
  const emit = () => onChange(listSuiteDocs(engine, options));
  const off = engine.subscribe('documents', emit);
  emit();
  return off;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Writes the content units of a document, and only those that changed.
 *
 * This is where the field map earns its keep. The diff is against the head the
 * engine currently holds, so editing one cell writes one `str` field instead of
 * one `json` field holding every cell, and a peer editing a different cell
 * writes a different field that the merge layer never has to arbitrate.
 *
 * Units the new payload no longer produces are unset explicitly. Without that,
 * deleting a slide would leave its field in the head and the slide would come
 * back on the next cold start.
 */
export async function putPayload(
  engine: SyncEngine,
  doc: SuiteDoc,
  payload: SuiteDoc['payload'],
  scope: SyncScope = 'user',
): Promise<void> {
  const next = payloadFields(doc.kind, payload);
  const set: Record<string, FieldValue> = {};
  const unset: string[] = [];

  const nextNames = new Set<string>();
  for (const unit of next) {
    nextNames.add(unit.field);
    const current = doc.fields[unit.field];
    if (unit.value === null) {
      if (current !== undefined) unset.push(unit.field);
      continue;
    }
    // `h` is a content hash, so an unchanged value compares equal without
    // having to serialise it again.
    if (current === undefined || current.h !== unit.value.h) set[unit.field] = unit.value;
  }

  for (const field of Object.keys(doc.fields)) {
    if (nextNames.has(field)) continue;
    if (isUnitField(doc.kind, field)) unset.push(field);
  }

  if (Object.keys(set).length === 0 && unset.length === 0) return;
  await engine.write({ scope, doc: doc.id, kind: doc.kind, set, unset });
}

/** Replaces or clears one field on the document header. */
export async function patchDoc(
  engine: SyncEngine,
  doc: SuiteDoc,
  patch: { title?: string; acl?: SuiteAclEntry[] },
  scope: SyncScope = 'user',
): Promise<void> {
  const set: Record<string, FieldValue> = {};
  if (patch.title !== undefined) set[COMMON_FIELDS.title] = strField(patch.title);
  if (patch.acl !== undefined) set[COMMON_FIELDS.acl] = jsonField(patch.acl);
  if (Object.keys(set).length === 0) return;
  await engine.write({ scope, doc: doc.id, kind: doc.kind, set });
}

/** Moves a document to the trash. The row survives so the delete can propagate. */
export async function deleteSuiteDoc(
  engine: SyncEngine,
  doc: SuiteDoc,
  scope: SyncScope = 'user',
): Promise<void> {
  await engine.remove(scope, doc.id, doc.kind);
}

/** The app a document belongs to, or null when the kind is not a suite app. */
export function appOf(doc: SuiteDoc): SuiteAppId | null {
  return appForKind(doc.kind);
}

// ---------------------------------------------------------------------------
// Live text over the sync layer
// ---------------------------------------------------------------------------

/**
 * The `bodyPacked` payload.
 *
 * `rev` is the session revision the operation was generated against. A peer
 * accepts the fast path only when `rev` equals its own session revision, which
 * is the proof that the operation was produced against the text it currently
 * holds. Any other value means the peer was behind or ahead, and it falls back
 * to adopting the stored text.
 */
export interface LiveTextPacked {
  rev: number;
  dev: string;
  seq: number;
  packed: string;
}

/** A change to a live document body. */
export interface LiveTextChange {
  text: string;
  /** True when the text came from another device. */
  remote: boolean;
  /** True when the session had to adopt the stored value wholesale. */
  resynced: boolean;
}

/** Handle returned by {@link bindLiveText}. */
export interface LiveTextBinding {
  readonly docId: SyncId;
  /** The text as this session sees it. */
  text(): string;
  /** Session revision, i.e. the head revision the session is caught up to. */
  revision(): number;
  /** True when there is nothing waiting to be sent. */
  isClean(): boolean;
  /** Feed the editor's current value in. Applies and persists the change. */
  applyLocal(next: string): Promise<void>;
  /** Called for every change, local or remote. Returns an unsubscribe. */
  subscribe(listener: (change: LiveTextChange) => void): () => void;
  /** Tears down the subscription. The session is discarded, not persisted. */
  dispose(): void;
}

interface BindingOptions {
  scope: SyncScope;
  kind: SuiteDocKind;
  initial: string;
  /** Head revision the initial text was read at. */
  revision: number;
  deviceId: string;
}

/**
 * Binds a `TextSession` to the `body` field of a document.
 *
 * This is the meeting point of the two concurrency layers, and it is written so
 * that neither one has to trust the other:
 *
 *   - local edits go through the session, then land in `body` in one operation
 *     together with the packed operation, so a reader that knows nothing about
 *     OT still sees coherent text;
 *   - remote changes come from the head, and the session applies them as
 *     operations only when `bodyPacked.rev` proves the operation was generated
 *     against its own baseline;
 *   - after any remote application the result is compared against the stored
 *     text, and a mismatch discards the session's answer in favour of the
 *     merge layer's.
 *
 * That last check is what makes the arrangement honest rather than hopeful. If
 * OT and the merge layer ever disagree, the document does not fork: the live
 * participant yields, jumps its caret and carries on with the stored bytes.
 */
export function bindLiveText(engine: SyncEngine, docId: SyncId, options: BindingOptions): LiveTextBinding {
  const session = new TextSession(options.initial, options.revision);
  const listeners = new Set<(change: LiveTextChange) => void>();
  let disposed = false;
  let applyingLocal = false;

  const notify = (change: LiveTextChange) => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error('[suite] live text listener threw:', error);
      }
    }
  };

  const readBody = (): { text: string; packed: LiveTextPacked | null; rev: number; dev: string } | null => {
    const local = engine.getDocument(options.scope, docId);
    if (!local) return null;
    const fields = local.head.fields;
    const packed = readField<LiveTextPacked>(fields[LIVE_PACKED_FIELD]) ?? null;
    return {
      text: readField<string>(fields[WRITE_FIELDS.body]) ?? '',
      packed: packed && typeof packed.packed === 'string' ? packed : null,
      rev: local.head.rev,
      dev: local.head.clocks[WRITE_FIELDS.body]?.dev ?? local.head.createdBy,
    };
  };

  const onDocuments = () => {
    if (disposed || applyingLocal) return;
    const snapshot = readBody();
    if (!snapshot) return;

    // Our own write coming back. The session already holds this text, and
    // applying it again would be a double apply.
    if (snapshot.dev === engine.getDeviceId()) return;
    if (snapshot.text === session.text()) return;

    const sessionRev = session.revision();
    const packed = snapshot.packed;
    if (packed && packed.rev === sessionRev) {
      try {
        session.applyRemote(unpackOperation(packed.packed), snapshot.rev);
      } catch (error) {
        console.warn('[suite] live operation rejected, falling back to reset:', error);
      }
      // The verification. OT promised convergence; if the result does not
      // match what the merge layer settled on, the merge layer wins.
      if (session.text() === snapshot.text) {
        notify({ text: session.text(), remote: true, resynced: false });
        return;
      }
    }

    session.reset(snapshot.text, snapshot.rev);
    notify({ text: snapshot.text, remote: true, resynced: true });
  };

  const off = engine.subscribe('documents', onDocuments);

  return {
    docId,
    text: () => session.text(),
    revision: () => session.revision(),
    isClean: () => session.isClean(),

    async applyLocal(next: string): Promise<void> {
      if (disposed) return;
      const outbound = session.applyLocal(next);
      if (!outbound) return;

      // Captured before the await, because a pull can land while the write is
      // in flight and reset the session out from under us. Writing
      // `session.text()` after the await would then persist the peer's text
      // and silently drop what this participant just typed.
      const text = session.text();

      applyingLocal = true;
      try {
        const packed: LiveTextPacked = {
          rev: outbound.revision,
          dev: engine.getDeviceId(),
          seq: engine.getSequence(),
          packed: packOperation(outbound.operation),
        };
        // One operation for both fields. A reader must never see `body`
        // without the operation that explains it, or vice versa.
        await engine.write({
          scope: options.scope,
          doc: docId,
          kind: options.kind,
          set: {
            [WRITE_FIELDS.body]: strField(text),
            [LIVE_PACKED_FIELD]: jsonField(packed),
          },
        });
      } finally {
        // Clear the guard before catching up. A remote change that arrived
        // during the write was suppressed above, so replay it now; if the
        // event was only our own echo, this reads the same text and returns.
        applyingLocal = false;
        onDocuments();
      }
      notify({ text: session.text(), remote: false, resynced: false });
    },

    subscribe(listener: (change: LiveTextChange) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      off();
      listeners.clear();
    },
  };
}

/**
 * Reads the live body of a document without opening a session.
 *
 * Used by the deck and grid renderers, which need to show the text but are not
 * participants in the edit session. It reads `body` and nothing else, so a
 * document being co-edited and a document being read by an export job see the
 * same bytes.
 */
export function readBodyText(engine: SyncEngine, docId: SyncId, scope: SyncScope = 'user'): string {
  return engine.read<string>(scope, docId, WRITE_FIELDS.body, '');
}

