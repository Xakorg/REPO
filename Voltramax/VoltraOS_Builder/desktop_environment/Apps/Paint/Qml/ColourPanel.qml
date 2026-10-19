import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

/*
    ColourPanel.qml

    The colour dock. Two halves:

      * the picker, which is a saturation/value square plus a hue strip plus an
        alpha slider, all drawn on QML Canvas so the app has no bitmap assets;
      * the gradient editor, which builds a real stop list and hands it to
        PaintEngine.fillSelectionGradient() to paint into the active layer,
        clipped by the current selection.

    The picker edits whichever of the two engine colours the target switch
    points at. The hue/sat/val/alpha numbers are the single source of truth
    while the user is interacting; they are loaded from the engine colour when
    the target changes and written back on every adjustment, guarded against
    feedback loops by `syncing`.
*/

Rectangle {
    id: panel

    property var theme
    property var engine

    // Which engine colour the picker is editing: 0 = foreground, 1 = background.
    property int target: 0
    property bool syncing: false

    property real hue: 0
    property real saturation: 0
    property real value: 0
    property real alpha: 1

    color: theme ? theme.panelBg : "#141823"

    function currentColour() {
        return Qt.hsva(hue, saturation, value, alpha)
    }

    function loadFrom(c) {
        if (!c)
            return
        syncing = true
        if (c.hsvHue >= 0)
            hue = c.hsvHue
        saturation = c.hsvSaturation
        value = c.hsvValue
        alpha = c.a
        syncing = false
    }

    function reloadFromEngine() {
        loadFrom(target === 0 ? engine.foreground : engine.background)
    }

    function applyToEngine() {
        if (syncing || !engine)
            return
        if (target === 0)
            engine.setForeground(currentColour())
        else
            engine.setBackground(currentColour())
    }

    onHueChanged: applyToEngine()
    onSaturationChanged: applyToEngine()
    onValueChanged: applyToEngine()
    onAlphaChanged: applyToEngine()
    onTargetChanged: reloadFromEngine()

    Component.onCompleted: reloadFromEngine()

    Connections {
        target: engine
        function onColourChanged() {
            // Only pull when the engine colour actually differs, otherwise the
            // picker would fight the user's own drag.
            var c = panel.target === 0 ? engine.foreground : engine.background
            var cur = panel.currentColour()
            if (Math.abs(c.r - cur.r) > 0.002 || Math.abs(c.g - cur.g) > 0.002
                    || Math.abs(c.b - cur.b) > 0.002 || Math.abs(c.a - cur.a) > 0.002)
                panel.loadFrom(c)
        }
    }

    Flickable {
        anchors.fill: parent
        clip: true
        contentHeight: body.implicitHeight + 20

        Column {
            id: body
            x: 12
            width: parent.width - 24
            spacing: 8

            // ---- target switch ---------------------------------------------
            Row {
                spacing: 6
                Repeater {
                    model: ["Foreground", "Background"]
                    delegate: Rectangle {
                        width: 100
                        height: 28
                        radius: theme.radiusSm
                        color: panel.target === index ? theme.accent : theme.fieldBg
                        border.color: theme.border
                        Text {
                            anchors.centerIn: parent
                            text: modelData
                            color: panel.target === index ? theme.textOnAccent : theme.textDim
                            font.family: theme.fontFamily
                            font.pixelSize: theme.fontXs
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: panel.target = index
                        }
                    }
                }
            }

            // ---- saturation / value square --------------------------------
            Item {
                width: parent.width
                height: width * 0.72

                Canvas {
                    id: svCanvas
                    anchors.fill: parent
                    antialiasing: false
                    onPaint: {
                        var ctx = getContext("2d")
                        var w = width
                        var h = height
                        ctx.clearRect(0, 0, w, h)
                        // Base: the pure hue at full saturation and value.
                        ctx.fillStyle = Qt.hsva(panel.hue, 1, 1, 1).toString()
                        ctx.fillRect(0, 0, w, h)
                        // White on the left -> transparent (saturation).
                        var gh = ctx.createLinearGradient(0, 0, w, 0)
                        gh.addColorStop(0, "rgba(255,255,255,1)")
                        gh.addColorStop(1, "rgba(255,255,255,0)")
                        ctx.fillStyle = gh
                        ctx.fillRect(0, 0, w, h)
                        // Transparent on top -> black at the bottom (value).
                        var gv = ctx.createLinearGradient(0, 0, 0, h)
                        gv.addColorStop(0, "rgba(0,0,0,0)")
                        gv.addColorStop(1, "rgba(0,0,0,1)")
                        ctx.fillStyle = gv
                        ctx.fillRect(0, 0, w, h)
                    }
                    Connections {
                        target: panel
                        function onHueChanged() { svCanvas.requestPaint() }
                    }

                    // The cursor ring.
                    Rectangle {
                        x: panel.saturation * svCanvas.width - width / 2
                        y: (1 - panel.value) * svCanvas.height - height / 2
                        width: 14
                        height: 14
                        radius: 7
                        color: "transparent"
                        border.color: "white"
                        border.width: 2
                    }

                    MouseArea {
                        anchors.fill: parent
                        onPositionChanged: updateFromMouse(mouseX, mouseY)
                        onPressed: updateFromMouse(mouseX, mouseY)
                        function updateFromMouse(mx, my) {
                            panel.syncing = true
                            panel.saturation = Math.max(0, Math.min(1, mx / width))
                            panel.value = Math.max(0, Math.min(1, 1 - my / height))
                            panel.syncing = false
                            panel.applyToEngine()
                        }
                    }

                    Rectangle {
                        anchors.fill: parent
                        color: "transparent"
                        border.color: theme.border
                    }
                }
            }

            // ---- hue strip -------------------------------------------------
            Item {
                width: parent.width
                height: 22

                Canvas {
                    id: hueCanvas
                    anchors.fill: parent
                    onPaint: {
                        var ctx = getContext("2d")
                        var g = ctx.createLinearGradient(0, 0, width, 0)
                        g.addColorStop(0.000, "#ff0000")
                        g.addColorStop(0.167, "#ffff00")
                        g.addColorStop(0.333, "#00ff00")
                        g.addColorStop(0.500, "#00ffff")
                        g.addColorStop(0.667, "#0000ff")
                        g.addColorStop(0.833, "#ff00ff")
                        g.addColorStop(1.000, "#ff0000")
                        ctx.fillStyle = g
                        ctx.fillRect(0, 0, width, height)
                    }
                }

                Rectangle {
                    x: (panel.hue / 360) * hueCanvas.width - width / 2
                    width: 6
                    height: parent.height + 4
                    y: -2
                    color: "transparent"
                    border.color: "white"
                    border.width: 2
                }

                MouseArea {
                    anchors.fill: parent
                    onPositionChanged: setHue(mouseX)
                    onPressed: setHue(mouseX)
                    function setHue(mx) {
                        panel.syncing = true
                        panel.hue = Math.max(0, Math.min(359, (mx / width) * 360))
                        panel.syncing = false
                        panel.applyToEngine()
                    }
                }
            }

            // ---- alpha slider ----------------------------------------------
            Row {
                width: parent.width
                spacing: 8
                Text {
                    width: 40
                    text: "Alpha"
                    color: theme.textDim
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontSm
                    anchors.verticalCenter: parent.verticalCenter
                }
                Slider {
                    id: alphaSlider
                    width: parent.width - 90
                    from: 0
                    to: 1
                    value: panel.alpha
                    onMoved: {
                        panel.alpha = value
                    }
                    Connections {
                        target: panel
                        function onAlphaChanged() {
                            if (!alphaSlider.pressed)
                                alphaSlider.value = panel.alpha
                        }
                    }
                }
                Text {
                    width: 40
                    text: Math.round(panel.alpha * 100) + "%"
                    color: theme.text
                    font.family: theme.monoFamily
                    font.pixelSize: theme.fontXs
                    anchors.verticalCenter: parent.verticalCenter
                    horizontalAlignment: Text.AlignRight
                }
            }

            // ---- hex field + preview ---------------------------------------
            Row {
                width: parent.width
                spacing: 8

                Rectangle {
                    width: 44
                    height: 30
                    radius: theme.radiusSm
                    color: panel.currentColour()
                    border.color: theme.border
                }

                TextField {
                    id: hexField
                    width: parent.width - 52
                    height: 30
                    text: panel.currentColour().toString()
                    font.family: theme.monoFamily
                    selectByMouse: true
                    // A colour property coerces a hex string; assigning through
                    // it is how we parse without a hand-written parser.
                    property color probe: "transparent"
                    onEditingFinished: {
                        probe = text
                        panel.loadFrom(probe)
                        panel.applyToEngine()
                    }
                    // Keep the field in step with the picker unless it has focus.
                    Connections {
                        target: panel
                        function onValueChanged() {
                            if (!hexField.activeFocus)
                                hexField.text = panel.currentColour().toString()
                        }
                        function onHueChanged() {
                            if (!hexField.activeFocus)
                                hexField.text = panel.currentColour().toString()
                        }
                    }
                }
            }

            // ---- recent + palette swatches ---------------------------------
            Text {
                text: "RECENT"
                color: theme.textFaint
                font.family: theme.fontFamily
                font.pixelSize: 9
                font.bold: true
            }
            Flow {
                width: parent.width
                spacing: 4
                Repeater {
                    model: engine ? engine.recentColours : []
                    delegate: Rectangle {
                        width: 22
                        height: 22
                        radius: 3
                        color: modelData
                        border.color: theme.border
                        MouseArea {
                            anchors.fill: parent
                            onClicked: panel.loadFrom(modelData)
                        }
                    }
                }
            }

            Text {
                text: "PALETTE"
                color: theme.textFaint
                font.family: theme.fontFamily
                font.pixelSize: 9
                font.bold: true
            }
            Flow {
                width: parent.width
                spacing: 4
                Repeater {
                    model: panel.builtinPalette
                    delegate: Rectangle {
                        width: 22
                        height: 22
                        radius: 3
                        color: modelData
                        border.color: theme.border
                        MouseArea {
                            anchors.fill: parent
                            onClicked: panel.loadFrom(modelData)
                        }
                    }
                }
            }

            // ---- gradient editor -------------------------------------------
            Rectangle {
                width: parent.width
                height: 1
                color: theme.divider
            }
            Text {
                text: "GRADIENT"
                color: theme.textFaint
                font.family: theme.fontFamily
                font.pixelSize: 9
                font.bold: true
            }

            Row {
                spacing: 6
                Repeater {
                    model: ["linear", "radial"]
                    delegate: Rectangle {
                        width: 70
                        height: 26
                        radius: theme.radiusSm
                        color: gradType === modelData ? theme.accent : theme.fieldBg
                        border.color: theme.border
                        Text {
                            anchors.centerIn: parent
                            text: modelData
                            color: gradType === modelData ? theme.textOnAccent : theme.textDim
                            font.family: theme.fontFamily
                            font.pixelSize: theme.fontXs
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: gradType = modelData
                        }
                    }
                }
            }

            // Preview bar.
            Item {
                width: parent.width
                height: 34
                Canvas {
                    id: gradCanvas
                    anchors.fill: parent
                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.clearRect(0, 0, width, height)
                        if (gradModel.count < 2) {
                            ctx.fillStyle = "#333"
                            ctx.fillRect(0, 0, width, height)
                            return
                        }
                        var g = ctx.createLinearGradient(0, 0, width, 0)
                        var n = gradModel.count
                        for (var i = 0; i < n; ++i) {
                            var e = gradModel.get(i)
                            g.addColorStop(Math.max(0, Math.min(1, e.pos)), e.colour)
                        }
                        ctx.fillStyle = g
                        ctx.fillRect(0, 0, width, height)
                    }
                    Rectangle {
                        anchors.fill: parent
                        color: "transparent"
                        border.color: theme.border
                    }
                }
            }

            // Stop chips: click to select, the selected stop is the one
            // "Set to current colour" and "Remove" act on.
            Row {
                width: parent.width
                spacing: 4
                Repeater {
                    model: gradModel
                    delegate: Rectangle {
                        width: 40
                        height: 26
                        radius: 3
                        color: colour
                        border.color: gradSelected === index ? theme.accent : theme.border
                        border.width: gradSelected === index ? 2 : 1
                        Text {
                            anchors.centerIn: parent
                            text: Math.round(pos * 100) + "%"
                            color: theme.onColour(colour)
                            font.family: theme.fontFamily
                            font.pixelSize: 8
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: gradSelected = index
                        }
                    }
                }
            }

            Row {
                spacing: 6
                Button {
                    height: 28
                    text: "Add stop"
                    onClicked: {
                        var p = 0.5
                        if (gradModel.count > 0)
                            p = gradModel.get(gradSelected).pos
                        gradModel.append({ "pos": Math.min(0.98, p + 0.1),
                                           "colour": panel.currentColour().toString() })
                        gradSelected = gradModel.count - 1
                        gradCanvas.requestPaint()
                    }
                }
                Button {
                    height: 28
                    text: "Set to colour"
                    enabled: gradModel.count > 0
                    onClicked: {
                        gradModel.setProperty(gradSelected, "colour",
                                              panel.currentColour().toString())
                        gradCanvas.requestPaint()
                    }
                }
                Button {
                    height: 28
                    text: "Remove"
                    enabled: gradModel.count > 2
                    onClicked: {
                        gradModel.remove(gradSelected)
                        gradSelected = Math.max(0, gradSelected - 1)
                        gradCanvas.requestPaint()
                    }
                }
            }

            // Position slider for the selected stop.
            Row {
                width: parent.width
                spacing: 8
                Text {
                    width: 52
                    text: "Stop pos"
                    color: theme.textDim
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontSm
                    anchors.verticalCenter: parent.verticalCenter
                }
                Slider {
                    id: stopPosSlider
                    width: parent.width - 90
                    from: 0
                    to: 1
                    value: gradModel.count > 0 ? gradModel.get(gradSelected).pos : 0.5
                    enabled: gradModel.count > 0
                    onMoved: {
                        if (gradModel.count > 0) {
                            gradModel.setProperty(gradSelected, "pos", value)
                            gradCanvas.requestPaint()
                        }
                    }
                }
            }

            Button {
                width: parent.width
                height: 32
                text: engine && engine.selectionActive
                      ? "Apply gradient to selection"
                      : "Apply gradient to layer"
                onClicked: {
                    var arr = []
                    for (var i = 0; i < gradModel.count; ++i) {
                        var e = gradModel.get(i)
                        arr.push({ "pos": e.pos, "colour": e.colour })
                    }
                    var res = engine.fillSelectionGradient({
                        "type": gradType,
                        "stops": arr,
                        "wholeLayer": !engine.selectionActive
                    })
                    if (res && !res.ok)
                        statusLabel.text = res.error
                    else
                        statusLabel.text = "Gradient applied"
                }
            }

            Text {
                id: statusLabel
                width: parent.width
                wrapMode: Text.WordWrap
                color: theme.textFaint
                font.family: theme.fontFamily
                font.pixelSize: theme.fontXs
            }
        }
    }

    // Gradient model and selection.
    property string gradType: "linear"
    property int gradSelected: 0

    ListModel {
        id: gradModel
        ListElement { pos: 0.0; colour: "#FFFFFFFF" }
        ListElement { pos: 1.0; colour: "#FF1B1F28" }
    }

    // A small, fixed palette of genuinely useful paint colours. Alpha is
    // explicit in every entry (#AARRGGBB) so the swatches render correctly.
    readonly property var builtinPalette: [
        "#FF000000", "#FF404040", "#FF808080", "#FFBFBFBF", "#FFFFFFFF",
        "#FF7F1D1D", "#FFDC2626", "#FFF87171", "#FFFCA5A5",
        "#FF7C2D12", "#FFEA580C", "#FFF97316", "#FFFED7AA",
        "#FF713F12", "#FFCA8A04", "#FFEAB308", "#FFFEF08A",
        "#FF14532D", "#FF16A34A", "#FF4ADE80", "#FFBBF7D0",
        "#FF0C4A6E", "#FF0284C7", "#FF38BDF8", "#FFBAE6FD",
        "#FF1E1B4B", "#FF4F46E5", "#FF818CF8", "#FFC7D2FE",
        "#FF4C1D95", "#FF9333EA", "#FFC084FC", "#FFE9D5FF"
    ]
}
