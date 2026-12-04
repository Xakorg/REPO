import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// DisplayPowerPanel - adaptive refresh, Volt Turbo (+ LED), Travel Mode
// ============================================================================
//
// The real power-policy card. Everything here reads and writes the OS
// through VoltraDaemon.display (Core/DisplayService - DEVMODE +
// GetSystemPowerStatus + powrprof), which means:
//
//   * the refresh rate shown is the one the display driver actually runs,
//   * adaptive refresh truly switches rates on AC/battery transitions,
//     choosing the closest supported rate at or below 60 when 60 Hz is not
//     an offered mode - and says which rate it applied,
//   * Volt Turbo activates the High Performance scheme with aggressive
//     processor boost, and the LED indicator mirrors the real turboActive
//     state. Where the machine has no LED hardware the status line says so
//     verbatim and the indicator stays a shell mirror,
//   * Travel Mode activates the real Power Saver scheme.
//
// No invented numbers: the modes list shows the enumerated real mode table
// (width, height, rate) read straight from EnumDisplaySettingsEx.
// ============================================================================

Rectangle {
    id: displayPowerPanel

    property var shell: null

    // Shell-side live reads from the daemon
    readonly property var displayService: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null ? VoltraDaemon.display : null

    readonly property bool turboActive: displayService !== null ? displayService.turboActive : false
    readonly property bool travelModeActive: displayService !== null ? displayService.travelModeActive : false
    readonly property bool adaptiveActive: displayService !== null ? displayService.adaptiveRefreshActive : false
    readonly property bool onBattery: displayService !== null ? displayService.onBattery : false
    readonly property int currentHz: displayService !== null ? displayService.currentRefreshHz : 0
    readonly property int maxHz: displayService !== null ? displayService.maxRefreshHz : 0
    readonly property string currentRes: displayService !== null ? displayService.currentResolution : ""
    readonly property string statusLine: displayService !== null ? displayService.statusLine : ""

    signal dismissed()

    anchors.right: parent.right
    anchors.top: parent.top
    anchors.margins: 20
    width: 470
    height: contentCol.implicitHeight + 2 * 26
    radius: 18
    color: Qt.rgba(12/255, 12/255, 20/255, 0.97)
    border.color: Qt.rgba(168/255, 85/255, 247/255, 0.45)
    border.width: 1
    visible: false
    opacity: 0.0
    z: 60

    Behavior on opacity { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }

    function present() {
        visible = true
        opacity = 1.0
        if (displayService !== null)
            displayService.refreshNow()
    }

    function dismiss() {
        opacity = 0.0
        dismissed()
        hideDelay.restart()
    }

    Timer {
        id: hideDelay
        interval: 200
        onTriggered: {
            if (displayPowerPanel.opacity === 0.0)
                displayPowerPanel.visible = false
        }
    }

    Column {
        id: contentCol
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: 26
        spacing: 16

        // ---------- header ----------
        Row {
            width: contentCol.width
            spacing: 10

            Text {
                text: "Display & Power"
                color: "#f0f0fa"
                font.family: "Inter"
                font.pixelSize: 18
                font.weight: Font.DemiBold
                width: parent.width - 46 - 10
            }

            Rectangle {
                width: 46; height: 22; radius: 11
                color: onBattery ? "#b45309" : "#15803d"
                Text {
                    anchors.centerIn: parent
                    text: onBattery ? "BATTERY" : "AC"
                    color: "#ffffff"
                    font.family: "DM Sans"
                    font.pixelSize: 10
                    font.bold: true
                }
            }
        }

        Text {
            width: contentCol.width
            text: currentRes + "  at  " + currentHz + " Hz   (highest offered: " + maxHz + " Hz)"
            color: "#9a9ab6"
            font.family: "DM Sans"
            font.pixelSize: 12
        }

        // ---------- adaptive refresh ----------
        Rectangle {
            width: contentCol.width
            height: 74
            radius: 14
            color: Qt.rgba(255/255, 255/255, 255/255, 0.04)
            border.color: adaptiveActive ? Qt.rgba(168/255, 85/255, 247/255, 0.5) : Qt.rgba(255/255, 255/255, 255/255, 0.1)

            Column {
                anchors.fill: parent
                anchors.margins: 14
                spacing: 4

                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: "Adaptive refresh rate"
                        color: "#e4e4f2"
                        font.family: "Inter"
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        width: parent.width - 52 - 8
                    }

                    // Real switch wired to the real policy
                    Rectangle {
                        width: 52; height: 26; radius: 13
                        color: adaptiveActive ? "#10b981" : Qt.rgba(255/255, 255/255, 255/255, 0.14)
                        Behavior on color { ColorAnimation { duration: 160 } }
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            x: adaptiveActive ? 28 : 4
                            width: 20; height: 20; radius: 10
                            color: "#ffffff"
                            Behavior on x { NumberAnimation { duration: 150 } }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                if (displayService !== null)
                                    displayService.setAdaptiveRefreshActive(!adaptiveActive)
                            }
                        }
                    }
                }
                Text {
                    width: parent.width
                    wrapMode: Text.Wrap
                    text: adaptiveActive
                          ? "running - max rate on AC (" + maxHz + " Hz), 60 Hz (closest supported) on battery"
                          : "off - manual rate control"
                    color: "#8d8da8"
                    font.family: "DM Sans"
                    font.pixelSize: 11
                }
            }
        }

        // ---------- Volt Turbo with LED mirror ----------
        Rectangle {
            width: contentCol.width
            height: 96
            radius: 14
            color: Qt.rgba(255/255, 255/255, 255/255, 0.04)
            border.color: turboActive ? Qt.rgba(239/255, 68/255, 68/255, 0.55) : Qt.rgba(255/255, 255/255, 255/255, 0.1)

            Column {
                anchors.fill: parent
                anchors.margins: 14
                spacing: 6

                Row {
                    width: parent.width
                    spacing: 10

                    Text {
                        text: "Volt Turbo"
                        color: "#e4e4f2"
                        font.family: "Inter"
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        width: parent.width - 176
                    }

                    // The LED indicator: mirrors turboActive truthfully
                    Rectangle {
                        id: turboLed
                        width: 12; height: 12; radius: 6
                        anchors.verticalCenter: parent.verticalCenter
                        color: turboActive ? "#ff4d4d" : "#3a3a4a"
                        border.color: turboActive ? "#ff8080" : "#2a2a38"
                        SequentialAnimation on opacity {
                            running: turboActive
                            loops: Animation.Infinite
                            NumberAnimation { from: 1.0; to: 0.45; duration: 700 }
                            NumberAnimation { from: 0.45; to: 1.0; duration: 700 }
                        }
                    }

                    Rectangle {
                        width: 96; height: 26; radius: 13
                        color: turboActive ? "#ef4444" : Qt.rgba(255/255, 255/255, 255/255, 0.14)
                        Behavior on color { ColorAnimation { duration: 160 } }
                        Text {
                            anchors.centerIn: parent
                            text: turboActive ? "ENGAGED" : "off"
                            color: turboActive ? "#ffffff" : "#b8b8cc"
                            font.family: "DM Sans"
                            font.pixelSize: 11
                            font.bold: true
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                if (displayService !== null)
                                    displayService.toggleTurbo()
                            }
                        }
                    }
                }

                Text {
                    width: parent.width
                    wrapMode: Text.Wrap
                    text: turboActive
                          ? "High Performance scheme + aggressive processor boost active"
                          : "High Performance scheme with aggressive boost bundled into one real switch"
                    color: "#8d8da8"
                    font.family: "DM Sans"
                    font.pixelSize: 11
                }
            }
        }

        // ---------- Travel Mode ----------
        Rectangle {
            width: contentCol.width
            height: 76
            radius: 14
            color: Qt.rgba(255/255, 255/255, 255/255, 0.04)
            border.color: travelModeActive ? Qt.rgba(56/255, 189/255, 248/255, 0.5) : Qt.rgba(255/255, 255/255, 255/255, 0.1)

            Row {
                anchors.fill: parent
                anchors.margins: 14
                spacing: 8

                Column {
                    width: parent.width - 96 - 92
                    spacing: 4
                    Text {
                        text: "Travel Mode"
                        color: "#e4e4f2"
                        font.family: "Inter"
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.Wrap
                        text: travelModeActive
                              ? "Power Saver scheme active - every watt conserved"
                              : "real Power Saver scheme; opposite of Turbo, they exclude each other"
                        color: "#8d8da8"
                        font.family: "DM Sans"
                        font.pixelSize: 11
                    }
                }

                Item { width: 1; height: 1 }

                Rectangle {
                    width: 96; height: 28; radius: 14
                    anchors.verticalCenter: parent.verticalCenter
                    color: travelModeActive ? "#38bdf8" : Qt.rgba(255/255, 255/255, 255/255, 0.14)
                    Behavior on color { ColorAnimation { duration: 160 } }
                    Text {
                        anchors.centerIn: parent
                        text: travelModeActive ? "ON" : "off"
                        color: travelModeActive ? "#082f49" : "#b8b8cc"
                        font.family: "DM Sans"
                        font.pixelSize: 11
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (displayService !== null)
                                displayService.toggleTravelMode()
                        }
                    }
                }
            }
        }

        // ---------- Smart Sleep (real PresenceService) ----------
        Rectangle {
            id: sleepCard
            width: contentCol.width
            height: sleepColumn.implicitHeight + 28
            radius: 14
            color: Qt.rgba(255/255, 255/255, 255/255, 0.04)
            border.color: smartSleepArmed ? Qt.rgba(52/255, 211/255, 153/255, 0.5)
                                          : Qt.rgba(255/255, 255/255, 255/255, 0.1)

            readonly property var presence: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null ? VoltraDaemon.presence : null
            readonly property bool smartSleepArmed: presence !== null ? presence.smartSleepArmed : false
            readonly property bool presenceDetected: presence !== null ? presence.presenceDetected : false
            readonly property int idleFor: presence !== null ? presence.idleForSeconds : 0
            readonly property int sleepAfter: presence !== null ? presence.sleepAfterMinutes : 0
            readonly property string presenceLine: presence !== null ? presence.statusLine : ""

            Column {
                id: sleepColumn
                anchors.top: parent.top
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.margins: 14
                spacing: 6

                Row {
                    width: parent.width
                    spacing: 8

                    Text {
                        text: "Smart Sleep"
                        color: "#e4e4f2"
                        font.family: "Inter"
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        width: parent.width - 52 - 8
                    }

                    // Real switch: arms the presence-driven sleep timer
                    Rectangle {
                        width: 52; height: 26; radius: 13
                        color: smartSleepArmed ? "#10b981" : Qt.rgba(255/255, 255/255, 255/255, 0.14)
                        Behavior on color { ColorAnimation { duration: 160 } }
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            x: smartSleepArmed ? 28 : 4
                            width: 20; height: 20; radius: 10
                            color: "#ffffff"
                            Behavior on x { NumberAnimation { duration: 150 } }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                if (sleepCard.presence !== null)
                                    sleepCard.presence.smartSleepArmed = !smartSleepArmed
                            }
                        }
                    }
                }

                Text {
                    width: parent.width
                    wrapMode: Text.Wrap
                    text: smartSleepArmed
                          ? "armed - suspends after " + sleepAfter + " min idle · idle now " + idleFor + " s · you " + (presenceDetected ? "detected" : "not detected")
                          : "disarmed - the machine will not suspend itself"
                    color: "#8d8da8"
                    font.family: "DM Sans"
                    font.pixelSize: 11
                }

                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    text: presenceLine
                    color: "#6ee7b7"
                    font.family: "DM Sans"
                    font.pixelSize: 11
                }
            }
        }

        // ---------- real mode table ----------
        Text {
            text: "Modes the driver offers"
            color: "#c2c2da"
            font.family: "Inter"
            font.pixelSize: 13
            font.weight: Font.DemiBold
        }

        ListView {
            id: modesView
            width: contentCol.width
            height: 116
            clip: true
            spacing: 2

            ScrollBar.vertical: ScrollBar {}

            model: modesProxy
            property var modesProxy: {
                var out = []
                if (displayService !== null) {
                    var modes = displayService.describeModes()
                    var count = Math.min(modes.length, 60)
                    for (var i = 0; i < count; i++) {
                        var m = modes[i]
                        out.push({
                                     widthPx: m.width,
                                     heightPx: m.height,
                                     rateHz: m.rateHz
                                 })
                    }
                }
                return out
            }

            delegate: Row {
                width: modesView.width
                height: 22
                spacing: 0
                Text {
                    text: widthPx + " x " + heightPx
                    color: "#a8a8c4"
                    width: 180
                    font.family: "DM Mono"
                    font.pixelSize: 11
                    horizontalAlignment: Text.AlignLeft
                    leftPadding: 8
                }
                Text {
                    text: rateHz + " Hz"
                    color: rateHz === maxHz ? "#7ce38b" : "#8a8aa4"
                    width: 90
                    font.family: "DM Mono"
                    font.pixelSize: 11
                }
                Rectangle {
                    width: 6
                    height: 6
                    radius: 3
                    anchors.verticalCenter: parent.verticalCenter
                    color: rateHz === currentHz ? "#a855f7"
                           : (rateHz === maxHz || rateHz <= 60 && rateHz > 0 ? "#5f88ff" : "transparent")
                }
            }
        }

        // ---------- live status from DisplayService (real reasons) ----------
        Rectangle {
            width: contentCol.width
            height: 46
            radius: 12
            color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
            Text {
                anchors.fill: parent
                anchors.margins: 10
                elide: Text.ElideRight
                text: statusLine
                color: "#c4b5fd"
                font.family: "DM Sans"
                font.pixelSize: 11
                verticalAlignment: Text.AlignVCenter
            }
        }
    }
}
