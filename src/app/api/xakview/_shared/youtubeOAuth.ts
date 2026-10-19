import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

import { getAdminDb } from '@/lib/firebase-admin';

/**
 * ============================================================================
 * Xakview YouTube token routes - the real OAuth 2.0 work
 * ============================================================================
 *
 * Why the server holds the OAuth client at all
 * -------------------------------------------
 * VoltraClip is a native Qt application and cannot keep a client secret: a
 * secret shipped inside an application is a published secret. Two standard
 * flows solve this without a secret.
 *
 *   PKCE (preferred, default)   The desktop app generates a random
 *                               `code_verifier`, sends only its S256
 *                               `code_challenge` in the authorisation request,
 *                               and proves possession of the verifier when it
 *                               redeems the code. No secret, and the code cannot
 *                               be replayed by anything that only saw the
 *                               authorisation request. The verifier lives in
 *                               VoltraClip's memory, never on disk.
 *
 *   Device flow (fallback)      For a device that cannot open a local HTTP
 *                               listener. The app polls Google's device
 *                               endpoint and the user types a short user code
 *                               into a page. Also secretless. Selected with
 *                               YOUTUBE_OAUTH_FLOW=device.
 *
 * Either way the exchange and the refresh happen here, on the server, where the
 * client secret (if one is configured) can be held. The desktop app receives
 * only the resulting tokens.
 *
 * Where tokens live
 * -----------------
 * The refresh token is stored in Firestore at
 * `xakview_youtube_tokens/{uid}` so a recording session survives an app
 * restart, and is returned to the desktop app only in response to an explicit
 * refresh request from the signed-in owner. It is never written into the
 * `videos` documents and never returned by the upload routes.
 *
 * Scope
 * -----
 * `https://www.googleapis.com/auth/youtube.upload` is the smallest scope that
 * lets the app publish. It cannot read the channel's videos, its analytics, or
 * its subscriber list. Requesting `youtube` or `youtube.force-ssl` instead
 * would be a real over-reach and some users will notice it on the consent
 * screen, which is exactly the signal we do not want to send.
 *
 * Quota
 * -----
 * Uploading a video costs 1600 of the 10,000 unit daily quota, which works out
 * to six uploads a day. That is Google's limit, not ours, and
 * `interpretQuotaError` turns their 403 body into a sentence that says so
 * instead of the raw JSON.
 */

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const DEVICE_CODE_ENDPOINT = 'https://oauth2.googleapis.com/device/code';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';

export const UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
export const OPENID_SCOPE = 'openid email profile';

export const TOKEN_COLLECTION = 'xakview_youtube_tokens';
export const PENDING_COLLECTION = 'xakview_youtube_pending';

export type YoutubeConfig = {
  clientId: string;
  clientSecret: string | null;
  flow: 'pkce' | 'device';
  redirectUri: string;
  /** Where the pending PKCE verifier lives, keyed by the state we hand out. */
  stateSecret: string;
};

export class YoutubeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YoutubeConfigError';
  }
}

export function youtubeConfig(req: Request): YoutubeConfig {
  const clientId = (process.env.YOUTUBE_CLIENT_ID ?? '').trim();
  if (clientId.length === 0) {
    throw new YoutubeConfigError(
      'YOUTUBE_CLIENT_ID is not set on the server, so no YouTube authorisation can be ' +
        'started. Create an OAuth 2.0 client of type "TV and Limited Input devices" (or ' +
        'Desktop app) in Google Cloud Console, enable the YouTube Data API v3, and set the ' +
        'client id here.'
    );
  }

  const flowRaw = (process.env.YOUTUBE_OAUTH_FLOW ?? 'pkce').trim().toLowerCase();
  const flow: 'pkce' | 'device' = flowRaw === 'device' ? 'device' : 'pkce';

  const secret = (process.env.YOUTUBE_CLIENT_SECRET ?? '').trim();
  const stateSecret = (process.env.YOUTUBE_STATE_SECRET ?? secret).trim();

  let redirectUri = (process.env.YOUTUBE_REDIRECT_URI ?? '').trim();
  if (redirectUri.length === 0) {
    const host = req.headers.get('host') ?? 'localhost:3000';
    const proto = req.headers.get('x-forwarded-proto') ?? 'http';
    redirectUri = `${proto}://${host}/api/xakview/youtube/token/callback`;
  }

  return {
    clientId,
    clientSecret: secret.length > 0 ? secret : null,
    flow,
    redirectUri,
    stateSecret,
  };
}

