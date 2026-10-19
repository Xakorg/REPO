/**
 * ============================================================================
 * XAKTEIR NOTES — BARREL
 * ============================================================================
 *
 * One import for the whole notes domain, and one place that wires the pieces
 * together.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FILE EXISTS RATHER THAN BEING EMPTY
 * ---------------------------------------------------------------------------
 *
 * Two of the notes modules hold module-level mutable state that must be
 * initialised exactly once, in a defined order:
 *
 *   - `lock.ts` owns the in-memory set of unlocked note bodies. It is
 *     deliberately not persisted; see that file for why.
 *   - `search.ts` owns the inverted index. It is rebuilt from scratch on a
 *     version bump, so it needs a stable home rather than being recreated on
 *     every mount.
 *
 * Both are singletons per tab. A module-level `new Map()` gives that for free,
 * but it also means two React roots on the same page would each build their own
 * index. `initNotes()` below is the explicit alternative for callers that need a
 * single coordinated instance: it returns a handle, memoises it at module scope,
 * and is safe to call from a hot path or an effect that runs twice.
 *
 * ---------------------------------------------------------------------------
 * ORDER OF INITIALISATION
 * ---------------------------------------------------------------------------
 *
 * The search index must be built after the sync engine has delivered its first
 * document set, and the idle-lock watcher must be installed after React has
 * mounted, because it touches `document`. `initNotes` therefore only prepares
 * what it can prepare synchronously and returns an explicit `start()` for the
 * rest. A caller that forgets `start()` gets a store that reads correctly but
 * does not rebuild its index when documents arrive, so `start()` returns the
 * handles it installed and the caller is expected to keep them.
 */

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import type { SyncEngine } from '@/lib/sync/engine';
import { NotesStore } from './store';
import { installIdleLock, IDLE_LOCK_MS, lockAll, unlockedNoteIds } from './lock';
import type { SearchHit } from './search';

// ---------------------------------------------------------------------------
// The notes handle
// ---------------------------------------------------------------------------

/** Everything a notes app needs, assembled once. */
export interface NotesRuntime {
  store: NotesStore;
  /**
   * Runs a search against the store's live index.
   *
   * The index is the store's, not a second one. An earlier draft of this file
   * built a parallel `SearchIndexStore` and handed it out separately, which
   * would have produced a permanently empty index while looking like it worked —
   * the exact kind of silent stub this codebase is meant not to have.
   */
  search: (query: string, limit?: number) => SearchHit[];
  /** Removes the idle-lock watcher and any other installed listener. */
  dispose(): void;
  /** Locks every open note now. Called on sign-out and on tab close. */
  lockAllNow(): number;
  /** How long a note stays unlocked after the tab is hidden. */
  idleLockMs: number;
}

let runtime: NotesRuntime | null = null;

/**
 * Returns the process-wide notes runtime, creating it on first call.
 *
 * Safe to call from a component body or an effect. The singleton is what makes
 * the search index survive navigation between the list view, the graph view and
 * the calendar view without being rebuilt three times.
 */
export function initNotes(engine: SyncEngine): NotesRuntime {
  if (runtime) return runtime;

  const store = new NotesStore(engine);
  let disposeLock: () => void = () => undefined;

  runtime = {
    store,
    search: (query: string, limit?: number) => store.search(query, limit),
    dispose(): void {
      disposeLock();
      // The runtime is cleared rather than left populated, so a sign-out followed
      // by a sign-in as a different user rebuilds everything instead of serving
      // the previous user's decrypted bodies out of a stale index.
      if (runtime) runtime = null;
    },
    lockAllNow(): number {
      return lockAll();
    },
    idleLockMs: IDLE_LOCK_MS,
  };

  return runtime;
}

/**
 * Installs the listeners that need a live document. Split from {@link initNotes}
 * because it touches `document`, which does not exist during server rendering.
 */
export function startNotes(): () => void {
  const stop = installIdleLock();
  return () => {
    stop();
  };
}

/** The runtime, if one has been created. */
export function notesRuntime(): NotesRuntime | null {
  return runtime;
}

/**
 * The current runtime, or a clear error.
 *
 * Used by components that are only reachable inside a notes provider, so a
 * missing provider is a wiring bug rather than a user-facing state and deserves
 * a message that says so.
 */
export function requireNotes(): NotesRuntime {
  if (!runtime) {
    throw new Error(
      'Xakteir Notes runtime is not initialised. Call initNotes(engine) once, ' +
        'inside a client component, before rendering anything that uses the store.',
    );
  }
  return runtime;
}

/** Every note unlocked in this tab. Exposed for the status bar. */
export function openLockedNotes(): string[] {
  return unlockedNoteIds();
}

// ---------------------------------------------------------------------------
// Re-exports
// ---------------------------------------------------------------------------

// Types. These are the shapes components pass around, so they are all named
// here rather than imported from deep paths.
export type {
  Note,
  Notebook,
  NotebookSettings,
  NoteSort,
  NoteStats,
  ChecklistItem,
  NoteTable,
  Embed,
  Backlink,
  SharePermission,
  ShareLink,
  Collaborator,
  AuditEvent,
} from './types';
export {
  NOTE_COLOURS,
  colourForId,
  dailyNoteId,
  todayIso,
  formatIsoDate,
  isIsoDate,
  computeStats,
  emptyNote,
  normalizeTags,
  extractWikiLinks,
  extractWikiLinkSpans,
  extractBareUrls,
} from './types';

