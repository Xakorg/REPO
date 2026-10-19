/**
 * Xakteir Mail - credential vault bridge
 * ============================================================================
 * `GET  /api/mail/vault`   list mail-capable credential metadata (no secrets)
 * `POST /api/mail/vault`   write or update one credential for a mail purpose
 *
 * WHY THIS ROUTE EXISTS
 * ---------------------
 * The Xakteir Authenticator and the VoltraMax Browser are *peers* over one
 * synced vault. Neither is authoritative. Mail is a third peer: it needs an IMAP
 * password, an SMTP password, an OAuth refresh token, or the AES key for an
 * end-to-end encrypted account, and it must get them from the same place the
 * user already manages credentials.
 *
 * The shared vault is Firestore `users/{uid}/auth_accounts/{entryId}`, which is
 * owned by the Authenticator app. `src/lib/mail/vault.ts` is the client half of
 * this contract; this file is the server half. The schema it reads and writes:
 *
 *   users/{uid}/auth_accounts/{entryId}
 *     service     string   "mail", "imap", "smtp", or free text (Authenticator)
 *     account     string   the username/login (e.g. an IMAP username)
 *     password    string   the secret, as written by the Authenticator
 *     website     string   free text
 *     secret      string   Base32 TOTP seed
 *     backupCodes string
 *     notes       string
 *     timestamp   number   epoch ms, written by the Authenticator
 *
 * Mail adds four optional fields, namespaced so they cannot collide with a
 * field the Authenticator already writes:
 *
 *     mailPurpose       string   one of VaultSecretPayload["purpose"]
 *     mailIssuerDomain  string   the domain this credential authenticates to
 *     mailKeyType       string   "aes-gcm-256" for end-to-end encryption keys
 *     mailUpdatedAt     number   epoch ms of the last Mail-side write
 *
 * NOTHING IN THIS FILE INVENTS A SECRET. `POST` requires an explicit `value`.
 * If a caller wants a password for an account and the vault has none, the honest
 * answer is a 404, not a generated one.
 *
 * SECRET HYGIENE
 * --------------
 *  - `GET` (list) NEVER selects `password`, `secret` or `backupCodes`. The
 *    projection is explicit so a future field cannot leak by accident.
 *  - `GET /api/mail/vault/{credentialId}` is the only route that returns a
 *    secret, it requires the same Firebase session, it requires the caller's uid
 *    to own the entry, and it is rate limited.
 *  - Secrets are never written to Firestore history, logs, or `console`.
 *    Every rejection path returns a reason string, never the submitted value.
 *
 * The Authenticator currently stores `password` in the clear on the client
 * before writing it (see `src/app/authenticator/page.tsx`). That is a property
 * of the Authenticator, not of Mail, and this route does not pretend otherwise.
 * It is documented in `Apps/Mail/README.md` under "Vault security posture" and
 * it is the reason the route keeps its own strict uid check: the entry is only
 * as protected as the collection's rules.
 */

import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  mailDb,
  rateLimit,
  requireMailSessionOrBearer,
  toRouteError,
} from "@/lib/mail/server";
import type { MailAccount } from "@/lib/mail/types";

/**
 * A caller mistake, as opposed to an authentication or server failure.
 * `toRouteError` passes anything with a numeric `status` through unchanged, so
 * this needs no special handling there - it only has to carry its own status.
 */
class VaultInputError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "VaultInputError";
    this.status = status;
  }
}

/** Firestore subcollection the Authenticator owns. Mail is a peer reader. */
const VAULT_COLLECTION = "auth_accounts";

/** Writes per uid per minute. A mailbox never adds credentials in bulk. */
const VAULT_WRITE_RATE_LIMIT = 30;

/** List calls per uid per minute. The account picker polls this. */
const VAULT_READ_RATE_LIMIT = 240;

/** Purposes Mail is allowed to attach to a credential. Mirrors `VaultSecretPayload`. */
const ALLOWED_PURPOSES = [
  "imap-password",
  "smtp-password",
  "oauth-refresh-token",
  "mail-aes-key",
  "api-token",
] as const;

type VaultPurpose = (typeof ALLOWED_PURPOSES)[number];

