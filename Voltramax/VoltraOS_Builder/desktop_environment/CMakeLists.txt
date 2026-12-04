cmake_minimum_required(VERSION 3.16)

project(VoltraOS_Enterprise VERSION 2.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)
set(CMAKE_AUTOUIC ON)

# Find Qt6 components required for the massive VoltraOS ecosystem
#
# Network is required by Shared/Http, which is the single HTTP egress point for
# every app in this binary. Before that layer existed each app rolled its own
# connection, which is how the web copy of every feature ended up being the only
# one that worked. Gui/Qml/Quick provide the UI; WebEngineQuick powers the
# browser; WebSockets is used by Chat and Stream; Multimedia backs the platform
# microphone meter (compiled under HAVE_QT_MULTIMEDIA below) and the real
# SoundService playback path. Core5Compat provides Qt5Compat.GraphicalEffects -
# Qt 6 ships the legacy QtGraphicalEffects 1.15 types under that namespace, and
# Desktop.qml/BootSplash.qml both draw with Glow/DropShadow/RadialGradient.
# Sql backs XakChatService's local message store.
find_package(Qt6 COMPONENTS Core Gui Qml Quick WebSockets Network QuickControls2 Multimedia Core5Compat Sql REQUIRED)

# WebEngineQuick is requested separately and quietly: Qt 6.12.0 ships no
# qtwebengine add-on for ANY Windows binary package (win64_mingw,
# win64_llvm_mingw and win64_msvc2022_64 all lack it in the official repo),
# so a stock MinGW install of this Qt cannot provide it. When a Qt that does
# have it is configured, the real target is linked and the browser works; when
# it does not, Core/compat/QtWebEngineQuick stands in so the frozen main.cpp
# still compiles - QtWebEngineQuick::initialize() becomes an honest no-op and
# QML that imports QtWebEngine fails with Qt's own "module not found" error
# instead of faking page rendering. See that header for the full statement.
find_package(Qt6 COMPONENTS WebEngineQuick QUIET)
if(Qt6WebEngineQuick_FOUND)
    message(STATUS "Qt6WebEngineQuick: real package found - browser engine linked")
else()
    message(STATUS "Qt6WebEngineQuick: not available in this Qt build - using Core/compat shim (browser QML will report module-not-found at runtime)")
    if(NOT TARGET Qt6::WebEngineQuick)
        add_library(Qt6::WebEngineQuick INTERFACE IMPORTED GLOBAL)
        target_include_directories(Qt6::WebEngineQuick INTERFACE
            "${CMAKE_CURRENT_SOURCE_DIR}/Core/compat")
    endif()
endif()

