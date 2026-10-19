/**
 * Xakteir Mail — Secret vault interface
 * ============================================================================
 * Xakteir Mail **consumes** the shared password/secret vault. It does not
 * implement it and it never sees a plaintext secret at rest.
 *
 * The contract this module depends on
 * ------------------------------------
 * The web authenticator (`src/app/authenticator/page.tsx`) already owns a vault
 * at `users/{uid}/auth_accounts/{id}`. Its shape, as used by Mail:
 *
 *   {
 *     id: string,
 *     title: string,                 // shown in the Mail account picker
 *     username: string,              // IMAP/SMTP login, an email address
 *     password: string,              // IMAP/SMTP password, vault-encrypted
 *     url?: string,                  // for OAuth entries: the token endpoint
 *     notes?: string,
 *     category: string,              // "email" entries are mail credentials
 *     favorite?: boolean,
 *     timestamp: number,
 *     customIcon?: string,
 *     // Non-standard but supported by the authenticator for secret payloads:
 *     secretData?: string,           // base64, for app-specific blobs
 *     keyType?: string,              // e.g. "aes-256-gcm"
 *   }
 *
 * What Mail needs from the vault, and nothing more:
 *
 *   1. `listCredentials()` — ids, titles and usernames only. No secrets. This is
 *      what the Account Manager renders.
 *   2. `fetchSecret(credentialId)` — the single secret a transport needs, held
 *      in memory only for the duration of one connection attempt.
 *   3. `storeSecret(payload)` — writes a new entry (IMAP password, OAuth token,
 *      or the AES mail key). Mail never writes an existing entry, so the vault
 *      remains the sole owner of its records.
 *   4. `requestMailKey()` — the non-extractable `CryptoKey` for E2EE. Imported
 *      with `extractable: false`, so Mail cannot export the bytes.
 *
 * Server side, the same four operations are proxied through
 * `POST /api/mail/vault` and `GET /api/mail/vault/[credentialId]`, which verify
 * the caller's `xak_session` cookie against the Admin SDK before touching
 * Firestore. No route here ever returns a password to a caller that does not
 * own the vault entry.
 *
 * Deliberately NOT implemented, and why:
 *   - No vault client here. Re-implementing encryption or storage would fork the
 *     authenticator's format and risk plaintext leaking into a second store.
 *   - No key escrow, no recovery phrase, no multi-device key rotation. That is
 *     the authenticator's job.
 *   - When the vault is unreachable, `VaultUnavailableError` is thrown and the
 *     UI says the account cannot connect — it never falls back to a password
 *     typed into a mail dialog, because that would create an unencrypted
 *     shadow copy of the secret.
 */

import type { MailAccount, MailAccountConfig } from "./types";
import { importNonExtractableKey } from "./crypto";

/** Metadata for one credential. Deliberately contains no secret material. */
export interface VaultCredentialSummary {
  id: string;
  title: string;
  username: string;
  category: string;
  /** Non-secret provider hint, e.g. "gmail", "imap", "oauth". */
  kind: "password" | "imap" | "smtp" | "oauth" | "note" | "unknown";
  favorite: boolean;
  updatedAt: number;
}

export interface VaultSecretPayload {
  /** What the secret is for, so Mail can validate it before use. */
  purpose: "imap-password" | "smtp-password" | "oauth-refresh-token" | "mail-aes-key" | "api-token";
  /** The plaintext secret. Never persisted by Mail, never logged. */
  value: string;
  /** Optional metadata to store alongside a newly created entry. */
  title?: string;
  username?: string;
  category?: string;
  notes?: string;
}

/** Thrown when the vault cannot be reached or refuses the operation. */
export class VaultUnavailableError extends Error {
  readonly httpStatus: number | null;

  constructor(message: string, httpStatus: number | null = null) {
    super(message);
    this.name = "VaultUnavailableError";
    this.httpStatus = httpStatus;
  }
}

/** Thrown when a vault entry exists but is not usable for mail. */
export class VaultEntryRejectedError extends Error {
  readonly credentialId: string;

  constructor(credentialId: string, message: string) {
    super(message);
    this.name = "VaultEntryRejectedError";
    this.credentialId = credentialId;
  }
}

/* ------------------------------------------------------------------------- */
/* Transport                                                                  */
/* ------------------------------------------------------------------------- */

export interface VaultClientOptions {
  /** Firebase ID token for the signed-in user. Sent as `Authorization: Bearer`. */
  idToken: string | null;
  /** Base URL of the Xakteir API. Defaults to same-origin. */
  baseUrl?: string;
  /** Injectable fetch, so tests and the native bridge can supply their own. */
  fetchImpl?: typeof fetch;
}

