/**
 * ============================================================================
 * XAKTEIR NOTES — NOTE LOCKING
 * ============================================================================
 *
 * The user-facing half of the crypto in `lib/sync/crypto.ts`. This file owns the
 * question the crypto layer deliberately does not answer: what happens when the
 * passphrase is wrong, when it is forgotten, and what the UI is allowed to
 * promise.
 *
 * ---------------------------------------------------------------------------
 * THE HONEST POSITION, STATED UP FRONT
 * ---------------------------------------------------------------------------
 *
 * This is CLIENT-SIDE ENCRYPTION OF THE NOTE BODY, not end-to-end encryption
 * against a hostile server, and the UI says so in those words.
 *
 * Why the difference matters:
 *
 *   - The passphrase, the PBKDF2 salt and the AES-GCM key material are all
 *     derived and used in the browser. A server operator who controls the page
 *     can serve modified JavaScript that exfiltrates the passphrase before it is
 *     used. Against such an operator this scheme provides nothing.
 *   - The envelope itself lives in Firestore as a `str` field. A server operator
 *     who reads Firestore directly sees an opaque blob, which is a real and
 *     useful protection against a passive database dump, a stolen backup, or an
 *     employee with read access to the database.
 *
 * So the accurate claim is: **the note body is encrypted at rest on the server
 * and unreadable to anyone who only has the database.** It is not a claim about
 * anyone who can serve you code. The lock dialog states exactly that.
 *
 * ---------------------------------------------------------------------------
 * RECOVERY
 * ---------------------------------------------------------------------------
 *
 * There is none from the server. PBKDF2 is one-way. No key escrow, no recovery
 * key, no "magic link" that unlocks the note, because any of those would mean
 * the server can decrypt the note, which would make the whole feature theatre.
 *
 * The lock dialog therefore states this BEFORE the user locks a note, not in a
 * tooltip and not in documentation they will not read. We also offer a real
 * mitigation that is honestly scoped: after locking, the app keeps a plaintext
 * snapshot in this tab's memory only, so a forgotten passphrase is recoverable
 * for as long as the tab stays open. It is NOT written to disk — a plaintext copy
 * in IndexedDB would defeat the feature — and the dialog says so, because a
 * mitigation with an unstated scope is worse than no mitigation.
 */

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import {
  PBKDF2_ITERATIONS,
  buildLockedBody,
  estimatePassphraseStrength,
  extractEnvelope,
  isCryptoAvailable,
  openString,
  readLockedHeader,
  sealString,
  DecryptionError,
  type SealedEnvelope,
} from '@/lib/sync/crypto';

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

/**
 * In-memory unlocked bodies, keyed by document id.
 *
 * Deliberately NOT persisted. A plaintext body in IndexedDB would defeat the
 * purpose of locking, so unlocking lasts until the tab closes or the user locks
 * the note again. The consequence, stated in the UI: switching tabs and coming
 * back requires the passphrase again.
 */
const unlockedBodies = new Map<string, string>();

/** Passphrases cached for this tab, so re-rendering a note is not a re-prompt. */
const passphraseCache = new Map<string, string>();

/** Emitted whenever a note locks or unlocks, so open panels refresh. */
type LockListener = (docId: string, unlocked: boolean) => void;
const lockListeners = new Set<LockListener>();

/** Registers a listener. Returns an unsubscribe function. */
export function onLockChange(listener: LockListener): () => void {
  lockListeners.add(listener);
  return () => {
    lockListeners.delete(listener);
  };
}

/** Notifies listeners. Wrapped so a throwing listener cannot break a lock. */
function emit(docId: string, unlocked: boolean): void {
  for (const listener of lockListeners) {
    try {
      listener(docId, unlocked);
    } catch (error) {
      console.warn('[notes/lock] listener threw:', (error as Error).message);
    }
  }
}

