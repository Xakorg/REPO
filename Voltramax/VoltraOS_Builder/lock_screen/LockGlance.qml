import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ==========================================================================
// LockGlance — everything a locked machine can tell you at a glance.
//
// Sections, top to bottom, all bound to the platform backend:
//   notifications — the real queue subsystems post into, with the privacy
//                   preview filter (title+app only when previews are off)
//   media         — the store players post into; play/pause reaches the
//                   backend, which flips state for every surface
//   battery       — SYSTEM_POWER_STATUS telemetry; hidden when the host
//                   reports no battery (-1), charging shows as a bolt
//   power         — sleep / restart / shutdown as real OS commands, with
//                   the parental PIN gate on child sessions
//   lock policy   — credential-on-wake, lid action, wallpaper id
//   appearance    — text size / motion / accent, the shared OS preferences
//                   every surface scales through
//   Xak AI policy — master switch, wake word, child-friendly replies,
//                   daily voice budget, break mini-games
//   family        — screen time allowance and remainder, bedtime window,
//                   live block reason, guest sessions (child setups only)
//   network       — current link, scan results with real signal levels,
//                   join for known profiles, the backend's connection log
//   security      — Find My Device, location, encryption, telemetry
//                   switches plus the timestamped attempt review
// ==========================================================================
Item {
    id: glance

    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)

    readonly property color tokAccent: os && os.accentColor ? os.accentColor : "#2f6df6"
    readonly property color tokText:   "#eef1f8"
    readonly property color tokText2:  "#a7b0c6"
    readonly property color tokMuted:  "#6d7690"
    readonly property color tokBorder: "#262d40"
    readonly property color tokDanger: "#e5484d"
    readonly property color tokOk:     "#3ecf8e"
    readonly property color tokWarn:   "#f0a53c"

    readonly property bool ready: os !== null

    // Power dialog state
    property bool pinPrompt: false
    property string pinAction: ""
    property string pinEntry: ""
    property string powerMsg: ""

    property bool showLog: false

    function runPower(action) {
        if (!ready)
            return
        var res = os.powerAction(action, "")
        handlePowerResult(res, action)
    }

    function handlePowerResult(res, action) {
        if (res === "ok") {
            powerMsg = action.charAt(0).toUpperCase() + action.slice(1) + " in 15 seconds."
            pinPrompt = false
        } else if (res === "nopin") {
            powerMsg = "This is a child session — the parental PIN is required."
            pinAction = action
            pinPrompt = true
            pinEntry = ""
        } else if (res === "wrongpin") {
            powerMsg = "Wrong parental PIN."
            pinPrompt = true
            pinEntry = ""
        } else if (res === "unsupported") {
            powerMsg = "Power control is not supported on this host."
        } else if (res === "failed") {
            powerMsg = "The OS refused the request."
        } else {
            powerMsg = "Unknown power action."
        }
    }

    function submitPin() {
        if (!ready)
            return
        var res = os.powerAction(pinAction, pinEntry)
        if (res !== "wrongpin")
            handlePowerResult(res, pinAction)
        else {
            powerMsg = "Wrong parental PIN."
            pinEntry = ""
        }
    }

    // ======================================================================
    //  Panel
    // ======================================================================
    Rectangle {
        anchors.fill: parent
        radius: 20
        color: "#c0101420"
        border.color: Qt.rgba(1, 1, 1, 0.09)
        border.width: 1

        // Parental PIN overlay
        Rectangle {
            visible: glance.pinPrompt
            anchors.fill: parent
            radius: 20
            color: "#e60b0e16"
            z: 5

            Column {
                anchors.centerIn: parent
                spacing: 10
                width: parent.width - 48

                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    text: "Parental PIN"
                    color: glance.tokText
                    font.pixelSize: 18
                    font.bold: true
                }
                TextField {
                    id: pinField
                    width: parent.width
                    placeholderText: "4 to 8 digits"
                    echoMode: TextInput.Password
                    validator: RegularExpressionValidator { regularExpression: /[0-9]{0,8}/ }
                    color: glance.tokText
                    placeholderTextColor: glance.tokMuted
                    horizontalAlignment: TextInput.AlignHCenter
                    font.pixelSize: 18
                    background: Rectangle {
                        radius: 10
                        color: "#161c2c"
                        border.color: pinField.activeFocus ? glance.tokAccent : glance.tokBorder
                        border.width: 1
                    }
                    onAccepted: { glance.pinEntry = text; text = ""; glance.submitPin() }
                    onTextEdited: glance.pinEntry = text
                }
                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: 10
                    Rectangle {
                        width: 130; height: 38; radius: 10
                        color: glance.tokAccent
                        Text { anchors.centerIn: parent; text: "Confirm"; color: "#ffffff"; font.pixelSize: 14; font.bold: true }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: { glance.pinEntry = pinField.text; pinField.text = ""; glance.submitPin() }
                        }
                    }
                    Rectangle {
                        width: 130; height: 38; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Text { anchors.centerIn: parent; text: "Cancel"; color: glance.tokText2; font.pixelSize: 14 }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: { glance.pinPrompt = false; glance.powerMsg = "" }
                        }
                    }
                }
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    text: glance.powerMsg
                    color: "#f1a3a6"
                    font.pixelSize: 12
                }
            }
        }

        Flickable {
            anchors.fill: parent
            anchors.margins: 16
            contentHeight: sections.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds

            Column {
                id: sections
                width: parent.width
                spacing: 14

                // ---- Notifications ----------------------------------------
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: "Notifications"
                        color: glance.tokText
                        font.pixelSize: 14
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        visible: glance.ready
                        text: "(" + glance.os.notifications.length + ")"
                        color: glance.tokMuted
                        font.pixelSize: 12
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: parent.width - 200; height: 1 }
                    // Preview filter switch — privacy first.
                    Row {
                        spacing: 5
                        anchors.verticalCenter: parent.verticalCenter
                        Text {
                            text: "Previews"
                            color: glance.tokMuted
                            font.pixelSize: 11
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.notificationPreviews : false
                            onToggled: if (glance.ready) glance.os.setNotificationPreviews(checked)
                        }
                    }
                    Rectangle {
                        width: 58; height: 22; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Text { anchors.centerIn: parent; text: "Clear"; color: glance.tokText2; font.pixelSize: 11 }
                        MouseArea {
                            anchors.fill: parent
                            enabled: glance.ready
                            onClicked: glance.os.clearNotifications()
                        }
                    }
                }

                Column {
                    width: parent.width
                    spacing: 6
                    Repeater {
                        model: glance.ready ? glance.os.notifications : []
                        delegate: Rectangle {
                            required property var modelData
                            width: parent.width
                            height: notifCol.implicitHeight + 16
                            radius: 10
                            color: "#141a29"
                            border.color: "#232b40"
                            border.width: 1

                            Rectangle {
                                width: 4; height: parent.height - 12
                                radius: 2
                                anchors.left: parent.left
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 6
                                color: modelData.level === "error" ? glance.tokDanger
                                     : modelData.level === "warn" ? glance.tokWarn
                                     : glance.tokAccent
                            }
                            Column {
                                id: notifCol
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 18
                                anchors.rightMargin: 10
                                spacing: 2
                                Row {
                                    spacing: 6
                                    Text {
                                        text: modelData.app
                                        color: glance.tokMuted
                                        font.pixelSize: 10
                                        font.letterSpacing: 1
                                        anchors.verticalCenter: parent.verticalCenter
                                    }
                                    Text {
                                        text: modelData.title
                                        color: glance.tokText
                                        font.pixelSize: 13
                                        font.bold: true
                                        elide: Text.ElideRight
                                        width: implicitWidth > 200 ? 200 : implicitWidth
                                        anchors.verticalCenter: parent.verticalCenter
                                    }
                                    Item { width: 8; height: 1 }
                                    Text {
                                        text: modelData.when ? modelData.when.slice(11, 16) : ""
                                        color: glance.tokMuted
                                        font.pixelSize: 10
                                        anchors.verticalCenter: parent.verticalCenter
                                    }
                                }
                                Text {
                                    width: parent.width
                                    visible: glance.ready && glance.os.notificationPreviews
                                    text: modelData.body
                                    color: glance.tokText2
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                    maximumLineCount: 2
                                    elide: Text.ElideRight
                                }
                                Text {
                                    width: parent.width
                                    visible: glance.ready && !glance.os.notificationPreviews
                                    text: "Preview hidden by privacy filter"
                                    color: glance.tokMuted
                                    font.pixelSize: 11
                                    font.italic: true
                                }
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        visible: glance.ready && glance.os.notifications.length === 0
                        text: "Nothing yet — apps post here while you work."
                        color: glance.tokMuted
                        font.pixelSize: 12
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Media -------------------------------------------------
                Row {
                    width: parent.width
                    spacing: 10
                    Rectangle {
                        width: 44; height: 44; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Icon {
                            anchors.centerIn: parent
                            name: "star"
                            pixelSize: 18
                            color: (glance.ready && glance.os.mediaPlaying) ? glance.tokAccent : glance.tokMuted
                        }
                    }
                    Column {
                        width: parent.width - 130
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 2
                        Text {
                            width: parent.width
                            text: glance.ready && glance.os.mediaTitle.length > 0 ? glance.os.mediaTitle : "Nothing playing"
                            color: glance.tokText
                            font.pixelSize: 14
                            elide: Text.ElideRight
                        }
                        Text {
                            width: parent.width
                            visible: glance.ready && glance.os.mediaArtist.length > 0
                            text: glance.os.mediaArtist
                            color: glance.tokMuted
                            font.pixelSize: 12
                            elide: Text.ElideRight
                        }
                    }
                    // Play/pause — typographic glyphs (never emoji).
                    Rectangle {
                        width: 44; height: 44; radius: 22
                        color: glance.tokAccent
                        opacity: (glance.ready && glance.os.mediaTitle.length > 0) ? 1.0 : 0.35
                        Text {
                            anchors.centerIn: parent
                            text: (glance.ready && glance.os.mediaPlaying) ? "\u23f8" : "\u25b6"
                            color: "#ffffff"
                            font.family: "Segoe UI Symbol"
                            font.pixelSize: 18
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: glance.ready && glance.os.mediaTitle.length > 0
                            onClicked: glance.os.mediaTogglePlay()
                        }
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Battery ----------------------------------------------
                Row {
                    width: parent.width
                    spacing: 8
                    visible: glance.ready && glance.os.batteryPercent >= 0
                    Icon {
                        name: "bolt"
                        pixelSize: 16
                        color: glance.ready && glance.os.batteryCharging ? glance.tokOk : glance.tokText2
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: glance.ready ? glance.os.batteryPercent + "%" : ""
                        color: glance.tokText
                        font.pixelSize: 14
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: glance.ready && glance.os.batteryCharging ? "charging" : "on battery"
                        color: glance.tokMuted
                        font.pixelSize: 12
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: parent.width - 110; height: 1 }
                    Rectangle {
                        width: 64; height: 22; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Text { anchors.centerIn: parent; text: "Refresh"; color: glance.tokText2; font.pixelSize: 11 }
                        MouseArea {
                            anchors.fill: parent
                            enabled: glance.ready
                            onClicked: glance.os.refreshBattery()
                        }
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Power -------------------------------------------------
                Row {
                    width: parent.width
                    spacing: 8
                    Repeater {
                        model: [
                            { id: "sleep",    label: "Sleep",    glyph: "\u263e" },
                            { id: "restart",  label: "Restart",  icon:  "refresh" },
                            { id: "shutdown", label: "Shut down", glyph: "\u23fb" }
                        ]
                        delegate: Rectangle {
                            required property var modelData
                            width: (glance.width - 24) / 3
                            height: 40
                            radius: 10
                            color: "#161c2c"
                            border.color: modelData.id === "shutdown" ? "#5c2a2e" : glance.tokBorder
                            border.width: 1
                            Row {
                                anchors.centerIn: parent
                                spacing: 6
                                Icon {
                                    visible: modelData.icon !== undefined
                                    anchors.verticalCenter: parent.verticalCenter
                                    name: modelData.icon !== undefined ? modelData.icon : ""
                                    pixelSize: 15
                                    color: glance.tokText2
                                }
                                Text {
                                    visible: modelData.glyph !== undefined
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.glyph !== undefined ? modelData.glyph : ""
                                    font.family: "Segoe UI Symbol"
                                    font.pixelSize: 15
                                    color: glance.tokText2
                                }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.label
                                    color: glance.tokText2
                                    font.pixelSize: 12
                                }
                            }
                            MouseArea {
                                anchors.fill: parent
                                enabled: glance.ready
                                onClicked: glance.runPower(modelData.id)
                            }
                        }
                    }
                }
                Text {
                    width: parent.width
                    visible: glance.powerMsg.length > 0 && !glance.pinPrompt
                    text: glance.powerMsg
                    color: glance.powerMsg.indexOf("in 15 seconds") >= 0 ? glance.tokOk : "#f1a3a6"
                    font.pixelSize: 12
                    wrapMode: Text.WordWrap
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Lock policy ------------------------------------------
                Text {
                    text: "Lock policy"
                    color: glance.tokText
                    font.pixelSize: 14
                    font.bold: true
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: parent.width - 50
                        text: "Require credential on wake"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Switch {
                        width: 40; height: 20
                        checked: glance.ready ? glance.os.requirePasswordOnWake : true
                        onToggled: if (glance.ready) glance.os.setRequirePasswordOnWake(checked)
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 130
                        text: "Lid close"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    ComboBox {
                        width: parent.width - 138
                        model: ["lock", "sleep", "off"]
                        currentIndex: glance.ready ? Math.max(0, ["lock","sleep","off"].indexOf(glance.os.lidCloseAction)) : 0
                        onActivated: if (glance.ready) glance.os.setLidCloseAction(currentText)
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 130
                        text: "Wallpaper"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    ComboBox {
                        width: parent.width - 138
                        model: ["auto", "aurora", "dawn", "graphite"]
                        currentIndex: glance.ready ? Math.max(0, ["auto","aurora","dawn","graphite"].indexOf(glance.os.lockWallpaper)) : 0
                        onActivated: if (glance.ready) glance.os.setLockWallpaper(currentText)
                    }
                }
                Text {
                    width: parent.width
                    text: {
                        if (!glance.ready) return ""
                        var mins = glance.os.autoLockMinutes
                        return mins > 0 ? ("Auto-lock after " + mins + " minutes idle") : "Auto-lock never"
                    }
                    color: glance.tokMuted
                    font.pixelSize: 12
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Appearance --------------------------------------------
                // Text size and motion are shared OS preferences (the same
                // values every surface scales through fs()/dur()), so a change
                // here re-tunes the whole stage immediately — the clock, the
                // weather card and the voice bar all re-read os.fontSize.
                Text {
                    text: "Appearance"
                    color: glance.tokText
                    font.pixelSize: 14
                    font.bold: true
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 92
                        text: "Text size"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Slider {
                        width: parent.width - 152
                        anchors.verticalCenter: parent.verticalCenter
                        from: 80
                        to: 150
                        stepSize: 5
                        value: glance.ready ? glance.os.fontSize : 100
                        onMoved: if (glance.ready) glance.os.setFontSize(Math.round(value))
                    }
                    Text {
                        width: 52
                        horizontalAlignment: Text.AlignRight
                        text: (glance.ready ? glance.os.fontSize : 100) + "%"
                        color: glance.tokText
                        font.pixelSize: 12
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 92
                        text: "Motion"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Slider {
                        id: motionSlider
                        width: parent.width - 152
                        anchors.verticalCenter: parent.verticalCenter
                        from: 0
                        to: 2
                        stepSize: 0.1
                        // 0 is the reduce-motion position: animations collapse
                        // to zero duration everywhere rather than being skipped.
                        value: glance.ready ? glance.os.animationSpeed : 1
                        onMoved: if (glance.ready) glance.os.setAnimationSpeed(Number(value.toFixed(1)))
                    }
                    Text {
                        width: 52
                        horizontalAlignment: Text.AlignRight
                        text: {
                            if (!glance.ready) return "1.0x"
                            var v = glance.os.animationSpeed
                            return v === 0 ? "off" : v.toFixed(1) + "x"
                        }
                        color: glance.ready && glance.os.animationSpeed === 0
                               ? glance.tokWarn : glance.tokText
                        font.pixelSize: 12
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                Text {
                    width: parent.width
                    visible: glance.ready && glance.os.animationSpeed === 0
                    text: "Reduce motion is on — every transition on this stage is instant."
                    color: glance.tokWarn
                    font.pixelSize: 11
                    wrapMode: Text.WordWrap
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 92
                        text: "Accent"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Repeater {
                        model: ["#2f6df6", "#3ecf8e", "#f0a53c", "#e5484d", "#a06cf0"]
                        delegate: Rectangle {
                            required property var modelData
                            width: 22; height: 22; radius: 11
                            color: modelData
                            border.color: glance.ready && glance.os.accentColor === modelData
                                          ? "#ffffff" : "#2a3145"
                            border.width: glance.ready && glance.os.accentColor === modelData ? 2 : 1
                            anchors.verticalCenter: parent.verticalCenter
                            MouseArea {
                                anchors.fill: parent
                                enabled: glance.ready
                                onClicked: glance.os.setAccentColor(modelData)
                            }
                        }
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: glance.ready ? glance.os.accentColor : ""
                        color: glance.tokMuted
                        font.pixelSize: 11
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Xak AI policy ------------------------------------------
                // The same knobs the OOBE setup screen writes: this is where
                // a parent (or the owner) turns the assistant off, renames the
                // wake word, and caps how much of it a child may use.
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: "Xak AI"
                        color: glance.tokText
                        font.pixelSize: 14
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: parent.width - 130; height: 1 }
                    Switch {
                        width: 40; height: 20
                        checked: glance.ready ? glance.os.enableXakAI : false
                        onToggled: if (glance.ready) glance.os.setEnableXakAI(checked)
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 130
                        text: "Wake word"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        width: parent.width - 138
                        text: glance.ready ? "\u201c" + glance.os.wakeWord + "\u201d" : "\u2014"
                        color: glance.tokAccent
                        font.pixelSize: 13
                        elide: Text.ElideRight
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 130
                        text: "Child-friendly"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        width: parent.width - 178
                        text: "Replies are kept age-appropriate"
                        color: glance.tokMuted
                        font.pixelSize: 11
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Switch {
                        width: 40; height: 20
                        checked: glance.ready ? glance.os.xakChildFriendly : false
                        onToggled: if (glance.ready)
                            glance.os.setXakAiLimits(checked, glance.os.xakAiMinutes)
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: 130
                        text: "Voice budget"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    ComboBox {
                        width: 110
                        model: ["15", "30", "60", "120"]
                        currentIndex: {
                            if (!glance.ready) return 1
                            var m = glance.os.xakAiMinutes
                            var i = ["15","30","60","120"].indexOf(String(m))
                            return i >= 0 ? i : 1
                        }
                        onActivated: if (glance.ready)
                            glance.os.setXakAiLimits(glance.os.xakChildFriendly, Number(currentText))
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: glance.ready
                              ? (glance.os.xakAiMinutes + " min/day allowed") : ""
                        color: glance.tokMuted
                        font.pixelSize: 11
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        width: parent.width - 50
                        text: "Break mini-games when time is up"
                        color: glance.tokText2
                        font.pixelSize: 13
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Switch {
                        width: 40; height: 20
                        checked: glance.ready ? glance.os.lockoutMiniGames : false
                        onToggled: if (glance.ready) glance.os.setLockoutMiniGames(checked)
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Family & screen time -----------------------------------
                // Real child policy: the daily allowance, the bedtime window
                // the backend enforces right now, and the honest verdict from
                // blockReasonRightNow() while the machine is locked.
                // The guard lives on the Column below: the section only shows
                // when a child profile or a parental PIN actually exists.
                Column {
                    width: parent.width
                    spacing: 8
                    visible: glance.ready
                             && (glance.os.setupIntent === "child" || glance.os.parentalPinSet)

                    Text {
                        text: "Family"
                        color: glance.tokText
                        font.pixelSize: 14
                        font.bold: true
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: 92
                            text: "Screen time"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Slider {
                            width: parent.width - 190
                            anchors.verticalCenter: parent.verticalCenter
                            from: 15
                            to: 480
                            stepSize: 15
                            value: glance.ready ? glance.os.screenTimeMinutes : 60
                            onMoved: if (glance.ready) glance.os.setScreenTime(Math.round(value))
                        }
                        Text {
                            width: 90
                            horizontalAlignment: Text.AlignRight
                            text: glance.ready
                                  ? (glance.os.screenTimeMinutes + " min/day") : ""
                            color: glance.tokText
                            font.pixelSize: 12
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: 130
                            text: "Remaining today"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            width: parent.width - 138
                            text: {
                                if (!glance.ready) return ""
                                var mins = glance.os.screenTimeRemaining
                                if (mins <= 0) return "Over for today"
                                var h = Math.floor(mins / 60)
                                var m = mins % 60
                                return h > 0 ? (h + " h " + m + " m left") : (m + " m left")
                            }
                            color: glance.ready && glance.os.screenTimeRemaining <= 0
                                   ? glance.tokWarn : glance.tokOk
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: 130
                            text: "Bedtime"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            width: parent.width - 178
                            text: glance.ready
                                  ? (glance.os.bedtimeStart + " \u2013 " + glance.os.bedtimeEnd) : ""
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Rectangle {
                            visible: glance.ready && glance.os.isBedtimeNow()
                            width: 78; height: 20; radius: 10
                            color: "#2a2110"
                            border.color: "#5c4a1e"
                            border.width: 1
                            Text {
                                anchors.centerIn: parent
                                text: "now"
                                color: glance.tokWarn
                                font.pixelSize: 11
                                font.bold: true
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        visible: glance.ready && glance.os.blockReasonRightNow().length > 0
                        text: glance.ready ? glance.os.blockReasonRightNow() : ""
                        color: glance.tokWarn
                        font.pixelSize: 12
                        wrapMode: Text.WordWrap
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: parent.width - 50
                            text: "Guest sessions"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.guestSessions : false
                            onToggled: if (glance.ready) glance.os.setGuestSessions(checked)
                        }
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Network -------------------------------------------------
                // The OS's own view: what link is up, what the last scan saw,
                // and the connection log the backend records as it happens.
                Text {
                    text: "Network"
                    color: glance.tokText
                    font.pixelSize: 14
                    font.bold: true
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Icon {
                        name: "wifi"
                        pixelSize: 15
                        color: glance.tokMuted
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        width: parent.width - 130
                        text: {
                            if (!glance.ready) return "Backend unavailable"
                            if (glance.os.isConnecting) return "Connecting\u2026"
                            return glance.os.currentNetwork.length > 0
                                   ? glance.os.currentNetwork : "Not connected"
                        }
                        color: glance.tokText
                        font.pixelSize: 13
                        elide: Text.ElideRight
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Rectangle {
                        width: 64; height: 22; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Text { anchors.centerIn: parent; text: "Scan"; color: glance.tokText2; font.pixelSize: 11 }
                        MouseArea {
                            anchors.fill: parent
                            enabled: glance.ready
                            onClicked: glance.os.scanNetworks()
                        }
                    }
                }
                Column {
                    width: parent.width
                    spacing: 3
                    visible: glance.ready && glance.os.networks.length > 0
                    Repeater {
                        model: glance.os.networks.slice(0, 5)
                        delegate: Row {
                            required property var modelData
                            width: parent.width
                            spacing: 6
                            Text {
                                width: 150
                                text: modelData.ssid
                                color: modelData.known ? glance.tokText : glance.tokText2
                                font.pixelSize: 12
                                elide: Text.ElideRight
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            // Signal as honest bars, not a decorative icon.
                            Row {
                                spacing: 2
                                anchors.verticalCenter: parent.verticalCenter
                                Repeater {
                                    model: 4
                                    delegate: Rectangle {
                                        required property int index
                                        width: 4
                                        height: 5 + index * 3
                                        radius: 1
                                        color: (modelData.signal >= (index + 1) * 25)
                                               ? glance.tokAccent : "#2a3145"
                                    }
                                }
                            }
                            Text {
                                width: 54
                                text: modelData.signal + "%"
                                color: glance.tokMuted
                                font.pixelSize: 10
                                anchors.verticalCenter: parent.verticalCenter
                            }
                            Rectangle {
                                visible: modelData.encrypted
                                width: 46; height: 16; radius: 8
                                color: "#18202f"
                                border.color: "#28324a"; border.width: 1
                                Text {
                                    anchors.centerIn: parent
                                    text: "locked"
                                    color: glance.tokMuted
                                    font.pixelSize: 9
                                }
                            }
                            Item { width: parent.width - 260; height: 1 }
                            // Known profiles can join with their saved secret;
                            // anything else needs a password entered in Settings.
                            Rectangle {
                                visible: modelData.known
                                width: 46; height: 18; radius: 9
                                color: "#14233c"
                                border.color: glance.tokAccent; border.width: 1
                                Text {
                                    anchors.centerIn: parent
                                    text: "Join"
                                    color: glance.tokAccent
                                    font.pixelSize: 10
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    enabled: glance.ready && !glance.os.isConnecting
                                    onClicked: glance.os.connectToNetwork(modelData.ssid, "")
                                }
                            }
                            Text {
                                visible: !modelData.known
                                text: "password needed"
                                color: glance.tokMuted
                                font.pixelSize: 10
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                    }
                }
                Text {
                    width: parent.width
                    visible: glance.ready && glance.os.networks.length === 0
                    text: "No scan yet \u2014 press Scan to see nearby networks."
                    color: glance.tokMuted
                    font.pixelSize: 11
                }
                Column {
                    width: parent.width
                    spacing: 2
                    visible: glance.ready && glance.os.connectionLog.length > 0
                    Text {
                        text: "Connection log"
                        color: glance.tokMuted
                        font.pixelSize: 10
                        font.letterSpacing: 1
                    }
                    Repeater {
                        model: glance.ready ? glance.os.connectionLog.slice(0, 5) : []
                        delegate: Text {
                            required property var modelData
                            width: parent.width
                            text: modelData
                            color: glance.tokMuted
                            font.pixelSize: 10
                            elide: Text.ElideRight
                        }
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Security header ---------------------------------------
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: "Security"
                        color: glance.tokText
                        font.pixelSize: 14
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: parent.width - 140; height: 1 }
                    Rectangle {
                        width: 84; height: 22; radius: 10
                        color: "#161c2c"
                        border.color: glance.tokBorder; border.width: 1
                        Text {
                            anchors.centerIn: parent
                            text: glance.showLog ? "Hide log" : "Attempt log"
                            color: glance.tokText2
                            font.pixelSize: 11
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: glance.showLog = !glance.showLog
                        }
                    }
                }

                // ---- Security switches -------------------------------------
                // Each row writes straight to the backend, and the ones that
                // can fail (encryption, Find My Device) answer with a string
                // that is shown verbatim — success or the honest reason why.
                Column {
                    width: parent.width
                    spacing: 6
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: parent.width - 50
                            text: "Find My Device"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.findMyDevice : false
                            onToggled: if (glance.ready) {
                                var res = glance.os.setFindMyDevice(checked)
                                if (res !== "ok")
                                    glance.powerMsg = res
                            }
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: parent.width - 50
                            text: "Location services"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.locationServices : false
                            onToggled: if (glance.ready) glance.os.setLocationServices(checked)
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: parent.width - 50
                            text: "Disk encryption"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.diskEncryption : false
                            onToggled: if (glance.ready) {
                                var res = glance.os.setDiskEncryption(checked)
                                if (res !== "ok")
                                    glance.powerMsg = res
                            }
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 8
                        Text {
                            width: parent.width - 50
                            text: "Telemetry"
                            color: glance.tokText2
                            font.pixelSize: 13
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Switch {
                            width: 40; height: 20
                            checked: glance.ready ? glance.os.enableTelemetry : false
                            onToggled: if (glance.ready) glance.os.setEnableTelemetry(checked)
                        }
                    }
                    // The backend's own summary of where this machine stands.
                    Text {
                        width: parent.width
                        visible: glance.ready && glance.os.securityStatus.length > 0
                        text: glance.ready ? glance.os.securityStatus : ""
                        color: glance.tokMuted
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }
                    // Failures from the switches above land here, verbatim.
                    Text {
                        width: parent.width
                        visible: glance.powerMsg.length > 0
                                 && glance.powerMsg.indexOf("seconds") < 0
                                 && !glance.pinPrompt
                        text: glance.powerMsg
                        color: "#f1a3a6"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Attempt history ---------------------------------------
                Column {
                    width: parent.width
                    spacing: 4
                    visible: glance.showLog
                    Repeater {
                        model: glance.ready ? glance.os.attemptLog : []
                        delegate: Row {
                            required property var modelData
                            spacing: 8
                            Rectangle {
                                width: 62; height: 18; radius: 9
                                color: modelData.verdict === "failed" ? "#2a1a1c" : "#143326"
                                border.color: modelData.verdict === "failed" ? "#5c2a2e" : "#1d5c3f"
                                border.width: 1
                                Text {
                                    anchors.centerIn: parent
                                    text: modelData.verdict
                                    color: modelData.verdict === "failed" ? "#f1a3a6" : "#8ee0b4"
                                    font.pixelSize: 10
                                }
                            }
                            Text {
                                text: modelData.when
                                color: glance.tokMuted
                                font.pixelSize: 11
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }
                    }
                    Text {
                        width: parent.width
                        visible: glance.ready && glance.os.attemptLog.length === 0
                        text: "No failed attempts recorded since the last lock."
                        color: glance.tokMuted
                        font.pixelSize: 12
                    }
                }

                Rectangle { width: parent.width; height: 1; color: "#242c40" }

                // ---- Footer ------------------------------------------------
                // Who/where/what this machine is — everything the backend
                // reports, nothing invented for decoration.
                Column {
                    width: parent.width
                    spacing: 4
                    Row {
                        width: parent.width
                        spacing: 6
                        Icon { name: "shield"; pixelSize: 13; color: glance.tokMuted; anchors.verticalCenter: parent.verticalCenter }
                        Text {
                            width: parent.width - 22
                            text: glance.ready
                                  ? glance.os.deviceName + "  \u00b7  " + glance.os.currentNetwork
                                  : "Backend unavailable"
                            color: glance.tokMuted
                            font.pixelSize: 11
                            elide: Text.ElideRight
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 6
                        visible: glance.ready
                        Icon { name: "globe"; pixelSize: 13; color: glance.tokMuted; anchors.verticalCenter: parent.verticalCenter }
                        Text {
                            width: parent.width - 22
                            text: glance.ready
                                  ? (glance.os.languageTag + "  \u00b7  " + glance.os.timezoneTag) : ""
                            color: glance.tokMuted
                            font.pixelSize: 11
                            elide: Text.ElideRight
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        width: parent.width
                        spacing: 6
                        visible: glance.ready
                        Icon { name: "user"; pixelSize: 13; color: glance.tokMuted; anchors.verticalCenter: parent.verticalCenter }
                        Text {
                            width: parent.width - 22
                            text: {
                                if (!glance.ready) return ""
                                var who = glance.os.activeUser.length > 0
                                        ? glance.os.activeUser : "no session"
                                var role = glance.os.setupIntent.length > 0
                                         ? glance.os.setupIntent : "standard"
                                return who + "  \u00b7  " + role + " setup"
                            }
                            color: glance.tokMuted
                            font.pixelSize: 11
                            elide: Text.ElideRight
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                }
            }
        }
    }
}
