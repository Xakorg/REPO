import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifySharePassword } from '@/lib/share-crypto';

/**
 * Best-effort in-memory brute-force brake.
 *
 * This is per-instance only (serverless isolates do not share memory), so treat
 * it as a speed bump rather than a hard limit. A real deployment should pair
 * this with a durable counter (Firestore TTL doc, Upstash, or a WAF rule) —
 * see the note in Xakteir_Everything_You_Need_To_Know.md.
 */
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map<string, { count: number; resetAt: number }>();

function clientKey(req: Request, shareId: string) {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';
  return `${shareId}:${ip}`;
}

function tooManyAttempts(key: string) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 0, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_ATTEMPTS;
}

function shape(data: Record<string, any>) {
  return {
    fileName: data.fileName ?? 'Untitled',
    fileType: data.fileType ?? 'application/octet-stream',
    fileSize: data.fileSize ?? null,
  };
}

async function loadShare(shareId: string) {
  const snap = await getAdminDb().collection('public_shares').doc(shareId).get();
  if (!snap.exists) return null;
  const data = snap.data() as Record<string, any>;
  if (data.revoked) return { revoked: true as const, data };
  return { revoked: false as const, data };
}

export async function GET(req: Request, ctx: { params: Promise<{ shareId: string }> }) {
  try {
    const { shareId } = await ctx.params;
    if (!/^[a-f0-9]{24}$/i.test(shareId)) {
      return NextResponse.json({ error: 'Invalid share id' }, { status: 400 });
    }

    const share = await loadShare(shareId);
    if (!share) return NextResponse.json({ error: 'This link does not exist' }, { status: 404 });
    if (share.revoked) {
      return NextResponse.json({ error: 'This link has been revoked' }, { status: 410 });
    }

    const expired =
      typeof share.data.expiresAtMs === 'number' && share.data.expiresAtMs <= Date.now();

    const base = {
      ...shape(share.data),
      passwordProtected: Boolean(share.data.passwordProtected),
      expired,
      expiresAt: share.data.expiresAt ?? null,
    };

    // Unprotected links can expose the blob immediately; protected ones must
    // go through the password check below.
    if (!base.passwordProtected && !expired) {
      return NextResponse.json({ ...base, authorized: true, url: share.data.fileUrl });
    }
    if (expired) {
      return NextResponse.json({ error: 'This link has expired' }, { status: 410 });
    }
    return NextResponse.json({ ...base, authorized: false });
  } catch (error) {
    console.error('Share resolve error:', error);
    return NextResponse.json({ error: 'Could not load share' }, { status: 500 });
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ shareId: string }> }) {
  try {
    const { shareId } = await ctx.params;
    if (!/^[a-f0-9]{24}$/i.test(shareId)) {
      return NextResponse.json({ error: 'Invalid share id' }, { status: 400 });
    }

    const key = clientKey(req, shareId);
    if (tooManyAttempts(key)) {
      return NextResponse.json(
        { error: 'Too many attempts. Try again in a few minutes.' },
        { status: 429 },
      );
    }

    const share = await loadShare(shareId);
    if (!share) return NextResponse.json({ error: 'This link does not exist' }, { status: 404 });
    if (share.revoked) {
      return NextResponse.json({ error: 'This link has been revoked' }, { status: 410 });
    }

    const data = share.data;
    if (typeof data.expiresAtMs === 'number' && data.expiresAtMs <= Date.now()) {
      return NextResponse.json({ error: 'This link has expired' }, { status: 410 });
    }

    if (!data.passwordProtected) {
      return NextResponse.json({ ...shape(data), authorized: true, url: data.fileUrl });
    }

    const { password } = await req.json();
    if (typeof password !== 'string' || !password) {
      return NextResponse.json({ error: 'Password required' }, { status: 400 });
    }

    const ok = await verifySharePassword(password, data.passwordHash ?? '');
    if (!ok) {
      return NextResponse.json({ error: 'Incorrect password' }, { status: 401 });
    }

    // Clear the attempt counter on success so a legitimate user who fat-fingered
    // their password is not left throttled.
    attempts.delete(key);

    return NextResponse.json({ ...shape(data), authorized: true, url: data.fileUrl });
  } catch (error) {
    console.error('Share unlock error:', error);
    return NextResponse.json({ error: 'Could not unlock share' }, { status: 500 });
  }
}
