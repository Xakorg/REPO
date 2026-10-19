import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Called from the browser (/desktop/link) by a signed-in user to approve a
 * pending desktop sign-in request.
 */
export async function POST(req: Request) {
  try {
    const { code, idToken } = await req.json();

    if (!code || !idToken) {
      return NextResponse.json({ error: 'Missing code or idToken.' }, { status: 400 });
    }

    const decoded = await getAdminAuth().verifyIdToken(idToken);
    const db = getAdminDb();
    const ref = db.collection('desktop_auth_codes').doc(code);
    const snap = await ref.get();

    if (!snap.exists) {
      return NextResponse.json({ error: 'Invalid or expired code.' }, { status: 404 });
    }

    const data = snap.data() || {};
    if (data.expiresAt && Date.now() > data.expiresAt) {
      await ref.delete();
      return NextResponse.json({ error: 'This request has expired.' }, { status: 410 });
    }

    await ref.update({
      status: 'approved',
      uid: decoded.uid,
      approvedAt: Date.now(),
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('desktop device approve error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
