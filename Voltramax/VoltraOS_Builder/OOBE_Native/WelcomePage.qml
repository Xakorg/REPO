import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 1 — Welcome
//
// The greeting screen of the whole OS. The nine letters of VOLTRAMAX drop in
// one by one in their own bright colour, the subtitle fades in behind them,
// and vector illustrations drift in around the edges — laptop, Xak AI chip,
// wifi, chat, shield, folder — all drawn in QML so they scale crisply at any
// resolution. The Begin button lands last, big and gradient-lit.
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

    // =====================================================================
    // Title letters — one Text per glyph, each its own bright colour,
    // bouncing in with an overshoot easing, staggered left to right.
    // =====================================================================
    readonly property var letterColors: ["#2f6df6", "#7c3aed", "#0d9488", "#ea580c",
                                         "#db2777", "#16a34a", "#d97706", "#4338ca", "#dc2626"]

    Row {
        id: titleRow
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        anchors.topMargin: 118
        spacing: 10

        Repeater {
            model: ["V", "O", "L", "T", "R", "A", "M", "A", "X"]

            Item {
                id: letterBox
                width: letter.implicitWidth + 12
                height: 170
                scale: 0.15
                opacity: 0

                Text {
                    id: letter
                    anchors.centerIn: parent
                    text: modelData
                    font.family: "Syne"
                    font.pixelSize: 148
                    font.weight: Font.Black
                    font.letterSpacing: 6
                    color: root.letterColors[index]
                }

                Component.onCompleted: letterInAnim.start()

                SequentialAnimation {
                    id: letterInAnim
                    PauseAnimation { duration: 260 + index * 95 }
                    ParallelAnimation {
                        NumberAnimation {
                            target: letterBox; property: "scale"
                            from: 0.15; to: 1.08; duration: 380
                            easing.type: Easing.OutBack
                        }
                        NumberAnimation {
                            target: letterBox; property: "y"
                            from: -90; to: 0; duration: 460
                            easing.type: Easing.OutCubic
                        }
                        NumberAnimation {
                            target: letterBox; property: "opacity"
                            from: 0; to: 1; duration: 240
                            easing.type: Easing.OutQuad
                        }
                    }
                    // settle the overshoot
                    NumberAnimation {
                        target: letterBox; property: "scale"
                        to: 1.0; duration: 160; easing.type: Easing.OutQuad
                    }
                }

                // idle bob once landed — each letter on its own phase
                SequentialAnimation {
                    loops: Animation.Infinite
                    running: letterBox.opacity > 0.99
                    PauseAnimation { duration: index * 240 }
                    NumberAnimation {
                        target: letterBox; property: "y"
                        to: -7; duration: 1900; easing.type: Easing.InOutSine
                    }
                    NumberAnimation {
                        target: letterBox; property: "y"
                        to: 0; duration: 1900; easing.type: Easing.InOutSine
                    }
                }
            }
        }
    }

    // =====================================================================
    // Subtitle + steps pill — fade in after the letters have landed.
    // =====================================================================
    Column {
        id: introColumn
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: titleRow.bottom
        anchors.topMargin: 26
        spacing: 22
        opacity: 0

        SequentialAnimation on opacity {
            PauseAnimation { duration: 1350 }
            NumberAnimation { to: 1; duration: 700; easing.type: Easing.OutQuad }
        }

        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: root.tr("oobe.welcome.subtitle", "The operating system that sets itself up with you.")
            font.pixelSize: 30
            font.weight: Font.Medium
            color: mainWindow.cText2
        }

        // Steps pill
        Rectangle {
            anchors.horizontalCenter: parent.horizontalCenter
            width: stepsRow.width + 64
            height: 52
            radius: 26
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder
            border.width: 1
            Row {
                id: stepsRow
                anchors.centerIn: parent
                spacing: 14
                Repeater {
                    model: [
                        { t: root.tr("oobe.welcome.step1", "Language"), icon: "globe" },
                        { t: root.tr("oobe.welcome.step2", "Network"), icon: "wifi" },
                        { t: root.tr("oobe.welcome.step3", "Account"), icon: "user" },
                        { t: root.tr("oobe.welcome.step4", "Security"), icon: "shield" },
                        { t: root.tr("oobe.welcome.step5", "You're in"), icon: "sparkle" }
                    ]
                    delegate: Row {
                        spacing: 8
                        Icon { anchors.verticalCenter: parent.verticalCenter; name: modelData.icon; pixelSize: 17; color: mainWindow.cAccent }
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: modelData.t
                            font.pixelSize: 16
                            font.weight: Font.DemiBold
                            color: mainWindow.cText2
                        }
                        Text {
                            visible: index < 4
                            anchors.verticalCenter: parent.verticalCenter
                            text: "·"
                            font.pixelSize: 16
                            color: mainWindow.cMuted
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // Edge illustrations — real vector art drawn in QML, drifting in as the
    // letters bounce, then floating gently forever.
    // =====================================================================

    // ---- Folder (top left) -------------------------------------------------
    Item {
        id: folderArt
        x: 40; y: 196          // starts pushed right; entrance slides it home
        width: 190; height: 150
        opacity: 0
        Component.onCompleted: folderIn.start()

        SequentialAnimation {
            id: folderIn
            PauseAnimation { duration: 620 }
            ParallelAnimation {
                NumberAnimation { target: folderArt; property: "x"; to: 168; duration: 620; easing.type: Easing.OutCubic }
                NumberAnimation { target: folderArt; property: "opacity"; to: 1; duration: 520; easing.type: Easing.OutQuad }
            }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: folderArt.opacity > 0.99
            NumberAnimation { target: folderArt; property: "y"; to: 180; duration: 2600; easing.type: Easing.InOutSine }
            NumberAnimation { target: folderArt; property: "y"; to: 196; duration: 2600; easing.type: Easing.InOutSine }
        }

        Rectangle {                       // back plate
            x: 0; y: 26; width: 190; height: 124; radius: 18
            color: "#8fb0e8"
        }
        Rectangle {                       // tab
            x: 14; y: 10; width: 84; height: 34; radius: 12
            color: "#a8c1ee"
        }
        Rectangle {                       // front plate
            x: 8; y: 44; width: 174; height: 106; radius: 16
            color: "#c9d8f5"
            border.color: "#b3c8ef"
            border.width: 2
        }
        Text {
            anchors.centerIn: parent
            anchors.verticalCenterOffset: 18
            text: "✦"
            font.pixelSize: 30
            color: "#5f86d4"
        }
    }

    // ---- Wifi arcs (top right) --------------------------------------------
    Item {
        id: wifiArt
        x: 1600; y: 170
        width: 170; height: 150
        opacity: 0
        Component.onCompleted: wifiIn.start()

        SequentialAnimation {
            id: wifiIn
            PauseAnimation { duration: 760 }
            NumberAnimation { target: wifiArt; property: "opacity"; to: 1; duration: 560; easing.type: Easing.OutQuad }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: wifiArt.opacity > 0.99
            NumberAnimation { target: wifiArt; property: "y"; to: 156; duration: 2900; easing.type: Easing.InOutSine }
            NumberAnimation { target: wifiArt; property: "y"; to: 170; duration: 2900; easing.type: Easing.InOutSine }
        }

        Canvas {
            id: wifiCanvas
            anchors.fill: parent
            onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                ctx.lineWidth = 11
                ctx.lineCap = "round"
                var cx = width / 2, cy = height - 24
                var radii = [34, 64, 94]
                for (var i = 0; i < radii.length; i++) {
                    ctx.strokeStyle = ["#2f6df6", "#6f8df0", "#a8c1ee"][i]
                    ctx.beginPath()
                    ctx.arc(cx, cy, radii[i], Math.PI * 1.18, Math.PI * 1.82)
                    ctx.stroke()
                }
                ctx.fillStyle = "#2f6df6"
                ctx.beginPath()
                ctx.arc(cx, cy, 11, 0, Math.PI * 2)
                ctx.fill()
            }
            Component.onCompleted: requestPaint()
        }
    }

    // ---- Laptop (left centre) ---------------------------------------------
    Item {
        id: laptopArt
        x: 120; y: 470
        width: 430; height: 320
        opacity: 0
        Component.onCompleted: laptopIn.start()

        SequentialAnimation {
            id: laptopIn
            PauseAnimation { duration: 540 }
            ParallelAnimation {
                NumberAnimation { target: laptopArt; property: "x"; from: -220; to: 120; duration: 720; easing.type: Easing.OutCubic }
                NumberAnimation { target: laptopArt; property: "opacity"; to: 1; duration: 560; easing.type: Easing.OutQuad }
            }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: laptopArt.opacity > 0.99
            NumberAnimation { target: laptopArt; property: "y"; to: 452; duration: 3200; easing.type: Easing.InOutSine }
            NumberAnimation { target: laptopArt; property: "y"; to: 470; duration: 3200; easing.type: Easing.InOutSine }
        }

        // screen body
        Rectangle {
            x: 30; y: 0; width: 370; height: 244; radius: 22
            color: "#22304f"
        }
        Rectangle {                       // the display itself
            x: 46; y: 16; width: 338; height: 212; radius: 12
            gradient: Gradient {
                GradientStop { position: 0.0; color: "#eaf0ff" }
                GradientStop { position: 1.0; color: "#d7e3fb" }
            }
        }
        // mini UI on the screen: bolt chip + window lines
        Rectangle {
            x: 70; y: 44; width: 74; height: 74; radius: 18
            color: mainWindow.cAccent
            Icon { anchors.centerIn: parent; name: "bolt"; pixelSize: 38; color: "white" }
        }
        Column {
            x: 168; y: 48
            spacing: 14
            Rectangle { width: 176; height: 13; radius: 7; color: "#b7c8e8" }
            Rectangle { width: 140; height: 13; radius: 7; color: "#c9d8f1" }
            Rectangle { width: 160; height: 13; radius: 7; color: "#c9d8f1" }
            Rectangle { width: 96;  height: 13; radius: 7; color: "#8fb0e8" }
        }
        Rectangle {                       // taskbar strip
            x: 46; y: 196; width: 338; height: 32
            color: "#00000000"
            Rectangle { x: 14; y: 8; width: 16; height: 16; radius: 5; color: "#2f6df6" }
            Rectangle { x: 40; y: 8; width: 16; height: 16; radius: 5; color: "#7c3aed" }
            Rectangle { x: 66; y: 8; width: 16; height: 16; radius: 5; color: "#16a34a" }
        }
        // base / keyboard deck
        Rectangle {
            x: 0; y: 244; width: 430; height: 26; radius: 13
            color: "#33436b"
        }
        Rectangle {
            x: 178; y: 252; width: 74; height: 8; radius: 4
            color: "#22304f"
        }
    }

    // ---- Xak AI chip (right centre) ---------------------------------------
    Item {
        id: chipArt
        x: 1520; y: 420
        width: 330; height: 360
        opacity: 0
        Component.onCompleted: chipIn.start()

        SequentialAnimation {
            id: chipIn
            PauseAnimation { duration: 680 }
            ParallelAnimation {
                NumberAnimation { target: chipArt; property: "x"; from: 1780; to: 1520; duration: 720; easing.type: Easing.OutCubic }
                NumberAnimation { target: chipArt; property: "opacity"; to: 1; duration: 560; easing.type: Easing.OutQuad }
            }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: chipArt.opacity > 0.99
            NumberAnimation { target: chipArt; property: "y"; to: 402; duration: 3400; easing.type: Easing.InOutSine }
            NumberAnimation { target: chipArt; property: "y"; to: 420; duration: 3400; easing.type: Easing.InOutSine }
        }

        // pins on all four sides
        Repeater {
            model: 6
            Rectangle { x: 24 + index * 54; y: 0;   width: 22; height: 26; radius: 6; color: "#a8b8dc" }
        }
        Repeater {
            model: 6
            Rectangle { x: 24 + index * 54; y: 334; width: 22; height: 26; radius: 6; color: "#a8b8dc" }
        }
        Repeater {
            model: 5
            Rectangle { x: 0;  y: 34 + index * 60; width: 26; height: 22; radius: 6; color: "#a8b8dc" }
        }
        Repeater {
            model: 5
            Rectangle { x: 304; y: 34 + index * 60; width: 26; height: 22; radius: 6; color: "#a8b8dc" }
        }

        // die
        Rectangle {
            x: 26; y: 26; width: 278; height: 278; radius: 34
            color: mainWindow.cSurface
            border.color: "#cfdaf0"
            border.width: 3
        }

        // node network inside the die
        Canvas {
            id: neuralCanvas
            x: 52; y: 52; width: 226; height: 226
            onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                var nodes = [
                    { x: 40,  y: 60 }, { x: 40,  y: 166 },
                    { x: 113, y: 40 }, { x: 113, y: 113 }, { x: 113, y: 190 },
                    { x: 186, y: 70 }, { x: 186, y: 158 }
                ]
                var edges = [[0,2],[0,3],[1,3],[1,4],[2,5],[3,5],[3,6],[4,6],[5,6],[2,3],[3,4]]
                ctx.lineWidth = 3
                ctx.strokeStyle = "#b7c8e8"
                for (var e = 0; e < edges.length; e++) {
                    var a = nodes[edges[e][0]], b = nodes[edges[e][1]]
                    ctx.beginPath()
                    ctx.moveTo(a.x, a.y)
                    ctx.lineTo(b.x, b.y)
                    ctx.stroke()
                }
                for (var n = 0; n < nodes.length; n++) {
                    ctx.fillStyle = (n === 3) ? "#2f6df6" : "#7c3aed"
                    ctx.beginPath()
                    ctx.arc(nodes[n].x, nodes[n].y, (n === 3) ? 13 : 9, 0, Math.PI * 2)
                    ctx.fill()
                }
            }
            Component.onCompleted: requestPaint()
        }

        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.bottom: parent.bottom
            anchors.bottomMargin: -6
            text: "Xak AI"
            font.pixelSize: 22
            font.weight: Font.Bold
            color: mainWindow.cText2
        }
    }

    // ---- Chat bubbles (bottom left) ---------------------------------------
    Item {
        id: chatArt
        x: 200; y: 830
        width: 250; height: 150
        opacity: 0
        Component.onCompleted: chatIn.start()

        SequentialAnimation {
            id: chatIn
            PauseAnimation { duration: 900 }
            NumberAnimation { target: chatArt; property: "opacity"; to: 1; duration: 620; easing.type: Easing.OutQuad }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: chatArt.opacity > 0.99
            NumberAnimation { target: chatArt; property: "y"; to: 816; duration: 2800; easing.type: Easing.InOutSine }
            NumberAnimation { target: chatArt; property: "y"; to: 830; duration: 2800; easing.type: Easing.InOutSine }
        }

        Rectangle {                       // incoming bubble
            x: 0; y: 0; width: 168; height: 74; radius: 22
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder
            border.width: 2
            Row {
                anchors.centerIn: parent
                spacing: 10
                Repeater {
                    model: 3
                    Rectangle {
                        width: 13; height: 13; radius: 7
                        color: "#a8b8dc"
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 240 }
                            NumberAnimation { to: 0.3; duration: 420 }
                            NumberAnimation { to: 1.0; duration: 420 }
                        }
                    }
                }
            }
        }
        Rectangle {                       // outgoing bubble
            x: 66; y: 76; width: 184; height: 66; radius: 22
            color: mainWindow.cAccent
            Text {
                anchors.centerIn: parent
                text: root.tr("oobe.welcome.chatHi", "Hi, I'm Xak.")
                font.pixelSize: 18
                font.weight: Font.DemiBold
                color: "white"
            }
        }
    }

    // ---- Shield (bottom right) --------------------------------------------
    Item {
        id: shieldArt
        x: 1618; y: 810
        width: 170; height: 190
        opacity: 0
        Component.onCompleted: shieldIn.start()

        SequentialAnimation {
            id: shieldIn
            PauseAnimation { duration: 1000 }
            ParallelAnimation {
                NumberAnimation { target: shieldArt; property: "y"; from: 990; to: 810; duration: 640; easing.type: Easing.OutCubic }
                NumberAnimation { target: shieldArt; property: "opacity"; to: 1; duration: 520; easing.type: Easing.OutQuad }
            }
        }

        SequentialAnimation {
            loops: Animation.Infinite
            running: shieldArt.opacity > 0.99
            NumberAnimation { target: shieldArt; property: "y"; to: 796; duration: 3100; easing.type: Easing.InOutSine }
            NumberAnimation { target: shieldArt; property: "y"; to: 810; duration: 3100; easing.type: Easing.InOutSine }
        }

        Canvas {
            anchors.fill: parent
            onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                var w = width, h = height
                // shield silhouette
                ctx.beginPath()
                ctx.moveTo(w * 0.5, 8)
                ctx.lineTo(w - 16, 40)
                ctx.lineTo(w - 16, h * 0.52)
                ctx.quadraticCurveTo(w - 16, h - 44, w * 0.5, h - 10)
                ctx.quadraticCurveTo(16, h - 44, 16, h * 0.52)
                ctx.lineTo(16, 40)
                ctx.closePath()
                ctx.fillStyle = "#16a34a"
                ctx.fill()
                ctx.strokeStyle = "#0f7a35"
                ctx.lineWidth = 4
                ctx.stroke()
                // check mark
                ctx.beginPath()
                ctx.moveTo(w * 0.3, h * 0.5)
                ctx.lineTo(w * 0.45, h * 0.64)
                ctx.lineTo(w * 0.72, h * 0.36)
                ctx.strokeStyle = "white"
                ctx.lineWidth = 12
                ctx.lineCap = "round"
                ctx.lineJoin = "round"
                ctx.stroke()
            }
            Component.onCompleted: requestPaint()
        }
    }

    // ---- Scattered sparkles -----------------------------------------------
    Repeater {
        model: [
            { x: 480,  y: 210, s: 26, c: "#7c3aed", d: 500 },
            { x: 700,  y: 120, s: 18, c: "#2f6df6", d: 700 },
            { x: 1180, y: 150, s: 22, c: "#db2777", d: 900 },
            { x: 1420, y: 260, s: 17, c: "#16a34a", d: 1100 },
            { x: 330,  y: 660, s: 19, c: "#ea580c", d: 1300 },
            { x: 990,  y: 700, s: 15, c: "#7c3aed", d: 600 },
            { x: 1500, y: 820, s: 20, c: "#2f6df6", d: 800 },
            { x: 640,  y: 940, s: 17, c: "#0d9488", d: 1000 },
            { x: 1300, y: 950, s: 21, c: "#d97706", d: 1200 },
            { x: 120,  y: 380, s: 16, c: "#db2777", d: 1400 }
        ]
        delegate: Text {
            x: modelData.x; y: modelData.y
            text: "✦"
            font.pixelSize: modelData.s
            color: modelData.c
            opacity: 0.25
            SequentialAnimation on opacity {
                loops: Animation.Infinite
                PauseAnimation { duration: modelData.d }
                NumberAnimation { to: 0.95; duration: 900; easing.type: Easing.InOutSine }
                NumberAnimation { to: 0.25; duration: 900; easing.type: Easing.InOutSine }
            }
        }
    }

    // =====================================================================
    // Begin button — lands last, big, gradient, with a soft shadow.
    // =====================================================================
    Item {
        id: beginBtn
        anchors.horizontalCenter: parent.horizontalCenter
        y: 856
        width: 540
        height: 104
        scale: 0.8
        opacity: 0

        Component.onCompleted: beginIn.start()

        SequentialAnimation {
            id: beginIn
            PauseAnimation { duration: 1620 }
            ParallelAnimation {
                NumberAnimation { target: beginBtn; property: "scale"; from: 0.8; to: 1.05; duration: 420; easing.type: Easing.OutBack }
                NumberAnimation { target: beginBtn; property: "opacity"; to: 1; duration: 320; easing.type: Easing.OutQuad }
            }
            NumberAnimation { target: beginBtn; property: "scale"; to: 1.0; duration: 180; easing.type: Easing.OutQuad }
        }

        Behavior on scale { enabled: beginBtn.opacity > 0.99; NumberAnimation { duration: 160; easing.type: Easing.OutQuad } }

        // shadow (inherits the parent Item's scale automatically)
        Rectangle {
            x: 8; y: 12; width: parent.width; height: parent.height; radius: 30
            color: "#26000000"
        }

        Rectangle {
            id: beginBody
            anchors.fill: parent
            radius: 30
            gradient: Gradient {
                GradientStop { position: 0.0; color: mainWindow.cAccent }
                GradientStop { position: 1.0; color: mainWindow.cAccent2 }
            }

            Row {
                anchors.centerIn: parent
                spacing: 16
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.welcome.begin", "Begin setup")
                    font.pixelSize: 30
                    font.weight: Font.Bold
                    color: "white"
                }
                Icon {
                    anchors.verticalCenter: parent.verticalCenter
                    name: "arrow-right"
                    pixelSize: 28
                    color: "white"
                }
            }

            HoverHandler {
                id: beginHover
                onHoveredChanged: {
                    if (beginBtn.opacity > 0.99)
                        beginBtn.scale = beginHover.hovered ? 1.04 : 1.0
                }
            }
            TapHandler {
                onTapped: stackView.push("LanguagePage.qml")
                onPressedChanged: beginBtn.scale = pressed ? 0.96
                                                           : (beginHover.hovered ? 1.04 : 1.0)
            }
        }
    }

    // =====================================================================
    // Footnote
    // =====================================================================
    Text {
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 34
        text: root.tr("oobe.welcome.footnote", "VoltraOS 1.0 — you can change any of this later in Settings.")
        font.pixelSize: 15
        color: mainWindow.cMuted
        opacity: 0
        SequentialAnimation on opacity {
            PauseAnimation { duration: 1900 }
            NumberAnimation { to: 1; duration: 600; easing.type: Easing.OutQuad }
        }
    }

    // =====================================================================
    // Keyboard: Keys.* only fires while this Item holds active focus, which
    // the window hands around freely — the window-scoped Shortcuts fire
    // regardless, so Enter cannot go dead again.
    // =====================================================================
    Keys.onReturnPressed: stackView.push("LanguagePage.qml")
    Keys.onEnterPressed: stackView.push("LanguagePage.qml")
    focus: true
    Component.onCompleted: forceActiveFocus()
    Shortcut { sequence: "Return"; onActivated: stackView.push("LanguagePage.qml") }
    Shortcut { sequence: "Enter"; onActivated: stackView.push("LanguagePage.qml") }
}
