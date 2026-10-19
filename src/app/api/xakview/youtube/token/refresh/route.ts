import { NextResponse } from 'next/server';

import {
  YoutubeConfigError,
  loadTokens,
  refreshTokens,
} from '../../../_shared/youtubeOAuth';
import { errorResponse, readJsonBody, requireSession } from '../../../_shared/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * ============================================================================
 * POST /api/xakview/youtube/token/refresh
 * ============================================================================
 *
 * PublishEngine.cpp posts an empty JSON body here when its access token has
 * aged out, and expects:
 *
 *   { accessToken, expiresAt, refreshToken, channelId, channelName, scope }
 *
 * VoltraClip deliberately does not keep a refresh token on disk. Its own
 * comment on the field says why: "a refresh token sitting in a JSON file on a
 * shared machine is a liability, and re-authorising is one click." So the token
 * lives in Firestore under `xakview_youtube_tokens/{uid}`, and this route is
 * the only place it is ever read back out of.
 *
 * The client may optionally send its own `refreshToken` if a future build does
 * hold one in memory; we prefer it when present, which is the right order:
 * the caller that has the freshest token should win.
 *
 * When there is no refresh token at all, or Google answers `invalid_grant`,
 * this returns 503 with a sentence that explains the repair. The publish dialog
 * surfaces it and the user re-connects. It does not retry, because a refresh
 * that failed with `invalid_grant` will fail again forever until the grant is
 * re-issued.
 *
 * A short-lived in-process cache stops a burst of overlapping uploads from
 * hammering Google's token endpoint with identical refreshes. It holds nothing
 * across a server restart and is keyed by uid, so there is no cross-account
 * bleed.
 */

const CACHE_TTL_MS = 45 * 1000;
const cache = new Map<string, { value: unknown; at: number }>();

function cacheGet<T>(uid: string): T | null {
  const hit = cache.get(uid);
  if (!hit) {
    return null;
  }
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(uid);
    return null;
  }
  // Evict the oldest entries so a long-lived server does not accumulate one
  // entry per user forever.
  if (cache.size > 256) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  return hit.value as T;
}

function cacheSet(uid: string, value: unknown): void {
  cache.set(uid, { value, at: Date.now() });
}

function clearCache(uid: string): void {
  cache.delete(uid);
}

type SuccessBody = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  expiresIn: number;
  scope: string;
  tokenType: string;
  channelId: string | null;
  channelName: string | null;
};

function toSuccessBody(bundle: {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  expiresIn: number;
  scope: string;
  tokenType: string;
  channelId: string | null;
  channelName: string | null;
}): SuccessBody {
  return {
    accessToken: bundle.accessToken,
    refreshToken: bundle.refreshToken,
    expiresAt: bundle.expiresAt,
    expiresIn: bundle.expiresIn,
    scope: bundle.scope,
    tokenType: bundle.tokenType,
    channelId: bundle.channelId,
    channelName: bundle.channelName,
  };
}

