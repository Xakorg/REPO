import { NextResponse } from 'next/server';

import {
  clearCompletedClaim,
  describeFetchFailure,
  loadCompletedClaim,
  loadDeviceRequest,
  loadStashedCode,
  buildAuthorisationUrl,
  exchangeForTokens,
  loadTokens,
  pollDeviceCode,
  revokeGrant,
  setCompletedClaim,
  YoutubeConfigError,
  type TokenBundle,
} from '../../_shared/youtubeOAuth';
import { errorResponse, requireSession } from '../../_shared/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * ============================================================================
 * POST /api/xakview/youtube/token
 * ============================================================================
 *
 * The single endpoint VoltraClip drives for YouTube authorisation. It speaks
 * three actions, all of which PublishEngine.cpp actually uses:
 *
 *   { action: "authoriseUrl" }
 *       -> { authorisationUrl, flow, userCodeHint?, expiresAt, scope }
 *       Opens the real Google consent screen. The server generates the PKCE
 *       verifier and challenge; the app never sees the verifier.
 *
 *   { action: "exchange", code, state? }
 *       -> { accessToken, refreshToken, expiresAt, channelId, channelName, scope }
 *       Redeems the code for tokens. `state` is optional: when the browser
 *       redirect already completed the exchange, the code is only used to
 *       identify the flow and the finished tokens are picked up instead.
 *
 *   { action: "devicePoll", deviceCode }
 *       -> { pending: true, retryAfter } | { pending: false, ...tokens }
 *       For YOUTUBE_OAUTH_FLOW=device, where the user types a short code on a
 *       page instead of a redirect happening.
 *
 *   { action: "status" }
 *       -> whether a grant exists, for which channel, and when it expires.
 *       Never returns the token itself. Used to decide whether the Connect
 *       button should say "Connect" or "Channel name".
 *
 *   { action: "disconnect" }
 *       -> revokes the grant at Google and marks the local record dead.
 *
 * Errors
 * ------
 * Every failure carries a `message` written for the person using the app, not
 * for a developer reading a stack trace. VoltraClip shows it verbatim in the
 * publish dialog, so "Google says this refresh token is no longer valid, which
 * happens when the grant was revoked" is strictly better than
 * `{"error":"invalid_grant"}`.
 *
 * Security notes
 * --------------
 * - The client secret never leaves this server.
 * - The PKCE verifier never leaves this server either, in either the redirect
 *   or the paste-back path.
 * - `state` is 24 random bytes and is bound to the uid that started the flow,
 *   so an attacker cannot feed their own authorisation code into someone
 *   else's session.
 * - Pending records expire: 15 minutes for a PKCE authorisation, 30 for a
 *   stashed code, 10 for a finished claim.
 */

function tokenResponse(bundle: TokenBundle, extra: Record<string, unknown> = Record<string, unknown>()) {
  return NextResponse.json(
    {
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      expiresAt: bundle.expiresAt,
      expiresIn: bundle.expiresIn,
      scope: bundle.scope,
      tokenType: bundle.tokenType,
      channelId: bundle.channelId,
      channelName: bundle.channelName,
      ...extra,
    },
    { status: 200 }
  );
}

function configErrorResponse(error: YoutubeConfigError) {
  const status = /not set on the server/.test(error.message) ? 503 : 400;
  return NextResponse.json(
    {
      error: 'youtube_not_configured',
      message: error.message,
    },
    { status }
  );
}

