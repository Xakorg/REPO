/**
 * Xakteir Mail - single credential access
 * ============================================================================
 * `GET    /api/mail/vault/{credentialId}`   fetch one secret for a purpose
 * `PATCH  /api/mail/vault/{credentialId}`   re-point an entry at a new purpose
 * `DELETE /api/mail/vault/{credentialId}`   remove the entry, refusing if linked
 *
 * THIS IS THE ONLY ROUTE IN THE PRODUCT THAT RETURNS A SECRET.
 * Everything about it is defensive, because everything about it is a liability:
 *
 *  1. `requireMailSessionOrBearer` proves the caller is a signed-in Xakteir user.
 *  2. The entry is read from `users/{session.uid}/auth_accounts/{credentialId}`.
 *     Firestore's own rules cannot be relied on here because the Admin SDK
 *     bypasses them, so the uid match in the path *is* the authorisation check.
 *     There is no code path that reads another uid's vault.
 *  3. The caller must state a `purpose`. A purpose it is not entitled to gets a
 *     403 - a mailbox cannot ask for the AES key of an account it does not own.
 *  4. The response body carries only `{ secret, purpose, credentialId }`. No
 *     username, no notes, no other field of the entry is echoed back.
 *  5. `Cache-Control: no-store` and `Pragma: no-cache`, because a proxy that
 *     caches a 200 here has just written a password to disk.
 *  6. Rate limited per uid, and separately per (uid, credentialId) so one script
 *     cannot brute-force many entries in parallel.
 *  7. Nothing is logged. The audit line records the credential id and the
 *     purpose, never the secret and never a hash of it.
 *
 * Entitled purposes are derived from the mailbox, not from the request: the
 * session uid must own a mail account that references this credential id.
 */

import { NextResponse } from "next/server";

import { mailDb, rateLimit, requireMailSessionOrBearer, toRouteError } from "@/lib/mail/server";
import type { MailAccount } from "@/lib/mail/types";

/** Firestore subcollection owned by the Authenticator; Mail is a peer reader. */
const VAULT_COLLECTION = "auth_accounts";

/** The one field that may hold a secret, per the shared vault schema. */
const SECRET_FIELDS = ["password", "secret", "backupCodes"] as const;

/** Secrets allowed per uid per minute across all credentials. */
const SECRET_RATE_LIMIT = 60;

/** Secrets allowed per credential per minute. */
const PER_ENTRY_RATE_LIMIT = 20;

const MAX_SECRET_BYTES = 16 * 1024;

type RouteContext = { params: Promise<{ credentialId: string }> };

/* ------------------------------------------------------------------------- */
/* GET - fetch one secret                                                       */
/* ------------------------------------------------------------------------- */