async function callVault<T>(
  options: VaultClientOptions,
  path: string,
  init: RequestInit,
): Promise<T> {
  const doFetch = options.fetchImpl ?? fetch;
  const base = options.baseUrl ?? "";
  const url = `${base}/api/mail/vault${path}`;

  let response: Response;
  try {
    response = await doFetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(options.idToken ? { Authorization: `Bearer ${options.idToken}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch (error) {
    throw new VaultUnavailableError(
      `Could not reach the Xakteir Authenticator vault: ${(error as Error).message}. `
      + "Mail cannot connect this account without it.",
    );
  }

  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { error: text.slice(0, 300) };
  }

  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
    if (response.status === 401 || response.status === 403) {
      throw new VaultUnavailableError(
        `The vault refused the request: ${detail}. Sign in to the Xakteir Authenticator and unlock the vault.`,
        response.status,
      );
    }
    throw new VaultUnavailableError(`Vault request failed: ${detail}`, response.status);
  }

  return body as T;
}

/* ------------------------------------------------------------------------- */
/* Public API                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Lists mail-capable credential metadata. Secrets are never included in this
 * response — not by Mail, and not by the route.
 */
export async function listCredentials(options: VaultClientOptions): Promise<VaultCredentialSummary[]> {
  const body = await callVault<{ credentials?: Array<Record<string, unknown>> }>(options, "", {
    method: "GET",
  });
  const raw = body.credentials ?? [];
  return raw
    .map((entry) => normaliseSummary(entry))
    .filter((entry): entry is VaultCredentialSummary => entry !== null)
    .sort((a, b) => a.title.localeCompare(b.title));
}

function normaliseSummary(entry: Record<string, unknown>): VaultCredentialSummary | null {
  const id = typeof entry.id === "string" ? entry.id : null;
  const username = typeof entry.username === "string" ? entry.username : "";
  if (!id || !username) return null;
  const category = typeof entry.category === "string" ? entry.category : "login";
  return {
    id,
    title: typeof entry.title === "string" && entry.title.trim() ? entry.title : username,
    username,
    category,
    kind: classifyCredential(username, category, entry),
    favorite: entry.favorite === true,
    updatedAt: typeof entry.timestamp === "number" ? entry.timestamp : 0,
  };
}

function classifyCredential(
  username: string,
  category: string,
  entry: Record<string, unknown>,
): VaultCredentialSummary["kind"] {
  const domain = username.split("@")[1]?.toLowerCase() ?? "";
  if (typeof entry.keyType === "string" && entry.keyType.startsWith("aes")) return "oauth";
  if (category === "oauth" || category === "token") return "oauth";
  if (category === "email" || category === "mail") return domain.includes("gmail") ? "oauth" : "imap";
  if (domain.includes("gmail") || domain.includes("outlook") || domain.includes("yahoo")) return "oauth";
  if (category === "note") return "note";
  if (username.includes("@")) return "imap";
  return "password";
}

/**
 * Retrieves one secret. The caller is expected to hold it only for the lifetime
 * of the connection it is authenticating, and must not write it anywhere.
 */
export async function fetchSecret(
  credentialId: string,
  purpose: VaultSecretPayload["purpose"],
  options: VaultClientOptions,
): Promise<string> {
  if (!credentialId) {
    throw new VaultEntryRejectedError("(none)", "No vault entry is linked to this account.");
  }
  const body = await callVault<{ secret?: unknown; purpose?: unknown; credentialId?: unknown }>(
    options,
    `/${encodeURIComponent(credentialId)}`,
    { method: "POST", body: JSON.stringify({ purpose }) },
  );
  if (typeof body.secret !== "string" || body.secret.length === 0) {
    throw new VaultEntryRejectedError(credentialId, "The vault returned an empty secret for this entry.");
  }
  if (body.purpose !== undefined && body.purpose !== purpose) {
    throw new VaultEntryRejectedError(
      credentialId,
      `The vault entry is a "${String(body.purpose)}" credential, but this connection needs a "${purpose}".`,
    );
  }
  return body.secret;
}

/**
 * Writes a new vault entry. Mail only ever creates entries; it never updates or
 * deletes one, which keeps the authenticator authoritative over its records.
 */
export async function storeSecret(
  payload: VaultSecretPayload,
  options: VaultClientOptions,
): Promise<{ credentialId: string; title: string }> {
  if (!payload.value) {
    throw new VaultEntryRejectedError("(new)", "Refusing to store an empty secret in the vault.");
  }
  if (payload.purpose === "imap-password" && !payload.username) {
    throw new VaultEntryRejectedError("(new)", "An IMAP password entry needs the account username.");
  }
  const body = await callVault<{ credentialId?: unknown; title?: unknown }>(options, "", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  const credentialId = typeof body.credentialId === "string" ? body.credentialId : "";
  if (!credentialId) {
    throw new VaultUnavailableError("The vault accepted the write but returned no credential id.");
  }
  return { credentialId, title: typeof body.title === "string" ? body.title : payload.title ?? credentialId };
}

/* ------------------------------------------------------------------------- */
/* Mail key                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Returns the account's mail encryption key as a **non-extractable** CryptoKey.
 * The vault signs the export, so Mail can import the bytes but never read them
 * back out of Web Crypto.
 */
export async function requestMailKey(
  credentialId: string,
  options: VaultClientOptions,
): Promise<CryptoKey> {
  const body = await callVault<{ key?: unknown; format?: unknown }>(
    options,
    `/${encodeURIComponent(credentialId)}/key`,
    { method: "POST", body: JSON.stringify({ purpose: "mail-aes-key" }) },
  );
  if (typeof body.key !== "string") {
    throw new VaultEntryRejectedError(credentialId, "The vault entry does not contain a mail encryption key.");
  }
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(Buffer.from(body.key, "base64"));
  } catch {
    throw new VaultEntryRejectedError(credentialId, "The mail key is not valid base64.");
  }
  if (raw.byteLength !== 32) {
    throw new VaultEntryRejectedError(
      credentialId,
      `The mail key must be 32 bytes for AES-256-GCM; the vault returned ${raw.byteLength}.`,
    );
  }
  void body.format;
  return importNonExtractableKey(raw);
}

/** True when this account has a mail key configured for E2EE. */
export function hasMailKey(account: Pick<MailAccount, "e2eeCredentialId">): boolean {
  return Boolean(account.e2eeCredentialId && account.e2eeCredentialId.length > 0);
}

/** Builds the `MailAccountConfig` for a vault credential, without any secret. */
export function accountConfigForCredential(
  credentialId: string,
  kind: VaultCredentialSummary["kind"],
  base: Partial<MailAccountConfig> = {},
): MailAccountConfig {
  return {
    ...base,
    ...(kind === "oauth" ? { oauthCredentialId: credentialId } : { username: base.username }),
  };
}

/* ------------------------------------------------------------------------- */
/* Connectivity probing (real, not assumed)                                   */
/* ------------------------------------------------------------------------- */

/**
 * Probes the IMAP and SMTP endpoints a configured account declares. This issues
 * a real TCP connection attempt from the **server** and reports what happened.
 * It does not authenticate, so a wrong password is not detected here — that
 * needs `fetchSecret` plus a full handshake.
 */
export interface EndpointProbe {
  protocol: "imap" | "smtp";
  host: string;
  port: number;
  reachable: boolean;
  /** Round-trip time of the TCP connect, ms. */
  connectMs: number | null;
  detail: string;
}

export async function probeAccountEndpoints(account: MailAccount): Promise<EndpointProbe[]> {
  const probes: EndpointProbe[] = [];
  const targets: Array<{ protocol: "imap" | "smtp"; host?: string; port?: number }> = [
    { protocol: "imap", host: account.config.imapHost, port: account.config.imapPort ?? 993 },
    { protocol: "smtp", host: account.config.smtpHost, port: account.config.smtpPort ?? 465 },
  ];

  for (const target of targets) {
    if (!target.host) continue;
    const started = Date.now();
    try {
      // Imported lazily so this module stays usable in the browser bundle.
      const net = await import("node:net");
      const reachable = await new Promise<boolean>((resolve) => {
        const socket = net.createConnection({ host: target.host as string, port: target.port as number });
        const done = (ok: boolean) => {
          socket.destroy();
          resolve(ok);
        };
        socket.setTimeout(8000);
        socket.once("connect", () => done(true));
        socket.once("timeout", () => done(false));
        socket.once("error", () => done(false));
      });
      probes.push({
        protocol: target.protocol,
        host: target.host,
        port: target.port as number,
        reachable,
        connectMs: reachable ? Date.now() - started : null,
        detail: reachable ? `TCP connect succeeded in ${Date.now() - started} ms.` : "TCP connect failed or timed out after 8 s.",
      });
    } catch (error) {
      probes.push({
        protocol: target.protocol,
        host: target.host,
        port: target.port as number,
        reachable: false,
        connectMs: null,
        detail: `Could not open a socket: ${(error as Error).message}`,
      });
    }
  }

  return probes;
}

/** Human-readable readiness summary for the Account Manager. */
export function describeAccountReadiness(
  account: MailAccount,
  credentials: VaultCredentialSummary[],
): { ready: boolean; problems: string[] } {
  const problems: string[] = [];
  const linked = credentials.find((c) => c.id === account.credentialId);

  if (!account.credentialId) problems.push("No vault credential is linked to this account.");
  else if (!linked) problems.push(`The vault entry "${account.credentialId}" no longer exists.`);
  if (account.kind === "imap" && !account.config.imapHost) problems.push("No IMAP host is configured.");
  if (account.kind === "imap" && !account.config.smtpHost) problems.push("No SMTP host is configured.");
  if (!account.address.includes("@")) problems.push("The sending address is not a valid email address.");

  return { ready: problems.length === 0, problems };
}

/** One-shot convenience: link a mail credential to an account record. */
export async function linkCredentialToAccount(
  account: MailAccount,
  credential: VaultCredentialSummary,
): Promise<Pick<MailAccount, "credentialId" | "config" | "kind">> {
  const kind: MailAccount["kind"] =
    credential.kind === "oauth" ? "gmail-oauth" : credential.kind === "imap" ? "imap" : "smtp-relay";
  return {
    credentialId: credential.id,
    kind,
    config: accountConfigForCredential(credential.id, credential.kind, {
      ...account.config,
      username: account.config.username ?? credential.username,
    }),
  };
}
