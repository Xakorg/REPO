import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { autoTagFiles } from '@/ai/flows/auto-tag-flow';

/** Stable colour per category so the Drive UI can render badges consistently. */
const CATEGORY_COLORS: Record<string, string> = {
  Work: '#3b82f6',
  Personal: '#ec4899',
  Code: '#10b981',
  Media: '#8b5cf6',
  Documents: '#6366f1',
  Finance: '#f59e0b',
  Health: '#ef4444',
  Education: '#06b6d4',
  Travel: '#14b8a6',
  Software: '#a855f7',
  Archive: '#6b7280',
  Other: '#71717a',
};

/** One request handles at most this many files, to bound prompt size + cost. */
const MAX_FILES = 200;

export async function POST(req: Request) {
  try {
    const cookieHeader = req.headers.get('cookie');
    const match = cookieHeader?.match(/(?:^|;\s*)xak_session=([^;]*)/);
    if (!match) {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
    }

    let uid: string;
    try {
      uid = (await getAdminAuth().verifySessionCookie(match[1], true)).uid;
    } catch {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }

    const body = await req.json();
    const fileIds: unknown = body?.fileIds;

    if (!Array.isArray(fileIds) || fileIds.length === 0) {
      return NextResponse.json({ error: 'fileIds must be a non-empty array' }, { status: 400 });
    }
    if (fileIds.some((id: unknown) => typeof id !== 'string' || !id)) {
      return NextResponse.json({ error: 'fileIds must contain strings' }, { status: 400 });
    }
    if (fileIds.length > MAX_FILES) {
      return NextResponse.json(
        { error: `Too many files. Categorise at most ${MAX_FILES} at a time.` },
        { status: 400 },
      );
    }

    // Load the real metadata from the caller's own collection — never trust
    // names supplied by the client.
    const db = getAdminDb();
    const filesRef = db.collection('users').doc(uid).collection('drive_files');
    const snaps = await db.getAll(
      ...fileIds.map((id) => filesRef.doc(id as string)),
    );

    const files = snaps
      .filter((s) => s.exists)
      .map((s) => {
        const d = s.data()!;
        return { id: s.id, name: d.name ?? 'Untitled', type: d.type, size: d.size };
      });

    if (files.length === 0) {
      return NextResponse.json({ error: 'No matching files found' }, { status: 404 });
    }

    const { results } = await autoTagFiles({ files });

    const byId = new Map(results.map((r) => [r.id, r]));
    const analyzedAt = new Date().toISOString();

    const batch = db.batch();
    let written = 0;

    for (const snap of snaps) {
      if (!snap.exists) continue;
      const result = byId.get(snap.id);
      if (!result) continue;

      const color = CATEGORY_COLORS[result.category] ?? CATEGORY_COLORS.Other;
      batch.set(
        snap.ref,
        {
          aiCategory: result.category,
          aiCategoryColor: color,
          aiTags: result.tags,
          analyzedAt,
        },
        { merge: true },
      );
      written++;
    }

    if (written > 0) await batch.commit();

    return NextResponse.json({
      analyzed: files.length,
      tagged: written,
      analyzedAt,
      results: results.map((r) => ({
        ...r,
        color: CATEGORY_COLORS[r.category] ?? CATEGORY_COLORS.Other,
      })),
    });
  } catch (error: any) {
    if (error?.code?.startsWith('auth/')) {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }
    console.error('Drive auto-tag error:', error);
    return NextResponse.json(
      { error: 'The tagging model is unavailable right now' },
      { status: 502 },
    );
  }
}
