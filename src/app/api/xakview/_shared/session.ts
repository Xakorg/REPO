import { NextResponse } from 'next/server';
import { getAdminAuth } from '@/lib/firebase-admin';

/**
 * ============================================================================
 * Xakview upload API - session verification
 * ============================================================================
 *
 * VoltraClip is a native Qt application. It cannot use the browser's Firebase
 * SDK, so it carries the user's `xak_session` cookie as a raw `Cookie:` header
 * on every request and the routes here verify it with the Admin SDK.
 *
 * The `xak_session` cookie is written by `POST /api/auth/sync`. That route has
 * a deliberate fallback: if the Admin SDK is not configured it stores the raw
 * Firebase ID token instead of a real session cookie. We therefore accept
 * either form, and try the session-cookie verifier first because that is the
 * stronger check. Being permissive about the *shape* of the cookie is not the
 * same as being permissive about *who* it belongs to: in both cases the token
 * signature is verified against the real Firebase project before we trust a
 * single byte of the request.
 *
 * Ownership model
 * ---------------
 * An upload session document stores `ownerUid`. Every chunk, status and
 * complete call compares the caller's uid against that owner and refuses with
 * 403 on a mismatch. An uploadId is a 128-bit random value from
 * `crypto.randomUUID` plus a random hex tail, so it is not guessable, but "not
 * guessable" is not an authorisation strategy and we do not rely on it.
 *
 * Failure modes are distinguished on purpose, because the desktop client
 * surfaces them verbatim to the user:
 *   401  no cookie, expired cookie, or bad signature -> "sign in again"
 *   403  valid cookie, wrong account                  -> "not your upload"
 *   410  session document exists but has expired      -> "start again"
 */

export const SESSION_COOKIE_NAME = 'xak_session';

export type VerifiedSession = {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  /** 'session-cookie' when the Admin SDK could mint a real one. */
  kind: 'session-cookie' | 'id-token';
  /** True when the Admin SDK rejected both verifiers and we fell back. */
  degraded: boolean;
  /** Populated when degraded, so the route can log exactly why. */
  degradedReason: string | null;
};

export class SessionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'SessionError';
    this.status = status;
    this.code = code;
  }
}

function readCookieHeader(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) {
    return null;
  }
  // Cookie values are base64url session cookies and never contain ';' or ','
  // so a simple split is correct here. We deliberately avoid a full parser to
  // keep the dependency surface of this route at zero.
  const parts = header.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    if (trimmed.slice(0, eq) === name) {
      return trimmed.slice(eq + 1);
    }
  }
  return null;
}

/**
 * Verifies the caller and returns their identity, or throws SessionError with
 * the HTTP status the route should answer with.
 *
 * Order of attempts, and why:
 *   1. verifySessionCookie  - the strong check. Works whenever
 *      FIREBASE_SERVICE_ACCOUNT_KEY or application default credentials are
 *      present.
 *   2. verifyIdToken        - the documented fallback used by /api/auth/sync
 *      when the Admin SDK is unavailable. Still a full signature check, so it
 *      is safe; it is only weaker against revocation.
 *
 * If the Admin SDK itself cannot be constructed (no credentials configured at
 * all) we do NOT let the request through. A misconfigured server must fail
 * closed on an authenticated write path. The route answers 503 with an
 * explanation the desktop client can display verbatim, which is more useful
 * than a silent unauthenticated write.
 */
export async function requireSession(req: Request): Promise<VerifiedSession> {
  const token = readCookieHeader(req, SESSION_COOKIE_NAME);
  if (!token || token.length === 0) {
    throw new SessionError(
      401,
      'no_session',
      'There is no Xakview session cookie on the request. VoltraClip never asks for your ' +
        'password, so sign in through VoltraBrowser once and the session will be reused.'
    );
  }

  let admin: ReturnType<typeof getAdminAuth>;
  try {
    admin = getAdminAuth();
  } catch (error) {
    throw new SessionError(
      503,
      'admin_unavailable',
      'The server cannot verify sign-in because the Firebase Admin SDK is not configured. ' +
        'Set FIREBASE_SERVICE_ACCOUNT_KEY on the server. Upload is disabled until then; ' +
        'nothing was written.'
    );
  }

  // ---- attempt 1: real session cookie
  try {
    const decoded = await admin.verifySessionCookie(token, true);
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      displayName: typeof decoded.name === 'string' ? decoded.name : null,
      photoURL: typeof decoded.picture === 'string' ? decoded.picture : null,
      kind: 'session-cookie',
      degraded: false,
      degradedReason: null,
    };
  } catch (sessionCookieError) {
    const firstReason = describeFirebaseError(sessionCookieError);

    // ---- attempt 2: raw ID token fallback
    try {
      const decoded = await admin.verifyIdToken(token);
      return {
        uid: decoded.uid,
        email: typeof decoded.email === 'string' ? decoded.email : null,
        displayName: typeof decoded.name === 'string' ? decoded.name : null,
        photoURL: typeof decoded.picture === 'string' ? decoded.picture : null,
        kind: 'id-token',
        degraded: true,
        degradedReason: firstReason,
      };
    } catch (idTokenError) {
      throw new SessionError(
        401,
        'invalid_session',
        'The Xakview session is no longer valid (' +
          describeFirebaseError(idTokenError) +
          '). Sign in again through VoltraBrowser; VoltraClip cannot renew a cookie it did ' +
          'not receive.'
      );
    }
  }
}