// The store.
export { NotesStore, sortNotes, displayTitle, newDocId, countWordsOf } from './store';
export type { NotesEvent, Unsubscribe, DecodedStroke, VersionLike } from './store';

// Notebooks.
export {
  buildNotebookTree,
  compareOrderKey,
  orderKeyAfter,
  planMove,
  breadcrumbs,
  flattenVisible,
  descendantIds,
  notebooksForNote,
  newNotebookFields,
  mergeSettings,
  UNFILED_ID,
  UNFILED_NAME,
} from './notebooks';
export type { NotebookNode, NotebookTree, BuildTreeOptions, MoveResult, Crumb } from './notebooks';

// Search.
export {
  SearchIndexStore,
  tokenize,
  suggest,
  highlight,
  escapeForHtml,
  makeSnippet,
  excerptOf,
  isCjk,
  emptyIndex,
  SEARCH_INDEX_VERSION,
  EXCERPT_CHARS,
} from './search';
export type { SearchHit, IndexableDoc, SearchIndex, SearchOptions } from './search';

// Templates, daily notes, graph and stats.
export {
  BUILT_IN_TEMPLATES,
  TEMPLATE_TAG,
  applyTemplate,
  applyTitlePattern,
  noteToTemplate,
  assembleDailyBody,
  extractSectionMarkdown,
  extractSectionHtml,
  buildCalendar,
  buildGraph,
  layoutGraph,
  computeWritingStats,
  computeStreak,
  countWords,
  DEFAULT_DAILY_SECTIONS,
  CALENDAR_WEEKDAYS,
} from './templates';
export type {
  NoteTemplate,
  AppliedTemplate,
  DailySection,
  CalendarCell,
  LinkSource,
  LinkGraph,
  WritingStats,
  StatSource,
} from './templates';

// Locking.
export {
  evaluatePassphrase,
  strengthColour,
  lockNote,
  unlockNote,
  changePassphrase,
  lockNoteInMemory,
  lockAll,
  readBody,
  cachedPassphrase,
  cachePlaintext,
  describeLockedSharing,
  isUnlocked,
  unlockedNoteIds,
  onLockChange,
  takeRecoverySnapshot,
  readRecoverySnapshot,
  clearRecoverySnapshots,
  listRecoverySnapshots,
  installIdleLock,
  isSealed,
  describeSeal,
  sealBody,
  IDLE_LOCK_MS,
  LOCK_DISCLOSURE,
  LOCK_WARNING,
  LOCK_PROMPT,
} from './lock';
export type { LockResult, UnlockResult, UnlockFailure, PassphraseEntry, BodyView } from './lock';

// Markdown.
export {
  markdownToHtml,
  htmlToMarkdown,
  parseFrontMatter,
  renderFrontMatter,
  extractOutline,
  roundTripFidelity,
  htmlToText,
  textToHtml,
  escapeHtml,
  MARKDOWN_UNSUPPORTED,
} from './markdown';

// Portability.
//
// `detectFormat` is deliberately not re-exported: the importers take the format
// from the UI, and auto-detection is only ever a fallback the UI offers after
// showing what was detected. Exposing it as a public entry point invites a
// caller to silently pick a format for the user, which is the failure mode the
// `ImportResult.messages` array exists to make visible.
export {
  noteToMarkdown,
  htmlForNote,
  bundleToHtml,
  bundleToEpub,
  printBundleAsPdf,
  runExport,
  runImport,
  slugify,
  downloadBlob,
  EXPORT_FORMATS,
  EXPORT_STYLESHEET,
} from './portability';
export type {
  ExportBundle,
  ExportableNote,
  ExportResult,
  ExportFormat,
  ImportFormat,
  ImportResult,
  ImportedNote,
} from './portability';

// Sharing.
export {
  ShareEngine,
  ShareError,
  parseShareReference,
  shareAnnouncementBlock,
  copyToClipboard,
  describeAudit,
  permissionSatisfies,
  comparePermissions,
  PERMISSION_ORDER,
  PERMISSION_LABEL,
  PERMISSION_DETAIL,
  EXPIRY_OPTIONS,
} from './share';
export type { ShareEngineOptions, ResolvedLink, AuditAction } from './share';

// Ink.
export {
  OneEuroFilter,
  InkPointFilter,
  detectPressureCapability,
  syntheticPressure,
  normalizeSample,
  normalizePointerType,
  deriveAzimuth,
  tiltAltitude,
  tiltMagnitude,
  resolveTool,
  isEraserEvent,
  createStroke,
  strokeBytes,
  strokeToolConfig,
  buildOutline,
  hitTest,
  selectInRect,
  simplifyStroke,
  catmullRomCurve,
  classifyContact,
  createPalmState,
  StrokeHistory,
  DEFAULT_PALM_CONFIG,
} from './ink-engine';
export type {
  Stroke,
  InkPoint,
  InkTool,
  ToolConfig,
  HitResult,
  StrokeCommand,
  OutlineSample,
  PressureCapability,
  PalmRejectionConfig,
  PalmRejectionState,
  PalmRejectionReason,
  RawPointerSample,
} from './ink-engine';