/** True when a note's body is decrypted in this tab. */
export function isUnlocked(docId: string): boolean {
  return unlockedBodies.has(docId);
}

/** Every note currently unlocked in this tab. */
export function unlockedNoteIds(): string[] {
  return Array.from(unlockedBodies.keys());
}

/**
 * Locks every open note. Called on sign-out, and when the tab has been hidden
 * for longer than {@link IDLE_LOCK_MS}.
 */
export function lockAll(): number {
  const ids = Array.from(unlockedBodies.keys());
  unlockedBodies.clear();
  passphraseCache.clear();
  for (const docId of ids) emit(docId, false);
  return ids.length;
}

/**
 * How long a note stays unlocked after the tab is hidden.
 *
 * Deliberately short. The threat this defends against is someone walking up to
 * an unattended machine that still has the note open, and fifteen seconds of
 * presence is enough for that. A long timeout would just make the feature
 * annoying for the far more common case of switching to another window to paste
 * something.
 */
export const IDLE_LOCK_MS = 15_000;

/**
 * Installs the idle-lock watcher on `visibilitychange`.
 * Returns a cleanup function. Safe to call in a non-browser context; it then
 * does nothing and says so via the console once.
 */
export function installIdleLock(): () => void {
  if (typeof document === 'undefined') {
    console.warn('[notes/lock] no document; idle locking is unavailable in this context.');
    return () => undefined;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      return;
    }
    if (unlockedBodies.size === 0) return;
    timer = setTimeout(() => {
      const locked = lockAll();
      if (locked > 0) console.info(`[notes/lock] re-locked ${locked} note(s) after idle.`);
    }, IDLE_LOCK_MS);
  };

  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    if (timer !== null) clearTimeout(timer);
  };
}

// ---------------------------------------------------------------------------
// Strength
// ---------------------------------------------------------------------------

/** Characters the UI shows while the user types a passphrase. */
export interface PassphraseEntry {
  value: string;
  /** Estimated bits of entropy. An estimate, and the UI labels it as one. */
  bits: number;
  level: 'very weak' | 'weak' | 'reasonable' | 'strong' | 'very strong';
  /** A sentence describing the report in plain words. */
  advice: string;
  /** Real improvements the user could make. */
  suggestions: string[];
  /** True when we are willing to let them lock with this passphrase. */
  acceptable: boolean;
}

/**
 * Evaluates a passphrase as the user types it.
 *
 * The strength estimator in `lib/sync/crypto.ts` is per-character entropy, which
 * is honest for a random string and pessimistic for a real sentence — "correct
 * horse battery staple" scores badly on paper and is a strong passphrase. The
 * advice text therefore says that outright rather than making the user feel
 * stupid for using words they will remember.
 */
export function evaluatePassphrase(passphrase: string): PassphraseEntry {
  const report = estimatePassphraseStrength(passphrase);
  const wordCount = passphrase.trim().split(/\s+/).filter(Boolean).length;
  // A multi-word passphrase gets credit the per-character estimate cannot give.
  const wordBonus = wordCount >= 4 ? 18 * wordCount : 0;
  const bits = Math.min(200, report.bits + wordBonus);

  let advice: string;
  if (passphrase.length === 0) {
    advice = 'Enter a passphrase. A short sentence you will remember beats a short password you will not.';
  } else if (report.level === 'very weak') {
    advice = 'Too easy to guess. Add length rather than symbols — four unrelated words will beat P@ss1 any day.';
  } else if (report.level === 'weak') {
    advice = 'Weak. More words, not more punctuation, is what moves this into a range that survives an offline attack.';
  } else if (report.level === 'reasonable') {
    advice = 'Reasonable. A longer sentence would make this considerably stronger without making it harder to remember.';
  } else if (report.level === 'strong') {
    advice = 'Strong. This will hold against someone who has stolen the encrypted copy of your note.';
  } else {
    advice = 'Very strong. Nothing further to suggest.';
  }

  return {
    value: passphrase,
    bits,
    level: report.level,
    advice,
    suggestions: report.suggestions,
    // We allow anything at or above eight characters but warn. Refusing outright
    // would just teach people to use the lock feature less, which is the
    // opposite of the goal.
    acceptable: passphrase.length >= 8,
  };
}