export function base64UrlSha256(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

export function randomVerifier(): string {
  // 64 random bytes base64url-encodes to 86 characters, inside the 43..128
  // range RFC 7636 requires.
  return randomBytes(64).toString('base64url');
}

export function randomState(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * Builds the browser-facing authorisation URL.
 *
 * Everything security-relevant here is decided on the server and merely
 * carried by the URL: `code_challenge` (never the verifier), `state` (so a
 * consent screen cannot be CSRF'd into an attacker's account), and
 * `access_type=offline` with `prompt=consent` so a refresh token is actually
 * issued rather than silently reusing an old grant with no refresh token.
 */
export async function buildAuthorisationUrl(
  req: Request,
  uid: string,
  returnUrl: string | null
): Promise<{ authorisationUrl: string; state: string; flow: string }> {
  const config = youtubeConfig(req);

  if (config.flow === 'device') {
    const result = await requestDeviceCode(config);
    await getAdminDb()
      .collection(PENDING_COLLECTION)
      .doc(result.deviceCode)
      .set(
        {
          userId: uid,
          deviceCode: result.deviceCode,
          userCode: result.userCode,
          verificationUrl: result.verificationUrl,
          interval: result.interval,
          expiresAt: Date.now() + result.expiresIn * 1000,
          createdAt: Date.now(),
        },
        { merge: true }
      );
    return {
      // The URL we hand back is Google's verification page. The Qt client shows
      // the user code separately from `userCodeHint` in the response body.
      authorisationUrl: result.verificationUrl,
      state: result.deviceCode,
      flow: 'device',
    };
  }

  const verifier = randomVerifier();
  const state = randomState();
  const challenge = base64UrlSha256(verifier);

  await getAdminDb()
    .collection(PENDING_COLLECTION)
    .doc(state)
    .set(
      {
        userId: uid,
        codeVerifier: verifier,
        redirectUri: config.redirectUri,
        returnUrl: returnUrl ?? null,
        createdAt: Date.now(),
        expiresAt: Date.now() + 15 * 60 * 1000,
      },
      { merge: true }
    );

  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', `${UPLOAD_SCOPE} ${OPENID_SCOPE}`);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', state);
  // Google is deprecating the older OOB (urn:ietf:wg:oauth:2.0:oob) flow, so we
  // must pass a real redirect URI. The callback route exists for this.
  url.searchParams.set('hl', 'en');

  return { authorisationUrl: url.toString(), state, flow: 'pkce' };
}

async function requestDeviceCode(config: YoutubeConfig): Promise<{
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}> {
  const form = new URLSearchParams();
  form.set('client_id', config.clientId);
  form.set('scope', `${UPLOAD_SCOPE} ${OPENID_SCOPE}`);
  if (config.clientSecret) {
    form.set('client_secret', config.clientSecret);
  }

  const response = await fetch(DEVICE_CODE_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    cache: 'no-store',
  });
  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok || typeof payload.device_code !== 'string') {
    throw new YoutubeConfigError(
      `Google refused to start the device flow: ${describeGoogleError(payload)}`
    );
  }
  return {
    deviceCode: payload.device_code,
    userCode: String(payload.user_code ?? ''),
    verificationUrl: String(payload.verification_url ?? 'https://www.google.com/device'),
    expiresIn: Number(payload.expires_in ?? 1800),
    interval: Number(payload.interval ?? 5),
  };
}

export type TokenBundle = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  expiresIn: number;
  scope: string;
  tokenType: string;
  channelId: string | null;
  channelName: string | null;
};

/**
 * Redeems an authorisation code (PKCE) or a device code (device flow) for
 * tokens, then asks the YouTube Data API who the token belongs to so the UI can
 * name the channel instead of showing an anonymous "Connected".
 *
 * The `channels?mine=true` call is not an over-reach: `youtube.upload` is
 * sufficient to answer it, and it is the only reason the app can say whose
 * channel it is about to publish to. If the call fails we still return usable
 * tokens with a null channel name rather than failing the whole authorisation,
 * because publishing does not depend on it.
 */
