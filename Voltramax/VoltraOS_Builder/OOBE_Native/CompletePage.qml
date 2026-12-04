import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects
import "QrCode.js" as QrCode

// ---------------------------------------------------------------------------
// Screen 16 — You're all set
//
//   * Canvas-drawn confetti (no emoji, no image assets — it draws itself).
//   * "VoltraOS is ready, [name]!" uses the real account display name.
//   * Enter VoltraOS runs a 3 - 2 - 1 countdown, then calls finalizeOOBE()
//     with the two flags this whole setup produced (Xak on/off, telemetry
//     on/off), which persists oobe/completed and hands over to the desktop.
//   * School setups additionally get their VMX1- setup code and a QR of it,
//     rendered by the LOCAL encoder in QrCode.js — no network, no image
//     API. The whole point of the code is provisioning a lab with the
//     internet off, so the QR cannot depend on the internet either. Click
//     the code text to regenerate a fresh one; the backend's honest
//     status line says what it did.
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    property bool finalizing: false
    property int countdown: 0
    property string setupCode: ""
    property var qr: null           // encoded matrix for the setup code

    // School machines carry a portable setup code; personal ones don't need
    // one, and the panel simply doesn't appear.
    readonly property bool isSchool: OOBE.accountType === "school"

    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    function displayName() {
        return OOBE.displayName.length > 0 ? OOBE.displayName : ""
    }

    function beginFinalize() {
        if (finalizing) return
        finalizing = true
        countdown = 3
        countdownTimer.start()
    }

    function regenerateCode() {
        setupCode = OOBE.generateSetupCode()
        qr = setupCode.length > 0 ? QrCode.encode(setupCode) : null
        codeCanvas.requestPaint()
    }

    Timer {
        id: countdownTimer
        interval: 1000
        repeat: true
        onTriggered: {
            root.countdown--
            if (root.countdown <= 0) {
                stop()
                OOBE.finalizeOOBE(OOBE.enableXakAI, OOBE.enableTelemetry)
            }
        }
    }

    Component.onCompleted: {
        if (isSchool)
            regenerateCode()
    }

    // =====================================================================
    // Confetti — deterministic pieces, one looping clock
    // =====================================================================
    Canvas {
        id: confetti
        anchors.fill: parent

        property real clock: 0

        NumberAnimation on clock {
            from: 0
            to: 1000
            duration: 40000
            loops: Animation.Infinite
            running: true
        }

        onPaint: {
            var ctx = getContext("2d")
            ctx.reset()

            var colors = ["#16a34a", "#2f6df6", "#db2777", "#d97706",
                          "#7c3aed", "#0891b2"]
            var count = 130

            for (var i = 0; i < count; i++) {
                // Cheap deterministic hash so each piece keeps its own path.
                var s = Math.sin(i * 12.9898) * 43758.5453
                var seedA = s - Math.floor(s)
                var s2 = Math.sin(i * 78.233) * 12345.6789
                var seedB = s2 - Math.floor(s2)
                var s3 = Math.sin(i * 39.425) * 9876.5432
                var seedC = s3 - Math.floor(s3)

                var speed = 0.25 + seedA * 0.5
                var y = ((clock * speed + seedB * 1000) % 1200) - 60
                var x = seedC * 1920 + Math.sin(clock * 0.02 + i) * 40
                var rot = clock * (0.5 + seedA) + seedB * 360
                var w = 8 + seedB * 8
                var h = 12 + seedC * 10

                ctx.save()
                ctx.translate(x, y)
                ctx.rotate(rot * Math.PI / 180)
                ctx.fillStyle = colors[i % colors.length]
                ctx.globalAlpha = 0.55
                ctx.fillRect(-w / 2, -h / 2, w, h)
                ctx.restore()
            }
            ctx.globalAlpha = 1
        }
    }

    // =====================================================================
    // Countdown overlay
    // =====================================================================
    Rectangle {
        anchors.fill: parent
        color: "#e6f7fafc"
        visible: root.finalizing

        Text {
            anchors.centerIn: parent
            text: root.countdown > 0 ? String(root.countdown)
                                     : root.tr("oobe.done.entering", "Entering VoltraOS...")
            font.family: "Syne"
            font.pixelSize: 220
            font.weight: Font.Bold
            color: mainWindow.cText

            SequentialAnimation on scale {
                running: root.finalizing
                loops: Animation.Infinite
                NumberAnimation { from: 0.6; to: 1.1; duration: 350; easing.type: Easing.OutBack }
                NumberAnimation { to: 1.0; duration: 250 }
            }
        }
    }

    // =====================================================================
    // Main panel
    // =====================================================================
    Rectangle {
        id: mainPanel
        width: 940
        height: Math.min(960, panelColumn.implicitHeight + 80)
        anchors.centerIn: parent
        color: mainWindow.cSurface
        radius: 32
        border.color: "rgba(22,163,74,0.35)"
        border.width: 2
        opacity: root.finalizing ? 0.25 : 1.0
        Behavior on opacity { NumberAnimation { duration: 400 } }

        ColumnLayout {
            id: panelColumn
            anchors.fill: parent
            anchors.margins: 38
            spacing: 20

            // Check medallion
            Rectangle {
                Layout.alignment: Qt.AlignHCenter
                width: 92
                height: 92
                radius: 46
                gradient: Gradient {
                    GradientStop { position: 0.0; color: "#16a34a" }
                    GradientStop { position: 1.0; color: "#15803d" }
                }

                Icon {
                    name: "check"
                    pixelSize: 52
                    color: "white"
                    anchors.centerIn: parent
                }

                SequentialAnimation on scale {
                    running: true
                    NumberAnimation { from: 0; to: 1.12; duration: 520; easing.type: Easing.OutBack }
                    NumberAnimation { to: 1.0; duration: 180 }
                }
            }

            Text {
                Layout.fillWidth: true
                text: root.displayName().length > 0
                      ? root.tr("oobe.done.readyName", "VoltraOS is ready, ") + root.displayName() + "!"
                      : root.tr("oobe.done.ready", "VoltraOS is ready!")
                font.family: "Syne"
                font.pixelSize: 44
                font.weight: Font.Bold
                color: mainWindow.cText
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
            }

            Text {
                Layout.fillWidth: true
                text: root.tr("oobe.done.subtitle",
                              "Everything you picked is in place. Press Enter to start using your laptop.")
                font.pixelSize: 18
                color: mainWindow.cText2
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
            }

            // ---- Setup summary: real values from this session -------------
            Rectangle {
                Layout.fillWidth: true
                height: summaryColumn.implicitHeight + 36
                color: mainWindow.cSurfaceAlt
                radius: 18
                border.color: mainWindow.cBorder

                ColumnLayout {
                    id: summaryColumn
                    anchors.fill: parent
                    anchors.margins: 18
                    spacing: 9

                    Text {
                        text: root.tr("oobe.done.summary", "Setup summary")
                        font.pixelSize: 16
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }

                    Repeater {
                        model: [
                            { icon: "wifi",
                              label: root.tr("oobe.done.network", "Network"),
                              value: OOBE.currentNetwork.length > 0 ? OOBE.currentNetwork
                                     : root.tr("oobe.done.notConfigured", "Not configured") },
                            { icon: "user",
                              label: root.tr("oobe.done.account", "Account"),
                              value: OOBE.account.signedIn
                                     ? OOBE.account.email
                                     : (OOBE.displayName.length > 0 ? OOBE.displayName
                                        : root.tr("oobe.done.local", "Local account")) },
                            { icon: OOBE.accountType === "school" ? "school" : "home",
                              label: root.tr("oobe.done.type", "Type"),
                              value: OOBE.accountType === "school"
                                     ? (OOBE.schoolRole === "teacher"
                                        ? root.tr("oobe.role.teacher", "Teacher laptop")
                                        : root.tr("oobe.role.student", "Student laptop"))
                                     : root.tr("oobe.acct.personal", "Personal") },
                            { icon: OOBE.fingerprintEnrolled > 0 ? "fingerprint" : "keypad",
                              label: root.tr("oobe.done.security", "Security"),
                              value: OOBE.authMethod === 1 ? root.tr("oobe.done.fp", "Fingerprint")
                                     : OOBE.authMethod === 2 ? root.tr("oobe.done.face", "Face")
                                     : OOBE.authMethod === 3 ? root.tr("oobe.done.pattern", "Pattern")
                                     : root.tr("oobe.done.pin", "PIN") },
                            { icon: "laptop",
                              label: root.tr("oobe.done.device", "Device"),
                              value: OOBE.deviceName },
                            { icon: "sparkle",
                              label: root.tr("oobe.done.xak", "Xak AI"),
                              value: OOBE.enableXakAI
                                     ? root.tr("oobe.done.enabled", "Enabled")
                                     : root.tr("oobe.done.disabled", "Disabled") }
                        ]
                        delegate: RowLayout {
                            Layout.fillWidth: true
                            spacing: 12
                            Icon {
                                name: modelData.icon
                                pixelSize: 18
                                color: mainWindow.cAccent
                            }
                            Text {
                                text: modelData.label
                                color: mainWindow.cText2
                                font.pixelSize: 14
                                Layout.preferredWidth: 130
                            }
                            Text {
                                text: modelData.value
                                color: mainWindow.cText
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                                elide: Text.ElideRight
                            }
                        }
                    }
                }
            }

            // ---- School setup code + QR (fully local) ---------------------
            Rectangle {
                visible: root.isSchool && root.setupCode.length > 0
                Layout.fillWidth: true
                height: visible ? schoolRow.implicitHeight + 36 : 0
                color: "rgba(47,109,246,0.06)"
                radius: 18
                border.color: "rgba(47,109,246,0.3)"
                clip: true

                RowLayout {
                    id: schoolRow
                    anchors.fill: parent
                    anchors.margins: 18
                    spacing: 20

                    // QR: encoded right here by QrCode.js (Reed-Solomon,
                    // mask selection) — a phone camera genuinely scans it,
                    // and it works with the network switched off.
                    Rectangle {
                        Layout.alignment: Qt.AlignVCenter
                        width: 156
                        height: 156
                        radius: 14
                        color: "white"
                        border.color: mainWindow.cBorder

                        Canvas {
                            id: codeCanvas
                            anchors.fill: parent
                            anchors.margins: 9
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.reset()
                                ctx.fillStyle = "#ffffff"
                                ctx.fillRect(0, 0, width, height)
                                if (!root.qr)
                                    return
                                var n = root.qr.size
                                var cell = Math.min(width, height) / n
                                ctx.fillStyle = "#16213c"
                                for (var r = 0; r < n; r++)
                                    for (var c = 0; c < n; c++)
                                        if (root.qr.modules[r][c])
                                            ctx.fillRect(c * cell, r * cell,
                                                         Math.ceil(cell), Math.ceil(cell))
                            }
                            Component.onCompleted: requestPaint()
                        }
                    }

                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Text {
                            text: root.tr("oobe.done.codeTitle", "Your school setup code")
                            font.pixelSize: 17
                            font.weight: Font.Bold
                            color: mainWindow.cText
                        }
                        Text {
                            Layout.fillWidth: true
                            text: root.tr("oobe.done.codeHint",
                                          "Type or scan this on the next School laptop and every setting here lands on it — no internet needed for either step.")
                            font.pixelSize: 13
                            color: mainWindow.cText2
                            wrapMode: Text.WordWrap
                        }
                        Rectangle {
                            Layout.fillWidth: true
                            height: codeText.implicitHeight + 22
                            radius: 10
                            color: mainWindow.cSurface
                            border.color: mainWindow.cBorder

                            Text {
                                id: codeText
                                anchors.fill: parent
                                anchors.margins: 11
                                text: root.setupCode
                                font.pixelSize: 12.5
                                font.family: "Consolas"
                                color: mainWindow.cAccent
                                wrapMode: Text.WrapAnywhere
                            }
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.regenerateCode()
                            }
                        }
                        Text {
                            text: OOBE.setupCodeStatus
                            font.pixelSize: 12
                            color: mainWindow.cText2
                        }
                    }
                }
            }

            // ---- Enter button ---------------------------------------------
            Rectangle {
                Layout.fillWidth: true
                height: 64
                radius: 20
                enabled: !root.finalizing
                opacity: enabled ? 1.0 : 0.7
                gradient: Gradient {
                    GradientStop { position: 0.0; color: "#16a34a" }
                    GradientStop { position: 1.0; color: "#15803d" }
                }
                scale: enterHover.hovered && !root.finalizing ? 1.02 : 1.0
                Behavior on scale { SpringAnimation { spring: 6; damping: 0.35 } }

                Row {
                    anchors.centerIn: parent
                    spacing: 12
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.finalizing
                              ? root.tr("oobe.done.entering", "Entering VoltraOS...")
                              : root.tr("oobe.done.enter", "Enter VoltraOS")
                        color: "white"
                        font.pixelSize: 21
                        font.weight: Font.Bold
                    }
                    Icon {
                        anchors.verticalCenter: parent.verticalCenter
                        visible: !root.finalizing
                        name: "arrow-right"
                        pixelSize: 21
                        color: "white"
                    }
                }

                HoverHandler { id: enterHover }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    enabled: !root.finalizing
                    onClicked: root.beginFinalize()
                }
            }

            // Progress of the handover itself — finalizeOOBE reports stages.
            Rectangle {
                Layout.fillWidth: true
                height: 5
                radius: 2.5
                color: "#e3e8f4"

                Rectangle {
                    width: parent.width * Math.min(OOBE.oobeProgress, 100) / 100.0
                    height: parent.height
                    radius: 2.5
                    color: "#16a34a"
                    Behavior on width { NumberAnimation { duration: 500 } }
                }
            }
        }
    }

    // Enter also starts the countdown from anywhere on the screen.
    FocusScope {
        anchors.fill: parent
        focus: true
        Keys.onReturnPressed: root.beginFinalize()
        Keys.onEnterPressed: root.beginFinalize()
    }
}