# Combine the Desktop Environment, WTL, and OOBE subsystems into a single binary
set(PROJECT_SOURCES
    Core/main.cpp
    Core/resources.qrc
    
    # OS Core & Kernel Bridges
    Core/DesktopDaemon.cpp
    Core/DesktopDaemon.h
    Core/Kernel/SyscallBridge.cpp
    Core/Kernel/SyscallBridge.h
    Core/Windows/WTLManager.cpp
    Core/Windows/WTLManager.h
    Core/Settings/SettingsEngine.cpp
    Core/Settings/SettingsEngine.h
    Core/Settings/SystemSettings.qml
    Core/BootSplash.qml
    Core/Desktop.qml
    # Desktop-only stage components registered in Core/resources.qrc
    Core/CentreClock.qml
    Core/WeatherLayer.qml
    Core/AnimatedCharacter.qml
    
    # Core Services
    Core/Streaming/StreamEngine.cpp
    Core/Streaming/StreamEngine.h

    # Platform services for the desktop session: real weather (open-meteo),
    # real hardware sampling (GetSystemTimes/GlobalMemoryStatusEx/netsh) and
    # real audio playback (QMediaPlayer). These three are what VoltraDaemon
    # hands to QML - without them the target does not even compile, and with
    # simulated versions the desktop would be showing invented numbers.
    Core/WeatherService.cpp
    Core/WeatherService.h
    Core/HardwareService.cpp
    Core/HardwareService.h
    Core/SoundService.cpp
    Core/SoundService.h

    # Volt Shell services (13-feature milestone): real display/power policy
    # (DEVMODE + powrprof), the AES-256 Secure Vault on real disk, and webcam
    # presence detection driving the real SetSuspendState call.
    Core/DisplayService.cpp
    Core/DisplayService.h
    Core/VaultService.cpp
    Core/VaultService.h
    Core/PresenceService.cpp
    Core/PresenceService.h

    # Live readouts: GetIfTable2 network-speed deltas + GetSystemPowerStatus
    # drain-rate battery runtime prediction (SystemMetricsService).
    Core/SystemMetricsService.cpp
    Core/SystemMetricsService.h

    # Xak Opal (2026-11-12 batch): real capabilities.
    Core/XakOpalService.cpp
    Core/XakOpalService.h

    # Volt Files feature services (2026-11-11 batch): real content search, real
    # natural-language file ops, real .vdoc/.vsheet/.vslide/.vnote/.vart/.vmx
    # containers, honest executable-conversion verdicts, real SHA-256
    # duplicate finder.
    Core/FileTextSearchService.cpp
    Core/FileTextSearchService.h
    Core/FileOpsAssistant.cpp
    Core/FileOpsAssistant.h
    Core/FormattedDocumentService.cpp
    Core/FormattedDocumentService.h
    Core/ExecutableConversionService.cpp
    Core/ExecutableConversionService.h
    Core/DuplicateFinderService.cpp
    Core/DuplicateFinderService.h

    # --------------------------------------------------------------------
    # Shared platform layer
    #
    # The root dependency of every app below. Before this existed, each app was
    # a standalone island with no account and no sync, which is exactly why
    # every feature ended up implemented only in the web copy under src/.
    #
    # HttpClient is the single HTTP egress point for the whole binary: it owns
    # bearer attachment, retry policy, conditional requests and resumable
    # upload. XakteirAccount is the connected Xakteir account every other
    # subsystem talks to - guest is a real identity, sign-in is optional, and a
    # failure always surfaces the server's actual reason.
    #
    # Shared/mesh is owned separately and is deliberately Qt-free so it can be
    # lifted into the VoltraPlay kernel image unchanged.
    # --------------------------------------------------------------------
    Shared/Http/HttpClient.cpp
    Shared/Http/HttpClient.h
    Shared/Account/XakteirAccount.cpp
    Shared/Account/XakteirAccount.h
    
    # Apps & Media
    Apps/Browser/BrowserEngine.cpp
    Apps/Browser/BrowserEngine.h
    Apps/Browser/VoltraBrowser.qml
    Apps/Stream/XakteirStream.qml
    Apps/Drive/DriveEngine.cpp
    Apps/Drive/DriveEngine.h
    Apps/Drive/XakteirDrive.qml
    Apps/Terminal/TerminalPTY.cpp
    Apps/Terminal/TerminalPTY.h
    Apps/Terminal/VoltTerm.qml
    
    # Apps - Files & Media
    Apps/Files/VoltraFileSystemModel.cpp
    Apps/Files/VoltraFileSystemModel.h
    Apps/Files/VoltraFiles.qml
    Apps/Files/VoltMasterEngine.cpp
    Apps/Files/VoltMasterEngine.h
    Apps/Files/VoltMaster.qml
    Apps/Weather/VoltraCamera.qml
    Apps/Weather/VoltraWeather.qml
    Apps/Store/VoltraStore.qml
    Apps/Store/StoreEngine.cpp
    Apps/Store/StoreEngine.h
    Apps/Installer/VoltraInstaller.qml
    Apps/Installer/InstallerEngine.cpp
    Apps/Installer/InstallerEngine.h
    
    # Services
    Apps/Games/GameAggregatorService.cpp
    Apps/Games/GameAggregatorService.h
    Apps/Games/GameHub.qml
    Apps/Chat/XakChatService.cpp
    Apps/Chat/XakChatService.h
    # Self-contained AES-256-CBC (FIPS-197) that replaced the OpenSSL EVP
    # calls in XakChatService - the MinGW toolchain ships no OpenSSL.
    Apps/Chat/AES256.cpp
    Apps/Chat/AES256.h
    Apps/Chat/XakChat.qml
    Apps/XakAI/XakCoachingService.cpp
    Apps/XakAI/XakCoachingService.h
    Apps/XakAI/XakPlayground.qml
    # The two OOBE AI pages live in OOBE_Native/ (their own qrc prefix there);
    # they are listed here for completeness exactly as the qrc aliases them.
    # NOTE: CMake paths are relative to desktop_environment/, qrc paths are
    # relative to Core/ - hence the different depth.
    ../OOBE_Native/XakAIOptInPage.qml
    ../OOBE_Native/XakAIPage.qml

    Apps/Mail/MailCache.cpp
    Apps/Mail/MailCache.h
    Apps/Mail/MailCrypto.cpp
    Apps/Mail/MailCrypto.h
    Apps/Mail/MailEngine.cpp
    Apps/Mail/MailEngine.h
    Apps/Mail/MailMessageModel.cpp
    Apps/Mail/MailMessageModel.h
    Apps/Mail/MailSyncWorker.cpp
    Apps/Mail/MailSyncWorker.h
    Apps/Mail/MailTypes.h
    
    # The Setup Experience (OOBE)
    ../platform/VoltraSystem.cpp
    ../platform/VoltraSystem.h
)

