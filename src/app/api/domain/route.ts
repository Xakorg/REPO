import { NextResponse } from 'next/server';
import { getAdminAuth } from '@/lib/firebase-admin';

/**
 * Adds or removes a custom domain on the Vercel project.
 *
 * This route drives the real Vercel API with a server-held token, so it is a
 * privileged operation. It was previously unauthenticated, which meant anyone
 * who could reach it could attach arbitrary domains to the project or DELETE
 * the production domain out from under it.
 *
 * The browser holds a Firebase ID token but no `xak_session` cookie in this
 * flow (custom domains are configured from inside the Xakcode IDE), so the
 * ID token in `Authorization: Bearer ...` is what gets verified.
 */
async function requireUser(req: Request): Promise<{ uid: string }> {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    throw Object.assign(new Error('Sign in to manage domains.'), { status: 401 });
  }
  const decoded = await getAdminAuth().verifyIdToken(token);
  return { uid: decoded.uid };
}

/** A plausible DNS name. Rejects anything with scheme, path or whitespace. */
function normaliseDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (!domain) return null;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    return null;
  }
  return domain;
}

export async function POST(req: Request) {
  try {
    await requireUser(req);
    const { domain } = await req.json();
    const name = normaliseDomain(domain);
    if (!name) return NextResponse.json({ error: 'A valid domain is required' }, { status: 400 });

    const response = await fetch(`https://api.vercel.com/v9/projects/${process.env.VERCEL_PROJECT_ID}/domains`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.VERCEL_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name }),
    });

    const data = await response.json();
    
    if (!response.ok) {
      return NextResponse.json({ error: data.error?.message || 'Failed to add domain' }, { status: response.status });
    }

    return NextResponse.json({ success: true, data });
  } catch (error: any) {
    if (error?.code === 'auth/id-token-expired' || error?.code === 'auth/argument-error' || error?.status === 401) {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    await requireUser(req);
    const { searchParams } = new URL(req.url);
    // Validated before it is interpolated into the upstream URL path, so a
    // crafted value cannot climb out of the /domains/{domain} slot.
    const domain = normaliseDomain(searchParams.get('domain'));
    
    if (!domain) return NextResponse.json({ error: 'A valid domain is required' }, { status: 400 });

    const response = await fetch(`https://api.vercel.com/v9/projects/${process.env.VERCEL_PROJECT_ID}/domains/${encodeURIComponent(domain)}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${process.env.VERCEL_API_TOKEN}`
      }
    });

    const data = await response.json();
    
    if (!response.ok) {
      return NextResponse.json({ error: data.error?.message || 'Failed to remove domain' }, { status: response.status });
    }

    return NextResponse.json({ success: true, data });
  } catch (error: any) {
    if (error?.code === 'auth/id-token-expired' || error?.code === 'auth/argument-error' || error?.status === 401) {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
