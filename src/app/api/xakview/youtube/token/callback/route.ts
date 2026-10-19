import { NextResponse } from 'next/server';

import {
  exchangeForTokens,
  setCompletedClaim,
  stashVerifierForCode,
  YoutubeConfigError,
} from '../../../_shared/youtubeOAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * ============================================================================
 * GET /api/xakview/youtube/token/callback
 * ============================================================================
 *
 * Google's redirect target for the PKCE flow.
 *
 * This is a browser navigation, not an API call from the desktop app, so it
 * cannot hand the tokens to Qt directly. It does the full exchange itself (it
 * has the verifier, stored against `state`) and then does three useful things:
 *
 *   1. Saves the tokens, exactly as the exchange route would have.
 *   2. Parks them in a short-lived claim keyed by uid, so the desktop's own
 *      `exchange` call can pick them up even though it never saw the code.
 *   3. Stashes the verifier against the code too, so a user who would rather
 *      copy the code out of the address bar and paste it into VoltraClip can do
 *      that instead and get a genuine PKCE exchange rather than a dead end.
 *
 * It then renders a small page that says plainly what happened and what to do
 * next, and includes the authorisation code in plain text for the copy-paste
 * route. That is a deliberate concession to how OAuth in a desktop app actually
 * goes: if the app failed to open, the user should still be able to finish.
 *
 * Failure modes are rendered, never returned as JSON. A person clicked a link
 * and is looking at a browser; an HTTP 400 with a JSON body is the worst
 * possible thing to show them.
 */

type RouteContext = {
  params: Promise<Record<string, string>>;
};

