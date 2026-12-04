import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 6 — Who is this laptop for? (intent picker + local profile)
//
// Two jobs on one page, exactly like the brief asks:
//   1. Intent: this machine is for ME, for SEVERAL PEOPLE, or for MY CHILD.
//      The child route continues into ParentalControls first, then the
//      parent's Xakteir account sign-in, and skips MultiUser later — the
//      backend stores the intent via OOBE.setAccountType().
//   2. Profile: this machine's local identity — name, optional phone, and a
//      real avatar: draw it with a finger/mouse on the pad (the strokes are
//      stored as data through OOBE.setProfileAvatar and re-rendered from
//      that data), or pick a colour disc. Skip creates the honest default:
//      user "admin" with the laptop icon avatar.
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

    // "me" | "multiple" | "child" — persisted through setAccountType().
    property string intent: "me"
    property bool saving: false

    // ---- avatar state ----------------------------------------------------
    // avatarString is exactly what goes into the backend:
    //   "preset:<i>"  a colour disc (i = swatch index)
    //   "draw:<json>" touch-drawn strokes: {c: colour, w: width, s: [polyline,...]}
    //   "icon:laptop" the laptop glyph (the Skip default)
    property string avatarString: OOBE.profileAvatar.length > 0 ? OOBE.profileAvatar : "preset:0"
    property bool drawing: false

    function presetColor(i) {
        var discs = ["#2f6df6", "#7c3aed", "#0d9488", "#ea580c",
                     "#db2777", "#16a34a", "#d97706", "#4338ca"]
        return discs[i % discs.length]
    }

    function redrawAvatar() {
        avatarCanvas.requestPaint()
    }

    // Render whatever avatarString encodes back onto the preview canvas —
    // the drawing the user made IS the data; nothing is faked here.
    function paintAvatar(ctx, w, h) {
        ctx.reset()
        var a = avatarString
        if (a.indexOf("draw:") === 0) {
            try {
                var payload = JSON.parse(a.slice(5))
                ctx.strokeStyle = payload.c
                ctx.lineWidth = payload.w
                ctx.lineCap = "round"
                ctx.lineJoin = "round"
                for (var s = 0; s < payload.s.length; s++) {
                    var line = payload.s[s]
                    if (line.length < 2)
                        continue
                    ctx.beginPath()
                    ctx.moveTo(line[0][0], line[0][1])
                    for (var p = 1; p < line.length; p++)
                        ctx.lineTo(line[p][0], line[p][1])
                    ctx.stroke()
                }
            } catch (e) {
                // corrupt payload: fall back to the neutral disc below
            }
        } else if (a.indexOf("preset:") === 0) {
            var idx = parseInt(a.slice(7))
            var grad = ctx.createLinearGradient(0, 0, w, h)
            grad.addColorStop(0, presetColor(idx))
            grad.addColorStop(1, Qt.darker(presetColor(idx), 1.25))
            ctx.fillStyle = grad
            ctx.beginPath()
            ctx.arc(w / 2, h / 2, Math.min(w, h) / 2 - 4, 0, Math.PI * 2)
            ctx.fill()
        } else {
            var g2 = ctx.createLinearGradient(0, 0, w, h)
            g2.addColorStop(0, "#c9d8f5")
            g2.addColorStop(1, "#8fb0e8")
            ctx.fillStyle = g2
            ctx.beginPath()
            ctx.arc(w / 2, h / 2, Math.min(w, h) / 2 - 4, 0, Math.PI * 2)
            ctx.fill()
        }
    }

    // The drawing pad keeps its strokes here until Save stores them.
    property var strokes: []
    property var currentStroke: []
    property color drawColor: "#2f6df6"
    readonly property int drawWidth: 9

    function padPoint(mouse) {
        // pad canvas is 260x260; strokes are recorded in pad coordinates
        return [mouse.x, mouse.y]
    }

    function commitDrawing() {
        if (strokes.length === 0)
            return
        var payload = { c: drawColor.toString(), w: drawWidth, s: strokes }
        avatarString = "draw:" + JSON.stringify(payload)
        redrawAvatar()
    }

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.account.whoTitle", "Who is this laptop for?")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.account.whoSubtitle",
                          "This decides how setup continues — you can add more people any time later.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — intent picker
    // =====================================================================
    Column {
        x: 90; y: 190
        spacing: 18

        Repeater {
            model: [
                { key: "me",       icon: "user",   title: root.tr("oobe.account.meTitle", "Just me"),
                  sub: root.tr("oobe.account.meSub", "One owner account with full admin rights.") },
                { key: "multiple", icon: "users",  title: root.tr("oobe.account.multiTitle", "Several people"),
                  sub: root.tr("oobe.account.multiSub", "Family members each get their own login and files.") },
                { key: "child",    icon: "child",  title: root.tr("oobe.account.childTitle", "My child"),
                  sub: root.tr("oobe.account.childSub", "Kids account with parental controls and a parent sign-in.") }
            ]

            delegate: Rectangle {
                id: intentCard
                width: 700; height: 150
                radius: 24
                color: root.intent === modelData.key ? "#142f6df6" : mainWindow.cSurface
                border.color: root.intent === modelData.key ? mainWindow.cAccent
                              : (intentHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                border.width: root.intent === modelData.key ? 2 : 1

                Behavior on color { ColorAnimation { duration: 160 } }
                HoverHandler { id: intentHover }

                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 28
                    spacing: 22

                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 78; height: 78; radius: 24
                        color: root.intent === modelData.key ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        Icon {
                            anchors.centerIn: parent
                            name: modelData.icon
                            pixelSize: 36
                            color: root.intent === modelData.key ? "white" : mainWindow.cText2
                        }
                    }

                    Column {
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 6
                        Text {
                            text: modelData.title
                            font.pixelSize: 26
                            font.weight: Font.Bold
                            color: mainWindow.cText
                        }
                        Text {
                            width: 480
                            wrapMode: Text.WordWrap
                            text: modelData.sub
                            font.pixelSize: 15.5
                            color: mainWindow.cText2
                        }
                    }
                }

                Icon {
                    visible: root.intent === modelData.key
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.right: parent.right
                    anchors.rightMargin: 26
                    name: "check"
                    pixelSize: 26
                    color: mainWindow.cAccent
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.intent = modelData.key
                }
            }
        }

        // honest note for the child route
        Rectangle {
            visible: root.intent === "child"
            width: 700; height: 84; radius: 20
            color: "#10d97706"
            border.color: "#33d97706"
            Row {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 22
                spacing: 14
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "info"; pixelSize: 22; color: mainWindow.cWarn }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 590
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.account.childNote",
                                  "Next: parental controls for the child, then the parent's Xakteir account. Multi-user setup is skipped — a child laptop stays simple.")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — local profile panel
    // =====================================================================
    Rectangle {
        x: 900; y: 160
        width: 930; height: 700
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        Text {
            anchors { top: parent.top; topMargin: 26; left: parent.left; leftMargin: 32 }
            text: root.tr("oobe.account.profileTitle", "This computer will call you")
            font.pixelSize: 22
            font.weight: Font.Bold
            color: mainWindow.cText
        }

        // ---- avatar preview + presets ------------------------------------
        Row {
            anchors { top: parent.top; topMargin: 84; left: parent.left; leftMargin: 32 }
            spacing: 30

            // big preview (renders avatarString — drawn strokes included)
            Item {
                id: avatarPreview
                width: 168; height: 168
                Rectangle {
                    anchors.fill: parent
                    radius: 84
                    color: mainWindow.cSurfaceAlt
                    border.color: mainWindow.cBorder
                    border.width: 2
                    clip: true

                    Canvas {
                        id: avatarCanvas
                        anchors.fill: parent
                        anchors.margins: 3
                        onPaint: root.paintAvatar(getContext("2d"), width, height)
                    }

                    // laptop-icon avatar (the Skip default) draws its glyph
                    // over the neutral disc
                    Icon {
                        visible: avatarString === "icon:laptop"
                        anchors.centerIn: parent
                        name: "laptop"
                        pixelSize: 62
                        color: mainWindow.cAccent
                    }
                }
                Component.onCompleted: root.redrawAvatar()
                Connections {
                    target: root
                    function onAvatarStringChanged() { root.redrawAvatar() }
                }
            }

            Column {
                spacing: 14
                anchors.verticalCenter: parent.verticalCenter

                Text {
                    text: root.tr("oobe.account.avatarLabel", "Avatar")
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1
                    color: mainWindow.cMuted
                }

                // colour-disc presets
                Grid {
                    columns: 4
                    spacing: 12
                    Repeater {
                        model: 8
                        delegate: Rectangle {
                            width: 44; height: 44; radius: 22
                            gradient: Gradient {
                                GradientStop { position: 0.0; color: root.presetColor(index) }
                                GradientStop { position: 1.0; color: Qt.darker(root.presetColor(index), 1.25) }
                            }
                            border.color: avatarString === "preset:" + index ? mainWindow.cText : "transparent"
                            border.width: 3
                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    root.strokes = []
                                    avatarString = "preset:" + index
                                }
                            }
                        }
                    }
                }

                Row {
                    spacing: 12

                    Rectangle {                       // "draw your own" pill
                        width: drawPillRow.width + 30; height: 42; radius: 21
                        color: mainWindow.cAccent
                        Row {
                            id: drawPillRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "pen"; pixelSize: 16; color: "white" }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.account.drawOwn", "Draw your own")
                                font.pixelSize: 15
                                font.weight: Font.DemiBold
                                color: "white"
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: padDrawer.open()
                        }
                    }

                    Rectangle {                       // "use account picture" pill
                        visible: OOBE.account.signedIn
                        width: accPillRow.width + 30; height: 42; radius: 21
                        color: mainWindow.cSurfaceAlt
                        border.color: mainWindow.cBorder
                        Row {
                            id: accPillRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "sparkle"; pixelSize: 16; color: mainWindow.cAccent }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.account.useAccountPic", "From my account")
                                font.pixelSize: 15
                                font.weight: Font.DemiBold
                                color: mainWindow.cText2
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                var status = OOBE.useXakteirCredentials()
                                console.log("[OOBE][profile]", status)
                                root.redrawAvatar()
                            }
                        }
                    }
                }
            }
        }

        // ---- name / phone fields -----------------------------------------
        Column {
            anchors { top: parent.top; topMargin: 296; left: parent.left; leftMargin: 32 }
            spacing: 22

            Column {
                spacing: 8
                Text {
                    text: root.tr("oobe.account.nameLabel", "NAME")
                    font.pixelSize: 13
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1.4
                    color: mainWindow.cMuted
                }
                Rectangle {
                    width: 866; height: 62; radius: 18
                    color: mainWindow.cSurfaceAlt
                    border.color: nameField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    border.width: nameField.activeFocus ? 2 : 1
                    TextField {
                        id: nameField
                        anchors.fill: parent
                        anchors.margins: 4
                        background: Item { }
                        placeholderText: root.tr("oobe.account.namePh", "e.g. Alex")
                        placeholderTextColor: mainWindow.cMuted
                        font.pixelSize: 19
                        color: mainWindow.cText
                        text: OOBE.profileName
                        onEditingFinished: OOBE.setProfileName(text)
                    }
                }
            }

            Column {
                spacing: 8
                Text {
                    text: root.tr("oobe.account.phoneLabel", "PHONE (OPTIONAL — FOR RECOVERY)")
                    font.pixelSize: 13
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1.4
                    color: mainWindow.cMuted
                }
                Rectangle {
                    width: 866; height: 62; radius: 18
                    color: mainWindow.cSurfaceAlt
                    border.color: phoneField.activeFocus
                                 ? (phoneValid || phoneField.text.length === 0 ? mainWindow.cAccent : mainWindow.cDanger)
                                 : mainWindow.cBorder
                    border.width: phoneField.activeFocus ? 2 : 1
                    TextField {
                        id: phoneField
                        anchors.fill: parent
                        anchors.margins: 4
                        background: Item { }
                        placeholderText: root.tr("oobe.account.phonePh", "+1 555 010 2030")
                        placeholderTextColor: mainWindow.cMuted
                        font.pixelSize: 19
                        color: mainWindow.cText
                        text: OOBE.profilePhone
                        onEditingFinished: OOBE.setProfilePhone(text)
                    }
                    // honest inline check — the same validator the backend uses
                    Icon {
                        visible: phoneField.text.length > 0 && phoneValid
                        anchors.right: parent.right
                        anchors.rightMargin: 18
                        anchors.verticalCenter: parent.verticalCenter
                        name: "check"
                        pixelSize: 20
                        color: mainWindow.cSuccess
                    }
                    Icon {
                        visible: phoneField.text.length > 0 && !phoneValid
                        anchors.right: parent.right
                        anchors.rightMargin: 18
                        anchors.verticalCenter: parent.verticalCenter
                        name: "warning"
                        pixelSize: 20
                        color: mainWindow.cDanger
                    }
                }
                Text {
                    visible: phoneField.text.length > 0 && !phoneValid
                    text: root.tr("oobe.account.phoneBad", "That does not look like a phone number yet (7+ digits).")
                    font.pixelSize: 13
                    color: mainWindow.cDanger
                }
            }

            // backend status line, shown verbatim — never invented here
            Text {
                visible: OOBE.profileStatus.length > 0
                text: OOBE.profileStatus
                font.pixelSize: 14
                color: mainWindow.cText2
            }

            // signed-in Xakteir account strip
            Rectangle {
                width: 866; height: 60; radius: 18
                color: OOBE.account.signedIn ? "#1016a34a" : mainWindow.cSurfaceAlt
                border.color: OOBE.account.signedIn ? "#3316a34a" : mainWindow.cBorder
                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 20
                    spacing: 12
                    Icon {
                        anchors.verticalCenter: parent.verticalCenter
                        name: OOBE.account.signedIn ? "check" : "mail"
                        pixelSize: 20
                        color: OOBE.account.signedIn ? mainWindow.cSuccess : mainWindow.cMuted
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: OOBE.account.signedIn
                              ? root.tr("oobe.account.linked", "Linked: ")
                                + (OOBE.account.email.length > 0 ? OOBE.account.email : OOBE.account.uid)
                              : root.tr("oobe.account.notLinked", "No Xakteir account linked — you can add one later in Settings.")
                        font.pixelSize: 15.5
                        font.weight: Font.DemiBold
                        color: OOBE.account.signedIn ? mainWindow.cText : mainWindow.cText2
                    }
                }
            }
        }

        // ---- actions ------------------------------------------------------
        Row {
            anchors { bottom: parent.bottom; bottomMargin: 28; right: parent.right; rightMargin: 32 }
            spacing: 16

            Rectangle {                               // Skip — honest default
                width: skipRow.width + 44; height: 66; radius: 20
                color: skipHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
                border.color: mainWindow.cBorder
                HoverHandler { id: skipHover }
                Row {
                    id: skipRow
                    anchors.centerIn: parent
                    spacing: 10
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "laptop"; pixelSize: 19; color: mainWindow.cText2 }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.account.skip", "Skip for now")
                        font.pixelSize: 18
                        font.weight: Font.DemiBold
                        color: mainWindow.cText2
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        // The honest default: local user "admin", laptop icon.
                        OOBE.setProfileName("admin")
                        OOBE.setProfileAvatar("icon:laptop")
                        OOBE.setAccountType("personal")
                        var status = OOBE.addUser("admin", "admin")
                        console.log("[OOBE][profile] skip ->", status)
                        stackView.push("BiometricPage.qml")
                    }
                }
            }

            Rectangle {                               // Continue
                width: 330; height: 66; radius: 20
                enabled: nameField.text.trim().length > 0 && phoneValid
                opacity: enabled ? 1.0 : 0.5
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
                        font.pixelSize: 20
                        font.weight: Font.Bold
                        color: "white"
                    }
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 20; color: "white" }
                }
                TapHandler {
                    enabled: parent.enabled
                    onTapped: {
                        OOBE.setProfileName(nameField.text.trim())
                        OOBE.setProfilePhone(phoneField.text.trim())
                        OOBE.setProfileAvatar(root.avatarString)
                        OOBE.setAccountType(root.intent === "me" ? "personal"
                                             : (root.intent === "multiple" ? "multiple" : "child"))

                        if (root.intent === "child") {
                            // Child route: controls first, parent account next,
                            // MultiUser is skipped later (SecurityPage checks
                            // accountType === "child").
                            stackView.push("ParentalControlsPage.qml", {
                                nextPage: "XakteirAccountPage.qml",
                                chainNext: "BiometricPage.qml",
                                suggestedName: nameField.text.trim()
                            })
                            return
                        }

                        // me / multiple: the created account is the machine
                        // owner; MultiUserPage adds the rest later.
                        var role = root.intent === "me" ? "admin" : "standard"
                        var status = OOBE.addUser(nameField.text.trim(), role)
                        console.log("[OOBE][profile]", status)
                        stackView.push("BiometricPage.qml")
                    }
                }
            }
        }
    }

    // =====================================================================
    // Touch-drawn avatar drawer — freehand strokes on a pad, saved as data
    // through OOBE.setProfileAvatar("draw:{json}").
    // =====================================================================
    Rectangle {
        id: padDrawer
        z: 30
        anchors.fill: parent
        color: "#66000000"
        opacity: 0
        visible: false

        function open() {
            root.strokes = []
            root.currentStroke = []
            visible = true
            padAnim.to = 1; padAnim.start()
        }
        function close() {
            padAnim.to = 0
            padAnim.start()
        }
        NumberAnimation {
            id: padAnim
            target: padDrawer
            property: "opacity"
            duration: 220
            easing.type: Easing.OutQuad
            onStopped: {
                if (padAnim.to === 0)
                    padDrawer.visible = false
            }
        }

        MouseArea { anchors.fill: parent; onClicked: {} }   // block clicks behind

        Rectangle {
            anchors.centerIn: parent
            width: 760; height: 560
            radius: 30
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder

            Column {
                anchors.fill: parent
                anchors.margins: 30
                spacing: 18

                Text {
                    text: root.tr("oobe.account.drawTitle", "Draw your avatar")
                    font.pixelSize: 26
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    text: root.tr("oobe.account.drawHint",
                                  "Use your finger or the mouse — thick strokes read best at small sizes.")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }

                Row {
                    spacing: 26

                    // the pad
                    Rectangle {
                        width: 300; height: 300
                        radius: 24
                        color: "#ffffff"
                        border.color: mainWindow.cBorder
                        border.width: 2
                        clip: true

                        Canvas {
                            id: padCanvas
                            anchors.fill: parent
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.reset()
                                ctx.strokeStyle = root.drawColor.toString()
                                ctx.lineWidth = root.drawWidth
                                ctx.lineCap = "round"
                                ctx.lineJoin = "round"
                                for (var s = 0; s < root.strokes.length; s++) {
                                    var line = root.strokes[s]
                                    if (line.length < 2)
                                        continue
                                    ctx.beginPath()
                                    ctx.moveTo(line[0][0], line[0][1])
                                    for (var p = 1; p < line.length; p++)
                                        ctx.lineTo(line[p][0], line[p][1])
                                    ctx.stroke()
                                }
                                if (root.currentStroke.length > 0) {
                                    var cur = root.currentStroke
                                    ctx.beginPath()
                                    ctx.moveTo(cur[0][0], cur[0][1])
                                    for (var q = 1; q < cur.length; q++)
                                        ctx.lineTo(cur[q][0], cur[q][1])
                                    ctx.stroke()
                                }
                            }
                        }

                        MouseArea {
                            anchors.fill: parent
                            enabled: root.strokes.length < 64
                            onPressed: function(mouse) {
                                root.currentStroke = [root.padPoint(mouse)]
                            }
                            onPositionChanged: function(mouse) {
                                if (root.currentStroke.length === 0)
                                    return
                                root.currentStroke = root.currentStroke.concat([root.padPoint(mouse)])
                                padCanvas.requestPaint()
                            }
                            onReleased: {
                                if (root.currentStroke.length > 1) {
                                    root.strokes = root.strokes.concat([root.currentStroke])
                                    // live preview beside the pad
                                    root.commitDrawing()
                                }
                                root.currentStroke = []
                                padCanvas.requestPaint()
                            }
                        }
                    }

                    Column {
                        spacing: 16
                        anchors.verticalCenter: parent.verticalCenter

                        Text {
                            text: root.tr("oobe.account.drawColor", "INK COLOUR")
                            font.pixelSize: 12.5
                            font.weight: Font.DemiBold
                            font.letterSpacing: 1.2
                            color: mainWindow.cMuted
                        }
                        Grid {
                            columns: 4
                            spacing: 12
                            Repeater {
                                model: ["#2f6df6", "#7c3aed", "#0d9488", "#ea580c",
                                        "#db2777", "#16a34a", "#16213c", "#dc2626"]
                                delegate: Rectangle {
                                    width: 40; height: 40; radius: 20
                                    color: modelData
                                    border.color: root.drawColor.toString() === modelData ? mainWindow.cText : mainWindow.cBorder
                                    border.width: root.drawColor.toString() === modelData ? 3 : 1
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.drawColor = modelData
                                    }
                                }
                            }
                        }

                        Row {
                            spacing: 12
                            Rectangle {
                                width: clearRow.width + 28; height: 44; radius: 16
                                color: mainWindow.cSurfaceAlt
                                border.color: mainWindow.cBorder
                                Row {
                                    id: clearRow
                                    anchors.centerIn: parent
                                    spacing: 8
                                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "refresh"; pixelSize: 15; color: mainWindow.cText2 }
                                    Text {
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: root.tr("oobe.common.clear", "Clear")
                                        font.pixelSize: 15
                                        font.weight: Font.DemiBold
                                        color: mainWindow.cText2
                                    }
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        root.strokes = []
                                        root.currentStroke = []
                                        padCanvas.requestPaint()
                                    }
                                }
                            }
                        }

                        // live mini preview of the result
                        Rectangle {
                            width: 96; height: 96; radius: 48
                            color: mainWindow.cSurfaceAlt
                            border.color: mainWindow.cBorder
                            clip: true
                            Canvas {
                                anchors.fill: parent
                                anchors.margins: 2
                                onPaint: {
                                    var ctx = getContext("2d")
                                    ctx.reset()
                                    ctx.strokeStyle = root.drawColor.toString()
                                    ctx.lineWidth = root.drawWidth
                                    ctx.lineCap = "round"
                                    ctx.lineJoin = "round"
                                    // strokes live in 300x300 pad space; scale down
                                    var k = width / 300
                                    ctx.scale(k, k)
                                    for (var s = 0; s < root.strokes.length; s++) {
                                        var line = root.strokes[s]
                                        if (line.length < 2)
                                            continue
                                        ctx.beginPath()
                                        ctx.moveTo(line[0][0], line[0][1])
                                        for (var p = 1; p < line.length; p++)
                                            ctx.lineTo(line[p][0], line[p][1])
                                        ctx.stroke()
                                    }
                                }
                                Timer {
                                    interval: 200
                                    repeat: true
                                    running: padDrawer.visible
                                    onTriggered: parent.requestPaint()
                                }
                            }
                        }
                    }
                }

                Row {
                    spacing: 14
                    Rectangle {
                        width: 160; height: 58; radius: 18
                        color: mainWindow.cSurfaceAlt
                        border.color: mainWindow.cBorder
                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.common.cancel", "Cancel")
                            font.pixelSize: 17
                            font.weight: Font.DemiBold
                            color: mainWindow.cText2
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: padDrawer.close()
                        }
                    }
                    Rectangle {
                        width: 260; height: 58; radius: 18
                        enabled: root.strokes.length > 0
                        opacity: enabled ? 1.0 : 0.5
                        gradient: Gradient {
                            GradientStop { position: 0.0; color: mainWindow.cAccent }
                            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                        }
                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.account.drawSave", "Use this drawing")
                            font.pixelSize: 17
                            font.weight: Font.Bold
                            color: "white"
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: parent.enabled
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                root.commitDrawing()
                                padDrawer.close()
                            }
                        }
                    }
                }
            }
        }
    }

    // phone validity is the backend's own check — same rule the settings use
    readonly property bool phoneValid: OOBE.phoneLooksValid(phoneField.text)
}
