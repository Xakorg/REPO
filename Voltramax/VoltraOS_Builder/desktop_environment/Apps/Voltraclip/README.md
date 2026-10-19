# VoltraClip

Real screen recorder for VoltraMax built with Qt 6 and QML. This document is the hand-off contract: CMake, registration, launcher entry and server contract. Nothing in this README asks you to edit CMakeLists.txt, Core/main.cpp or firestore.rules - reproduce the blocks below as TEXT.

## Quick facts
- Location: `Voltramax/VoltraOS_Builder/desktop_environment/Apps/Voltraclip/`
- Platform: Windows-first (DXGI/D3D11, WASAPI, Media Foundation). Qt-driven UI.
- No mocks. Unavailable capabilities are stated honestly.
- C++ engines: 12 .h/.cpp pairs (27 files total, ~16042 lines) are real - do not rewrite.
- QML: 7 files >= 771 lines each.
- Server: `src/app/api/xakview/**` real endpoints (no mocks).
- Qt modules used by engines: Core, Gui, Qml, Quick, Network, WebSockets (QML preview provider uses Quick Image). QtMultimedia/QtConcurrent NOT linked in current CMake (documented below).

## File layout
```
Apps/Voltraclip/
  AudioMixer.cpp/.h, CameraCapture.cpp/.h, Compositor.cpp/.h, HotkeyManager.cpp/.h,
  ProjectStore.cpp/.h, PublishEngine.cpp/.h, RecorderTimeline.cpp/.h,
  ScreenCapture.cpp/.h, ScreenCapture_p.h, Thumbnailer.cpp/.h,
  VideoEncoder.cpp/.h, VoltraClipTypes.cpp/.h, VoltraPlaySupport.cpp/.h,
  VoltraclipEngine.cpp/.h, VoltraclipPreviewProvider.h
  Voltraclip.qml (1086), SourcePickerPanel.qml (859), CameraPanel.qml (1266),
  TimelineTrimmer.qml (1129), PublishDialog.qml (1028), SettingsPanel.qml (1121),
  ShortcutSheet.qml (771)
```

All QML driven by real accessors on VoltraclipEngine (context property `voltraclip`) exposing `.publish()`, `.camera()`, `.compositor()`, `.timeline()`, `.thumbnailer()`, `.store()`, `.encoder()`, `.audio()`, `.playSupport()`, `.hotkeys()`, `.hotkeyModel()`, and properties including `state, recording, paused, countdownRemaining, scheduledStart, elapsedText, captureBackend, previewLive, preflight, statusLine, lastError, projectTitle, markerCount, masterPath, thumbnailPath, videoSettings, audioSettings, pipSettings, watermarkSettings, annotationSettings, compositingSettings, displays, windows, cameras, audioInputs, sourceMode, selectedDisplay/Window/Camera/AudioInput, regionLeft/Top/Width/Height, honestSummary(), capabilityMatrix()`, plus mutators `recomputePreflight()`, `dropMarker()`, `exportTrimmed()`, `exportAudioOnly()`, `exportContactSheet()`, `saveProject()`, `applyVideoSettings()`, `applyAudioSettings()`, `applyPipSettings()`, `applyAnnotationSettings()`, `applyWatermarkSettings()`, `applyCompositingSettings()`, `setProjectTitle()`, `markers()`, `features()` metadata via engine where applicable.

## CMakeLists.txt - REQUIRED Qt modules (TEXT ONLY, do NOT edit)
Current CMake (desktop_environment/CMakeLists.txt lines 18, 115-125):
```cmake
find_package(Qt6 COMPONENTS Core Gui Qml Quick WebEngineQuick WebSockets Network REQUIRED)

target_link_libraries(VoltraOS PRIVATE
    Qt6::Core
    Qt6::Gui
    Qt6::Qml
    Qt6::Quick
    Qt6::WebEngineQuick
    Qt6::WebSockets
    # Network backs Shared/Http, the single HTTP egress point.
    Qt6::Network
)
```

