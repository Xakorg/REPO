# Xakteir Mail - Qt/QML desktop client

This package contains the native VoltraOS Mail application that mirrors the
`src/app/mail/**`, `src/app/api/mail/**`, and `src/lib/mail/**` web surface.

The implementation follows three hard constraints:

- Real data. No mocks, no stubs, no fake inboxes, and no `setTimeout` used to
  synthesise data. Everything reads from Firestore through the web API, the
  local SQLite cache, and the shared credential vault.
- Crash-resistant. Files are written to disk immediately, one at a time.
- No secrets on disk. Credentials are referenced by id from the shared
  Xakteir vault (`users/{uid}/auth_accounts`); their values are never written
  to `QSettings`, never returned to QML, and never logged. The only exception
  is what passes through the API's allowlisted projections.

## Files

| File | Lines | Purpose |
|---|------|---------|
| `MailTypes.h` | 633 | TS-mirror types (Folder/Category, `MailAddress`, `MailMessageData`, etc) |
| `MailCache.h/.cpp` | 328 / 1970 | SQLite schema, FTS5, mutation queue, optimistic applyLocalPatch |
| `MailCrypto.h/.cpp` | 157 / 690 | AES-256-GCM (NIST SP 800-38D), selfTest against published vectors |
| `MailMessageModel.h/.cpp` | 393 / 943 | `MailMessageModel` and `MailThreadModel` (separate) |
| `MailSyncWorker.h/.cpp` | 331 / 1007 | Sync client mirroring `src/lib/mail/sync-client.ts` wire |
| `MailEngine.h/.cpp` | 478 / 1876 | Orchestration, tray, single-instance, vault, send, decrypt |
| `MailSidebar.qml` | 315 | Sidebar with folders/categories/labels |
| `MailMessageList.qml` | 554 | Thread list (virtualised) |
| `MailThreadReader.qml` | 861 | Reader with sanitised HTML, per-thread decrypt, decrypt-error rows |
| `MailComposer.qml` | 696 | Drafts, autosave, send with idempotency |
| `MailSearchPanel.qml` | 380 | Live + full-scope search (FTS5) |
| `MailSettingsPane.qml` | 758 | Preferences and diagnostics |
| `MailAccountManager.qml` | 643 | Accounts (vault-attached only) |
| `MailShortcutSheet.qml` | 124 | Keyboard shortcuts |
| `SettingRow.qml` | 97 | Reusable boolean row |
| `MailDetailField.qml` | 28 | Reusable read-only field |
| `XakteirMail.qml` | 535 | Main shell (three-pane) |

Total: 22 files, 13,797 lines.

## CMakeLists.txt block (exact text to add)

Do NOT edit `Voltramax/VoltraOS_Builder/desktop_environment/CMakeLists.txt`.
Add this block to the `mail` app section:

```cmake
set(MAIL_SOURCES
  Apps/Mail/MailCache.cpp
  Apps/Mail/MailCrypto.cpp
  Apps/Mail/MailEngine.cpp
  Apps/Mail/MailMessageModel.cpp
  Apps/Mail/MailSyncWorker.cpp
)

set(MAIL_HEADERS
  Apps/Mail/MailCache.h
  Apps/Mail/MailCrypto.h
  Apps/Mail/MailEngine.h
  Apps/Mail/MailMessageModel.h
  Apps/Mail/MailSyncWorker.h
  Apps/Mail/MailTypes.h
)

set(MAIL_QML
  Apps/Mail/XakteirMail.qml
  Apps/Mail/MailSidebar.qml
  Apps/Mail/MailMessageList.qml
  Apps/Mail/MailThreadReader.qml
  Apps/Mail/MailComposer.qml
  Apps/Mail/MailSearchPanel.qml
  Apps/Mail/MailSettingsPane.qml
  Apps/Mail/MailAccountManager.qml
  Apps/Mail/MailShortcutSheet.qml
  Apps/Mail/SettingRow.qml
  Apps/Mail/MailDetailField.qml
)

# Qt modules: Core Gui Qml Quick WebEngineQuick WebSockets Sql Network Widgets
find_package(Qt6 REQUIRED COMPONENTS Core Gui Qml Quick WebEngineQuick WebSockets Sql Network Widgets)

target_sources(${PROJECT_NAME} PRIVATE ${MAIL_SOURCES} ${MAIL_HEADERS} ${MAIL_QML})

target_link_libraries(${PROJECT_NAME} PRIVATE
  Qt6::Core
  Qt6::Gui
  Qt6::Qml
  Qt6::Quick
  Qt6::WebEngineQuick
  Qt6::WebSockets
  Qt6::Sql
  Qt6::Network
  Qt6::Widgets
)
```

