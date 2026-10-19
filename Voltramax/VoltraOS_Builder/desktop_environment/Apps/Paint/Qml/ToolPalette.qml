import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

/*
    ToolPalette.qml

    The left dock. Three things live here, in the order an artist reaches for
    them: the colour pair, the tool grid, and the dynamics for whatever tool is
    selected. The dynamics section changes shape with the tool - a brush shows
    size/flow/opacity/hardness/spacing, a shape tool shares only size, and a
    selection tool shows nothing - because rendering every control at all times
    trains the user to ignore them.

    Every control here writes straight through to PaintEngine. There is no local
    shadow state: a slider is seeded from the engine once and re-seeded whenever
    the engine says the brush changed, but the engine is always the source of
    truth.

    The small widgets (SectionLabel, ParamSlider, ToggleRow, GuideRow) are
    declared as inline components at the bottom of this file rather than as
    separate QML files: they exist only for this panel, and a folder of
    fifteen-line helper files is worse than one file with a clear internal
    vocabulary.
*/

Rectangle {
    id: palette

    property var theme
    property var engine

    // Emitted when the user clicks the foreground swatch; the root window owns
    // the colour popup so it can outlive this panel.
    signal openColourPanel()

    color: theme ? theme.panelBg : "#141823"

    // Tool ids grouped for the grid. Mirrors paint::ToolId.
    readonly property var toolGroups: [
        { label: "PAINT", tools: [0, 1, 2, 3, 4, 5] },
        { label: "ERASE", tools: [6, 7] },
        { label: "COLOUR", tools: [8, 9] },
        { label: "SHAPES", tools: [10, 11, 12, 13, 14, 15, 16] },
        { label: "TEXT", tools: [17] },
        { label: "SELECT", tools: [18, 19, 20] },
        { label: "TRANSFORM", tools: [21, 22] }
    ]

    // ------------------------------------------------------------------------
    // Colour pair. Foreground over background with a swap arrow, the same
    // arrangement every paint program uses.
    // ------------------------------------------------------------------------
    Rectangle {
        id: colourBar
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        height: 64
        color: theme ? theme.panelAlt : "#1a1f2c"

        Item {
            x: 14
            anchors.verticalCenter: parent.verticalCenter
            width: 96
            height: 48

            // Background swatch, offset down-right.
            Rectangle {
                x: 32
                y: 16
                width: 40
                height: 30
                radius: 4
                color: engine ? engine.background : "#ffffff"
                border.color: theme ? theme.borderStrong : "#3a4256"
                border.width: 2
                MouseArea {
                    anchors.fill: parent
                    onClicked: engine.swapColours()
                }
            }

            // Foreground swatch.
            Rectangle {
                x: 6
                y: 2
                width: 40
                height: 30
                radius: 4
                color: engine ? engine.foreground : "#000000"
                border.color: theme ? theme.borderStrong : "#3a4256"
                border.width: 2
                MouseArea {
                    anchors.fill: parent
                    onClicked: palette.openColourPanel()
                }
            }

            // Swap glyph.
            Text {
                x: 52
                y: 0
                text: "\u21C4"
                color: theme ? theme.textDim : "#9aa2b6"
                font.pixelSize: 13
                MouseArea {
                    anchors.fill: parent
                    anchors.margins: -4
                    onClicked: engine.swapColours()
                }
            }

            // Reset glyph.
            Text {
                x: 6
                y: 34
                text: "\u25A1"
                color: theme ? theme.textFaint : "#6b7385"
                font.pixelSize: 11
                MouseArea {
                    anchors.fill: parent
                    anchors.margins: -4
                    onClicked: engine.resetColours()
                }
            }
        }

        // Recent colours.
        Row {
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            spacing: 4

            Repeater {
                model: engine ? engine.recentColours.slice(0, 7) : []
                delegate: Rectangle {
                    width: 16
                    height: 16
                    radius: 3
                    color: modelData
                    border.color: theme ? theme.border : "#2a3040"
                    MouseArea {
                        anchors.fill: parent
                        onClicked: engine.setForeground(modelData)
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Scrollable body.
    // ------------------------------------------------------------------------
    Flickable {
        id: scroller
        anchors.top: colourBar.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        clip: true
        contentHeight: column.implicitHeight + 24

        Column {
            id: column
            width: scroller.width
            spacing: 4

            Item { width: 1; height: 8 }

            // ---- tool grid -------------------------------------------------
            Repeater {
                model: palette.toolGroups

                delegate: Column {
                    width: column.width

                    SectionLabel {
                        width: column.width
                        theme: palette.theme
                        text: modelData.label
                    }

                    Flow {
                        x: 10
                        width: column.width - 20
                        spacing: 4

                        Repeater {
                            model: modelData.tools

                            delegate: Rectangle {
                                id: toolButton
                                width: 40
                                height: 40
                                radius: theme ? theme.radiusSm : 6
                                color: engine && engine.tool === modelData
                                       ? (theme ? theme.raised : "#202636")
                                       : "transparent"
                                border.color: engine && engine.tool === modelData
                                              ? theme.toolAccent(modelData)
                                              : "transparent"
                                border.width: engine && engine.tool === modelData ? 2 : 0

                                Text {
                                    anchors.centerIn: parent
                                    text: theme ? theme.toolShortLabel(modelData) : "?"
                                    color: engine && engine.tool === modelData
                                           ? theme.toolAccent(modelData)
                                           : theme.textDim
                                    font.family: theme ? theme.fontFamily : "Segoe UI"
                                    font.pixelSize: 12
                                    font.bold: true
                                }

                                MouseArea {
                                    id: toolMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    onClicked: engine.setTool(modelData)
                                }

                                ToolTip.visible: toolMouse.containsMouse
                                ToolTip.delay: 550
                                ToolTip.text: theme ? theme.toolFullName(modelData) : ""
                            }
                        }
                    }
                }
            }

            // ---- brush dynamics --------------------------------------------
            SectionLabel {
                width: column.width
                theme: palette.theme
                text: "BRUSH DYNAMICS"
                visible: engine && engine.toolUsesBrush
            }

            // The preview is served by the engine's QQuickImageProvider. The
            // binding deliberately reads thumbSerial: a bare call to
            // brushPreviewUrl() has no QML property dependency and would never
            // re-evaluate, so the serial is what makes the image refresh.
            Image {
                x: 12
                width: column.width - 24
                height: 56
                visible: engine && engine.toolUsesBrush
                fillMode: Image.PreserveAspectFit
                cache: false
                source: (engine && engine.imageProviderReady && engine.thumbSerial >= 0)
                        ? engine.brushPreviewUrl(240, 56)
                        : ""
            }

            ParamSlider {
                id: sizeSlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.toolUsesBrush
                label: "Size"
                from: 1
                to: 600
                suffix: " px"
                integer: true
                Component.onCompleted: value = engine.brushSize
                onMoved: engine.setBrushSize(value)
            }
            ParamSlider {
                id: flowSlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.toolUsesBrush
                label: "Flow"
                from: 0.01
                to: 1.0
                percent: true
                Component.onCompleted: value = engine.brushFlow
                onMoved: engine.setBrushFlow(value)
            }
            ParamSlider {
                id: opacitySlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.toolUsesBrush
                label: "Opacity"
                from: 0.0
                to: 1.0
                percent: true
                Component.onCompleted: value = engine.brushOpacity
                onMoved: engine.setBrushOpacity(value)
            }
            ParamSlider {
                id: hardnessSlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.toolUsesBrush
                label: "Hardness"
                from: 0.0
                to: 1.0
                percent: true
                Component.onCompleted: value = engine.brushHardness
                onMoved: engine.setBrushHardness(value)
            }
            ParamSlider {
                id: spacingSlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.toolUsesBrush
                label: "Spacing"
                from: 0.02
                to: 2.0
                percent: true
                Component.onCompleted: value = engine.brushSpacing
                onMoved: engine.setBrushSpacing(value)
            }

            // ---- nib mode --------------------------------------------------
            Row {
                x: 12
                width: column.width - 24
                spacing: 4
                visible: engine && engine.toolUsesBrush

                Text {
                    width: 52
                    text: "Nib"
                    color: theme.textDim
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontSm
                    anchors.verticalCenter: parent.verticalCenter
                }
                Repeater {
                    model: [0, 1, 2]
                    delegate: Rectangle {
                        width: 56
                        height: 26
                        radius: theme.radiusSm
                        color: engine && engine.nibMode === modelData
                               ? theme.accent : theme.fieldBg
                        border.color: theme.border
                        Text {
                            anchors.centerIn: parent
                            text: theme.nibName(modelData)
                            color: engine && engine.nibMode === modelData
                                   ? theme.textOnAccent : theme.textDim
                            font.family: theme.fontFamily
                            font.pixelSize: theme.fontXs
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: engine.setNibMode(modelData)
                        }
                    }
                }
            }

            // ---- presets ---------------------------------------------------
            Row {
                x: 12
                width: column.width - 24
                spacing: 6
                visible: engine && engine.toolUsesBrush

                ComboBox {
                    id: presetBox
                    width: parent.width - 80
                    height: 30
                    model: engine ? engine.brushPresets : []
                    textRole: "name"
                    onActivated: {
                        if (index >= 0 && index < engine.brushPresets.length)
                            engine.selectBrushPreset(engine.brushPresets[index].id)
                    }
                    function syncPreset() {
                        if (!engine)
                            return
                        for (var i = 0; i < engine.brushPresets.length; ++i) {
                            if (engine.brushPresets[i].id === engine.brushPresetName) {
                                currentIndex = i
                                return
                            }
                        }
                    }
                }

                Button {
                    width: 74
                    height: 30
                    text: "Save"
                    onClicked: savePresetDialog.open()
                }
            }

            // ---- symmetry --------------------------------------------------
            SectionLabel {
                width: column.width
                theme: palette.theme
                text: "SYMMETRY"
            }

            Row {
                x: 12
                width: column.width - 24
                spacing: 4
                Repeater {
                    model: [0, 1, 2, 3, 4]
                    delegate: Rectangle {
                        width: (column.width - 24 - 16) / 5
                        height: 30
                        radius: theme.radiusSm
                        color: engine && engine.symmetryMode === modelData
                               ? theme.accent : theme.fieldBg
                        border.color: theme.border
                        Text {
                            anchors.centerIn: parent
                            text: palette.symShort(modelData)
                            color: engine && engine.symmetryMode === modelData
                                   ? theme.textOnAccent : theme.textDim
                            font.family: theme.fontFamily
                            font.pixelSize: theme.fontXs
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: engine.setSymmetryMode(modelData)
                        }
                    }
                }
            }

            ParamSlider {
                id: branchSlider
                width: column.width
                theme: palette.theme
                visible: engine && engine.symmetryMode === 4
                label: "Branches"
                from: 2
                to: 32
                integer: true
                Component.onCompleted: value = engine.symmetryBranches
                onMoved: engine.setSymmetryBranches(Math.round(value))
            }

            // ---- grid, guides, snap ----------------------------------------
            SectionLabel {
                width: column.width
                theme: palette.theme
                text: "GRID & GUIDES"
            }

            ToggleRow {
                width: column.width
                theme: palette.theme
                label: "Show grid"
                checked: engine ? engine.gridVisible : false
                onToggled: engine.setGridVisible(checked)
            }
            ToggleRow {
                width: column.width
                theme: palette.theme
                label: "Snap to grid"
                checked: engine ? engine.gridSnap : false
                onToggled: engine.setGridSnap(checked)
            }
            ToggleRow {
                width: column.width
                theme: palette.theme
                label: "Show guides"
                checked: engine ? engine.guidesVisible : false
                onToggled: engine.setGuidesVisible(checked)
            }
            ToggleRow {
                width: column.width
                theme: palette.theme
                label: "Snap to guides"
                checked: engine ? engine.snapEnabled : false
                onToggled: engine.setSnapEnabled(checked)
            }

            ParamSlider {
                id: gridSlider
                width: column.width
                theme: palette.theme
                label: "Grid size"
                from: 4
                to: 512
                integer: true
                suffix: " px"
                Component.onCompleted: value = engine.gridSize
                onMoved: engine.setGridSize(Math.round(value))
            }

            // ---- guide list ------------------------------------------------
            Repeater {
                model: engine ? engine.guidesV : []
                delegate: GuideRow {
                    width: column.width
                    theme: palette.theme
                    axis: "V"
                    position: modelData
                    onRemove: engine.removeGuide(index, true)
                }
            }
            Repeater {
                model: engine ? engine.guidesH : []
                delegate: GuideRow {
                    width: column.width
                    theme: palette.theme
                    axis: "H"
                    position: modelData
                    onRemove: engine.removeGuide(index, false)
                }
            }

            Item { width: 1; height: 20 }
        }
    }

    // Re-seed controls when the engine changes them behind the UI's back: a
    // preset load, an undo, a keyboard shortcut. Guarding on pressed stops this
    // from fighting an in-progress drag.
    Connections {
        target: engine
        function onBrushChanged() {
            if (!sizeSlider.pressed) sizeSlider.value = engine.brushSize
            if (!flowSlider.pressed) flowSlider.value = engine.brushFlow
            if (!opacitySlider.pressed) opacitySlider.value = engine.brushOpacity
            if (!hardnessSlider.pressed) hardnessSlider.value = engine.brushHardness
            if (!spacingSlider.pressed) spacingSlider.value = engine.brushSpacing
            presetBox.syncPreset()
        }
        function onSymmetryChanged() {
            if (!branchSlider.pressed)
                branchSlider.value = engine.symmetryBranches
        }
        function onGridChanged() {
            if (!gridSlider.pressed)
                gridSlider.value = engine.gridSize
        }
    }

    // Save-preset dialog. A Dialog (a Popup) declared inside the panel is fine;
    // it is parented to the panel's window and floats above everything.
    Dialog {
        id: savePresetDialog
        title: "Save brush preset"
        modal: true
        anchors.centerIn: Overlay.overlay
        width: 320
        standardButtons: Dialog.Ok | Dialog.Cancel

        onAccepted: {
            var n = presetName.text.length > 0 ? presetName.text : "Custom"
            var g = presetGroup.text.length > 0 ? presetGroup.text : "User"
            engine.saveBrushPreset(n, g)
        }

        ColumnLayout {
            anchors.fill: parent
            spacing: 8
            Label { text: "Name"; color: theme.text }
            TextField {
                id: presetName
                Layout.fillWidth: true
                placeholderText: "My brush"
            }
            Label { text: "Group"; color: theme.text }
            TextField {
                id: presetGroup
                Layout.fillWidth: true
                placeholderText: "User"
            }
        }
    }

    function symShort(mode) {
        switch (mode) {
        case 0: return "Off"
        case 1: return "V"
        case 2: return "H"
        case 3: return "Quad"
        case 4: return "Rad"
        default: return "?"
        }
    }

    // ========================================================================
    // Inline components.
    // ========================================================================

    // A section heading with a hairline under it.
    component SectionLabel: Item {
        property var theme
        property string text
        implicitHeight: heading.implicitHeight + 14

        Text {
            id: heading
            x: 12
            anchors.bottom: parent.bottom
            anchors.bottomMargin: 4
            text: parent.text
            color: theme ? theme.textFaint : "#6b7385"
            font.family: theme ? theme.fontFamily : "Segoe UI"
            font.pixelSize: 9
            font.bold: true
        }

        Rectangle {
            x: 8
            anchors.bottom: parent.bottom
            width: parent.width - 16
            height: 1
            color: theme ? theme.divider : "#232a38"
        }
    }

    // Label + value + slider. Exposes `value` and `pressed` so the panel can
    // seed and re-seed it without reaching inside.
    component ParamSlider: Item {
        id: ps
        property var theme
        property string label
        property real from: 0
        property real to: 1
        property bool percent: false
        property bool integer: false
        property string suffix: ""
        property alias value: slider.value
        property alias pressed: slider.pressed
        signal moved()

        implicitHeight: 40

        Text {
            id: name
            x: 12
            anchors.top: parent.top
            text: ps.label
            color: theme ? theme.textDim : "#9aa2b6"
            font.family: theme ? theme.fontFamily : "Segoe UI"
            font.pixelSize: theme ? theme.fontSm : 11
        }

        Text {
            anchors.top: parent.top
            anchors.right: parent.right
            anchors.rightMargin: 12
            text: ps.percent
                  ? Math.round(slider.value * 100) + "%"
                  : Math.round(slider.value) + ps.suffix
            color: theme ? theme.text : "#e7eaf2"
            font.family: theme ? theme.monoFamily : "Cascadia Mono"
            font.pixelSize: theme ? theme.fontXs : 10
        }

        Slider {
            id: slider
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.rightMargin: 8
            anchors.leftMargin: 4
            anchors.top: name.bottom
            anchors.topMargin: 2
            from: ps.from
            to: ps.to
            stepSize: ps.integer ? 1 : 0
            onMoved: ps.moved()
        }
    }

    // A label with a hand-drawn toggle pill. Deliberately not a CheckBox: we
    // need `checked` to stay a live binding to the engine, and CheckBox breaks
    // its own `checked` binding the moment the user clicks it.
    component ToggleRow: Item {
        id: tr
        property var theme
        property string label
        property bool checked: false
        signal toggled(bool checked)

        implicitHeight: 30

        Text {
            x: 12
            anchors.verticalCenter: parent.verticalCenter
            text: tr.label
            color: theme ? theme.text : "#e7eaf2"
            font.family: theme ? theme.fontFamily : "Segoe UI"
            font.pixelSize: theme ? theme.fontSm : 11
        }

        Rectangle {
            anchors.right: parent.right
            anchors.rightMargin: 12
            anchors.verticalCenter: parent.verticalCenter
            width: 34
            height: 18
            radius: 9
            color: tr.checked ? (theme ? theme.accent : "#eab308")
                              : (theme ? theme.fieldBg : "#0f131c")
            border.color: theme ? theme.border : "#2a3040"

            Rectangle {
                x: tr.checked ? parent.width - width - 2 : 2
                y: 2
                width: 14
                height: 14
                radius: 7
                color: tr.checked ? (theme ? theme.textOnAccent : "#0b0d13")
                                  : (theme ? theme.textFaint : "#6b7385")
                Behavior on x { NumberAnimation { duration: 90 } }
            }

            MouseArea {
                anchors.fill: parent
                onClicked: tr.toggled(!tr.checked)
            }
        }
    }

    // One guide readout with a remove affordance.
    component GuideRow: Item {
        id: gr
        property var theme
        property string axis
        property real position
        signal remove()

        implicitHeight: 26

        Text {
            x: 16
            anchors.verticalCenter: parent.verticalCenter
            text: gr.axis + "  " + Math.round(gr.position) + " px"
            color: theme ? theme.textDim : "#9aa2b6"
            font.family: theme ? theme.monoFamily : "Cascadia Mono"
            font.pixelSize: theme ? theme.fontXs : 10
        }

        Text {
            anchors.right: parent.right
            anchors.rightMargin: 14
            anchors.verticalCenter: parent.verticalCenter
            text: "\u00D7"
            color: theme ? theme.textFaint : "#6b7385"
            font.pixelSize: 14
            MouseArea {
                anchors.fill: parent
                anchors.margins: -6
                onClicked: gr.remove()
            }
        }
    }
}
