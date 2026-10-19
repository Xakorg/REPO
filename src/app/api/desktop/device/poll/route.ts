import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Polled by the desktop app while waiting for the browser approval.
 * Returns { status: 'pending' } or { status: 'approved', customToken }.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get('code');

  if (!code) {
    return NextResponse.json({ status: 'invalid' }, { status: 400 });
  }

  try {
    const db = getAdminDb();
    const ref = db.collection('desktop_auth_codes').doc(code);
    const snap = await ref.get();

    if (!snap.exists) {
      return NextResponse.json({ status: 'invalid' });
    }

    const data = snap.data() || {};

    if (data.expiresAt && Date.now() > data.expiresAt) {
      await ref.delete();
      return NextResponse.json({ status: 'expired' });
    }

    if (data.status === 'approved' && data.uid) {
      const customToken = await getAdminAuth().createCustomToken(data.uid);
      // Single use only.
      await ref.delete();
      return NextResponse.json({ status: 'approved', customToken });
    }

    return NextResponse.json({ status: data.status || 'pending' });
  } catch (error: any) {
    console.error('desktop device poll error:', error);
    return NextResponse.json({ status: 'error', error: error.message }, { status: 500 });
  }
}