/**
 * The only field names a credential listing may return.
 *
 * `password`, `secret` and `backupCodes` are absent by construction. If the
 * Authenticator adds a new secret-bearing field later it will still not leak,
 * because the projection is an allowlist rather than a subtraction.
 */
const LIST_PROJECTION = [
  "service",
  "account",
  "website",
  "notes",
  "timestamp",
  "mailPurpose",
  "mailIssuerDomain",
  "mailKeyType",
  "mailUpdatedAt",
] as const;

/** Hard caps so a malformed request cannot stuff the vault. */
const MAX_TITLE_LENGTH = 160;
const MAX_SECRET_BYTES = 16 * 1024;
const MAX_NOTES_LENGTH = 4000;

/* ------------------------------------------------------------------------- */
/* GET - list credential metadata                                              */
/* ------------------------------------------------------------------------- */

export async function GET(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const limit = rateLimit(`mail:vault:list:${session.uid}`, VAULT_READ_RATE_LIMIT, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many vault reads. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    const url = new URL(req.url);
    const onlyMail = url.searchParams.get("scope") !== "all";
    const domainFilter = (url.searchParams.get("domain") ?? "").trim().toLowerCase();

    const snapshot = await mailDb()
      .collection("users")
      .doc(session.uid)
      .collection(VAULT_COLLECTION)
      .select(...(LIST_PROJECTION as unknown as string[]))
      .get();

    const credentials: Array<Record<string, unknown>> = [];
    for (const doc of snapshot.docs) {
      const data = doc.data() as Record<string, unknown>;

      const account = typeof data.account === "string" ? data.account : "";
      if (!account) continue;

      const service = typeof data.service === "string" ? data.service : "";
      const category = typeof data.website === "string" && data.website.trim() ? data.website : service;
      const purpose = typeof data.mailPurpose === "string" ? data.mailPurpose : "";

      // Mail only ever lists credentials it could plausibly use. `scope=all` is
      // for the future "link any vault entry" flow and is not the default.
      if (onlyMail && !isMailRelevant(service, category, account, purpose)) continue;
      if (domainFilter && !account.toLowerCase().endsWith(`@${domainFilter}`)) continue;

      credentials.push({
        id: doc.id,
        title: buildTitle(data, account),
        username: account,
        category,
        service,
        purpose: isAllowedPurpose(purpose) ? purpose : null,
        issuerDomain: typeof data.mailIssuerDomain === "string" ? data.mailIssuerDomain : domainOf(account),
        keyType: typeof data.mailKeyType === "string" ? data.mailKeyType : null,
        updatedAt: toMillis(data.timestamp) || toMillis(data.mailUpdatedAt),
      });
    }

    return NextResponse.json({
      credentials,
      vaultPath: `users/${session.uid}/${VAULT_COLLECTION}`,
      /** Surfaced so the UI can explain *why* the list is short. */
      filtered: onlyMail,
      count: credentials.length,
    });
  } catch (error) {
    return routeFailure(error, "list vault credentials");
  }
}

/* ------------------------------------------------------------------------- */
/* POST - write one credential                                                 */
/* ------------------------------------------------------------------------- */

