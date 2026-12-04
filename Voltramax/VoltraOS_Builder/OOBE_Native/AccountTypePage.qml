import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 4 — Account type
//
// Three real options (Personal / School / Work). The choice is persisted by
// OOBEManager::setAccountType into QSettings, so the desktop session picks
// the matching profile up on the next start instead of this being a visual
// stub.
//
// Routing on Continue:
//   school -> SchoolRolePage.qml (teacher/student, allowed sites & apps)
//   else   -> XakteirAccountPage.qml (the sign-in form)
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so a language change repaints this page immediately.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    property string choice: OOBE.accountType.length > 0 ? OOBE.accountType : "personal"

    readonly property var cards: [
        {
            key: "personal",
            icon: "home",
            tkey: "oobe.acct.personal",
            title: "Personal",
            bkey: "oobe.acct.personal.desc",
            blurb: "For everyday life — games, media, browsing and Xak.",
            bullets: ["Local account with PIN or biometrics", "Xak ready to help",
                      "VoltraPlay library unlocked", "No administrator policy applied"]
        },
        {
            key: "school",
            icon: "school",
            tkey: "oobe.acct.school",
            title: "School",
            bkey: "oobe.acct.school.desc",
            blurb: "For study — classroom join, focus hours and shared drives.",
            bullets: ["Joins VoltraClass with a class code", "Focus hours restrict distractions",
                      "Assignments sync to Xak Drive", "Teacher can request app approval"]
        },
        {
            key: "work",
            icon: "briefcase",
            tkey: "oobe.acct.work",
            title: "Work",
            bkey: "oobe.acct.work.desc",
            blurb: "For work — device encryption, screen lock and audit trail.",
            bullets: ["Full-disk encryption on by default", "Automatic 5-minute screen lock",
                      "Remote wipe ready via Xakteir Console", "Audit log kept locally"]
        }
    ]

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.acct.title", "How will you use VoltraMax?")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.acct.subtitle",
                          "This tunes the defaults — you can switch any of it later in Settings.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // The three cards
    // =====================================================================
    Row {
        x: 150; y: 210
        spacing: 40

        Repeater {
            model: root.cards

            delegate: Rectangle {
                id: card
                width: 530
                height: 620
                radius: 30

                property bool selected: root.choice === modelData.key
                property var data: modelData

                color: selected ? "rgba(47,109,246,0.06)" : mainWindow.cSurface
                border.color: selected ? mainWindow.cAccent
                              : (cardHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                border.width: selected ? 3 : 1

                scale: selected ? 1.03 : (cardHover.hovered ? 1.015 : 1.0)
                Behavior on scale { SpringAnimation { spring: 6; damping: 0.32; epsilon: 0.001 } }
                Behavior on color { ColorAnimation { duration: 180 } }
                Behavior on border.color { ColorAnimation { duration: 180 } }
                HoverHandler { id: cardHover }

                // soft halo behind the selected card
                Rectangle {
                    visible: card.selected
                    anchors.fill: parent
                    anchors.margins: -12
                    radius: 38
                    color: "transparent"
                    border.color: "rgba(47,109,246,0.25)"
                    border.width: 2
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        NumberAnimation { to: 0.35; duration: 1500; easing.type: Easing.InOutQuad }
                        NumberAnimation { to: 0.9;  duration: 1500; easing.type: Easing.InOutQuad }
                    }
                }

                // selected badge — Icon glyph, not a typed checkmark
                Rectangle {
                    visible: card.selected
                    width: 46; height: 46; radius: 23
                    color: mainWindow.cAccent
                    anchors { top: parent.top; right: parent.right; margins: 18 }
                    scale: card.selected ? 1 : 0
                    Behavior on scale { SpringAnimation { spring: 8; damping: 0.3 } }
                    Icon { anchors.centerIn: parent; name: "check"; pixelSize: 22; color: "white" }
                }

                Column {
                    anchors.fill: parent
                    anchors.margins: 36
                    spacing: 16

                    Rectangle {
                        anchors.horizontalCenter: parent.horizontalCenter
                        width: 96; height: 96; radius: 28
                        color: card.selected ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        Behavior on color { ColorAnimation { duration: 180 } }
                        Icon {
                            anchors.centerIn: parent
                            name: card.data.icon
                            pixelSize: 44
                            color: card.selected ? "white" : mainWindow.cText2
                        }
                    }

                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: root.tr(card.data.tkey, card.data.title)
                        font.family: "Syne"
                        font.pixelSize: 32
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }

                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        horizontalAlignment: Text.AlignHCenter
                        text: root.tr(card.data.bkey, card.data.blurb)
                        font.pixelSize: 16
                        color: mainWindow.cText2
                        lineHeight: 1.4
                    }

                    Rectangle { width: parent.width; height: 1; color: mainWindow.cBorder }

                    Column {
                        width: parent.width
                        spacing: 12

                        Repeater {
                            model: card.data.bullets

                            delegate: Row {
                                width: parent.width
                                spacing: 10
                                Rectangle {
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: 7; height: 7; radius: 4
                                    color: card.selected ? mainWindow.cAccent : "#a9b6d4"
                                }
                                Text {
                                    width: parent.width - 17
                                    wrapMode: Text.WordWrap
                                    text: modelData
                                    font.pixelSize: 15
                                    color: card.selected ? mainWindow.cText : mainWindow.cText2
                                    lineHeight: 1.3
                                }
                            }
                        }
                    }

                    Item { width: 1; height: Math.max(1, parent.height - parent.implicitHeight) }

                    Rectangle {
                        width: parent.width; height: 54; radius: 16
                        color: card.selected ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        border.color: card.selected ? "transparent" : mainWindow.cBorder
                        Behavior on color { ColorAnimation { duration: 160 } }
                        Text {
                            anchors.centerIn: parent
                            text: card.selected
                                  ? root.tr("oobe.common.selected", "Selected")
                                  : root.tr("oobe.common.select", "Choose")
                            font.pixelSize: 17
                            font.weight: Font.DemiBold
                            color: card.selected ? "white" : mainWindow.cText2
                        }
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        root.choice = modelData.key
                        OOBE.setAccountType(modelData.key)
                    }
                }
            }
        }
    }

    // ---- hint strip: what is actually stored ---------------------------
    Rectangle {
        x: (1920 - hintRow.implicitWidth - 44) / 2
        y: 866
        width: hintRow.implicitWidth + 44
        height: 46
        radius: 23
        color: mainWindow.cSurfaceAlt
        border.color: mainWindow.cBorder
        Row {
            id: hintRow
            anchors.centerIn: parent
            spacing: 10
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "info"; pixelSize: 16; color: mainWindow.cAccent }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.acct.selectedPrefix", "Selected: ")
                      + (root.choice.charAt(0).toUpperCase() + root.choice.slice(1))
                      + root.tr("oobe.acct.savedSuffix", " — saved to this device")
                font.pixelSize: 15
                color: mainWindow.cText2
            }
        }
    }

    // =====================================================================
    // Actions
    // =====================================================================
    Rectangle {
        id: continueBtn
        x: 1440; y: 930
        width: 390; height: 82
        radius: 24
        gradient: Gradient {
            GradientStop { position: 0.0; color: mainWindow.cAccent }
            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
        }
        Row {
            anchors.centerIn: parent
            spacing: 12
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.continue", "Continue")
                font.pixelSize: 22
                font.weight: Font.Bold
                color: "white"
            }
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 21; color: "white" }
        }
        HoverHandler { onHoveredChanged: continueBtn.scale = hovered ? 1.03 : 1.0 }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutQuad } }
        TapHandler {
            onTapped: {
                OOBE.setAccountType(root.choice)
                // School branches into the teacher/student screen first;
                // personal and work go straight to the account form.
                if (root.choice === "school")
                    stackView.push("SchoolRolePage.qml")
                else
                    stackView.push("XakteirAccountPage.qml")
            }
        }
    }

    Rectangle {
        x: 1260; y: 940
        width: 150; height: 62
        radius: 18
        color: backHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
        border.color: mainWindow.cBorder
        HoverHandler { id: backHover }
        Row {
            anchors.centerIn: parent
            spacing: 8
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-left"; pixelSize: 17; color: mainWindow.cText2 }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.back", "Back")
                font.pixelSize: 17
                font.weight: Font.DemiBold
                color: mainWindow.cText2
            }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: stackView.pop()
        }
    }

    Component.onCompleted: {
        OOBE.setAccountType(root.choice)
        forceActiveFocus()
    }
}