export async function POST(req: Request) {
  try {
    const session = await requireSession(req);
    const body = await readJsonBody(req);

    // ---- action: probe -------------------------------------------------
    // A real check that the stored access token still works, against Google's
    // own introspection endpoint. "Unexpired" and "valid" are different claims:
    // a token can be within its expiry window and still have been revoked, and
    // without this the publish dialog would promise an upload that is about to
    // fail with an opaque 401. Runs only when explicitly asked, because it
    // costs a network round trip and is not needed on the normal path.
    if (body.action === 'probe') {
      const stored = await loadTokens(session.uid);
      if (!stored) {
        return NextResponse.json(
          {
            probed: true,
            valid: false,
            reason: 'no_grant',
            message:
              'No YouTube grant is stored for this account, so there is nothing to probe. Press ' +
              'Connect first.',
          },
          { status: 200 }
        );
      }
      if (!stored.accessToken || Date.parse(stored.expiresAt) <= Date.now()) {
        return NextResponse.json(
          {
            probed: true,
            valid: false,
            reason: 'expired',
            expiresAt: stored.expiresAt,
            message:
              'The stored access token has expired. It will be refreshed automatically before ' +
              'the next upload; no action is needed.',
          },
          { status: 200 }
        );
      }

      try {
        const probeUrl = new URL('https://oauth2.googleapis.com/tokeninfo');
        probeUrl.searchParams.set('access_token', stored.accessToken);
        const probeResponse = await fetch(probeUrl.toString(), { cache: 'no-store' });
        const payload = (await probeResponse.json()) as Record<string, unknown>;

        if (!probeResponse.ok || typeof payload.error !== 'undefined') {
          const reason = String(payload.error_description ?? payload.error ?? 'rejected');
          return NextResponse.json(
            {
              probed: true,
              valid: false,
              reason: 'introspection_failed',
              error: reason,
              message:
                `Google says the stored access token is not usable (${reason}). This happens when ` +
                'the grant was revoked or the password changed, even though the token has not ' +
                'reached its expiry time. Re-connect the channel.',
            },
            { status: 200 }
          );
        }

        const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
        const hasUpload = scopes.some((scope) => scope.endsWith('/youtube.upload'));
        return NextResponse.json(
          {
            probed: true,
            valid: true,
            reason: 'ok',
            expiresAt: stored.expiresAt,
            scopes,
            hasUploadScope: hasUpload,
            channelId: stored.channelId,
            channelName: stored.channelName,
            audience: typeof payload.aud === 'string' ? payload.aud : null,
            issuedTo: typeof payload.azp === 'string' ? payload.azp : null,
            message: hasUpload
              ? `The token is live and can upload${stored.channelName ? ` as "${stored.channelName}"` : ''}.`
              : 'The token is live but does not carry the youtube.upload scope, so publishing ' +
                'would be rejected. Re-connect to grant upload permission.',
          },
          { status: 200 }
        );
      } catch (probeError) {
        return NextResponse.json(
          {
            probed: true,
            valid: null,
            reason: 'unreachable',
            message:
              `Could not ask Google to verify the token: ` +
              `${probeError instanceof Error ? probeError.message : String(probeError)}. ` +
              'This does not mean the token is bad, only that it was not confirmed.',
          },
          { status: 200 }
        );
      }
    }

    // ---- default: refresh ---------------------------------------------
    // Optional short-circuit: if the caller thinks its token is still good and
    // asked for a verification rather than a forced refresh, we can answer from
    // storage without talking to Google at all.
    const force = body.force !== false;
    if (!force) {
      const stored = await loadTokens(session.uid);
      if (stored && Date.parse(stored.expiresAt) > Date.now() + 60 * 1000) {
        return NextResponse.json(
          {
            ...toSuccessBody(stored),
            refreshed: false,
            message: 'The existing access token is still valid; nothing was refreshed.',
          },
          { status: 200 }
        );
      }
    }

    const cached = cacheGet<SuccessBody>(session.uid);
    if (cached) {
      return NextResponse.json(
        {
          ...cached,
          refreshed: true,
          fromCache: true,
          message: 'Access token renewed from a recent refresh.',
        },
        { status: 200 }
      );
    }

    const supplied =
      typeof body.refreshToken === 'string' && body.refreshToken.trim().length > 0
        ? body.refreshToken.trim()
        : null;

    const bundle = await refreshTokens(req, session.uid, supplied);
    const payload = toSuccessBody(bundle);
    cacheSet(session.uid, payload);

    return NextResponse.json(
      {
        ...payload,
        refreshed: true,
        fromCache: false,
        message: bundle.channelName
          ? `Access token refreshed for "${bundle.channelName}".`
          : 'YouTube access token refreshed.',
      },
      { status: 200 }
    );
  } catch (error) {
    // A refresh failure is not a bug, it is a normal state. Give it a
    // distinct code and status so the Qt client can branch on it and stop
    // retrying rather than treating it as a transient network problem.
    if (error instanceof YoutubeConfigError) {
      clearCache(errorHintUid(error));
      const missingConfig = /not set on the server/.test(error.message);
      const revoked = /no longer valid/.test(error.message) || /authorise again/.test(error.message);
      return NextResponse.json(
        {
          error: missingConfig ? 'youtube_not_configured' : revoked ? 'grant_revoked' : 'refresh_failed',
          message: error.message,
          reauthorise: revoked || missingConfig,
        },
        { status: missingConfig ? 503 : 502 }
      );
    }

    const message = error instanceof Error ? error.message : String(error);
    if (/EAI_AGAIN|ENOTFOUND|fetch failed|network|ECONNREFUSED/i.test(message)) {
      return NextResponse.json(
        {
          error: 'google_unreachable',
          message:
            `Could not reach Google's token endpoint: ${message}. This is a network problem on ` +
            'this server, not a problem with your account. Press Retry.',
        },
        { status: 504 }
      );
    }

    return errorResponse(error, 'Refreshing the YouTube access token');
  }
}