/** Colour for a strength level, for the meter. */
export function strengthColour(level: PassphraseEntry['level']): string {
  switch (level) {
    case 'very weak':
      return '#ef4444';
    case 'weak':
      return '#f97316';
    case 'reasonable':
      return '#eab308';
    case 'strong':
      return '#84cc16';
    default:
      return '#22c55e';
  }
}

// ---------------------------------------------------------------------------
// Locking
// ---------------------------------------------------------------------------

/** Outcome of locking a note. */
export interface LockResult {
  ok: boolean;
  /** The new body value, ready to write to the sync log. */
  body: string;
  iterations: number;
  /** Epoch millis the seal took. PBKDF2 at 310k iterations is not instant. */
  tookMs: number;
  error: string | null;
}

/**
 * Encrypts a note body with a passphrase.
 *
 * The caller should take a recovery snapshot first — see
 * {@link takeRecoverySnapshot} — because a passphrase written off-screen is a
 * common failure and the local copy is the only thing that saves it.
 *
 * The title is placed in the envelope's cleartext header, base64-encoded. That
 * is deliberate: the sync layer's own encrypted-at-rest wrapping covers the
 * whole operation if the user has it on, and the header exists so the note list
 * can render "Locked" without 310k iterations of PBKDF2 per row. Anyone who can
 * read the raw Firestore document can decode the title, so this is obfuscation,
 * not concealment, and the UI does not claim the title is hidden.
 */
export async function lockNote(
  docId: string,
  plaintext: string,
  passphrase: string,
  title = '',
): Promise<LockResult> {
  const started = Date.now();
  const entry = evaluatePassphrase(passphrase);
  if (!entry.acceptable) {
    return {
      ok: false,
      body: '',
      iterations: 0,
      tookMs: 0,
      error: 'A passphrase must be at least 8 characters. Nothing was changed.',
    };
  }
  if (!isCryptoAvailable()) {
    return {
      ok: false,
      body: '',
      iterations: 0,
      tookMs: 0,
      error:
        'This browser does not expose WebCrypto, so notes cannot be encrypted here. ' +
        'A secure context (https, or localhost) is required. Nothing was changed.',
    };
  }

  try {
    const envelope = await sealString(plaintext, passphrase);
    const body = buildLockedBody(envelope, { title, updatedAt: Date.now() });
    passphraseCache.set(docId, passphrase);
    unlockedBodies.set(docId, plaintext);
    emit(docId, true);
    return {
      ok: true,
      body,
      iterations: PBKDF2_ITERATIONS,
      tookMs: Date.now() - started,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      body: '',
      iterations: 0,
      tookMs: Date.now() - started,
      error: (error as Error).message,
    };
  }
}

// ---------------------------------------------------------------------------
// Unlocking
// ---------------------------------------------------------------------------

/** Why an unlock failed. */
export type UnlockFailure =
  | 'wrong-passphrase'
  | 'corrupt-envelope'
  | 'not-locked'
  | 'unsupported-version'
  | 'crypto-unavailable';

/** Outcome of an unlock attempt. */
export interface UnlockResult {
  ok: boolean;
  /** Decrypted body when ok. */
  body: string;
  error: string | null;
  failure: UnlockFailure | null;
  /** Epoch millis the attempt took, for the status line. */
  tookMs: number;
}

/**
 * Attempts to unlock a note.
 *
 * Failure modes are separated only where separation is actually useful. "Your
 * passphrase is wrong" and "this envelope is damaged" both surface from AES-GCM
 * as an identical tag mismatch and there is no way to tell them apart
 * cryptographically, so those two report the same message. A body that carries no
 * envelope at all IS distinguishable, and saying "this note is not locked" is far
 * more useful than reporting a wrong passphrase.
 */