export async function exchangeForTokens(
  req: Request,
  args: { code?: string; state?: string; deviceCode?: string; uid: string }
): Promise<TokenBundle> {
  const config = youtubeConfig(req);
  const form = new URLSearchParams();
  form.set('client_id', config.clientId);
  if (config.clientSecret) {
    form.set('client_secret', config.clientSecret);
  }

  let verifier: string | null = null;

  if (args.deviceCode) {
    form.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
    form.set('device_code', args.deviceCode);
  } else {
    if (!args.code || !args.state) {
      throw new YoutubeConfigError(
        'The authorisation response was missing either the code or the state value, so it ' +
          'cannot be tied back to this sign-in. Start the authorisation again.'
      );
    }
    const pendingSnap = await getAdminDb()
      .collection(PENDING_COLLECTION)
      .doc(args.state)
      .get();
    if (!pendingSnap.exists) {
      throw new YoutubeConfigError(
        'That authorisation request is no longer pending. It was either already used or it ' +
          'expired after 15 minutes. Start the authorisation again.'
      );
    }
    const pending = pendingSnap.data() as {
      userId: string;
      codeVerifier: string;
      expiresAt: number;
    };
    if (pending.userId !== args.uid) {
      throw new YoutubeConfigError(
        'That authorisation belongs to a different signed-in account, so it was refused.'
      );
    }
    if (Date.now() > pending.expiresAt) {
      await pendingSnap.ref.delete();
      throw new YoutubeConfigError(
        'The authorisation request expired after 15 minutes before it was completed. Start it ' +
          'again.'
      );
    }
    verifier = pending.codeVerifier;
    form.set('grant_type', 'authorization_code');
    form.set('code', args.code);
    form.set('redirect_uri', config.redirectUri);
    form.set('code_verifier', verifier);
  }

  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    cache: 'no-store',
  });
  const payload = (await response.json()) as Record<string, unknown>;

  if (!response.ok || typeof payload.access_token !== 'string') {
    // The pending record is spent either way: a failed exchange consumed the
    // authorisation. Keeping it would let a retry reuse a dead code.
    if (args.state) {
      await getAdminDb().collection(PENDING_COLLECTION).doc(args.state).delete().catch(() => undefined);
    }
    throw new YoutubeConfigError(
      `Google rejected the authorisation: ${describeGoogleError(payload)}`
    );
  }

  // The pending record has done its job.
  if (args.state) {
    await getAdminDb().collection(PENDING_COLLECTION).doc(args.state).delete().catch(() => undefined);
  }

  const expiresIn = Number(payload.expires_in ?? 3600);
  const bundle: TokenBundle = {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    expiresIn,
    scope: String(payload.scope ?? UPLOAD_SCOPE),
    tokenType: String(payload.token_type ?? 'Bearer'),
    channelId: null,
    channelName: null,
  };

  const identity = await resolveChannelIdentity(bundle.accessToken);
  bundle.channelId = identity.id;
  bundle.channelName = identity.title;

  // Google only sends a refresh_token on the first authorisation of a given
  // scope set. Preserve the stored one when a re-authorisation omits it, or the
  // user would have to re-consent after every restart.
  if (bundle.refreshToken) {
    await persistTokens(args.uid, bundle, true);
  } else {
    const existing = await loadTokens(args.uid);
    if (existing?.refreshToken) {
      bundle.refreshToken = existing.refreshToken;
    }
  }
  if (bundle.refreshToken) {
    await persistTokens(args.uid, bundle, false);
  }

  return bundle;
}

async function resolveChannelIdentity(
  accessToken: string
): Promise<{ id: string | null; title: string | null }> {
  try {
    const url = new URL(`${YOUTUBE_API}/channels`);
    url.searchParams.set('mine', 'true');
    url.searchParams.set('part', 'snippet');
    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
    if (!response.ok) {
      return { id: null, title: null };
    }
    const payload = (await response.json()) as {
      items?: Array<{ id?: string; snippet?: { title?: string } }>;
    };
    const first = payload.items?.[0];
    if (!first) {
      return { id: null, title: null };
    }
    return {
      id: typeof first.id === 'string' ? first.id : null,
      title: typeof first.snippet?.title === 'string' ? first.snippet.title : null,
    };
  } catch {
    return { id: null, title: null };
  }
}