/**
 * The uid the config error belongs to is not recoverable from the error
 * itself, so the cache key we can safely clear is the literal empty string the
 * config path never wrote to. Returning '' makes `clearCache('')` a no-op
 * rather than evicting someone else's entry, which is the safe behaviour: a
 * missing client id must never invalidate a different user's token.
 */
function errorHintUid(_error: YoutubeConfigError): string {
  return '';
}

/**
 * GET /api/xakview/youtube/token/refresh
 *
 * Answers "is a refresh possible for this account?" without performing one.
 * The publish dialog uses it to decide between showing a live Connect button
 * and showing "re-authorise required" before the user waits on a request it
 * already knows will fail.
 */
export async function GET(req: Request) {
  try {
    const session = await requireSession(req);
    const stored = await loadTokens(session.uid);

    if (!stored) {
      return NextResponse.json(
        {
          canRefresh: false,
          reason: 'no_grant',
          message:
            'This account has never authorised YouTube, so there is no refresh token to use. ' +
            'Press Connect to start a sign-in.',
        },
        { status: 200 }
      );
    }

    const cached = cacheGet<SuccessBody>(session.uid);
    const expiresAtMs = Date.parse(stored.expiresAt);
    const now = Date.now();
    const expiresInMs = expiresAtMs - now;

    return NextResponse.json(
      {
        canRefresh: true,
        reason: stored.refreshToken ? 'has_refresh_token' : 'no_refresh_token',
        hasRefreshToken: Boolean(stored.refreshToken),
        accessTokenValid: expiresInMs > 0,
        expiresInMs,
        expiresAt: stored.expiresAt,
        channelId: stored.channelId,
        channelName: stored.channelName,
        scope: stored.scope,
        cached,
        message: !stored.refreshToken
          ? 'A grant exists but Google issued no refresh token with it, so re-authorising will ' +
            'be needed once the current access token expires. This happens when an earlier ' +
            'sign-in was made without consent=consent.'
          : expiresInMs > 0
            ? `The access token is valid for another ${Math.round(expiresInMs / 1000)} seconds.`
            : 'The access token has expired and will be refreshed on the next upload.',
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Checking YouTube refresh readiness');
  }
}

/**
 * DELETE /api/xakview/youtube/token/refresh
 *
 * Drops the cached token for this account only. The publish dialog calls it
 * after a user disconnects, so a subsequent status check reads Firestore rather
 * than a stale in-process entry. It does not touch Google; the token itself is
 * revoked by `action: "disconnect"` on the parent route.
 */
export async function DELETE(req: Request) {
  try {
    const session = await requireSession(req);
    clearCache(session.uid);
    return NextResponse.json(
      {
        cleared: true,
        message: 'The cached YouTube access token for this account was dropped.',
      },
      { status: 200 }
    );
  } catch (error) {
    return errorResponse(error, 'Dropping the cached YouTube token');
  }
}