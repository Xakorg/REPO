import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';

// The key must come from the environment. A dummy literal here only deferred the
// failure; it is now explicit so a misconfigured deploy fails loudly in logs.
const RESEND_KEY = process.env.RESEND_API_KEY || '';
const resend = RESEND_KEY ? new Resend(RESEND_KEY) : null;

/**
 * Sends one email through Resend.
 *
 * THIS ROUTE WAS UNAUTHENTICATED. It read `uid`, `senderAddress` and
 * `senderDomain` straight from the request body, so anyone who could reach it
 * could send mail as ANY @mail.xakteir.com address, or write into any
 * `dev_accounts/{uid}/` outbox. That is an open relay with a spoofing feature.
 *
 * Now the caller must present a Firebase ID token (the web client already sent
 * one in `Authorization: Bearer ...` — the server simply never looked at it),
 * and the claimed sender must actually belong to that verified uid. The uid
 * used for the developer-domain path is taken from the token, never the body.
 */
async function requireUser(req: Request): Promise<{ uid: string }> {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    throw Object.assign(new Error('Sign in to send mail.'), { status: 401 });
  }
  const decoded = await getAdminAuth().verifyIdToken(token);
  return { uid: decoded.uid };
}

/** True when `address` is one this user is allowed to send as. */
function senderBelongsToUser(address: string, uid: string, userData: Record<string, any> | undefined): boolean {
  const local = address.toLowerCase();
  const username = typeof userData?.username === 'string' ? userData.username.toLowerCase() : '';
  const displayName = typeof userData?.displayName === 'string'
    ? userData.displayName.toLowerCase().replace(/\s+/g, '')
    : '';
  const allowedLocals = [uid, username, displayName].filter(Boolean) as string[];
  return allowedLocals.some((candidate) => local === `${candidate}@mail.xakteir.com`);
}

export async function POST(req: Request) {
  try {
    const { uid: verifiedUid } = await requireUser(req);
    const { uid, to, subject, body, senderName, senderDomain, senderAddress } = await req.json();

    if (!to || !subject || !body) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }
    if (!resend) {
      console.error('[email/send] RESEND_API_KEY is not set; refusing to send.');
      return NextResponse.json({ error: 'Outbound mail is not configured on this server.' }, { status: 503 });
    }

    const db = getAdminDb();
    
    let finalSenderEmail = '';
    let finalReplyTo = '';

    if (senderDomain && uid) {
      // The dev-domain path reads and writes ONLY the verified caller's account.
      // A body-supplied `uid` belonging to someone else is ignored.
      const devUid = verifiedUid;
      const domainsSnapshot = await db.collection(`dev_accounts/${devUid}/email_domains`)
        .where("domain", "==", senderDomain)
        .where("status", "==", "Verified")
        .get();
        
      if (domainsSnapshot.empty) {
        return NextResponse.json({ error: `Domain ${senderDomain} is not verified in your account.` }, { status: 403 });
      }

      finalSenderEmail = `${senderName || 'Xakteir Dev'} <noreply@mail.xakteir.com>`;
      finalReplyTo = `reply@${senderDomain}`;
      
      // Log to outbox for dev accounts
      await db.collection(`dev_accounts/${devUid}/emails_outbox`).add({
        to,
        subject,
        body,
        senderDomain,
        timestamp: new Date().toISOString()
      });
    } else if (senderAddress && senderAddress.toLowerCase().endsWith('@mail.xakteir.com')) {
      // Webmail Client Route — use the actual username@mail.xakteir.com address,
      // but only if it is genuinely this user's address.
      const normalizedAddress = senderAddress.toLowerCase();
      const profile = await db.collection('users').doc(verifiedUid).get();
      if (!senderBelongsToUser(normalizedAddress, verifiedUid, profile.data() as Record<string, any> | undefined)) {
        return NextResponse.json({ error: 'You cannot send as that address.' }, { status: 403 });
      }
      finalSenderEmail = `${senderName || 'Xakteir Member'} <${normalizedAddress}>`;
      finalReplyTo = normalizedAddress;
    } else {
      return NextResponse.json({ error: 'Invalid sender configuration' }, { status: 400 });
    }

    // Send email via Resend
    const { data, error } = await resend.emails.send({
      from: finalSenderEmail,
      to: [to],
      subject: subject,
      html: body,
      replyTo: finalReplyTo
    });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, data });

  } catch (error: any) {
    console.error("Email send error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
