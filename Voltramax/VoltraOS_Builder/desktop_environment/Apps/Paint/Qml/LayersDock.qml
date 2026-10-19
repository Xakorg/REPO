import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

/*
    LayersDock.qml

    The right dock. Two stacked panels:

      * the layer list, shown top-most-first like every other paint program even
        though the engine stores layers bottom-first (so the delegate uses the
        map's own `index` field rather than its position in the reversed model);
      * the history list, which is the UndoEngine's real command stack. Clicking
        a row jumps the document to that point in time, which is a stronger
        guarantee than "undo N times".

    Composite-level controls (blend, opacity) live in the header and always act
    on whichever layer is selected.
*/

Rectangle {
    id: dock

    property var theme
    property var engine

    color: theme ? theme.panelBg : "#141823"

    // Layers are stored bottom-first; the UI shows them top-first. Each map
    // already carries its true index, so the delegate never has to compute the
    // reversal itself.
    readonly property var rows: engine ? engine.layerList.slice().reverse() : []

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // ====================================================================
        // Header: active layer properties.
        // ====================================================================
        Rectangle {
            Layout.fillWidth: true
            implicitHeight: headerColumn.implicitHeight + 16
            color: theme.panelAlt

            Column {
                id: headerColumn
                x: 12
                width: parent.width - 24
                y: 8
                spacing: 6

                Text {
                    width: parent.width
                    text: engine ? engine.activeLayerName : "No layer"
                    color: theme.text
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontMd
                    font.bold: true
                    elide: Text.ElideRight
                }

                Row {
                    width: parent.width
                    spacing: 6

                    Text {
                        width: 46
                        text: "Blend"
                        color: theme.textDim
                        font.family: theme.fontFamily
                        font.pixelSize: theme.fontSm
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    ComboBox {
                        id: blendBox
                        width: parent.width - 52
                        height: 28
                        model: theme ? theme.blendNames : []
                        currentIndex: {
                            var l = engine ? engine.layerList[engine.activeLayerIndex] : null
                            return l ? l.blend : 0
                        }
                        onActivated: engine.setLayerBlend(engine.activeLayerIndex, index)
                    }
                }

                Row {
                    width: parent.width
                    spacing: 6

                    Text {
                        width: 46
                        text: "Opacity"
                        color: theme.textDim
                        font.family: theme.fontFamily
                        font.pixelSize: theme.fontSm
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    Slider {
                        id: opacitySlider
                        width: parent.width - 106
                        from: 0
                        to: 1
                        onMoved: engine.setLayerOpacity(engine.activeLayerIndex, value)
                    }

                    Text {
                        width: 44
                        text: Math.round(opacitySlider.value * 100) + "%"
                        color: theme.text
                        font.family: theme.monoFamily
                        font.pixelSize: theme.fontXs
                        horizontalAlignment: Text.AlignRight
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
            }
        }

        // ====================================================================
        // Layer toolbar.
        // ====================================================================
        Row {
            Layout.fillWidth: true
            height: 36
            spacing: 2

            Repeater {
                model: [
                    { glyph: "+", tip: "New layer", action: "add" },
                    { glyph: "G", tip: "New group", action: "group" },
                    { glyph: "D", tip: "Duplicate", action: "duplicate" },
                    { glyph: "M", tip: "Merge down", action: "merge" },
                    { glyph: "^", tip: "Move up", action: "up" },
                    { glyph: "v", tip: "Move down", action: "down" },
                    { glyph: "x", tip: "Delete", action: "delete" }
                ]
                delegate: Rectangle {
                    width: (dock.width) / 7
                    height: 36
                    color: layerToolMouse.containsMouse ? theme.raised : "transparent"

                    Text {
                        anchors.centerIn: parent
                        text: modelData.glyph
                        color: theme.textDim
                        font.family: theme.fontFamily
                        font.pixelSize: theme.fontMd
                        font.bold: true
                    }

                    MouseArea {
                        id: layerToolMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        onClicked: dock.runLayerAction(modelData.action)
                    }

                    ToolTip.visible: layerToolMouse.containsMouse
                    ToolTip.delay: 500
                    ToolTip.text: modelData.tip
                }
            }
        }

        Rectangle { Layout.fillWidth: true; height: 1; color: theme.divider }

        // ====================================================================
        // Layer list.
        // ====================================================================
        ListView {
            id: layerView
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(contentHeight, dock.height * 0.42)
            clip: true
            model: dock.rows
            boundsBehavior: Flickable.StopAtBounds

            delegate: Rectangle {
                width: layerView.width
                height: 56
                color: engine && engine.activeLayerIndex === modelData.index
                       ? theme.raised : "transparent"

                // Thumbnail, served by the engine's image provider. The binding
                // reads thumbSerial so it reloads when the pixels change.
                Rectangle {
                    x: 8
                    anchors.verticalCenter: parent.verticalCenter
                    width: 44
                    height: 40
                    color: theme.fieldBg
                    border.color: theme.border

                    Image {
                        anchors.fill: parent
                        anchors.margins: 2
                        fillMode: Image.PreserveAspectFit
                        cache: false
                        source: (engine && engine.imageProviderReady && engine.thumbSerial >= 0)
                                ? modelData.thumbUrl
                                : ""
                    }
                }

                // Name, inline-editable on double click.
                TextField {
                    id: nameField
                    x: 60
                    y: 6
                    width: parent.width - 156
                    height: 22
                    text: modelData.name
                    color: theme.text
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontSm
                    background: Rectangle { color: "transparent" }
                    selectByMouse: true
                    onEditingFinished: engine.renameLayer(modelData.index, text)
                }

                // Meta line: blend, opacity, stroke count, memory.
                Text {
                    x: 60
                    y: 30
                    width: parent.width - 156
                    text: modelData.blendName + "  " + Math.round(modelData.opacity * 100)
                          + "%  -  " + modelData.strokes + " strokes  -  "
                          + theme.bytes(modelData.bytes)
                    color: theme.textFaint
                    font.family: theme.monoFamily
                    font.pixelSize: theme.fontXs
                    elide: Text.ElideRight
                }

                // Flag chips: group, mask, reference, text, alpha-lock.
                Row {
                    x: 60
                    y: 42
                    spacing: 3
                    visible: modelData.isGroup || modelData.isMask || modelData.isReference
                             || modelData.isTextLayer || modelData.alphaLocked
                    Repeater {
                        model: dock.flagsFor(modelData)
                        delegate: Rectangle {
                            width: 40
                            height: 12
                            radius: 2
                            color: theme.fieldBg
                            Text {
                                anchors.centerIn: parent
                                text: modelData
                                color: theme.textFaint
                                font.family: theme.fontFamily
                                font.pixelSize: 7
                            }
                        }
                    }
                }

                // Per-row controls.
                Column {
                    anchors.right: parent.right
                    anchors.rightMargin: 8
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2

                    Row {
                        spacing: 2
                        // Visibility.
                        Rectangle {
                            width: 22
                            height: 18
                            color: "transparent"
                            Text {
                                anchors.centerIn: parent
                                text: modelData.visible ? "O" : "-"
                                color: modelData.visible ? theme.text : theme.textFaint
                                font.pixelSize: 12
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: engine.setLayerVisible(modelData.index,
                                                                  !modelData.visible)
                            }
                        }
                        // Lock.
                        Rectangle {
                            width: 22
                            height: 18
                            color: "transparent"
                            Text {
                                anchors.centerIn: parent
                                text: modelData.locked ? "L" : "u"
                                color: modelData.locked ? theme.warning : theme.textFaint
                                font.pixelSize: 12
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: engine.setLayerLocked(modelData.index,
                                                                 !modelData.locked)
                            }
                        }
                    }

                    Row {
                        spacing: 2
                        // Alpha lock.
                        Rectangle {
                            width: 22
                            height: 18
                            color: "transparent"
                            Text {
                                anchors.centerIn: parent
                                text: "A"
                                color: modelData.alphaLocked ? theme.accent : theme.textFaint
                                font.pixelSize: 11
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: engine.setLayerAlphaLocked(modelData.index,
                                                                      !modelData.alphaLocked)
                            }
                        }
                        // Clip to the layer below.
                        Rectangle {
                            width: 22
                            height: 18
                            color: "transparent"
                            Text {
                                anchors.centerIn: parent
                                text: "C"
                                color: modelData.isMask ? theme.info : theme.textFaint
                                font.pixelSize: 11
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: engine.setLayerMask(modelData.index,
                                                               !modelData.isMask)
                            }
                        }
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    anchors.rightMargin: 100
                    z: -1
                    onClicked: engine.setActiveLayerIndex(modelData.index)
                }
            }
        }

        Rectangle { Layout.fillWidth: true; height: 1; color: theme.divider }

        // ====================================================================
        // Undo / redo + history.
        // ====================================================================
        Row {
            Layout.fillWidth: true
            height: 34
            spacing: 6
            leftPadding: 10

            Button {
                width: 74
                height: 28
                text: "Undo"
                enabled: engine && engine.canUndo
                onClicked: engine.undo()
                ToolTip.visible: hovered
                ToolTip.text: engine ? engine.undoLabel : ""
            }
            Button {
                width: 74
                height: 28
                text: "Redo"
                enabled: engine && engine.canRedo
                onClicked: engine.redo()
                ToolTip.visible: hovered
                ToolTip.text: engine ? engine.redoLabel : ""
            }
            Text {
                text: engine ? engine.layerMemory.toFixed(0) + " MB" : ""
                color: theme.textFaint
                font.family: theme.monoFamily
                font.pixelSize: theme.fontXs
                anchors.verticalCenter: parent.verticalCenter
            }
        }

        ListView {
            id: historyView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: engine ? engine.history : []
            boundsBehavior: Flickable.StopAtBounds

            delegate: Rectangle {
                width: historyView.width
                height: 26
                color: modelData.position
                       ? theme.raised
                       : (modelData.future ? "transparent" : theme.panelBg)
                opacity: modelData.future ? 0.45 : 1.0

                Text {
                    x: 12
                    anchors.verticalCenter: parent.verticalCenter
                    text: (modelData.merged ? "* " : "")
                          + (modelData.macro ? "[+] " : "")
                          + modelData.label
                    color: modelData.position ? theme.accent : theme.textDim
                    font.family: theme.fontFamily
                    font.pixelSize: theme.fontXs
                    elide: Text.ElideRight
                    width: parent.width - 70
                }

                Text {
                    anchors.right: parent.right
                    anchors.rightMargin: 12
                    anchors.verticalCenter: parent.verticalCenter
                    text: theme.bytes(modelData.bytes)
                    color: theme.textFaint
                    font.family: theme.monoFamily
                    font.pixelSize: 9
                }

                MouseArea {
                    anchors.fill: parent
                    onClicked: engine.jumpHistory(modelData.index)
                }
            }
        }
    }

    // Runs a layer-toolbar action. Kept as one switch so the Repeater stays
    // declarative and there is a single place to read the intent of each button.
    function runLayerAction(action) {
        switch (action) {
        case "add": engine.addLayer(""); break
        case "group": engine.addGroup(""); break
        case "duplicate": engine.duplicateActiveLayer(); break
        case "merge": engine.mergeLayerDown(engine.activeLayerIndex); break
        case "up": engine.moveActiveLayer(1); break
        case "down": engine.moveActiveLayer(-1); break
        case "delete": engine.removeActiveLayer(); break
        }
    }

    // Builds the short flag labels shown under a layer name.
    function flagsFor(m) {
        var out = []
        if (m.isGroup) out.push("GROUP")
        if (m.isMask) out.push("MASK")
        if (m.isReference) out.push("REF")
        if (m.isTextLayer) out.push("TEXT")
        if (m.alphaLocked) out.push("A-LOCK")
        return out
    }

    // Keep the header in step with the engine.
    Connections {
        target: engine
        function onLayersChanged() {
            var l = engine.layerList[engine.activeLayerIndex]
            if (l) {
                blendBox.currentIndex = l.blend
                if (!opacitySlider.pressed)
                    opacitySlider.value = l.opacity
            }
        }
        function onActiveLayerChanged() {
            var l = engine.layerList[engine.activeLayerIndex]
            if (l) {
                blendBox.currentIndex = l.blend
                if (!opacitySlider.pressed)
                    opacitySlider.value = l.opacity
            }
        }
    }
}
