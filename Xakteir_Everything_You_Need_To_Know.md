# ðŸŒŸ Xakteir: Everything You Need to Know ðŸŒŸ

Welcome to the definitive guide to the Xakteir ecosystem! This file contains an exhaustive list of all the applications, tools, and features that make up Xakteir.

## About
About is an informational page showcasing the Xakteir vision, early access release status, feedback channels, and founder team profiles.
         FEATURES
         - Displays project story and mission statement
         - Showcases founder profiles and team background
         - Provides early access version badge and link to submit anonymous feedback

## Admin
Admin is a comprehensive management dashboard for platform operators to handle support tickets, user administration, automod rules, system analytics, and live event broadcasts.
         FEATURES
         - User management system for banning users, resetting passwords, managing admin permissions, and adjusting coin balances
         - Support ticket resolution tool and platform analytics tracking total users, message counts, and credit balances
         - System broadcast publisher, auto-moderation rules management, and live World Cup event notification controls

## AI Chat
- **Xakteir Labs (`labs.xakteir.com`):** Experimental R&D sandbox containing Knowledge Engine 2.0, AI Voice Synthesizer, 3D Quantum Matrix Simulator, Holographic Spatial Web, and Xak Code AI Sandbox.
- **Knowledge Engine 2.0:** AI study & research hub with article synthesis, interactive flashcards, topic mind-maps, and AI quiz engine.
- **2FA Auth & Discord-Style Profile/Settings:** Overhauled Auth with 2FA verification step. Clean separation between `/profile` (identity, cosmetics, bio, badges) and `/settings` (2FA choices, security, linked accounts, notifications, themes).

- **Xakteir Mail:** Smart webmail client with 30 supercharged features including AI thread summarizer, AI smart replies, scheduled send, rich signature studio, read receipts, templates, voice dictation, and mail analytics.


- **Xak AI:** Conversational AI assistant with 30-feature supercharged suite, resilient zero-downtime chat engine, smooth 12-point animated icon, and dynamic browser favicon!





         FEATURES
         - Multi-session AI chat assistant with prompt presets, persistent history, and message clipboard tools
         - Interactive embedded widgets including Multi-File Code Execution Sandbox, Data Analytics Charts, Procedural Canvas Studio, 3D Shader Playground, RPG Dungeon Engine, AI Math Solver, Code Snippet Vault, Jest Test Synthesizer, Audio Memo Transcriber, Web Intelligence Agent, Task Board Generator, and Code Refactoring Workbench
         - Deep ecosystem integrations with XakDrive, XakNotes, XakMail, and XakCalendar directly from chat
         - Zero-knowledge Ghost Encrypted Session Vault with auto-destruct timer and client-side E2EE
         - Custom Personas & System Prompt Studio, 100+ Prompt Template Library, Context Memory Vault, and Command Palette (Ctrl+K)
         - Speech-to-text voice input, text-to-speech audio output playback, floating Picture-in-Picture Mini Assistant, and PDF document parsing


## Apps
Apps serves as the central launcher and directory for discovering and accessing all tools and applications within the Xakteir ecosystem.
         FEATURES
         - Responsive grid showcasing all core ecosystem apps with quick-launch links
         - Real-time maintenance and lock status checking using Firestore system config
         - Feature badges and descriptive summary cards for every platform tool

## Archive
Archive is a cloud history viewer for searching, inspecting, restoring, or permanently deleting archived documents, code snippets, and images.
         FEATURES
         - Browsing and searching of up to 50 recent archived documents, code snippets, and image files
         - Single-click item restoration back to original locations or permanent deletion
         - Memory Guard statistics card displaying total backup counts and automated save frequency

## Art
Art is a creative studio providing AI-powered text-to-image generation alongside an interactive digital drawing canvas.
         FEATURES
         - AI image generation from text prompts using Imagen with custom aspect ratio selection
         - Interactive HTML5 drawing canvas with customizable brush color presets, brush size controls, and mouse/touch drawing support
         - Cloud storage integration allowing direct upload and saving of generated art and canvas sketches to XakDrive

## Auth
Auth is the centralized authentication portal managing user sign-in, sign-up, Google OAuth, and two-factor authentication workflows.
         FEATURES
         - Multi-step sign-in and sign-up wizard supporting email/password and Google OAuth authentication
         - Account registration validation with username selection, profanity checking, and 2FA TOTP verification
         - Local credential vault management and password reset email recovery flow

## Authenticator
Authenticator is a zero-trust two-factor authentication code generator and encrypted password manager.
         FEATURES
         - Real-time 30-second TOTP code generator compatible with standard Base32 secrets
         - Encrypted password and account vault protected by a 6-digit Master PIN
         - Identity management tab for storing personal identity details, credentials, and backup recovery codes

## Buddy
Buddy is a virtual pet simulation app where users adopt, feed, play with, and level up digital animal companions.
         FEATURES
         - Virtual pet adoption system supporting cats, dogs, rabbits, and ghosts
         - Interactive pet care controls for feeding, playing, tracking hunger and happiness stats, and leveling up
         - Community discovery page to view virtual pets owned by other platform members

## Calculator
Calculator is a mathematical calculation tool with real-time expression evaluation, keyboard shortcuts, and cloud history sync.
         FEATURES
         - Full mathematical operator keypad with real-time evaluation preview and keyboard shortcut listeners
         - Cloud history synchronization saving up to 50 previous calculation entries to Firestore
         - Single-click calculation history clearing and entry inspection

## Calendar
Calendar is a scheduling and goal-planning tool for managing deadlines, categorizing targets, and tracking sub-milestone completion.
         FEATURES
         - Full month grid view with date selection and month navigation controls
         - Goal creation with category tagging (work, personal, health, learning) and target deadline dates
         - Sub-milestone checklist management with dynamic progress percentage tracking

