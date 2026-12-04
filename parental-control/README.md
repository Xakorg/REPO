# Xakteir Family Control

The remote half of VoltraOS Parental Controls: a single-file website
(`index.html`) that opens on an iPhone, iPad, any phone or any browser and
really controls the laptop's parental settings.

## Two honest modes

**Setup code (no account, works offline).**
The laptop's Parental-wizard produces a `VMX1-...` setup code (and a QR of
it) on the Finish screen. Paste that code here and every setting is decoded
locally with the same scheme `OOBEManager.cpp` writes (compact JSON,
base64url, `VMX1-` prefix). Change anything, press *Generate setup code*,
and type or scan the result back on the laptop's "Have a setup code?"
panel. The QR is drawn client-side by a real QR encoder in this file (byte
mode, EC level M, versions 1-10) — no image service, no network needed.

**Family sync (signed in).**
Sign in with the same Xakteir/Google account the laptop used. Controls live
in Firestore at `parental/{uid}` and both ends read and write that
document; approval requests the laptop raises arrive in
`parental/{uid}/requests` (status `pending`) and are approved or denied
with one tap. The Firebase config is the exact one the main site uses
(`src/firebase/config.ts`) — one project across web, phone and laptop. If
the security rules refuse a read or write, the page shows the server's real
error; it never claims a save that did not happen.

## Deploying

It is a static file with no build step. Any of these works:

```bash
npx serve parental-control          # local preview
firebase deploy --only hosting     # from a firebase project root
# or drop index.html on any static host (GitHub Pages, Netlify, a NAS...)
```

## Firestore rules needed for family sync

The document is per signed-in family (keyed by the parent's UID), so only
the signed-in family may touch it — a rule set like this is required for
the cloud mode to function:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /parental/{familyId} {
      allow read, write: if request.auth != null
                         && request.auth.uid == familyId;

      match /requests/{requestId} {
        allow read, update: if request.auth != null
                            && request.auth.uid == familyId;
        // The laptop creates requests with its own authenticated session.
        allow create: if request.auth != null;
      }
    }
  }
}
```

`firestore.rules` in the repo root is not modified by this site — deploying
these rules is a deliberate administrator action.

## How the laptop writes approval requests

When "Ask a parent first" is on, a VoltraOS session attempting to install a
game or app writes a document to `parental/{familyId}/requests` with:

```json
{
  "child": "Mia",
  "item": "VoltraPlay: Kerbal-ish",
  "status": "pending",
  "requestedAt": "<server timestamp>"
}
```

and then waits. Answering here writes `status: approved|denied` and
`resolvedAt`; the laptop sees the change on its next check.

## What this page does not do

It does not enforce anything itself — enforcement (bedtime lock, screen-time
countdown, Game Hub visibility, approval gating) is done by VoltraOS on the
laptop. This page is the remote control, not the lock.