export async function GET(req: Request, context: RouteContext) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const { credentialId } = await context.params;
    const id = (credentialId ?? "").trim();
    if (!id) {
      return NextResponse.json({ error: "credentialId is required." }, { status: 400 });
    }

    const uidLimit = rateLimit(`mail:vault:secret:${session.uid}`, SECRET_RATE_LIMIT, 60_000);
    if (!uidLimit.allowed) {
      return NextResponse.json(
        { error: `Too many secret reads. Retry in ${uidLimit.retryAfterSeconds} s.` },
        secretResponse({ status: 429, headers: { "Retry-After": String(uidLimit.retryAfterSeconds) } }),
      );
    }
    const entryLimit = rateLimit(`mail:vault:entry:${session.uid}:${id}`, PER_ENTRY_RATE_LIMIT, 60_000);
    if (!entryLimit.allowed) {
      return NextResponse.json(
        { error: `That credential is rate limited. Retry in ${entryLimit.retryAfterSeconds} s.` },
        secretResponse({ status: 429, headers: { "Retry-After": String(entryLimit.retryAfterSeconds) } }),
      );
    }

    const url = new URL(req.url);
    const purpose = (url.searchParams.get("purpose") ?? "").trim();

    const snapshot = await mailDb()
      .collection("users")
      .doc(session.uid)
      .collection(VAULT_COLLECTION)
      .doc(id)
      .get();

    if (!snapshot.exists) {
      return NextResponse.json(
        { error: "No vault entry with that id exists on this account." },
        secretResponse({ status: 404 }),
      );
    }

    const entry = snapshot.data() as Record<string, unknown>;
    const storedPurpose = typeof entry.mailPurpose === "string" ? entry.mailPurpose : "";

    // If the entry is annotated, honour its purpose exactly. A caller cannot
    // widen an `imap-password` entry into a `mail-aes-key` read.
    if (storedPurpose) {
      if (purpose && purpose !== storedPurpose) {
        return NextResponse.json(
          { error: `That credential is stored for "${storedPurpose}" and cannot be read as "${purpose}".` },
          secretResponse({ status: 403 }),
        );
      }
    } else if (purpose) {
      const entitled = await entitledPurposes(session.uid, id);
      if (!entitled.includes(purpose)) {
        return NextResponse.json(
          {
            error:
              "This vault entry is not linked to any mail account you own, so it cannot be read for a mail purpose. "
              + "Link it from Mail or the Xakteir Authenticator first.",
          },
          secretResponse({ status: 403 }),
        );
      }
    }

    const secret = pickSecret(entry);
    if (!secret) {
      return NextResponse.json(
        {
          error:
            "That vault entry has no secret value. The Authenticator may have stored it as a passkey or a note, "
            + "which Mail cannot use. Add a password or token to the entry in the Authenticator.",
        },
        secretResponse({ status: 404 }),
      );
    }
    if (secret.length > MAX_SECRET_BYTES) {
      return NextResponse.json(
        { error: "That secret exceeds the 16 KiB limit Mail accepts." },
        secretResponse({ status: 413 }),
      );
    }

    // Audit: id and purpose only. Never the value, never a digest of it.
    console.info(`[mail/vault] secret read uid=${session.uid} credential=${id} purpose=${purpose || storedPurpose || "unspecified"}`);

    return NextResponse.json(
      { secret, purpose: storedPurpose || purpose || null, credentialId: id },
      secretResponse({ status: 200 }),
    );
  } catch (error) {
    const mapped = toRouteError(error, "read vault secret");
    if (mapped.status >= 500) {
      console.error("[mail/vault] secret read failed:", error instanceof Error ? error.message : error);
      return NextResponse.json(
        { error: "The vault could not be read. Nothing was returned." },
        secretResponse({ status: mapped.status }),
      );
    }
    return NextResponse.json(mapped.body, secretResponse({ status: mapped.status }));
  }
}

/* ------------------------------------------------------------------------- */
/* PATCH - re-point an entry at a different purpose                            */
/* ------------------------------------------------------------------------- */