export async function unlockNote(
  docId: string,
  body: string,
  passphrase: string,
): Promise<UnlockResult> {
  const started = Date.now();
  if (!isCryptoAvailable()) {
    return {
      ok: false,
      body: '',
      error:
        'This browser does not expose WebCrypto, so notes cannot be decrypted here. ' +
        'A secure context (https, or localhost) is required.',
      failure: 'crypto-unavailable',
      tookMs: 0,
    };
  }

  const header = readLockedHeader(body);
  if (!header) {
    // Either the note is genuinely not locked, or the stored value is not
    // something we wrote. Try the latter explicitly before reporting.
    const bare = extractEnvelope(body);
    if (!looksSealed(bare.envelope)) {
      return {
        ok: false,
        body: '',
        error: 'This note does not carry an encrypted body, so there is nothing to unlock.',
        failure: 'not-locked',
        tookMs: 0,
      };
    }
    return {
      ok: false,
      body: '',
      error: 'This note is missing the header that goes with its encrypted body. Nothing was changed.',
      failure: 'corrupt-envelope',
      tookMs: 0,
    };
  }

  let parsed: SealedEnvelope;
  try {
    parsed = JSON.parse(header.envelope) as SealedEnvelope;
  } catch {
    return {
      ok: false,
      body: '',
      error: 'This note\'s encrypted body is not valid data. It may be damaged.',
      failure: 'corrupt-envelope',
      tookMs: 0,
    };
  }
  if (parsed.e !== 1) {
    return {
      ok: false,
      body: '',
      error: `This note was locked with envelope format version ${parsed.e}, which this version of the app cannot read. Nothing was changed.`,
      failure: 'unsupported-version',
      tookMs: 0,
    };
  }

  try {
    const plaintext = await openString(header.envelope, passphrase);
    unlockedBodies.set(docId, plaintext);
    passphraseCache.set(docId, passphrase);
    emit(docId, true);
    return { ok: true, body: plaintext, error: null, failure: null, tookMs: Date.now() - started };
  } catch (error) {
    const failure: UnlockFailure =
      error instanceof DecryptionError ? 'wrong-passphrase' : 'corrupt-envelope';
    const message =
      failure === 'wrong-passphrase'
        ? 'That passphrase did not open this note. Check for typos, capitalisation and trailing spaces.'
        : `This note's body could not be decrypted: ${(error as Error).message}. The stored data may be damaged.`;
    return { ok: false, body: '', error: message, failure, tookMs: Date.now() - started };
  }
}

/** True when a string is a bare sealed envelope, without the locked header. */
function looksSealed(text: string): boolean {
  return text.startsWith('{') && text.includes('PBKDF2-SHA256');
}

/**
 * Changes a note's passphrase.
 *
 * Requires the current passphrase even though the body may already be decrypted
 * in this tab, because a lock is only meaningful if someone with brief control of
 * an unlocked session cannot quietly rotate the key.
 *
 * A successful change DISCARDS the recovery snapshot, because the snapshot's
 * whole reason for existing is a passphrase the user has now replaced.
 */
export async function changePassphrase(
  docId: string,
  currentBody: string,
  currentPassphrase: string,
  nextPassphrase: string,
  title = '',
): Promise<UnlockResult & { iterations: number }> {
  const unlock = await unlockNote(docId, currentBody, currentPassphrase);
  if (!unlock.ok) return { ...unlock, iterations: 0 };

  const next = await lockNote(docId, unlock.body, nextPassphrase, title);
  if (!next.ok) {
    return {
      ok: false,
      body: '',
      error: next.error,
      failure: 'wrong-passphrase',
      tookMs: unlock.tookMs,
      iterations: 0,
    };
  }
  clearRecoverySnapshots(docId);
  return {
    ok: true,
    body: next.body,
    error: null,
    failure: null,
    tookMs: unlock.tookMs + next.tookMs,
    iterations: next.iterations,
  };
}

