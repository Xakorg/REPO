import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 8 — Meet Xak: voice familiarisation
//
// Reached only when the opt-in screen enabled Xak; the opt-in "no" goes
// straight to ThemePage. Every exit from HERE goes to ThemePage.
//
// What is real here:
//   * OOBE.micLevel is the live RMS of the microphone input (0..100), from
//     the backend's meter. An honest 0 with an honest OOBE.micStatus
//     sentence when this build has no QtMultimedia support or no mic.
//   * OOBE.startMicMeter() / stopMicMeter() own the capture.
//   * Progress counts VOICED seconds — ticks where the real level is at or
//     above the speech threshold. No timer pretends to train: if the meter
//     does not move, progress does not move, and the reason sits in the
//     status line verbatim.
// Three phrases, two voiced seconds each. On success setVoiceTrained(true)
// persists the result (xak/voiceTrained).
//
// Deliberately NOT here (per scope): an animated irridescent gem, and any
// custom wake-word capture — the wake phrase stays the stock "Hey Xak".
// Skipping training never removes Xak from the sidebar; it only leaves the
// voice model untrained, which Settings can redo any time.
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    readonly property int voicedNeeded: 6     // voiced seconds for all three
    readonly property int phraseVoiced: 2     // voiced seconds per phrase
    readonly property int speechThreshold: 12 // level counts as speaking

    property bool training: false
    property bool finished: false
    property double voiced: 0                 // voiced seconds so far
    property int phraseIndex: 0
    property int phase: 0                     // waveform animation phase

    readonly property int progress:
        Math.min(100, Math.floor(voiced / voicedNeeded * 100))

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so a language change repaints this page immediately.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    function currentPhrase() {
        if (phraseIndex === 1) return tr("oobe.xak.phrase1", "Say: \"Hey Xak Opal, turn on the lights\"")
        if (phraseIndex === 2) return tr("oobe.xak.phrase2", "Say: \"Hey Xak Opal, set a timer\"")
        return tr("oobe.xak.phrase0", "Say: \"Hey Xak Opal, what's the weather?\"")
    }

    // Waveform bars: shape is a fixed sine across the bars, amplitude is
    // the REAL microphone level — the number on screen and the progress
    // bar both come from the same live input, nothing is scripted.
    function barHeight(i) {
        if (!training) return 4
        var shape = 0.55 + 0.45 * Math.sin(i * 0.7 + phase)
        return 6 + (OOBE.micLevel / 100.0) * shape * 78
    }

    function startTraining() {
        voiced = 0
        phraseIndex = 0
        finished = false
        training = true
        // startMicMeter() returns false when there is no microphone or no
        // Multimedia support; micStatus then explains why the meter is dead.
        OOBE.startMicMeter()
    }

    function finishTraining() {
        training = false
        finished = true
        OOBE.setVoiceTrained(true)
        OOBE.stopMicMeter()
    }

    Component.onCompleted: OOBE.startMicMeter()
    Component.onDestruction: OOBE.stopMicMeter()

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.xak.title", "Meet Xak Opal")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            width: 1100
            wrapMode: Text.WordWrap
            text: root.tr("oobe.xak.subtitle",
                          "Xak Opal answers by voice — train yours so it answers you. Three short phrases, straight into the real microphone.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — training panel
    // =====================================================================
    Rectangle {
        x: 90; y: 190
        width: 1080; height: 700
        radius: 30
        color: mainWindow.cSurface
        border.color: root.training ? mainWindow.cAccent : mainWindow.cBorder
        border.width: root.training ? 2 : 1
        Behavior on border.color { ColorAnimation { duration: 300 } }

        Column {
            anchors.fill: parent
            anchors.margins: 30
            spacing: 18

            // ---- Iridescent gem + live waveform ------------------------
            // The gem is the mic indicator: hue drifts slowly on its own
            // (the opal shimmer), and its glow pulse is driven by the REAL
            // microphone level — speak, and it lights up. Same number as
            // the meter and the progress bar; nothing is scripted.
            Row {
                width: parent.width
                spacing: 16

                Rectangle {
                    width: 150; height: 150
                    radius: 22
                    color: "#f4f7fe"
                    border.color: mainWindow.cBorder

                    Canvas {
                        id: gemCanvas
                        anchors.fill: parent
                        anchors.margins: 7

                        property real shimmer: 0     // slow hue drift
                        property real glow: 0        // mic-driven pulse

                        NumberAnimation on shimmer {
                            from: 0; to: 360
                            duration: 14000
                            loops: Animation.Infinite
                            running: true
                        }

                        // Ease the glow toward the live level so the stone
                        // breathes with the voice instead of snapping.
                        Timer {
                            interval: 60
                            repeat: true
                            running: true
                            onTriggered: {
                                var target = root.training ? Math.min(1, OOBE.micLevel / 60.0) : 0.15
                                gemCanvas.glow += (target - gemCanvas.glow) * 0.25
                                gemCanvas.requestPaint()
                            }
                        }

                        onPaint: {
                            var ctx = getContext("2d")
                            ctx.reset()
                            var cx = width / 2, cy = height / 2
                            var r = Math.min(width, height) / 2 - 4

                            // Outer halo — the "lit from inside" opal glow.
                            var halo = ctx.createRadialGradient(cx, cy, r * 0.2,
                                                                cx, cy, r * 1.05)
                            var baseHue = (shimmer + glow * 40) % 360
                            halo.addColorStop(0, "hsla(" + baseHue + ",85%," +
                                              (62 + glow * 22) + "%," +
                                              (0.35 + glow * 0.45) + ")")
                            halo.addColorStop(1, "hsla(" + ((baseHue + 60) % 360) +
                                              ",85%,60%,0)")
                            ctx.fillStyle = halo
                            ctx.fillRect(0, 0, width, height)

                            // The stone: a faceted rhombus, each facet a
                            // slightly different hue/lightness — the opal's
                            // play-of-colour. Facets brighten with the glow.
                            var top = [cx, cy - r]
                            var right = [cx + r * 0.72, cy - r * 0.12]
                            var bottom = [cx, cy + r]
                            var left = [cx - r * 0.72, cy - r * 0.12]
                            var mid = [cx, cy - r * 0.05]

                            function facet(a, b, hueOff, light) {
                                var h = (baseHue + hueOff + 360) % 360
                                var g = ctx.createLinearGradient(a[0], a[1], b[0], b[1])
                                g.addColorStop(0, "hsla(" + h + ",80%," +
                                               Math.min(92, light + glow * 18) + "%,0.95)")
                                g.addColorStop(1, "hsla(" + ((h + 35) % 360) + ",80%," +
                                               Math.max(28, light - 16 + glow * 12) + "%,0.95)")
                                ctx.fillStyle = g
                                ctx.beginPath()
                                ctx.moveTo(cx, cy)
                                ctx.lineTo(a[0], a[1])
                                ctx.lineTo(b[0], b[1])
                                ctx.closePath()
                                ctx.fill()
                            }

                            facet(top, right, 0, 74)
                            facet(right, bottom, 55, 58)
                            facet(bottom, left, 120, 52)
                            facet(left, top, 200, 68)

                            // Crisp silhouette over the facets.
                            ctx.strokeStyle = "hsla(" + baseHue + ",70%,45%,0.8)"
                            ctx.lineWidth = 2
                            ctx.beginPath()
                            ctx.moveTo(top[0], top[1])
                            ctx.lineTo(right[0], right[1])
                            ctx.lineTo(bottom[0], bottom[1])
                            ctx.lineTo(left[0], left[1])
                            ctx.closePath()
                            ctx.stroke()

                            // Specular glint — where the light hits the crown.
                            ctx.fillStyle = "rgba(255,255,255," +
                                            (0.55 + glow * 0.4) + ")"
                            ctx.beginPath()
                            ctx.ellipse(cx - r * 0.24, cy - r * 0.42,
                                        r * 0.16, r * 0.09, -0.6, 0, Math.PI * 2)
                            ctx.fill()
                        }
                    }
                }

                Rectangle {
                    width: parent.width - 166
                    height: 150
                    color: "#f4f7fe"
                    radius: 18
                    border.color: mainWindow.cBorder
                    clip: true

                    Row {
                        anchors.centerIn: parent
                        spacing: 4

                        Repeater {
                            model: 40
                            delegate: Rectangle {
                                width: 7
                                height: root.barHeight(index)
                                radius: 3.5
                                color: root.training && OOBE.micLevel >= root.speechThreshold
                                       ? mainWindow.cAccent
                                       : (root.training ? "#b9c6e0" : "#d7e0f2")
                                Behavior on height { NumberAnimation { duration: 90 } }
                                Behavior on color { ColorAnimation { duration: 150 } }
                            }
                        }
                    }

                    // Live numeric level: the same number the backend computed
                    // from the microphone, shown verbatim.
                    Text {
                        anchors.right: parent.right
                        anchors.rightMargin: 14
                        anchors.top: parent.top
                        anchors.topMargin: 10
                        text: root.tr("oobe.xak.level", "Microphone level: %1%")
                                  .arg(OOBE.micLevel)
                        font.pixelSize: 13
                        font.family: "Consolas"
                        color: OOBE.micLevel >= root.speechThreshold ? mainWindow.cSuccess : mainWindow.cMuted
                    }
                }
            }

            // Honest status under the meter: "Listening" while training,
            // the backend's exact sentence when the microphone is missing
            // or unsupported, nothing invented either way.
            Text {
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
                text: OOBE.micStatus.length > 0 && !root.training && !root.finished
                      ? OOBE.micStatus
                      : (root.training
                         ? root.tr("oobe.xak.listening", "Listening...")
                         : (root.finished
                            ? root.tr("oobe.xak.trained",
                                      "Voice trained — you can now say \"Hey Xak\".")
                            : root.tr("oobe.xak.tapHint",
                                      "Tap Start training, then say each phrase out loud.")))
                font.pixelSize: 15
                font.weight: Font.DemiBold
                color: !root.training && !root.finished && OOBE.micStatus.length > 0
                       ? mainWindow.cDanger
                       : (root.finished ? mainWindow.cSuccess : mainWindow.cText2)
            }

            // ---- Phrase card --------------------------------------------
            Rectangle {
                width: parent.width; height: 100
                radius: 18
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                visible: !root.finished

                Column {
                    anchors.centerIn: parent
                    spacing: 6
                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: root.tr("oobe.xak.step", "Phrase %1 of 3")
                                  .arg(root.phraseIndex + 1)
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                        font.letterSpacing: 1
                        color: mainWindow.cMuted
                    }
                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: root.currentPhrase()
                        font.pixelSize: 25
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                }
            }

            // ---- Progress -----------------------------------------------
            Row {
                width: parent.width
                spacing: 14

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.xak.progress", "Training progress")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }

                Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - 220
                    height: 12
                    radius: 6
                    color: "#e3e8f4"

                    Rectangle {
                        width: parent.width * root.progress / 100.0
                        height: parent.height
                        radius: 6
                        gradient: Gradient {
                            GradientStop { position: 0.0; color: mainWindow.cAccent }
                            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                        }
                        Behavior on width { NumberAnimation { duration: 200 } }
                    }
                }

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.progress + "%"
                    font.pixelSize: 16
                    font.weight: Font.Bold
                    color: mainWindow.cAccent
                }
            }

            // ---- How it works -------------------------------------------
            Rectangle {
                width: parent.width; height: howCol.implicitHeight + 28
                radius: 16
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder

                Column {
                    id: howCol
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 6

                    Row {
                        spacing: 8
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: "book"; pixelSize: 17; color: mainWindow.cAccent }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.tr("oobe.xak.howTitle", "How it works")
                            font.pixelSize: 16
                            font.weight: Font.DemiBold
                            color: mainWindow.cAccent
                        }
                    }
                    Text {
                        text: root.tr("oobe.xak.how1",
                                      "Speak clearly at a normal distance from the microphone.")
                        font.pixelSize: 14
                        color: mainWindow.cText2
                    }
                    Text {
                        text: root.tr("oobe.xak.how2",
                                      "The level meter must actually move while you speak — the progress only advances on real voiced seconds.")
                        font.pixelSize: 14
                        color: mainWindow.cText2
                    }
                    Text {
                        text: root.tr("oobe.xak.how3",
                                      "Three phrases — about 30 seconds in total.")
                        font.pixelSize: 13
                        color: mainWindow.cMuted
                    }
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — wake word, the promise, and actions
    // =====================================================================
    Column {
        x: 1240; y: 190
        width: 590
        spacing: 20

        // ---- Wake word capture ----------------------------------------
        // The phrase Xak listens for. Default "Hey Xak Opal"; typing a new
        // one persists immediately through OOBE.setWakeWord() (trimmed,
        // capped at 32 chars by the backend). Clearing the field turns the
        // wake word off — the hotkey still opens Xak.
        Rectangle {
            width: 590; height: 236
            radius: 26
            color: mainWindow.cSurface
            border.color: wakeField.activeFocus ? mainWindow.cAccent2 : mainWindow.cBorder
            border.width: wakeField.activeFocus ? 2 : 1
            Behavior on border.color { ColorAnimation { duration: 160 } }

            Column {
                anchors.fill: parent
                anchors.margins: 26
                spacing: 12

                Row {
                    spacing: 12
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 52; height: 52; radius: 16
                        gradient: Gradient {
                            GradientStop { position: 0.0; color: mainWindow.cAccent }
                            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                        }
                        Icon { anchors.centerIn: parent; name: "mic"; pixelSize: 24; color: "white" }
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.xak.wakeTitle", "Your wake word")
                        font.pixelSize: 21
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                }

                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.xak.wakeBody",
                                  "Say it to open Xak Opal without touching anything. Make it something you'd naturally say — clear it to use the hotkey only.")
                    font.pixelSize: 14.5
                    color: mainWindow.cText2
                }

                Row {
                    width: parent.width
                    spacing: 12

                    Rectangle {
                        width: parent.width - 110; height: 58; radius: 16
                        color: mainWindow.cSurfaceAlt
                        border.color: mainWindow.cBorder

                        TextField {
                            id: wakeField
                            anchors.fill: parent
                            anchors.margins: 4
                            background: Item { }
                            text: OOBE.wakeWord
                            placeholderText: root.tr("oobe.xak.wakePh", "Hey Xak Opal")
                            placeholderTextColor: mainWindow.cMuted
                            font.pixelSize: 18
                            font.weight: Font.DemiBold
                            color: mainWindow.cText
                            // Persist on Enter or when focus leaves — both
                            // are deliberate "I'm done typing" gestures.
                            onEditingFinished: OOBE.setWakeWord(text)
                            Keys.onReturnPressed: {
                                OOBE.setWakeWord(text)
                                focus = false
                            }
                        }
                    }

                    Rectangle {
                        width: 98; height: 58; radius: 16
                        color: saveWakeHover.hovered ? Qt.darker(mainWindow.cAccent2, 1.1)
                                                      : mainWindow.cAccent2
                        HoverHandler { id: saveWakeHover }
                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.xak.wakeSave", "Save")
                            font.pixelSize: 16
                            font.weight: Font.Bold
                            color: "white"
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                OOBE.setWakeWord(wakeField.text)
                                wakeField.focus = false
                            }
                        }
                    }
                }

                // The backend's answer, verbatim: what got stored, or that
                // the wake word is now off.
                Text {
                    text: OOBE.wakeWord.length > 0
                          ? root.tr("oobe.xak.wakeActive", "Active — say \"%1\" to open Xak")
                                        .arg(OOBE.wakeWord)
                          : root.tr("oobe.xak.wakeOff", "Wake word off — the hotkey opens Xak instead")
                    font.pixelSize: 13.5
                    font.weight: Font.DemiBold
                    color: OOBE.wakeWord.length > 0 ? mainWindow.cAccent2 : mainWindow.cMuted
                }
            }
        }

        // Skipping is safe — say so plainly
        Rectangle {
            width: 590; height: 212
            radius: 26
            color: "rgba(22,163,74,0.06)"
            border.color: "rgba(22,163,74,0.3)"

            Column {
                anchors.fill: parent
                anchors.margins: 26
                spacing: 10

                Row {
                    spacing: 12
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 48; height: 48; radius: 15
                        color: "rgba(22,163,74,0.14)"
                        Icon { anchors.centerIn: parent; name: "check"; pixelSize: 22; color: mainWindow.cSuccess }
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.xak.skipSafe", "Skipping is completely fine")
                        font.pixelSize: 20
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                }

                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.xak.skipSafeBody",
                                  "Xak Opal stays in the sidebar either way. Skipping only leaves the voice model untrained — you can still type to Xak, and redo this training any time from Settings.")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }
            }
        }

        // What Xak keeps even without voice training
        Rectangle {
            width: 590; height: 168
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Column {
                anchors.fill: parent
                anchors.margins: 24
                spacing: 9

                Text {
                    text: root.tr("oobe.xak.keepsTitle", "Xak Opal still does all of this")
                    font.pixelSize: 18
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }

                Repeater {
                    model: [
                        { icon: "chat",   text: root.tr("oobe.xak.keep1", "Answers questions from the sidebar (typed)") },
                        { icon: "search", text: root.tr("oobe.xak.keep2", "Finds files, settings and apps") },
                        { icon: "gauge",  text: root.tr("oobe.xak.keep3", "Shows system status and suggestions") }
                    ]
                    delegate: Row {
                        spacing: 12
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: modelData.icon; pixelSize: 17; color: mainWindow.cAccent }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: modelData.text
                            font.pixelSize: 15
                            color: mainWindow.cText2
                        }
                    }
                }
            }
        }

        // Primary action: train now, or continue
        Rectangle {
            id: primaryBtn
            width: 590; height: 76; radius: 22
            color: root.finished ? mainWindow.cSuccess : mainWindow.cAccent
            Behavior on color { ColorAnimation { duration: 200 } }

            Row {
                anchors.centerIn: parent
                spacing: 12
                Icon {
                    anchors.verticalCenter: parent.verticalCenter
                    name: root.finished ? "check" : "mic"
                    pixelSize: 22
                    color: "white"
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.finished
                          ? root.tr("oobe.common.continue", "Continue")
                          : (root.training
                             ? root.tr("oobe.xak.listeningBtn", "Listening...")
                             : root.tr("oobe.xak.start", "Start training"))
                    font.pixelSize: 21
                    font.weight: Font.Bold
                    color: "white"
                }
            }

            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                    if (root.finished)
                        stackView.push("ThemePage.qml")
                    else if (!root.training)
                        root.startTraining()
                }
            }
        }

        // Skip — goes where Xak-disabled would go: ThemePage. Training
        // stays unclaimed unless it really happened; Xak stays in the
        // sidebar because enableXakAI is untouched by this button.
        Rectangle {
            id: skipBtn
            width: 590; height: 68; radius: 20
            color: skipHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
            border.color: mainWindow.cBorder
            HoverHandler { id: skipHover }

            Row {
                anchors.centerIn: parent
                spacing: 12
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.xak.skip", "Skip voice training")
                    font.pixelSize: 19
                    font.weight: Font.DemiBold
                    color: mainWindow.cText2
                }
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 19; color: mainWindow.cText2 }
            }

            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: stackView.push("ThemePage.qml")
            }
        }
    }

    // ---- Waveform phase animation (shape only; amplitude is the real level) --
    Timer {
        interval: 90
        running: root.training
        repeat: true
        onTriggered: root.phase = (root.phase + 1) % 1000
    }

    // ---- Voiced-seconds counter -------------------------------------------
    // Advances only while the real microphone level is at or above the
    // speech threshold. If the mic is dead, progress stays where it is and
    // the status line says why.
    Timer {
        interval: 100
        running: root.training
        repeat: true
        onTriggered: {
            if (OOBE.micLevel >= root.speechThreshold) {
                root.voiced += 0.1
                if (root.voiced >= root.voicedNeeded) {
                    root.finishTraining()
                } else if (root.voiced >= (root.phraseIndex + 1) * root.phraseVoiced
                           && root.phraseIndex < 2) {
                    root.phraseIndex++
                }
            }
        }
    }

    // ---- Way back ----------------------------------------------------------
    Rectangle {
        x: 90; y: 930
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