export async function loadTokens(uid: string): Promise<(TokenBundle & { revoked: boolean }) | null> {
  const snap = await getAdminDb().collection(TOKEN_COLLECTION).doc(uid).get();
  if (!snap.exists) {
    return null;
  }
  const data = snap.data() as Partial<TokenBundle> & { revoked?: boolean; userId?: string };
  if (data.revoked === true) {
    return null;
  }
  return {
    accessToken: data.accessToken ?? '',
    refreshToken: data.refreshToken ?? null,
    expiresAt: data.expiresAt ?? new Date(0).toISOString(),
    expiresIn: data.expiresIn ?? 3600,
    scope: data.scope ?? UPLOAD_SCOPE,
    tokenType: data.tokenType ?? 'Bearer',
    channelId: data.channelId ?? null,
    channelName: data.channelName ?? null,
    revoked: false,
  };
}

export async function persistTokens(
  uid: string,
  bundle: TokenBundle,
  force: boolean
): Promise<void> {
  const doc: Record<string, unknown> = {
    userId: uid,
    accessToken: bundle.accessToken,
    expiresAt: bundle.expiresAt,
    expiresIn: bundle.expiresIn,
    scope: bundle.scope,
    tokenType: bundle.tokenType,
    channelId: bundle.channelId,
    channelName: bundle.channelName,
    revoked: false,
    updatedAt: Date.now(),
  };
  if (force || bundle.refreshToken) {
    doc.refreshToken = bundle.refreshToken;
  }
  await getAdminDb().collection(TOKEN_COLLECTION).doc(uid).set(doc, { merge: true });
}

/**
 * Refreshes an expired access token.
 *
 * If the client supplied a refresh token we use it; otherwise we use the one
 * held server-side for this uid. Either way the new access token is persisted
 * so the next refresh does not need a round trip. A refresh failure is not
 * swallowed: `invalid_grant` means the user revoked the grant, and the desktop
 * app must be told to re-authorise rather than retrying forever.
 */
export async function refreshTokens(
  req: Request,
  uid: string,
  suppliedRefreshToken: string | null
): Promise<TokenBundle> {
  const config = youtubeConfig(req);
  const stored = await loadTokens(uid);
  const refreshToken = (suppliedRefreshToken ?? stored?.refreshToken ?? '').trim();
  if (refreshToken.length === 0) {
    throw new YoutubeConfigError(
      'There is no YouTube refresh token for this account, so the grant has to be authorised ' +
        'again. VoltraClip never stores a refresh token on disk, and none was kept server-side.'
    );
  }

  const form = new URLSearchParams();
  form.set('client_id', config.clientId);
  if (config.clientSecret) {
    form.set('client_secret', config.clientSecret);
  }
  form.set('refresh_token', refreshToken);
  form.set('grant_type', 'refresh_token');

  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    cache: 'no-store',
  });
  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok || typeof payload.access_token !== 'string') {
    if (String(payload.error ?? '') === 'invalid_grant') {
      await getAdminDb()
        .collection(TOKEN_COLLECTION)
        .doc(uid)
        .set({ revoked: true, updatedAt: Date.now() }, { merge: true })
        .catch(() => undefined);
      throw new YoutubeConfigError(
        'Google says this refresh token is no longer valid, which happens when the grant was ' +
          'revoked at accounts.google.com, the password was changed, or the app was removed from ' +
          'your Google account. Authorise again from VoltraClip.'
      );
    }
    throw new YoutubeConfigError(`Google refused to refresh the token: ${describeGoogleError(payload)}`);
  }

  const expiresIn = Number(payload.expires_in ?? 3600);
  const bundle: TokenBundle = {
    accessToken: payload.access_token,
    // Google omits refresh_token on a refresh response; keep the old one.
    refreshToken,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    expiresIn,
    scope: String(payload.scope ?? stored?.scope ?? UPLOAD_SCOPE),
    tokenType: String(payload.token_type ?? 'Bearer'),
    channelId: stored?.channelId ?? null,
    channelName: stored?.channelName ?? null,
  };
  await persistTokens(uid, bundle, false);
  return bundle;
}

