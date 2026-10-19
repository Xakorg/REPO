import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { hashSharePassword } from '@/lib/share-crypto';

const EXPIRY_MS: Record<string, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function newShareId() {
  // URL-safe, unguessable (96 bits of entropy)
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function POST(req: Request) {
  try {
    // --- Auth: the caller must be the owner of the file being shared ---
    const cookieHeader = req.headers.get('cookie');
    const match = cookieHeader?.match(/(?:^|;\s*)xak_session=([^;]*)/);
    if (!match) {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
    }

    const uid = (await getAdminAuth().verifySessionCookie(match[1], true)).uid;

    const body = await req.json();
    const fileId: unknown = body?.fileId;
    const passwordProtected: boolean = Boolean(body?.passwordProtected);
    const password: string = typeof body?.password === 'string' ? body.password : '';
    const expiryDuration: string = typeof body?.expiryDuration === 'string' ? body.expiryDuration : '';

    if (typeof fileId !== 'string' || !fileId) {
      return NextResponse.json({ error: 'fileId is required' }, { status: 400 });
    }
    if (passwordProtected && password.length < 4) {
      return NextResponse.json(
        { error: 'Password must be at least 4 characters' },
        { status: 400 },
      );
    }
    if (expiryDuration && !EXPIRY_MS[expiryDuration]) {
      return NextResponse.json({ error: 'Invalid expiry duration' }, { status: 400 });
    }

    const db = getAdminDb();
    const fileRef = db.collection('users').doc(uid).collection('drive_files').doc(fileId);
    const fileSnap = await fileRef.get();

    if (!fileSnap.exists) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const file = fileSnap.data() ?? {};
    if (file.isFolder) {
      return NextResponse.json({ error: 'Folders cannot be shared' }, { status: 400 });
    }
    if (!file.url) {
      return NextResponse.json({ error: 'File has no stored blob yet' }, { status: 409 });
    }
    if (file.isTrashed) {
      return NextResponse.json({ error: 'File is in the trash' }, { status: 409 });
    }

    const shareId = newShareId();
    const expiresAt = expiryDuration
      ? new Date(Date.now() + EXPIRY_MS[expiryDuration])
      : null;

    const batch = db.batch();

    // The public record. Written with the Admin SDK so it does not need any
    // client-reachable Firestore rule, and so the password hash never leaves
    // the server.
    batch.set(db.collection('public_shares').doc(shareId), {
      shareId,
      ownerUid: uid,
      fileId,
      fileName: file.name ?? 'Untitled',
      fileType: file.type ?? 'application/octet-stream',
      fileSize: file.size ?? null,
      fileUrl: file.url,
      passwordProtected,
      passwordHash: passwordProtected ? await hashSharePassword(password) : null,
      expiresAt: expiresAt ? FieldValue.serverTimestamp() : null,
      expiresAtMs: expiresAt ? expiresAt.getTime() : null,
      createdAt: FieldValue.serverTimestamp(),
      revoked: false,
    });

    // Keep an index of what this file shares, so the UI can show "Shared" state
    // and so the owner can revoke.
    batch.set(
      db.collection('users').doc(uid).collection('shared_links').doc(shareId),
      {
        shareId,
        fileId,
        fileName: file.name ?? 'Untitled',
        passwordProtected,
        expiresAtMs: expiresAt ? expiresAt.getTime() : null,
        createdAt: FieldValue.serverTimestamp(),
      },
    );

    // Mark the file itself so Drive can show a "Shared" badge.
    batch.set(
      fileRef,
      { shareId, sharedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );

    await batch.commit();

    return NextResponse.json({
      shareId,
      url: `${process.env.NEXT_PUBLIC_APP_URL ?? new URL(req.url).origin}/share/${shareId}`,
      passwordProtected,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
    });
  } catch (error: any) {
    if (error?.code === 'auth/session-cookie-expired' || error?.code === 'auth/argument-error') {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }
    console.error('Share create error:', error);
    return NextResponse.json({ error: 'Could not create share link' }, { status: 500 });
  }
}
