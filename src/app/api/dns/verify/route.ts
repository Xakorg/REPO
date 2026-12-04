import { NextRequest, NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebase-admin";

/**
 * Verifies a domain by DNS TXT lookup.
 *
 * Two things were wrong with the first version of this route:
 *
 *  1. IT WAS UNAUTHENTICATED. It takes a `uid` from the body and writes
 *     `status: "Verified"` into `dev_accounts/{uid}/email_domains/{id}`. Since
 *     `/api/email/send` grants custom-domain sending on exactly that flag, an
 *     anonymous caller could mint a "verified" domain and then send mail
 *     appearing to come from anyone's domain.
 *  2. The match was `record.data.includes(verifyRecord)`, and `verifyRecord`
 *     comes from the caller — so a single character such as "a" matched
 *     almost any TXT record and "verified" the domain instantly. The token
 *     must match the record exactly (after stripping the quotes DoH adds).
 *
 * There are currently no callers of this route; it is hardened rather than
 * removed so that adding one later cannot reintroduce the hole.
 */
export async function POST(req: NextRequest) {
  try {
    const cookieHeader = req.headers.get('cookie');
    const match = cookieHeader?.match(/(?:^|;\s*)xak_session=([^;]*)/);
    if (!match) {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
    }

    let sessionUid: string;
    try {
      sessionUid = (await getAdminAuth().verifySessionCookie(match[1], true)).uid;
    } catch {
      return NextResponse.json({ error: 'Session expired' }, { status: 401 });
    }

    const { uid, domainId, domainName, verifyRecord } = await req.json();

    if (!uid || !domainId || !domainName || !verifyRecord) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }
    // The caller may only verify entries under its own account.
    if (uid !== sessionUid) {
      return NextResponse.json({ error: "You can only verify your own domains." }, { status: 403 });
    }
    if (typeof verifyRecord !== "string" || verifyRecord.length < 8) {
      return NextResponse.json(
        { error: "The verification token is too short to be the record you published." },
        { status: 400 },
      );
    }

    const db = getAdminDb();
    
    // 1. Query Google DoH for TXT records
    const dohUrl = `https://dns.google/resolve?name=${encodeURIComponent(domainName)}&type=TXT`;
    const dohResponse = await fetch(dohUrl);
    
    if (!dohResponse.ok) {
      throw new Error("Failed to reach DNS resolver");
    }

    const dnsData = await dohResponse.json();
    
    // 2. Check for an EXACT match against the expected token. DoH wraps TXT
    //    data in quotes (and may split long records into quoted chunks), so
    //    unwrap first and compare the whole value — a substring test would let
    //    a single character verify the domain.
    const expected = verifyRecord.trim();
    let isVerified = false;

    if (dnsData.Answer && Array.isArray(dnsData.Answer)) {
      for (const record of dnsData.Answer) {
        if (record.type !== 16 || typeof record.data !== "string") continue;
        const unwrapped = record.data
          .split(/(?<=["])\s*(?=["])/)
          .map((chunk: string) => chunk.replace(/^"|"$/g, ""))
          .join("");
        if (unwrapped.trim() === expected) {
          isVerified = true;
          break;
        }
      }
    }

    if (isVerified) {
      // 3. Mark as verified in Firestore
      await db.doc(`dev_accounts/${uid}/email_domains/${domainId}`).update({
        status: "Verified",
        verifiedAt: new Date().toISOString()
      });
      return NextResponse.json({ success: true, verified: true });
    } else {
      return NextResponse.json({ success: true, verified: false, message: "TXT record not found globally yet." });
    }
  } catch (error: any) {
    console.error("DNS Verify Error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
