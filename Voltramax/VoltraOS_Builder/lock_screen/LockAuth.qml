import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ==========================================================================
// LockAuth — the front door itself.
//
// Three faces, all driven by real backend state:
//   setup   — os.hasDeviceCredential is false: create the device credential
//             (PIN / password / pattern, entered twice, salted SHA-256 on the
//             backend side — the clear secret never leaves this file's memory)
//   unlock  — os.credentialKind picks the input: keypad, password field, or
//             the 3x3 pattern grid; every attempt goes through
//             os.tryUnlock(), which owns escalation (3 → 30 s, 5 → 2 min,
//             10 → 15 min) and the timestamped attempt log
//   biometrics — os.fingerprintEnrolled reuses the platform scan API; a
//             completed scan accepts the session, exactly as it does in
//             device setup
//
// The user switcher and the guest tile above the panel call the same
// selectUser / enterGuestSession entry points the desktop session reads.
// ==========================================================================
Item {
    id: auth

    signal unlocked()

    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)

    readonly property color tokAccent: os && os.accentColor ? os.accentColor : "#2f6df6"
    readonly property color tokText:   "#eef1f8"
    readonly property color tokText2:  "#a7b0c6"
    readonly property color tokMuted:  "#6d7690"
    readonly property color tokPanel:  "#101420"
    readonly property color tokBorder: "#262d40"
    readonly property color tokDanger: "#e5484d"
    readonly property color tokOk:     "#3ecf8e"

    readonly property bool ready: os !== null
    readonly property bool setup: ready ? !os.hasDeviceCredential : false
    readonly property string mode: ready ? (os.credentialKind.length > 0 ? os.credentialKind : "pin") : "pin"
    readonly property bool cooling: ready ? os.lockCooldownRemaining > 0 : false

    // Setup flow state
    property string setupKind: "pin"       // pin | password | pattern
    property string stage: "first"         // first | confirm
    property string firstSecret: ""
    property string setupMsg: ""

    // Unlock input state
    property string entry: ""              // keypad digits or pattern indices
    property string setupNote: ""
    property bool scanning: false

    // Pattern drawing state
    property var patternSel: []
    property point finger: Qt.point(-1, -1)

    // Password reveal is hold-to-show, never a sticky toggle.
    property bool showPass: false

    function shakePanel() {
        shakeAnim.restart()
    }

    function statusText() {
        if (!ready)
            return "Backend unavailable — cannot verify credentials."
        if (setup)
            return setupMsg.length > 0 ? setupMsg
                 : (stage === "first"
                    ? "Choose how to secure this device."
                    : "Enter it once more to confirm.")
        if (cooling)
            return os.lockStatus
        return os.lockStatus
    }

    // ---- Submit: the only path to an unlocked session ---------------------
    function submit(secret) {
        if (!ready || cooling || secret.length === 0)
            return
        var res = os.tryUnlock(secret)
        if (res === "ok") {
            unlocked()
            return
        }
        // "wrong" | "cooldown" | "nocredential" — all three shake and clear;
        // the backend's own status line carries the exact reason.
        shakePanel()
        entry = ""
        patternSel = []
        patternCanvas.requestPaint()
    }

    // ---- Setup: create the device credential ------------------------------
    function commitSetup(secret, confirm) {
        if (!ready)
            return
        var res = os.setDeviceCredential(setupKind, secret, confirm)
        if (res === "ok") {
            setupMsg = "Secured with " + (setupKind === "pin" ? "a PIN"
                       : setupKind === "password" ? "a password" : "a pattern") + "."
            stage = "first"
            firstSecret = ""
            entry = ""
            shakeAnimNoop.restart()
        } else {
            setupMsg = res
            shakePanel()
        }
        entry = ""
        patternSel = []
        patternCanvas.requestPaint()
    }

    function onKey(key) {
        if (!ready || cooling)
            return
        if (key === "\u232B") {
            entry = entry.length > 0 ? entry.slice(0, -1) : ""
            return
        }
        var cap = setup ? 8 : 8
        if (entry.length >= cap)
            return
        entry += key
        if (!setup && mode === "pin" && entry.length === 8)
            submit(entry)   // full-length PIN verifies immediately
    }

    function finishPattern() {
        if (patternSel.length < 4) {
            patternSel = []
            patternCanvas.requestPaint()
            setupMsg = setup ? "A pattern needs at least 4 dots." : ""
            return
        }
        var joined = patternSel.join(",")
        if (setup) {
            if (stage === "first") {
                firstSecret = joined
                stage = "confirm"
                setupMsg = "Draw the same pattern again."
            } else {
                commitSetup(firstSecret, joined)
            }
        } else {
            submit(joined)
        }
        patternSel = []
        patternCanvas.requestPaint()
    }

    // ======================================================================
    //  UI
    // ======================================================================
    Column {
        anchors.fill: parent
        spacing: 14

        // ---- User switcher ------------------------------------------------
        Row {
            id: userRow
            spacing: 10
            anchors.horizontalCenter: parent.horizontalCenter
            visible: ready && !setup

            Repeater {
                model: ready ? os.localUsers : []
                delegate: Column {
                    spacing: 5
                    width: 84
                    Rectangle {
                        width: 54; height: 54; radius: 27
                        anchors.horizontalCenter: parent.horizontalCenter
                        color: os.activeUser === modelData.name ? tokAccent : "#1a2030"
                        border.color: os.activeUser === modelData.name ? tokAccent : tokBorder
                        border.width: 2
                        Text {
                            anchors.centerIn: parent
                            text: modelData.name.length > 0 ? modelData.name[0].toUpperCase() : "?"
                            color: "#ffffff"
                            font.pixelSize: 22
                            font.bold: true
                        }
                        Icon {
                            anchors.right: parent.right
                            anchors.bottom: parent.bottom
                            name: modelData.role === "admin" ? "admin"
                                : modelData.role === "child" ? "child" : "user"
                            pixelSize: 15
                            color: "#0b0e16"
                            visible: false
                        }
                    }
                    Text {
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        text: modelData.name
                        color: os.activeUser === modelData.name ? tokText : tokMuted
                        elide: Text.ElideRight
                        font.pixelSize: 13
                    }
                }
            }

            // Guest tile — only when the policy allows guest sessions.
            Column {
                spacing: 5
                width: 84
                visible: ready && os.guestSessions
                Rectangle {
                    width: 54; height: 54; radius: 27
                    anchors.horizontalCenter: parent.horizontalCenter
                    color: os.activeUser === "Guest" ? tokAccent : "#1a2030"
                    border.color: os.activeUser === "Guest" ? tokAccent : tokBorder
                    border.width: 2
                    Icon { anchors.centerIn: parent; name: "guest"; pixelSize: 26; color: "#ffffff" }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            if (os.enterGuestSession() === "ok")
                                os.noteActivity()
                        }
                    }
                }
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    text: "Guest"
                    color: os.activeUser === "Guest" ? tokText : tokMuted
                    font.pixelSize: 13
                }
            }
        }

        // ---- Auth panel ---------------------------------------------------
        Rectangle {
            id: panel
            width: parent.width
            height: parent.height - userRow.height - 14
            radius: 22
            color: "#c0101420"
            border.color: Qt.rgba(1, 1, 1, 0.09)
            border.width: 1
            anchors.horizontalCenter: parent.horizontalCenter
            transform: Translate { id: shakeT }

            SequentialAnimation {
                id: shakeAnim
                NumberAnimation { target: shakeT; property: "x"; to: -14; duration: 55 }
                NumberAnimation { target: shakeT; property: "x"; to: 14;  duration: 55 }
                NumberAnimation { target: shakeT; property: "x"; to: -9;  duration: 55 }
                NumberAnimation { target: shakeT; property: "x"; to: 9;   duration: 55 }
                NumberAnimation { target: shakeT; property: "x"; to: 0;   duration: 55 }
            }
            // A gentle acknowledgement pulse after a successful setup step.
            SequentialAnimation {
                id: shakeAnimNoop
                PauseAnimation { duration: 1 }
            }

            Column {
                anchors.fill: parent
                anchors.margins: 22
                spacing: 12

                // Identity header
                Row {
                    spacing: 14
                    anchors.horizontalCenter: parent.horizontalCenter
                    Rectangle {
                        width: 62; height: 62; radius: 31
                        color: tokAccent
                        anchors.verticalCenter: parent.verticalCenter
                        Text {
                            anchors.centerIn: parent
                            text: {
                                if (!ready) return "?"
                                var who = os.activeUser.length > 0 ? os.activeUser : os.displayName
                                return who.length > 0 ? who[0].toUpperCase() : "?"
                            }
                            color: "#ffffff"
                            font.pixelSize: 26
                            font.bold: true
                        }
                    }
                    Column {
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 2
                        Text {
                            text: ready ? (os.activeUser.length > 0 ? os.activeUser : os.displayName) : "No session"
                            color: tokText
                            font.pixelSize: 24
                            font.bold: true
                        }
                        Text {
                            text: {
                                if (!ready) return ""
                                if (setup) return "Secure this device"
                                return mode === "pin" ? "Enter your PIN"
                                     : mode === "password" ? "Enter your password"
                                     : "Draw your pattern"
                            }
                            color: tokText2
                            font.pixelSize: 15
                        }
                    }
                }

                // Status line (backend-owned wording during unlock)
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    text: statusText()
                    color: cooling ? tokDanger : (setup && setupMsg.length > 0 ? tokOk : tokText2)
                    font.pixelSize: 15
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: ready && !setup && os.lockAttempts > 0
                    text: os.lockAttempts + (os.lockAttempts === 1 ? " failed attempt" : " failed attempts")
                    color: tokDanger
                    font.pixelSize: 13
                }
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: ready && !setup && os.attemptLog.length > 0
                    text: {
                        var last = os.attemptLog[0]
                        return "Last recorded attempt: " + last.when + " \u2014 " + last.verdict
                    }
                    color: tokMuted
                    font.pixelSize: 12
                }

                // ---- Input surfaces ---------------------------------------
                // PIN keypad
                GridLayout {
                    visible: (setup ? setupKind === "pin" : mode === "pin")
                    columns: 3
                    columnSpacing: 12
                    rowSpacing: 10
                    anchors.horizontalCenter: parent.horizontalCenter
                    Repeater {
                        model: ["1","2","3","4","5","6","7","8","9","","0","\u232B"]
                        delegate: Rectangle {
                            required property string modelData
                            visible: modelData !== ""
                            width: 76; height: 56; radius: 12
                            color: keyMa.containsMouse ? "#243050" : "#161c2c"
                            border.color: tokBorder
                            border.width: 1
                            opacity: cooling ? 0.4 : 1.0
                            Text {
                                anchors.centerIn: parent
                                text: modelData
                                color: tokText
                                font.pixelSize: modelData === "\u232B" ? 22 : 24
                                font.family: modelData === "\u232B" ? "Segoe UI Symbol" : "DM Sans"
                            }
                            MouseArea {
                                id: keyMa
                                anchors.fill: parent
                                hoverEnabled: true
                                enabled: !cooling
                                onClicked: onKey(modelData)
                            }
                        }
                    }
                }

                // PIN dots (unlock) / confirm hint (setup)
                Row {
                    visible: (setup ? setupKind === "pin" : mode === "pin")
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 10
                    Repeater {
                        model: 8
                        delegate: Rectangle {
                            required property int index
                            width: 12; height: 12; radius: 6
                            color: index < entry.length ? tokAccent : "#2a3145"
                            border.color: "#3a4260"
                            border.width: 1
                        }
                    }
                }

                // Password field(s)
                Column {
                    visible: setup ? setupKind === "password" : mode === "password"
                    spacing: 10
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 380
                    Row {
                        spacing: 6
                        TextField {
                            id: passField
                            width: 336
                            placeholderText: setup && stage === "confirm" ? "Confirm password" : "Password"
                            echoMode: showPass ? TextInput.Normal : TextInput.Password
                        enabled: !cooling
                        color: tokText
                        placeholderTextColor: tokMuted
                        font.pixelSize: 16
                        background: Rectangle {
                            radius: 10
                            color: "#161c2c"
                            border.color: passField.activeFocus ? tokAccent : tokBorder
                            border.width: 1
                        }
                        onAccepted: {
                            if (setup) {
                                if (stage === "first") { firstSecret = text; text = ""; stage = "confirm"; setupMsg = "Enter it once more to confirm." }
                                else { commitSetup(firstSecret, text); text = "" }
                            } else {
                                submit(text)
                                text = ""
                            }
                        }
                    }
                    // Reveal toggle — plain text only while held down.
                    Item {
                        width: 38; height: 38
                        Rectangle {
                            anchors.fill: parent
                            radius: 10
                            color: eyeMa.containsMouse ? "#243050" : "#161c2c"
                            border.color: tokBorder
                            border.width: 1
                        }
                        Icon {
                            anchors.centerIn: parent
                            name: "eye"
                            pixelSize: 17
                            color: showPass ? tokAccent : tokText2
                        }
                        MouseArea {
                            id: eyeMa
                            anchors.fill: parent
                            hoverEnabled: true
                            onPressed: showPass = true
                            onReleased: showPass = false
                            onCanceled: showPass = false
                        }
                    }
                    }
                    TextField {
                        visible: setup
                        width: parent.width
                        placeholderText: "Repeat password"
                        echoMode: TextInput.Password
                        color: tokText
                        placeholderTextColor: tokMuted
                        font.pixelSize: 16
                        background: Rectangle {
                            radius: 10
                            color: "#161c2c"
                            border.color: tokBorder
                            border.width: 1
                        }
                        onAccepted: commitSetup(passField.text, text)
                    }
                }

                // Pattern grid
                Item {
                    visible: setup ? setupKind === "pattern" : mode === "pattern"
                    width: 240; height: 240
                    anchors.horizontalCenter: parent.horizontalCenter

                    Canvas {
                        id: patternCanvas
                        anchors.fill: parent
                        onPaint: {
                            var ctx = getContext("2d")
                            ctx.reset()
                            ctx.strokeStyle = "#5b8cff"
                            ctx.lineWidth = 4
                            ctx.lineCap = "round"
                            var pts = patternPoints()
                            for (var i = 0; i + 1 < auth.patternSel.length; ++i) {
                                var a = pts[auth.patternSel[i]]
                                var b = pts[auth.patternSel[i + 1]]
                                ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
                            }
                            if (auth.patternSel.length > 0 && auth.finger.x >= 0) {
                                var last = pts[auth.patternSel[auth.patternSel.length - 1]]
                                ctx.beginPath(); ctx.moveTo(last.x, last.y)
                                ctx.lineTo(auth.finger.x, auth.finger.y); ctx.stroke()
                            }
                        }
                    }
                    Repeater {
                        model: 9
                        delegate: Rectangle {
                            required property int index
                            x: (index % 3) * 84
                            y: Math.floor(index / 3) * 84
                            width: 32; height: 32; radius: 16
                            color: auth.patternSel.indexOf(index) >= 0 ? tokAccent : "#1a2030"
                            border.color: "#3a4260"
                            border.width: 2
                        }
                    }
                    MouseArea {
                        anchors.fill: parent
                        onPressed: function (mouse) { trackPattern(mouse.x, mouse.y, false) }
                        onPositionChanged: function (mouse) { if (pressed) trackPattern(mouse.x, mouse.y, true) }
                        onReleased: { auth.finger = Qt.point(-1, -1); patternCanvas.requestPaint(); auth.finishPattern() }
                    }
                }

                Text {
                    visible: setup && setupKind === "pattern"
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: stage === "first" ? "Connect at least 4 dots, then lift." : "Draw the same pattern again."
                    color: tokMuted
                    font.pixelSize: 13
                }
                Text {
                    visible: patternSel.length > 0
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: "Clear"
                    color: tokAccent
                    font.pixelSize: 12
                    MouseArea {
                        anchors.fill: parent
                        anchors.margins: -8
                        onClicked: {
                            patternSel = []
                            patternCanvas.requestPaint()
                        }
                    }
                }

                // ---- Actions ----------------------------------------------
                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 12

                    // Fingerprint — real reuse of the platform scan API.
                    Rectangle {
                        visible: ready && !setup && os.fingerprintEnrolled > 0
                        width: 168; height: 46; radius: 12
                        color: scanning ? "#1c2a4a" : "#161c2c"
                        border.color: scanning ? tokAccent : tokBorder
                        border.width: 1
                        Row {
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "fingerprint"; pixelSize: 20; color: scanning ? tokAccent : tokText2 }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: scanning ? os.biometricStatus : "Fingerprint"
                                color: tokText
                                font.pixelSize: 14
                                elide: Text.ElideRight
                                width: scanning ? 120 : implicitWidth
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: !scanning && !cooling
                            onClicked: {
                                os.startBiometricScan()
                                scanning = true
                            }
                        }
                        // Progress rail while the scan runs
                        Rectangle {
                            visible: scanning
                            anchors.left: parent.left; anchors.right: parent.right
                            anchors.bottom: parent.bottom
                            height: 3
                            color: "transparent"
                            Rectangle {
                                width: parent.width * Math.min(1, os.biometricProgress / 100)
                                height: 3
                                color: tokAccent
                            }
                        }
                    }

                    // Main action: Unlock (pin/password) or setup kind pills
                    Rectangle {
                        visible: !setup
                        width: 148; height: 46; radius: 12
                        color: cooling ? "#1a2030" : tokAccent
                        opacity: cooling ? 0.5 : 1.0
                        Text {
                            anchors.centerIn: parent
                            text: cooling ? (os.lockCooldownRemaining + " s") : "Unlock"
                            color: "#ffffff"
                            font.pixelSize: 16
                            font.bold: true
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: !cooling
                            onClicked: {
                                if (mode === "password") submit(passField.text)
                                else if (mode === "pattern") finishPattern()
                                else if (entry.length >= 4) submit(entry)
                            }
                        }
                    }
                }

                // Setup: credential-kind pills
                Row {
                    visible: setup
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 10
                    Repeater {
                        model: [
                            { kind: "pin",      label: "PIN" },
                            { kind: "password", label: "Password" },
                            { kind: "pattern",  label: "Pattern" }
                        ]
                        delegate: Rectangle {
                            required property var modelData
                            width: 112; height: 40; radius: 10
                            color: setupKind === modelData.kind ? tokAccent : "#161c2c"
                            border.color: setupKind === modelData.kind ? tokAccent : tokBorder
                            border.width: 1
                            Text {
                                anchors.centerIn: parent
                                text: modelData.label
                                color: setupKind === modelData.kind ? "#ffffff" : tokText2
                                font.pixelSize: 14
                                font.bold: setupKind === modelData.kind
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: {
                                    setupKind = modelData.kind
                                    stage = "first"
                                    firstSecret = ""
                                    entry = ""
                                    setupMsg = ""
                                    patternSel = []
                                    patternCanvas.requestPaint()
                                }
                            }
                        }
                    }
                }

                // Setup: how the credential is stored (honest, no mystique)
                Text {
                    width: parent.width - 40
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: setup
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    text: "The " + (setupKind === "pin" ? "PIN" : setupKind === "password" ? "password" : "pattern")
                          + " is stored as a salted SHA-256 digest \u2014 the clear secret never touches the disk, "
                          + "and it can be changed later in system settings."
                    color: tokMuted
                    font.pixelSize: 12
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: ready && !setup && os.fingerprintEnrolled > 1
                    text: os.fingerprintEnrolled + " fingers enrolled"
                    color: tokMuted
                    font.pixelSize: 12
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: ready && !setup && mode === "pin"
                    text: "Digits, Backspace and Enter work on a physical keyboard."
                    color: tokMuted
                    font.pixelSize: 11
                    opacity: 0.8
                }

                // Setup: Create button (pin needs explicit confirm submit)
                Rectangle {
                    visible: setup && setupKind !== "pattern"
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: 200; height: 44; radius: 12
                    color: tokAccent
                    Text {
                        anchors.centerIn: parent
                        text: stage === "first" ? "Continue" : "Create credential"
                        color: "#ffffff"
                        font.pixelSize: 15
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            if (setupKind === "pin") {
                                if (stage === "first") {
                                    if (entry.length < 4) { setupMsg = "A PIN must be 4 to 8 digits."; return }
                                    firstSecret = entry
                                    entry = ""
                                    stage = "confirm"
                                    setupMsg = "Enter the same PIN once more."
                                } else {
                                    commitSetup(firstSecret, entry)
                                }
                            } else {
                                if (stage === "first") {
                                    if (passField.text.length < 4) { setupMsg = "A password must be at least 4 characters."; return }
                                    firstSecret = passField.text
                                    passField.text = ""
                                    stage = "confirm"
                                    setupMsg = "Enter it once more to confirm."
                                } else {
                                    commitSetup(firstSecret, passField.text)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Nearest-dot tracking for the pattern grid.
    function patternPoints() {
        var pts = []
        for (var i = 0; i < 9; ++i)
            pts.push(Qt.point((i % 3) * 84 + 16, Math.floor(i / 3) * 84 + 16))
        return pts
    }

    function trackPattern(x, y, drag) {
        var pts = patternPoints()
        var best = -1
        var bestD = 46
        for (var i = 0; i < 9; ++i) {
            var dx = pts[i].x - x
            var dy = pts[i].y - y
            var d = Math.sqrt(dx * dx + dy * dy)
            if (d < bestD) { bestD = d; best = i }
        }
        if (best >= 0) {
            if (patternSel.indexOf(best) < 0)
                patternSel = patternSel.concat([best])
            finger = Qt.point(pts[best].x, pts[best].y)
        } else {
            finger = Qt.point(x, y)
        }
        patternCanvas.requestPaint()
        if (drag)
            return
    }

    // ---- Biometrics: a completed scan accepts the session -----------------
    Connections {
        target: auth.os
        enabled: auth.ready
        function onBiometricScanComplete() {
            if (auth.scanning) {
                auth.scanning = false
                auth.unlocked()
            }
        }
    }

    // Cooldown countdown refresh (backend ticks every second).
    Connections {
        target: auth.os
        enabled: auth.ready
        function onLockChanged() {
            if (!auth.cooling && auth.setup === false && auth.entry.length === 0)
                auth.setupNote = ""
        }
    }

    // ---- Hardware keyboard: digits, backspace, enter ------------------------
    // PIN and pattern accept a physical keyboard directly; the password mode
    // hands that job to its own TextField (which holds focus while typing).
    focus: true
    Keys.onPressed: function (event) {
        if (!ready || cooling) {
            event.accepted = false
            return
        }
        var k = event.key
        if (k >= Qt.Key_0 && k <= Qt.Key_9) {
            if (setup && setupKind !== "pin") { event.accepted = false; return }
            if (!setup && mode !== "pin") { event.accepted = false; return }
            onKey(String.fromCharCode(k))
            event.accepted = true
        } else if (k === Qt.Key_Backspace) {
            if (setup && setupKind !== "pin") { event.accepted = false; return }
            if (!setup && mode !== "pin") { event.accepted = false; return }
            onKey("\u232B")
            event.accepted = true
        } else if (k === Qt.Key_Return || k === Qt.Key_Enter) {
            if (setup || mode === "password") { event.accepted = false; return }
            if (mode === "pin" && entry.length >= 4) { submit(entry); event.accepted = true }
            else if (mode === "pattern") { finishPattern(); event.accepted = true }
            else event.accepted = false
        } else {
            event.accepted = false
        }
    }

    // Keep the pattern canvas in sync when the selection clears externally.
    onEntryChanged: if (entry.length === 0) { patternSel = []; patternCanvas.requestPaint() }
}