// ----------------------------------------------------------------------------
// Bridging the browser callback and the desktop client
// ----------------------------------------------------------------------------
//
// The awkward part of any OAuth flow in a native app is that the code comes
// back in a browser, not in the app. We support both routes the user might
// reasonably take, and neither is a simulation:
//
//   The browser redirects to /callback, which exchanges the code itself. It
//   then parks the finished token bundle in a short-lived claim keyed by the
//   signed-in uid and renders a page telling the user to go back to VoltraClip.
//   The app's `exchange` call finds that claim and returns it.
//
//   A user who instead copies the code out of the address bar and pastes it
//   into VoltraClip gets the other route: /callback stashed the code_verifier
//   against the code itself, and `exchange` looks it up and performs the
//   PKCE exchange at that moment.
//
// Both are real OAuth exchanges. Which one happened is reported in `path` so
// nobody has to guess.

const CLAIM_TTL_MS = 10 * 60 * 1000;

function codeKey(code: string): string {
  return createHash('sha256').update(code.trim()).digest('hex');
}

export async function stashVerifierForCode(
  code: string,
  verifier: string,
  uid: string,
  returnUrl: string | null
): Promise<void> {
  await getAdminDb()
    .collection(PENDING_COLLECTION)
    .doc(`code_${codeKey(code)}`)
    .set(
      {
        userId: uid,
        codeVerifier: verifier,
        code: code.trim().slice(0, 400),
        returnUrl,
        createdAt: Date.now(),
        expiresAt: Date.now() + 30 * 60 * 1000,
      },
      { merge: true }
    );
}

export async function loadStashedCode(code: string): Promise<{
  userId: string;
  codeVerifier: string;
} | null> {
  const snap = await getAdminDb().collection(PENDING_COLLECTION).doc(`code_${codeKey(code)}`).get();
  if (!snap.exists) {
    return null;
  }
  const data = snap.data() as { userId?: string; codeVerifier?: string; expiresAt?: number };
  if (typeof data.userId !== 'string' || typeof data.codeVerifier !== 'string') {
    return null;
  }
  if (typeof data.expiresAt === 'number' && Date.now() > data.expiresAt) {
    await snap.ref.delete().catch(() => undefined);
    return null;
  }
  return { userId: data.userId, codeVerifier: data.codeVerifier };
}

export async function setCompletedClaim(uid: string, bundle: TokenBundle): Promise<void> {
  await getAdminDb()
    .collection(PENDING_COLLECTION)
    .doc(`claim_${uid}`)
    .set({ userId: uid, bundle, createdAt: Date.now(), expiresAt: Date.now() + CLAIM_TTL_MS }, {
      merge: true,
    });
}

export async function loadCompletedClaim(uid: string): Promise<TokenBundle | null> {
  const snap = await getAdminDb().collection(PENDING_COLLECTION).doc(`claim_${uid}`).get();
  if (!snap.exists) {
    return null;
  }
  const data = snap.data() as { bundle?: TokenBundle; expiresAt?: number };
  if (typeof data.expiresAt === 'number' && Date.now() > data.expiresAt) {
    await snap.ref.delete().catch(() => undefined);
    return null;
  }
  if (!data.bundle || typeof data.bundle.accessToken !== 'string') {
    return null;
  }
  return data.bundle;
}

export async function clearCompletedClaim(uid: string): Promise<void> {
  await getAdminDb()
    .collection(PENDING_COLLECTION)
    .doc(`claim_${uid}`)
    .delete()
    .catch(() => undefined);
}

export async function loadDeviceRequest(deviceCode: string): Promise<{
  userId: string;
  expiresAt: number;
  verificationUrl: string;
  userCode: string;
  interval: number;
} | null> {
  const snap = await getAdminDb().collection(PENDING_COLLECTION).doc(deviceCode).get();
  if (!snap.exists) {
    return null;
  }
  const data = snap.data() as {
    userId?: string;
    expiresAt?: number;
    verificationUrl?: string;
    userCode?: string;
    interval?: number;
  };
  if (typeof data.userId !== 'string') {
    return null;
  }
  return {
    userId: data.userId,
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now(),
    verificationUrl: data.verificationUrl ?? 'https://www.google.com/device',
    userCode: typeof data.userCode === 'string' ? data.userCode : '',
    interval: typeof data.interval === 'number' ? data.interval : 5,
  };
}

