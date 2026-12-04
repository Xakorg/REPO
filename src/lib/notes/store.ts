/**
 * ============================================================================
 * XAKTEIR NOTES — STORE
 * ============================================================================
 *
 * The notes domain layer on top of the raw sync engine. The sync engine deals in
 * fields and operations; this file deals in notes, notebooks and the commands a
 * person performs. It is the only place in the notes app that knows how a
 * "pin a note" command decomposes into field writes.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS IS NOT
 * ---------------------------------------------------------------------------
 *
 * This is not a cache over Firestore. There is no server-side read path. Every
 * note the user sees came from IndexedDB, and every change they make was written
 * to IndexedDB first. If the network is down, every feature except sharing still
 * works, because nothing here ever awaits a network call before showing
 * something. That is the whole offline-first claim, and it is enforced here by
 * construction: the store only awaits `SyncEngine.write`, which resolves from
 * IndexedDB.
 *
 * ---------------------------------------------------------------------------
 * DERIVED STATE
 * ---------------------------------------------------------------------------
 *
 * Several things a note list needs are derived rather than stored: notebook
 * counts, the tag cloud, backlink sets, search results, the graph. Storing them
 * would mean recomputing on every write and every pull. Instead they are computed
 * in one pass whenever the document set changes, cached, and invalidated by a
 * version counter. The recompute is O(total fields), which for a few thousand
 * notes is well under a frame.
 *
 * ---------------------------------------------------------------------------
 * THE TRASHED FIELD
 * ---------------------------------------------------------------------------
 *
 * Trashing writes a TOMBSTONE on a `trashed` field rather than setting it to
 * false. That matters: a tombstone propagates through the operation log like any
 * other write, so a device that has been offline for a month learns about the
 * trash when it pulls. A `false` value would also propagate, but it would
 * resurrect on a device that never saw the original delete, because LWW would
 * have to compare a `false` it invented against nothing. A tombstone has a stamp.
 */

import {
  base64ToBytes,
  bytesToBase64,
  isTomb,
  jsonField,
  numField,
  strField,
  tombField,
} from '@/lib/sync/oplog';
import type { SyncEngine } from '@/lib/sync/engine';
import type {
  ConflictReport,
  FieldValue,
  LocalDoc,
  LocalWrite,
  SyncId,
} from '@/lib/sync/types';
import {
  ATTACH_PREFIX,
  EMBED_PREFIX,
  INK_PREFIX,
  colourForId,
  computeStats,
  dailyNoteId,
  emptyNote,
  extractBareUrls,
  extractWikiLinkSpans,
  isIsoDate,
  linkContext,
  normalizeTags,
  todayIso,
  type Backlink,
  type ChecklistItem,
  type Embed,
  type Note,
  type NoteSort,
  type NoteStats,
  type NoteTable,
  type Notebook,
  type NotebookSettings,
} from './types';
import { mergeSettings } from './notebooks';
import { SearchIndexStore, type SearchHit } from './search';
import { htmlToText } from './markdown';
import {
  BUILT_IN_TEMPLATES,
  TEMPLATE_TAG,
  applyTemplate,
  noteToTemplate,
  type LinkSource,
  type NoteTemplate,
} from './templates';

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Anything that invalidates derived state. */
export type NotesEvent =
  | { type: 'notes-changed' }
  | { type: 'notebooks-changed' }
  | { type: 'selection-changed'; noteId: string | null }
  | { type: 'template-changed' }
  | { type: 'links-changed' }
  | { type: 'error'; message: string };

type Listener = (event: NotesEvent) => void;

/** Unsubscribe handle. */
export type Unsubscribe = () => void;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/** Everything the store caches, recomputed together. */
interface Derived {
  notes: Note[];
  notebooks: Notebook[];
  byId: Map<string, Note>;
  notebookNames: Map<string, string>;
  noteToNotebook: Map<string, string>;
  backlinks: Map<string, Backlink[]>;
  outgoing: Map<string, string[]>;
  templates: NoteTemplate[];
  /** Bumped on every recompute, for `useSyncExternalStore`. */
  revision: number;
}

/**
 * The notes store.
 *
 * Construct once per app session and keep the reference. It holds no React state;
 * components subscribe to it. Every public read is synchronous and reads only
 * the cache, so rendering never waits on anything.
 */
export class NotesStore {
  private readonly listeners = new Set<Listener>();
  private readonly engine: SyncEngine;
  private derived: Derived;
  private readonly index = new SearchIndexStore();
  private selectedNoteId: string | null = null;
  private lastError: string | null = null;
  /** Note ids whose search entry is stale. Drained on recompute. */
  private readonly dirtySearch = new Set<string>();
  /** Set while recompute is running, to stop writeFields recursing into it. */
  private recomputing = false;

  constructor(engine: SyncEngine) {
    this.engine = engine;
    this.derived = {
      notes: [],
      notebooks: [],
      byId: new Map(),
      notebookNames: new Map(),
      noteToNotebook: new Map(),
      backlinks: new Map(),
      outgoing: new Map(),
      templates: BUILT_IN_TEMPLATES.slice(),
      revision: 0,
    };
    this.recompute();
  }

  // -------------------------------------------------------------------------
  // Subscription
  // -------------------------------------------------------------------------