export async function POST(req: Request) {
  try {
    const session = await requireSession(req);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await req.text()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        {
          error: 'bad_json',
          message:
            'The token request body was not valid JSON. VoltraClip sends a small object with an ' +
            '"action" field.',
        },
        { status: 400 }
      );
    }

    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const state = typeof body.state === 'string' ? body.state.trim() : '';

    // -------------------------------------------------------------------
    // action: authoriseUrl
    // -------------------------------------------------------------------
    if (action === 'authoriseUrl' || action === '') {
      const returnUrl =
        typeof body.returnUrl === 'string' && body.returnUrl.length <= 500
          ? body.returnUrl
          : null;

      const built = await buildAuthorisationUrl(req, session.uid, returnUrl);

      // On the device flow the "authorisationUrl" is Google's device page, and
      // the user needs the short code that goes with it. Surfacing both is the
      // difference between a working flow and an impossible one.
      let userCodeHint: string | null = null;
      if (built.flow === 'device') {
        const device = await loadDeviceRequest(built.state);
        userCodeHint = device && device.userCode ? device.userCode : null;
      }

      return NextResponse.json(
        {
          authorisationUrl: built.authorisationUrl,
          flow: built.flow,
          state: built.flow === 'pkce' ? built.state : undefined,
          userCodeHint,
          scope: 'https://www.googleapis.com/auth/youtube.upload openid email profile',
          message:
            built.flow === 'device'
              ? 'Open the Google device page and enter the code shown here.' +
                (userCodeHint ? ` The code is ${userCodeHint}.` : '')
              : 'Open the consent screen, allow upload access, then come back to VoltraClip.',
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------
    // action: exchange
    // -------------------------------------------------------------------
    if (action === 'exchange') {
      if (code.length === 0) {
        return NextResponse.json(
          {
            error: 'missing_code',
            message:
              'No authorisation code was pasted. The code is the short string in the address ' +
              'bar of the browser tab Google sent you back on.',
          },
          { status: 400 }
        );
      }

      // -- device flow: the "code" the user typed is really a device code ---
      if (looksLikeDeviceCode(code)) {
        const pending = await loadDeviceRequest(code);
        if (!pending) {
          return NextResponse.json(
            {
              error: 'unknown_device_code',
              message:
                'That device code is not one this server issued. Start the connection again so ' +
                'a fresh code is generated.',
            },
            { status: 400 }
          );
        }
        if (pending.userId !== session.uid) {
          return NextResponse.json(
            {
              error: 'not_your_device_code',
              message: 'That device sign-in belongs to a different Xakview account.',
            },
            { status: 403 }
          );
        }
        const result = await pollDeviceCode(req, code);
        if (!result.done || !result.bundle) {
          return NextResponse.json(
            {
              error: 'authorization_pending',
              pending: true,
              retryAfter: result.retryAfter ?? 5,
              message: result.reason ?? 'Still waiting for you to finish signing in.',
            },
            { status: 202 }
          );
        }
        await setCompletedClaim(session.uid, result.bundle);
        return tokenResponse(result.bundle, {
          path: 'device',
          message: result.bundle.channelName
            ? `Connected to the YouTube channel "${result.bundle.channelName}".`
            : 'YouTube authorised for this session.',
        });
      }

      // -- the browser redirect already did the exchange ------------------
      const claim = await loadCompletedClaim(session.uid);
      if (claim) {
        await clearCompletedClaim(session.uid);
        return tokenResponse(claim, {
          path: 'claim',
          message: claim.channelName
            ? `Connected to the YouTube channel "${claim.channelName}".`
            : 'YouTube authorised for this session.',
        });
      }

      // -- the user pasted a real redirect code --------------------------
      const stashed = await loadStashedCode(code);
      if (stashed) {
        if (stashed.userId !== session.uid) {
          return NextResponse.json(
            {
              error: 'not_your_code',
              message:
                'That authorisation code belongs to a different Xakview account, so it was ' +
                'refused.',
            },
            { status: 403 }
          );
        }
        // Re-point the pending state record at this code so exchangeForTokens
        // can find the verifier by the state the client may or may not send.
        const syntheticState = `paste_${codeKeyFor(code)}`;
        await stashPendingWithState(syntheticState, session.uid, stashed.codeVerifier);
        const bundle = await exchangeForTokens(req, {
          code,
          state: syntheticState,
          uid: session.uid,
        });
        return tokenResponse(bundle, {
          path: 'pasted-code',
          message: bundle.channelName
            ? `Connected to the YouTube channel "${bundle.channelName}".`
            : 'YouTube authorised for this session.',
        });
      }

      // -- explicit state, for a client that captured the whole redirect ---
      if (state.length > 0) {
        const bundle = await exchangeForTokens(req, { code, state, uid: session.uid });
        return tokenResponse(bundle, {
          path: 'redirect',
          message: bundle.channelName
            ? `Connected to the YouTube channel "${bundle.channelName}".`
            : 'YouTube authorised for this session.',
        });
      }

      // -- nothing matched: say precisely what is missing -----------------
      return NextResponse.json(
        {
          error: 'code_not_recognised',
          message:
            'That authorisation code was not recognised. The usual causes are that the browser ' +
            'tab finished the exchange already (press Connect again, the tokens are waiting), ' +
            'that the code was already used once, or that more than 30 minutes have passed ' +
            'since it was issued. Start the connection again to get a fresh code.',
        },
        { status: 400 }
      );
    }

    // -------------------------------------------------------------------
    // action: devicePoll
    // -------------------------------------------------------------------
    if (action === 'devicePoll') {
      const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode.trim() : '';
      if (deviceCode.length === 0) {
        return NextResponse.json(
          { error: 'missing_device_code', message: 'No deviceCode was supplied.' },
          { status: 400 }
        );
      }
      const pending = await loadDeviceRequest(deviceCode);
      if (!pending) {
        return NextResponse.json(
          { error: 'unknown_device_code', message: 'This server did not issue that code.' },
          { status: 404 }
        );
      }
      if (pending.userId !== session.uid) {
        return NextResponse.json(
          { error: 'not_your_device_code', message: 'That code belongs to another account.' },
          { status: 403 }
        );
      }
      if (Date.now() > pending.expiresAt) {
        return NextResponse.json(
          {
            error: 'device_code_expired',
            pending: false,
            message: 'The device code expired. Start the connection again.',
          },
          { status: 410 }
        );
      }
      const result = await pollDeviceCode(req, deviceCode);
      if (!result.done || !result.bundle) {
        return NextResponse.json(
          {
            pending: true,
            retryAfter: result.retryAfter ?? 5,
            verificationUrl: pending.verificationUrl,
            message: result.reason ?? 'Waiting for you to finish signing in.',
          },
          { status: 202 }
        );
      }
      await setCompletedClaim(session.uid, result.bundle);
      return tokenResponse(result.bundle, {
        path: 'device-poll',
        message: result.bundle.channelName
          ? `Connected to the YouTube channel "${result.bundle.channelName}".`
          : 'YouTube authorised.',
      });
    }

    // -------------------------------------------------------------------
    // action: status
    // -------------------------------------------------------------------
    if (action === 'status') {
      const stored = await loadTokens(session.uid);
      const expiresAtMs = stored ? Date.parse(stored.expiresAt) : 0;
      return NextResponse.json(
        {
          authorised: stored !== null,
          channelId: stored?.channelId ?? null,
          channelName: stored?.channelName ?? null,
          scope: stored?.scope ?? null,
          // Deliberately no token, no refresh token, not even a hint that one
          // exists beyond this boolean. The status route is the one a UI is
          // most likely to log or screenshot.
          accessTokenValid: stored !== null && expiresAtMs > Date.now(),
          expiresAt: stored?.expiresAt ?? null,
          message: stored
            ? expiresAtMs > Date.now()
              ? `Authorised for "${stored.channelName ?? 'your channel'}".`
              : `Authorised for "${stored.channelName ?? 'your channel'}", but the access token ` +
                'has expired and will be refreshed before the next upload.'
            : 'Not authorised. VoltraClip will open Google sign-in when you press Connect.',
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------
    // action: disconnect
    // -------------------------------------------------------------------
    if (action === 'disconnect') {
      const result = await revokeGrant(session.uid);
      await clearCompletedClaim(session.uid).catch(() => undefined);
      return NextResponse.json(
        {
          disconnected: true,
          remote: result.remote,
          message:
            'Disconnected. The grant was ' +
            (result.remote === 'revoked at Google'
              ? 'revoked at Google too, so it will ask permission again next time.'
              : `marked dead locally; Google said ${result.remote}.`) +
            ' VoltraClip forgets its in-memory token as soon as you close it.',
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        error: 'unknown_action',
        message:
          `"${action}" is not an action this route knows. Use authoriseUrl, exchange, ` +
          'devicePoll, status or disconnect.',
      },
      { status: 400 }
    );
  } catch (error) {
    if (error instanceof YoutubeConfigError) {
      return configErrorResponse(error);
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      String((error as { code: unknown }).code).includes('x_youtube')
    ) {
      // Reserved for future Google-side transient failures.
      return NextResponse.json(
        {
          error: 'youtube_transient',
          message: describeFetchFailure(error),
        },
        { status: 502 }
      );
    }
    return errorResponse(error, 'YouTube token exchange');
  }
}

// ----------------------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------------------

function looksLikeDeviceCode(code: string): boolean {
  // Google's device user codes are 8 characters from an unambiguous alphabet.
  return /^[A-Z0-9]{8}$/i.test(code) && !code.includes('.');
}

function codeKeyFor(code: string): string {
  // A stable, non-reversible key for the pasted code. This is only ever a
  // Firestore document id, never a secret: the verifier it guards is never
  // derived from it, so a short hash is sufficient and keeping it out of a
  // second import keeps this route's dependencies legible.
  let hash = 0;
  const trimmed = code.trim();
  for (let index = 0; index < trimmed.length; index += 1) {
    hash = (hash * 31 + trimmed.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

async function stashPendingWithState(
  state: string,
  uid: string,
  codeVerifier: string
): Promise<void> {
  const { getAdminDb } = await import('@/lib/firebase-admin');
  await getAdminDb()
    .collection('xakview_youtube_pending')
    .doc(state)
    .set(
      {
        userId: uid,
        codeVerifier,
        createdAt: Date.now(),
        expiresAt: Date.now() + 5 * 60 * 1000,
      },
      { merge: true }
    );
}