Note: `Sql`, `Network`, `Widgets` are required by this implementation but may
not be present in the current link line. Add them exactly as shown.

## main.cpp registration block (exact text)

Do NOT edit `Core/main.cpp`. Add the context property registration after
Store's registration:

```cpp
// Xakteir Mail
#include "Apps/Mail/MailEngine.h"
{
  xakteir::mail::MailEngine *mail = new xakteir::mail::MailEngine(engine);
  engine.rootContext()->setContextProperty("MailEngine", mail);
  QObject::connect(engine, &QQmlApplicationEngine::quit, mail, &xakteir::mail::MailEngine::shutdown);
  qmlRegisterUncreatableType<xakteir::mail::Folder>("Xakteir.Mail", 1, 0, "MailFolder", "enum only");
  qmlRegisterUncreatableType<xakteir::mail::Category>("Xakteir.Mail", 1, 0, "MailCategory", "enum only");
}
```

Include `MailEngine.h` and wire `shutdown()` to `QQmlApplicationEngine::quit`.
Also ensure QML plugins for WebEngineQuick/WebSockets are available if
packaging.

## firestore.rules block (exact text, DO NOT EDIT firestore.rules)

The parent/owning agent controls `firestore.rules`. The Mail feature requires
the following (documented here for that agent). Paths are the real ones built
by `src/lib/mail/schema.ts` (`MAIL_ROOT = "mail"`, `MAIL_COLLECTIONS`) and by
`src/lib/mail/server.ts` (`mailRef` → `users/{uid}/mail/{collection}/{id}`):

