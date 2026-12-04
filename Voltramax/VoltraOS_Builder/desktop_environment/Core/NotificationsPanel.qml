import QtQuick
import QtQuick.Controls

// ============================================================================
// NotificationsPanel - top-edge notification history
// ============================================================================
//
// The notification centre: every toast the shell has actually shown lands in
// `shell.notificationEntries` (title, message, timestamp). This panel renders
// that history - grouped newest first with a real count header - and calls
// the shell only to clear.
//
// It never invents notifications: if the shell has shown nothing, the panel
// says exactly that. DND matters by construction: while the shell's
// doNotDisturb flag is set, the panel still shows history instantly but the
// Desktop toast layer is the one that stays silent.
// ============================================================================

Rectangle {
    id: notifPanel

    property var shell: null
    property var entries: shell !== null && shell.notificationEntries !== undefined ? shell.notificationEntries : []

    signal dismissed()
    signal cleared()

    anchors.top: parent.top
    anchors.horizontalCenter: parent.horizontalCenter
    width: 560
    height: 480
    radius: 18
    color: Qt.rgba(12/255, 12/255, 21/255, 0.97)
    border.color: Qt.rgba(255/255, 255/255, 255/255, 0.12)
    border.width: 1
    visible: false
    opacity: 0.0
    // Slides from the top edge via its anchor margin - never a manual y on
    // an anchored item (the stage-scaling crash rule).
    anchors.topMargin: -height - 12
    z: 62

    Behavior on opacity { NumberAnimation { duration: 200; easing.type: Easing.OutCubic } }
    Behavior on anchors.topMargin { NumberAnimation { duration: 240; easing.type: Easing.OutQuart } }

    function present() {
        visible = true
        anchors.topMargin = 44
        opacity = 1.0
        notifPanel.forceActiveFocus()
    }

    function dismiss() {
        anchors.topMargin = -height - 12
        opacity = 0.0
        dismissed()
        hideDelay.restart()
    }

    Timer {
        id: hideDelay
        interval: 260
        onTriggered: {
            if (notifPanel.opacity === 0.0)
                notifPanel.visible = false
        }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Escape) {
            dismiss()
            event.accepted = true
        }
    }

    // ------------------------------------------------------------------
    // Header + count + clear
    // ------------------------------------------------------------------
    Item {
        id: notifHeader
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: 20
        height: 34

        Text {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            text: "Notifications  ·  " + entries.length
            color: "#ececf8"
            font.family: "Inter"
            font.pixelSize: 15
            font.weight: Font.DemiBold
        }

        Button {
            anchors.verticalCenter: parent.verticalCenter
            anchors.right: parent.right
            visible: entries.length > 0
            text: "Clear"
            onClicked: {
                cleared()
                if (shell !== null && shell.clearNotifications !== undefined)
                    shell.clearNotifications()
            }
        }
    }

    // ------------------------------------------------------------------
    // History list - newest first as the shell already stores them
    // ------------------------------------------------------------------
    ListView {
        id: historyList
        anchors.top: notifHeader.bottom
        anchors.topMargin: 8
        anchors.left: parent.left
        anchors.leftMargin: 20
        anchors.right: parent.right
        anchors.rightMargin: 20
        anchors.bottom: footerLine.top
        anchors.bottomMargin: 10
        clip: true
        spacing: 8

        ScrollBar.vertical: ScrollBar {}

        model: entries
        delegate: Rectangle {
            width: historyList.width
            height: historyRowContent.implicitHeight + 22
            radius: 12
            color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
            border.color: Qt.rgba(255/255, 255/255, 255/255, 0.09)

            Column {
                id: historyRowContent
                anchors.fill: parent
                anchors.margins: 12
                spacing: 3

                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: modelData.title
                        color: "#e8e8f4"
                        font.family: "Inter"
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                        width: parent.width
                        elide: Text.ElideRight
                    }
                }
                Text {
                    width: parent.width
                    wrapMode: Text.Wrap
                    text: modelData.message
                    color: "#a5a5c0"
                    font.family: "DM Sans"
                    font.pixelSize: 12
                }
                Text {
                    text: modelData.stamp
                    color: "#6b6b88"
                    font.family: "DM Mono"
                    font.pixelSize: 10
                }
            }
        }

        // Honest empty history
        Text {
            anchors.fill: parent
            visible: entries.length === 0
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            text: "no notifications yet - toasts land here when they show"
            color: "#6b6b85"
            font.family: "DM Sans"
            font.pixelSize: 12
        }
    }

    Text {
        id: footerLine
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 14
        anchors.horizontalCenter: parent.horizontalCenter
        text: "Escape closes"
        color: "#63637c"
        font.family: "DM Sans"
        font.pixelSize: 11
    }
}