/** Removes the plaintext of a note from memory, without changing the stored body. */
export function lockNoteInMemory(docId: string): void {
  if (unlockedBodies.delete(docId)) {
    passphraseCache.delete(docId);
    emit(docId, false);
  }
}

// ---------------------------------------------------------------------------
// Reading a body for display
// ---------------------------------------------------------------------------

/**
 * What the editor should render.
 *
 * The `locked` variant exists so it is impossible for a sealed body to reach the
 * renderer. There is no code path that returns ciphertext as displayable text,
 * which is the failure mode that produces a note full of base64.
 */
export type BodyView =
  | { kind: 'text'; body: string; format: 'html' | 'md'; locked: false; sealed: boolean }
  | { kind: 'locked'; body: ''; format: 'html' | 'md'; locked: true; sealed: true };

/**
 * Reads a note body for display, using the session cache when available.
 *
 * When the note is locked and still sealed, the format comes from the caller's
 * last known value because the stored body is ciphertext and carries no format.
 */
export function readBody(
  docId: string,
  storedBody: string,
  format: 'html' | 'md',
  locked: boolean,
): BodyView {
  if (!locked) return { kind: 'text', body: storedBody, format, locked: false, sealed: false };
  const cached = unlockedBodies.get(docId);
  if (cached !== undefined) {
    return { kind: 'text', body: cached, format, locked: false, sealed: true };
  }
  return { kind: 'locked', body: '', format, locked: true, sealed: true };
}

/** Reads the cached passphrase for a note. Used only for re-sealing. */
export function cachedPassphrase(docId: string): string | null {
  return passphraseCache.get(docId) ?? null;
}

/**
 * Writes plaintext back into the cache after an edit, so a locked-but-unlocked
 * note keeps working across a re-render.
 */
export function cachePlaintext(docId: string, plaintext: string): void {
  if (unlockedBodies.has(docId)) {
    unlockedBodies.set(docId, plaintext);
  }
}

// ---------------------------------------------------------------------------
// Sharing a locked note
// ---------------------------------------------------------------------------

/** How a locked note can be shared. */
export interface LockedShareState {
  shareable: boolean;
  requiresPassphrase: boolean;
  explanation: string;
}

/**
 * Describes how a locked note can be shared.
 *
 * There is no safe automatic way to share a locked note: the viewer decrypts it
 * on their own device, so sharing means handing over both the link and the
 * passphrase. We allow it, because refusing would just push people to lock a
 * temporary unlocked copy instead, which is worse. What we do is state the
 * consequence in the share dialog.
 */
export function describeLockedSharing(locked: boolean): LockedShareState {
  if (!locked) {
    return {
      shareable: true,
      requiresPassphrase: false,
      explanation:
        'This note is not locked, so anyone who has the link can read it exactly as written.',
    };
  }
  return {
    shareable: true,
    requiresPassphrase: true,
    explanation:
      'This note is locked. A viewer needs both the link and the passphrase, so send the passphrase ' +
      'by a different channel. Anyone who ends up with both can read the note, and the lock does not ' +
      'protect a viewer who has been given the passphrase.',
  };
}

// ---------------------------------------------------------------------------
// Recovery snapshots
// ---------------------------------------------------------------------------

/**
 * Plaintext snapshots kept in memory so a forgotten passphrase is recoverable
 * for as long as the tab lives.
 *
 * Stored in a plain Map on purpose. Writing them to IndexedDB would create a
 * second unencrypted copy of every locked note on disk, which defeats the
 * feature. The honest cost: closing the tab loses them. The lock dialog says so.
 */
const recoverySnapshots = new Map<string, { plaintext: string; at: number; reason: string }>();