export async function POST(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const limit = rateLimit(`mail:vault:write:${session.uid}`, VAULT_WRITE_RATE_LIMIT, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many vault writes. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "The request body is not valid JSON." }, { status: 400 });
    }

    const purpose = body.purpose;
    if (!isAllowedPurpose(purpose)) {
      return NextResponse.json(
        { error: `purpose must be one of ${ALLOWED_PURPOSES.join(", ")}.` },
        { status: 400 },
      );
    }

    const username = clamp(requireString(body.username, "username", MAX_TITLE_LENGTH), MAX_TITLE_LENGTH);
    if (!username || !username.includes("@")) {
      return NextResponse.json(
        { error: "username must be the login address for this credential (it must contain @)." },
        { status: 400 },
      );
    }

    const value = requireString(body.value, "value", MAX_SECRET_BYTES);
    if (value.length > MAX_SECRET_BYTES) {
      return NextResponse.json({ error: "value exceeds the 16 KiB secret limit." }, { status: 413 });
    }

    const notes = clamp(optionalString(body.notes), MAX_NOTES_LENGTH);
    const issuerDomain = clamp(optionalString(body.issuerDomain).toLowerCase(), 253);
    const keyType = clamp(optionalString(body.keyType), 40) || defaultKeyType(purpose);

    const collection = mailDb().collection("users").doc(session.uid).collection(VAULT_COLLECTION);
    const requestedId = typeof body.credentialId === "string" ? body.credentialId.trim() : "";

    const now = Date.now();
    const payload: Record<string, unknown> = {
      // `account` is the Authenticator's own field name for the login. Writing it
      // is what makes the entry show up correctly in the Authenticator UI as
      // well as in Mail. The Authenticator never reads `password` for anything
      // except display, so overwriting it here is the intended write.
      account: username,
      service: clamp(optionalString(body.service), 80) || defaultService(purpose),
      website: clamp(optionalString(body.website), 253) || issuerDomain,
      password: value,
      notes: notes || existingNotesHint(purpose),
      mailPurpose: purpose,
      mailIssuerDomain: issuerDomain || domainOf(username),
      mailUpdatedAt: now,
    };
    if (keyType) payload.mailKeyType = keyType;
    if (purpose === "oauth-refresh-token" || purpose === "api-token") {
      payload.secret = value;
    }

    let docRef;
    if (requestedId) {
      docRef = collection.doc(requestedId);
      const existing = await docRef.get();
      if (!existing.exists) {
        return NextResponse.json(
          { error: "No vault entry with that id exists on this account." },
          { status: 404 },
        );
      }
      // An explicit write is a rotation. `timestamp` moves so the Authenticator's
      // own "recently updated" ordering reflects it.
      await docRef.set({ ...payload, timestamp: now }, { merge: true });
    } else {
      docRef = await collection.add({ ...payload, timestamp: now });
    }

    return NextResponse.json(
      {
        credentialId: docRef.id,
        username,
        purpose,
        issuerDomain: payload.mailIssuerDomain,
        keyType: (payload.mailKeyType as string | undefined) ?? null,
        updatedAt: now,
        vaultPath: `users/${session.uid}/${VAULT_COLLECTION}`,
      },
      { status: 201 },
    );
  } catch (error) {
    return routeFailure(error, "write vault credential");
  }
}

/* ------------------------------------------------------------------------- */
/* DELETE - detach a credential (never destroys an Authenticator entry)        */
/* ------------------------------------------------------------------------- */

export async function DELETE(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const limit = rateLimit(`mail:vault:write:${session.uid}`, VAULT_WRITE_RATE_LIMIT, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many vault writes. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    const url = new URL(req.url);
    const credentialId = (url.searchParams.get("credentialId") ?? "").trim();
    if (!credentialId) {
      return NextResponse.json({ error: "credentialId is required." }, { status: 400 });
    }

    const accountId = (url.searchParams.get("accountId") ?? "").trim();
    const now = Date.now();

    // Detaching clears the Mail-owned linkage, never the secret. Two peers over
    // one vault means deleting the entry would delete it for the Authenticator
    // too, which is not this route's decision to make.
    if (accountId) {
      const accountRef = mailDb()
        .collection("users")
        .doc(session.uid)
        .collection("mail")
        .doc("main")
        .collection("accounts")
        .doc(accountId);

      const snapshot = await accountRef.get();
      if (!snapshot.exists) {
        return NextResponse.json({ error: "No such mail account." }, { status: 404 });
      }

      const account = snapshot.data() as MailAccount;
      if (account.credentialId !== credentialId && account.config?.oauthCredentialId !== credentialId) {
        return NextResponse.json(
          { error: "That credential is not linked to this mail account." },
          { status: 409 },
        );
      }

      await accountRef.update({
        credentialId: null,
        config: { ...(account.config ?? {}), oauthCredentialId: null },
        enabled: false,
        lastSyncError: `Detached vault credential at ${new Date(now).toISOString()}.`,
        updatedAt: now,
      });

      return NextResponse.json({
        credentialId,
        accountId,
        detached: true,
        secretRetained: true,
        note: "The vault entry is untouched. Re-attach it from the Authenticator or Mail at any time.",
      });
    }

    // No account given: strip only the Mail annotations from the entry.
    const docRef = mailDb()
      .collection("users")
      .doc(session.uid)
      .collection(VAULT_COLLECTION)
      .doc(credentialId);

    const snapshot = await docRef.get();
    if (!snapshot.exists) {
      return NextResponse.json({ error: "No such vault entry." }, { status: 404 });
    }
    await docRef.update({
      mailPurpose: FieldValue.delete(),
      mailIssuerDomain: FieldValue.delete(),
      mailKeyType: FieldValue.delete(),
      mailUpdatedAt: FieldValue.delete(),
    });

    return NextResponse.json({
      credentialId,
      unlinked: true,
      secretRetained: true,
      updatedAt: now,
    });
  } catch (error) {
    return routeFailure(error, "detach vault credential");
  }
}

