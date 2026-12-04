import { NextResponse } from 'next/server';
import admin from 'firebase-admin';

function initAdmin() {
  if (admin.apps && admin.apps.length) return;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const key = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      admin.initializeApp({ credential: admin.credential.cert(key) });
      return;
    } catch (err) {
      console.error('Error parsing FIREBASE_SERVICE_ACCOUNT_KEY:', err);
    }
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    admin.initializeApp();
    return;
  }
  console.error('No service account credentials found on server.');
}

initAdmin();

async function verifyUserToken(req: Request): Promise<string> {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new Error('Missing auth token');
  const idToken = auth.split(' ')[1];
  const decoded = await admin.auth().verifyIdToken(idToken);
  return decoded.uid;
}

// POST { sessionId, sdp?, ice?, role: 'offer'|'answer'|'ice' }
// Stores a signaling payload under volt_drop_sessions/{sessionId}.
// Real WebRTC negotiation happens client-side; this route is the
// signaling broker so two browsers can find each other without a
// third-party STUN/TURN server beyond the public ones the browser uses.
export async function POST(req: Request) {
  let uid: string;
  try {
    uid = await verifyUserToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 401 });
  }
  const body = await req.json();
  const sessionId = String(body.sessionId || '').trim();
  if (!sessionId) {
    return NextResponse.json({ ok: false, error: 'sessionId required' }, { status: 400 });
  }
  const db = admin.firestore();
  const ref = db.collection('volt_drop_sessions').doc(sessionId);
  const snap = await ref.get();
  const existing = snap.exists ? snap.data() : {};
  const role = String(body.role || '');
  const update: any = { updatedAt: admin.firestore.FieldValue.serverTimestamp(), participants: admin.firestore.FieldValue.arrayUnion(uid) };
  if (role === 'offer' && body.sdp) update.offer = { sdp: body.sdp, from: uid };
  if (role === 'answer' && body.sdp) update.answer = { sdp: body.sdp, from: uid };
  if (role === 'ice' && body.candidate) {
    const key = uid === existing?.offer?.from ? 'offerIce' : 'answerIce';
    update[key] = admin.firestore.FieldValue.arrayUnion(body.candidate);
  }
  await ref.set({ ...existing, ...update }, { merge: true });
  const fresh = await ref.get();
  return NextResponse.json({ ok: true, session: fresh.data() });
}

export async function GET(req: Request) {
  try {
    await verifyUserToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 401 });
  }
  const url = new URL(req.url);
  const sessionId = url.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ ok: false, error: 'sessionId required' }, { status: 400 });
  }
  const db = admin.firestore();
  const snap = await db.collection('volt_drop_sessions').doc(sessionId).get();
  if (!snap.exists) {
    return NextResponse.json({ ok: true, session: null });
  }
  return NextResponse.json({ ok: true, session: snap.data() });
}
