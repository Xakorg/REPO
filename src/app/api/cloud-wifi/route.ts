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

// GET: list mesh nodes (public-ish; authed users only)
export async function GET(req: Request) {
  try {
    await verifyUserToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 401 });
  }
  const db = admin.firestore();
  const snap = await db.collection('xakteir_wifi_nodes')
    .orderBy('lastSeen', 'desc')
    .limit(200)
    .get();
  const nodes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return NextResponse.json({ ok: true, nodes });
}

// POST: register / heartbeat a node
export async function POST(req: Request) {
  let uid: string;
  try {
    uid = await verifyUserToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 401 });
  }
  const body = await req.json();
  const nodeId = String(body.nodeId || '').trim();
  if (!nodeId) {
    return NextResponse.json({ ok: false, error: 'nodeId required' }, { status: 400 });
  }
  const db = admin.firestore();
  const ref = db.collection('xakteir_wifi_nodes').doc(nodeId);
  await ref.set({
    nodeId,
    ownerId: uid,
    ownerName: body.ownerName || 'anonymous',
    ssid: body.ssid || 'Xakteir WiFi',
    latitude: typeof body.latitude === 'number' ? body.latitude : null,
    longitude: typeof body.longitude === 'number' ? body.longitude : null,
    bandwidthMbps: Number(body.bandwidthMbps || 0),
    lastSeen: admin.firestore.FieldValue.serverTimestamp(),
    kicked: false,
  }, { merge: true });
  return NextResponse.json({ ok: true, nodeId });
}

// DELETE: kick a node (admin only)
export async function DELETE(req: Request) {
  try {
    await verifyAdminToken(req);
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message || 'auth' }, { status: 403 });
  }
  const url = new URL(req.url);
  const nodeId = url.searchParams.get('nodeId');
  if (!nodeId) {
    return NextResponse.json({ ok: false, error: 'nodeId required' }, { status: 400 });
  }
  const db = admin.firestore();
  await db.collection('xakteir_wifi_nodes').doc(nodeId).update({ kicked: true });
  return NextResponse.json({ ok: true, nodeId });
}