/* ------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Decides whether a vault entry could be used by a mail account.
 *
 * The Authenticator writes free-text `service` and `website`, so this matches on
 * a vocabulary rather than an enum. Over-matching is harmless: the list only
 * offers candidates, it never connects anything.
 */
function isMailRelevant(service: string, category: string, account: string, purpose: string): boolean {
  if (isAllowedPurpose(purpose)) return true;

  const haystack = `${service} ${category}`.toLowerCase();
  const needles = ["mail", "imap", "smtp", "email", "e-mail", "inbox", "outlook", "gmail", "oauth", "exchange"];
  if (needles.some((needle) => haystack.includes(needle))) return true;

  const domain = domainOf(account);
  return ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "fastmail.com"]
    .includes(domain);
}

function buildTitle(data: Record<string, unknown>, account: string): string {
  const website = typeof data.website === "string" ? data.website.trim() : "";
  const service = typeof data.service === "string" ? data.service.trim() : "";
  const label = website || service;
  if (!label) return account;
  return label.includes(account) ? label : `${label} - ${account}`;
}

function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1).toLowerCase() : "";
}

function defaultService(purpose: VaultPurpose): string {
  switch (purpose) {
    case "imap-password":
      return "imap";
    case "smtp-password":
      return "smtp";
    case "oauth-refresh-token":
      return "oauth";
    case "mail-aes-key":
      return "mail-e2ee";
    case "api-token":
      return "api";
    default:
      return "mail";
  }
}

function defaultKeyType(purpose: VaultPurpose): string {
  return purpose === "mail-aes-key" ? "aes-gcm-256" : "";
}

function existingNotesHint(purpose: VaultPurpose): string {
  switch (purpose) {
    case "imap-password":
      return "Stored by Xakteir Mail for IMAP authentication. Not an email password you type by hand.";
    case "smtp-password":
      return "Stored by Xakteir Mail for SMTP submission.";
    case "oauth-refresh-token":
      return "Stored by Xakteir Mail for OAuth refresh. Rotating the password invalidates this token.";
    case "mail-aes-key":
      return "End-to-end encryption key for this mailbox. Losing it makes existing encrypted mail unreadable.";
    case "api-token":
      return "API token stored by Xakteir Mail.";
    default:
      return "";
  }
}

function isAllowedPurpose(value: unknown): value is VaultPurpose {
  return typeof value === "string" && (ALLOWED_PURPOSES as readonly string[]).includes(value);
}

function requireString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new VaultInputError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new VaultInputError(`${field} is required.`);
  }
  if (trimmed.length > maxLength) {
    throw new VaultInputError(`${field} exceeds ${maxLength} characters.`, 413);
  }
  return trimmed;
}

function optionalString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clamp(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * `serverTimestamp()` resolves to `null` until the server acknowledges the
 * write, and an offline write can be a `Timestamp`, a number, or a date. All
 * three are accepted; anything else is treated as "unknown", not as now.
 */
function toMillis(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value) {
    const millis = (value as { toMillis?: () => number }).toMillis;
    if (typeof millis === "function") return millis.call(value);
  }
  return 0;
}

/**
 * Converts anything thrown here into an honest HTTP response.
 *
 * It never returns 200 with an `error` field: a client that reads that as
 * success will happily show an empty credential list, or worse, believe a
 * password was stored when it was not.
 */
function routeFailure(error: unknown, context: string): NextResponse {
  const mapped = toRouteError(error, context);
  if (mapped.status >= 500) {
    // The vault holds secrets. A stack trace must never cross this boundary.
    console.error(`[mail/vault] ${context} failed:`, error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: `${context} failed on the server. Nothing was changed.` },
      { status: mapped.status },
    );
  }
  return NextResponse.json(mapped.body, { status: mapped.status });
}