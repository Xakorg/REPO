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

async function verifyUserToken(req: Request): Promise<string> {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new Error('Missing auth token');
  const idToken = auth.split(' ')[1];
  const decoded = await admin.auth().verifyIdToken(idToken);
  return decoded.uid;
}

// 48 hours in ms.
const REVIEW_WINDOW_MS = 48 * 60 * 60 * 1000;

export async function POST(req: Request) {
  let uid: string;
  try {
    uid = await verifyUserToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 401 });
  }

  const body = await req.json();
  const appName = String(body.appName || '').trim();
  if (!appName) {
    return NextResponse.json({ ok: false, error: 'appName required' }, { status: 400 });
  }

  const db = admin.firestore();
  const now = Date.now();
  const reviewDueAt = new Date(now + REVIEW_WINDOW_MS);

  const doc = {
    developerId: uid,
    developerName: body.developerName || 'Unknown Dev',
    projectId: body.projectId || null,
    appName,
    description: body.description || '',
    version: body.version || '1.0.0',
    compatibility: Array.isArray(body.compatibility) ? body.compatibility : [],
    scanReport: body.scanReport || null,
    status: 'pending_review',
    submittedAt: admin.firestore.FieldValue.serverTimestamp(),
    reviewDueAt: admin.firestore.Timestamp.fromDate(reviewDueAt),
    downloads: 0,
    rating: 0,
    reviews: [],
  };

  const ref = await db.collection('voltra_app_store').add(doc);
  return NextResponse.json({ ok: true, id: ref.id, reviewDueAt: reviewDueAt.toISOString() });
}

// GET: list apps (published only by default; ?status=pending_review for review queue)
export async function GET(req: Request) {
  const url = new URL(req.url);
  const status = url.searchParams.get('status') || 'published';
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200);

  const db = admin.firestore();
  const snap = await db.collection('voltra_app_store')
    .where('status', '==', status)
    .orderBy('submittedAt', 'desc')
    .limit(limit)
    .get();

  const apps = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return NextResponse.json({ ok: true, apps });
}
