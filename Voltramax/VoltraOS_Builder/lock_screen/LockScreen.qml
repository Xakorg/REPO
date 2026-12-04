import QtQuick 2.15
import QtQuick.Window 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ==========================================================================
// VoltraOS Lock Screen — the stage every boot lands on after setup.
//
// Composition (1920x1080 design, scaled uniformly into the real window):
//   left column   — clock, date, calendar details, greeting, network and
//                   battery chips, local account switcher, weather card,
//                   security strip, child-session banner
//   top centre    — notification toast (the newest real queue entry)
//   centre        — LockAuth (credential entry, user switcher, fingerprint)
//   right column  — LockGlance (notifications, media, power, policy, log)
//   bottom bar    — LockVoice (Xak AI wake word, commands, voice timer)
//
// Everything binds to the platform backend (System, with OOBE as the alias
// this host may register instead) — real credential checks, real cooldown
// deadlines, real notifications posted by real subsystems, real telemetry.
//
// Stage scaling rule (learned the hard way): anchors.centerIn + uniform
// scale + transformOrigin Item.Center. Manual x/y centring of a scaled
// stage crashes Qt6Qml.dll at 0xc0000005 — never reintroduce it.
//
// Motion policy: os.animationSpeed drives every duration through dur();
// a value of 0 (the reduce-motion setting) collapses them to zero and
// stops the ambient animations outright.
// ==========================================================================
Window {
    id: lockWindow
    width: 1920
    height: 1080
    visible: true
    visibility: Window.FullScreen
    color: "#05070c"
    title: "VoltraOS"

    // ---- Platform backend (System everywhere; OOBE alias on older hosts) --
    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)

    // ---- Design tokens (dark glass over wallpaper — the lock surface) -----
    readonly property color tokAccent: os && os.accentColor ? os.accentColor : "#2f6df6"
    readonly property color tokText:   "#eef1f8"
    readonly property color tokText2:  "#a7b0c6"
    readonly property color tokMuted:  "#6d7690"
    readonly property color tokPanel:  "#101420"
    readonly property color tokBorder: "#262d40"
    readonly property color tokDanger: "#e5484d"
    readonly property color tokOk:     "#3ecf8e"
    readonly property color tokWarn:   "#f0a53c"

    property date now: new Date()
    property var weatherSnapshot: null   // fed from LockWeather for voice replies
    property var starField: []           // deterministic night sky, built once
    property bool unlocking: false

    // ---- Shared motion / scale helpers ------------------------------------
    readonly property bool reduceMotion: os ? os.animationSpeed === 0 : false
    function fs(base) {
        return os ? Math.round(base * os.fontSize / 100) : base
    }
    function dur(ms) {
        if (reduceMotion)
            return 0
        return os ? Math.round(ms / os.animationSpeed) : ms
    }

    Timer {
        interval: 1000
        running: true
        repeat: true
        onTriggered: lockWindow.now = new Date()
    }

    // ---- Calendar maths (real, from the actual clock) ---------------------
    function dayOfYear(d) {
        var oneDay = 1000 * 60 * 60 * 24
        var start = new Date(d.getFullYear(), 0, 0)
        return Math.floor((d - start) / oneDay)
    }
    function weekOfYear(d) {
        var oneDay = 1000 * 60 * 60 * 24
        var jan1 = new Date(d.getFullYear(), 0, 1)
        return Math.ceil((((d - jan1) / oneDay) + jan1.getDay() + 1) / 7)
    }
    function greeting() {
        var h = now.getHours()
        var who = os && os.activeUser.length > 0 ? os.activeUser
                : (os ? os.displayName : "")
        var head = h < 5 ? "Still up"
                 : h < 12 ? "Good morning"
                 : h < 18 ? "Good afternoon"
                 : h < 22 ? "Good evening" : "Good night"
        return who.length > 0 ? head + ", " + who : head
    }
    function minutesText(mins) {
        if (mins <= 0)
            return "over"
        var h = Math.floor(mins / 60)
        var m = mins % 60
        return h > 0 ? (h + " h " + m + " m") : (m + " m")
    }

    // ---- Account switching ------------------------------------------------
    // os.selectUser/enterGuestSession answer with a verdict string; this
    // turns it into one honest line under the switcher chips.
    property string selectMsg: ""

    function initials(name) {
        if (!name || name.length === 0)
            return "?"
        return name.charAt(0).toUpperCase()
    }

    function selectAccount(name) {
        if (!os)
            return
        var guest = name === "__guest__"
        var res = guest ? os.enterGuestSession() : os.selectUser(name)
        selectMsg = res === "ok"
                  ? (guest ? "Entering the guest session\u2026"
                           : "Switched to " + name + " \u2014 enter their credential.")
                  : res === "unknown" ? "No such account on this device."
                  : res === "disabled" ? "Account switching is disabled by policy."
                  : res
    }

    // ---- Notification toast ----------------------------------------------
    // When a subsystem posts into the real queue, the newest entry rises at
    // the top of the stage for six seconds — the same objects the glance
    // panel lists, with the preview privacy filter respected.
    property var toastItem: null
    property string lastNotifKey: ""
    property bool toastShown: false

    function newestNotification() {
        if (!os || os.notifications.length === 0)
            return null
        return os.notifications[0]   // the backend prepends, so 0 is newest
    }

    Connections {
        target: lockWindow.os
        enabled: lockWindow.os !== null
        function onNotificationsChanged() {
            var n = lockWindow.newestNotification()
            if (!n)
                return
            var key = n.app + "|" + n.title + "|" + n.when
            if (key === lockWindow.lastNotifKey)
                return
            lockWindow.lastNotifKey = key
            lockWindow.toastItem = n
            lockWindow.toastShown = true
            toastHide.restart()
        }
    }

    Timer {
        id: toastHide
        interval: 6000
        onTriggered: lockWindow.toastShown = false
    }

    // ---- Night sky --------------------------------------------------------
    // Deterministic positions (a fixed LCG, not Math.random) so the sky does
    // not reshuffle on every repaint — it is decoration, drawn honestly.
    Component.onCompleted: {
        var pts = []
        var seed = 20261024
        function rnd() {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
        }
        for (var i = 0; i < 48; ++i) {
            pts.push({
                x: Math.round(rnd() * 1900) + 10,
                y: Math.round(rnd() * 600) + 10,
                r: 1 + Math.round(rnd() * 2),
                tw: i % 6 === 0
            })
        }
        starField = pts
        console.log("[Lock] stage ready — wallpaper:", os ? os.lockWallpaper : "?")
    }
    readonly property bool starsVisible: {
        if (os && (os.lockWallpaper === "aurora"))
            return true
        var h = now.getHours()
        return os && os.lockWallpaper === "auto" && (h >= 20 || h < 6)
    }

    // ---- Wallpaper: real gradient chosen by persisted preference ---------
    // "auto" follows the time of day; the named ids are picked in the glance
    // panel's lock-policy section through os.setLockWallpaper().
    readonly property var wall: {
        var id = os ? os.lockWallpaper : "auto"
        if (id === "aurora")   return ["#04141b", "#08323f", "#124a58"]
        if (id === "dawn")     return ["#170e14", "#3a1e24", "#6b3b30"]
        if (id === "graphite") return ["#0a0c10", "#15181f", "#222632"]
        var h = now.getHours()
        if (h >= 6 && h < 18)  return ["#0b1322", "#122a4f", "#1b4478"]
        return ["#04060d", "#0a1024", "#111834"]
    }

    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0.0; color: lockWindow.wall[0] }
            GradientStop { position: 0.55; color: lockWindow.wall[1] }
            GradientStop { position: 1.0; color: lockWindow.wall[2] }
        }
    }

    // ---- Live weather scene (Addme.md section D) ------------------------
    // Real sun times drive the light, real WMO code picks the world, and the
    // static wallpaper below only shows while there is no forecast yet.
    SceneBackground {
        id: sceneBg
        anchors.fill: parent
        wx: weatherCard
        active: weatherCard.status === "ok"
    }

    // ---- Night sky layer --------------------------------------------------
    Repeater {
        // The scene owns the night sky when it is up; the star field is the
        // wallpaper's own fallback layer only.
        model: lockWindow.starsVisible && !sceneBg.active ? lockWindow.starField : []
        delegate: Rectangle {
            required property var modelData
            required property int index
            x: modelData.x
            y: modelData.y
            width: modelData.r
            height: modelData.r
            radius: modelData.r / 2
            color: "#cfd8f2"
            opacity: modelData.tw ? 0.4 : 0.7
            // A few stars breathe; the rest hold still — no storm of motion.
            SequentialAnimation on opacity {
                running: modelData.tw && !lockWindow.reduceMotion
                loops: Animation.Infinite
                NumberAnimation { to: 0.9; duration: 1800 + index * 40; easing.type: Easing.InOutSine }
                NumberAnimation { to: 0.3; duration: 1800 + index * 40; easing.type: Easing.InOutSine }
            }
        }
    }

    // Slow aurora bands — decorative light, drawn from the accent colour.
    // Stepped aside while the weather scene is playing (it has its own light).
    Repeater {
        model: sceneBg.active ? [] : 3
        Rectangle {
            width: 1500
            height: 300
            radius: 150
            x: -180 + index * 260
            y: 120 + index * 330
            rotation: -14 + index * 7
            color: Qt.rgba(lockWindow.tokAccent.r, lockWindow.tokAccent.g,
                           lockWindow.tokAccent.b, 1)
            opacity: 0.05 + index * 0.02
            SequentialAnimation on opacity {
                running: !lockWindow.reduceMotion
                loops: Animation.Infinite
                NumberAnimation { to: 0.12; duration: 4200 + index * 900; easing.type: Easing.InOutSine }
                NumberAnimation { to: 0.04; duration: 4200 + index * 900; easing.type: Easing.InOutSine }
            }
        }
    }

    // Soft edge shading so panels read cleanly over any wallpaper id.
    Rectangle {
        anchors.left: parent.left; anchors.right: parent.right
        height: 220
        gradient: Gradient {
            GradientStop { position: 0.0; color: "#66000000" }
            GradientStop { position: 1.0; color: "#00000000" }
        }
    }
    Rectangle {
        anchors.left: parent.left; anchors.right: parent.right
        anchors.bottom: parent.bottom
        height: 240
        gradient: Gradient {
            GradientStop { position: 0.0; color: "#00000000" }
            GradientStop { position: 1.0; color: "#80000000" }
        }
    }

    // Any empty-area input counts as activity (keeps auto-lock honest).
    MouseArea {
        anchors.fill: parent
        z: 3
        onPressed: if (lockWindow.os) lockWindow.os.noteActivity()
    }

    // ---- The scaled design stage -----------------------------------------
    Item {
        id: design
        width: 1920
        height: 1080
        anchors.centerIn: parent
        transformOrigin: Item.Center
        scale: Math.min(parent.width / 1920, parent.height / 1080)
        opacity: 1
        z: 10

        // ---- Left column -------------------------------------------------
        Column {
            id: leftCol
            x: 96
            y: 84
            width: 500
            spacing: 10

            Text {
                text: Qt.formatTime(lockWindow.now, "hh:mm")
                color: lockWindow.tokText
                font.family: "DM Sans"
                font.pixelSize: lockWindow.fs(128)
                font.letterSpacing: -2
            }
            Text {
                text: Qt.formatDate(lockWindow.now, "dddd, d MMMM yyyy")
                color: lockWindow.tokText2
                font.family: "DM Sans"
                font.pixelSize: lockWindow.fs(24)
                font.letterSpacing: 1
            }
            Row {
                spacing: 14
                Text {
                    text: "Week " + lockWindow.weekOfYear(lockWindow.now)
                          + "  \u00b7  day " + lockWindow.dayOfYear(lockWindow.now)
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(13)
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: lockWindow.greeting()
                    color: lockWindow.tokAccent
                    font.pixelSize: lockWindow.fs(13)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
            Row {
                spacing: 8
                opacity: 0.85
                Text {
                    text: "\u2022"
                    color: lockWindow.tokAccent
                    font.pixelSize: 18
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: {
                        if (!lockWindow.os) return "VoltraOS"
                        var dev = lockWindow.os.deviceName
                        var who = lockWindow.os.activeUser
                        return "VoltraOS " + (dev ? dev : "") + (who ? "  \u00b7  " + who : "")
                    }
                    color: lockWindow.tokMuted
                    font.family: "DM Sans"
                    font.pixelSize: lockWindow.fs(16)
                    font.letterSpacing: 2
                }
                // Xak listening indicator — honest microphone-in-use dot.
                Row {
                    visible: lockWindow.os && lockWindow.os.wakeListening
                    spacing: 5
                    Rectangle {
                        width: 7; height: 7; radius: 4
                        color: lockWindow.tokAccent
                        anchors.verticalCenter: parent.verticalCenter
                        SequentialAnimation on opacity {
                            running: !lockWindow.reduceMotion
                            loops: Animation.Infinite
                            NumberAnimation { to: 0.3; duration: 900 }
                            NumberAnimation { to: 1.0; duration: 900 }
                        }
                    }
                    Text {
                        text: "Xak is listening"
                        color: lockWindow.tokAccent
                        font.pixelSize: lockWindow.fs(11)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
            }

            // Network chip — the OS's own link state, not a guess.
            Row {
                spacing: 6
                opacity: 0.9
                Icon {
                    name: "wifi"
                    pixelSize: 14
                    color: lockWindow.tokMuted
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: {
                        if (!lockWindow.os) return ""
                        if (lockWindow.os.isConnecting) return "Connecting\u2026"
                        return lockWindow.os.currentNetwork.length > 0
                               ? lockWindow.os.currentNetwork : "No network"
                    }
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(13)
                    anchors.verticalCenter: parent.verticalCenter
                }
                Icon {
                    visible: lockWindow.os && lockWindow.os.isConnecting
                    name: "spinner"
                    pixelSize: 12
                    color: lockWindow.tokMuted
                    anchors.verticalCenter: parent.verticalCenter
                    RotationAnimation on rotation {
                        running: lockWindow.os && lockWindow.os.isConnecting && !lockWindow.reduceMotion
                        loops: Animation.Infinite
                        from: 0; to: 360; duration: 1100
                    }
                }
            }

            // Battery telemetry — shown only when the host actually reports
            // a battery (percent -1 means "none here" and hides the row).
            Row {
                visible: lockWindow.os && lockWindow.os.batteryPercent >= 0
                spacing: 6
                Icon {
                    name: "bolt"
                    pixelSize: 13
                    color: lockWindow.os && lockWindow.os.batteryCharging
                           ? lockWindow.tokOk : lockWindow.tokMuted
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: lockWindow.os ? lockWindow.os.batteryPercent + "%" : ""
                    color: lockWindow.tokText2
                    font.pixelSize: lockWindow.fs(13)
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: lockWindow.os && lockWindow.os.batteryCharging
                          ? "charging" : "on battery"
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(12)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }

            // Seconds + the auto-lock rule this stage obeys.
            Row {
                spacing: 12
                Text {
                    text: Qt.formatTime(lockWindow.now, "ss")
                    color: lockWindow.tokMuted
                    font.family: "Consolas"
                    font.pixelSize: lockWindow.fs(12)
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: {
                        if (!lockWindow.os) return ""
                        var mins = lockWindow.os.autoLockMinutes
                        return mins > 0
                               ? ("Locks again after " + mins + " min idle")
                               : "Auto-lock is off"
                    }
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(12)
                    anchors.verticalCenter: parent.verticalCenter
                }
            }

            // ---- Local account switcher -----------------------------------
            // One chip per account the OS stores (name + role from
            // os.localUsers), plus a guest tile when policy allows it.
            // Picking a chip runs the real switch and prints the verdict.
            Column {
                width: parent.width
                spacing: 4
                visible: lockWindow.os && lockWindow.os.localUsers.length > 0

                Text {
                    text: "Sign in as"
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(11)
                    font.letterSpacing: 1
                }
                Flow {
                    width: parent.width
                    spacing: 6

                    Repeater {
                        model: lockWindow.os ? lockWindow.os.localUsers : []
                        delegate: Rectangle {
                            required property var modelData
                            height: 34
                            radius: 17
                            color: lockWindow.os && lockWindow.os.activeUser === modelData.name
                                   ? lockWindow.tokAccent : "#18202f"
                            border.color: lockWindow.os && lockWindow.os.activeUser === modelData.name
                                          ? lockWindow.tokAccent : "#28324a"
                            border.width: 1
                            width: userChip.implicitWidth + 14

                            Row {
                                id: userChip
                                anchors.centerIn: parent
                                spacing: 6
                                Rectangle {
                                    width: 22; height: 22; radius: 11
                                    color: lockWindow.os && lockWindow.os.activeUser === modelData.name
                                           ? "#ffffff" : "#2a3145"
                                    anchors.verticalCenter: parent.verticalCenter
                                    Text {
                                        anchors.centerIn: parent
                                        text: lockWindow.initials(modelData.name)
                                        color: lockWindow.os && lockWindow.os.activeUser === modelData.name
                                               ? lockWindow.tokAccent : lockWindow.tokText2
                                        font.pixelSize: 12
                                        font.bold: true
                                    }
                                }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.name
                                    color: lockWindow.os && lockWindow.os.activeUser === modelData.name
                                           ? "#ffffff" : lockWindow.tokText2
                                    font.pixelSize: lockWindow.fs(13)
                                }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.role === "admin" ? "\u2605" : ""
                                    visible: modelData.role === "admin"
                                    color: lockWindow.tokWarn
                                    font.pixelSize: 10
                                }
                            }
                            MouseArea {
                                anchors.fill: parent
                                enabled: lockWindow.os !== null
                                onClicked: lockWindow.selectAccount(modelData.name)
                            }
                        }
                    }

                    // Guest tile — only when the policy allows guest sessions.
                    Rectangle {
                        visible: lockWindow.os && lockWindow.os.guestSessions
                        height: 34
                        radius: 17
                        width: guestChip.implicitWidth + 14
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Row {
                            id: guestChip
                            anchors.centerIn: parent
                            spacing: 6
                            Icon {
                                anchors.verticalCenter: parent.verticalCenter
                                name: "guest"
                                pixelSize: 14
                                color: lockWindow.tokText2
                            }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: "Guest"
                                color: lockWindow.tokText2
                                font.pixelSize: lockWindow.fs(13)
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: lockWindow.selectAccount("__guest__")
                        }
                    }
                }
                Text {
                    width: parent.width
                    visible: lockWindow.selectMsg.length > 0
                    text: lockWindow.selectMsg
                    color: lockWindow.selectMsg.indexOf("Switched") >= 0
                           || lockWindow.selectMsg.indexOf("Entering") >= 0
                           ? lockWindow.tokOk : lockWindow.tokWarn
                    font.pixelSize: lockWindow.fs(11)
                    elide: Text.ElideRight
                }
            }

            // Honest voice note — what the microphone actually does here.
            Text {
                width: parent.width
                visible: lockWindow.os && lockWindow.os.wakeListening
                text: "The microphone is held by Windows Speech Recognition for the wake word only; "
                      + "commands are matched on words, never recordings."
                color: lockWindow.tokMuted
                font.pixelSize: lockWindow.fs(11)
                wrapMode: Text.WordWrap
                opacity: 0.85
            }

            LockWeather {
                id: weatherCard
                width: 500
                height: 360
                anchors.left: parent.left
                onFetched: function (snapshot) { lockWindow.weatherSnapshot = snapshot }
            }

            // ---- Security strip -------------------------------------------
            Column {
                width: parent.width
                spacing: 6
                Row {
                    spacing: 8
                    Icon { name: "lock"; pixelSize: 13; color: lockWindow.tokMuted; anchors.verticalCenter: parent.verticalCenter }
                    Text {
                        text: lockWindow.os ? lockWindow.os.deviceName : ""
                        color: lockWindow.tokMuted
                        font.pixelSize: lockWindow.fs(12)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Rectangle {
                        height: 20
                        width: encLabel.width + 16
                        radius: 10
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Text {
                            id: encLabel
                            anchors.centerIn: parent
                            text: lockWindow.os && lockWindow.os.diskEncryption ? "Encrypted" : "No encryption"
                            color: lockWindow.os && lockWindow.os.diskEncryption ? lockWindow.tokOk : lockWindow.tokWarn
                            font.pixelSize: lockWindow.fs(11)
                        }
                    }
                    Rectangle {
                        height: 20
                        width: fmdLabel.width + 16
                        radius: 10
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Text {
                            id: fmdLabel
                            anchors.centerIn: parent
                            text: lockWindow.os && lockWindow.os.findMyDevice ? "Find My Device" : "Finding off"
                            color: lockWindow.tokMuted
                            font.pixelSize: lockWindow.fs(11)
                        }
                    }
                }
                Text {
                    width: parent.width
                    visible: lockWindow.os && lockWindow.os.securityStatus.length > 0
                    text: lockWindow.os ? lockWindow.os.securityStatus : ""
                    color: lockWindow.tokMuted
                    font.pixelSize: lockWindow.fs(11)
                    elide: Text.ElideRight
                }
            }

            // ---- Child session banner -------------------------------------
            // Real policy from setupIntent: screen time, bedtime, and the
            // break panel when time is up and mini-games are allowed.
            Column {
                width: parent.width
                spacing: 6
                visible: lockWindow.os && lockWindow.os.setupIntent === "child"

                Row {
                    spacing: 8
                    Rectangle {
                        height: 22
                        width: stLabel.width + 16
                        radius: 11
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Text {
                            id: stLabel
                            anchors.centerIn: parent
                            text: lockWindow.os
                                  ? ("Screen time: " + lockWindow.minutesText(lockWindow.os.screenTimeRemaining) + " left")
                                  : ""
                            color: lockWindow.os && lockWindow.os.screenTimeRemaining <= 0
                                   ? lockWindow.tokWarn : lockWindow.tokText2
                            font.pixelSize: lockWindow.fs(11)
                        }
                    }
                    Rectangle {
                        height: 22
                        width: btLabel.width + 16
                        radius: 11
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Text {
                            id: btLabel
                            anchors.centerIn: parent
                            text: lockWindow.os
                                  ? ("Bedtime " + lockWindow.os.bedtimeStart + "\u2013" + lockWindow.os.bedtimeEnd)
                                  : ""
                            color: lockWindow.tokText2
                            font.pixelSize: lockWindow.fs(11)
                        }
                    }
                }
                Rectangle {
                    width: parent.width
                    height: breakCol.implicitHeight + 18
                    radius: 12
                    color: "#241a10"
                    border.color: "#4a3a1a"
                    border.width: 1
                    visible: lockWindow.os
                             && lockWindow.os.screenTimeRemaining <= 0
                             && lockWindow.os.lockoutMiniGames
                    Column {
                        id: breakCol
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.margins: 9
                        spacing: 3
                        Text {
                            width: parent.width
                            text: "Break time"
                            color: lockWindow.tokWarn
                            font.pixelSize: lockWindow.fs(12)
                            font.bold: true
                        }
                        Text {
                            width: parent.width
                            text: "Screen time is over for today. Mini-games are allowed as a short break."
                            color: lockWindow.tokText2
                            font.pixelSize: lockWindow.fs(11)
                            wrapMode: Text.WordWrap
                        }
                    }
                }
            }
        }

        // ---- Centre: authentication --------------------------------------
        LockAuth {
            id: auth
            width: 700
            height: 560
            anchors.horizontalCenter: design.horizontalCenter
            y: 300
            onUnlocked: lockWindow.beginUnlock()
        }

        // ---- Right column: glance panel ----------------------------------
        LockGlance {
            id: glance
            width: 440
            height: 800
            x: 1920 - 96 - 440
            y: 84
        }

        // ---- Bottom bar: voice -------------------------------------------
        LockVoice {
            id: voice
            width: 1728
            height: 104
            x: 96
            y: 936
            weather: lockWindow.weatherSnapshot
        }

        // ---- Version footer ----------------------------------------------
        Text {
            x: 96
            y: 1080 - 26
            text: {
                if (!lockWindow.os) return "VoltraOS"
                return "VoltraOS 2.0.0  \u00b7  " + lockWindow.os.deviceName
                       + "  \u00b7  " + lockWindow.os.languageTag
                       + "  \u00b7  " + lockWindow.os.timezoneTag
            }
            color: "#3d4560"
            font.pixelSize: lockWindow.fs(11)
        }

        // ---- Notification toast (top centre) ------------------------------
        Rectangle {
            id: toast
            visible: lockWindow.toastShown && lockWindow.toastItem !== null
            width: 460
            height: toastCol.implicitHeight + 24
            radius: 14
            anchors.horizontalCenter: design.horizontalCenter
            y: 36
            z: 40
            color: "#e6101420"
            border.color: Qt.rgba(1, 1, 1, 0.12)
            border.width: 1
            opacity: visible ? 1 : 0
            Behavior on opacity { NumberAnimation { duration: lockWindow.dur(180) } }
            scale: visible ? 1 : 0.96
            Behavior on scale { NumberAnimation { duration: lockWindow.dur(180) } }

            Rectangle {
                width: 4
                radius: 2
                anchors.left: parent.left
                anchors.leftMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                height: parent.height - 20
                color: {
                    if (!lockWindow.toastItem)
                        return lockWindow.tokAccent
                    return lockWindow.toastItem.level === "error" ? lockWindow.tokDanger
                         : lockWindow.toastItem.level === "warn" ? lockWindow.tokWarn
                         : lockWindow.tokAccent
                }
            }
            Column {
                id: toastCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: 20
                anchors.rightMargin: 14
                spacing: 2
                Row {
                    spacing: 6
                    Text {
                        text: lockWindow.toastItem ? lockWindow.toastItem.app : ""
                        color: lockWindow.tokMuted
                        font.pixelSize: lockWindow.fs(10)
                        font.letterSpacing: 1
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: lockWindow.toastItem && lockWindow.toastItem.when
                              ? String(lockWindow.toastItem.when).slice(11, 16) : ""
                        color: lockWindow.tokMuted
                        font.pixelSize: lockWindow.fs(10)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                Text {
                    width: parent.width
                    text: lockWindow.toastItem ? lockWindow.toastItem.title : ""
                    color: lockWindow.tokText
                    font.pixelSize: lockWindow.fs(14)
                    font.bold: true
                    elide: Text.ElideRight
                }
                Text {
                    width: parent.width
                    visible: lockWindow.os && lockWindow.os.notificationPreviews
                             && lockWindow.toastItem !== null
                    text: lockWindow.toastItem ? lockWindow.toastItem.body : ""
                    color: lockWindow.tokText2
                    font.pixelSize: lockWindow.fs(12)
                    elide: Text.ElideRight
                    maximumLineCount: 2
                    wrapMode: Text.WordWrap
                }
            }
            MouseArea {
                anchors.fill: parent
                onClicked: lockWindow.toastShown = false
            }
        }

        // ---- Backend-missing banner (honest, never decorative) -----------
        Rectangle {
            visible: lockWindow.os === null
            width: 760
            height: 120
            radius: 14
            anchors.centerIn: parent
            color: "#cc101420"
            border.color: lockWindow.tokDanger
            border.width: 1
            Column {
                anchors.centerIn: parent
                spacing: 6
                Text {
                    text: "System backend unavailable"
                    color: lockWindow.tokDanger
                    font.pixelSize: 22
                    font.bold: true
                    anchors.horizontalCenter: parent.horizontalCenter
                }
                Text {
                    text: "This host does not expose VoltraSystem as System."
                    color: lockWindow.tokText2
                    font.pixelSize: 15
                    anchors.horizontalCenter: parent.horizontalCenter
                }
            }
        }
    }

    // ---- Unlock transition + hand-off -------------------------------------
    // A short fade-and-lift, then the desktop session is the next stage.
    // With reduce-motion on, the hand-off is immediate.
    function beginUnlock() {
        if (unlocking)
            return
        unlocking = true
        if (reduceMotion || dur(300) === 0) {
            finishUnlock()
            return
        }
        unlockAnim.restart()
    }

    SequentialAnimation {
        id: unlockAnim
        NumberAnimation {
            target: design
            property: "opacity"
            to: 0
            duration: lockWindow.dur(260)
            easing.type: Easing.InQuad
        }
        NumberAnimation {
            target: design
            property: "scale"
            to: Math.min(width / 1920, height / 1080) * 1.04
            duration: lockWindow.dur(260)
            easing.type: Easing.InQuad
        }
        ScriptAction { script: lockWindow.finishUnlock() }
    }

    // Same host-aware logic BootSplash uses: when this binary carries the
    // desktop (VoltraOS.exe), the session window is created and the lock
    // stage closes; when it does not (standalone VoltraLock.exe), closing
    // the lock window ends the process — there is nothing else to show.
    function finishUnlock() {
        if (os)
            os.noteActivity()
        var comp = Qt.createComponent("qrc:/Desktop.qml")
        if (comp.status === Component.Error) {
            console.log("[Lock] no desktop stage in this host — ending lock session")
            lockWindow.close()
            return
        }
        var stage = comp.createObject(null)
        if (!stage) {
            console.error("[Lock] desktop stage failed to open")
            lockWindow.close()
            return
        }
        console.log("[Lock] handed off to the desktop session")
        lockWindow.close()
    }

    // Keystrokes anywhere count as activity too.
    Keys.onPressed: function (event) {
        if (os)
            os.noteActivity()
        event.accepted = false
    }
    focus: true

    // Re-focus the stage when the window regains focus (auto-lock flow).
    onActiveChanged: {
        if (active && os)
            os.noteActivity()
        if (active)
            forceActiveFocus()
    }
}