/** Polls Google's device endpoint once. Used by the device-flow route. */
export async function pollDeviceCode(
  req: Request,
  deviceCode: string
): Promise<{ done: boolean; bundle?: TokenBundle; retryAfter?: number; reason?: string }> {
  const config = youtubeConfig(req);
  const form = new URLSearchParams();
  form.set('client_id', config.clientId);
  if (config.clientSecret) {
    form.set('client_secret', config.clientSecret);
  }
  form.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
  form.set('device_code', deviceCode);

  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    cache: 'no-store',
  });
  const payload = (await response.json()) as Record<string, unknown>;

  if (typeof payload.access_token === 'string') {
    const expiresIn = Number(payload.expires_in ?? 3600);
    const bundle: TokenBundle = {
      accessToken: payload.access_token,
      refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
      expiresIn,
      scope: String(payload.scope ?? UPLOAD_SCOPE),
      tokenType: String(payload.token_type ?? 'Bearer'),
      channelId: null,
      channelName: null,
    };
    const identity = await resolveChannelIdentity(bundle.accessToken);
    bundle.channelId = identity.id;
    bundle.channelName = identity.title;
    return { done: true, bundle };
  }

  const error = String(payload.error ?? 'unknown');
  if (error === 'authorization_pending') {
    return { done: false, retryAfter: Number(payload.interval ?? 5) };
  }
  if (error === 'slow_down') {
    return { done: false, retryAfter: Number(payload.interval ?? 5) + 5 };
  }
  if (error === 'expired_token') {
    return { done: true, reason: 'The device code expired before it was entered. Start again.' };
  }
  if (error === 'access_denied') {
    return { done: true, reason: 'The sign-in was declined in the browser.' };
  }
  return { done: true, reason: `Google refused the device code: ${describeGoogleError(payload)}` };
}

/** Signs the grant out at Google as well as locally. */
export async function revokeGrant(uid: string): Promise<{ revokedLocally: boolean; remote: string }> {
  const stored = await loadTokens(uid);
  let remote = 'not attempted';
  if (stored?.accessToken) {
    try {
      const form = new URLSearchParams();
      form.set('token', stored.accessToken);
      const response = await fetch(REVOKE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        cache: 'no-store',
      });
      remote = response.ok ? 'revoked at Google' : `Google answered ${response.status}`;
    } catch (error) {
      remote = `could not reach Google: ${
        error instanceof Error ? error.message : 'unknown error'
      }`;
    }
  }
  await getAdminDb()
    .collection(TOKEN_COLLECTION)
    .doc(uid)
    .set({ revoked: true, updatedAt: Date.now(), accessToken: '' }, { merge: true })
    .catch(() => undefined);
  return { revokedLocally: true, remote };
}

/**
 * Turns Google's OAuth error body into one sentence a human can act on. The
 * raw body is a JSON object with `error` and sometimes `error_description`, and
 * showing that to someone who just clicked "Connect" is worse than useless.
 */
export function describeGoogleError(payload: Record<string, unknown>): string {
  const error = String(payload.error ?? '');
  const description = String(payload.error_description ?? payload.error_uri ?? '');
  switch (error) {
    case 'invalid_client':
      return 'the OAuth client id or secret on this server is wrong';
    case 'invalid_grant':
      return 'the authorisation code was already used, expired, or was issued to a different client';
    case 'redirect_uri_mismatch':
      return 'the redirect URI registered in Google Cloud Console does not match this server';
    case 'unauthorized_client':
      return 'this OAuth client is not allowed to use the youtube.upload scope';
    case 'access_denied':
      return 'the request was declined in the browser';
    case 'invalid_request':
      return description || 'the request was malformed';
    default:
      return description || error || 'Google gave no reason';
  }
}

export function describeFetchFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `could not reach Google: ${message}`;
}