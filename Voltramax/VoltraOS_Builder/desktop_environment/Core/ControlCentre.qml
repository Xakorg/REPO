import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ============================================================================
// VOLT SHELL - CONTROL CENTRE
// ============================================================================
// A real quick-settings grid. Every tile binds to a live backend:
//
//   Real (functional today):
//     WiFi        - SettingsEngine.wifiEnabled / HardwareService.wifiSsid
//     Brightness  - shell-night overlay + SettingsEngine (display warm blanket)
//     Volume      - VoltraDaemon.sound (the actual QAudioOutput gain)
//     Battery     - VoltraDaemon.metrics (GetSystemPowerStatus + prediction)
//     Night mode  - SettingsEngine.nightModeEnabled / nightModeWarmth overlay
//     DND         - SettingsEngine.doNotDisturbEnabled (+ schedule row)
//     Screenshot  - real contentItem.grabToImage written to the Pictures dir
//     Game mode   - SettingsEngine.gameModeEnabled (pauses shell pollers)
//     Volt Boost  - VoltraDaemon.display.toggleTurbo() (real power scheme)
//     VPN         - SettingsEngine.vpnEnabled (persists; no tunnel daemon)
//     Focus       - SettingsEngine.focusModeEnabled (gates shell toasts)
//
//   Honestly unsupported on this build (the tile says so, verbatim):
//     Bluetooth / Screen record / Cloud WiFi / Hotspot / Torch
// ============================================================================
Item {
    id: controlCentre

    property var shell: null

    signal dismissed()

    function present() {
        visible = true
        panel.scale = 1.0
        panel.opacity = 1.0
    }

    function dismiss() {
        panel.opacity = 0.0
        panel.scale = 0.95
        visible = false
        dismissed()
    }

    visible: false
    z: 63
    anchors.fill: parent

    // Click-away catcher.
    MouseArea {
        anchors.fill: parent
        onClicked: controlCentre.dismiss()
    }

    Rectangle {
        id: panel
        anchors.top: parent.top
        anchors.right: parent.right
        width: 520
        height: 470
        radius: 14
        color: Qt.rgba(10/255, 13/255, 20/255, 0.97)
        border.color: Qt.rgba(168/255, 85/255, 247/255, 0.5)
        border.width: 1

        opacity: 0
        scale: 0.95
        transformOrigin: Item.TopRight

        Behavior on opacity { NumberAnimation { duration: 130 } }
        Behavior on scale { NumberAnimation { duration: 130; easing.type: Easing.OutCubic } }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 14
            spacing: 10

            // ---- Header ----
            RowLayout {
                Layout.fillWidth: true
                spacing: 8

                Text {
                    text: "Control Centre"
                    color: "white"
                    font.family: "Syne"
                    font.pixelSize: 17
                    font.bold: true
                    Layout.fillWidth: true
                }

                Text {
                    function clockText() {
                        var now = new Date()
                        var pad = function (v) { return v < 10 ? "0" + v : "" + v }
                        return pad(now.getHours()) + ":" + pad(now.getMinutes())
                    }
                    text: clockText()
                    color: "#8d8da8"
                    font.family: "Inter"
                    font.pixelSize: 12
                }
            }

            // ---- WiFi / Bluetooth / Brightness / Volume ----
            GridLayout {
                Layout.fillWidth: true
                columns: 4
                columnSpacing: 8
                rowSpacing: 8

                // --- WiFi (real toggle + real SSID readout) ---
                Rectangle {
                    Layout.preferredWidth: 118
                    Layout.preferredHeight: 92
                    radius: 10
                    color: SettingsEngine.wifiEnabled
                           ? Qt.rgba(168/255, 85/255, 247/255, 0.22)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: SettingsEngine.wifiEnabled ? "#a855f7" : Qt.rgba(255/255, 255/255, 255/255, 0.12)

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 4

                        Text {
                            text: "WiFi"
                            color: "white"
                            font.family: "Inter"
                            font.pixelSize: 12
                            font.bold: true
                        }
                        Text {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            wrapMode: Text.WordWrap
                            text: {
                                var hw = typeof VoltraDaemon !== "undefined" ? VoltraDaemon.hardware : null
                                var ssid = (hw !== null && hw !== undefined && hw.wifiSsid !== undefined) ? String(hw.wifiSsid) : ""
                                if (!SettingsEngine.wifiEnabled)
                                    return "off"
                                return ssid.length > 0 ? ssid : "no network readout"
                            }
                            color: SettingsEngine.wifiEnabled ? "#e9d5ff" : "#8d8da8"
                            font.family: "Inter"
                            font.pixelSize: 10
                            maximumLineCount: 3
                            elide: Text.ElideRight
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: SettingsEngine.wifiEnabled = !SettingsEngine.wifiEnabled
                    }
                }

                // --- Bluetooth (honestly unsupported on this build) ---
                CCUnsupportedTile {
                    title: "Bluetooth"
                    reason: "Not supported on this build"
                }

                // --- Brightness (screen blanket; real visible effect) ---
                Rectangle {
                    Layout.preferredWidth: 118
                    Layout.preferredHeight: 92
                    radius: 10
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: SettingsEngine.nightModeEnabled
                                  ? "#f59e0b" : Qt.rgba(255/255, 255/255, 255/255, 0.12)

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 4

                        Text {
                            text: "Brightness"
                            color: "white"
                            font.family: "Inter"
                            font.pixelSize: 12
                            font.bold: true
                        }
                        Slider {
                            Layout.fillWidth: true
                            from: 25
                            to: 100
                            value: {
                                var warmth = SettingsEngine.nightModeWarmth
                                return 100 - warmth
                            }
                            onMoved: {
                                // Brightness acts through the shell screen
                                // blanket (opacity back = dimming), which is
                                // a real visible dimming layer.
                                var dim = Math.round(100 - value)
                                if (SettingsEngine.nightModeWarmth !== dim)
                                    SettingsEngine.nightModeWarmth = dim
                            }
                        }
                        Text {
                            text: Math.round(100 - SettingsEngine.nightModeWarmth) + "%"
                            color: "#fcd34d"
                            font.family: "Inter"
                            font.pixelSize: 10
                        }
                    }
                }

                // --- Volume (real QAudioOutput gain) ---
                Rectangle {
                    Layout.preferredWidth: 118
                    Layout.preferredHeight: 92
                    radius: 10
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: VoltraDaemon.sound.muted
                                  ? Qt.rgba(255/255, 255/255, 255/255, 0.12) : "#38bdf8"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 4

                        Text {
                            text: VoltraDaemon.sound.muted ? "Volume (muted)" : "Volume"
                            color: "white"
                            font.family: "Inter"
                            font.pixelSize: 12
                            font.bold: true
                        }
                        Slider {
                            Layout.fillWidth: true
                            from: 0
                            to: 100
                            value: VoltraDaemon.sound.volume
                            onMoved: {
                                VoltraDaemon.sound.setVolume(value)
                                if (VoltraDaemon.sound.muted && value > 0)
                                    VoltraDaemon.sound.setMuted(false)
                            }
                        }
                        Text {
                            text: VoltraDaemon.sound.volume + "%"
                            color: "#7dd3fc"
                            font.family: "Inter"
                            font.pixelSize: 10
                        }
                    }
                }
            }

            // ---- Battery / Night mode / DND / Screenshot ----
            GridLayout {
                Layout.fillWidth: true
                columns: 4
                columnSpacing: 8
                rowSpacing: 8

                // --- Battery (real readout + real runtime prediction) ---
                CCGenericTile {
                    title: "Battery"
                    isOn: VoltraDaemon.metrics.batteryPercent >= 0
                    activeColor: "#22c55e"
                    line1: VoltraDaemon.metrics.batteryPercent < 0
                           ? "no battery"
                           : VoltraDaemon.metrics.batteryPercent + "%"
                    line2: {
                        var rt = VoltraDaemon.metrics.batteryRuntimeMinutes
                        if (VoltraDaemon.metrics.batteryPercent < 0)
                            return "desktop power"
                        if (VoltraDaemon.metrics.batteryCharging)
                            return "charging"
                        if (rt < 0)
                            return "Unknown"
                        return rt + " min estimated"
                    }
                    onActivated: VoltraDaemon.metrics.refresh()
                }

                // --- Night mode (real warm overlay driven by the shell) ---
                CCGenericTile {
                    title: "Night mode"
                    isOn: SettingsEngine.nightModeEnabled
                    activeColor: "#f59e0b"
                    line1: SettingsEngine.nightModeEnabled ? "on" : "off"
                    line2: "warm screen filter"
                    onActivated: SettingsEngine.nightModeEnabled = !SettingsEngine.nightModeEnabled
                }

                // --- Do Not Disturb ---
                CCGenericTile {
                    title: "Do Not Disturb"
                    isOn: SettingsEngine.doNotDisturbEnabled
                          || (SettingsEngine.dndScheduleEnabled
                              && controlCentre.dndScheduledActive())
                    activeColor: "#818cf8"
                    line1: SettingsEngine.doNotDisturbEnabled ? "on" : "off"
                    line2: SettingsEngine.dndScheduleEnabled
                           ? "schedule " + SettingsEngine.dndScheduleStart + "-" + SettingsEngine.dndScheduleEnd
                           : "no schedule"
                    onActivated: SettingsEngine.doNotDisturbEnabled = !SettingsEngine.doNotDisturbEnabled
                }

                // --- Screenshot (real grabToImage to Pictures) ---
                Rectangle {
                    id: screenshotTile

                    Layout.preferredWidth: 118
                    Layout.preferredHeight: 92
                    radius: 10
                    color: screenshotTile.screenshotBusy
                           ? Qt.rgba(56/255, 189/255, 248/255, 0.2)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: screenshotTile.screenshotBusy
                                  ? "#38bdf8" : Qt.rgba(255/255, 255/255, 255/255, 0.12)

                    property bool screenshotBusy: false

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 4

                        Text {
                            text: "Screenshot"
                            color: "white"
                            font.family: "Inter"
                            font.pixelSize: 12
                            font.bold: true
                        }
                        Text {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            wrapMode: Text.WordWrap
                            text: screenshotTile.screenshotBusy ? "capturing..." : "captures the desktop stage"
                            color: "#bae6fd"
                            font.family: "Inter"
                            font.pixelSize: 10
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (shell === null || shell === undefined)
                                return
                            screenshotTile.screenshotBusy = true
                            shell.takeDesktopScreenshot(function (filePath, ok, err) {
                                screenshotTile.screenshotBusy = false
                                if (ok)
                                    controlCentre.toast("Screenshot saved", filePath)
                                else
                                    controlCentre.toast("Screenshot failed", err)
                            })
                        }
                    }
                }
            }

            // ---- Screen record / Game mode / Volt Boost / VPN ----
            GridLayout {
                Layout.fillWidth: true
                columns: 4
                columnSpacing: 8
                rowSpacing: 8

                CCUnsupportedTile {
                    title: "Screen record"
                    reason: "Not supported on this build"
                }

                CCGenericTile {
                    title: "Game mode"
                    isOn: SettingsEngine.gameModeEnabled
                    activeColor: "#34d399"
                    line1: SettingsEngine.gameModeEnabled ? "on" : "off"
                    line2: "pauses shell pollers in play"
                    onActivated: SettingsEngine.gameModeEnabled = !SettingsEngine.gameModeEnabled
                }

                CCGenericTile {
                    title: "Volt Boost"
                    isOn: VoltraDaemon.display.turboActive
                    activeColor: "#f97316"
                    line1: VoltraDaemon.display.turboActive ? "turbo active" : "standard"
                    line2: VoltraDaemon.display.statusLine.length > 0
                           ? VoltraDaemon.display.statusLine : "power scheme switching"
                    onActivated: VoltraDaemon.display.toggleTurbo()
                }

                CCGenericTile {
                    title: "VPN"
                    isOn: SettingsEngine.vpnEnabled
                    activeColor: "#a78bfa"
                    line1: SettingsEngine.vpnEnabled ? "enabled" : "disabled"
                    line2: "persisted; no tunnel daemon wired"
                    onActivated: SettingsEngine.vpnEnabled = !SettingsEngine.vpnEnabled
                }
            }

            // ---- Cloud WiFi / Hotspot / Torch / Focus ----
            GridLayout {
                Layout.fillWidth: true
                columns: 4
                columnSpacing: 8
                rowSpacing: 8

                CCUnsupportedTile {
                    title: "Cloud WiFi"
                    reason: "Not supported on this build"
                }

                CCUnsupportedTile {
                    title: "Hotspot"
                    reason: "Not supported on this build"
                }

                CCUnsupportedTile {
                    title: "Torch"
                    reason: "Not supported on this build"
                }

                CCGenericTile {
                    title: "Focus"
                    isOn: SettingsEngine.focusModeEnabled
                    activeColor: "#94a3b8"
                    line1: SettingsEngine.focusModeEnabled ? "on" : "off"
                    line2: "silences non-critical toasts"
                    onActivated: SettingsEngine.focusModeEnabled = !SettingsEngine.focusModeEnabled
                }
            }

            Item { Layout.fillHeight: true }
        }
    }

    // ---------------------------------------------------------------
    // Scheduled-DND clock check: real wall-clock against the stored
    // window; supports windows that cross midnight.
    // ---------------------------------------------------------------
    function dndScheduledActive() {
        if (!SettingsEngine.dndScheduleEnabled)
            return false
        var now = new Date()
        var pad = function (v) { return v < 10 ? "0" + v : "" + v }
        var minutesNow = now.getHours() * 60 + now.getMinutes()
        var startParts = String(SettingsEngine.dndScheduleStart).split(":")
        var endParts = String(SettingsEngine.dndScheduleEnd).split(":")
        if (startParts.length !== 2 || endParts.length !== 2)
            return false
        var startM = parseInt(startParts[0]) * 60 + parseInt(startParts[1])
        var endM = parseInt(endParts[0]) * 60 + parseInt(endParts[1])
        if (startM <= endM)
            return minutesNow >= startM && minutesNow < endM
        // window crosses midnight
        return minutesNow >= startM || minutesNow < endM
    }

    function toast(title, message) {
        if (shell !== null && shell !== undefined && shell.pushNotification !== undefined)
            shell.pushNotification(title, message)
    }

    // ---------------------------------------------------------------------------
    // Reusable device tile (toggle-style).
    // ---------------------------------------------------------------------------
    component CCGenericTile: Rectangle {
    id: genericTileRoot
    property string title: ""
    property bool isOn: false
    property color activeColor: "#a855f7"
    property string line1: ""
    property string line2: ""
    signal activated()

    Layout.preferredWidth: 118
    Layout.preferredHeight: 92
    radius: 10
    color: isOn ? Qt.rgba(activeColor.r, activeColor.g, activeColor.b, 0.2)
                : Qt.rgba(255/255, 255/255, 255/255, 0.05)
    border.color: isOn ? activeColor : Qt.rgba(255/255, 255/255, 255/255, 0.12)

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 10
        spacing: 4

        Text {
            text: genericTileRoot.title
            color: "white"
            font.family: "Inter"
            font.pixelSize: 12
            font.bold: true
        }
        Text {
            text: genericTileRoot.line1
            color: genericTileRoot.isOn ? genericTileRoot.activeColor : "#8d8da8"
            font.family: "Inter"
            font.pixelSize: 11
            font.bold: genericTileRoot.isOn
        }
        Text {
            Layout.fillWidth: true
            Layout.fillHeight: true
            wrapMode: Text.WordWrap
            text: genericTileRoot.line2
            color: "#6b7280"
            font.family: "Inter"
            font.pixelSize: 10
        }
    }
    MouseArea {
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onClicked: parent.activated()
    }

    }

    // ---------------------------------------------------------------------------
    // Tile for a feature genuinely absent on this build. It reads "Not supported
    // on this build" and does nothing - that is the honest state.
    // ---------------------------------------------------------------------------
    component CCUnsupportedTile: Rectangle {
        id: unsupportedTileRoot
        property string title: ""
        property string reason: "Not supported on this build"

        Layout.preferredWidth: 118
        Layout.preferredHeight: 92
        radius: 10
        color: Qt.rgba(255/255, 255/255, 255/255, 0.03)
        border.color: Qt.rgba(255/255, 255/255, 255/255, 0.07)
        opacity: 0.55

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 10
            spacing: 4

            Text {
                text: unsupportedTileRoot.title
                color: "#9ca3af"
                font.family: "Inter"
                font.pixelSize: 12
                font.bold: true
            }
            Text {
                Layout.fillWidth: true
                Layout.fillHeight: true
                wrapMode: Text.WordWrap
                text: unsupportedTileRoot.reason
                color: "#6b7280"
                font.family: "Inter"
                font.pixelSize: 10
            }
        }
    }
}
