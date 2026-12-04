cmake_minimum_required(VERSION 3.16)

project(VoltraOOBE VERSION 1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# qt_add_qml_module's metatype generation refuses to configure without
# AUTOMOC, and every manager here uses Q_OBJECT anyway — without this line
# the build never gets to its first compile. AUTORCC compiles the lock
# stage's plain lock.qrc (Boot + Lock stages) alongside the QML module.
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)

# Multimedia joins the usual Quick stack: this is now the COMBINED host
# (Boot -> OOBE -> lock screen, one exe), so the lock stage's microphone
# meter (QMediaDevices/QAudioSource) compiles in under HAVE_QT_MULTIMEDIA
# exactly as it does for the standalone VoltraLock target.
find_package(Qt6 REQUIRED COMPONENTS
    Core Gui Qml Quick Network QuickControls2 Multimedia)

qt_add_executable(VoltraOOBE
    main.cpp
    ../platform/VoltraSystem.h
    ../platform/VoltraSystem.cpp

    # The lock stage ships in this binary as a plain root-prefix qrc — the
    # boot screen (BootScreen.qml), the lock stage itself (LockScreen.qml +
    # its five components) and the artwork the boot canvas rasterises.
    ../lock_screen/lock.qrc

    # The connected Xakteir account + its single HTTP egress point. The OOBE
    # sign-in screen talks to these instead of faking a session, and it is the
    # exact same code the desktop session uses, so a session established here
    # survives into the desktop.
    ../desktop_environment/Shared/Http/HttpClient.h
    ../desktop_environment/Shared/Http/HttpClient.cpp
    ../desktop_environment/Shared/Account/XakteirAccount.h
    ../desktop_environment/Shared/Account/XakteirAccount.cpp

    # Profile persistence goes through the kernel bridge (real Linux syscalls
    # under the hood on VoltraOS, guarded stubs on the Windows build host), so
    # the bridge has to be part of this target, not just included.
    ../desktop_environment/Core/Kernel/SyscallBridge.h
    ../desktop_environment/Core/Kernel/SyscallBridge.cpp
)

# Every QML file the setup flow can navigate to. A file missing from this list
# (and from desktop_environment/Core/resources.qrc) makes stackView.push()
# fail silently at runtime, which is exactly how LanguagePage ended up
# unreachable.
# Real flag PNGs for the language picker (one per selectable country) and the
# raw Natural Earth borders, resolved relative to this source dir so they land
# at qrc:/VoltraOS/Setup/Assets/... — the exact paths LanguagePage.qml reads.
file(GLOB OOBE_FLAG_ASSETS RELATIVE ${CMAKE_CURRENT_SOURCE_DIR}
    ${CMAKE_CURRENT_SOURCE_DIR}/Assets/flags/*.png)

qt_add_qml_module(VoltraOOBE
    URI VoltraOS.Setup
    VERSION 1.0
    QML_FILES
        Main.qml
        Icon.qml
        WelcomePage.qml
        LanguagePage.qml
        NetworkPage.qml
        AccountTypePage.qml
        SchoolRolePage.qml
        AccountPage.qml
        XakteirAccountPage.qml
        BiometricPage.qml
        SecurityPage.qml
        MultiUserPage.qml
        ParentalControlsPage.qml
        ThemePage.qml
        CustomizationPage.qml
        PrivacyPage.qml
        XakAIOptInPage.qml
        XakAIPage.qml
        CompletePage.qml

        # The language page's map engine: WorldData.js embeds the Natural
        # Earth 110m TopoJSON as a .pragma library, WorldMap.js decodes and
        # projects it and answers point-in-country clicks. Assets below are
        # the real flag PNGs served to the picker grid.
        WorldData.js
        WorldMap.js
        # Real QR encoder (Reed-Solomon, mask selection) — the parental
        # page renders a genuinely scannable code from it.
        QrCode.js
    RESOURCES
        Assets/countries-110m.json
        ${OOBE_FLAG_ASSETS}
)

# Feature gates for the backend: this combined binary carries the lock
# stage, so voice runs here for real — SAPI dictation thread, SpVoice
# synthesis, and the Qt Multimedia input meter (the same set the standalone
# VoltraLock target uses).
target_compile_definitions(VoltraOOBE PRIVATE
    HAVE_QT_MULTIMEDIA
    HAVE_SAPI_VOICE
)

target_link_libraries(VoltraOOBE PRIVATE
    Qt6::Core
    Qt6::Gui
    Qt6::Qml
    Qt6::Quick
    Qt6::Network
    # main.cpp pins the QML style via QQuickStyle, which lives in the
    # QuickControls2 module, not Quick.
    Qt6::QuickControls2
    # Lock-stage features: microphone meter + audio output for the voice bar.
    Qt6::Multimedia
    # SAPI 5 (recognizer + TTS) and its COM plumbing. The GUIDs the voice
    # code references live in MinGW's libsapi.a; ole32/oleaut32 provide
    # CoInitialize/variant/bstring support.
    sapi
    ole32
    oleaut32
    uuid
)

# The combined flow deserves the product name on disk: Boot -> OOBE -> lock
# screen all live in this one executable.
set_target_properties(VoltraOOBE PROPERTIES OUTPUT_NAME VoltraOS)
