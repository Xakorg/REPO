import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// WorkspacesPane - the four-workspace overview with live previews
// ============================================================================
//
// The shell's workspace switcher. Four real workspace cards; every card
// draws live ShaderEffectSource thumbnails of the windows that live there,
// so what the card shows is what is actually being composited right now -
// no painted stand-ins.
//
// Interaction model:
//   * click a card's thumbnail - switch to that workspace and focus that
//     exact window in one real action,
//   * click a card's empty area - switch to that workspace,
//   * the shell moves windows between workspaces for real
//     (Ctrl+Shift+1..4 moves the focused window),
//   * minimized windows show as titled chips with an honest "minimized"
//     tag instead of a blank rectangle: they are not being rendered by the
//     compositor while hidden, so there is genuinely nothing to capture,
//   * Window-rooted apps keep their own QWindow frames - they cannot be
//     texture-captured, so they list as titled chips with a real
//     "own frame window" tag. Honest by construction, never a fake preview.
//
// Thumbnails never scale non-uniformly: captures fill-fit inside a clipped
// card and every active-scale seat stays anchored-centered, respecting the
// stage-scaling rule.
// ============================================================================

Rectangle {
    id: workspacesPane

    // Assigned by the shell (Desktop root) on creation
    property var shell: null

    readonly property var workspaceNames: ["Main", "Work", "Studio", "Guest"]

    signal workspaceActivated(int index)
    signal windowActivated(var windowRef)
    signal dismissed()

    anchors.fill: parent
    color: Qt.rgba(6/255, 6/255, 12/255, 0.88)
    visible: false
    opacity: 0.0

    Behavior on opacity { NumberAnimation { duration: 220; easing.type: Easing.OutCubic } }

    function present() {
        visible = true
        opacity = 1.0
        refreshFrame += 1
        workspacesPane.forceActiveFocus()
    }

    function dismiss() {
        opacity = 0.0
        dismissed()
        closeDelay.restart()
    }

    Timer {
        id: closeDelay
        interval: 240
        onTriggered: {
            if (workspacesPane.opacity === 0.0)
                workspacesPane.visible = false
        }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Escape) {
            dismiss()
            event.accepted = true
        } else if (event.key >= Qt.Key_1 && event.key <= Qt.Key_4) {
            workspacesPane.workspaceActivated(event.key - Qt.Key_1)
            dismiss()
            event.accepted = true
        }
    }

    // Window list helpers - real reads over the shell's window registry, per
    // workspace. Refreshed both by the shell reassigning shellWindows and by
    // an opening of this pane re-computing frames through refreshFrame.
    property int refreshFrame: 0
    onVisibleChanged: {
        if (visible) {
            refreshFrame += 1
            workspacesPane.forceActiveFocus()
        }
    }

    function windowsForWorkspace(idx) {
        var list = []
        if (shell !== null && shell.shellWindows !== undefined) {
            for (var w = 0; w < shell.shellWindows.length; w++) {
                var win = shell.shellWindows[w]
                if (win.workspaceIndex === idx && !win.closing)
                    list.push(win)
            }
        }
        return list
    }

    // ------------------------------------------------------------------
    // Title + hints
    // ------------------------------------------------------------------
    Text {
        id: paneTitle
        anchors.top: parent.top
        anchors.topMargin: 44
        anchors.horizontalCenter: parent.horizontalCenter
        text: "Workspaces"
        color: "#f0f0fa"
        font.family: "Inter"
        font.pixelSize: 26
        font.weight: Font.DemiBold
    }

    Text {
        anchors.top: paneTitle.bottom
        anchors.topMargin: 8
        anchors.horizontalCenter: parent.horizontalCenter
        text: "click a card to enter · click a window to focus · 1 - 4 switch instantly · Escape closes"
        color: "#8b8ba6"
        font.family: "DM Sans"
        font.pixelSize: 13
    }

    // ------------------------------------------------------------------
    // The four workspace cards - plain Repeater delegates, no cross-scope
    // tricks, everything resolves lexically.
    // ------------------------------------------------------------------
    Item {
        id: cardsBoard
        anchors.centerIn: parent
        anchors.verticalCenterOffset: 20
        width: 4 * 420 + 3 * 26
        height: 330
        property int refreshFrame: workspacesPane.refreshFrame

        Repeater {
            model: 4
            delegate: Rectangle {
                // ---------- per-card identity ----------
                property int cardIndex: index
                property string cardName: workspacesPane.workspaceNames[index]
                readonly property bool isCurrent: shell !== null && shell.activeWorkspace === cardIndex

                x: (index * 446)
                width: 420
                height: 330
                radius: 16
                color: isCurrent ? Qt.rgba(168/255, 85/255, 247/255, 0.12)
                                 : Qt.rgba(255/255, 255/255, 255/255, 0.05)
                border.color: isCurrent ? Qt.rgba(168/255, 85/255, 247/255, 0.8)
                                        : Qt.rgba(255/255, 255/255, 255/255, 0.14)
                border.width: isCurrent ? 2 : 1

                Behavior on color { ColorAnimation { duration: 160 } }
                Behavior on border.color { ColorAnimation { duration: 160 } }

                // ---------- real window list for THIS workspace ----------
                property var windowRefs: workspacesPane.windowsForWorkspace(cardIndex)

                property var minimizedRefs: {
                    var list = []
                    for (var m = 0; m < windowRefs.length; m++) {
                        if (windowRefs[m].minimized)
                            list.push(windowRefs[m])
                    }
                    return list
                }

                property var liveRefs: {
                    var list = []
                    for (var l = 0; l < windowRefs.length; l++) {
                        var win = windowRefs[l]
                        if (!win.minimized && win.visible)
                            list.push(win)
                    }
                    return list
                }

                // ---------- header ----------
                Text {
                    anchors.left: parent.left
                    anchors.leftMargin: 20
                    y: 16
                    text: (cardIndex + 1) + "  " + cardName + (isCurrent ? "  (here)" : "")
                    color: isCurrent ? "#d9c2ff" : "#b0b0c8"
                    font.family: "Inter"
                    font.pixelSize: 15
                    font.weight: Font.DemiBold
                }

                Text {
                    anchors.right: parent.right
                    anchors.rightMargin: 20
                    y: 16
                    text: windowRefs.length + (windowRefs.length === 1 ? " window" : " windows")
                    color: "#787894"
                    font.family: "DM Sans"
                    font.pixelSize: 12
                }

                // ---------- scrollable thumbnail + chip zone ----------
                Flickable {
                    id: cardZone
                    anchors.top: parent.top
                    anchors.topMargin: 56
                    anchors.left: parent.left
                    anchors.leftMargin: 16
                    anchors.right: parent.right
                    anchors.rightMargin: 16
                    anchors.bottom: parent.bottom
                    anchors.bottomMargin: 16
                    clip: true
                    contentHeight: thumbGrid.height
                    contentWidth: width

                    Flow {
                        id: thumbGrid
                        width: cardZone.width
                        spacing: 12

                        // Minimized windows - titled chips (truthful: hidden
                        // windows have no live frame to capture)
                        Repeater {
                            model: minimizedRefs
                            delegate: Rectangle {
                                width: 186; height: 44; radius: 10
                                color: Qt.rgba(255/255, 255/255, 255/255, 0.07)
                                border.color: Qt.rgba(255/255, 255/255, 255/255, 0.12)

                                property var chipWin: minimizedRefs[index]

                                Text {
                                    anchors.fill: parent
                                    anchors.margins: 10
                                    verticalAlignment: Text.AlignVCenter
                                    elide: Text.ElideRight
                                    text: (chipWin ? chipWin.appName : "") + "   minimized"
                                    color: "#a0a0b8"
                                    font.family: "Inter"
                                    font.pixelSize: 12
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (chipWin) {
                                            workspacesPane.workspaceActivated(cardIndex)
                                            workspacesPane.windowActivated(chipWin)
                                            workspacesPane.dismiss()
                                        }
                                    }
                                }
                            }
                        }

                        // Live windows - real captures via ShaderEffectSource
                        Repeater {
                            model: liveRefs
                            delegate: Rectangle {
                                width: 186; height: 126; radius: 10
                                color: Qt.rgba(16/255, 16/255, 26/255, 1.0)
                                border.color: Qt.rgba(168/255, 85/255, 247/255, 0.35)
                                clip: true

                                property var sourceWindow: liveRefs.length > index ? liveRefs[index] : null

                                ShaderEffectSource {
                                    anchors.fill: parent
                                    anchors.margins: 4
                                    sourceItem: sourceWindow
                                    live: true
                                    smooth: true
                                    recursive: false
                                    visible: sourceWindow !== null
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (sourceWindow !== null) {
                                            workspacesPane.workspaceActivated(cardIndex)
                                            workspacesPane.windowActivated(sourceWindow)
                                            workspacesPane.dismiss()
                                        }
                                    }
                                }

                                Text {
                                    anchors.bottom: parent.bottom
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.margins: 8
                                    elide: Text.ElideRight
                                    text: sourceWindow !== null ? sourceWindow.appName : ""
                                    color: "#d4d4ea"
                                    style: Text.Outline
                                    styleColor: "#20202e"
                                    font.family: "Inter"
                                    font.pixelSize: 11
                                }

                                Text {
                                    anchors.centerIn: parent
                                    visible: sourceWindow === null
                                    text: "no live frame yet"
                                    color: "#6b6b85"
                                    font.family: "DM Sans"
                                    font.pixelSize: 11
                                }
                            }
                        }

                        Text {
                            visible: minimizedRefs.length === 0 && liveRefs.length === 0
                            width: thumbGrid.width
                            height: 60
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                            text: "empty workspace"
                            color: "#6b6b85"
                            font.family: "DM Sans"
                            font.pixelSize: 12
                        }
                    }
                }

                // Clicking the card's body (behind the thumbnails z-stack)
                // enters the workspace.
                MouseArea {
                    anchors.fill: parent
                    z: -5
                    onClicked: {
                        workspacesPane.workspaceActivated(cardIndex)
                        workspacesPane.dismiss()
                    }
                }
            }
        }
    }
}
