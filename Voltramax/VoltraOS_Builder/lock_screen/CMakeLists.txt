cmake_minimum_required(VERSION 3.16)

project(VoltraLock VERSION 1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# AUTOMOC for the backend's Q_OBJECT; AUTORCC so lock.qrc (listed in the
# sources below) is compiled by rcc without an extra qt_add_resources call.
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)

# Multimedia joins the usual Quick stack: the platform backend's microphone
# meter (QMediaDevices/QAudioSource) is compiled under HAVE_QT_MULTIMEDIA.
find_package(Qt6 REQUIRED COMPONENTS
    Core Gui Qml Quick Network QuickControls2 Multimedia)

# -------------------------------------------------------------------------
# The lock host target: the stage (lock.qrc) + the shared platform backend
# and its two dependencies (single HTTP egress point + kernel bridge).
# This mirrors OOBE_Native's source list exactly — one backend, compiled
# once per host, never forked per screen.
# -------------------------------------------------------------------------
qt_add_executable(VoltraLock
    main.cpp
    lock.qrc

    ../platform/VoltraSystem.h
    ../platform/VoltraSystem.cpp

    # Single HTTP egress + the connected Xakteir account (weather geocoding
    # goes through XHR in QML, but anything account-shaped uses this).
    ../desktop_environment/Shared/Http/HttpClient.h
    ../desktop_environment/Shared/Http/HttpClient.cpp
    ../desktop_environment/Shared/Account/XakteirAccount.h
    ../desktop_environment/Shared/Account/XakteirAccount.cpp

    # Kernel bridge: profile/policy persistence goes through it, so it must
    # be part of every target that instantiates the backend.
    ../desktop_environment/Core/Kernel/SyscallBridge.h
    ../desktop_environment/Core/Kernel/SyscallBridge.cpp
)

# Feature gates for the backend, in the same host pattern: voice runs on
# every host that carries the lock stage now — SAPI dictation thread,
# SpVoice synthesis, and the Qt Multimedia input meter are defined for both
# the standalone VoltraLock target and the combined VoltraOS.exe build.
target_compile_definitions(VoltraLock PRIVATE
    HAVE_QT_MULTIMEDIA
    HAVE_SAPI_VOICE
)

target_link_libraries(VoltraLock PRIVATE
    Qt6::Core
    Qt6::Gui
    Qt6::Qml
    Qt6::Quick
    Qt6::Network
    # QQuickStyle::setStyle lives in QuickControls2, not Quick.
    Qt6::QuickControls2
    Qt6::Multimedia
    # SAPI 5 (recognizer + TTS) and its COM plumbing. The GUIDs the voice
    # code references live in MinGW's libsapi.a; ole32/oleaut32 provide
    # CoInitialize/variant/bstring support.
    sapi
    ole32
    oleaut32
    uuid
)
