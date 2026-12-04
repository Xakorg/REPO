import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 12 — Security
//
// Three real protections, each backed by persisted policy the OS enforces:
//   * Full-disk encryption — OOBE.setDiskEncryption(), the disk manager
//     applies it at install; the status line reports what this machine can
//     actually do, never a fake progress bar.
//   * Find My Device       — OOBE.setFindMyDevice(), registers with the
//     signed-in Xakteir account on xakteir.com (it says so if not linked).
//   * Auto-lock            — OOBE.setAutoLockMinutes(), the real idle
//     timeout the lock screen counts down.
// The unlock-method cards (PIN / fingerprint / face / pattern) call the
// same OOBE auth methods the login screen uses later.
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

    property int autoLock: OOBE.autoLockMinutes
    property string statusLine: OOBE.securityStatus

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.sec.title", "Locked down, properly")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.sec.subtitle",
                          "Disk encryption, Find My Device and auto-lock — all real switches this laptop obeys.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — the three protection cards
    // =====================================================================
    Column {
        x: 90; y: 190
        spacing: 20

        // ---- 1. Full-disk encryption ------------------------------------
        Rectangle {
            width: 1000; height: 200
            radius: 26
            color: mainWindow.cSurface
            border.color: OOBE.diskEncryption ? "rgba(22,163,74,0.35)" : mainWindow.cBorder
            border.width: OOBE.diskEncryption ? 2 : 1

            Row {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 22

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 72; height: 72; radius: 22
                    color: OOBE.diskEncryption ? "rgba(22,163,74,0.12)" : mainWindow.cSurfaceAlt
                    Icon {
                        anchors.centerIn: parent
                        name: "lock"
                        pixelSize: 32
                        color: OOBE.diskEncryption ? mainWindow.cSuccess : mainWindow.cMuted
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 740
                    spacing: 8
                    Row {
                        spacing: 12
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr("oobe.sec.encTitle", "Full-disk encryption")
                            font.pixelSize: 24
                            font.weight: Font.Bold
                            color: mainWindow.cText
                        }
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            width: encPillText.width + 18; height: 24; radius: 8
                            color: OOBE.diskEncryption ? "rgba(22,163,74,0.14)" : "rgba(220,38,38,0.10)"
                            Text {
                                id: encPillText
                                anchors.centerIn: parent
                                text: OOBE.diskEncryption
                                      ? root.tr("oobe.sec.protected", "PROTECTED")
                                      : root.tr("oobe.sec.unprotected", "NOT PROTECTED")
                                font.pixelSize: 11
                                font.weight: Font.Bold
                                font.letterSpacing: 1
                                color: OOBE.diskEncryption ? mainWindow.cSuccess : mainWindow.cDanger
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.sec.encBody",
                                      "Everything on the disk is scrambled with the disk manager's own encryption — if the laptop is lost or stolen, the files are unreadable without the key. Same idea as BitLocker.")
                        font.pixelSize: 15.5
                        color: mainWindow.cText2
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        visible: root.statusLine.length > 0 && OOBE.diskEncryption
                        text: root.statusLine
                        font.pixelSize: 13.5
                        font.weight: Font.DemiBold
                        color: mainWindow.cSuccess
                    }
                }

                // switch
                Item {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 76; height: 42
                    Rectangle {
                        anchors.fill: parent
                        radius: 21
                        color: OOBE.diskEncryption ? mainWindow.cSuccess : "#d3dae9"
                        Behavior on color { ColorAnimation { duration: 160 } }
                    }
                    Rectangle {
                        x: OOBE.diskEncryption ? parent.width - 38 : 4
                        anchors.verticalCenter: parent.verticalCenter
                        width: 34; height: 34; radius: 17
                        color: "white"
                        Behavior on x { NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.statusLine = OOBE.setDiskEncryption(!OOBE.diskEncryption)
                    }
                }
            }
        }

        // ---- 2. Find My Device ------------------------------------------
        Rectangle {
            width: 1000; height: 200
            radius: 26
            color: mainWindow.cSurface
            border.color: OOBE.findMyDevice ? "rgba(47,109,246,0.35)" : mainWindow.cBorder
            border.width: OOBE.findMyDevice ? 2 : 1

            Row {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 22

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 72; height: 72; radius: 22
                    color: OOBE.findMyDevice ? "rgba(47,109,246,0.12)" : mainWindow.cSurfaceAlt
                    Icon {
                        anchors.centerIn: parent
                        name: "pin"
                        pixelSize: 32
                        color: OOBE.findMyDevice ? mainWindow.cAccent : mainWindow.cMuted
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 740
                    spacing: 8
                    Text {
                        text: root.tr("oobe.sec.findTitle", "Find My Device")
                        font.pixelSize: 24
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.sec.findBody",
                                      "See this laptop on the map at xakteir.com, make it ring, or lock it remotely. Needs a signed-in Xakteir account to actually locate it.")
                        font.pixelSize: 15.5
                        color: mainWindow.cText2
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        visible: root.statusLine.length > 0 && !OOBE.diskEncryption
                        text: root.statusLine
                        font.pixelSize: 13.5
                        font.weight: Font.DemiBold
                        color: mainWindow.cAccent
                    }
                    Text {
                        text: OOBE.account.signedIn
                              ? root.tr("oobe.sec.findReady", "Linked to your account — live on the website map.")
                              : root.tr("oobe.sec.findNeedsAccount", "No account linked yet — sign in on the account screen to activate it.")
                        font.pixelSize: 13.5
                        font.weight: Font.DemiBold
                        color: OOBE.account.signedIn ? mainWindow.cAccent : mainWindow.cWarn
                    }
                }

                Item {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 76; height: 42
                    Rectangle {
                        anchors.fill: parent
                        radius: 21
                        color: OOBE.findMyDevice ? mainWindow.cAccent : "#d3dae9"
                        Behavior on color { ColorAnimation { duration: 160 } }
                    }
                    Rectangle {
                        x: OOBE.findMyDevice ? parent.width - 38 : 4
                        anchors.verticalCenter: parent.verticalCenter
                        width: 34; height: 34; radius: 17
                        color: "white"
                        Behavior on x { NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.statusLine = OOBE.setFindMyDevice(!OOBE.findMyDevice)
                    }
                }
            }
        }

        // ---- 3. Auto-lock ------------------------------------------------
        Rectangle {
            width: 1000; height: 240
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Row {
                anchors.fill: parent
                anchors.margins: 28
                spacing: 22

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 72; height: 72; radius: 22
                    color: "rgba(124,58,237,0.10)"
                    Icon {
                        anchors.centerIn: parent
                        name: "clock"
                        pixelSize: 32
                        color: mainWindow.cAccent2
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 860
                    spacing: 12

                    Text {
                        text: root.tr("oobe.sec.lockTitle", "Auto-lock")
                        font.pixelSize: 24
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.sec.lockBody",
                                      "How long the screen waits before locking itself when you walk away. The countdown is enforced by the lock screen — this is the number it uses.")
                        font.pixelSize: 15.5
                        color: mainWindow.cText2
                    }

                    // preset chips + custom slider
                    Row {
                        spacing: 10
                        Repeater {
                            model: [1, 2, 5, 10, 15, 30]
                            delegate: Rectangle {
                                width: autoChipText.width + 28; height: 40; radius: 20
                                color: root.autoLock === modelData ? mainWindow.cAccent2 : mainWindow.cSurfaceAlt
                                border.color: root.autoLock === modelData ? mainWindow.cAccent2 : mainWindow.cBorder
                                Text {
                                    id: autoChipText
                                    anchors.centerIn: parent
                                    text: modelData + root.tr("oobe.sec.minShort", " min")
                                    font.pixelSize: 15
                                    font.weight: Font.DemiBold
                                    color: root.autoLock === modelData ? "white" : mainWindow.cText2
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        root.autoLock = modelData
                                        root.statusLine = OOBE.setAutoLockMinutes(modelData)
                                    }
                                }
                            }
                        }
                        // "1 hour" chip
                        Rectangle {
                            width: hourChipText.width + 28; height: 40; radius: 20
                            color: root.autoLock === 60 ? mainWindow.cAccent2 : mainWindow.cSurfaceAlt
                            border.color: root.autoLock === 60 ? mainWindow.cAccent2 : mainWindow.cBorder
                            Text {
                                id: hourChipText
                                anchors.centerIn: parent
                                text: root.tr("oobe.sec.hour", "1 hour")
                                font.pixelSize: 15
                                font.weight: Font.DemiBold
                                color: root.autoLock === 60 ? "white" : mainWindow.cText2
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    root.autoLock = 60
                                    root.statusLine = OOBE.setAutoLockMinutes(60)
                                }
                            }
                        }
                    }

                    Row {
                        spacing: 16
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr("oobe.sec.custom", "Custom:")
                            font.pixelSize: 15
                            color: mainWindow.cText2
                        }
                        Slider {
                            id: autoSlider
                            width: 480
                            from: 1; to: 120
                            stepSize: 1
                            value: Math.min(root.autoLock, 120)
                            onMoved: {
                                root.autoLock = Math.round(value)
                                root.statusLine = OOBE.setAutoLockMinutes(root.autoLock)
                            }
                            background: Rectangle {
                                x: autoSlider.leftPadding
                                y: autoSlider.topPadding + autoSlider.availableHeight / 2 - height / 2
                                width: autoSlider.availableWidth
                                height: 6; radius: 3
                                color: "#e3e8f4"
                                Rectangle {
                                    width: autoSlider.visualPosition * parent.width
                                    height: parent.height; radius: 3
                                    color: mainWindow.cAccent2
                                }
                            }
                            handle: Rectangle {
                                x: autoSlider.leftPadding + autoSlider.visualPosition * (autoSlider.availableWidth - width)
                                y: autoSlider.topPadding + autoSlider.availableHeight / 2 - height / 2
                                width: 26; height: 26; radius: 13
                                color: "white"
                                border.color: mainWindow.cAccent2
                                border.width: 3
                            }
                        }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.autoLock + root.tr("oobe.sec.minShort", " min")
                            font.pixelSize: 17
                            font.weight: Font.Bold
                            color: mainWindow.cAccent2
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — unlock methods (the same choices the login screen honours)
    // =====================================================================
    Column {
        x: 1150; y: 190
        width: 680
        spacing: 18

        Text {
            text: root.tr("oobe.sec.unlockTitle", "How you'll unlock")
            font.pixelSize: 24
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            width: 680
            wrapMode: Text.WordWrap
            text: root.tr("oobe.sec.unlockSub",
                          "Pick what feels right — the full enrolment screen comes next, and you can change any of it later.")
            font.pixelSize: 15.5
            color: mainWindow.cText2
        }

        Repeater {
            model: [
                { key: 1, icon: "fingerprint", title: root.tr("oobe.sec.fpTitle", "Fingerprint"),
                  sub: root.tr("oobe.sec.fpSub", "Touch the sensor — fastest unlock") },
                { key: 2, icon: "face", title: root.tr("oobe.sec.faceTitle", "Face"),
                  sub: root.tr("oobe.sec.faceSub", "Look at the camera to sign in") },
                { key: 0, icon: "keypad", title: root.tr("oobe.sec.pinTitle", "PIN"),
                  sub: root.tr("oobe.sec.pinSub", "A numeric code, works everywhere") },
                { key: 3, icon: "pen", title: root.tr("oobe.sec.patternTitle", "Pattern"),
                  sub: root.tr("oobe.sec.patternSub", "Connect the dots your way") }
            ]

            delegate: Rectangle {
                width: 680; height: 96
                radius: 22
                color: OOBE.authMethod === modelData.key ? "#142f6df6" : mainWindow.cSurface
                border.color: OOBE.authMethod === modelData.key ? mainWindow.cAccent
                              : (unlockHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                border.width: OOBE.authMethod === modelData.key ? 2 : 1

                Behavior on color { ColorAnimation { duration: 150 } }
                HoverHandler { id: unlockHover }

                Row {
                    anchors.fill: parent
                    anchors.margins: 22
                    spacing: 18
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 54; height: 54; radius: 16
                        color: OOBE.authMethod === modelData.key ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        Icon {
                            anchors.centerIn: parent
                            name: modelData.icon
                            pixelSize: 24
                            color: OOBE.authMethod === modelData.key ? "white" : mainWindow.cText2
                        }
                    }
                    Column {
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 3
                        Text {
                            text: modelData.title
                            font.pixelSize: 19
                            font.weight: Font.DemiBold
                            color: mainWindow.cText
                        }
                        Text {
                            text: modelData.sub
                            font.pixelSize: 13.5
                            color: mainWindow.cText2
                        }
                    }
                    Icon {
                        visible: OOBE.authMethod === modelData.key
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.right: parent.right
                        name: "check"
                        pixelSize: 22
                        color: mainWindow.cAccent
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: OOBE.setAuthMethod(modelData.key)
                }
            }
        }

        // honest status strip — whatever the backend last said, verbatim
        Rectangle {
            visible: root.statusLine.length > 0
            width: 680; height: 76; radius: 20
            color: mainWindow.cSurfaceAlt
            border.color: mainWindow.cBorder
            Row {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 20
                spacing: 12
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "info"; pixelSize: 18; color: mainWindow.cAccent }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 600
                    wrapMode: Text.WordWrap
                    maximumLineCount: 2
                    text: root.statusLine
                    font.pixelSize: 13.5
                    color: mainWindow.cText2
                }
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
                // A child device skips MultiUser entirely — its accounts are
                // managed from the parental page + the family website.
                if (OOBE.setupIntent === "child")
                    stackView.push("CompletePage.qml")
                else
                    stackView.push("MultiUserPage.qml")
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
}