Note: VoltraClip's capture/encode uses native Win32 (DXGI/D3D11, WASAPI, MF). It does NOT require QtMultimedia or QtConcurrent to be linked by this app in the current build. If you later enable QtMultimedia-backed camera paths, add `Qt6::Multimedia` and `Qt6::MultimediaQuick` and define `VOLTRACLIP_HAVE_MULTIMEDIA` in a guarded way. `QtConcurrent` is not used. Do NOT add these unless strictly necessary and keep changes consistent with existing build.

## Core/main.cpp - registration snippet (TEXT ONLY, do NOT edit)
Add registration for VoltraclipEngine and preview image provider. Also need `#include "Apps/Voltraclip/VoltraclipEngine.h"` and `#include "Apps/Voltraclip/VoltraclipPreviewProvider.h"`. Example (minimal):
```cpp
#include "Apps/Voltraclip/VoltraclipEngine.h"
#include "Apps/Voltraclip/VoltraclipPreviewProvider.h"
...
VoltraclipEngine voltraclipEngine;
engine.rootContext()->setContextProperty("voltraclip", &voltraclipEngine);

// Register live preview image provider (serves voltraclip-preview://frame)
VoltraclipPreviewProvider *previewProvider = new VoltraclipPreviewProvider(&engine);
engine.addImageProvider(QStringLiteral("voltraclip-preview"), previewProvider);
QObject::connect(&voltraclipEngine, &VoltraclipEngine::previewFrameReady,
                 previewProvider, &VoltraclipPreviewProvider::setFrame);
```

## Desktop.qml - appsModel entry (TEXT ONLY, do NOT edit)
Add pinned app entry (match existing style):
```qml
ListElement { name: "VoltraClip"; iconSource: "video"; iconColor: "#8b5cf6"; appType: "voltraclip"; launchFile: "Apps/Voltraclip/Voltraclip.qml" }
```

Notes: `Voltraclip.qml` resides under `Apps/Voltraclip/` and is loaded from that path in the desktop model; launcher path must match.

