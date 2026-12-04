import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';

/**
 * Starts the Discord OAuth dance.
 *
 * GET  /api/auth/discord?state=<nonce>   redirect to Discord
 * POST /api/auth/discord { idToken }     mint a one-time linking nonce
 *
 * WHY `state` IS A NONCE, NOT A UID
 * ---------------------------------
 * The callback must learn which Xakteir account a Discord identity is being
 * linked to, and it cannot learn that from the request: the browser arrives
 * back from Discord with nothing but `code` and `state`. Passing the raw uid
 * as `state` would let anyone start the flow with a victim's uid, approve it
 * with THEIR OWN Discord account, and have the callback link that Discord
 * identity to the victim — a full account takeover with no victim
 * interaction.
 *
 * So the uid never travels through the browser. The signed-in client POSTs its
 * Firebase ID token here, the server verifies it, and mints a random one-time
 * nonce stored under `discord_link_states/{nonce}` with a short expiry. Only
 * that nonce goes out as `state`, and the callback trades it for the uid and
 * deletes it, so it cannot be replayed.
 *
 * `state=none` remains valid: it means "sign in", not "link", and carries no
 * account-binding decision.
 */
const NONCE_TTL_MS = 10 * 60 * 1000;

export async function POST(request: Request) {
  try {
    let idToken: unknown;
    try {
      ({ idToken } = await request.json());
    } catch {
      idToken = null;
    }
    if (typeof idToken !== 'string' || !idToken) {
      return NextResponse.json({ error: 'Missing idToken' }, { status: 400 });
    }

    let uid: string;
    try {
      ({ uid } = await getAdminAuth().verifyIdToken(idToken));
    } catch {
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    }

    // 32 bytes from a CSPRNG, base64url encoded. Unguessable and short-lived.
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    const nonce = btoa(String.fromCharCode(...raw))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const now = Date.now();
    await getAdminDb().collection('discord_link_states').doc(nonce).set({
      uid,
      createdAt: now,
      expiresAt: now + NONCE_TTL_MS,
    });

    return NextResponse.json({ state: nonce });
  } catch (error: any) {
    console.error('Discord link nonce error:', error);
    return NextResponse.json({ error: 'Could not start the Discord link' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const discordClientId = process.env.DISCORD_CLIENT_ID;
  if (!discordClientId) {
    return NextResponse.json({ error: 'Discord Client ID not configured.' }, { status: 500 });
  }

  // `state` is the one-time nonce minted by POST above (or 'none' for a plain
  // sign-in). It is never a uid — see the comment on POST.
  const { searchParams } = new URL(request.url);
  const state = searchParams.get('state') || 'none';
  const redirectUri = encodeURIComponent(`${process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:9002'}/api/auth/discord/callback`);

  const discordUrl = `https://discord.com/api/oauth2/authorize?client_id=${discordClientId}&redirect_uri=${redirectUri}&response_type=code&scope=identify%20email&state=${encodeURIComponent(state)}`;

  return NextResponse.redirect(discordUrl);
}