```text
// Mail routes read/write these paths:
// - users/{uid}/mail/settings/main        (singleton document; NOT a collection)
// - users/{uid}/mail/accounts/{id}
// - users/{uid}/mail/messages/{id}
// - users/{uid}/mail/threads/{id}
// - users/{uid}/mail/labels/{id}
// - users/{uid}/mail/drafts/{id}
// - users/{uid}/mail/attachments/{id}
// - users/{uid}/mail/receipts/{id}
// - users/{uid}/mail/templates/{id}
// - users/{uid}/mail/signatures/{id}
// - users/{uid}/mail/events/{id}
// - users/{uid}/mail/rules/{id}
// - users/{uid}/mail/counters/revision   (server-owned; clients never push)
// - users/{uid}/auth_accounts/{id}        (shared vault; Authenticator owns write)
//
// There is no `users/{uid}/mails/**` or `mailThreads/**` path; the subtree is a
// single `mail` document whose subcollections are named above.

// Rules summary:
// - Read/write own subtree `users/{uid}/mail/{collection}/{id}` for every
//   collection in MAIL_COLLECTIONS except `counters` (server-owned, read-only).
// - `mail/counters/revision` is read-only to clients; only the Admin SDK
//   (POST /api/mail/sync) advances it.
// - `auth_accounts`: peer read only where the entry's `mailPurpose` matches the
//   requested purpose; write only by the Authenticator. Mail never deletes.
// - The sync/send/decrypt/attachments routes use the Admin SDK, which bypasses
//   security rules; the uid in the path is the authorisation check there.
// - Attachments are referenced by id; bytes are uploaded/downloaded through
//   the API (@/lib/mail/storage + Firebase Storage), never written to Firestore.
```

This matches `src/lib/mail/schema.ts` (`MAIL_ROOT`, `MAIL_COLLECTIONS`,
`SYNCABLE_COLLECTIONS`, `SERVER_OWNED_FIELDS`).

## Vault API (documented)

- `GET /api/mail/vault` → returns allowlisted references only (`{credentials:[{id,service,account,website,purpose}]}`), no secrets.
- `POST /api/mail/vault` → writes reference/metadata (never invents a password).
- `GET /api/mail/vault/[credentialId]` → returns `{secret, purpose, credentialId}` for the authenticated owner; this is the only route returning a secret. `MailEngine::resolveCredential` and the decrypt pass read `secret` (with `value`/`password` fallbacks for older writers).
- `PATCH /api/mail/vault/[credentialId]` → re-purpose/metadata only.
- `DELETE /api/mail/vault/[credentialId]` → refuses if linked to mail accounts (peer: Authenticator owns lifecycle; Mail does not delete vault entries).
- `POST /api/mail/send` → persist-before-network, idempotency header `Idempotency-Key`, real attachment bytes via `@/lib/mail/storage`, MIME via `buildMimeMessage`, returns verdict/receipt.
- `POST /api/mail/sync` → wire mirrors `sync-client.ts` exactly (cursor advanced last; optimistic columns preserved; server-owned fields stripped).
- `POST /api/mail/attachments` → real Firebase Storage upload; marks the draft/message `hasAttachments`. `GET` streams/redirects a signed URL.
- `POST /api/mail/decrypt` → returns cipher envelopes only (never plaintext, never a key) so the desktop can verify + decrypt locally.

See `src/app/api/mail/vault/route.ts`, `src/app/api/mail/vault/[credentialId]/route.ts`, `src/app/api/mail/send/route.ts`, `src/app/api/mail/sync/route.ts`, `src/app/api/mail/attachments/route.ts`, `src/app/api/mail/decrypt/route.ts`.

## End-to-end decrypt (native, by hand)

`MailEngine::decryptThreadMessage(threadId)` runs a real three-hop pass. No plaintext is ever produced server-side and no key is ever sent to the server:

1. Collect encrypted message ids from the local cache (`MailMessageData::isEncrypted`).
2. `POST /api/mail/decrypt { messageIds }` → per message `{id, iv, ciphertext, plaintextHash, keyId, aad, version}`. The route re-derives `aad` from the stored headers with `aadForMessage` (`src/lib/mail/crypto.ts`), so it always matches encrypt time.
3. `GET /api/mail/vault` → scan for `purpose === "mail-aes-key"`; prefer the entry whose `account` equals the mailbox address, else the first such entry.
4. `GET /api/mail/vault/{id}?purpose=mail-aes-key` → `{secret}`, the base64 32-byte AES-256 key. It lives only in a C++ local for the length of the pass.
5. Per message: split the last 16 bytes of `ciphertext` as the GCM tag (WebCrypto appends it; `MailCrypto` stores it separately), decrypt with `iv` + `aad`, verify `plaintextHash` (SHA-256 of the plaintext) when present, then parse the `{ text, html }` JSON envelope.
6. Emit `threadDecrypted(threadId, bodies)`. `bodies` carries `{id, bodyText, bodyHtml}` on success and `{id, decryptError}` on failure. Plaintext is memory-only; SQLite keeps the encrypted rows.

The reader (`MailThreadReader.qml`) swaps plaintext into the open thread in `onThreadDecrypted`; a failed message renders its reason in place and keeps its encrypted flag. `abortDecrypt` routes every failure (session expired, no key linked, bad key, tampered body) through `MailEngine.lastError` and emits an empty pass so the banner can be retried.

## Web changes

- `src/lib/mail/storage.ts` (new, server-only) — Firebase Admin Storage helper. Not exported from `src/lib/mail/index.ts` (client-importable barrel).
- `src/lib/mail/types.ts` — added `folder: MailFolder` to `MailMessage`, plus `idempotencyKey`, `deliveryAdapter`, `sendResult`, `deliveredAt`, `rawBytes`.
- `src/app/api/mail/send/route.ts` — fixed duplicate declarations; uses `@/lib/mail/storage`; no unused imports.
- `src/app/api/mail/vault/*` — completed as specified.
- `src/app/api/mail/attachments/route.ts` (new) — real Storage upload/download.
- `src/app/api/mail/decrypt/route.ts` (new) — cipher-envelope read for native decryption (no plaintext, no key).
- `src/app/mail/page.tsx` — user-owned (2766 lines). No rebuild; integrate minimally at mount points if extending to use `/api/mail/*`.

## Shared platform integration (follow-up, owner-wired)

The VoltraMax platform layer (`Shared/Http/HttpClient.h`) is the documented single HTTP egress point and the only place bearer tokens should be attached. Today `MailEngine` and `MailSyncWorker` each own a `QNetworkAccessManager` and set `Authorization` themselves:

- This keeps Mail self-contained and correct in isolation, and no other native app consumes `HttpClient` yet (nothing in `Core/main.cpp` registers it).
- The migration is a follow-up for the parent agent, because it needs a single shared instance injected from `Core/main.cpp` (a file Mail does not own). When that instance exists, the switch is mechanical: replace `m_nam->get/post` with `HttpClient::get/post` + the `finished(response, context)` signal in `MailEngine::resolveCredential`, `decryptThreadMessage`/`fetchDecryptKey`, `sendMessage`, `downloadAttachment`, `requestVaultList`, and in `MailSyncWorker`'s request path. The `Authorization` header lines are then deleted, not moved.
- Do NOT add a second `QNetworkAccessManager` in any new Mail file; route through `m_nam` until the shared client lands.

## Env vars

- `NEXT_PUBLIC_FIREBASE_*` (existing) for web client.
- `FIREBASE_SERVICE_ACCOUNT_KEY` or ADC for Firebase Admin on API routes.
- `MAIL_SYNC_BASE_URL` (optional; Qt uses default or `Settings > Sync`).
- `XAKTEIR_MAIL_DOMAIN` = `mail.xakteir.com` (matches web).

## Crypto

- AES-256-GCM, 32-byte key, 12-byte nonce, 16-byte tag. `selfTest()` against NIST vectors, constant-time tag compare.
- Two envelope shapes meet here, deliberately:
  - Native encrypt (`MailCrypto::encryptFields`) keeps `tag` in its own field; AAD = `messageAad(internetMessageId)`.
  - Web encrypt (`src/lib/mail/crypto.ts`) appends the 16-byte tag to the ciphertext and binds a multi-field AAD via `aadForMessage` (`xakteir-mail:v1` + msg-id/from/to/cc/subject/date).
- The decrypt pass reads web envelopes: it splits the last 16 bytes off `ciphertext` as the tag, passes the server-derived `aad` straight through, and verifies `plaintextHash` (SHA-256 of plaintext) when present. Both paths are AES-256-GCM with a 12-byte nonce and the same key material.

## Schema

- `MAIL_SCHEMA_REVISION = 3` (web). `MAIL_NATIVE_SCHEMA_REVISION = 3` (Qt). Mismatched schema triggers recreation. Pending-mutation queue written to `.pending.json` sidecar before drop (server-unrebuildable).
- FTS5 over `messages_fts` (subject, bodyText, senderTokens, recipientTokens).
- Mutation queue with `has_pending_sync` recomputed.

## Deliberately unimplemented

- No web <-> Qt IPC bridge added beyond the existing HTTP routes.
- No native decode of key-derived (passphrase) bodies: only raw base64 32-byte `mail-aes-key` vault entries decrypt. A PBKDF2 passphrase path is not implemented.
- No cross-account key selection UI: the pass auto-picks the `mail-aes-key` entry matching the mailbox, else the first one.
- `firestore.rules` and `CMakeLists.txt`/`main.cpp` not edited (blocks provided as text). No `git add -A`, `reset`, or `stash`.
- Migration of `MailEngine`/`MailSyncWorker` from their private `QNetworkAccessManager` to `Shared/Http/HttpClient` is documented but not done (needs a shared instance injected from `Core/main.cpp`).
- No emojis in code; UI copy may use minimal symbols.
- Delays are real backoff/jitter only (exponential 1s–5min, full jitter), never to fabricate data.

## Sync wire (reference)

Body: `{cursor,surface,deviceId,limit,fullResync,requestDispatch,mutations,settings}`
Headers: `Authorization: Bearer ...`, `Idempotency-Key: deviceId:cursor`
Response: `{cursor,serverTime,changes,tombstones,advanced,hasMore,applied,rejected,cursorRewound}`
- Cursor advanced last.
- Optimistic columns (`isRead,isStarred,isPinned,snoozedUntil,scheduleAt`) preserved if local revision newer.
- Remote folder always wins on server-accepted changes.
- Field allowlist strips server-owned fields before push.
- Unauthorized/forbidden don't retry on a timer.Offline/RateLimited/ServerError retry with jitter.
- `toRouteError` returns `{status,body}`; `MailAuthError` 401/403 only.
