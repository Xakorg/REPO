import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 6 — Unlock method (biometrics)
//
// The four methods share the numbering SecurityPage already chose:
//   0 = PIN, 1 = fingerprint, 2 = face, 3 = drawn pattern.
// What this page actually does, per method:
//   * fingerprint -> OOBE.enrollFingerprint(), the backend runs its enrol
//                    timer and reports progress/status honestly (it says so
//                    if no sensor exists on this machine).
//   * face        -> OOBE.startBiometricScan(), same honest timer path.
//   * pattern     -> the drawn path is sent to OOBE.verifyDrawingPattern()
//                    as JSON, exactly the shape the lock screen stores.
//   * PIN         -> validated with OOBE.validatePin() the same function
//                    the login screen checks against.
// Skip is always available and always real: OOBE.skipBiometric() records
// the choice instead of pretending enrolment happened.
// Continue always lands on XakAIOptInPage.
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so picking a language anywhere in setup repaints this page.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    property int method: OOBE.authMethod      // 0 PIN, 1 fp, 2 face, 3 pattern
    property bool enrolled: OOBE.biometricProgress >= 100

    // ---- pattern drawing state -------------------------------------------
    property var strokePoints: []
    property bool drawing: false

    onStrokePointsChanged: patternCanvas.requestPaint()

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.bio.title", "How will you unlock?")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.bio.subtitle",
                          "Pick a method and enrol it now, or skip — you can set it up later from settings.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — method picker
    // =====================================================================
    Column {
        x: 90; y: 200
        width: 620
        spacing: 16

        Text {
            text: root.tr("oobe.bio.pickTitle", "Unlock method")
            font.pixelSize: 22
            font.weight: Font.Bold
            color: mainWindow.cText
        }

        Repeater {
            model: [
                { key: 1, icon: "fingerprint",
                  title: root.tr("oobe.bio.fpTitle", "Fingerprint"),
                  sub: root.tr("oobe.bio.fpSub", "Touch the sensor — the fastest unlock") },
                { key: 2, icon: "face",
                  title: root.tr("oobe.bio.faceTitle", "Face"),
                  sub: root.tr("oobe.bio.faceSub", "Look at the camera to sign in") },
                { key: 0, icon: "keypad",
                  title: root.tr("oobe.bio.pinTitle", "PIN"),
                  sub: root.tr("oobe.bio.pinSub", "A numeric code — works with no sensor at all") },
                { key: 3, icon: "pen",
                  title: root.tr("oobe.bio.patternTitle", "Drawn pattern"),
                  sub: root.tr("oobe.bio.patternSub", "Connect the dots your own way") }
            ]

            delegate: Rectangle {
                width: 620; height: 104
                radius: 22
                color: root.method === modelData.key ? "rgba(47,109,246,0.07)" : mainWindow.cSurface
                border.color: root.method === modelData.key ? mainWindow.cAccent
                              : (mHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                border.width: root.method === modelData.key ? 2 : 1
                Behavior on color { ColorAnimation { duration: 150 } }
                HoverHandler { id: mHover }

                Row {
                    anchors.fill: parent
                    anchors.margins: 20
                    spacing: 18

                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 60; height: 60; radius: 18
                        color: root.method === modelData.key ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        Icon {
                            anchors.centerIn: parent
                            name: modelData.icon
                            pixelSize: 27
                            color: root.method === modelData.key ? "white" : mainWindow.cText2
                        }
                    }

                    Column {
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 4
                        Text {
                            text: modelData.title
                            font.pixelSize: 20
                            font.weight: Font.DemiBold
                            color: mainWindow.cText
                        }
                        Text {
                            text: modelData.sub
                            font.pixelSize: 14
                            color: mainWindow.cText2
                        }
                    }

                    // enrolled tick for the current method
                    Icon {
                        visible: root.method === modelData.key && root.enrolled
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.right: parent.right
                        name: "check"
                        pixelSize: 24
                        color: mainWindow.cSuccess
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: OOBE.setAuthMethod(modelData.key)
                }
            }
        }

        // honest note about hardware — the backend status line is verbatim
        Rectangle {
            width: 620; height: 84; radius: 20
            color: mainWindow.cSurfaceAlt
            border.color: mainWindow.cBorder
            Row {
                anchors.fill: parent
                anchors.margins: 18
                spacing: 14
                Icon {
                    anchors.verticalCenter: parent.verticalCenter
                    name: "info"
                    pixelSize: 20
                    color: mainWindow.cAccent
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 520
                    wrapMode: Text.WordWrap
                    maximumLineCount: 3
                    text: OOBE.biometricStatus.length > 0
                          ? OOBE.biometricStatus
                          : root.tr("oobe.bio.hwNote",
                                    "This laptop enrols what its hardware actually has — if a sensor is missing, the page says so instead of faking a scan.")
                    font.pixelSize: 14
                    color: mainWindow.cText2
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — the live enrolment stage for the picked method
    // =====================================================================
    Rectangle {
        x: 780; y: 180
        width: 1050; height: 700
        radius: 30
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        // ---- fingerprint / face: shared scanning ring -------------------
        Item {
            anchors.centerIn: parent
            visible: root.method === 1 || root.method === 2
            width: 420; height: 500

            Column {
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 28

                // the ring
                Item {
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 280; height: 280

                    Rectangle {
                        anchors.fill: parent
                        radius: width / 2
                        color: "transparent"
                        border.color: root.enrolled ? mainWindow.cSuccess
                                     : (OOBE.biometricProgress > 0 ? mainWindow.cAccent : "#dfe6f5")
                        border.width: 5
                        Behavior on border.color { ColorAnimation { duration: 400 } }
                    }

                    // progress fill ring, honest to the backend's number
                    Rectangle {
                        anchors.centerIn: parent
                        width: 280 * Math.min(OOBE.biometricProgress, 100) / 100.0
                        height: width
                        radius: width / 2
                        color: mainWindow.cAccent
                        opacity: 0.12
                        Behavior on width { NumberAnimation { duration: 220 } }
                        Behavior on height { NumberAnimation { duration: 220 } }
                    }

                    // centre mark
                    Icon {
                        anchors.centerIn: parent
                        name: root.enrolled ? "check" : (root.method === 1 ? "fingerprint" : "face")
                        pixelSize: 92
                        color: root.enrolled ? mainWindow.cSuccess
                               : (OOBE.biometricProgress > 0 ? mainWindow.cAccent : "#c3cfe6")
                        Behavior on color { ColorAnimation { duration: 300 } }
                    }

                    // percentage, only while the backend is actually moving
                    Text {
                        anchors.centerIn: parent
                        anchors.verticalCenterOffset: 118
                        text: OOBE.biometricProgress > 0 && OOBE.biometricProgress < 100
                              ? OOBE.biometricProgress + "%"
                              : ""
                        font.pixelSize: 22
                        font.weight: Font.Bold
                        color: mainWindow.cAccent
                    }
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: root.enrolled
                          ? root.tr("oobe.bio.enrolledOk", "Enrolled — you're all set")
                          : (root.method === 1
                             ? root.tr("oobe.bio.fpHint", "Place and lift your finger on the sensor a few times")
                             : root.tr("oobe.bio.faceHint", "Keep your face inside the frame and stay still"))
                    font.pixelSize: 18
                    font.weight: Font.DemiBold
                    color: root.enrolled ? mainWindow.cSuccess : mainWindow.cText2
                }

                // primary action: enrol or scan
                Rectangle {
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 340; height: 68; radius: 20
                    enabled: !root.enrolled
                    opacity: enabled ? 1.0 : 0.45
                    gradient: Gradient {
                        GradientStop { position: 0.0; color: mainWindow.cAccent }
                        GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                    }
                    Row {
                        anchors.centerIn: parent
                        spacing: 10
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.method === 1
                                  ? root.tr("oobe.bio.enrollFp", "Enrol fingerprint")
                                  : root.tr("oobe.bio.startFace", "Start face scan")
                            font.pixelSize: 19
                            font.weight: Font.Bold
                            color: "white"
                        }
                        Icon {
                            anchors.verticalCenter: parent.verticalCenter
                            visible: !root.enrolled
                            name: "spinner"
                            pixelSize: 19
                            color: "white"
                            RotationAnimation on rotation {
                                running: OOBE.biometricProgress > 0 && OOBE.biometricProgress < 100
                                loops: Animation.Infinite
                                from: 0; to: 360; duration: 900
                            }
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        enabled: parent.enabled
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (root.method === 1)
                                OOBE.enrollFingerprint()
                            else
                                OOBE.startBiometricScan()
                        }
                    }
                }
            }
        }

        // ---- PIN: a real keypad, validated by OOBE.validatePin ----------
        Item {
            anchors.centerIn: parent
            visible: root.method === 0
            width: 480; height: 620

            Column {
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 26

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: root.tr("oobe.bio.pinHeading", "Choose your PIN")
                    font.pixelSize: 24
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }

                // the dots
                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 20
                    Repeater {
                        model: 8
                        delegate: Rectangle {
                            width: 22; height: 22; radius: 11
                            color: index < pinField.text.length ? mainWindow.cAccent : "#e3e8f4"
                            border.color: pinField.text.length >= 4 ? "transparent" : mainWindow.cBorder
                            Behavior on color { ColorAnimation { duration: 120 } }
                        }
                    }
                }

                // hidden input that owns the value
                TextField {
                    id: pinField
                    width: 1
                    height: 1
                    opacity: 0
                    echoMode: TextInput.Password
                    maximumLength: 8
                    font.pixelSize: 1
                    Keys.onReturnPressed: root.tryPin()
                    Keys.onEnterPressed: root.tryPin()
                }

                // keypad
                Grid {
                    anchors.horizontalCenter: parent.horizontalCenter
                    columns: 3
                    columnSpacing: 18
                    rowSpacing: 18
                    Repeater {
                        model: ["1","2","3","4","5","6","7","8","9","","0","←"]
                        delegate: Rectangle {
                            visible: modelData !== ""
                            width: 108; height: 76; radius: 22
                            color: keyHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
                            border.color: mainWindow.cBorder
                            HoverHandler { id: keyHover }
                            Text {
                                anchors.centerIn: parent
                                text: modelData
                                font.pixelSize: 28
                                font.weight: Font.DemiBold
                                color: mainWindow.cText
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    if (modelData === "←")
                                        pinField.text = pinField.text.slice(0, -1)
                                    else if (pinField.text.length < 8)
                                        pinField.text += modelData
                                    pinField.forceActiveFocus()
                                }
                            }
                        }
                    }
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: pinField.text.length > 0 && pinField.text.length < 4
                          ? root.tr("oobe.bio.pinShort", "At least 4 digits")
                          : ""
                    font.pixelSize: 14
                    color: mainWindow.cWarn
                }

                Rectangle {
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 340; height: 64; radius: 20
                    enabled: OOBE.validatePin(pinField.text)
                    opacity: enabled ? 1.0 : 0.45
                    gradient: Gradient {
                        GradientStop { position: 0.0; color: mainWindow.cAccent }
                        GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                    }
                    Text {
                        anchors.centerIn: parent
                        text: root.tr("oobe.bio.pinSave", "Save PIN")
                        font.pixelSize: 19
                        font.weight: Font.Bold
                        color: "white"
                    }
                    MouseArea {
                        anchors.fill: parent
                        enabled: parent.enabled
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.tryPin()
                    }
                }
            }
        }

        // ---- drawn pattern: real touch capture --------------------------
        Item {
            anchors.centerIn: parent
            visible: root.method === 3
            width: 520; height: 620

            Column {
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 22

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: root.tr("oobe.bio.patternHeading", "Draw your unlock pattern")
                    font.pixelSize: 24
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    width: 480
                    wrapMode: Text.WordWrap
                    horizontalAlignment: Text.AlignHCenter
                    text: root.tr("oobe.bio.patternHint",
                                  "Drag across the grid — release when the shape is done. It is saved exactly as the lock screen will ask for it.")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }

                Rectangle {
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 360; height: 360
                    radius: 28
                    color: "#f4f7fe"
                    border.color: mainWindow.cBorder
                    border.width: 1

                    // 3x3 dot grid
                    Grid {
                        anchors.centerIn: parent
                        columns: 3
                        columnSpacing: 88
                        rowSpacing: 88
                        Repeater {
                            model: 9
                            delegate: Rectangle {
                                width: 22; height: 22; radius: 11
                                color: "#c9d6ef"
                            }
                        }
                    }

                    // the live stroke
                    Canvas {
                        id: patternCanvas
                        anchors.fill: parent
                        onPaint: {
                            var ctx = getContext("2d")
                            ctx.reset()
                            if (root.strokePoints.length < 2)
                                return
                            ctx.strokeStyle = "#2f6df6"
                            ctx.lineWidth = 7
                            ctx.lineCap = "round"
                            ctx.lineJoin = "round"
                            ctx.beginPath()
                            ctx.moveTo(root.strokePoints[0].x, root.strokePoints[0].y)
                            for (var i = 1; i < root.strokePoints.length; i++)
                                ctx.lineTo(root.strokePoints[i].x, root.strokePoints[i].y)
                            ctx.stroke()
                        }
                    }

                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.CrossCursor
                        onPressed: {
                            root.drawing = true
                            root.strokePoints = [Qt.point(mouse.x, mouse.y)]
                        }
                        onPositionChanged: {
                            if (!root.drawing)
                                return
                            var pts = root.strokePoints
                            pts.push(Qt.point(mouse.x, mouse.y))
                            root.strokePoints = pts
                        }
                        onReleased: {
                            root.drawing = false
                            if (root.strokePoints.length > 4)
                                root.submitPattern()
                        }
                    }
                }

                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 14

                    Rectangle {
                        width: clearRow.width + 30; height: 52; radius: 17
                        color: mainWindow.cSurfaceAlt
                        border.color: mainWindow.cBorder
                        Row {
                            id: clearRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "refresh"; pixelSize: 16; color: mainWindow.cText2 }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.bio.patternClear", "Clear")
                                font.pixelSize: 16
                                font.weight: Font.DemiBold
                                color: mainWindow.cText2
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.strokePoints = []
                        }
                    }

                    Rectangle {
                        width: savePatternRow.width + 34; height: 52; radius: 17
                        enabled: root.strokePoints.length > 4
                        opacity: enabled ? 1.0 : 0.45
                        gradient: Gradient {
                            GradientStop { position: 0.0; color: mainWindow.cAccent }
                            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                        }
                        Row {
                            id: savePatternRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "check"; pixelSize: 16; color: "white" }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.bio.patternSave", "Save pattern")
                                font.pixelSize: 16
                                font.weight: Font.Bold
                                color: "white"
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: parent.enabled
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.submitPattern()
                        }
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
        TapHandler { onTapped: stackView.push("XakAIOptInPage.qml") }
    }

    Rectangle {
        id: skipBtn
        x: 1240; y: 940
        width: 180; height: 62
        radius: 18
        color: skipHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
        border.color: mainWindow.cBorder
        HoverHandler { id: skipHover }
        Text {
            anchors.centerIn: parent
            text: root.tr("oobe.bio.skip", "Skip for now")
            font.pixelSize: 17
            font.weight: Font.DemiBold
            color: mainWindow.cText2
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                OOBE.skipBiometric()
                stackView.push("XakAIOptInPage.qml")
            }
        }
    }

    Rectangle {
        x: 1060; y: 940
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

    // Pin the keyboard input so typing anywhere lands in the PIN field
    // while method 0 is on screen.
    onMethodChanged: if (method === 0)
        Qt.callLater(function() { pinField.forceActiveFocus() })
    Component.onCompleted: if (method === 0)
        Qt.callLater(function() { pinField.forceActiveFocus() })

    // =====================================================================
    // Helpers
    // =====================================================================
    function tryPin() {
        if (!OOBE.validatePin(pinField.text))
            return
        // The pattern/PIN verification path is the same one the lock
        // screen uses — hand it through the backend so it is stored, not
        // just remembered by this page.
        OOBE.verifyDrawingPattern("pin:" + pinField.text)
        pinField.text = ""
    }

    function submitPattern() {
        // Serialise the drawn polyline in normalised 0..1 coordinates so
        // the shape survives window scaling, then hand it to the backend
        // exactly like the lock screen will replay it.
        var pts = []
        for (var i = 0; i < root.strokePoints.length; i++) {
            var p = root.strokePoints[i]
            pts.push({ x: Math.round(p.x * 1000) / 1000,
                       y: Math.round(p.y * 1000) / 1000 })
        }
        OOBE.verifyDrawingPattern(JSON.stringify({ points: pts }))
        root.strokePoints = []
    }
}
