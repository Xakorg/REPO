import { NextResponse } from 'next/server';
import { randomInt } from 'crypto';
import { getAdminDb } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Unambiguous alphabet (no 0/O/1/I/L) so codes are easy to read aloud.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateCode(length = 6) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/**
 * Starts a desktop (device-code style) sign-in. The desktop app keeps `code`
 * and opens `verificationUrl` in the user's default browser. After the user
 * approves there, the app polls /api/desktop/device/poll for a custom token.
 */
export async function POST(req: Request) {
  try {
    const db = getAdminDb();
    const now = Date.now();
    const expiresIn = 10 * 60; // seconds
    const expiresAt = now + expiresIn * 1000;

    // Retry on the (very unlikely) chance of a collision.
    let code = generateCode();
    for (let i = 0; i < 5; i += 1) {
      const existing = await db.collection('desktop_auth_codes').doc(code).get();
      if (!existing.exists) break;
      code = generateCode();
    }

    await db.collection('desktop_auth_codes').doc(code).set({
      status: 'pending',
      createdAt: now,
      expiresAt,
    });

    const origin = new URL(req.url).origin;
    return NextResponse.json({
      code,
      expiresIn,
      verificationUrl: `${origin}/desktop/link?code=${encodeURIComponent(code)}`,
    });
  } catch (error: any) {
    console.error('desktop device start error:', error);
    return NextResponse.json(
      { error: 'Sign-in is unavailable right now. Please try again later.' },
      { status: 500 },
    );
  }
}