/**
 * Same as requireSession but returns null instead of throwing. Used by the
 * GET status route so a signed-out caller gets a clear 401 body rather than an
 * exception escaping into the handler.
 */
export async function trySession(req: Request): Promise<VerifiedSession | null> {
  try {
    return await requireSession(req);
  } catch {
    return null;
  }
}

function describeFirebaseError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  switch (code) {
    case 'auth/session-cookie-expired':
      return 'the session cookie expired';
    case 'auth/session-cookie-revoked':
      return 'the session cookie was revoked';
    case 'auth/id-token-expired':
      return 'the ID token expired';
    case 'auth/id-token-revoked':
      return 'the user signed out';
    case 'auth/invalid-session-cookie':
      return 'the cookie is not a session cookie';
    case 'auth/invalid-id-token':
      return 'the token signature did not verify';
    case 'auth/user-disabled':
      return 'the account is disabled';
    default: {
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
      return message.length > 180 ? `${message.slice(0, 180)}...` : message;
    }
  }
}

/**
 * Turns any thrown value into a JSON response with the right status. Routes
 * call this from their own catch so a Firestore outage surfaces as a 503 with a
 * readable message rather than an HTML error page that the Qt client would
 * render as a wall of markup.
 */
export function errorResponse(error: unknown, context: string): NextResponse {
  if (error instanceof SessionError) {
    return NextResponse.json(
      { error: error.code, message: error.message, context },
      { status: error.status }
    );
  }

  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown failure';
  console.error(`[xakview] ${context} failed:`, error);
  return NextResponse.json(
    {
      error: 'server_error',
      message: `${context} failed on the server: ${message}`,
      context,
    },
    { status: 500 }
  );
}

/**
 * Reads a JSON body without throwing on a malformed payload. Returns an empty
 * object so the caller can validate field by field and produce a specific
 * message, which the desktop client shows to the user.
 */
export async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const text = await req.text();
    if (text.trim().length === 0) {
      return {};
    }
    const parsed = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * A finite, non-negative integer from an untrusted JSON value.
 * Rejects NaN, Infinity, negatives and floats so a client cannot ask the server
 * to allocate a 4 GB chunk or to index chunk -1.
 */
export function readCount(value: unknown, fallback: number, max: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return fallback;
  }
  return Math.min(Math.floor(numeric), max);
}

/**
 * A trimmed non-empty string, length-capped. Returns null when the value is
 * missing so callers can distinguish "not supplied" from "supplied empty".
 */
export function readText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, maxLength);
}

/**
 * A filename that is safe to write to disk. Strips every directory separator,
 * rejects the Windows reserved device names, and collapses anything that is not
 * a printable character. The desktop client already sends a basename, but this
 * route writes to a path derived from it and a traversal here would be a real
 * vulnerability, so we do not trust the client.
 */
export function safeFileName(input: string, fallback: string): string {
  let name = input.replace(/[\\/]+/g, '_').replace(/\.\.+/g, '.').trim();
  name = name.replace(/[^\w .\-()\[\]]/g, '_');
  name = name.replace(/\s+/g, ' ').trim();
  if (name.length === 0 || name === '.' || name === '..') {
    return fallback;
  }
  if (name.length > 160) {
    name = name.slice(name.length - 160);
  }
  const stem = name.split('.')[0].toUpperCase();
  const reserved = new Set([
    'CON',
    'PRN',
    'AUX',
    'NUL',
    'COM1',
    'COM2',
    'COM3',
    'COM4',
    'COM5',
    'COM6',
    'COM7',
    'COM8',
    'COM9',
    'LPT1',
    'LPT2',
    'LPT3',
    'LPT4',
    'LPT5',
    'LPT6',
    'LPT7',
    'LPT8',
    'LPT9',
  ]);
  if (reserved.has(stem)) {
    name = `_${name}`;
  }
  return name;
}

/**
 * YouTube-style visibility mapped onto the four states the web Xakview player
 * understands. Anything unrecognised becomes 'private' rather than 'public',
 * because failing closed on a visibility mistake is the safe direction: a
 * video published as unlisted when the user asked for public is an annoyance,
 * a video published as public when the user asked for private is a leak.
 */
export function normaliseVisibility(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  switch (raw) {
    case 'public':
      return 'public';
    case 'unlisted':
      return 'unlisted';
    case 'private':
      return 'private';
    default:
      return 'private';
  }
}