import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 9 — Theme
//
// Two full-size previews side by side: the light look (the same daylight
// palette the OOBE itself runs in) and the dark look. Picking one updates
// mainWindow.darkMode live — the whole window repaints around you — and
// persists through OOBE.setAppearance() so the desktop session boots into
// the same choice. Light is the default first impression.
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

    property string choice: OOBE.appearance   // "light" | "dark"

    function pick(mode) {
        choice = mode
        mainWindow.darkMode = (mode === "dark")
        OOBE.setAppearance(mode)
    }

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 70
        spacing: 8
        Text {
            text: root.tr("oobe.theme.title", "Pick your look")
            font.family: "Syne"
            font.pixelSize: 52
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.theme.subtitle",
                          "Light is easy on the eyes in daylight; dark saves power on OLED at night. Switch any time in Settings.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // The pair — one reusable preview card, instantiated twice
    // =====================================================================
    Row {
        anchors.horizontalCenter: parent.horizontalCenter
        y: 230
        spacing: 60

        Repeater {
            model: [
                { mode: "light", title: root.tr("oobe.theme.light", "Light"),
                  sub: root.tr("oobe.theme.lightSub", "Bright surfaces, soft shadows") },
                { mode: "dark",  title: root.tr("oobe.theme.dark", "Dark"),
                  sub: root.tr("oobe.theme.darkSub", "Deep contrast, calm at night") }
            ]

            delegate: Rectangle {
                id: card
                property bool isDark: modelData.mode === "dark"
                property bool selected: root.choice === modelData.mode
                width: 700; height: 620
                radius: 30
                color: mainWindow.cSurface
                border.color: selected ? mainWindow.cAccent : mainWindow.cBorder
                border.width: selected ? 3 : 1

                Behavior on border.color { ColorAnimation { duration: 180 } }

                Column {
                    anchors.fill: parent
                    spacing: 0

                    // ---- live miniature of the chosen look --------------
                    Item {
                        width: parent.width
                        height: 440
                        Rectangle {
                            anchors.fill: parent
                            radius: 30
                            color: isDark ? "#0a0a1a" : "#f7f9fe"
                            clip: true

                            // miniature ambient glow, same gesture as the
                            // real background
                            Rectangle {
                                width: 340; height: 340; radius: 170
                                x: -90; y: -110
                                color: isDark ? "#3300aaff" : "#332f6df6"
                            }
                            Rectangle {
                                width: 300; height: 300; radius: 150
                                x: 480; y: 250
                                color: isDark ? "#337c3aed" : "#2216a34a"
                            }

                            // miniature window chrome inside the preview
                            Rectangle {
                                x: 120; y: 90; width: 460; height: 280; radius: 20
                                color: isDark ? "#151530" : "#ffffff"
                                border.color: isDark ? "#2a2a55" : "#dfe5f2"

                                Row {
                                    x: 20; y: 16
                                    spacing: 8
                                    Repeater {
                                        model: 3
                                        Rectangle {
                                            width: 11; height: 11; radius: 6
                                            color: ["#ff5f57", "#febc2e", "#28c840"][index]
                                        }
                                    }
                                }

                                Rectangle {
                                    x: 20; y: 52; width: 150; height: 200; radius: 14
                                    color: isDark ? "#1e1e3c" : "#f2f5fc"
                                }

                                Rectangle {
                                    x: 190; y: 52; width: 250; height: 16; radius: 8
                                    color: isDark ? "#334070ff" : "#c9d8f5"
                                }
                                Rectangle {
                                    x: 190; y: 82; width: 200; height: 12; radius: 6
                                    color: isDark ? "#2a2a55" : "#dfe5f2"
                                }
                                Rectangle {
                                    x: 190; y: 106; width: 224; height: 12; radius: 6
                                    color: isDark ? "#2a2a55" : "#dfe5f2"
                                }

                                Rectangle {                       // accent button
                                    x: 190; y: 148; width: 150; height: 44; radius: 14
                                    gradient: Gradient {
                                        GradientStop { position: 0.0; color: mainWindow.cAccent }
                                        GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                                    }
                                    Text {
                                        anchors.centerIn: parent
                                        text: root.tr("oobe.theme.sampleBtn", "Continue")
                                        font.pixelSize: 14
                                        font.weight: Font.Bold
                                        color: "white"
                                    }
                                }

                                Rectangle {
                                    x: 20; y: 262; width: 420; height: 1; radius: 0
                                    color: isDark ? "#2a2a55" : "#eef2fb"
                                }
                            }

                            // sun or moon icon in the corner of the preview
                            Icon {
                                anchors.right: parent.right
                                anchors.rightMargin: 26
                                anchors.top: parent.top
                                anchors.topMargin: 22
                                name: card.isDark ? "moon" : "sun"
                                pixelSize: 30
                                color: card.isDark ? "#8fa8ff" : "#d97706"
                            }
                        }
                    }

                    // ---- label + selection ------------------------------
                    Row {
                        width: parent.width
                        height: 178

                        Column {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 36
                            spacing: 6
                            Text {
                                text: modelData.title
                                font.family: "Syne"
                                font.pixelSize: 30
                                font.weight: Font.Bold
                                color: mainWindow.cText
                            }
                            Text {
                                text: modelData.sub
                                font.pixelSize: 16
                                color: mainWindow.cText2
                            }
                            Text {
                                visible: card.selected
                                text: root.tr("oobe.theme.selectedNow", "Selected — the whole setup uses this now")
                                font.pixelSize: 14
                                font.weight: Font.DemiBold
                                color: mainWindow.cAccent
                            }
                        }

                        // selection disc
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.right: parent.right
                            anchors.rightMargin: 36
                            width: 40; height: 40; radius: 20
                            color: card.selected ? mainWindow.cAccent : "transparent"
                            border.color: card.selected ? mainWindow.cAccent : mainWindow.cBorder
                            border.width: 2
                            Icon {
                                visible: card.selected
                                anchors.centerIn: parent
                                name: "check"
                                pixelSize: 20
                                color: "white"
                            }
                        }
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.pick(modelData.mode)
                }
            }
        }
    }

    // =====================================================================
    // Accent strip — six real accents, persisted through setAccentColor()
    // =====================================================================
    Rectangle {
        x: 90; y: 890
        width: 760; height: 108
        radius: 24
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Row {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            anchors.leftMargin: 30
            spacing: 22

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.theme.accent", "Accent")
                font.pixelSize: 18
                font.weight: Font.DemiBold
                color: mainWindow.cText
            }

            Repeater {
                model: ["#2f6df6", "#7c3aed", "#0d9488", "#ea580c", "#db2777", "#16a34a"]
                delegate: Rectangle {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 42; height: 42; radius: 21
                    color: modelData
                    border.color: mainWindow.accentColor === modelData ? mainWindow.cText : "transparent"
                    border.width: 3
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            mainWindow.accentColor = modelData
                            OOBE.setAccentColor(modelData)
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // Accent wheel — pick any colour, not just the six presets. A real
    // HSV wheel: hue around the ring, saturation outward, drawn per-pixel
    // on a Canvas. Clicking or dragging commits through the same
    // OOBE.setAccentColor() the swatches use, so the choice persists.
    // =====================================================================
    Rectangle {
        x: 880; y: 890
        width: 520; height: 108
        radius: 24
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Row {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            anchors.leftMargin: 26
            spacing: 20

            // The wheel itself
            Item {
                anchors.verticalCenter: parent.verticalCenter
                width: 88; height: 88

                Canvas {
                    id: hueWheel
                    anchors.fill: parent

                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.reset()
                        var cx = width / 2, cy = height / 2
                        var outer = Math.min(width, height) / 2
                        var inner = outer * 0.42   // neutral centre stays pickable
                        var steps = 720

                        for (var i = 0; i < steps; i++) {
                            var a0 = (i / steps) * Math.PI * 2
                            var a1 = ((i + 1.02) / steps) * Math.PI * 2
                            var hue = (i / steps) * 360

                            // outer ring: full saturation -> wheel colour
                            ctx.beginPath()
                            ctx.arc(cx, cy, outer, a0, a1)
                            ctx.arc(cx, cy, inner, a1, a0, true)
                            ctx.closePath()
                            ctx.fillStyle = Qt.hsla(hue / 360, 1.0, 0.5, 1.0)
                            ctx.fill()

                            // inner disc: lightness ramp toward white so
                            // soft accents (pastels) are reachable too
                            var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, inner)
                            g.addColorStop(0, "white")
                            g.addColorStop(1, Qt.hsla(hue / 360, 1.0, 0.5, 1.0))
                            ctx.beginPath()
                            ctx.arc(cx, cy, inner, 0, Math.PI * 2)
                            ctx.fillStyle = g
                            ctx.fill()
                        }
                    }

                    Component.onCompleted: requestPaint()
                }

                // Marker ring showing the live accent
                Rectangle {
                    anchors.centerIn: parent
                    width: 26; height: 26; radius: 13
                    color: "transparent"
                    border.color: "white"
                    border.width: 3
                    scale: wheelDrag.pressed ? 1.25 : 1.0
                    Behavior on scale { NumberAnimation { duration: 120 } }
                }

                // Click or drag to pick: map the point to hue+lightness and
                // commit it. Same setter as the swatches, so persistence,
                // validation (#rrggbb) and the live repaint all come from
                // the one backend path.
                MouseArea {
                    id: wheelDrag
                    anchors.fill: parent
                    preventStealing: true
                    cursorShape: Qt.PointingHandCursor

                    function pick(mx, my) {
                        var cx = width / 2, cy = height / 2
                        var dx = mx - cx, dy = my - cy
                        var dist = Math.sqrt(dx * dx + dy * dy)
                        var outer = Math.min(width, height) / 2
                        if (dist < 2)
                            return
                        var hue = (Math.atan2(dy, dx) * 180 / Math.PI + 450) % 360
                        // Distance from centre sets how soft the colour is:
                        // rim = full saturation, centre = white.
                        var t = Math.min(1, dist / outer)
                        var sat = t
                        var light = 0.5 + (1 - t) * 0.45
                        var col = Qt.hsla(hue / 360, sat, light, 1.0)
                        // Build the #rrggbb by hand — color.toString() may
                        // include the alpha channel (#aarrggbb), and slicing
                        // a fixed offset would silently drop red.
                        function hex2(v) {
                            var s = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16)
                            return s.length < 2 ? "0" + s : s
                        }
                        var hex = "#" + hex2(col.r) + hex2(col.g) + hex2(col.b)
                        mainWindow.accentColor = hex
                        OOBE.setAccentColor(hex)
                    }

                    onPressed: pick(mouse.x, mouse.y)
                    onPositionChanged: if (pressed) pick(mouse.x, mouse.y)
                }
            }

            Column {
                anchors.verticalCenter: parent.verticalCenter
                spacing: 6

                Text {
                    text: root.tr("oobe.theme.wheelTitle", "Or pick your own")
                    font.pixelSize: 17
                    font.weight: Font.DemiBold
                    color: mainWindow.cText
                }

                Row {
                    spacing: 10

                    // live swatch of the current accent
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 30; height: 30; radius: 10
                        color: mainWindow.accentColor
                        border.color: mainWindow.cBorder
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: mainWindow.accentColor
                        font.pixelSize: 14.5
                        font.family: "Consolas"
                        font.weight: Font.DemiBold
                        color: mainWindow.cText2
                    }
                }

                Text {
                    width: 320
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.theme.wheelHint",
                                  "Click anywhere on the wheel — soft near the middle, vivid at the rim. Saved like any preset.")
                    font.pixelSize: 12.5
                    color: mainWindow.cMuted
                }
            }
        }
    }

    // =====================================================================
    // Actions
    // =====================================================================
    Rectangle {
        id: continueBtn
        x: 1440; y: 890
        width: 390; height: 88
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
                font.pixelSize: 23
                font.weight: Font.Bold
                color: "white"
            }
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 22; color: "white" }
        }
        HoverHandler {
            onHoveredChanged: continueBtn.scale = hovered ? 1.03 : 1.0
        }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutQuad } }
        TapHandler {
            onTapped: stackView.push("CustomizationPage.qml")
        }
    }

    Rectangle {
        x: 1260; y: 902
        width: 150; height: 64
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
