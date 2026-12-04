import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// ConsoleMode - the Xbox-style dashboard
// ============================================================================
//
// A console-style dashboard overlay for the desktop session. Tiles are real:
//
//   * app tiles come from the same launchable registry the shell launches
//     from (shell.consoleTiles - the exact appsModel rows),
//   * the games rail lists the aggregator's real library
//     (shell.consoleGames - GameAggregatorService inventory entries),
//   * the system rail holds live system meter tiles (CPU / RAM from the
//     daemon's real stats) plus real cards that open the power panel, the
//     vault and the workspace overview,
//   * the recents rail mirrors the shell's genuine recent list.
//
// Control scheme mirrors a gamepad dash, driven from the keyboard:
//   * Left / Right walk the tiles in the active rail,
//   * Up / Down switch rails (games, apps, system, recents),
//   * Enter = A (activate tile), Backspace = B (leave the overlay),
//   * Esc leaves back to the desktop.
// ============================================================================

Rectangle {
    id: consoleDash

    property var shell: null

    // Live rails. The shell refreshes these whenever its registry changes:
    //   consoleTiles: [{name, iconSource, iconColor, launchFile, appType}]
    //   consoleGames: [{name, iconSource, iconColor, uri, appType?}]  (or a
    //                 models shape the aggregator actually publishes)
    //   consoleRecents: same shape as consoleTiles
    property var consoleTiles: []
    property var consoleGames: []
    property var consoleRecents: []

    // activeSystemTab: 0 power, 1 security, 2 presence
    property int activeSystemTab: 0

    signal launchApp(var tile)
    signal launchGame(var gameTile)
    signal openPowerPanel()
    signal openVaultPanel()
    signal openWorkspaces()
    signal dismissed()

    anchors.fill: parent
    z: 65
    color: Qt.rgba(4/255, 4/255, 9/255, 0.96)
    visible: false
    opacity: 0.0

    Behavior on opacity { NumberAnimation { duration: 220; easing.type: Easing.OutCubic } }

    // ------------------------------------------------------------------
    // Presentation + keyboard model
    // ------------------------------------------------------------------
    property int selectedRail: 1
    readonly property int railCount: 4

    property int gamesCursor: 0
    property int appsCursor: 0
    property int systemCursor: 0
    property int recentsCursor: 0

    function present() {
        visible = true
        opacity = 1.0
        selectedRail = 1
        consoleDash.forceActiveFocus()
    }

    function dismiss() {
        opacity = 0.0
        dismissed()
        hideDelay.restart()
    }

    Timer {
        id: hideDelay
        interval: 240
        onTriggered: {
            if (consoleDash.opacity === 0.0)
                consoleDash.visible = false
        }
    }

    function cursorInCurrentRail() {
        if (selectedRail === 0) return { count: consoleGames.length, idx: gamesCursor }
        if (selectedRail === 1) return { count: consoleTiles.length, idx: appsCursor }
        if (selectedRail === 2) return { count: 3, idx: systemCursor }  // power / vault / workspaces
        return { count: consoleRecents.length, idx: recentsCursor }
    }

    Keys.onPressed: (event) => {
        var rail = cursorInCurrentRail()
        if (event.key === Qt.Key_Left) {
            var k = rail.idx - 1
            if (k < 0) k = Math.max(0, rail.count - 1)
            if (selectedRail === 0) gamesCursor = k
            else if (selectedRail === 1) appsCursor = k
            else if (selectedRail === 2) systemCursor = k
            else recentsCursor = k
            event.accepted = true
        } else if (event.key === Qt.Key_Right) {
            var k2 = rail.idx + 1
            if (rail.count > 0 && k2 >= rail.count) k2 = 0
            if (selectedRail === 0) gamesCursor = k2
            else if (selectedRail === 1) appsCursor = k2
            else if (selectedRail === 2) systemCursor = k2
            else recentsCursor = k2
            event.accepted = true
        } else if (event.key === Qt.Key_Up) {
            selectedRail = (selectedRail - 1 + railCount) % railCount
            event.accepted = true
        } else if (event.key === Qt.Key_Down) {
            selectedRail = (selectedRail + 1) % railCount
            event.accepted = true
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            activateSelected()
            event.accepted = true
        } else if (event.key === Qt.Key_Escape || event.key === Qt.Key_Backspace) {
            dismiss()
            event.accepted = true
        }
    }

    // ------------------------------------------------------------------
    // Real activation semantics per rail
    // ------------------------------------------------------------------
    function activateSelected() {
        if (selectedRail === 0 && consoleGames.length > 0) {
            launchGame(consoleGames[Math.min(gamesCursor, consoleGames.length - 1)])
        } else if (selectedRail === 1 && consoleTiles.length > 0) {
            launchApp(consoleTiles[Math.min(appsCursor, consoleTiles.length - 1)])
        } else if (selectedRail === 2) {
            if (systemCursor === 0) openPowerPanel()
            else if (systemCursor === 1) openVaultPanel()
            else openWorkspaces()
        } else if (selectedRail === 3 && consoleRecents.length > 0) {
            launchApp(consoleRecents[Math.min(recentsCursor, consoleRecents.length - 1)])
        }
    }

    // ==================================================================
    // Header + real machine stats
    // ==================================================================
    Row {
        id: headerRow
        anchors.top: parent.top
        anchors.topMargin: 36
        anchors.left: parent.left
        anchors.leftMargin: 60
        spacing: 20

        Canvas {
            width: 46; height: 46
            anchors.verticalCenter: parent.verticalCenter
            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                ctx.strokeStyle = "#10b981"
                ctx.lineWidth = 3
                ctx.beginPath()
                ctx.arc(23, 23, 19, 0, Math.PI * 2)
                ctx.stroke()
                ctx.fillStyle = "#10b981"
                ctx.beginPath()
                ctx.arc(23, 23, 7, 0, Math.PI * 2)
                ctx.fill()
            }
        }

        Column {
            anchors.verticalCenter: parent.verticalCenter
            spacing: 4
            Text {
                text: "Console Mode"
                color: "#f4f4ff"
                font.family: "Inter"
                font.pixelSize: 26
                font.weight: Font.DemiBold
            }
            Row {
                spacing: 14
                Text {
                    text: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                          ? "CPU " + VoltraDaemon.cpuUsage.toFixed(0) + "%"
                          : ""
                    color: "#8fd6a5"
                    font.family: "DM Mono"
                    font.pixelSize: 13
                }
                Text {
                    text: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                          ? "RAM " + VoltraDaemon.ramUsage.toFixed(0) + "%"
                          : ""
                    color: "#8fd6a5"
                    font.family: "DM Mono"
                    font.pixelSize: 13
                }
                Text {
                    text: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                          ? "up " + VoltraDaemon.uptimeSeconds + " s"
                          : ""
                    color: "#8a8aa8"
                    font.family: "DM Mono"
                    font.pixelSize: 13
                }
            }
        }
    }

    // ==================================================================
    // The four rails
    // ==================================================================
    Column {
        id: railColumn
        anchors.top: headerRow.bottom
        anchors.topMargin: 34
        anchors.left: parent.left
        anchors.leftMargin: 60
        anchors.right: parent.right
        anchors.rightMargin: 60
        anchors.bottom: guidanceBar.top
        anchors.bottomMargin: 20
        spacing: 18

        // -------- rail 0: games arm --------
        Text {
            text: "GAMES"
            color: selectedRail === 0 ? "#7ef0a2" : "#5d6f75"
            font.family: "Inter"
            font.pixelSize: 13
            font.weight: Font.DemiBold
            visible: consoleGames.length > 0
        }
        Repeater {
            model: 1
            delegate: Row {
                spacing: 18
                Repeater {
                    model: consoleGames
                    delegate: Rectangle {
                        width: 150; height: 150; radius: 14
                        color: selectedRail === 0 && index === gamesCursor
                               ? Qt.rgba(126/255, 240/255, 162/255, 0.16)
                               : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                        border.color: selectedRail === 0 && index === gamesCursor ? "#7ef0a2" : Qt.rgba(255/255, 255/255, 255/255, 0.12)
                        border.width: selectedRail === 0 && index === gamesCursor ? 2 : 1
                        scale: selectedRail === 0 && index === gamesCursor ? 1.045 : 1.0
                        Behavior on scale { NumberAnimation { duration: 140 } }
                        Behavior on border.color { ColorAnimation { duration: 140 } }

                        Column {
                            anchors.centerIn: parent
                            spacing: 8
                            Canvas {
                                width: 40; height: 40
                                anchors.horizontalCenter: parent.horizontalCenter
                                onPaint: {
                                    var ctx = getContext("2d")
                                    ctx.clearRect(0, 0, width, height)
                                    if (shell !== null && shell.drawAppIcon !== undefined)
                                        shell.drawAppIcon(ctx, modelData.iconSource,
                                                          modelData.iconColor, width, height)
                                }
                            }
                            Text {
                                anchors.horizontalCenter: parent.horizontalCenter
                                width: 120
                                elide: Text.ElideRight
                                horizontalAlignment: Text.AlignHCenter
                                text: modelData.name
                                color: "#e8e8f4"
                                font.family: "Inter"
                                font.pixelSize: 12
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                selectedRail = 0
                                gamesCursor = index
                                activateSelected()
                            }
                        }
                    }
                }
            }
        }

        // -------- rail 1: apps arm --------
        Text {
            text: "APPS"
            color: selectedRail === 1 ? "#a855f7" : "#6b567f"
            font.family: "Inter"
            font.pixelSize: 13
            font.weight: Font.DemiBold
        }
        Row {
            spacing: 18
            Repeater {
                model: consoleTiles
                delegate: Rectangle {
                    width: 128; height: 128; radius: 12
                    color: selectedRail === 1 && index === appsCursor
                           ? Qt.rgba(168/255, 85/255, 247/255, 0.18)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: selectedRail === 1 && index === appsCursor ? "#a855f7" : Qt.rgba(255/255, 255/255, 255/255, 0.12)
                    border.width: selectedRail === 1 && index === appsCursor ? 2 : 1
                    scale: selectedRail === 1 && index === appsCursor ? 1.05 : 1.0
                    Behavior on scale { NumberAnimation { duration: 140 } }

                    Column {
                        anchors.centerIn: parent
                        spacing: 8
                        Canvas {
                            width: 34; height: 34
                            anchors.horizontalCenter: parent.horizontalCenter
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                if (shell !== null && shell.drawAppIcon !== undefined)
                                    shell.drawAppIcon(ctx, modelData.iconSource,
                                                      modelData.iconColor, width, height)
                            }
                        }
                        Text {
                            width: 106
                            elide: Text.ElideRight
                            horizontalAlignment: Text.AlignHCenter
                            text: modelData.name
                            color: "#dcdcea"
                            font.family: "Inter"
                            font.pixelSize: 12
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            selectedRail = 1
                            appsCursor = index
                            activateSelected()
                        }
                    }
                }
            }
        }

        // -------- rail 2: system arm (real system cards) --------
        Text {
            text: "SYSTEM"
            color: selectedRail === 2 ? "#8fb5ff" : "#55597a"
            font.family: "Inter"
            font.pixelSize: 13
            font.weight: Font.DemiBold
        }
        Row {
            spacing: 18
            Repeater {
                model: [
                    { label: "Display & Power", tag: adaptiveVerbTag(), glyph: "settings" },
                    { label: "Secure Vault", tag: unlockedTag(), glyph: "folder" },
                    { label: "Workspaces", tag: workspaceTag(), glyph: "square" }
                ]
                delegate: Rectangle {
                    width: 220; height: 96; radius: 14
                    color: selectedRail === 2 && index === systemCursor
                           ? Qt.rgba(143/255, 181/255, 255/255, 0.14)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: selectedRail === 2 && index === systemCursor ? "#8fb5ff" : Qt.rgba(255/255, 255/255, 255/255, 0.12)
                    border.width: selectedRail === 2 && index === systemCursor ? 2 : 1
                    scale: selectedRail === 2 && index === systemCursor ? 1.04 : 1.0
                    Behavior on scale { NumberAnimation { duration: 140 } }

                    Row {
                        anchors.centerIn: parent
                        spacing: 12
                        Canvas {
                            width: 26; height: 26
                            anchors.verticalCenter: parent.verticalCenter
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                if (shell !== null && shell.drawAppIcon !== undefined)
                                    shell.drawAppIcon(ctx, modelData.glyph, "#8fb5ff", width, height)
                            }
                        }
                        Column {
                            spacing: 3
                            anchors.verticalCenter: parent.verticalCenter
                            Text { text: modelData.label; color: "#e8e8f6"; font.family: "Inter"; font.pixelSize: 14 }
                            Text { text: modelData.tag; color: "#8f8fae"; font.family: "DM Sans"; font.pixelSize: 11 }
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            selectedRail = 2
                            systemCursor = index
                            activateSelected()
                        }
                    }
                }
            }
        }

        // -------- rail 3: recents arm --------
        Text {
            text: "RECENTS"
            color: selectedRail === 3 ? "#ffd166" : "#6f6552"
            font.family: "Inter"
            font.pixelSize: 13
            font.weight: Font.DemiBold
            visible: consoleRecents.length > 0
        }
        Row {
            spacing: 14
            Repeater {
                model: consoleRecents
                delegate: Rectangle {
                    width: 116; height: 92; radius: 10
                    color: selectedRail === 3 && index === recentsCursor
                           ? Qt.rgba(255/255, 255/255, 209/255, 0.12)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.04)
                    border.color: selectedRail === 3 && index === recentsCursor ? "#ffd166" : Qt.rgba(255/255, 255/255, 255/255, 0.1)
                    border.width: selectedRail === 3 && index === recentsCursor ? 2 : 1

                    Column {
                        anchors.centerIn: parent
                        spacing: 6
                        Canvas {
                            width: 26; height: 26
                            anchors.horizontalCenter: parent.horizontalCenter
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                if (shell !== null && shell.drawAppIcon !== undefined)
                                    shell.drawAppIcon(ctx, modelData.iconSource,
                                                      modelData.iconColor, width, height)
                            }
                        }
                        Text {
                            width: 100
                            elide: Text.ElideRight
                            horizontalAlignment: Text.AlignHCenter
                            text: modelData.name
                            color: "#d8d8e6"
                            font.family: "Inter"
                            font.pixelSize: 11
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            selectedRail = 3
                            recentsCursor = index
                            activateSelected()
                        }
                    }
                }
            }
        }
    }

    // tags read live from the real services
    function adaptiveVerbTag() {
        if (typeof VoltraDaemon === "undefined" || VoltraDaemon === null) return "service offline"
        var ds = VoltraDaemon.display
        if (ds === null) return "service offline"
        var verb = ds.adaptiveRefreshActive ? "adaptive on" : "adaptive off"
        var turbo = ds.turboActive ? " · Turbo" : ""
        var travel = ds.travelModeActive ? " · Travel" : ""
        return verb + turbo + travel
    }

    function unlockedTag() {
        if (typeof VoltraDaemon === "undefined" || VoltraDaemon === null) return "service offline"
        var v = VoltraDaemon.vault
        if (v === null) return "service offline"
        if (!v.hasPin) return "no vault yet"
        return v.unlocked ? "session open" : "locked"
    }

    function workspaceTag() {
        if (shell === null) return "shell linkage offline"
        return "workspace " + (shell.activeWorkspace + 1) + " of " + 4
    }

    // ==================================================================
    // Guidance bar (console-style bottom bar)
    // ==================================================================
    Row {
        id: guidanceBar
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 26
        anchors.left: parent.left
        anchors.leftMargin: 60
        spacing: 26

        Repeater {
            model: [
                { glyph: "A", label: "activate" },
                { glyph: "B", label: "leave" },
                { glyph: "L/R", label: "walk tiles" },
                { glyph: "U/D", label: "switch rails" }
            ]
            delegate: Row {
                spacing: 8
                Rectangle {
                    width: 24; height: 24; radius: 12
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.12)
                    Text {
                        anchors.centerIn: parent
                        text: modelData.glyph
                        color: "#eceaf8"
                        font.family: "Inter"
                        font.pixelSize: 11
                        font.bold: true
                    }
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: modelData.label
                    color: "#8b8ba6"
                    font.family: "DM Sans"
                    font.pixelSize: 12
                }
            }
        }
    }
}