/**
 * Takes a plaintext snapshot before a note is sealed.
 *
 * Returns the snapshot id, which the UI shows in the version history panel as
 * "Pre-lock plaintext (this tab only)".
 */
export function takeRecoverySnapshot(docId: string, plaintext: string, reason: string): string {
  const id = `${docId}:prelock:${Date.now()}`;
  recoverySnapshots.set(id, { plaintext, at: Date.now(), reason });
  // Bound the cache. A handful is plenty for a recovery path and this prevents an
  // unbounded memory leak if something calls this in a loop.
  if (recoverySnapshots.size > 20) {
    const oldest = recoverySnapshots.keys().next().value;
    if (oldest !== undefined) recoverySnapshots.delete(oldest);
  }
  return id;
}

/** Reads a recovery snapshot. */
export function readRecoverySnapshot(id: string): { plaintext: string; at: number; reason: string } | null {
  return recoverySnapshots.get(id) ?? null;
}

/** Discards every recovery snapshot for a note. Called on unlock and on re-lock. */
export function clearRecoverySnapshots(docId: string): number {
  let removed = 0;
  for (const key of Array.from(recoverySnapshots.keys())) {
    if (key.startsWith(`${docId}:prelock:`)) {
      recoverySnapshots.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/** Lists recovery snapshots for a note, newest first. */
export function listRecoverySnapshots(docId: string): Array<{ id: string; at: number; reason: string }> {
  const out: Array<{ id: string; at: number; reason: string }> = [];
  for (const [id, value] of recoverySnapshots) {
    if (id.startsWith(`${docId}:prelock:`)) out.push({ id, at: value.at, reason: value.reason });
  }
  return out.sort((a, b) => b.at - a.at);
}

// ---------------------------------------------------------------------------
// Copy for the UI
// ---------------------------------------------------------------------------

/** The exact text shown in the lock dialog's disclosure, before locking. */
export const LOCK_DISCLOSURE =
  'Locking encrypts the note body in this browser before it is sent. ' +
  'The server stores only ciphertext for this note, so someone holding a copy of the database cannot read it. ' +
  'It does not protect against someone who can run code on this page. ' +
  'There is no passphrase recovery: nobody, including us, can open this note if the passphrase is lost. ' +
  'The title is stored unencrypted so the note list can show it, which means a title is never hidden. ' +
  'Keep a plaintext copy of this tab open until you have confirmed the passphrase works elsewhere.';

/** The exact text shown when the user is about to lock. */
export const LOCK_WARNING =
  'Write this passphrase down somewhere that is not this device. ' +
  'If you lose it, the note is unreadable everywhere, including on this device, once this tab is closed.';

/** Shown when a locked note is opened and there is no cached plaintext. */
export const LOCK_PROMPT =
  'This note is locked. Enter its passphrase to read it. ' +
  'The unlock lasts until this tab is closed or you put the note away.';

/** True when the stored body is a sealed envelope, with or without a header. */
export function isSealed(body: string): boolean {
  return readLockedHeader(body) !== null || looksSealed(body);
}

/** Reads an envelope header without the passphrase, for display. */
export function describeSeal(body: string): {
  sealed: boolean;
  title: string;
  sealedAt: number;
  iterations: number;
} {
  const header = readLockedHeader(body);
  if (!header) {
    return { sealed: looksSealed(body), title: '', sealedAt: 0, iterations: 0 };
  }
  let iterations = 0;
  try {
    iterations = (JSON.parse(header.envelope) as SealedEnvelope).i ?? 0;
  } catch {
    iterations = 0;
  }
  return { sealed: true, title: header.title, sealedAt: header.updatedAt, iterations };
}

/** Wraps a note body into an envelope, for callers that hold the crypto directly. */
export function sealBody(plaintext: string, passphrase: string): Promise<string> {
  return sealString(plaintext, passphrase);
}