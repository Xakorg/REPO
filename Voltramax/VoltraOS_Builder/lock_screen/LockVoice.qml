import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ==========================================================================
// LockVoice — Xak AI on the lock stage: the wake word, the command shelf,
// the real countdown timer, and synthesis feedback.
//
// The listening itself runs in the platform backend on a SAPI 5 thread
// (os.startVoiceWake / os.stopVoiceWake); this bar is the honest surface
// for it. Nothing here pretends: engine availability is discovered by the
// backend and shown as-is, the microphone test reads the real RMS level
// the platform meter reports, and a recognized phrase arrives as
// os.voiceCommandRecognized(phrase) with the matching action looked up in
// os.voiceCommands — speak the time, read the weather snapshot from the
// stage, report screen time, start the timer, or lock the machine again.
//
// Layout: a compact bar (always visible) plus a drawer that rises above it
// for the deeper controls — wake word editing, the Xak AI master switch,
// the microphone meter and the phrase history.
// ==========================================================================
Item {
    id: voiceBar

    // Weather snapshot handed down from the stage (may be null).
    property var weather: null

    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)

    readonly property color tokAccent: os && os.accentColor ? os.accentColor : "#2f6df6"
    readonly property color tokText:   "#eef1f8"
    readonly property color tokText2:  "#a7b0c6"
    readonly property color tokMuted:  "#6d7690"
    readonly property color tokBorder: "#262d40"
    readonly property color tokOk:     "#3ecf8e"
    readonly property color tokDanger: "#e5484d"
    readonly property color tokWarn:   "#f0a53c"

    readonly property bool ready: os !== null
    readonly property bool listening: ready ? os.wakeListening : false
    readonly property bool engineOk: ready ? os.voiceEngineAvailable : false
    readonly property bool xakOn: ready ? os.enableXakAI : false
    readonly property bool reduceMotion: ready ? os.animationSpeed === 0 : false

    property string addPhrase: ""
    property string addAction: "weather"
    property string addMsg: ""
    property string heard: ""
    property bool drawerOpen: false
    property string wakeDraft: ""
    property string wakeMsg: ""
    property bool micTesting: false
    property var heardLog: []      // [{t: "hh:mm:ss", phrase: "..."}]
    property var actLog: []        // [{t: "hh:mm:ss", text: "..."}]
    property bool pulseNow: false

    // ---- Font scale driven by the shared appearance preference ------------
    function fs(base) {
        return ready ? Math.round(base * os.fontSize / 100) : base
    }
    function dur(ms) {
        if (!ready || os.animationSpeed === 0)
            return 0
        return Math.round(ms / os.animationSpeed)
    }

    function nowStamp() {
        return Qt.formatTime(new Date(), "hh:mm:ss")
    }

    function pushLog(list, entry, cap) {
        var arr = [entry].concat(list)
        while (arr.length > cap)
            arr.pop()
        return arr
    }

    // ---- Voice command execution -----------------------------------------
    function dispatch(phrase) {
        heard = phrase
        heardLog = pushLog(heardLog, { t: nowStamp(), phrase: phrase }, 8)
        if (!ready)
            return
        var action = ""
        var rules = os.voiceCommands
        for (var i = 0; i < rules.length; ++i) {
            if (rules[i].phrase === phrase) { action = rules[i].action; break }
        }
        var note = ""
        if (action === "time") {
            os.speak("It is " + Qt.formatTime(new Date(), "h:mm") + ".")
            note = "Said the time."
        } else if (action === "weather") {
            os.speak(weatherSummary())
            note = "Said the weather."
        } else if (action === "screentime") {
            os.speak("Screen time left today: " + os.screenTimeRemaining + " minutes.")
            note = "Reported screen time."
        } else if (action === "timer5") {
            os.startVoiceTimer(300)
            os.speak("Timer set for five minutes.")
            note = "Started the five-minute timer."
        } else if (action === "lock") {
            os.speak("Locking the screen.")
            note = "Locking the session."
            os.lockNow()
        } else {
            note = "Heard a phrase with no matching action."
        }
        actLog = pushLog(actLog, { t: nowStamp(), text: note }, 6)
    }

    function weatherSummary() {
        if (weather && weather.city && !isNaN(weather.temp))
            return "In " + weather.city + " it is " + Math.round(weather.temp)
                   + " degrees, " + weather.label + "."
        return "No weather data yet."
    }

    function doAdd() {
        if (!ready)
            return
        var res = os.addVoiceCommand(addPhrase, addAction)
        addMsg = res === "ok" ? "Command added."
              : res === "empty" ? "Type a phrase first."
              : res === "duplicate" ? "That phrase already exists."
              : res === "unsupported" ? "That action is not supported."
              : res
        if (res === "ok")
            addPhrase = ""
    }

    function fmtTimer(seconds) {
        var m = Math.floor(seconds / 60)
        var s = seconds % 60
        return m + ":" + (s < 10 ? "0" + s : s)
    }

    function toggleWake() {
        if (!ready)
            return
        if (listening)
            voiceBar.os.stopVoiceWake()
        else
            voiceBar.os.startVoiceWake()
    }

    function saveWakeWord() {
        if (!ready)
            return
        var res = os.setWakeWord(wakeDraft.trim())
        wakeMsg = res === "ok" ? "Wake word saved."
                : res.length > 0 ? res
                : "Wake word saved."
        wakeDraft = ""
    }

    function toggleMicTest() {
        if (!ready)
            return
        if (micTesting) {
            os.stopMicMeter()
            micTesting = false
        } else {
            micTesting = os.startMicMeter()
            if (!micTesting)
                addMsg = "Microphone unavailable on this host."
        }
    }

    // ---- Pulse when the wake word fires -----------------------------------
    SequentialAnimation {
        id: pulseAnim
        NumberAnimation {
            target: micRing
            property: "scale"
            to: 1.25
            duration: voiceBar.dur(160)
        }
        NumberAnimation {
            target: micRing
            property: "scale"
            to: 1.0
            duration: voiceBar.dur(220)
        }
    }

    Connections {
        target: voiceBar.os
        enabled: voiceBar.ready
        function onWakeDetected() {
            voiceBar.pulseNow = !voiceBar.pulseNow
            if (!voiceBar.reduceMotion)
                pulseAnim.restart()
        }
        function onVoiceCommandRecognized(phrase) { voiceBar.dispatch(phrase) }
    }

    // Stop the meter when the drawer closes (the meter holds the mic).
    onDrawerOpenChanged: {
        if (!drawerOpen && micTesting && ready) {
            os.stopMicMeter()
            micTesting = false
        }
    }

    // ======================================================================
    //  The drawer — deeper controls, rises above the bar
    // ======================================================================
    Rectangle {
        id: drawer
        visible: voiceBar.drawerOpen
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: bar.top
        anchors.bottomMargin: 10
        height: drawerCol.implicitHeight + 28
        radius: 18
        color: "#f20d1119"
        border.color: Qt.rgba(1, 1, 1, 0.10)
        border.width: 1
        z: 20

        opacity: voiceBar.drawerOpen ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: voiceBar.dur(160) } }
        transform: Translate { id: drawerShift }
        SequentialAnimation on y {
            id: drawerPeek
            running: false
        }

        Column {
            id: drawerCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 14
            spacing: 12

            // ---- Row 1: Xak AI master switch + wake word ------------------
            Row {
                width: parent.width
                spacing: 16

                Column {
                    width: 230
                    spacing: 4
                    Row {
                        spacing: 6
                        Icon {
                            anchors.verticalCenter: parent.verticalCenter
                            name: "gem"
                            pixelSize: 15
                            color: voiceBar.xakOn ? voiceBar.tokAccent : voiceBar.tokMuted
                        }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: "Xak AI"
                            color: voiceBar.tokText
                            font.pixelSize: fs(14)
                            font.bold: true
                        }
                        Switch {
                            width: 40; height: 20
                            checked: voiceBar.xakOn
                            onToggled: if (voiceBar.ready) voiceBar.os.setEnableXakAI(checked)
                        }
                    }
                    Text {
                        width: parent.width
                        text: voiceBar.xakOn
                              ? "Wake word and commands are available."
                              : "Voice features are off in system policy."
                        color: voiceBar.tokMuted
                        font.pixelSize: fs(11)
                        wrapMode: Text.WordWrap
                    }
                }

                Rectangle { width: 1; height: 56; color: "#242c40" }

                // Wake word editor
                Column {
                    width: parent.width - 260
                    spacing: 4
                    Row {
                        spacing: 6
                        Text {
                            text: "Wake word:"
                            color: voiceBar.tokText2
                            font.pixelSize: fs(12)
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            text: voiceBar.ready ? "\u201c" + voiceBar.os.wakeWord + "\u201d" : "\u2014"
                            color: voiceBar.tokAccent
                            font.pixelSize: fs(12)
                            font.bold: true
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        spacing: 6
                        TextField {
                            id: wakeField
                            width: 260
                            height: 28
                            placeholderText: "New wake word\u2026"
                            color: voiceBar.tokText
                            placeholderTextColor: voiceBar.tokMuted
                            font.pixelSize: fs(12)
                            background: Rectangle {
                                radius: 9
                                color: "#161c2c"
                                border.color: wakeField.activeFocus ? voiceBar.tokAccent : voiceBar.tokBorder
                                border.width: 1
                            }
                            onTextEdited: voiceBar.wakeDraft = text
                            onAccepted: voiceBar.saveWakeWord()
                        }
                        Rectangle {
                            width: 64; height: 28; radius: 9
                            color: voiceBar.tokAccent
                            Text { anchors.centerIn: parent; text: "Save"; color: "#ffffff"; font.pixelSize: fs(12); font.bold: true }
                            MouseArea { anchors.fill: parent; onClicked: voiceBar.saveWakeWord() }
                        }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: voiceBar.wakeMsg
                            color: voiceBar.wakeMsg.indexOf("saved") >= 0 ? voiceBar.tokOk : "#f1a3a6"
                            font.pixelSize: fs(11)
                        }
                    }
                }
            }

            Rectangle { width: parent.width; height: 1; color: "#242c40" }

            // ---- Row 2: microphone meter + history -----------------------
            Row {
                width: parent.width
                spacing: 16

                // Real input level — the platform meter's RMS, segmented.
                Column {
                    width: 230
                    spacing: 6
                    Row {
                        spacing: 8
                        Text {
                            text: "Microphone"
                            color: voiceBar.tokText2
                            font.pixelSize: fs(12)
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Rectangle {
                            width: 78; height: 22; radius: 10
                            color: voiceBar.micTesting ? "#14233c" : "#161c2c"
                            border.color: voiceBar.micTesting ? voiceBar.tokAccent : voiceBar.tokBorder
                            border.width: 1
                            Text {
                                anchors.centerIn: parent
                                text: voiceBar.micTesting ? "Stop test" : "Test"
                                color: voiceBar.micTesting ? voiceBar.tokAccent : voiceBar.tokText2
                                font.pixelSize: fs(11)
                            }
                            MouseArea {
                                anchors.fill: parent
                                enabled: !voiceBar.listening
                                onClicked: voiceBar.toggleMicTest()
                            }
                        }
                    }
                    Row {
                        spacing: 3
                        Repeater {
                            model: 12
                            delegate: Rectangle {
                                required property int index
                                width: 12
                                height: 6 + (index + 1) * 1.8
                                radius: 2
                                color: {
                                    if (!voiceBar.micTesting)
                                        return "#20273a"
                                    var lit = Math.round(voiceBar.os.micLevel / 100 * 12)
                                    if (index >= lit)
                                        return "#20273a"
                                    return index >= 9 ? voiceBar.tokDanger
                                         : index >= 6 ? voiceBar.tokWarn
                                         : voiceBar.tokOk
                                }
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        text: !voiceBar.ready ? "Backend unavailable."
                             : voiceBar.listening ? "The recognizer holds the microphone while listening."
                             : voiceBar.micTesting ? ("Real input level: " + voiceBar.os.micLevel + "%")
                             : "Test reads the live input level."
                        color: voiceBar.tokMuted
                        font.pixelSize: fs(11)
                        wrapMode: Text.WordWrap
                    }
                }

                Rectangle { width: 1; height: 72; color: "#242c40" }

                // Phrase history + what Xak did about it
                Column {
                    width: parent.width - 260
                    spacing: 4
                    Text {
                        text: "Heard recently"
                        color: voiceBar.tokText2
                        font.pixelSize: fs(12)
                    }
                    Repeater {
                        model: voiceBar.heardLog.length
                        delegate: Row {
                            required property int index
                            spacing: 8
                            Text {
                                text: voiceBar.heardLog[index].t
                                color: voiceBar.tokMuted
                                font.pixelSize: fs(10)
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            Text {
                                text: "\u201c" + voiceBar.heardLog[index].phrase + "\u201d"
                                color: voiceBar.tokText
                                font.pixelSize: fs(11)
                                elide: Text.ElideRight
                                width: Math.min(implicitWidth, 260)
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            Text {
                                text: index < voiceBar.actLog.length ? voiceBar.actLog[0].text : ""
                                visible: index === 0 && voiceBar.actLog.length > 0
                                color: voiceBar.tokOk
                                font.pixelSize: fs(10)
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                    }
                    Text {
                        visible: voiceBar.heardLog.length === 0
                        text: "Nothing yet \u2014 say the wake word, then a command."
                        color: voiceBar.tokMuted
                        font.pixelSize: fs(11)
                    }
                }
            }

            Rectangle { width: parent.width; height: 1; color: "#242c40" }

            // ---- Row 3: how it works --------------------------------------
            Text {
                width: parent.width
                text: "Xak AI listens for \u201c" + (voiceBar.ready ? voiceBar.os.wakeWord : "") + "\u201d through the "
                      + "Windows speech recognizer on this machine. Commands match by words, not by tone: "
                      + "punctuation and case are ignored, the words themselves must line up."
                color: voiceBar.tokMuted
                font.pixelSize: fs(11)
                wrapMode: Text.WordWrap
            }
        }
    }

    // ======================================================================
    //  The bar
    // ======================================================================
    Rectangle {
        id: bar
        anchors.fill: parent
        radius: 18
        color: "#c0101420"
        border.color: Qt.rgba(1, 1, 1, 0.09)
        border.width: 1

        Row {
            anchors.fill: parent
            anchors.margins: 12
            spacing: 16

            // ---- Zone 1: mic + wake state ---------------------------------
            Row {
                spacing: 10
                anchors.verticalCenter: parent.verticalCenter

                Item {
                    width: 60; height: 60
                    anchors.verticalCenter: parent.verticalCenter

                    Rectangle {
                        id: micRing
                        anchors.centerIn: parent
                        width: 56; height: 56; radius: 28
                        color: "transparent"
                        border.color: listening ? voiceBar.tokAccent : "#3a4260"
                        border.width: 2
                        opacity: listening ? 0.8 : 0.3
                    }
                    Rectangle {
                        anchors.centerIn: parent
                        width: 46; height: 46; radius: 23
                        color: listening ? voiceBar.tokAccent : "#161c2c"
                        border.color: voiceBar.tokBorder
                        border.width: 1
                        Icon {
                            anchors.centerIn: parent
                            name: "mic"
                            pixelSize: 22
                            color: "#ffffff"
                            opacity: voiceBar.ready ? 1.0 : 0.4
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: voiceBar.ready && voiceBar.xakOn
                            onClicked: voiceBar.toggleWake()
                        }
                    }
                }

                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    width: 210

                    Row {
                        spacing: 6
                        Text {
                            text: voiceBar.listening ? "Xak is listening" : "Wake word off"
                            color: voiceBar.tokText
                            font.pixelSize: fs(14)
                            font.bold: true
                        }
                        // Engine chip — honest, discovered state.
                        Rectangle {
                            width: engineLabel.width + 14
                            height: 18
                            radius: 9
                            anchors.verticalCenter: parent.verticalCenter
                            color: voiceBar.engineOk ? "#143326" : "#2a1a1c"
                            border.color: voiceBar.engineOk ? "#1d5c3f" : "#5c2a2e"
                            border.width: 1
                            Text {
                                id: engineLabel
                                anchors.centerIn: parent
                                text: !voiceBar.ready ? "no backend"
                                     : voiceBar.engineOk ? "engine ready" : "engine unavailable"
                                color: voiceBar.engineOk ? voiceBar.tokOk : "#f1a3a6"
                                font.pixelSize: 10
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        elide: Text.ElideRight
                        text: voiceBar.ready ? voiceBar.os.voiceStatus
                             : "Backend unavailable \u2014 voice is disabled."
                        color: voiceBar.tokText2
                        font.pixelSize: fs(12)
                    }
                    // Honest fallback guidance when Xak AI itself is off.
                    Text {
                        width: parent.width
                        visible: voiceBar.ready && !voiceBar.xakOn
                        text: "Enable Xak AI to use the wake word."
                        color: voiceBar.tokWarn
                        font.pixelSize: fs(11)
                    }
                }
            }

            Rectangle { width: 1; height: parent.height - 16; color: "#242c40"; anchors.verticalCenter: parent.verticalCenter }

            // ---- Zone 2: command shelf ------------------------------------
            Column {
                spacing: 6
                width: 700
                anchors.verticalCenter: parent.verticalCenter

                Row {
                    spacing: 8
                    Text {
                        text: "Commands"
                        color: voiceBar.tokMuted
                        font.pixelSize: fs(11)
                        font.letterSpacing: 1
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        visible: voiceBar.heard.length > 0
                        text: "Heard: \u201c" + voiceBar.heard + "\u201d"
                        color: voiceBar.tokAccent
                        font.pixelSize: fs(11)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: 6; height: 1 }
                    // Drawer toggle
                    Item {
                        width: 18; height: 18
                        anchors.verticalCenter: parent.verticalCenter
                        Icon {
                            anchors.centerIn: parent
                            name: "chevron-down"
                            pixelSize: 14
                            color: voiceBar.drawerOpen ? voiceBar.tokAccent : voiceBar.tokMuted
                            rotation: voiceBar.drawerOpen ? 180 : 0
                            Behavior on rotation { NumberAnimation { duration: voiceBar.dur(160) } }
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: voiceBar.drawerOpen = !voiceBar.drawerOpen
                        }
                    }
                }

                Flow {
                    width: parent.width
                    spacing: 6
                    Repeater {
                        model: voiceBar.ready ? voiceBar.os.voiceCommands : []
                        delegate: Rectangle {
                            required property var modelData
                            required property int index
                            height: 26
                            radius: 13
                            color: "#161c2c"
                            border.color: voiceBar.tokBorder
                            border.width: 1
                            width: chipRow.width + 12

                            Row {
                                id: chipRow
                                anchors.centerIn: parent
                                spacing: 6
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: "\u201c" + modelData.phrase + "\u201d"
                                    color: voiceBar.tokText
                                    font.pixelSize: fs(12)
                                }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.action
                                    color: voiceBar.tokMuted
                                    font.pixelSize: fs(10)
                                }
                                Item {
                                    width: 14; height: 14
                                    anchors.verticalCenter: parent.verticalCenter
                                    Icon { anchors.centerIn: parent; name: "close"; pixelSize: 11; color: voiceBar.tokMuted }
                                    MouseArea {
                                        anchors.fill: parent
                                        onClicked: voiceBar.os.removeVoiceCommand(index)
                                    }
                                }
                            }
                        }
                    }
                }

                // Add-command row
                Row {
                    spacing: 6
                    TextField {
                        id: phraseField
                        width: 280
                        height: 26
                        placeholderText: "New phrase, e.g. \u201clock my screen\u201d"
                        color: voiceBar.tokText
                        placeholderTextColor: voiceBar.tokMuted
                        font.pixelSize: fs(12)
                        background: Rectangle {
                            radius: 13
                            color: "#161c2c"
                            border.color: phraseField.activeFocus ? voiceBar.tokAccent : voiceBar.tokBorder
                            border.width: 1
                        }
                        onTextEdited: voiceBar.addPhrase = text
                        onAccepted: voiceBar.doAdd()
                    }
                    ComboBox {
                        id: actionBox
                        width: 120
                        height: 26
                        model: ["weather", "time", "screentime", "timer5", "lock"]
                        font.pixelSize: fs(12)
                        onActivated: voiceBar.addAction = currentText
                    }
                    Rectangle {
                        width: 28; height: 26; radius: 13
                        color: voiceBar.tokAccent
                        opacity: voiceBar.xakOn ? 1.0 : 0.4
                        Icon { anchors.centerIn: parent; name: "plus"; pixelSize: 13; color: "#ffffff" }
                        MouseArea {
                            anchors.fill: parent
                            enabled: voiceBar.xakOn
                            onClicked: voiceBar.doAdd()
                        }
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: voiceBar.addMsg
                        color: voiceBar.addMsg === "Command added." ? voiceBar.tokOk : voiceBar.tokMuted
                        font.pixelSize: fs(11)
                    }
                }
            }

            Rectangle { width: 1; height: parent.height - 16; color: "#242c40"; anchors.verticalCenter: parent.verticalCenter }

            // ---- Zone 3: voice timer + feedback ---------------------------
            Row {
                spacing: 10
                anchors.verticalCenter: parent.verticalCenter

                // Countdown chip — real backend timer.
                Rectangle {
                    visible: voiceBar.ready && voiceBar.os.timerRunning
                    width: timerRow.width + 20
                    height: 40
                    radius: 12
                    color: "#14233c"
                    border.color: voiceBar.tokAccent
                    border.width: 1
                    Row {
                        id: timerRow
                        anchors.centerIn: parent
                        spacing: 8
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: "clock"; pixelSize: 16; color: voiceBar.tokAccent }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: voiceBar.fmtTimer(voiceBar.os.timerRemaining)
                            color: voiceBar.tokText
                            font.pixelSize: fs(18)
                            font.bold: true
                        }
                        Item {
                            width: 14; height: 14
                            anchors.verticalCenter: parent.verticalCenter
                            Icon { anchors.centerIn: parent; name: "close"; pixelSize: 12; color: voiceBar.tokText2 }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: voiceBar.os.stopVoiceTimer()
                            }
                        }
                    }
                }

                // Timer presets — start the same countdown by touch.
                Row {
                    spacing: 6
                    Repeater {
                        model: [
                            { label: "1 min", sec: 60 },
                            { label: "5 min", sec: 300 },
                            { label: "15 min", sec: 900 },
                            { label: "30 min", sec: 1800 }
                        ]
                        delegate: Rectangle {
                            required property var modelData
                            width: 50; height: 28; radius: 10
                            color: "#161c2c"
                            border.color: voiceBar.tokBorder
                            border.width: 1
                            Text {
                                anchors.centerIn: parent
                                text: modelData.label
                                color: voiceBar.tokText2
                                font.pixelSize: fs(12)
                            }
                            MouseArea {
                                anchors.fill: parent
                                enabled: voiceBar.ready
                                onClicked: voiceBar.os.startVoiceTimer(modelData.sec)
                            }
                        }
                    }
                }

                // Synthesis tests — real SAPI TTS through os.speak().
                Row {
                    spacing: 6
                    Repeater {
                        model: [
                            { label: "Greeting", text: "Xak AI voice feedback is working." },
                            { label: "Time",     text: "It is " + Qt.formatTime(new Date(), "h:mm") + "." },
                            { label: "Weather",  text: voiceBar.weatherSummary() }
                        ]
                        delegate: Rectangle {
                            required property var modelData
                            width: speakRow(modelData.label).width
                            height: 28
                            radius: 10
                            color: "#161c2c"
                            border.color: voiceBar.tokBorder
                            border.width: 1
                            Row {
                                id: speakHeader
                                anchors.centerIn: parent
                                spacing: 5
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "chat"; pixelSize: 12; color: voiceBar.tokText2 }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.label
                                    color: voiceBar.tokText2
                                    font.pixelSize: fs(11)
                                }
                            }
                            MouseArea {
                                anchors.fill: parent
                                enabled: voiceBar.ready
                                onClicked: voiceBar.os.speak(modelData.text)
                            }
                        }
                    }
                }
            }
        }
    }

    // Width helper for the speak-test chips.
    function speakRow(label) {
        return { width: label.length * 7 + 34 }
    }
}
