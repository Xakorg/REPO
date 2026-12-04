import { NextResponse } from 'next/server';
import admin from 'firebase-admin';

const SUPER_ADMIN_EMAILS = ['admin@xakteir.com', 'admin2@xakteir.com'];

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

async function verifyAdminToken(req: Request) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new Error('Missing auth token');
  const idToken = auth.split(' ')[1];
  const decoded = await admin.auth().verifyIdToken(idToken);
  const uid = decoded.uid;
  if (decoded.email && SUPER_ADMIN_EMAILS.includes(decoded.email.toLowerCase())) return uid;
  const adminDoc = await admin.firestore().doc(`admins/${uid}`).get();
  if (!adminDoc.exists) throw new Error('Not an admin');
  return uid;
}

// Admin review actions on a submitted app:
//   { id, action: "approve" | "reject", reason? }
export async function POST(req: Request) {
  try {
    await verifyAdminToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 403 });
  }

  const body = await req.json();
  const id = String(body.id || '');
  const action = String(body.action || '');
  if (!id || !['approve', 'reject'].includes(action)) {
    return NextResponse.json({ ok: false, error: 'id and action (approve|reject) required' }, { status: 400 });
  }

  const db = admin.firestore();
  const ref = db.collection('voltra_app_store').doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ ok: false, error: 'app not found' }, { status: 404 });
  }

  const now = admin.firestore.FieldValue.serverTimestamp();
  if (action === 'approve') {
    await ref.update({
      status: 'published',
      reviewedAt: now,
      reviewDecision: 'approved',
    });
  } else {
    await ref.update({
      status: 'rejected',
      reviewedAt: now,
      reviewDecision: 'rejected',
      rejectionReason: body.reason || 'did not meet store guidelines',
    });
  }

  return NextResponse.json({ ok: true, id, action });
}