function page(
  title: string,
  heading: string,
  lines: string[],
  accent: string,
  snippet?: string
): Response {
  const items = lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n      ');
  const snippetBlock = snippet
    ? `\n      <p class="label">Redirect URI to register</p>\n      <code>${escapeHtml(snippet)}</code>`
    : '';
  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
        background: radial-gradient(120% 90% at 50% 0%, #1b1436 0%, #0b0d16 55%, #07080f 100%);
        color: #e8eaf2;
        padding: 32px;
      }
      main {
        width: min(560px, 100%);
        background: rgba(18, 20, 34, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.10);
        border-left: 4px solid ${accent};
        border-radius: 22px;
        padding: 36px 38px;
        box-shadow: 0 30px 70px rgba(0, 0, 0, 0.55);
      }
      h1 { margin: 0 0 14px; font-size: 26px; letter-spacing: -0.02em; }
      p { margin: 0 0 16px; line-height: 1.55; color: #b9bed3; font-size: 15px; }
      ul { margin: 0; padding-left: 20px; line-height: 1.7; color: #b9bed3; font-size: 15px; }
      code {
        display: block;
        margin: 4px 0 0;
        padding: 12px 14px;
        background: rgba(0, 0, 0, 0.55);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 10px;
        color: #ffd54a;
        font-family: ui-monospace, "Cascadia Mono", "SF Mono", Menlo, monospace;
        font-size: 13px;
        word-break: break-all;
        user-select: all;
      }
      .muted { font-size: 13px; color: #7f859e; margin-top: 22px; }
      .label {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: #7f859e;
        margin: 6px 0 8px;
      }
      .badge {
        display: inline-block;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: ${accent};
        background: ${accent}1a;
        border: 1px solid ${accent}55;
        padding: 5px 11px;
        border-radius: 999px;
        margin-bottom: 16px;
      }
    </style>
  </head>
  <body>
    <main>
      <div class="badge">${escapeHtml(title)}</div>
      <h1>${escapeHtml(heading)}</h1>${snippetBlock}
      ${lines.length > 0 ? `<ul>\n      ${items}\n    </ul>` : ''}
      <p class="muted">
        This page is served by VoltraMax at
        <code style="display:inline; padding:2px 6px; margin:0; user-select:auto">/api/xakview/youtube/token/callback</code>.
        You can close this tab and return to VoltraClip.
      </p>
    </main>
  </body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // The page contains an authorisation code; it must not be cached anywhere.
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function GET(req: Request, _context: RouteContext) {
  const url = new URL(req.url);
  const params = url.searchParams;

  // ---- opened directly, with no OAuth parameters at all -----------------
  // This happens more often than you would think: someone bookmarks the
  // callback, a security scanner follows it, or a user pastes the base URL
  // while looking for "where do I put the redirect URI in Google Cloud
  // Console". Returning an empty page or a bare 404 wastes that moment. This
  // renders the one thing those people are actually looking for, plus an honest
  // explanation of what this route is for.
  const hasOAuthParameters =
    params.has('code') || params.has('state') || params.has('error') || params.has('scope');

  if (!hasOAuthParameters) {
    const redirectUri = url.origin + '/api/xakview/youtube/token/callback';
    const configMissing = !(process.env.YOUTUBE_CLIENT_ID ?? '').trim();

    return page(
      'YouTube authorisation callback',
      'This is where Google sends you back after signing in.',
      [
        'You do not need to open it yourself: press Connect in VoltraClip and it will open ' +
          'the consent screen, which then redirects here.',
        'Your OAuth client in Google Cloud Console must list this as an authorised redirect URI.',
        configMissing
          ? 'YOUTUBE_CLIENT_ID is not set on this server yet, so a sign-in started now would ' +
            'fail at the consent screen. Set it, then press Connect.'
          : 'This server has a client id configured, so a sign-in started from VoltraClip can ' +
            'complete.',
        'The scope requested is youtube.upload only. This callback cannot read, delete or ' +
          'manage any of your other videos.',
        'If your sign-in tab is sitting on an error page, the usual cause is a redirect URI ' +
          'that does not match the one registered in Google Cloud Console character for ' +
          'character, including https vs http.',
      ],
      configMissing ? '#f59e0b' : '#3b82f6',
      redirectUri
    );
  }

  const oauthError = params.get('error');
  const oauthErrorDescription = params.get('error_description');
  if (oauthError) {
    return page(
      'Sign-in not completed',
      oauthError === 'access_denied'
        ? 'You declined the sign-in.'
        : 'Google did not complete the sign-in.',
      [
        `Google said: ${oauthErrorDescription || oauthError}.`,
        'VoltraClip has not been given any permission and nothing was uploaded.',
        'If you meant to approve it, press Connect in VoltraClip and allow the request this time.',
      ],
      '#ef4444'
    );
  }

  const code = params.get('code') ?? '';
  const state = params.get('state') ?? '';

  if (code.length === 0 || state.length === 0) {
    return page(
      'Incomplete sign-in',
      'The redirect was missing its code or state.',
      [
        `Code present: ${code.length > 0 ? 'yes' : 'no'}. State present: ${state.length > 0 ? 'yes' : 'no'}.`,
        'This usually means a bookmark or a prefetch opened the URL without the query string.',
        'Press Connect in VoltraClip to start the authorisation again.',
      ],
      '#f59e0b'
    );
  }

  // Resolve the pending record. This IS the authorisation check for this
  // request: the state was generated when a signed-in user asked for it, and it
  // carries the code verifier that only this server ever held. The browser
  // arriving here proves nothing on its own; arriving here with the right state
  // does.
  const { getAdminDb } = await import('@/lib/firebase-admin');
  const stateDoc = await getAdminDb()
    .collection('xakview_youtube_pending')
    .doc(state)
    .get();

  if (!stateDoc.exists) {
    return page(
      'Expired sign-in',
      'That authorisation request is no longer pending.',
      [
        'Pending authorisations expire after 15 minutes, and they are also cleared the first',
        'time they are used, so this can happen if you pressed Connect twice.',
        'Press Connect in VoltraClip again for a fresh request.',
      ],
      '#f59e0b'
    );
  }

  const pending = stateDoc.data() as {
    userId?: string;
    codeVerifier?: string;
    returnUrl?: string | null;
    expiresAt?: number;
  };

  if (typeof pending.userId !== 'string' || typeof pending.codeVerifier !== 'string') {
    return page(
      'Unusable sign-in',
      'The pending authorisation record was malformed.',
      ['The request was refused; no token was issued.', 'Press Connect in VoltraClip again.'],
      '#f59e0b'
    );
  }

  if (typeof pending.expiresAt === 'number' && Date.now() > pending.expiresAt) {
    await stateDoc.ref.delete().catch(() => undefined);
    return page(
      'Expired sign-in',
      'The authorisation request expired before it was completed.',
      ['Pending authorisations live for 15 minutes.', 'Press Connect in VoltraClip to start again.'],
      '#f59e0b'
    );
  }

  const uid = pending.userId;

  try {
    // Clear the pending record first: OAuth codes are single-use, and removing
    // the verifier closes a replay window immediately rather than after the
    // exchange settles.
    await stateDoc.ref.delete().catch(() => undefined);

    // Keep a copy for the manual paste-back path before it goes away.
    await stashVerifierForCode(code, pending.codeVerifier, uid, pending.returnUrl ?? null);

    const bundle = await exchangeForTokens(req, { code, state, uid });

    // Park the finished tokens so the desktop's own exchange call can claim
    // them. This is what closes the loop when the browser and the app are
    // different processes: the app never sees the code, only the claim.
    await setCompletedClaim(uid, bundle);

    const channelLine = bundle.channelName
      ? `Connected as the YouTube channel "${bundle.channelName}".`
      : 'Connected. Google did not return a channel name, so VoltraClip will publish to ' +
        'whichever channel this account owns.';

    return page(
      'YouTube connected',
      'You can close this tab and go back to VoltraClip.',
      [
        channelLine,
        `The access token expires at ${new Date(bundle.expiresAt).toLocaleString()}; ` +
          'VoltraClip refreshes it on its own.',
        bundle.refreshToken
          ? 'A refresh token was issued, so you will not be asked to sign in again for this account.'
          : 'Google issued no refresh token, so this session ends when VoltraClip closes.',
        'Nothing has been published yet. Pick a recording and press Publish.',
      ],
      '#10b981'
    );
  } catch (error) {
    const message =
      error instanceof YoutubeConfigError
        ? error.message
        : `The token exchange failed: ${error instanceof Error ? error.message : String(error)}`;

    return page(
      'Sign-in failed',
      'Google did not accept the authorisation.',
      [
        message,
        'The most common cause is a redirect URI that does not match the one registered in',
        'Google Cloud Console. Compare it exactly, including https vs http.',
        'Press Connect in VoltraClip once it is fixed.',
      ],
      '#ef4444',
      url.origin + '/api/xakview/youtube/token/callback'
    );
  }
}

/**
 * POST on the callback is what a browser would do if someone opened the link
 * with a form. Answer honestly rather than 404-ing, because the user's mental
 * model is "this is where sign-in comes back to".
 */
export async function POST() {
  return NextResponse.json(
    {
      error: 'wrong_method',
      message:
        'The authorisation callback must be a GET navigation from Google. VoltraClip will ' +
        'open it automatically when you press Connect.',
    },
    { status: 405, headers: { Allow: 'GET' } }
  );
}