## Challenge
Challenge is a visual bot-protection captcha page (XakCaptcha) that verifies human users through interactive icon selection.
         FEATURES
         - Interactive icon grid challenge requiring users to identify a target Sparkles icon among randomized bot and bug icons
         - Sitekey URL query parameter verification with automatic reshuffling on failed attempts
         - Cross-window verification message postMessage dispatcher sending authentication tokens to parent windows

## Chat
Chat is the Xakteir real-time messaging platform at `/chat` â€” one-to-one DMs, multi-channel community servers, group voice and video, and a growing suite of social features.
         FEATURES
         - Scheduled Messages
         - Glassmorphic UI
         - Threaded Conversations
         - Real-time 1-to-1 direct messaging and multi-channel community server communication
         - High-definition group voice and video calling with screen sharing, live captions, and noise suppression
         - AI messaging features including conversation summarization, catch-up notes, auto-moderation, and smart reply suggestions
         - Chat Mini-Games (five fully playable in-channel games â€” Tic-Tac-Toe, Rock-Paper-Scissors, Trivia, Wordle, and Dice â€” backed by real Firestore state at `games/{gameId}`; launch from the composer's games bar or with `/game <tictactoe|rps|trivia|wordle|dice>`)
         - Collaborative Drawing Canvas (multi-user live sketch board with shared strokes and live cursors stored at `servers/{serverName}/canvases/{channelId}/strokes` and `/cursors`; open with `/canvas`)
         - Credits & Rewards (daily check-in streak, credit balance stored at `users/{uid}/credits`, transaction ledger at `users/{uid}/transactions`, and a global leaderboard at `servers/global/leaderboard/{uid}`)
         - Cosmetics Store (spend credits on auras, nameplates, hats, pets and banners; purchases and the equipped loadout persist at `users/{uid}/cosmetics/profile` and debit the shared credits document)
         - Advanced Message Search (Ctrl+K palette with message/user/channel/server scopes, type and date filters, pinned/reaction/link filters, fuzzy matching, and saved presets plus search history per user)
         - Xakteir Chat Desktop (`.exe`) â€” a deliberately thin Electron shell that embeds the online chat and adds only two things: it stays online in the system tray so messages keep arriving, and it raises a native notification plus a polished always-on-top quick-reply card. Build with `npm run electron:build:chat`.


## Classroom
Classroom is an educational portal connecting teachers, students, and parents for class management, assignment tracking, and grade reporting.
         FEATURES
         - Role selection system providing tailored dashboard views for Teachers, Students, and Parents
         - Class creation with unique 6-digit join codes for teachers and code-based class enrollment for students
         - Assignment creation, answer submission tracking, and student scoring interface

## Contact
Contact is a support communication tool for submitting direct feedback and inquiry messages to platform administrators.
         FEATURES
         - Direct support message form linked with user XakID and saved to Firestore contact records
         - Support registry overview explaining in-app notification response procedures
         - Dedicated support response time indicator and admin support status display

## Dev Centre
Dev Centre is a developer console for creating workspace projects, configuring auth services, deploying functions, and managing cloud infrastructure.
         FEATURES
         - Developer account promotion and workspace sandbox project creation
         - Integrated developer tools for databases, auth providers, edge config, functions, webhooks, and crashlytics
         - Project context switcher for toggling between active developer environments
         - Xakteir Dev Mail dashboard for custom domain email routing, inbound inbox management, outbound sending, and DNS verification

## DNS
DNS is an administrative domain nameserver management console for registering domain zones and configuring DNS resource records.
         FEATURES
         - Domain zone management for registering and listing custom domain names
         - DNS record management supporting A, AAAA, CNAME, MX, TXT, and NS record creation and deletion
         - TTL configuration controls and nameserver status monitoring

## Download Desktop
Download Desktop is an installation landing page for setting up native desktop shortcuts and downloading the Xakteir desktop app suite.
         FEATURES
         - Desktop app shortcut creation triggered via Electron IPC bridge integration
         - Application showcase displaying features for Xak AI, Xakteir Hub, Xakchat, and Xakteir Suite
         - Environment detector checking Electron desktop runtime vs standard browser view

## Drive
A cloud and local file management system featuring folder organization, file preview/editing, secure PIN vault, file sharing, and 3D knowledge visualization.
         FEATURES
         - Cloud & local directory syncing with IndexedDB and Vercel Blob / Firebase storage.
         - File management including starred items, trash/recycle bin, PIN-protected vault, and folder color customization.
         - Multiple view modes (Grid, List, 3D Knowledge Graph) with built-in file previewing and Monaco code editor.

## Feedback
An anonymous feedback and review platform where users can submit star ratings and comments to share feedback about the platform.
         FEATURES
         - Interactive star rating submission with real-time hover feedback.
         - Optional text review submission saved to Firebase Firestore.
         - Community reviews feed displaying recent anonymous ratings and feedback comments.

## Forms
A custom form builder and responder tool for creating, customizing, publishing, and collecting responses for online forms and surveys.
         FEATURES
         - Interactive question builder supporting text, paragraph, multiple choice, checkboxes, dropdown, rating, and date inputs.
         - Custom theme color styling, dynamic previewing, and public response page generation.
         - Real-time response submission logging and form field validation.

## Game
A game host layout and runner wrapper that executes individual web games within a responsive container with fullscreen controls and game details.
         FEATURES
         - Game iframe/canvas runner with fullscreen toggle and bottom action control bar.
         - Integrated Xakchat sidebar for live game chat and community game discovery.
         - Details navigation panel including overview, user reviews, and game achievements tabs.

## Games
A PlayStation console-style game hub and library for browsing, launching, favoriting, and searching web games.
         FEATURES
         - Interactive console media carousel with animated artwork previews and quick game launcher.
         - Filterable game library supporting search queries, recent games, favorites, and community custom games.
         - Integrated global player leaderboards and persistent local theme settings.

## Installer
A native Windows setup wizard simulator that guides users through configuring options and installing/launching the Xakteir Desktop Pro application.
         FEATURES
         - Multi-step installation wizard simulating authorization, destination folder selection, and startup shortcut options.
         - Real-time animated installation progress bar with phase logs and feature status badges.
         - Installation completion handler saving persistent installation state to local storage.

## Learn-Pro
A Blooket-style gamified learning and trivia quiz platform where users create, host, join, and play interactive quiz question sets.
         FEATURES
         - Live room code session joining and game host launcher.
         - Quiz kit discovery gallery, filterable subject categories, and custom quiz set creator.
         - "Blook" avatar collectible market with rarity tiers and player level/energy tracking.

## Lock Screen
The stage every VoltraOS boot lands on after setup â€” six QML files (800â€“4320 lines each) in `Voltramax/VoltraOS_Builder/lock_screen`, running at 1920Ã—1080 and scaled uniformly into any window, all bound to the shared `platform/VoltraSystem` backend.
         FEATURES
         - **Stage:** oversized clock with date/week/day-of-year and greeting, wallpaper gradients chosen by preference (auto follows time of day), deterministic twinkling star field, network/battery chips, seconds + the auto-lock rule the stage obeys, and a footer with device/language/timezone.
         - **Account switcher:** one chip per local account (role badge for admins) plus a guest tile when policy allows â€” picking one runs the real `selectUser`/`enterGuestSession` and prints the backend's verdict; credential entry follows the chosen account.
         - **Four credential modes:** PIN keypad, password with a hold-to-show reveal, drawing pattern, and biometric button â€” hardware keyboard (digits/Backspace/Enter) supported, failed attempts counted with the escalation ladder (3 â†’ 30 s, 5 â†’ 2 min, 10 â†’ 15 min, cooldown persisted as an absolute deadline that survives reboot), credentials stored only as salted SHA-256 digests.
         - **Glance panel:** live notification queue with a privacy preview filter, media transport, battery telemetry, sleep/restart/shutdown with a parental-PIN gate on child sessions, appearance sliders (text size, motion incl. reduce-motion, accent swatches), Xak AI policy (wake word, voice budget, child-friendly), family screen-time/bedtime controls, Wi-Fi scan with signal levels and connection log, security switches (Find My Device, location, encryption, telemetry), and the timestamped failed-attempt log.
         - **Weather card:** Open-Meteo live conditions (current + 12-hour strip + 7-day outlook) with ipwho.is IP geolocation or a pinned city, a Canvas wind rose, UV band scale, sunrise/sunset daylight bar, Â°C/Â°F toggle, and honest error lines with retry â€” no API keys, no fake data.
         - **Xak AI voice bar:** wake-word listening on a real SAPI 5 thread, editable wake word, a command shelf mapped to real actions (say the time, weather, screen time, start the timer, lock), backend countdown timer with presets, microphone meter reading the real input level, and spoken feedback through Windows TTS.
         - **Live weather scene background:** the static gradient is replaced by a real animated world once the forecast lands â€” the actual sunrise/sunset drive the sky light, sun arc, moon, stars and cloud drift on the clock; the WMO code picks one of **ten locations** (beach, hill, park, square, foggy lighthouse, street, snowyard, interior, windy meadow, heavy-snow ski slope), each with characters (a swimmer, an umbrella walker, a kite flyer, pecking pigeons, a sweeping lighthouse beam, a snowman that grows with the snow cover, someone watching the storm from the window) and a night variant; **every location then rotates through 2â€“3 of its own little stories about a minute apart** (shore fishing, a beach volleyball rally, a tent camp, an observatory dome, dog walkers, a duck pond, the market, a night bistro, a forest road with a passing car, a foggy harbour crane, a snowball fight, path shovelling, the night bus, a late cyclist, a reading chair, a child at the window) â€” crossfading the same way weather changes do; a **global life layer** (a bird flock trading leads, wheeling gulls, a night plane with a strobe, a hot-air balloon on warm clear days, leaves skidding in the wind) crosses every outdoor sky; precipitation, snow cover and wet ground fade between states instead of cutting, and the location itself only crossfades when the weather family truly changes â€” with no forecast yet, the honest static wallpaper simply stays.
         - **Hand-off:** on unlock the stage fades and creates `qrc:/Desktop.qml` when the host carries the desktop (VoltraOS.exe), or closes itself on the standalone `VoltraLock` host; a notification toast surfaces the newest real queue entry while locked.
         - **Hosts:** standalone `VoltraLock` target (`lock_screen/CMakeLists.txt` + `main.cpp` + `lock.qrc`, SAPI + Qt Multimedia linked in) and the desktop host (same six files aliased at the root prefix of `Core/resources.qrc`).

## Mail
A webmail and inbox client featuring smart email classification, Gmail integration, AI composition assistance, and email management tools.
         FEATURES
         - Smart Inbox tab classification (Primary, Social, Promotions, Notifications, Finance) with optional Gmail integration.
         - AI-assisted writing tools including tone analysis, quick response generation, email summary, and translation.
         - Rich text composer with attachments, custom signature builder, email templates, and mail merge capabilities.

## Map
An interactive mapping, turn-by-turn navigation, and location discovery service featuring Irish EirCode lookup, live GPS routing, and POI search.
         FEATURES
         - Turn-by-turn navigation engine with routing for driving, cycling, and walking along with live speed and bearing tracking.
         - Irish EirCode location resolver and global Points of Interest (POI) search.
         - Real-time user location sharing, incident reporting, and weather layer overlays.

## Meet
A real-time video conferencing lobby and meeting room app supporting WebRTC calls, screen sharing, and interactive collaboration.
         FEATURES
         - Instant WebRTC video and audio calling with device hardware test preview and audio level visualizer.
         - Screen sharing with remote cursor interaction, click ripple effects, and local meeting recording.
         - In-call text chat, participant list with hand raising, live polling, and custom meeting IDs.

## Mini-Player
A compact, draggable Picture-in-Picture call player window for managing active audio and video calls outside the main app interface.
         FEATURES
         - Compact floating window styled with native Electron window drag support (`-webkit-app-region: drag`).
         - In-flight audio mute and video camera toggle controls.
         - Single-click call disconnection and return-to-main-app window maximize button.

## News
An official ecosystem news feed and broadcast channel presenting technical updates, release notes, and real-time system status.
         FEATURES
         - Official news feed displaying system update announcements, publication timestamps, and author details.
         - Live system health sidebar monitoring core runtime services and security protocols.
         - Broadcast transmission details routing and article bookmarking.

## Notes
A collaborative workspace note-taking app featuring structured notebook libraries, rich text note editing, live sync, and task management.
         FEATURES
         - Multi-notebook folder organization (Main Library, Creative) with custom tags and views.
         - Rich text note editor with distraction-free Focus Mode, version history, and offline status indicator.
         - Full-text note search, calendar views, task checklist tracking, and PDF/Presentation export support.

## Notifications
A centralized notifications hub collecting real-time system alerts, global broadcasts, game events, and social notifications.
         FEATURES
         - Categorized notification filtering across All Alerts, Hub Transmissions, Members, Game Logic, and System.
         - Real-time Firestore synchronization for user-specific notifications and global broadcasts.
         - Unread status tracking, individual notification deletion, and batch archiving.

## OAuth
An OAuth 2.0 authorization server page for authenticating third-party applications and managing single sign-on user consent.
         FEATURES
         - Client ID and redirect URI validation with registered OAuth application details lookup.
         - Permission consent interface detailing profile access rights and user identity confirmation.
         - Authorization code (`xak_auth_...`) generation stored in Firestore with redirect URI callback dispatching.

## OOBE
The first-boot out-of-box experience of VoltraOS â€” a 16-page Qt Quick wizard in `Voltramax/VoltraOS_Builder/OOBE_Native` that greets in daylight (light theme by default) and sets up the machine for real before the desktop session ever opens.
         FEATURES
         - Full flow: Welcome â†’ Language â†’ Network â†’ Account type â†’ (school role) â†’ Xakteir account â†’ Account intent â†’ Biometric â†’ Xak AI opt-in â†’ Voice training â†’ Theme â†’ Customization â†’ Privacy â†’ Security â†’ Multi-user â†’ Parental controls â†’ Complete, with the child-account branch skipping multi-user and chaining parental controls instead.
         - Real engines throughout: live Wi-Fi scans via netsh/nmcli, a Natural Earth TopoJSON world map for language/region picking, a locally-computed Reed-Solomon QR encoder (no online API) for the family connect link and setup code, and a real microphone level driving Xak Opal's voice training and iridescent gem indicator.
         - Persists genuine system policy the desktop reads on every boot: appearance (light/dark, accent colour wheel, text size 80-150 %, animation speed incl. reduce-motion), security flags (disk encryption, Find My Device, auto-lock), privacy switches, Xak AI enablement and wake word, and parental controls including lockout mini-games.
         - Account, device and permission management continues at `xakteir.com/admin` (Next.js admin panel), while `family.xakteir.com` is reserved exclusively for parental controls â€” the multi-user page branches children to the family link and adults to the main site.
         - The wizard runs on the shared platform backend `platform/VoltraSystem.h/.cpp` (registered in QML as `System`, with `OOBE` kept as a compat alias) â€” the same object the lock screen and desktop session talk to, not an OOBE-private manager.

## Overlay
A desktop transparent border overlay app that listens in the background for voice wake-word triggers to activate AI voice commands.
         FEATURES
         - Continuous background Speech Recognition listening for the "hey xak" wake-word hotword.
         - Visual border glow overlay indicating active voice listening state.
         - IPC integration with Electron to transmit captured voice commands to the desktop backend.

## Pics
A photo sharing gallery and media registry app for creating photo albums, publishing images, and viewing community photos.
         FEATURES
         - Public media gallery feed with custom photo album creation and cover image support.
         - Fullscreen photo slideshow overlay with interactive previous and next navigation controls.
         - Firestore picture publishing, post liking system, and album-based media filtering.

## Privacy
A privacy policy document page outlining data collection practices, authentication security, cookie usage, and security policies for Xakteir services.
         FEATURES
         - Privacy Policy legal disclosure sections detailing data collection, data usage, and third-party data rules.
         - Security documentation highlighting Firebase Authentication, password hashing, and cookie session handling.
         - Contact point details for privacy inquiries and quick navigation link back to the main dashboard.

## Profile
Profile allows users to customize their account identity, equip cosmetic items, and track user stats across the platform.
         FEATURES
         - Profile Identity Customization (edit display name, bio, and avatar via file upload or AI bot avatar generation)
         - Equipment & Cosmetic Inventory Management (equip or unequip hats, auras, nameplates, decorations, pets, and banners)
         - User Stats & Verification Dashboard (view credits, XP level, follower count, admin role badges, and public visibility toggle)
         - Linked Accounts Manager (connect or disconnect third-party authentication providers like Google and GitHub to your main account)

## Projects
Projects provides a live interactive code runner and preview engine for web applications published on Xakteir.
         FEATURES
         - Live Sandbox Execution (transpiles and executes React, JavaScript, TypeScript, and CSS using an isolated Babel iframe runtime)
         - Project Structure & Block Viewer (inspect published code files, component dependencies, or visual block elements)
         - Verified Creator Ownership & Controls (restart project runtimes, share project links, and view creator signature verification)

## Quick Reply
Quick Reply is a compact messaging popup interface for instantly sending direct message responses to recent conversations.
         FEATURES
         - Recent DM Fetching (automatically queries and loads the user's most recent direct message thread from Firestore)
         - Instant Messaging Input (type and send direct messages with live sending status indicators)
         - Native Window Integration (integrates with Electron APIs for draggable, borderless popups that automatically close after sending)

## Rietkax
Rietkax is an interactive mirror-dimension easter egg page that flips the entire user interface and simulates inverted physics.
         FEATURES
         - Inverted Mirror UI Rendering (applies horizontal flip transformations across page elements, backgrounds, and text)
         - Interactive Anti-Gravity Simulator (toggles zero-gravity physics on floating background icons causing them to drop off-screen)
         - Dimension Controls & State Resync (provides buttons to toggle gravity, resync project state, or escape back to the main dimension)

## Search
Search is a comprehensive web search engine featuring integrated utility tools, category filtering, and personalization options.
         FEATURES
         - Multi-Category Search Engine (searches across Web, Sites, Images, and People with SafeSearch filtering and Wikipedia summaries)
         - Interactive Mini-Apps & Tools (includes a built-in calculator, weather widget, color picker, text translator, password generator, unit converter, timer/stopwatch, and Tic-Tac-Toe game)
         - Search Personalization & Speech Support (supports custom accent color themes, search history logging toggles, voice search, text-to-speech reading, and bookmarking)

## Search Console
Search Console is an index management panel for site owners to submit and verify web applications for inclusion in XakSearch.
         FEATURES
         - Web Index Registration (submit custom website URLs with display titles and description snippets to Xakteir's search index)
         - Site Ownership Verification (interactive verification protocol to validate site ownership before making search results live)
         - Index Management & Analytics (view indexed site status, track query stats and active bot metrics, and remove managed sites)

## Settings
Settings provides centralized controls for customizing the global navigation header layout and user interface preferences across Xakteir.
         FEATURES
         - Interactive Drag-and-Drop Editor (uses Framer Motion to let users pin and reorder up to 8 favorite apps directly on the global header)
         - Header Navigation Style Selector (switch between 8 global navigation layouts: Default, macOS Style, Floating Pill, Centered Logo, Google Style, Everything Right, Everything Left, and Compact)
         - Logo Toggle & Persistent UI State Management (toggle Xakteir logo visibility and save all layout/app selections across the entire application using Zustand store persistence)

## Sheets
Sheets is a cloud spreadsheet editor for organizing data with standard menu toolbars and AI-powered assistance.
         FEATURES
         - Spreadsheet Menus & Formula Bar (includes File, Edit, Insert, Format, Data, and Tools menu bars alongside a functional formula bar)
         - Distraction-Free Focus Mode (toggleable focus mode that hides upper navigation toolbars via suite state management)
         - Xak AI Data Assistant & Sharing (quick access to AI assistance for spreadsheet functions and document sharing options)

## Shop
Shop is an in-game avatar cosmetic marketplace for purchasing and gifting identity items using platform credits.
         FEATURES
         - Avatar Cosmetic Marketplace (browse and purchase hats, auras, nameplates, decorations, pets, banners, and bundle sets)
         - Weekly Item Rotation Timer (automatically rotates weekly inventory items with a live countdown timer until the next Sunday reset)
         - Cosmetic Preview & User Gifting (preview cosmetic items on user avatars and gift items directly to other members by username)

## Sign
Sign is a digital document signature and authority management suite for requesting and executing electronic signatures.
         FEATURES
         - Document Signature Requests (create and dispatch document signature requests with custom titles and text content)
         - Digital Signature Execution (authenticates user identity to digitally sign pending documents and updates status records)
         - Document Security Hub & Archiving (displays RSA-4096 cryptographic security protocols and supports document record deletion)

## Sites
Sites is a web hosting renderer that serves user-published XakCode web projects on dynamic custom URL slugs.
         FEATURES
         - Dynamic Slug Routing (fetches published project files from Firestore using Firebase Admin SDK based on custom URL slugs)
         - Fullscreen Isolated Iframe Renderer (builds and renders React and CSS code in a full-viewport sandboxed HTML iframe)
         - Automated Page Metadata & Branding (generates page title metadata and overlays an interactive powered-by XakCode badge)

## Slides
Slides is a cloud presentation editor for creating and presenting visual slide decks with AI design assistance.
         FEATURES
         - Interactive Slide Canvas (16:9 aspect ratio slide editor with editable title and subtitle text placeholders)
         - Slide Navigation Sidebar (thumbnail preview panel displaying numbered slide thumbs for quick deck navigation)
         - Presentation Mode & AI Integration (features full presentation mode triggers, share dialogs, focus mode, and Xak AI assistant controls)

## Social
Social is a real-time community hub featuring a global chat room, user discovery directory, and group creation.
         FEATURES
         - Live Global Chat with Auto-Mod (real-time community messaging with automated word filters and credit fine enforcement)
         - Community Member Directory (browse users, manage following lists, inspect cosmetic loadouts, and report policy violations)
         - Group Creation & Categorization (create and join community groups with custom names, descriptions, and category tags)

## Sports
Sports is a live sports hub for watching real match highlights, goal replays, and score data across major leagues.
         FEATURES
         - Real-Time Live Sports API Integration (fetches current match highlights, goal clips, and tournament details from the ScoreBat API)
         - Embedded Match Video Replays (plays embedded video highlights and goal clips directly within an overlay modal)
         - League & Top Team Filtering (organizes matches by top international clubs and filters by competition categories)

## Stream
Stream is a community live video broadcasting portal for streaming content and discovering active live studios.
         FEATURES
         - Video Broadcast Transmission Player (main video stream view with live status indicators and play controls)
         - Studio Broadcasting Controls (action triggers to start live video transmissions or explore active community studios)
         - Broadcaster Synchronization Hub (centralized portal for syncing live community video broadcasts and viewers)

## Suite
Suite is the central hub and workspace launcher for accessing Xakteir's office productivity applications.
         FEATURES
         - Workspace App Launcher (direct access cards to launch Write, Sheets, Slides, and Forms productivity tools)
         - Cross-Device Project Status Hub (displays user authentication details and active synced project indicators)
         - Interactive 3D Interface (features dynamic 3D perspective hero cards, glitch logo animations, and unified workspace branding)

## Tasks
Tasks is a mission control task board for organizing project goals into active and completed queues.
         FEATURES
         - Dual Task Pipeline Columns (organizes project goals into a "Transmission Queue" for pending items and a "Completed Tasks" column)
         - Firestore Goal Synchronization (automatically syncs user goal items from Firestore with creation dates and status badges)
         - Mission Creation Interface (action button and control interface for creating new project missions and tasks)

## Terms
Terms is the legal Terms of Service document page outlining platform rules, account responsibilities, and service policies.
         FEATURES
         - Structured Legal Terms (displays 9 formatted policy sections covering acceptance, user conduct, intellectual property, and liability)
         - Policy Section Navigation (clean glassmorphic card layout detailing platform terms and contact information)
         - Dashboard Navigation Link (quick navigation control to return to the main dashboard)

## Translate
Translate is a multi-modal language translation app supporting text, voice speech-to-text, camera OCR text detection, and split-screen conversation translations.
         FEATURES
         - Text-to-text translation across multiple languages and custom dialects using AI
         - Real-time speech recognition input and audio text-to-speech output
         - Camera OCR scanning for image text extraction and translation
         - Dual-language conversation mode for two-way interactive speaking
         - Favorite translations bookmarking saved to Firestore database

## Upgrade
Upgrade is a subscription and pricing access control page currently locked under system restriction protocols for standard non-admin accounts.
         FEATURES
         - Admin and Super-Admin role access verification via Firestore
         - System-wide subscription block warning screen for standard members
         - Integrated navigation controls to redirect restricted users to the main dashboard

## Voltra
Voltra is the official brand landing page for Xakteir's hardware subsidiary, presenting company philosophy, manufacturing standards, and hardware divisions.
         FEATURES
         - Scroll-animated interactive overview of Voltra's company vision and hardware philosophy
         - Detailed presentation of automated cleanroom manufacturing facilities and quality control standards
         - Direct navigation showcases for the VoltraMax folding tablet and VoltraPlay gaming handheld divisions

## VoltraMax
VoltraMax is a showcase page detailing Xakteir's flagship 3-screen 5-in-1 folding tablet hardware running VoltraOS and powered by Intel Core Ultra processors.
         FEATURES
         - Interactive 5-mode device breakdown (Laptop, Tablet, TV, 2-Tablets-in-1) with a 360Â° dual-axis hinge
         - Comprehensive overview of VoltraOS featuring Wayland zero-latency compositor and Wine Windows .exe compatibility
         - Deep-dive technical specifications including thermal cooling, 100Wh battery, side-firing speakers, and IR face unlock

## VoltraOS Boot Sequence
The real power-on experience of VoltraOS, built into `Voltramax/VoltraOS_Builder` and running in two stages: the Plymouth theme that owns the first seconds after kernel hand-over, then the Qt splash that owns the rest.
          FEATURES
          - Spec-exact 2.8 s timeline: 0.2 s black flash â†’ glitch rainbow X logo snapping in â†’ "VoltraOS" wordmark fading in below â†’ lightning radiating outward â†’ hand-off
          - `boot_sequence/voltra.script` draws the Plymouth stage from sprites (glow, three lightning strikes, wordmark, full-frame sky flash) with a deterministic frame counter, so the animation is identical on every boot
          - `boot_sequence/make-boot-art.ps1` generates that artwork with GDI+ (radial glow, forked lightning polylines, tracked wordmark, flash sheet) and syncs the real Xakteir X from `src/app/favicon.ico`
          - `desktop_environment/Core/BootSplash.qml` renders the same sequence in Qt: Canvas-driven chromatic split, rainbow tint, slice tearing, radial glow, full-screen lightning Canvas with shockwave rings
          - Hand-off is real state, not a hardcoded jump: `VoltraSystem.firstBoot` (the shared backend in `platform/VoltraSystem.cpp`, renamed from `OOBEManager`) reads the persisted `oobe/completed` flag, so first boot opens OOBE and every boot after that opens the lock screen
          - OOBE completion now starts a desktop session instead of `Qt.quit()`, which used to tear down the display server the moment setup finished

## VoltraOS Desktop
The VoltraOS desktop shell itself: `desktop_environment` builds a single `VoltraOS.exe` (Qt 6.12 MinGW) from the frozen `Core/main.cpp`, the `DesktopDaemon` bridge, and the app backends behind `Desktop.qml`.
           FEATURES
           - Centre clock, mouse parallax (transform Translate + Behavior, never manual x/y on anchored items), live Open-Meteo weather wallpaper layer, and a universal search model across installed apps
           - `Apps/Chat/AES256.{h,cpp}` replaces OpenSSL: self-contained AES-256-CBC (FIPS-197 key schedule, SP800-38A CBC, PKCS#7) verified against NIST FIPS-197 C.3 and SP 800-38A F.2.5 known-answer vectors, 14/14 tests passing
           - Real filesystem I/O in `VoltraFileSystemModel` (list/read/write/mkdir/remove plus an honest extension-scan for Xak AI organize) and a real local WebSocket sync server in `XakChatService` on ws://localhost:8080 with validated JSON chat frames
           - Qt 6.12 ships no Qt WebEngine for Windows, so the browser fails honestly with Qt's own module-not-found instead of faking a renderer
           - Full build links clean: 27 objects + 51-entry qrc into `VoltraOS.exe` (8.4 MB, 2026-10-28)
           - Volt Shell window management landed 2026-11-06 (shell-side; exe link waits on Apps/Mail fixes): real `AppWindow.qml` frame for Item-rooted apps (drag/shake-to-minimise/8 resize zones/snap/PiP/open-close icon-scale animations), one shared ratio table (`SnapSlotLibrary.js`) behind the 6 Smart Snap layouts + edge ghosts, `AltTabOverlay.qml` registry switcher (browser group states verbatim that no tab list exists without the web engine), `WorkspacesPane.qml` four-workspace overview with live `ShaderEffectSource` captures, OS-wide picture-in-picture broker (3-seat cap), `QuickLookPanel.qml` reading the real Files selection via `VoltraDaemon.fileSystem`, top-edge `NotificationsPanel.qml` fed by real toasts, and Console Mode (`ConsoleMode.qml`, Ctrl+Shift+C) driving the real GameHub catalog through the real `GameAggregatorService`
           - Real OS-power services behind CONSTANT daemon properties: `Core/DisplayService` (true DEVMODE adaptive refresh 60 Hz battery / max AC with closest-supported fallback, Volt Turbo = real High-Performance scheme + processor-boost index 2 via powrprof, Travel Mode = real Power Saver scheme, LED mirrors turboActive with the verbatim no-LED-API status), `Core/VaultService` (Secure Folder: AES-256 vault, PIN never stored - 600 Sha3_256 folds derive the key and a verifier blob proves it, items on real disk, auto-lock + wipe), `Core/PresenceService` (Smart Sleep: real QMediaDevices camera frame-diff presence detection with `SetSuspendState`; webcam-absent machines state it) - full placement + status table in `Addme.md` Â§G
           - Volt Shell batch 2 landed 2026-11-07 (shell-side; exe link still waits on Apps/Mail fixes): Notification Centre (`Core/NotificationCentre.qml` - grouped stacks, smart prioritisation, inline reply through the real `VoltraDaemon.processXakCommand`, meeting accept/decline + family approvals that mutate the real history, scheduled Do-Not-Disturb with midnight-crossing windows persisted in the engine), Control Centre (`Core/ControlCentre.qml`, Ctrl+Alt+K - six real tiles share the grid with five verbatim "Not supported on this build" tiles), Live Activities (`Core/LiveActivitiesPanel.qml` + the registerActivity/updateActivity/finishActivity provider API fed by real game telemetry and real vault extractions), privacy dots (`Core/PrivacyIndicatorsLayer.qml` - camera lit only while PresenceService really runs the camera, mic only while XakChatService records, location only during a real weather lookup), Now Playing (`Core/NowPlayingWidget.qml` on the real `SoundService` media surface), real screenshots (`contentItem.grabToImage` into the user's real Pictures directory) and one screen blanket shared by night mode and brightness
           - `Core/SystemMetricsService` behind `VoltraDaemon.metrics`: real `GetIfTable2` network deltas (download/upload, EMA-smoothed) and `GetSystemPowerStatus` battery with a self-measured drain-rate runtime estimate that honestly reports "unknown" until it has measured (full placement + status in `Addme.md` §H)
           - Settings desktop app overhauled 2026-11-07: `Core/Settings/SystemSettings.qml` (~3160 lines) grew a WORKING search (a 95-entry index of every page and control, live results, honest no-match state), 11 new pages bound to real backends (Account & Xakteir on the real `VoltraSystem` surface, Appearance, Sound, Battery with the real runtime estimate, Keyboard & Input, Family Safety, School Mode, Work Mode, Login & Security, Updates & Recovery with REAL settings snapshots + rollback, About + Developer Options) and a Reset page whose soft/hard/full variants each confirm exactly what they will do before running (full reset also wipes the vault through `VoltraDaemon.vault.wipeVault()`); `Core/Settings/SettingsEngine` now persists every bound key to a real QSettings INI and every lying line of the old settings story (DRM buffers, Wi-Fi 7 PCIe, ALSA/V4L2 kernel bridges, invented hardware specs, fake SSID lists, RING 0 wording, Linux-only scheduler names) has been replaced with live readouts or the honest gap

## VoltraPlay
VoltraPlay is a promotional showcase for Voltra's flagship handheld gaming console equipped with OLED display, Hall-effect joysticks, and in-game voice AI integration.
         FEATURES
         - Hardware specification showcase highlighting 7-inch OLED screen, Hall-Effect drift-free joysticks, and dedicated Xak Key
         - Detailed comparative specification matrix evaluating VoltraPlay against competing gaming handhelds
         - Flagship game spotlight for Voltra Stick Arena featuring 100-player FFA platform fighting and voice combat commands
         - Ergonomic design breakdown featuring dual LRA precision haptics and expandable NVMe M.2 and microSD storage

## VoltraStore
VoltraStore is an app store marketplace for VoltraOS that unifies native Voltra applications, Flathub Linux apps, and Windows software into a single directory.
         FEATURES
         - Universal application directory with search and category filtering across Discover, Games, Productivity, and Creators
         - Flathub REST API integration for real-time Linux package fetching and simulated Windows software registry querying
         - Firebase Firestore real-time synchronization for native Voltra application store listings

## Weather
Weather is a live meteorological dashboard delivering real-time atmospheric telemetry, AI weather briefings, hazard warnings, and interactive radar maps.
         FEATURES
         - Automatic GPS location detection and geocoding search powered by Open-Meteo APIs
         - Live atmospheric telemetry tracking temperature, wind speed, humidity, pressure, European AQI, and UV index
         - Integrated XakBot AI meteorologist providing instant plain-English weather summaries
         - Real-time sector hazards alert engine with browser notification integration
         - Interactive sector weather radar map and 12-hour hourly / 5-day forecast displays

## Whiteboard
Whiteboard is a real-time collaborative infinite canvas application supporting vector drawing, sticky notes, embedded widget apps, and presentation mode.
         FEATURES
         - Infinite vector canvas with drawing tools, sticky notes, connectors, laser pointer, text formatting, and dot voting
         - Real-time multi-user board synchronization via Firestore with shareable access codes and version history
         - Integrated whiteboard app modal for embedding spreadsheets, video players, calendars, weather widgets, and Kanban boards
         - Canvas customization controls including zoom/pan navigation, grid overlays, background colors, minimap, timer, and presentation mode

## Write
Write is a distraction-free document editor featuring rich-text formatting, live writing metrics, version history snapshotting, and web publishing.
         FEATURES
         - Rich-text document editor with automatic Firestore synchronization and heading outline navigation
         - Distraction-free focus mode with fullscreen canvas and hidden toolbars
         - Live document telemetry tracking word count, character count, and estimated reading time
         - Version history management allowing manual snapshot saving and point-in-time document restoration
         - One-click public web publishing modal with shareable URL generation and print functionality

## Xakarena
Xakarena is a 3D gaming hub and matchmaking lobby screen featuring real-time server telemetry and game section navigation.
         FEATURES
         - Interactive 3D WebGL background powered by React Three Fiber shaders, floating orbs, and light field particles
         - Live server connectivity indicator displaying online network status
         - Navigation menu for accessing game modes, player locker, social hub, and item shop
         - Matchmaking launcher trigger button with animated shimmer and ambient lighting effects

## Xakarena-Creator
Xakarena-Creator is a game developer portal and analytics dashboard for building, publishing, and monetizing custom game modes on the Xakarena network.
         FEATURES
         - Creator program onboarding and developer access application workflow
         - Analytics dashboard displaying active player counts, 30-day revenue trends, and average playtime metrics
         - Published games management table showing real-time player counts, game status, and revenue breakdown
         - Game creation integration supporting custom logic via XakScript or Unity SDK C# packages

## Xakcode
Xakcode is a cloud-based web IDE and development workspace supporting code editing, live preview compilation, AI code synthesis, and project deployment.
         FEATURES
         - Monaco-powered code editor with tabbed navigation, custom themes, and WebRTC Yjs multiplayer collaboration
         - In-browser live preview sandbox featuring hot-reloading, Babel React transpilation, multi-device emulation, and CDN toggles
         - AI Code Assistant for generating component scripts, inspecting code complexity metrics, and applying automated prompt edits
         - Workspace project and file manager with ZIP export, CPU/RAM resource diagnostics, and console log capture

## Xaksports
Xaksports is a real family sports tournament studio featuring a 7-stage multi-screen creation wizard, custom match duration picker, master AI referee enable/disable toggle, 5-second flipping score/time header, interactive elimination brackets, AI goal calibration, custom scoring rules, continuous AI camera scanning, and fullscreen scoreboard with Goal Undo/Redo.
         FEATURES
         - 5-Second Flipping Scoreboard Header (smoothly alternates every 5 seconds between SCORE view and TIME REMAINING view)
         - Custom Match Duration Picker (1m, 3m, 5m, 10m, 15m, 30m, 90m presets + custom numeric duration input)
         - Master AI Referee Enable / Disable Toggle (`aiRefereeEnabled`)
         - 7-Stage Multi-Screen Creation Wizard (Landing -> Details & Date/Time -> Rosters & Logos -> Bracket Generator -> AI Referee Calibration & Custom Rules -> Review -> Auto Fullscreen Scoreboard)
         - Interactive Elimination Bracket Generator for 2, 4, 8, or 16 teams
         - AI Referee Calibration Studio (Goal coordinates calibration, offside toggle, custom rules like *"Headers worth 2 goals"*)
         - Undo Goal (`<Undo>`) and Redo Goal (`<Redo>`) score history management
         - Continuous Real-Time AI Camera Referee Scanner & Slow-Motion VAR Frame Replay Viewfinder
         - Automatic WebAudio Synthetic Referee Whistle Sound Generator (`playRefereeWhistle()`)
         - Fullscreen Stadium Scoreboard featuring Custom Badge Logo Images and **MASSIVE SCORE CHARACTERS** (`text-[14rem]`)



         - Live Match Arena with side-clicks and keyboard shortcuts (`[A]` / `[D]`) to register goals




## Xakview
Xakview is a video streaming and livestreaming platform featuring video playback, shorts feed, creator subscriptions, and live chat interaction.
         FEATURES
         - Advanced video player supporting theater mode, ambient lighting, speed controls, quality selectors, captions, and PiP mode
         - Multi-tab content discovery for videos, shorts, live streams, creators, and watch history
         - Interactive simulated livestream chat system and real-time Firestore comment sections
         - Creator channel subscription system with video upload notifications and weekly creator challenge banners

## Knowledge
Knowledge is an organized, neat knowledge base for Xakteir â€” a wiki-style app optimized for clarity and search.
         FEATURES
         - Clean article pages with consistent structure (title, summary, sections, references)
         - Fast search and category browsing (Search box + category index)
         - Publicly browsable at knowledge.xakteir.com with subdomain isolation
         - Article routes under /knowledge/a/<slug> and internal editor paths (future)
         - Designed to be dependency-light and extremely readable

## XakCode GitHub Workspace
XakCode now includes a GitHub-style repository workspace alongside the full IDE and AI builder.
         - GitHub OAuth connection uses Firebase's GitHub provider and requests repository access.
         - `/xakcode/github` lists the connected user's real repositories through the GitHub REST API.
         - Users can create public or private GitHub repositories directly from XakCode.
         - Repositories can be opened in the existing XakCode IDE or on GitHub.
         - The GitHub access token is kept in browser session storage only; it is not written to Firestore.

## Local Development Setup (Windows)
This project can now be built and run locally on the Windows dev machine.
         FEATURES
         - Node.js v24.21.0 + npm 11.19.0 + npx + tsc installed portably at `C:\Users\ridwa\AppData\Local\nodejs\node-v24.21.0-win-x64` and added to the user PATH
         - Vercel CLI (`vercel@63.x`) installed globally for deployments and previews
         - `npm run dev` starts Next.js (Turbopack) on http://localhost:9002; `npm run typecheck` runs `tsc --noEmit`
         - Git author identity is `allbizmaker-hub` / `allbizmaker@gmail.com` with Git Credential Manager as the credential helper
         NOTES
         - Use `npm.cmd` (not `npm`) in PowerShell, and run `npm ci --prefer-offline` if `node_modules` is ever truncated by an interrupted install
