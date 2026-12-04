import QtQuick 2.15
import QtQuick.Window 2.15
import QtQuick.Controls 2.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// VoltraOS Setup — window shell, design system and navigation.
//
// The OOBE is the user's first meeting with the OS, so the whole flow runs in
// daylight: a light design system lives here as properties on the window and
// every page reads them through the context chain (same mechanism the old
// `primaryColor` global used). Pages are authored at fixed 1920x1080 design
// coordinates; the stage below scales that design to whatever screen is real.
// ---------------------------------------------------------------------------
Window {
    id: mainWindow
    width: 1920
    height: 1080
    visible: true
    visibility: Window.FullScreen
    title: "VoltraOS Setup"
    flags: Qt.Window | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint

    // ------------------------------------------------------------------
    // VoltraOS light design system. Dark mode exists as the ThemePage
    // choice; light is the default first-boot greeting.
    // ------------------------------------------------------------------
    property color cBgTop: "#f7f9fe"
    property color cBgBottom: "#e6ecfa"
    property color cSurface: "#ffffff"
    property color cSurfaceAlt: "#f2f5fc"
    property color cText: "#16213c"
    property color cText2: "#5b688a"
    property color cMuted: "#939fbd"
    property color cBorder: "#dfe5f2"
    property color cAccent: accentColor
    property color cAccent2: "#7c3aed"
    property color cSuccess: "#16a34a"
    property color cWarn: "#d97706"
    property color cDanger: "#dc2626"

    // Legacy aliases kept so pages that still use the old names keep working
    // while the rest of the flow is migrated onto the c* set above.
    property color primaryColor: "#2f6df6"
    property color textColor: "#16213c"
    property color glassColor: Qt.rgba(1, 1, 1, 0.9)
    property color glassBorder: Qt.rgba(22/255, 33/255, 60/255, 0.08)

    // True once the user picks dark on ThemePage — pages that want to adapt
    // read `mainWindow.darkMode` (the OOBE itself ships light-first).
    property bool darkMode: false

    // Live accent — ThemePage writes here and OOBE.setAccentColor persists
    // it; every gradient and pill on every page rebinds through cAccent.
    property color accentColor: "#2f6df6"

    // ------------------------------------------------------------------
    // Background: soft daylight gradient with drifting pastel glow spheres,
    // blurred into an ambient wash (same structure the dark build used).
    // ------------------------------------------------------------------
    Rectangle {
        id: bg
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0.0; color: mainWindow.cBgTop }
            GradientStop { position: 0.55; color: "#eef2fb" }
            GradientStop { position: 1.0; color: mainWindow.cBgBottom }
        }

        Rectangle {                       // azure drift, upper left
            width: 860; height: 860; radius: 430
            x: -240; y: -260
            color: "#332f6df6"
            SequentialAnimation on x {
                loops: Animation.Infinite
                NumberAnimation { to: 60; duration: 17000; easing.type: Easing.InOutQuad }
                NumberAnimation { to: -240; duration: 17000; easing.type: Easing.InOutQuad }
            }
        }

        Rectangle {                       // violet drift, lower right
            width: 1040; height: 1040; radius: 520
            x: mainWindow.width - 640; y: mainWindow.height - 640
            color: "#2e7c3aed"
            SequentialAnimation on y {
                loops: Animation.Infinite
                NumberAnimation { to: mainWindow.height - 860; duration: 21000; easing.type: Easing.InOutSine }
                NumberAnimation { to: mainWindow.height - 640; duration: 21000; easing.type: Easing.InOutSine }
            }
        }

        Rectangle {                       // mint kiss, mid right
            width: 520; height: 520; radius: 260
            x: mainWindow.width - 820; y: 120
            color: "#2216a34a"
            SequentialAnimation on x {
                loops: Animation.Infinite
                NumberAnimation { to: mainWindow.width - 980; duration: 24000; easing.type: Easing.InOutQuad }
                NumberAnimation { to: mainWindow.width - 820; duration: 24000; easing.type: Easing.InOutQuad }
            }
        }

        FastBlur {
            anchors.fill: parent
            source: bg
            radius: 140
        }
    }

    // ------------------------------------------------------------------
    // Stage: pages are authored at fixed 1920x1080 design coordinates,
    // centered and scaled to the real screen (Scale transforms map pointer
    // input back, so clicks stay accurate on any display).
    // ------------------------------------------------------------------
    Item {
        id: stage
        width: 1920
        height: 1080
        anchors.centerIn: parent
        scale: Math.min(mainWindow.width / 1920, mainWindow.height / 1080)
        transformOrigin: Item.Center

        // StackView for cinematic page transitions. Forward pushes drift
        // right-to-left; pops mirror it — paired with the sweep panel below,
        // navigation reads as one continuous gesture across the screen.
        StackView {
            id: stackView
            anchors.fill: parent
            initialItem: "WelcomePage.qml"

            pushEnter: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; from: 90; to: 0; duration: 520; easing.type: Easing.OutCubic }
                    NumberAnimation { property: "opacity"; from: 0; to: 1; duration: 420; easing.type: Easing.OutQuad }
                }
            }
            pushExit: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; from: 0; to: -60; duration: 420; easing.type: Easing.InOutQuad }
                    NumberAnimation { property: "opacity"; from: 1; to: 0; duration: 340; easing.type: Easing.InQuad }
                }
            }
            popEnter: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; from: -90; to: 0; duration: 520; easing.type: Easing.OutCubic }
                    NumberAnimation { property: "opacity"; from: 0; to: 1; duration: 420; easing.type: Easing.OutQuad }
                }
            }
            popExit: Transition {
                ParallelAnimation {
                    NumberAnimation { property: "x"; from: 0; to: 90; duration: 420; easing.type: Easing.InOutQuad }
                    NumberAnimation { property: "opacity"; from: 1; to: 0; duration: 340; easing.type: Easing.InQuad }
                }
            }
        }

        // --------------------------------------------------------------
        // The sweep: on every navigation a bright panel clears the screen,
        // travels across it, and the incoming page is revealed in its wake
        // — the "rectangle moves across, then the content appears inside
        // it" gesture from the design brief.
        // --------------------------------------------------------------
        Rectangle {
            id: sweepPanel
            z: 40
            width: 1160
            height: stage.height
            radius: 0
            x: -1400
            opacity: 0
            gradient: Gradient {
                GradientStop { position: 0.0; color: mainWindow.cAccent }
                GradientStop { position: 1.0; color: mainWindow.cAccent2 }
            }

            // The bolt mark rides the panel so the wipe carries the logo.
            Icon {
                anchors.centerIn: parent
                name: "bolt"
                pixelSize: 150
                color: "#c8ffffff"
            }
        }

        // Soft trailing ghost behind the main panel for a comet feel.
        Rectangle {
            id: sweepTrail
            z: 39
            width: 420
            height: stage.height
            x: -1700
            opacity: 0
            gradient: Gradient {
                GradientStop { position: 0.0; color: "#007c3aed" }
                GradientStop { position: 1.0; color: "#557c3aed" }
            }
        }

        ParallelAnimation {
            id: sweepAnim
            ParallelAnimation {
                NumberAnimation { target: sweepPanel; property: "x"; from: -1400; to: stage.width + 240; duration: 760; easing.type: Easing.InOutCubic }
                SequentialAnimation {
                    NumberAnimation { target: sweepPanel; property: "opacity"; from: 0; to: 1; duration: 180; easing.type: Easing.OutQuad }
                    PauseAnimation { duration: 340 }
                    NumberAnimation { target: sweepPanel; property: "opacity"; to: 0; duration: 240; easing.type: Easing.InQuad }
                }
            }
            ParallelAnimation {
                NumberAnimation { target: sweepTrail; property: "x"; from: -1700; to: stage.width + 240; duration: 760; easing.type: Easing.InOutCubic }
                SequentialAnimation {
                    NumberAnimation { target: sweepTrail; property: "opacity"; from: 0; to: 0.6; duration: 220; easing.type: Easing.OutQuad }
                    PauseAnimation { duration: 300 }
                    NumberAnimation { target: sweepTrail; property: "opacity"; to: 0; duration: 240; easing.type: Easing.InQuad }
                }
            }
        }

        // Pop navigations sweep back the other way.
        ParallelAnimation {
            id: sweepAnimBack
            ParallelAnimation {
                NumberAnimation { target: sweepPanel; property: "x"; from: stage.width + 240; to: -1400; duration: 760; easing.type: Easing.InOutCubic }
                SequentialAnimation {
                    NumberAnimation { target: sweepPanel; property: "opacity"; from: 0; to: 1; duration: 180; easing.type: Easing.OutQuad }
                    PauseAnimation { duration: 340 }
                    NumberAnimation { target: sweepPanel; property: "opacity"; to: 0; duration: 240; easing.type: Easing.InQuad }
                }
            }
        }
    }

    // Any navigation fires the matching sweep. The very first item also
    // counts, which gives the boot a curtain-open gesture for free.
    Connections {
        target: stackView
        function onCurrentItemChanged() {
            // Popping back toward the root (depth 1) sweeps back the other
            // way; pushing deeper into the flow sweeps forward.
            if (stackView.depth <= 1)
                sweepAnimBack.restart()
            else
                sweepAnim.restart()
        }
    }

    // ------------------------------------------------------------------
    // Connect to OOBE backend signals
    // ------------------------------------------------------------------
    Connections {
        target: OOBE
        function onOobeFinished() {
            // Boot -> OOBE -> desktop. This handler used to call Qt.quit(),
            // which tore down the display server the moment setup finished and
            // is why a first boot never reached a usable session.
            var comp = Qt.createComponent("qrc:/Desktop.qml");
            if (comp.status === Component.Ready) {
                var desktop = comp.createObject(null);
                if (desktop) {
                    if (typeof desktop.showFullScreen === "function")
                        desktop.showFullScreen();
                    else if (typeof desktop.show === "function")
                        desktop.show();
                    mainWindow.close();
                    Qt.callLater(function() { mainWindow.destroy(); });
                    console.log("[OOBE] setup complete, desktop session started");
                    return;
                }
            }
            console.error("[OOBE] hand-off to desktop failed ->",
                          comp.errorString ? comp.errorString() : "unknown error");
        }
        function onXakteirAuthSuccess() {
            console.log("[Main] Xakteir auth success!");
        }
        function onXakteirAuthFailed() {
            console.log("[Main] Xakteir auth failed.");
        }
        function onFingerprintEnrolledComplete() {
            console.log("[Main] Fingerprint enrolled successfully.");
        }
        function onDrawingVerified() {
            console.log("[Main] Drawing pattern verified.");
        }
        function onNetworkConnectionSuccess() {
            console.log("[Main] Network connected.");
        }
        function onNetworkConnectionFailed() {
            console.log("[Main] Network connection failed.");
        }
    }
}
