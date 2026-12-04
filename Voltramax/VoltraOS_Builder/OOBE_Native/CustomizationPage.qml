import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 10 — Customization
//
// Two jobs: give the machine its real names (OOBE.setDeviceName /
// setDisplayName — the network list and lock screen read these back), and
// choose Xak AI's personality (OOBE.setXakPersonality, persisted). The
// personality cards are live previews of how Xak introduces itself in each
// style — the sentence below each card is the real opening line the Xak
// panel uses.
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

    property string personality: OOBE.xakPersonality

    readonly property var personalityCards: [
        { key: "balanced",  icon: "chip",
          title: root.tr("oobe.cust.pBalanced", "Balanced"),
          line: root.tr("oobe.cust.pBalancedLine", "Hey — I'm Xak. I help with anything on this laptop, whenever you need me.") },
        { key: "cheerful",  icon: "sparkle",
          title: root.tr("oobe.cust.pCheerful", "Cheerful"),
          line: root.tr("oobe.cust.pCheerfulLine", "Hi hi! Ready to explore? I love a good question — ask me anything!") },
        { key: "focused",   icon: "gauge",
          title: root.tr("oobe.cust.pFocused", "Focused"),
          line: root.tr("oobe.cust.pFocusedLine", "I'm Xak. I keep answers short and get straight to what you need.") },
        { key: "teacher",   icon: "school",
          title: root.tr("oobe.cust.pTeacher", "Teacher"),
          line: root.tr("oobe.cust.pTeacherLine", "Hello. I'm Xak — I'll explain things step by step, and check your understanding.") }
    ]

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.cust.title", "Make it yours")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.cust.subtitle",
                          "Names this computer, and sets how Xak AI talks with you.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — device + display name (real persisted fields)
    // =====================================================================
    Rectangle {
        x: 90; y: 180
        width: 640; height: 620
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Column {
            anchors.fill: parent
            anchors.margins: 34
            spacing: 26

            Row {
                spacing: 14
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "laptop"; pixelSize: 26; color: mainWindow.cAccent }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.cust.namesTitle", "Names")
                    font.pixelSize: 24
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
            }

            Column {
                spacing: 8
                Text {
                    text: root.tr("oobe.cust.deviceLabel", "DEVICE NAME — HOW OTHERS SEE IT ON THE NETWORK")
                    font.pixelSize: 12.5
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1.2
                    color: mainWindow.cMuted
                }
                Rectangle {
                    width: 572; height: 60; radius: 18
                    color: mainWindow.cSurfaceAlt
                    border.color: deviceField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    border.width: deviceField.activeFocus ? 2 : 1
                    TextField {
                        id: deviceField
                        anchors.fill: parent
                        anchors.margins: 4
                        background: Item { }
                        text: OOBE.deviceName
                        placeholderText: "VoltraMax"
                        placeholderTextColor: mainWindow.cMuted
                        font.pixelSize: 19
                        color: mainWindow.cText
                        onTextChanged: OOBE.setDeviceName(text)
                    }
                }
                Text {
                    text: root.tr("oobe.cust.deviceHint", "Shown in Wi-Fi lists, file sharing and Find My Device.")
                    font.pixelSize: 13
                    color: mainWindow.cMuted
                }
            }

            Column {
                spacing: 8
                Text {
                    text: root.tr("oobe.cust.displayLabel", "YOUR NAME — HOW THE LAPTOP GREETS YOU")
                    font.pixelSize: 12.5
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1.2
                    color: mainWindow.cMuted
                }
                Rectangle {
                    width: 572; height: 60; radius: 18
                    color: mainWindow.cSurfaceAlt
                    border.color: displayField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    border.width: displayField.activeFocus ? 2 : 1
                    TextField {
                        id: displayField
                        anchors.fill: parent
                        anchors.margins: 4
                        background: Item { }
                        text: OOBE.displayName
                        placeholderText: root.tr("oobe.cust.displayPh", "Good morning, Alex")
                        placeholderTextColor: mainWindow.cMuted
                        font.pixelSize: 19
                        color: mainWindow.cText
                        onTextChanged: OOBE.setDisplayName(text)
                    }
                }
                Text {
                    text: root.tr("oobe.cust.displayHint", "Used by the lock screen greeting and Xak's opener.")
                    font.pixelSize: 13
                    color: mainWindow.cMuted
                }
            }

            // live "how it feels" sample card
            Rectangle {
                width: 572; height: 172; radius: 22
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder

                Column {
                    anchors.fill: parent
                    anchors.margins: 22
                    spacing: 12
                    Text {
                        text: root.tr("oobe.cust.previewLabel", "HOW XAK WILL OPEN")
                        font.pixelSize: 12.5
                        font.weight: Font.DemiBold
                        font.letterSpacing: 1.2
                        color: mainWindow.cMuted
                    }
                    Row {
                        spacing: 14
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 46; height: 46; radius: 14
                            gradient: Gradient {
                                GradientStop { position: 0.0; color: mainWindow.cAccent }
                                GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                            }
                            Icon { anchors.centerIn: parent; name: "bolt"; pixelSize: 22; color: "white" }
                        }
                        Text {
                            width: 470
                            wrapMode: Text.WordWrap
                            text: {
                                var card = null
                                for (var i = 0; i < root.personalityCards.length; i++)
                                    if (root.personalityCards[i].key === root.personality)
                                        card = root.personalityCards[i]
                                var line = card ? card.line : ""
                                var who = displayField.text.trim().length > 0
                                          ? displayField.text.trim()
                                          : root.tr("oobe.cust.friend", "friend")
                                return line + " (" + root.tr("oobe.cust.greetAs", "greets you as") + " “" + who + "”)"
                            }
                            font.pixelSize: 16
                            font.weight: Font.DemiBold
                            color: mainWindow.cText
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // BOTTOM LEFT — text size + animation speed (real system preferences)
    //
    // Both persist through OOBE.setFontSize / OOBE.setAnimationSpeed and are
    // read by every layer of the OS: font size scales type everywhere, the
    // animation multiplier stretches every duration (0 = reduce motion, the
    // accessibility setting honoured by all transitions). The live preview
    // text and the sliding dot show the effect immediately — what you see
    // in this card is exactly what the desktop will do.
    // =====================================================================
    Rectangle {
        x: 90; y: 822
        width: 1100; height: 190
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Row {
            anchors.fill: parent
            anchors.margins: 26
            spacing: 32

            // ---- Text size ---------------------------------------------
            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: 510
                spacing: 10

                RowLayout {
                    width: 510
                    spacing: 10

                    Icon {
                        Layout.alignment: Qt.AlignVCenter
                        name: "book"
                        pixelSize: 20
                        color: mainWindow.cAccent
                    }
                    Text {
                        Layout.alignment: Qt.AlignVCenter
                        text: root.tr("oobe.cust.textSize", "Text size")
                        font.pixelSize: 17
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Item { Layout.fillWidth: true; height: 1 }   // spacer
                    Text {
                        Layout.alignment: Qt.AlignVCenter
                        text: OOBE.fontSize + "%"
                        font.pixelSize: 18
                        font.family: "Consolas"
                        font.weight: Font.Bold
                        color: mainWindow.cAccent
                    }
                }

                Slider {
                    id: sizeSlider
                    width: 510; height: 24
                    padding: 0
                    from: 80; to: 150; stepSize: 5
                    onMoved: OOBE.setFontSize(Math.round(value))

                    background: Rectangle {
                        x: sizeSlider.leftPadding
                        y: sizeSlider.topPadding + sizeSlider.availableHeight / 2 - height / 2
                        width: sizeSlider.availableWidth
                        height: 6
                        radius: 3
                        color: "#dde5f5"
                        Rectangle {
                            width: sizeSlider.visualPosition * parent.width
                            height: parent.height
                            radius: 3
                            color: mainWindow.cAccent
                        }
                    }
                    handle: Rectangle {
                        x: sizeSlider.leftPadding + sizeSlider.visualPosition
                           * (sizeSlider.availableWidth - width)
                        y: sizeSlider.topPadding + sizeSlider.availableHeight / 2 - height / 2
                        width: 22; height: 22; radius: 11
                        color: "white"
                        border.color: mainWindow.cAccent
                        border.width: 3
                    }
                }

                // Live sample at the chosen size — the proof is on screen.
                Text {
                    width: 510
                    elide: Text.ElideRight
                    text: root.tr("oobe.cust.sizePreview",
                                  "The quick brown fox jumps over the lazy dog.")
                    font.pixelSize: 15 * (OOBE.fontSize / 100)
                    color: mainWindow.cText2
                }
            }

            // ---- Animation speed ---------------------------------------
            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: 510
                spacing: 10

                RowLayout {
                    width: 510
                    spacing: 10

                    Icon {
                        Layout.alignment: Qt.AlignVCenter
                        name: "gauge"
                        pixelSize: 20
                        color: mainWindow.cAccent2
                    }
                    Text {
                        Layout.alignment: Qt.AlignVCenter
                        text: root.tr("oobe.cust.animSpeed", "Animation speed")
                        font.pixelSize: 17
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Item { Layout.fillWidth: true; height: 1 }   // spacer
                    Text {
                        Layout.alignment: Qt.AlignVCenter
                        text: OOBE.animationSpeed === 0
                              ? root.tr("oobe.cust.animOff", "Motion off")
                              : (Math.round(OOBE.animationSpeed * 100) / 100) + "x"
                        font.pixelSize: 18
                        font.family: "Consolas"
                        font.weight: Font.Bold
                        color: mainWindow.cAccent2
                    }
                }

                Slider {
                    id: speedSlider
                    width: 510; height: 24
                    padding: 0
                    from: 0.25; to: 2.0; stepSize: 0.05
                    // The binding is re-asserted whenever the user isn't
                    // dragging, so a value changed from elsewhere (a restored
                    // settings file, the reduce-motion chip) moves the handle.
                    onMoved: OOBE.setAnimationSpeed(Math.round(value * 100) / 100)

                    background: Rectangle {
                        x: speedSlider.leftPadding
                        y: speedSlider.topPadding + speedSlider.availableHeight / 2 - height / 2
                        width: speedSlider.availableWidth
                        height: 6
                        radius: 3
                        color: "#dde5f5"
                        Rectangle {
                            width: speedSlider.visualPosition * parent.width
                            height: parent.height
                            radius: 3
                            color: mainWindow.cAccent2
                        }
                    }
                    handle: Rectangle {
                        x: speedSlider.leftPadding + speedSlider.visualPosition
                           * (speedSlider.availableWidth - width)
                        y: speedSlider.topPadding + speedSlider.availableHeight / 2 - height / 2
                        width: 22; height: 22; radius: 11
                        color: "white"
                        border.color: mainWindow.cAccent2
                        border.width: 3
                    }
                }

                Binding {
                    target: speedSlider
                    property: "value"
                    value: OOBE.animationSpeed === 0 ? 0.25 : OOBE.animationSpeed
                    when: !speedSlider.pressed
                }
                Binding {
                    target: sizeSlider
                    property: "value"
                    value: OOBE.fontSize
                    when: !sizeSlider.pressed
                }

                Row {
                    width: 510
                    spacing: 10

                    // Reduce motion — the accessibility escape hatch. Sets the
                    // multiplier to 0; the slider jumps back to its floor and
                    // the dot below stops dead.
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 146; height: 30; radius: 15
                        color: OOBE.animationSpeed === 0 ? mainWindow.cAccent2
                              : (rmHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface)
                        border.color: OOBE.animationSpeed === 0 ? mainWindow.cAccent2 : mainWindow.cBorder
                        HoverHandler { id: rmHover }

                        Row {
                            anchors.centerIn: parent
                            spacing: 6
                            Icon {
                                anchors.verticalCenter: parent.verticalCenter
                                name: OOBE.animationSpeed === 0 ? "check" : "moon"
                                pixelSize: 14
                                color: OOBE.animationSpeed === 0 ? "white" : mainWindow.cText2
                            }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.cust.reduceMotion", "Reduce motion")
                                font.pixelSize: 13
                                font.weight: Font.DemiBold
                                color: OOBE.animationSpeed === 0 ? "white" : mainWindow.cText2
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: OOBE.setAnimationSpeed(
                                           OOBE.animationSpeed === 0 ? 1.0 : 0)
                        }
                    }

                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        width: parent.width - 156
                        wrapMode: Text.WordWrap
                        maximumLineCount: 2
                        elide: Text.ElideRight
                        text: OOBE.animationSpeed === 0
                              ? root.tr("oobe.cust.animOffHint",
                                        "Everything holds still — no slides, no fades.")
                              : OOBE.animationSpeed < 0.75
                                ? root.tr("oobe.cust.animSlow",
                                          "Calmer, slower transitions.")
                                : OOBE.animationSpeed > 1.25
                                  ? root.tr("oobe.cust.animFast",
                                            "Snappier, quicker transitions.")
                                  : root.tr("oobe.cust.animNormal",
                                            "The default pace, everywhere.")
                        font.pixelSize: 12.5
                        color: mainWindow.cMuted
                    }
                }
            }
        }

        // ---- live motion demo -------------------------------------------
        // A dot crossing the track at the chosen pace: its duration is the
        // same multiplier the rest of the OS reads, so what this shows is
        // literally the system's tempo. With motion reduced it parks and a
        // still marker takes over — nothing pretends to move.
        Rectangle {
            id: motionTrack
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.rightMargin: 26
            anchors.bottomMargin: 14
            width: 240; height: 26
            radius: 13
            color: mainWindow.cSurfaceAlt
            border.color: mainWindow.cBorder

            // moving state
            Item {
                anchors.fill: parent
                visible: OOBE.animationSpeed > 0

                Rectangle {
                    id: speedDot
                    width: 18; height: 18; radius: 9
                    anchors.verticalCenter: parent.verticalCenter
                    x: 6
                    color: mainWindow.cAccent2
                    NumberAnimation on x {
                        from: 6; to: motionTrack.width - 24
                        duration: Math.max(320, 1400 / Math.max(OOBE.animationSpeed, 0.3))
                        loops: Animation.Infinite
                        running: OOBE.animationSpeed > 0
                        easing.type: Easing.InOutQuad
                    }
                }
            }

            // reduced state — parked, honest, still
            Row {
                anchors.centerIn: parent
                visible: OOBE.animationSpeed === 0
                spacing: 8
                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 18; height: 18; radius: 9
                    color: mainWindow.cMuted
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.cust.motionParked", "motion off")
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                    color: mainWindow.cMuted
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — Xak AI personality (the 5-in-1 style grid: 4 styles + "not now")
    // =====================================================================
    Column {
        x: 780; y: 180
        width: 1050
        spacing: 20

        Row {
            spacing: 14
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "chip"; pixelSize: 26; color: mainWindow.cAccent2 }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.cust.xakTitle", "Xak AI personality")
                font.pixelSize: 24
                font.weight: Font.Bold
                color: mainWindow.cText
            }
        }

        Text {
            width: 1050
            wrapMode: Text.WordWrap
            text: root.tr("oobe.cust.xakSub",
                          "Xak is the assistant built into VoltraOS. Pick the voice that fits you — you can change it later, or turn Xak off entirely.")
            font.pixelSize: 17
            color: mainWindow.cText2
        }

        Grid {
            columns: 2
            columnSpacing: 22
            rowSpacing: 22

            Repeater {
                model: root.personalityCards

                delegate: Rectangle {
                    width: 514; height: 220
                    radius: 24
                    color: root.personality === modelData.key ? "#142f6df6" : mainWindow.cSurface
                    border.color: root.personality === modelData.key ? mainWindow.cAccent
                                  : (pHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                    border.width: root.personality === modelData.key ? 2 : 1

                    Behavior on color { ColorAnimation { duration: 160 } }
                    HoverHandler { id: pHover }

                    Row {
                        anchors.fill: parent
                        anchors.margins: 24
                        spacing: 18

                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 64; height: 64; radius: 20
                            color: root.personality === modelData.key ? mainWindow.cAccent2 : mainWindow.cSurfaceAlt
                            Icon {
                                anchors.centerIn: parent
                                name: modelData.icon
                                pixelSize: 28
                                color: root.personality === modelData.key ? "white" : mainWindow.cText2
                            }
                        }

                        Column {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 340
                            spacing: 8
                            Text {
                                text: modelData.title
                                font.pixelSize: 21
                                font.weight: Font.Bold
                                color: mainWindow.cText
                            }
                            Text {
                                width: parent.width
                                wrapMode: Text.WordWrap
                                text: modelData.line
                                font.pixelSize: 14.5
                                color: mainWindow.cText2
                            }
                        }
                    }

                    Icon {
                        visible: root.personality === modelData.key
                        anchors.top: parent.top
                        anchors.right: parent.right
                        anchors.margins: 18
                        name: "check"
                        pixelSize: 22
                        color: mainWindow.cAccent
                    }

                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            root.personality = modelData.key
                            OOBE.setXakPersonality(modelData.key)
                        }
                    }
                }
            }
        }

        // "Xak not now" — a real choice: disables Xak (enableXakAI = false),
        // exactly what XakAIOptInPage's "not now" writes.
        Rectangle {
            width: 1050; height: 96
            radius: 24
            color: OOBE.enableXakAI ? mainWindow.cSurface : "#10d97706"
            border.color: OOBE.enableXakAI ? mainWindow.cBorder : "#33d97706"
            border.width: OOBE.enableXakAI ? 1 : 2

            Row {
                anchors.fill: parent
                anchors.margins: 24
                spacing: 18

                Icon {
                    anchors.verticalCenter: parent.verticalCenter
                    name: OOBE.enableXakAI ? "chip" : "close"
                    pixelSize: 26
                    color: OOBE.enableXakAI ? mainWindow.cText2 : mainWindow.cWarn
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 760
                    spacing: 4
                    Text {
                        text: OOBE.enableXakAI
                              ? root.tr("oobe.cust.xakOn", "Xak AI is on for this laptop")
                              : root.tr("oobe.cust.xakOff", "Xak AI is off — you can switch it on any time in Settings")
                        font.pixelSize: 17
                        font.weight: Font.DemiBold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        text: root.tr("oobe.cust.xakOffHint",
                                      "Voice training is optional either way — skipping it never removes Xak from the sidebar.")
                        font.pixelSize: 14
                        color: mainWindow.cMuted
                    }
                }

                Rectangle {                       // toggle Xak on/off here
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.right: parent.right
                    width: 130; height: 46; radius: 23
                    color: OOBE.enableXakAI ? mainWindow.cAccent : "#c9d1e4"
                    Text {
                        anchors.centerIn: parent
                        text: OOBE.enableXakAI ? root.tr("oobe.common.on", "On")
                                               : root.tr("oobe.common.off", "Off")
                        font.pixelSize: 16
                        font.weight: Font.Bold
                        color: OOBE.enableXakAI ? "white" : mainWindow.cText2
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: OOBE.enableXakAI = !OOBE.enableXakAI
                    }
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
        TapHandler { onTapped: stackView.push("PrivacyPage.qml") }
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