# Define the single massive VoltraOS executable
add_executable(VoltraOS ${PROJECT_SOURCES})

# Link against Qt6 libraries
target_link_libraries(VoltraOS PRIVATE
    Qt6::Core
    Qt6::Gui
    Qt6::Qml
    Qt6::Quick
    Qt6::WebEngineQuick
    Qt6::WebSockets
    # Network backs Shared/Http, the single HTTP egress point.
    Qt6::Network
    Qt6::QuickControls2
    Qt6::Multimedia
    # Sql backs XakChatService's local message store (QSqlDatabase).
    Qt6::Sql
    # Qt5Compat.GraphicalEffects (Glow/DropShadow/RadialGradient) - the Qt 6
    # home of the legacy QtGraphicalEffects module both splash/desktop QML use.
    Qt6::Core5Compat
    # SAPI 5: the platform backend's wake-word dictation and speech synthesis
    # compile in for the desktop host under HAVE_SAPI_VOICE (same feature set
    # as the standalone lock host), with ole32/oleaut32 for COM plumbing.
    sapi
    ole32
    oleaut32
    uuid
    # powrprof backs DisplayService (PowerGet/SetActiveScheme, PowerRead/
    # WriteACValueIndex) and PresenceService's SetSuspendState; advapi32
    # provides the token privilege adjustment SetSuspendState requires.
    powrprof
    advapi32
    # iphlpapi backs SystemMetricsService (GetIfTable2/FreeMibTable).
    iphlpapi
)

# The platform backend's optional voice/audio paths are host decisions —
# the desktop host opts in exactly like lock_screen does. OOBE stays lean
# (no SAPI, no Multimedia) so setup never drags in either.
target_compile_definitions(VoltraOS PRIVATE
    HAVE_QT_MULTIMEDIA
    HAVE_SAPI_VOICE
)

# Include directories
target_include_directories(VoltraOS PRIVATE 
    # main.cpp (frozen) includes app headers as "Browser/...", "Files/...",
    # "Terminal/...", "Installer/...", "Store/...", "Drive/..." - relative
    # to the Apps directory, which must therefore be on the path itself
    # (its per-app subdirectories are listed below for direct includes).
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps
    ${CMAKE_CURRENT_SOURCE_DIR}/Core
    ${CMAKE_CURRENT_SOURCE_DIR}/Core/Kernel
    ${CMAKE_CURRENT_SOURCE_DIR}/Core/Settings
    ${CMAKE_CURRENT_SOURCE_DIR}/Core/Windows
    ${CMAKE_CURRENT_SOURCE_DIR}/Core/Streaming
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Browser
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Drive
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Terminal
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Files
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Games
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Chat
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/XakAI
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Weather
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Store
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Installer
    ${CMAKE_CURRENT_SOURCE_DIR}/Apps/Mail
    ${CMAKE_CURRENT_SOURCE_DIR}/../OOBE_Native
)

# Resource file — Core/resources.qrc is already listed in PROJECT_SOURCES
# above and AUTORCC is on, so rcc compiles it as part of the target. (The
# old `add_resources(...)` call here referenced a function that exists
# nowhere in the project and stopped configure dead.)