## Environment variables (server)
Set on server for `src/app/api/xakview/**`:
- `XAKVIEW_PUBLIC_ORIGIN` or `NEXT_PUBLIC_SITE_URL` (used to build absolute video URLs for local stream fallback)
- `XAKVIEW_UPLOAD_DIR` (local disk staging/published dir; `.voltraclip-uploads` by default)
- `FIREBASE_STORAGE_BUCKET` / `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` (if set, publish bytes to Firebase Storage at `xakview/<uid>/<videoId>/<name>`, else local Range-capable stream)
- Admin SDK configuration (for session cookie verification). Session auth uses `xak_session` cookie via `verifySessionCookie` falling back to `verifyIdToken`; fails closed (503) if Admin SDK unconfigured.
- YouTube OAuth: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` (optional depending on flow), `YOUTUBE_REDIRECT_URI`, `YOUTUBE_STATE_SECRET`, `YOUTUBE_OAUTH_FLOW` (default `pkce`; device flow fallback). Client secret/verifier never leave server; scopes `youtube.upload`, `openid`, `email`, `profile`.

## Xakview API routes (implemented)
- `POST/GET /api/xakview/upload` - initiate upload session; accepts flat body (title, description, visibility, durationUs, thumbnailBase64 at top level). Returns `uploadId`, `chunkBytes`, `totalChunks`, `receivedBytes`.
- `PUT/HEAD /api/xakview/upload/[uploadId]/chunk?index=N&offset=M` - append chunk; strict offset check (expects `offset == receivedBytes`), returns `receivedBytes`, `nextIndex`, `remainingBytes`, `percent`. 409 on mismatch. Idempotent/HEAD support as implemented.
- `GET/DELETE/PATCH /api/xakview/upload/[uploadId]` - session state/ops.
- `POST/GET /api/xakview/upload/[uploadId]/complete` - finalize; verifies byte counts (declared vs disk), checks MP4 ftyp, publishes (Storage or local stream), writes Firestore `videos` doc in exact web schema; idempotent; 409 on size mismatch with `receivedBytes/totalBytes/remainingBytes/nextIndex`.
- `GET /api/xakview/video/[videoId]/stream` - Range/206/304/416 capable stream for local delivery.
- `POST /api/xakview/youtube/token` - actions: `authoriseUrl`, `exchange`, `devicePoll`, `status`, `disconnect`. PKCE/device flows; tokens stored server-side.

Firestore collections: `xakview_uploads`, `videos`, `xakview_thumbnails`. `videos` doc shape matches `src/app/xakview/page.tsx`/`studio/page.tsx`.

## PublishEngine contract (client)
- Target enum: `Xakview = 0`, `YouTube = 1`.
- Signals: `busyChanged`, `progressChanged`, `uploadFinished(Target,bool,QString,QString)`, `errorOccurred`, `statusMessage`, `sessionChanged`, `youtubeChanged`, `baseUrlChanged`, `timeoutChanged`, `youtubeAuthorisationRequired(QString)`. (No `stateChanged`.)
- Methods: `startUpload(target, filePath, metadata)`, `pauseUpload()`, `resumeUpload()`, `cancelUpload()`, `retryUpload()`, `preflightUpload(target, filePath)`, `verifySession()`, etc. Sends flat metadata to server (PublishDialog builds `title,description,visibility,tags,durationUs,width,height,frameRate,thumbnailBase64`).
- Xakview path: POST `/api/xakview/upload`, PUT chunk with `?index&offset` + `Cookie`, `X-Upload-Offset`, POST `/api/xakview/upload/{id}/complete` with `totalBytes,chunkCount`.

## VoltraPlay VMX contract
- VoltraPlaySupport exposes handheld ceilings: `captureCeilings`, `disabledFeatures`, `substitutions`, `maxWidth/Height/FrameRate/VideoBitrateKbps/AudioBitrateKbps`, `memoryBudgetMb`, `stagingBudgetMb`, `codecs`, availability flags, and `hotkeyCeiling()` (in-app/global). 
- Global hotkeys may be unavailable on handheld (sandboxed) - UI states honestly. Cartridge: `cartridgeLoadingEnabled`, `cartridgeDisabledReason`, manifest/validation. Sync fields present.
- Recordings published to Xakview appear in web/Xakview and VoltraPlay via the same `videos` collection; VMX/handheld constraints applied per VoltraPlaySupport ceilings when running on handheld.

## Honest capability matrix
Expose via `voltraclip.capabilityMatrix()` and render in SettingsPanel. Matrix reflects real platform: DXGI duplication, WASAPI loopback, MF encoder, camera (QtMultimedia optional), global hotkeys (Windows RegisterHotKey; may fail if held by another app), network reachability, storage free space. No capabilities are simulated.

## Deliberate omissions
- No web app changes (publish TO `src/app/xakview/` which already exists).
- No edits to `CMakeLists.txt`, `Core/main.cpp`, `firestore.rules` - document as TEXT only.
- No mocks: no pretend recording button; unavailable features hidden/stated honestly.
- No git commit/push/add -A/reset/stash.
- No emojis in code; emojis OK in UI copy.
- QtMultimedia/QtConcurrent not linked; document as text.
- Preview uses `voltraclip-preview://frame` image provider (registered in main.cpp) - CameraCapture::lastFrame() not QML-reachable; CameraPanel shows placement diagram from `compositor.pipRect()` instead of faking second feed.
- Compositor.strokeTools() drives tool picker directly.
- Settings use copy-and-patch helpers to avoid resetting unexposed keys.

## Line counts (owned Voltraclip QML/C++)
QML: Voltraclip.qml 1086, SourcePickerPanel.qml 859, CameraPanel.qml 1266, TimelineTrimmer.qml 1129, PublishDialog.qml 1028, SettingsPanel.qml 1121, ShortcutSheet.qml 771 (all >=771). C++ total ~16k+ across 27 files.

## Handover checklist
1. Add Voltraclip sources to CMakeLists.txt (Apps/Voltraclip/*.cpp, *.h, QMLs) and include dirs - TEXT in README only (don't edit).
2. Register VoltraclipEngine + VoltraclipPreviewProvider in main.cpp - TEXT only.
3. Add Desktop.qml appsModel entry - TEXT only.
4. Ensure server routes deployed (done: xakview routes + _shared). Configure env vars.
5. Verify preview image provider registration connects `previewFrameReady` -> `setFrame`.
6. Test: start recording -> preview live via provider; publish to Xakview uses flat metadata; resume on mismatch returns correct nextIndex; local stream serves Range.