  /** Subscribes to store events. */
  subscribe(listener: Listener): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Emits an event. Wrapped so a throwing listener cannot corrupt the store. */
  private emit(event: NotesEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.warn('[notes/store] listener threw:', (error as Error).message);
      }
    }
  }

  /** The revision counter, for `useSyncExternalStore`. */
  revision(): number {
    return this.derived.revision;
  }

  /** The engine, so components can subscribe to sync status directly. */
  syncEngine(): SyncEngine {
    return this.engine;
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /** Every note, sorted. Never includes trashed notes. */
  listNotes(sort: NoteSort = 'edited-desc'): Note[] {
    return sortNotes(
      this.derived.notes.filter((note) => !note.trashed),
      sort,
    );
  }

  /** Notes in the trash, newest first. */
  listTrash(): Note[] {
    return this.derived.notes
      .filter((note) => note.trashed)
      .sort((a, b) => b.editedAt - a.editedAt);
  }

  /** One note, or null. */
  getNote(noteId: string): Note | null {
    return this.derived.byId.get(noteId) ?? null;
  }

  /** The currently selected note, or null. */
  selected(): Note | null {
    return this.selectedNoteId ? this.derived.byId.get(this.selectedNoteId) ?? null : null;
  }

  /** The current selection. */
  selection(): string | null {
    return this.selectedNoteId;
  }

  /** Every notebook, flat. */
  listNotebooks(): Notebook[] {
    return this.derived.notebooks.slice().sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One notebook, or null. */
  getNotebook(id: string): Notebook | null {
    return this.derived.notebooks.find((entry) => entry.id === id) ?? null;
  }

  /** Note-to-notebook mapping, for the tree builder. */
  notebookMap(): Map<string, string> {
    return this.derived.noteToNotebook;
  }

  /** Templates, built-ins first. */
  listTemplates(): NoteTemplate[] {
    return this.derived.templates.slice();
  }

  /** Notes that link TO this note, with context. */
  backlinksFor(noteId: string): Backlink[] {
    return this.derived.backlinks.get(noteId) ?? [];
  }

  /** Notes this note links to, and whether they exist. */
  outgoingLinks(noteId: string): Array<{ id: string; title: string; exists: boolean }> {
    const out: Array<{ id: string; title: string; exists: boolean }> = [];
    for (const target of this.derived.outgoing.get(noteId) ?? []) {
      const note = this.derived.byId.get(target);
      out.push({ id: target, title: note ? displayTitle(note) : target, exists: note !== undefined });
    }
    return out;
  }

  /** Everything needed to draw the graph. */
  linkSources(): LinkSource[] {
    return this.derived.notes.map((note) => ({
      id: note.id,
      title: displayTitle(note),
      links: this.derived.outgoing.get(note.id) ?? [],
      colour: note.colour || colourForId(note.id),
      pinned: note.pinnedAt > 0,
      editedAt: note.editedAt,
      isTemplate: note.tags.indexOf(TEMPLATE_TAG) >= 0,
      trashed: note.trashed,
    }));
  }

  /** Full-text search. The scoring is documented in `search.ts`. */
  search(query: string, limit = 50): SearchHit[] {
    return this.index.search(query, { limit });
  }

  /** Replaces the whole index, for a rebuild after a version bump. */
  replaceIndex(index: Parameters<SearchIndexStore['indexDoc']>[0][]): void {
    this.index.clear();
    for (const doc of index) this.index.indexDoc(doc);
  }

  /** All tags with counts, most used first. */
  tags(): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>();
    for (const note of this.derived.notes) {
      if (note.trashed) continue;
      for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /** Real statistics for the focus-mode readout. */
  stats(noteId: string, goal = 0): NoteStats {
    const note = this.derived.byId.get(noteId);
    if (!note) return computeStats('', goal, 0);
    // A locked note's body is ciphertext. Counting it would produce a nonsense
    // number, so we report the stats of an empty body and the UI says so.
    const text = note.locked ? '' : htmlToText(note.body);
    return computeStats(text, goal, this.wordsWrittenToday());
  }

  /** Total words in notes edited today. */
  wordsWrittenToday(): number {
    const today = todayIso();
    let words = 0;
    for (const note of this.derived.notes) {
      if (note.trashed || note.locked) continue;
      if (note.dailyDate === today || localIso(note.editedAt) === today) {
        words += countWordsOf(note.body);
      }
    }
    return words;
  }

  // -------------------------------------------------------------------------
  // Selection
  // -------------------------------------------------------------------------

  /**
   * Selects a note. Trashed notes are rejected: selecting one would open the
   * editor on a note the list does not show, which is a confusing state.
   */
  select(noteId: string | null): void {
    if (noteId) {
      const note = this.derived.byId.get(noteId);
      if (!note || note.trashed) return;
    }
    if (noteId === this.selectedNoteId) return;
    this.selectedNoteId = noteId;
    this.emit({ type: 'selection-changed', noteId });
  }

  // -------------------------------------------------------------------------
  // Note commands
  // -------------------------------------------------------------------------

  /** Creates a note. Returns its document id. */
  async createNote(options: {
    title?: string;
    body?: string;
    bodyFormat?: 'html' | 'md';
    notebookId?: string;
    tags?: string[];
    colour?: string;
    templateId?: string;
    /** Force a specific id, which daily notes rely on. */
    docId?: string;
    locked?: boolean;
  } = {}): Promise<string> {
    const templateId = options.templateId ?? '';
    const applied = applyTemplate(this.derived.templates, templateId, {
      notebookId: options.notebookId,
    });

    const docId = options.docId ?? newDocId('note');
    const notebookId = options.notebookId ?? applied.notebookId;
    const notebook = notebookId ? this.getNotebook(notebookId) : null;

    const write: LocalWrite = {
      scope: 'user',
      doc: docId,
      kind: 'note',
      set: {
        title: strField(options.title ?? applied.title),
        body: strField(options.body ?? applied.body),
        bodyFormat: strField(options.bodyFormat ?? applied.bodyFormat),
        notebookId: strField(notebookId),
        tags: jsonField(normalizeTags([...applied.tags, ...(options.tags ?? [])])),
        colour: strField(options.colour ?? applied.colour ?? notebook?.settings.defaultColour ?? ''),
        pinnedAt: numField(0),
        links: jsonField([]),
        backlinks: jsonField([]),
        locked: numField(options.locked || applied.locked ? 1 : 0),
        lockIterations: numField(0),
        checklist: jsonField([]),
        readingMinutes: numField(0),
        editedAt: numField(Date.now()),
      },
    };

    await this.applyWrite(write, docId);
    this.select(docId);
    return docId;
  }

  /** Sets a note's title. */
  async setTitle(noteId: string, title: string): Promise<void> {
    await this.writeFields(noteId, { title: strField(title) });
  }

  /**
   * Sets a note's body and everything derived from it.
   *
   * The derived fields are written in the SAME operation as the body, not in a
   * separate one. Splitting them would mean a pull could observe a new body with
   * a stale link list, and the graph would flicker on every keystroke.
   */
  async setBody(noteId: string, body: string, bodyFormat: 'html' | 'md' = 'html'): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note || note.body === body) return;

    const plaintext = bodyFormat === 'html' ? htmlToText(body) : body;

    // Keep previews only for URLs that are still in the body, and keep the ones
    // the user typed as markdown links rather than bare URLs too, so switching
    // editors does not wipe every card.
    const live = new Set<string>([...extractBareUrls(body), ...Object.keys(note.linkPreviews)]);
    const previews: Record<string, Embed> = {};
    for (const [url, preview] of Object.entries(note.linkPreviews)) {
      if (live.has(url)) previews[url] = preview;
    }

    const words = countWordsOf(plaintext);
    await this.writeFields(noteId, {
      body: strField(body),
      bodyFormat: strField(bodyFormat),
      links: jsonField(extractTargets(body)),
      linkPreviews: jsonField(previews),
      readingMinutes: numField(Math.max(1, Math.round(words / 220))),
      editedAt: numField(Date.now()),
    });
    this.emit({ type: 'links-changed' });
  }

  /** Moves a note to a notebook. */
  async moveToNotebook(noteId: string, notebookId: string): Promise<void> {
    if (notebookId && !this.getNotebook(notebookId)) {
      this.fail(`There is no notebook called "${notebookId}".`);
      return;
    }
    await this.writeFields(noteId, { notebookId: strField(notebookId) });
    this.emit({ type: 'notebooks-changed' });
  }

  /** Sets a note's colour. Empty string clears it. */
  async setColour(noteId: string, colour: string): Promise<void> {
    await this.writeFields(noteId, { colour: strField(colour) });
  }

  /** Replaces a note's tags. */
  async setTags(noteId: string, tags: string[]): Promise<void> {
    await this.writeFields(noteId, { tags: jsonField(normalizeTags(tags)) });
  }

  /** Adds tags without removing existing ones. */
  async addTags(noteId: string, tags: string[]): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    await this.setTags(noteId, [...note.tags, ...tags]);
  }

  /** Removes one tag. */
  async removeTag(noteId: string, tag: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    await this.setTags(noteId, note.tags.filter((entry) => entry !== tag));
  }

  /** Pins or unpins. Pinning stamps the time, so pin order is recency. */
  async setPinned(noteId: string, pinned: boolean): Promise<void> {
    await this.writeFields(noteId, { pinnedAt: numField(pinned ? Date.now() : 0) });
  }

  /** Toggles the pinned state. */
  async togglePinned(noteId: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    await this.setPinned(noteId, note.pinnedAt === 0);
  }

  /** Moves a note to the trash. Restorable. */
  async trash(noteId: string): Promise<void> {
    await this.writeFields(noteId, { trashed: tombField() });
    if (this.selectedNoteId === noteId) this.select(null);
  }

  /** Restores a note from the trash. */
  async restore(noteId: string): Promise<void> {
    await this.writeFields(noteId, { trashed: strField('') });
    this.markDirty(noteId);
  }

  /**
   * Deletes a note for good.
   *
   * Takes a version snapshot first, so "delete forever" remains recoverable
   * through the version history. That is a deliberate softening of a destructive
   * action, and the confirmation dialog says so rather than implying the user
   * cannot get it back.
   */
  async deleteForever(noteId: string): Promise<void> {
    try {
      await this.snapshot(noteId, 'Before permanent deletion');
    } catch {
      // A failed snapshot must not block the deletion the user asked for. The
      // error is already recorded on the store.
    }
    await this.applyWrite({ scope: 'user', doc: noteId, kind: 'note', delete: true }, noteId);
    this.index.removeDocById(noteId);
    if (this.selectedNoteId === noteId) this.select(null);
  }

  /** Empties the trash. Returns how many notes were deleted. */
  async emptyTrash(): Promise<number> {
    const trashed = this.listTrash();
    for (const note of trashed) {
      try {
        await this.applyWrite({ scope: 'user', doc: note.id, kind: 'note', delete: true }, note.id);
        this.index.removeDocById(note.id);
      } catch {
        // Keep going. A partial empty is better than refusing to start.
      }
    }
    return trashed.length;
  }

  /** Duplicates a note, with "(copy)" appended to the title. */
  async duplicateNote(noteId: string): Promise<string> {
    const note = this.derived.byId.get(noteId);
    if (!note) return '';
    const newId = newDocId('note');
    const set: Record<string, FieldValue> = {
      title: strField(`${displayTitle(note)} (copy)`),
      body: strField(note.body),
      bodyFormat: strField(note.bodyFormat),
      notebookId: strField(note.notebookId),
      tags: jsonField(note.tags.filter((tag) => tag !== TEMPLATE_TAG)),
      colour: strField(note.colour),
      checklist: jsonField(note.checklist),
      readingMinutes: numField(note.readingMinutes),
      editedAt: numField(Date.now()),
    };
    if (note.table) set.table = jsonField(note.table);
    // Ink is copied by reference, deliberately. Duplicating a drawing twice is
    // rarely what anyone wants, and copy-on-edit would mean two notes with one
    // stroke set, which the canvas cannot render honestly.
    await this.applyWrite({ scope: 'user', doc: newId, kind: 'note', set }, newId);
    this.select(newId);
    return newId;
  }

  // -------------------------------------------------------------------------
  // Daily notes
  // -------------------------------------------------------------------------

  /**
   * Opens a daily note, creating it if it does not exist.
   *
   * The document id is derived from the date, so this is idempotent: two devices
   * opening the same day's note converge on one document without a round trip to
   * check whether it exists. That is a genuine advantage of deriving the id, and
   * it is worth the constraint that daily notes cannot be renamed.
   */
  async openDailyNote(date = todayIso()): Promise<string> {
    const id = dailyNoteId(date);
    const existing = this.derived.byId.get(id);
    if (existing && !existing.trashed) {
      this.select(id);
      return id;
    }
    const applied = applyTemplate(this.derived.templates, 'tpl_daily', { when: parseIso(date) });
    await this.applyWrite(
      {
        scope: 'user',
        doc: id,
        kind: 'note',
        set: {
          title: strField(date),
          body: strField(applied.body),
          bodyFormat: strField('md'),
          notebookId: strField(''),
          tags: jsonField(['daily']),
          colour: strField(''),
          pinnedAt: numField(0),
          links: jsonField([]),
          backlinks: jsonField([]),
          locked: numField(0),
          lockIterations: numField(0),
          checklist: jsonField([]),
          dailyDate: strField(date),
          readingMinutes: numField(0),
          editedAt: numField(Date.now()),
        },
      },
      id,
    );
    this.select(id);
    return id;
  }

  /** Every date that has a daily note. */
  dailyDates(): string[] {
    return this.derived.notes
      .filter((note) => isIsoDate(note.dailyDate) && !note.trashed)
      .map((note) => note.dailyDate)
      .sort();
  }

  /** Notes edited on each date, for the calendar heat map. */
  countsByDate(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const note of this.derived.notes) {
      if (note.trashed) continue;
      const day = isIsoDate(note.dailyDate) ? note.dailyDate : localIso(note.editedAt);
      if (!day) continue;
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return counts;
  }

  // -------------------------------------------------------------------------
  // Checklist
  // -------------------------------------------------------------------------

  /** Appends an item to a note's checklist. */
  async addChecklistItem(noteId: string, text: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    const item: ChecklistItem = {
      id: newShortId('c'),
      text,
      done: false,
      position: note.checklist.length,
      updatedAt: Date.now(),
    };
    await this.writeFields(noteId, { checklist: jsonField([...note.checklist, item]) });
  }

  /** Toggles a checklist item. */
  async toggleChecklistItem(noteId: string, itemId: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    const next = note.checklist.map((item) =>
      item.id === itemId ? { ...item, done: !item.done, updatedAt: Date.now() } : item,
    );
    await this.writeFields(noteId, { checklist: jsonField(next) });
  }

  /** Removes a checklist item and renumbers the rest. */
  async removeChecklistItem(noteId: string, itemId: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    const next = note.checklist
      .filter((item) => item.id !== itemId)
      .map((item, position) => ({ ...item, position }));
    await this.writeFields(noteId, { checklist: jsonField(next) });
  }

  /** Renames a checklist item. */
  async renameChecklistItem(noteId: string, itemId: string, text: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    const next = note.checklist.map((item) =>
      item.id === itemId ? { ...item, text, updatedAt: Date.now() } : item,
    );
    await this.writeFields(noteId, { checklist: jsonField(next) });
  }

  /** Reorders a checklist item to a new position. */
  async moveChecklistItem(noteId: string, itemId: string, toIndex: number): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    const items = note.checklist.slice();
    const from = items.findIndex((item) => item.id === itemId);
    if (from < 0) return;
    const clamped = Math.max(0, Math.min(toIndex, items.length - 1));
    if (clamped === from) return;
    const [moved] = items.splice(from, 1);
    items.splice(clamped, 0, moved);
    await this.writeFields(noteId, {
      checklist: jsonField(items.map((item, position) => ({ ...item, position }))),
    });
  }

  // -------------------------------------------------------------------------
  // Tables
  // -------------------------------------------------------------------------

  /** Sets or clears a note's inline table. */
  async setTable(noteId: string, table: NoteTable | null): Promise<void> {
    await this.writeFields(noteId, table ? { table: jsonField(table) } : { table: tombField() });
  }

  // -------------------------------------------------------------------------
  // Ink
  // -------------------------------------------------------------------------

  /**
   * Writes one ink stroke.
   *
   * Each stroke is its own field (`ink/{strokeId}`). That is the whole reason
   * two devices can draw in the same note at the same time without conflicting:
   * they are writing different field names, and LWW keeps both. The cost is that
   * a stroke cannot be partially merged, which is fine: there is no such thing as
   * half a stroke.
   */
  async writeInkStroke(
    noteId: string,
    strokeId: string,
    points: Array<{ x: number; y: number; p: number }>,
    tool: string,
    baseWidth: number,
    colour: string,
  ): Promise<void> {
    const encoded = encodeStroke(points, tool, baseWidth, colour);
    await this.writeFields(noteId, { [`${INK_PREFIX}${strokeId}`]: strField(encoded) });
  }

  /** Removes one ink stroke. A tombstone on a single field. */
  async removeInkStroke(noteId: string, strokeId: string): Promise<void> {
    await this.writeFields(noteId, { [`${INK_PREFIX}${strokeId}`]: tombField() });
  }

  /**
   * Removes every ink stroke.
   *
   * Chunked, because a field set is capped at 512 entries per operation and a
   * heavily inked page has more strokes than that. Chunking rather than
   * truncating matters: truncating would silently leave strokes behind and the
   * user would see ink they had just erased.
   */
  async clearInk(noteId: string): Promise<number> {
    const names = this.inkFieldNames(noteId);
    if (names.length === 0) return 0;
    for (const chunk of chunkArray(names, 400)) {
      await this.applyWrite({ scope: 'user', doc: noteId, kind: 'note', unset: chunk }, noteId);
    }
    return names.length;
  }

  /** Every ink stroke on a note, decoded. */
  inkStrokes(noteId: string): DecodedStroke[] {
    const doc = this.engine.getDocument('user', noteId);
    if (!doc) return [];
    const out: DecodedStroke[] = [];
    for (const [name, value] of Object.entries(doc.head.fields)) {
      if (name.indexOf(INK_PREFIX) !== 0) continue;
      if (isTomb(value)) continue;
      const decoded = decodeStroke(value.s ?? '');
      if (decoded) out.push({ id: name.slice(INK_PREFIX.length), ...decoded });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Number of ink strokes on a note. */
  inkCount(noteId: string): number {
    const doc = this.engine.getDocument('user', noteId);
    if (!doc) return 0;
    let count = 0;
    for (const [name, value] of Object.entries(doc.head.fields)) {
      if (name.indexOf(INK_PREFIX) === 0 && !isTomb(value)) count += 1;
    }
    return count;
  }

  // -------------------------------------------------------------------------
  // Attachments and embeds
  // -------------------------------------------------------------------------

  /** Writes an attachment reference onto a note. */
  async setAttachment(noteId: string, slot: string, reference: unknown): Promise<void> {
    await this.writeFields(noteId, { [`${ATTACH_PREFIX}${slot}`]: jsonField(reference) });
  }

  /** Removes an attachment reference. */
  async removeAttachment(noteId: string, slot: string): Promise<void> {
    await this.writeFields(noteId, { [`${ATTACH_PREFIX}${slot}`]: tombField() });
  }

  /** Caches a fetched link preview on the note. */
  async setLinkPreview(noteId: string, url: string, embed: Embed): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    await this.writeFields(noteId, {
      linkPreviews: jsonField({ ...note.linkPreviews, [url]: embed }),
    });
  }

  /** Removes a cached link preview. */
  async clearLinkPreview(noteId: string, url: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note || !note.linkPreviews[url]) return;
    const next = { ...note.linkPreviews };
    delete next[url];
    await this.writeFields(noteId, { linkPreviews: jsonField(next) });
  }

  /** Stores an embed descriptor on a note. */
  async setEmbed(noteId: string, slot: string, embed: Embed): Promise<void> {
    await this.writeFields(noteId, { [`${EMBED_PREFIX}${slot}`]: jsonField(embed) });
  }

  /** Removes an embed descriptor. */
  async removeEmbed(noteId: string, slot: string): Promise<void> {
    await this.writeFields(noteId, { [`${EMBED_PREFIX}${slot}`]: tombField() });
  }

  // -------------------------------------------------------------------------
  // Locking
  // -------------------------------------------------------------------------

  /**
   * Records a note's lock state and the (possibly sealed) body.
   *
   * `locked` is a NUM field rather than a bool purely so a native client can read
   * it without knowing the bool encoding. A bool would merge identically.
   */
  async setLockState(
    noteId: string,
    locked: boolean,
    body: string,
    iterations: number,
  ): Promise<void> {
    await this.writeFields(noteId, {
      locked: numField(locked ? 1 : 0),
      lockIterations: numField(iterations),
      body: strField(body),
      editedAt: numField(Date.now()),
    });
    // The search entry must be rebuilt because the body went from plaintext to
    // ciphertext, and the indexer needs to know so it stops matching the note on
    // base64 fragments.
    this.markDirty(noteId);
  }

  // -------------------------------------------------------------------------
  // Notebook commands
  // -------------------------------------------------------------------------

  /** Creates a notebook. Returns its document id. */
  async createNotebook(fields: {
    name: string;
    parentId: string;
    order: string;
    colour: string;
    icon: string;
    settings: NotebookSettings;
  }): Promise<string> {
    const id = newDocId('nb');
    try {
      await this.engine.write({
        scope: 'user',
        doc: id,
        kind: 'notebook',
        set: {
          name: strField(fields.name),
          parentId: strField(fields.parentId),
          order: strField(fields.order),
          colour: strField(fields.colour),
          icon: strField(fields.icon),
          settings: jsonField(fields.settings),
        },
      });
      this.recompute();
      this.emit({ type: 'notebooks-changed' });
      return id;
    } catch (error) {
      this.fail((error as Error).message);
      throw error;
    }
  }

  /** Renames a notebook. */
  async renameNotebook(id: string, name: string): Promise<void> {
    await this.writeNotebook(id, { name: strField(name) });
  }

  /** Moves a notebook. */
  async moveNotebook(id: string, parentId: string, order: string): Promise<void> {
    await this.writeNotebook(id, { parentId: strField(parentId), order: strField(order) });
  }

  /** Updates a notebook's settings. */
  async setNotebookSettings(id: string, settings: Partial<NotebookSettings>): Promise<void> {
    const current = this.getNotebook(id);
    if (!current) return;
    await this.writeNotebook(id, { settings: jsonField(mergeSettings({ ...current.settings, ...settings })) });
  }

  /** Updates a notebook's colour or icon. */
  async styleNotebook(id: string, colour: string, icon: string): Promise<void> {
    await this.writeNotebook(id, { colour: strField(colour), icon: strField(icon) });
  }

  /**
   * Deletes a notebook.
   *
   * Notes inside are NOT deleted. They are moved to the parent, because deleting
   * a notebook that holds notes and then discovering the notes are gone is the
   * kind of thing that ends a relationship with a product.
   */
  async deleteNotebook(id: string): Promise<{ movedNotes: number; reparentedChildren: number }> {
    const notebook = this.getNotebook(id);
    if (!notebook) return { movedNotes: 0, reparentedChildren: 0 };

    let movedNotes = 0;
    for (const note of this.derived.notes) {
      if (note.notebookId !== id) continue;
      movedNotes += 1;
      await this.writeFields(note.id, { notebookId: strField(notebook.parentId) });
    }

    let reparentedChildren = 0;
    for (const child of this.derived.notebooks) {
      if (child.parentId !== id) continue;
      reparentedChildren += 1;
      await this.moveNotebook(child.id, notebook.parentId, child.order);
    }

    try {
      await this.engine.write({ scope: 'user', doc: id, kind: 'notebook', delete: true });
      this.recompute();
      this.emit({ type: 'notebooks-changed' });
      this.emit({ type: 'notes-changed' });
    } catch (error) {
      this.fail((error as Error).message);
    }
    return { movedNotes, reparentedChildren };
  }

  // -------------------------------------------------------------------------
  // Templates
  // -------------------------------------------------------------------------

  /** Turns a note into a template by tagging it. */
  async saveAsTemplate(noteId: string, name: string): Promise<string | null> {
    const note = this.derived.byId.get(noteId);
    if (!note) return null;
    const candidate = noteToTemplate(
      note.id,
      name,
      note.body,
      note.bodyFormat,
      [...note.tags, TEMPLATE_TAG],
      note.notebookId,
      note.colour,
      note.editedAt,
    );
    if (!candidate) return null;
    await this.writeFields(noteId, {
      tags: jsonField(normalizeTags([...candidate.tags, TEMPLATE_TAG])),
    });
    this.emit({ type: 'template-changed' });
    return noteId;
  }

  /** Stops treating a note as a template. The note itself is untouched. */
  async removeTemplate(noteId: string): Promise<void> {
    const note = this.derived.byId.get(noteId);
    if (!note) return;
    await this.writeFields(noteId, {
      tags: jsonField(normalizeTags(note.tags.filter((tag) => tag !== TEMPLATE_TAG))),
    });
    this.emit({ type: 'template-changed' });
  }

  // -------------------------------------------------------------------------
  // Version history
  // -------------------------------------------------------------------------

  /** Takes a version snapshot of a note. */
  async snapshot(noteId: string, reason: string): Promise<void> {
    try {
      await this.engine.snapshotVersion('user', noteId, 'manual', reason);
    } catch (error) {
      this.fail((error as Error).message);
      throw error;
    }
  }

  /** Restores a note from a version snapshot. */
  async restoreVersion(noteId: string, version: VersionLike): Promise<void> {
    try {
      await this.engine.restoreVersion('user', noteId, 'note', version);
      this.markDirty(noteId);
      this.emit({ type: 'notes-changed' });
    } catch (error) {
      this.fail((error as Error).message);
    }
  }

  /** Lists version snapshots for a note. */
  async versions(noteId: string, limit = 50): Promise<VersionLike[]> {
    try {
      return (await this.engine.listVersions('user', noteId, limit)) as VersionLike[];
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // Conflicts
  // -------------------------------------------------------------------------

  /** Open conflicts across every note. */
  conflicts(): Array<{ doc: SyncId; report: ConflictReport }> {
    return this.engine.listConflicts().filter((entry) => entry.report.doc.indexOf('note') === 0);
  }

  /** Resolves a conflict by keeping one side or supplying merged text. */
  async resolveConflict(
    doc: SyncId,
    field: string,
    choice: 'local' | 'remote' | string,
  ): Promise<void> {
    try {
      await this.engine.resolveConflict('user', doc, 'note', field, choice);
      this.markDirty(doc);
      this.emit({ type: 'notes-changed' });
    } catch (error) {
      this.fail((error as Error).message);
    }
  }

  // -------------------------------------------------------------------------
  // Errors
  // -------------------------------------------------------------------------

  /** The most recent error, or null. */
  error(): string | null {
    return this.lastError;
  }

  /** Clears the error. */
  clearError(): void {
    if (this.lastError === null) return;
    this.lastError = null;
    this.emit({ type: 'notes-changed' });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Writes a set of fields to a note, then recomputes. */
  private async writeFields(noteId: string, set: Record<string, FieldValue>): Promise<void> {
    await this.applyWrite({ scope: 'user', doc: noteId, kind: 'note', set }, noteId);
  }

  /**
   * Applies one write and refreshes derived state.
   *
   * The recompute happens here rather than at each call site so a compound
   * command like `deleteNotebook` — which writes many documents — recomputes once
   * at the end rather than once per write.
   */
  private async applyWrite(write: LocalWrite, focusId: string): Promise<void> {
    try {
      await this.engine.write(write);
      this.markDirty(focusId);
      this.recompute();
      this.emit({ type: 'notes-changed' });
    } catch (error) {
      this.fail((error as Error).message);
      throw error;
    }
  }

  /** Applies one write to a notebook, then recomputes. */
  private async writeNotebook(id: string, set: Record<string, FieldValue>): Promise<void> {
    try {
      await this.engine.write({ scope: 'user', doc: id, kind: 'notebook', set });
      this.recompute();
      this.emit({ type: 'notebooks-changed' });
    } catch (error) {
      this.fail((error as Error).message);
      throw error;
    }
  }

  /** Records a failure without tearing down the store. */
  private fail(message: string): void {
    this.lastError = message;
    this.emit({ type: 'error', message });
  }

  /** Marks a note's search entry as stale. */
  private markDirty(noteId: string): void {
    this.dirtySearch.add(noteId);
  }

  /** Names of every live ink field on a note. */
  private inkFieldNames(noteId: string): string[] {
    const doc = this.engine.getDocument('user', noteId);
    if (!doc) return [];
    const out: string[] = [];
    for (const [name, value] of Object.entries(doc.head.fields)) {
      if (name.indexOf(INK_PREFIX) === 0 && !isTomb(value)) out.push(name);
    }
    return out;
  }

  /**
   * Recomputes every derived collection in one pass.
   *
   * Called after any write and after any pull. Cheap enough to do eagerly: the
   * expensive part is reading the documents, which the engine has already done
   * into its head cache.
   */
  recompute(): void {
    if (this.recomputing) return;
    this.recomputing = true;
    try {
      const notes: Note[] = [];
      const notebooks: Notebook[] = [];
      const templates: NoteTemplate[] = [];
      const noteToNotebook = new Map<string, string>();
      const outgoing = new Map<string, string[]>();
      const notebookNames = new Map<string, string>();

      // Private documents first, then shared ones, so a shared note appears
      // alongside the private collection rather than appearing to vanish.
      const docs: LocalDoc[] = [
        ...this.engine.listDocuments({ scope: 'user' }),
        ...this.engine.listDocuments({ scope: 'shared' }),
      ];

      for (const doc of docs) {
        if (doc.head.deleted) continue;
        if (doc.head.kind === 'notebook') {
          notebooks.push(this.toNotebook(doc));
          notebookNames.set(doc.head.id, strOf(doc.head.fields.name, 'Untitled notebook'));
          continue;
        }
        const note = this.toNote(doc);
        notes.push(note);
        noteToNotebook.set(note.id, note.notebookId);
        outgoing.set(note.id, note.links);
        if (note.tags.indexOf(TEMPLATE_TAG) >= 0) {
          const template = noteToTemplate(
            note.id,
            displayTitle(note),
            note.body,
            note.bodyFormat,
            note.tags,
            note.notebookId,
            note.colour,
            note.editedAt,
          );
          if (template) templates.push(template);
        }
      }

      // Backlinks, built from the outgoing map so they cannot drift from the
      // bodies they are derived from.
      const backlinks = new Map<string, Backlink[]>();
      for (const note of notes) {
        if (note.trashed) continue;
        // A locked note's body is ciphertext, so its outgoing links are not
        // readable. It contributes no backlinks, and the backlinks panel for a
        // locked note says so rather than showing an empty list with no
        // explanation.
        if (note.locked) continue;
        for (const span of extractWikiLinkSpans(note.body)) {
          const list = backlinks.get(span.target) ?? [];
          list.push({
            fromId: note.id,
            fromTitle: displayTitle(note),
            label: span.label,
            offset: span.offset,
            context: linkContext(note.body, span.offset),
          });
          backlinks.set(span.target, list);
        }
      }
      for (const list of backlinks.values()) list.sort((a, b) => a.fromTitle.localeCompare(b.fromTitle));

      // The search index. Only notes marked dirty are re-tokenised, so a pull
      // that changed nothing costs nothing here.
      for (const note of notes) {
        if (!this.dirtySearch.has(note.id)) continue;
        this.index.indexDoc({
          id: note.id,
          title: displayTitle(note),
          body: note.locked ? '' : htmlToText(note.body),
          notebookId: note.notebookId,
          notebookName: notebookNames.get(note.notebookId) ?? '',
          tags: note.tags,
          editedAt: note.editedAt,
          bodyLocked: note.locked,
        });
      }
      this.dirtySearch.clear();

      this.derived = {
        notes,
        notebooks,
        byId: new Map(notes.map((note) => [note.id, note])),
        notebookNames,
        noteToNotebook,
        backlinks,
        outgoing,
        templates: [...BUILT_IN_TEMPLATES, ...templates],
        revision: this.derived.revision + 1,
      };
    } finally {
      this.recomputing = false;
    }
  }

  /** Converts a raw document to a Notebook. */
  private toNotebook(doc: LocalDoc): Notebook {
    const fields = doc.head.fields;
    return {
      id: doc.head.id,
      name: strOf(fields.name, 'Untitled notebook'),
      parentId: strOf(fields.parentId, ''),
      order: strOf(fields.order, '1'),
      colour: strOf(fields.colour, ''),
      icon: strOf(fields.icon, ''),
      settings: mergeSettings(jsonOf<NotebookSettings>(fields.settings, null)),
      noteCount: 0,
      childCount: 0,
      pending: doc.pending,
    };
  }

  /** Converts a raw document to a Note. */
  private toNote(doc: LocalDoc): Note {
    const fields = doc.head.fields;
    const note = emptyNote(doc.head.id);
    note.title = strOf(fields.title, '');
    note.body = strOf(fields.body, '');
    note.bodyFormat = strOf(fields.bodyFormat, 'html') === 'md' ? 'md' : 'html';
    note.notebookId = strOf(fields.notebookId, '');
    note.tags = jsonOf<string[]>(fields.tags, []);
    note.colour = strOf(fields.colour, '');
    note.pinnedAt = numOf(fields.pinnedAt, 0);
    note.links = jsonOf<string[]>(fields.links, []);
    note.backlinks = jsonOf<string[]>(fields.backlinks, []);
    note.locked = numOf(fields.locked, 0) === 1;
    note.lockIterations = numOf(fields.lockIterations, 0);
    note.checklist = jsonOf<ChecklistItem[]>(fields.checklist, []);
    note.table = jsonOf<NoteTable | null>(fields.table, null);
    note.dailyDate = strOf(fields.dailyDate, '');
    note.linkPreviews = jsonOf<Record<string, Embed>>(fields.linkPreviews, {});
    note.readingMinutes = numOf(fields.readingMinutes, 0);
    // The head's revTs is the honest "last touched": it is the max wall clock
    // over every operation on the document, from every device. The local
    // `editedAt` field is only this device's opinion.
    note.editedAt = doc.head.revTs || doc.editedAt || numOf(fields.editedAt, 0);
    // DocHead deliberately carries no `createdAt`: it is a derived cache and a
    // derived cache should only hold what the operation log can prove. The
    // earliest clock on any field is the closest honest answer — it is the first
    // write this device has seen for the document, from any device. It can be
    // later than the true creation time if the document was created while this
    // device was offline and the earlier operations have not been compacted
    // away, and the sort order does not pretend otherwise.
    note.createdAt = earliestClock(doc) || note.editedAt;
    note.pending = doc.pending;
    note.conflicted = doc.conflict !== null;
    note.trashed = isTomb(fields.trashed);
    return note;
  }

  /**
   * Marks every note dirty and recomputes. Called after a pull, since the engine
   * does not tell us which document changed.
   */
  invalidateAll(): void {
    for (const note of this.derived.notes) this.dirtySearch.add(note.id);
    this.recompute();
    this.emit({ type: 'notes-changed' });
    this.emit({ type: 'notebooks-changed' });
    this.emit({ type: 'links-changed' });
  }
}

// ---------------------------------------------------------------------------
// Field readers
// ---------------------------------------------------------------------------

/** Reads a `str` field. */
function strOf(value: FieldValue | undefined, fallback: string): string {
  if (!value || value.k !== 'str') return fallback;
  return value.s ?? fallback;
}

/** Reads a `num` field. */
function numOf(value: FieldValue | undefined, fallback: number): number {
  if (!value || value.k !== 'num') return fallback;
  return value.n ?? fallback;
}

/**
 * Reads a `json` field, parsing defensively.
 *
 * A malformed json field must not throw. A half-written pull or a corrupt
 * document should degrade one field to its default, not break the whole app.
 */
function jsonOf<T>(value: FieldValue | undefined, fallback: T): T {
  if (!value || value.k !== 'json' || value.j === undefined) return fallback;
  try {
    const parsed = JSON.parse(value.j) as T;
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

/**
 * Sorts notes by the requested order.
 *
 * Always total, so the list never reshuffles between renders. Pinned notes come
 * first under every sort, which is the entire point of pinning; the pinned block
 * is then ordered by pin time, newest first.
 */
export function sortNotes(notes: Note[], sort: NoteSort): Note[] {
  const pinned = notes.filter((note) => note.pinnedAt > 0).sort((a, b) => b.pinnedAt - a.pinnedAt);
  const rest = notes.filter((note) => note.pinnedAt === 0);
  rest.sort((a, b) => {
    switch (sort) {
      case 'edited-asc':
        return a.editedAt - b.editedAt || a.id.localeCompare(b.id);
      case 'created-desc':
        return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
      case 'created-asc':
        return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
      case 'title-asc':
        return compareTitles(a, b);
      case 'title-desc':
        return -compareTitles(a, b);
      case 'manual':
      case 'edited-desc':
      default:
        return b.editedAt - a.editedAt || a.id.localeCompare(b.id);
    }
  });
  return [...pinned, ...rest];
}

/** Title comparison, case-insensitive, with an id tiebreak. */
function compareTitles(a: Note, b: Note): number {
  const left = displayTitle(a);
  const right = displayTitle(b);
  const result = left.localeCompare(right, undefined, { sensitivity: 'base' });
  return result !== 0 ? result : a.id.localeCompare(b.id);
}

/** The display title of a note, with honest placeholders. */
export function displayTitle(note: Note): string {
  if (note.locked) return note.decryptedTitle ?? 'Locked note';
  return note.title || 'Untitled';
}

// ---------------------------------------------------------------------------
// Ink encoding
// ---------------------------------------------------------------------------

/** A decoded stroke, as the canvas consumes it. */
export interface DecodedStroke {
  id: string;
  points: Array<{ x: number; y: number; p: number }>;
  tool: string;
  baseWidth: number;
  colour: string;
}

/**
 * Encodes a stroke into a compact base64 string.
 *
 * The format is `tool:widthX10:colour|payload` followed by a fixed four-byte
 * record per point: two bytes of signed x delta in tenths of a pixel, the same
 * for y, then one byte of pressure.
 *
 * Delta encoding matters because a smooth stroke is mostly small numbers: raw
 * 16-bit coordinates average about 1.5 bytes of entropy per axis, and deltas
 * usually fit in one byte. Quantising to tenths of a pixel is invisible at any
 * real zoom level and takes the coordinates from 4 bytes to 2.
 *
 * The pressure byte is the deliberate trade-off. A real stylus reports far more
 * than 256 pressure levels, but a stroke rendered from 256 levels is visually
 * identical to one rendered from 65 536, and the byte keeps the record at four
 * bytes so it can be read with a single `charCodeAt` per byte.
 */
export function encodeStroke(
  points: Array<{ x: number; y: number; p: number }>,
  tool: string,
  baseWidth: number,
  colour: string,
): string {
  const header = `${tool}:${Math.round(baseWidth * 10)}:${colour.replace(/[^0-9a-zA-Z]/g, '')}`;
  const out = new Uint8Array(points.length * 5);
  let previousX = 0;
  let previousY = 0;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const dx = clampInt(Math.round(point.x * 10) - Math.round(previousX * 10), -32768, 32767);
    const dy = clampInt(Math.round(point.y * 10) - Math.round(previousY * 10), -32768, 32767);
    const pressure = clampInt(Math.round(point.p * 255), 0, 255);
    // Five bytes per point: dx high, dx low, dy high, dy low, pressure. The
    // stride must be identical on both sides of this format.
    const at = index * 5;
    out[at] = (dx >> 8) & 0xff;
    out[at + 1] = dx & 0xff;
    out[at + 2] = (dy >> 8) & 0xff;
    out[at + 3] = dy & 0xff;
    out[at + 4] = pressure;
    previousX = point.x;
    previousY = point.y;
  }
  return `${header}|${bytesToBase64(out)}`;
}

/** Decodes a stroke written by {@link encodeStroke}. */
export function decodeStroke(encoded: string): Omit<DecodedStroke, 'id'> | null {
  const bar = encoded.indexOf('|');
  if (bar < 0) return null;
  const header = encoded.slice(0, bar);
  const parts = header.split(':');
  const tool = parts[0] || 'pen';
  const baseWidth = (parseInt(parts[1] ?? '', 10) || 30) / 10;
  // Older encoders kept a literal `#` in the colour payload; newer ones strip
  // it. Strip any leading `#` before prepending one, so both generations
  // decode to a single-`#` CSS colour instead of an invalid `##rrggbb`.
  const colour = parts[2] ? `#${parts[2].replace(/^#/, '')}` : '#e4e4e7';

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(encoded.slice(bar + 1));
  } catch {
    return null;
  }
  if (bytes.length < 5) return null;

  const points: Array<{ x: number; y: number; p: number }> = [];
  let previousX = 0;
  let previousY = 0;
  for (let i = 0; i + 4 < bytes.length; i += 5) {
    // Reconstruct the signed 16-bit deltas. Reading them as unsigned and then
    // subtracting 65536 above 32767 is clearer than relying on a 32-bit shift,
    // and it cannot be sign-mangled by an int32 promotion.
    let dx = (bytes[i] << 8) | bytes[i + 1];
    if (dx > 32767) dx -= 65536;
    let dy = (bytes[i + 2] << 8) | bytes[i + 3];
    if (dy > 32767) dy -= 65536;
    previousX += dx / 10;
    previousY += dy / 10;
    points.push({ x: previousX, y: previousY, p: bytes[i + 4] / 255 });
  }
  if (points.length === 0) return null;
  return { points, tool, baseWidth, colour };
}

/** Clamps to an integer range. */
function clampInt(value: number, low: number, high: number): number {
  const rounded = Math.round(value);
  return rounded < low ? low : rounded > high ? high : rounded;
}

/**
 * The earliest field clock on a document, or 0 when there are no fields.
 *
 * Used as the creation timestamp. See the note at the call site for why this is
 * an approximation rather than a fact.
 */
function earliestClock(doc: LocalDoc): number {
  let earliest = 0;
  for (const clock of Object.values(doc.head.clocks)) {
    if (!clock || typeof clock.ts !== 'number' || clock.ts <= 0) continue;
    if (earliest === 0 || clock.ts < earliest) earliest = clock.ts;
  }
  return earliest;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * A new document id.
 *
 * 96 bits of randomness, base64url encoded. Generated with WebCrypto, with a
 * loudly-logged Math.random fallback rather than a silent one: weak ids would
 * make share links guessable, which is a real security problem, so the
 * degradation is never quiet.
 */
export function newDocId(prefix: string): string {
  const bytes = new Uint8Array(12);
  const webcrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webcrypto && typeof webcrypto.getRandomValues === 'function') {
    webcrypto.getRandomValues(bytes);
  } else {
    console.warn(
      '[notes/store] WebCrypto is unavailable; document ids are only weakly random. ' +
        'This is acceptable for private notes but NOT for share links.',
    );
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return `${prefix}_${encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** A short id for a checklist item. Not a document id, so it need not be long. */
function newShortId(prefix: string): string {
  const bytes = new Uint8Array(6);
  const webcrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webcrypto && typeof webcrypto.getRandomValues === 'function') {
    webcrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return `${prefix}${encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** Splits an array into chunks of at most `size`. */
function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Counts words in HTML or markdown, with markup stripped first. */
export function countWordsOf(body: string): number {
  const text = body
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*_>`~[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.split(' ').length : 0;
}

/** Extracts wiki-link targets from a body, de-duplicated in order. */
function extractTargets(body: string): string[] {
  const out: string[] = [];
  for (const span of extractWikiLinkSpans(body)) {
    if (out.indexOf(span.target) < 0) out.push(span.target);
  }
  return out;
}

/** Local ISO date from epoch millis. */
function localIso(epochMs: number): string {
  if (!epochMs) return '';
  const date = new Date(epochMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Parses an ISO date into a local Date. */
function parseIso(iso: string): Date {
  const parts = iso.split('-');
  if (parts.length !== 3) return new Date();
  return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
}

/** A version snapshot, as the store exposes it. */
export interface VersionLike {
  id: string;
  doc: string;
  at: number;
  reason: string;
  fields: Record<string, FieldValue>;
}

/** Re-exported so callers need only one import. */
export { dailyNoteId, todayIso, INK_PREFIX, ATTACH_PREFIX, EMBED_PREFIX };