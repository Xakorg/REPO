# BandForge Web Catalog

Read-only Firebase Hosting catalog for the BandForge Android app and Mi Band 8 bundles.
No framework, no bundler, no npm install, no build step.

## What the site does

- **Five feature tabs** that mirror the Android app: dashboard, watchfaces, BDFOS apps, PC
  bridge, and setup.
- **Download catalog** for creator-made `.bin` bundles with search, All / Watchfaces (.bin) /
  BDFOS Apps filters, and Newest / Most Downloaded / Name sorting.
- **192x490 canvas previews**, verified badge, author, version, downloads, and a direct
  `.bin` download per card.
- **Bundled fallback catalog**: the containers in `public/downloads/` are committed, so
  every listing stays downloadable when Firestore or the gstatic CDN is unreachable.

## What the site does not do

- No sign-in, no account button, no upload studio, no publish flow.
- No report form, no moderation queue.
- No QR generator, no `bandforge://` pairing link, no browser auth-key parsing.
- No writes of any kind: `firestore.rules` and `storage.rules` deny every write.

Pairing, key extraction, and flashing happen only inside the Android app. The 16-byte band
auth key never reaches the browser.

## Quick start

```bash
cd BandForge/web-store
npx firebase serve   # or: npx serve public
```

Open `http://localhost:5000` (or the port the tool prints).

## Firebase project

- **Project ID**: `bandforge-47576`
- **Web API key**: `AIzaSyA1plFouJxHdnch6SKJ2wT654CKrfC3B3k`
- **Auth domain**: `bandforge-47576.firebaseapp.com`
- **Storage bucket**: `bandforge-47576.firebasestorage.app`
- **App ID**: `1:547568996265:web:62aa207db5ae7412097eb8`

The browser SDK is the modular v10 build loaded from
`https://www.gstatic.com/firebasejs/10.14.1/`. The site only calls
`collection('store_items')` with `orderBy('createdAt', 'desc')` and `limit(80)`.

## Binary contract (enforced by validator, Android patcher, and desktop tools)

| Field | Value |
|-------|-------|
| File size | **638121 bytes** exactly |
| Magic (offset 0x00, LE) | `0x1234A55A` |
| JS slot | `0x2CF56` - `0x2F6BD` (10087 bytes, pure ASCII, space-padded) |
| Trailer (offset 0x2F6BD) | `44 1E 00` (3 bytes, must remain untouched) |
| JSON tokens | 7 x `BANDFORGE_*_JSON`, each immediately followed by `[]` |

## Project structure

```
web-store/
├── public/
│   ├── index.html          # Read-only shell: features, catalog, app download
│   ├── app.js              # Entry point (ES module)
│   ├── css/
│   │   ├── tokens.css      # Design tokens (Obsidian & Neon Emerald)
│   │   └── styles.css      # All styles
│   ├── js/
│   │   ├── backend.js      # Read-only Firebase adapter (v10 from gstatic)
│   │   ├── store.js        # Catalog cards, filters, search, sort, downloads
│   │   ├── mockups.js      # Interactive Android + watch mockups
│   │   ├── preview.js      # 192x490 canvas preview renderer
│   │   ├── validator.js    # Binary validator (browser + Node)
│   │   ├── demo-catalog.js # Bundled catalog for offline use
│   │   └── ui.js           # Shared DOM utilities
│   └── downloads/
│       ├── bdfos-1.0.bin
│       ├── salah-dublin.bin
│       ├── clicker20.bin
│       ├── xiaomi-band-8-little-dinosaur.bin
│       ├── jump-jump-v1.0.bin
│       ├── mb8-bird-1.0.0.bin
│       └── mb8-100f-1.0.0.bin
├── tests/
│   └── validate.test.js    # Node built-in tests for the validator
├── firebase.json           # Hosting, headers, CSP
├── firestore.rules         # store_items: public read, deny all writes
├── storage.rules           # bins/ + previews/ + apk/: public read, deny writes
├── package.json            # `npm test` runs validator tests
└── README.md
```

## Tests

```bash
cd BandForge/web-store
npm test          # or: node tests/validate.test.js
```

All 14 validator tests must pass (size, magic, trailer, ASCII slot, token count, SHA-256).

## Deploy

```bash
cd BandForge/web-store
firebase login
firebase use bandforge-47576
firebase deploy --only hosting,firestore,storage
```

New listings are published from the Firebase console or a separate admin tool. There is no
public write surface to deploy.

## Adding a creator bundle

1. Validate the file: `node -e "require('./public/js/validator.js')"` or open the site and run
   the bundled validator test.
2. Copy the container into `public/downloads/<english-slug>.bin`.
3. Add it to `public/js/demo-catalog.js` (offline fallback) and insert a matching
   `store_items` document in Firestore for the live catalog.
4. Redeploy hosting. Keep the original filename out of the URL: use an English slug.

## Design system

- **Background**: `#0B0F0E`
- **Surface**: `#131A18` with `#1F2E29` border, `16px` radius
- **Primary**: `#10B981` (emerald) / `#34D399` (mint)
- **Secondary**: `#F59E0B` (gold)
- **Danger**: `#EF4444` (crimson)
- **Text**: `#F3F4F6` / `#9CA3AF`
- **Fonts**: Inter + Space Grotesk (Google Fonts, system fallback)

## Required element IDs (enforced by `check-repo.js`)

- `store-grid` - catalog listing container
- `search-input` - search field
- `mockups` - five-tab feature showcase

`upload-modal`, `auth-key-modal`, `account-button`, and `report-modal` must stay absent;
the checker fails the build if any of them reappear.

## Required strings (enforced by `check-repo.js`)

- `0x1234A55A`
- `638121`
- `0x2F6BD`
- `bandforge-47576`

## No build step

Every module is a native ES module. Firebase v10 loads from gstatic at runtime. There is no
`node_modules`, no transpile step, and no bundler.

## License

Proprietary - BandForge v1.0
