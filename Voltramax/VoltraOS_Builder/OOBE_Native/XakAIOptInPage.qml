import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 7 — Xak AI opt-in
//
// The choice is real and persisted: OOBE.enableXakAI is a WRITE property
// backed by setEnableXakAI(), stored under xak/enabled in QSettings. The
// desktop shell reads that flag on every start — turning Xak off here keeps
// it off the sidebar, turning it on wires the assistant into the shell.
//
// Routing:
//   Enable -> XakAIPage.qml (voice familiarisation, skippable)
//   Skip   -> ThemePage.qml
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

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 70
        spacing: 10

        Rectangle {
            width: 92; height: 92; radius: 26
            gradient: Gradient {
                GradientStop { position: 0.0; color: mainWindow.cAccent }
                GradientStop { position: 1.0; color: mainWindow.cAccent2 }
            }
            Icon { anchors.centerIn: parent; name: "sparkle"; pixelSize: 42; color: "white" }
        }

        Text {
            text: root.tr("oobe.xak.title", "Meet Xak")
            font.family: "Syne"
            font.pixelSize: 52
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            width: 900
            wrapMode: Text.WordWrap
            text: root.tr("oobe.optin.subtitle",
                          "The assistant built into VoltraOS — it lives in the sidebar, answers questions, finds files and sets things up for you. Would you like to enable it?")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // The two choices
    // =====================================================================
    Row {
        x: 90; y: 320
        spacing: 40

        // ---- Enable ----------------------------------------------------
        Rectangle {
            id: enableCard
            width: 850; height: 480
            radius: 30
            color: enableHover.hovered ? "rgba(124,58,237,0.06)" : mainWindow.cSurface
            border.color: enableHover.hovered ? mainWindow.cAccent2 : mainWindow.cBorder
            border.width: enableHover.hovered ? 2 : 1
            Behavior on color { ColorAnimation { duration: 200 } }
            HoverHandler { id: enableHover }

            Column {
                anchors.fill: parent
                anchors.margins: 40
                spacing: 20

                Rectangle {
                    width: 84; height: 84; radius: 24
                    gradient: Gradient {
                        GradientStop { position: 0.0; color: mainWindow.cAccent }
                        GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                    }
                    Icon { anchors.centerIn: parent; name: "sparkle"; pixelSize: 38; color: "white" }
                }

                Text {
                    text: root.tr("oobe.optin.enableTitle", "Enable Xak")
                    font.pixelSize: 30
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }

                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.optin.enableDesc",
                                  "Voice commands, smart suggestions and automation that reaches into every app on this laptop.")
                    font.pixelSize: 17
                    color: mainWindow.cText2
                }

                // honest sample utterances — what you'd actually say
                Column {
                    spacing: 10
                    Repeater {
                        model: [
                            { tkey: "oobe.optin.ex0", label: "Hey Xak, what's the weather?" },
                            { tkey: "oobe.optin.ex1", label: "Hey Xak, set a timer for ten minutes" },
                            { tkey: "oobe.optin.ex2", label: "Hey Xak, find my files from last week" }
                        ]
                        delegate: Rectangle {
                            width: exTxt.implicitWidth + 34; height: 42; radius: 14
                            color: mainWindow.cSurfaceAlt
                            border.color: mainWindow.cBorder
                            Row {
                                id: exTxt
                                anchors.centerIn: parent
                                spacing: 10
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "mic"; pixelSize: 16; color: mainWindow.cAccent2 }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr(modelData.tkey, modelData.label)
                                    font.pixelSize: 14.5
                                    font.italic: true
                                    color: mainWindow.cText2
                                }
                            }
                        }
                    }
                }

                Item { width: 1; height: 1 }

                Rectangle {
                    width: parent.width; height: 66; radius: 20
                    gradient: Gradient {
                        GradientStop { position: 0.0; color: mainWindow.cAccent }
                        GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                    }
                    Row {
                        anchors.centerIn: parent
                        spacing: 12
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr("oobe.optin.enableAction", "Enable Xak")
                            font.pixelSize: 20
                            font.weight: Font.Bold
                            color: "white"
                        }
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 20; color: "white" }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            OOBE.enableXakAI = true
                            stackView.push("XakAIPage.qml")
                        }
                    }
                }
            }
        }

        // ---- Skip ------------------------------------------------------
        Rectangle {
            id: skipCard
            width: 850; height: 480
            radius: 30
            color: skipHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
            border.color: skipHover.hovered ? "#b9c9e8" : mainWindow.cBorder
            border.width: 1
            Behavior on color { ColorAnimation { duration: 200 } }
            HoverHandler { id: skipHover }

            Column {
                anchors.fill: parent
                anchors.margins: 40
                spacing: 20

                Rectangle {
                    width: 84; height: 84; radius: 24
                    color: mainWindow.cSurfaceAlt
                    border.color: mainWindow.cBorder
                    Icon { anchors.centerIn: parent; name: "close"; pixelSize: 34; color: mainWindow.cText2 }
                }

                Text {
                    text: root.tr("oobe.optin.skipTitle", "Not now")
                    font.pixelSize: 30
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }

                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.optin.skipDesc",
                                  "Xak stays out of the sidebar and never listens. Everything else on this laptop works exactly the same.")
                    font.pixelSize: 17
                    color: mainWindow.cText2
                }

                // The promise, stated plainly: opting out is reversible and
                // costs nothing else.
                Column {
                    spacing: 12
                    Repeater {
                        model: [
                            { icon: "sliders", text: root.tr("oobe.optin.skipPoint1", "Turn it on any time from Settings") },
                            { icon: "shield",  text: root.tr("oobe.optin.skipPoint2", "The microphone stays untouched") },
                            { icon: "check",   text: root.tr("oobe.optin.skipPoint3", "No feature is lost — only the assistant") }
                        ]
                        delegate: Row {
                            spacing: 12
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: modelData.icon; pixelSize: 17; color: mainWindow.cSuccess }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: modelData.text
                                font.pixelSize: 15.5
                                color: mainWindow.cText2
                            }
                        }
                    }
                }

                Item { width: 1; height: 1 }

                Rectangle {
                    width: parent.width; height: 66; radius: 20
                    color: mainWindow.cSurfaceAlt
                    border.color: mainWindow.cBorder
                    border.width: 1
                    Row {
                        anchors.centerIn: parent
                        spacing: 12
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr("oobe.optin.skipAction", "Continue without Xak")
                            font.pixelSize: 20
                            font.weight: Font.DemiBold
                            color: mainWindow.cText2
                        }
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 20; color: mainWindow.cText2 }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            OOBE.enableXakAI = false
                            stackView.push("ThemePage.qml")
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // Capabilities strip — what Xak can actually reach
    // =====================================================================
    Rectangle {
        x: 90; y: 840
        width: 1740; height: 120
        radius: 24
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Row {
            anchors.fill: parent
            anchors.margins: 24
            spacing: 14

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.optin.capsTitle", "What Xak can do")
                font.pixelSize: 17
                font.weight: Font.Bold
                color: mainWindow.cAccent2
                rightPadding: 14
            }

            Repeater {
                model: [
                    { tkey: "oobe.optin.cap1", icon: "mic",     label: "Voice control" },
                    { tkey: "oobe.optin.cap2", icon: "search",  label: "Smart search" },
                    { tkey: "oobe.optin.cap3", icon: "pencil",  label: "Auto-complete" },
                    { tkey: "oobe.optin.cap4", icon: "gamepad", label: "Game assist" },
                    { tkey: "oobe.optin.cap5", icon: "shield",  label: "Threat scan" }
                ]
                delegate: Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: capRow.implicitWidth + 34
                    height: 48
                    radius: 15
                    color: mainWindow.cSurfaceAlt
                    border.color: mainWindow.cBorder
                    Row {
                        id: capRow
                        anchors.centerIn: parent
                        spacing: 9
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: modelData.icon; pixelSize: 17; color: mainWindow.cAccent }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr(modelData.tkey, modelData.label)
                            font.pixelSize: 14.5
                            font.weight: Font.DemiBold
                            color: mainWindow.cText2
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // Back
    // =====================================================================
    Rectangle {
        x: 90; y: 970
        width: 150; height: 60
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
}
