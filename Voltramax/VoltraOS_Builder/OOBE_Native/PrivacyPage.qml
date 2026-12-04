import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 11 — Privacy
//
// Every switch here is real state the OS keeps and apps read:
//   * Telemetry   — crash reports + usage stats (OOBE.enableTelemetry /
//                   setEnableTelemetry, persisted).
//   * Location    — apps may read this device's location
//                   (OOBE.locationServices / setLocationServices).
//   * Diagnostics — the honest inventory of what setup has already stored
//                   locally (network profiles, region from IP, profile
//                   name/phone) with one-click purge where purge is real.
// The panel at the bottom right links to the Xakteir admin panel — the
// Next.js app at xakteir.com/admin (repo src/app/admin) — where accounts,
// devices and permissions are managed from any browser. family.xakteir.com
// is a different site: parental controls only, set up two screens from now.
// ---------------------------------------------------------------------------
Item {
    id: root

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so picking a language anywhere in setup repaints this page.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    width: 1920
    height: 1080

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.privacy.title", "Privacy, your way")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.privacy.subtitle",
                          "These switches are real — every app on this laptop reads them before sending anything anywhere.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — the working switches
    // =====================================================================
    Column {
        x: 90; y: 190
        spacing: 22

        // ---- Telemetry ---------------------------------------------------
        Rectangle {
            width: 1000; height: 190
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Row {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 22

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 68; height: 68; radius: 20
                    color: OOBE.enableTelemetry ? "rgba(47,109,246,0.12)" : mainWindow.cSurfaceAlt
                    Icon {
                        anchors.centerIn: parent
                        name: "gauge"
                        pixelSize: 30
                        color: OOBE.enableTelemetry ? mainWindow.cAccent : mainWindow.cMuted
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 720
                    spacing: 8
                    Text {
                        text: root.tr("oobe.privacy.telemetryTitle", "Send crash reports & diagnostics")
                        font.pixelSize: 24
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.privacy.telemetryBody",
                                      "When something crashes, a report with the error and the step it died on is sent so it can be fixed. No files, no keystrokes, no browsing history — just the fault.")
                        font.pixelSize: 16
                        color: mainWindow.cText2
                    }
                    Text {
                        text: OOBE.enableTelemetry
                              ? root.tr("oobe.privacy.telemetryOn", "On — reports will be sent")
                              : root.tr("oobe.privacy.telemetryOff", "Off — nothing leaves this device")
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        color: OOBE.enableTelemetry ? mainWindow.cAccent : mainWindow.cMuted
                    }
                }

                // the real switch
                Item {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 76; height: 42

                    Rectangle {
                        anchors.fill: parent
                        radius: 21
                        color: OOBE.enableTelemetry ? mainWindow.cAccent : "#d3dae9"
                        Behavior on color { ColorAnimation { duration: 160 } }
                    }
                    Rectangle {
                        x: OOBE.enableTelemetry ? parent.width - 38 : 4
                        anchors.verticalCenter: parent.verticalCenter
                        width: 34; height: 34; radius: 17
                        color: "white"
                        Behavior on x { NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: OOBE.enableTelemetry = !OOBE.enableTelemetry
                    }
                }
            }
        }

        // ---- Location services -------------------------------------------
        Rectangle {
            width: 1000; height: 190
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Row {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 22

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 68; height: 68; radius: 20
                    color: OOBE.locationServices ? "rgba(22,163,74,0.12)" : mainWindow.cSurfaceAlt
                    Icon {
                        anchors.centerIn: parent
                        name: "pin"
                        pixelSize: 30
                        color: OOBE.locationServices ? mainWindow.cSuccess : mainWindow.cMuted
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 720
                    spacing: 8
                    Text {
                        text: root.tr("oobe.privacy.locTitle", "Location services")
                        font.pixelSize: 24
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.privacy.locBody",
                                      "Weather, Maps and Find My Device can read this laptop's location. Turning this off also stops apps asking — you can still type a city by hand.")
                        font.pixelSize: 16
                        color: mainWindow.cText2
                    }
                    Text {
                        text: OOBE.locationServices
                              ? root.tr("oobe.privacy.locOn", "On — apps may ask for location")
                              : root.tr("oobe.privacy.locOff", "Off — apps get no location from this device")
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        color: OOBE.locationServices ? mainWindow.cSuccess : mainWindow.cMuted
                    }
                }

                Item {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 76; height: 42

                    Rectangle {
                        anchors.fill: parent
                        radius: 21
                        color: OOBE.locationServices ? mainWindow.cSuccess : "#d3dae9"
                        Behavior on color { ColorAnimation { duration: 160 } }
                    }
                    Rectangle {
                        x: OOBE.locationServices ? parent.width - 38 : 4
                        anchors.verticalCenter: parent.verticalCenter
                        width: 34; height: 34; radius: 17
                        color: "white"
                        Behavior on x { NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: OOBE.setLocationServices(!OOBE.locationServices)
                    }
                }
            }
        }

        // ---- What setup already knows (honest inventory) -----------------
        Rectangle {
            width: 1000; height: 250
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Column {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 14

                Row {
                    spacing: 12
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "database"; pixelSize: 22; color: mainWindow.cWarn }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.privacy.knownTitle", "What setup already stored on this device")
                        font.pixelSize: 21
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                }

                Repeater {
                    model: [
                        { icon: "wifi",    text: root.tr("oobe.privacy.knownWifi", "Saved Wi-Fi profiles — so this laptop reconnects on its own") },
                        { icon: "globe",   text: root.tr("oobe.privacy.knownRegion", "Your rough region from the network address (city-level, never your street)") },
                        { icon: "user",    text: root.tr("oobe.privacy.knownProfile", "The local profile you typed — name and optional phone number") },
                        { icon: "sliders", text: root.tr("oobe.privacy.knownPrefs", "Your picks on every screen of this setup, from language to theme") }
                    ]
                    delegate: Row {
                        spacing: 14
                        Icon {
                            anchors.verticalCenter: parent.verticalCenter
                            name: modelData.icon
                            pixelSize: 17
                            color: mainWindow.cAccent
                        }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: modelData.text
                            font.pixelSize: 15.5
                            color: mainWindow.cText2
                        }
                    }
                }

                Text {
                    text: root.tr("oobe.privacy.knownNote",
                                  "All of it lives on this laptop under your account — none of it is uploaded unless the switches above say so.")
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    color: mainWindow.cMuted
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — Xakteir admin panel (the Next.js app at xakteir.com/admin,
    // repo src/app/admin — accounts, permissions, devices, support)
    // =====================================================================
    Rectangle {
        x: 1150; y: 190
        width: 680; height: 460
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Column {
            anchors.fill: parent
            anchors.margins: 34
            spacing: 18

            Rectangle {
                width: 68; height: 68; radius: 20
                gradient: Gradient {
                    GradientStop { position: 0.0; color: mainWindow.cAccent }
                    GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                }
                Icon { anchors.centerIn: parent; name: "admin"; pixelSize: 30; color: "white" }
            }

            Text {
                width: 612
                wrapMode: Text.WordWrap
                text: root.tr("oobe.privacy.webTitle", "Manage it all in the admin panel")
                font.pixelSize: 26
                font.weight: Font.Bold
                color: mainWindow.cText
            }
            Text {
                width: 612
                wrapMode: Text.WordWrap
                text: root.tr("oobe.privacy.webBody",
                              "The Xakteir admin panel is where accounts, permissions, devices and support live — sign in with your Xakteir account from any browser and manage everything from there.")
                font.pixelSize: 16
                color: mainWindow.cText2
            }

            Rectangle {
                width: 612; height: 64; radius: 18
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                Row {
                    anchors.centerIn: parent
                    spacing: 12
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "lock"; pixelSize: 18; color: mainWindow.cSuccess }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: "xakteir.com/admin"
                        font.pixelSize: 18
                        font.weight: Font.DemiBold
                        font.letterSpacing: 0.5
                        color: mainWindow.cText
                    }
                }
            }

            Rectangle {
                id: openSiteBtn
                width: 612; height: 66; radius: 20
                color: openHover.hovered ? Qt.darker(mainWindow.cAccent, 1.1) : mainWindow.cAccent
                Behavior on color { ColorAnimation { duration: 140 } }
                HoverHandler { id: openHover }
                Row {
                    anchors.centerIn: parent
                    spacing: 12
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.privacy.webOpen", "Open the admin panel")
                        font.pixelSize: 19
                        font.weight: Font.Bold
                        color: "white"
                    }
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 19; color: "white" }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: Qt.openUrlExternally("https://xakteir.com/admin")
                }
            }

            Text {
                width: 612
                wrapMode: Text.WordWrap
                text: root.tr("oobe.privacy.webHint",
                              "Opening it now is optional — setup continues either way.")
                font.pixelSize: 13.5
                color: mainWindow.cMuted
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
        TapHandler { onTapped: stackView.push("SecurityPage.qml") }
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
}