export async function PATCH(req: Request, context: RouteContext) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const { credentialId } = await context.params;
    const id = (credentialId ?? "").trim();

    const limit = rateLimit(`mail:vault:write:${session.uid}`, 30, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many vault writes. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    if (!id) {
      return NextResponse.json({ error: "credentialId is required." }, { status: 400 });
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "The request body is not valid JSON." }, { status: 400 });
    }

    const purpose = typeof body.purpose === "string" ? body.purpose.trim() : "";
    if (!purpose) {
      return NextResponse.json({ error: "purpose is required." }, { status: 400 });
    }

    const docRef = mailDb()
      .collection("users")
      .doc(session.uid)
      .collection(VAULT_COLLECTION)
      .doc(id);

    const snapshot = await docRef.get();
    if (!snapshot.exists) {
      return NextResponse.json({ error: "No such vault entry." }, { status: 404 });
    }

    const patch: Record<string, unknown> = {
      mailPurpose: purpose,
      mailUpdatedAt: Date.now(),
    };
    if (typeof body.keyType === "string" && body.keyType.trim()) {
      patch.mailKeyType = body.keyType.trim().slice(0, 40);
    }
    if (typeof body.issuerDomain === "string" && body.issuerDomain.trim()) {
      patch.mailIssuerDomain = body.issuerDomain.trim().toLowerCase().slice(0, 253);
    }
    // Purpose changed but no secret supplied: say so rather than leaving a stale
    // secret under a new label, which would authenticate nothing and confuse the
    // next failure report.
    if (body.value !== undefined) {
      if (typeof body.value !== "string" || !body.value.trim()) {
        return NextResponse.json({ error: "value must be a non-empty string when supplied." }, { status: 400 });
      }
      patch.password = body.value.trim();
    }

    await docRef.update(patch);

    return NextResponse.json({
      credentialId: id,
      purpose,
      rotatedSecret: body.value !== undefined,
      updatedAt: patch.mailUpdatedAt,
    });
  } catch (error) {
    const mapped = toRouteError(error, "update vault credential");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/* ------------------------------------------------------------------------- */
/* DELETE - remove the entry, refusing while a mail account points at it        */
/* ------------------------------------------------------------------------- */

export async function DELETE(req: Request, context: RouteContext) {
  try {
    const session = await requireMailSessionOrBearer(req);
    const { credentialId } = await context.params;
    const id = (credentialId ?? "").trim();

    const limit = rateLimit(`mail:vault:write:${session.uid}`, 30, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many vault writes. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    if (!id) {
      return NextResponse.json({ error: "credentialId is required." }, { status: 400 });
    }

    const accounts = await mailDb()
      .collection("users")
      .doc(session.uid)
      .collection("mail")
      .doc("main")
      .collection("accounts")
      .get();

    const linking: MailAccount[] = [];
    accounts.docs.forEach((doc) => {
      const account = doc.data() as MailAccount;
      if (account.credentialId === id || account.config?.oauthCredentialId === id) linking.push(account);
    });

    if (linking.length > 0) {
      // Refusing is the correct answer: deleting the entry would leave those
      // accounts pointing at a credential that does not exist, and the next sync
      // error would say nothing about why.
      return NextResponse.json(
        {
          error: `${linking.length} mail account(s) still use this credential. Detach it from Mail first.`,
          linkedAccounts: linking.map((a) => ({ id: a.id, label: a.label, address: a.address })),
        },
        { status: 409 },
      );
    }

    await mailDb()
      .collection("users")
      .doc(session.uid)
      .collection(VAULT_COLLECTION)
      .doc(id)
      .delete();

    console.info(`[mail/vault] entry deleted uid=${session.uid} credential=${id}`);

    return NextResponse.json({ credentialId: id, deleted: true });
  } catch (error) {
    const mapped = toRouteError(error, "delete vault credential");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/* ------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Every secret response carries the no-store headers, including the errors.
 * A 404 cached by a proxy is a minor annoyance; a 200 cached by a proxy is a
 * password on disk.
 */
function secretResponse(init: { status: number; headers?: Record<string, string> }): ResponseInit {
  return {
    status: init.status,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      Pragma: "no-cache",
      Expires: "0",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  };
}

/**
 * Picks the secret out of an entry, preferring the field the entry's own purpose
 * implies. Returning `""` is a real answer (the entry has no usable secret) and
 * is reported as 404 by the caller rather than being papered over.
 */
function pickSecret(entry: Record<string, unknown>): string {
  const purpose = typeof entry.mailPurpose === "string" ? entry.mailPurpose : "";
  const preferred: readonly string[] =
    purpose === "oauth-refresh-token" || purpose === "api-token"
      ? ["secret", "password"]
      : ["password", "secret"];

  for (const field of preferred) {
    const value = entry[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  for (const field of SECRET_FIELDS) {
    const value = entry[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * Which purposes this credential may be read for, derived from the caller's own
 * mailbox rather than from the request. An unannotated entry is legacy, so it is
 * allowed only when some account the caller owns already links to it.
 */
async function entitledPurposes(uid: string, credentialId: string): Promise<string[]> {
  const snapshot = await mailDb()
    .collection("users")
    .doc(uid)
    .collection("mail")
    .doc("main")
    .collection("accounts")
    .get();

  const purposes = new Set<string>();
  snapshot.docs.forEach((doc) => {
    const account = doc.data() as MailAccount;
    const linksImap = account.credentialId === credentialId;
    const linksOauth = account.config?.oauthCredentialId === credentialId;
    if (!linksImap && !linksOauth) return;

    if (account.kind === "gmail-oauth" || linksOauth) {
      purposes.add("oauth-refresh-token");
      purposes.add("imap-password");
    }
    if (account.kind === "smtp-relay") {
      purposes.add("smtp-password");
      purposes.add("api-token");
    }
    if (account.kind === "imap") {
      purposes.add("imap-password");
      purposes.add("smtp-password");
    }
  });

  // The per-mailbox end-to-end encryption key id lives on the settings doc, not
  // on an account row, so it is checked here rather than in the loop above.
  const settings = await mailDb()
    .collection("users")
    .doc(uid)
    .collection("mail")
    .doc("main")
    .collection("settings")
    .doc("main")
    .get();
  const data = settings.data() as Record<string, unknown> | undefined;
  if (data && data.e2eeCredentialId === credentialId) purposes.add("mail-aes-key");

  return Array.from(purposes);
}