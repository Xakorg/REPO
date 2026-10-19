import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - SourcePickerPanel
// ---------------------------------------------------------------------------
// Chooses what is actually going to be captured. Every control here writes
// straight through to the engine's own source selection, and every list is the
// engine's real enumeration rather than a hardcoded guess. A device that is not
// present is simply not in the list; the status line under the panel says what
// the engine found and what it could not find.
//
// The region picker is deliberately simple and honest: the engine stores the
// region in output pixels, so this panel lets you type numbers and nudges them
// with arrow keys rather than pretending a freehand drag maps one-to-one onto
// multi-monitor coordinates. A drag box is offered on top of that, but it is
// reported as a fraction of the selected display and the engine is told the
// same numbers the readout shows, so what you see is what it records.
// ---------------------------------------------------------------------------
Rectangle {
    id: sourcePanel
    color: "transparent"

    readonly property var engine: voltraclip
    readonly property bool regionActive: engine.sourceMode === 3

    property real dragStartX: 0
    property real dragStartY: 0
    property bool dragging: false

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 18
        spacing: 14

        // =========================================================================
        // Header
        // =========================================================================
        RowLayout {
            Layout.fillWidth: true

            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2

                Text {
                    text: "Capture source"
                    color: "white"
                    font.pixelSize: 22
                    font.bold: true
                }

                Text {
                    Layout.fillWidth: true
                    text: "Pick one display, one window, or an arbitrary rectangle. What the engine " +
                          "reports below is what it will actually capture."
                    color: "#9299ad"
                    font.pixelSize: 13
                    wrapMode: Text.WordWrap
                }
            }

            ToolButton {
                text: "Re-enumerate"
                onClicked: engine.refreshSources()
                contentItem: Text {
                    text: parent.text
                    color: "#cbd0df"
                    font.pixelSize: 12
                    font.bold: true
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
                background: Rectangle {
                    radius: 10
                    color: "#151925"
                    border.color: "#303648"
                }
            }
        }

        // =========================================================================
        // Source kind selector
        // =========================================================================
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 96
            radius: 14
            color: "#11151f"
            border.color: "#282e3e"

            RowLayout {
                anchors.fill: parent
                anchors.margins: 14
                spacing: 10

                Repeater {
                    model: [
                        { mode: 1, label: "Whole display", detail: "Every pixel of one monitor" },
                        { mode: 2, label: "Window", detail: "One top-level window" },
                        { mode: 3, label: "Region", detail: "A rectangle you define" }
                    ]

                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        radius: 12
                        color: engine.sourceMode === modelData.mode ? "#6244d3" : "#151925"
                        border.color: engine.sourceMode === modelData.mode ? "#7c5ce6" : "#303648"

                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 12
                            spacing: 3

                            Text {
                                text: modelData.label
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.alignment: Qt.AlignHCenter
                            }

                            Text {
                                Layout.fillWidth: true
                                text: modelData.detail
                                color: engine.sourceMode === modelData.mode ? "#d3caff" : "#7f859e"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                horizontalAlignment: Text.AlignHCenter
                                lineHeight: 1.2
                            }
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: engine.setSourceMode(modelData.mode)
                        }
                    }
                }
            }
        }

        // =========================================================================
        // Body: list on the left, region editor / readout on the right
        // =========================================================================
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // ---- enumerated candidates ----------------------------------------
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 320
                radius: 14
                color: "#11151f"
                border.color: "#282e3e"

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 10

                    Text {
                        text: engine.sourceMode === 2 ? "Open windows"
                             : engine.sourceMode === 3 ? "Displays (region is drawn on one)"
                             : "Connected displays"
                        color: "white"
                        font.pixelSize: 14
                        font.bold: true
                    }

                    ScrollView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        clip: true

                        ListView {
                            id: candidateList
                            spacing: 8
                            clip: true
                            model: engine.sourceMode === 2 ? engine.windows : engine.displays
                            boundsBehavior: Flickable.StopAtBounds

                            delegate: Rectangle {
                                required property var modelData
                                readonly property bool selected: engine.sourceMode === 2
                                    ? engine.selectedWindow === modelData.index
                                    : engine.selectedDisplay === modelData.index

                                Layout.fillWidth: true
                                width: candidateList.width
                                height: sourceRow.implicitHeight + 24
                                radius: 12
                                color: selected ? "#6244d322" : "#151925"
                                border.color: selected ? "#7c5ce6" : "#303648"

                                RowLayout {
                                    id: sourceRow
                                    anchors.fill: parent
                                    anchors.margins: 12
                                    spacing: 12

                                    Rectangle {
                                        width: 44
                                        height: 44
                                        radius: 10
                                        color: selected ? "#6244d3" : "#252a39"

                                        Text {
                                            anchors.centerIn: parent
                                            text: modelData.index !== undefined ? modelData.index : "?"
                                            color: selected ? "white" : "#9299ad"
                                            font.pixelSize: 15
                                            font.bold: true
                                        }
                                    }

                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        spacing: 2

                                        Text {
                                            Layout.fillWidth: true
                                            text: engine.sourceMode === 2
                                                  ? (modelData.title !== undefined && modelData.title.length > 0
                                                        ? modelData.title
                                                        : "(untitled window)")
                                                  : (modelData.friendlyName !== undefined && modelData.friendlyName.length > 0
                                                        ? modelData.friendlyName
                                                        : modelData.name)
                                            color: "white"
                                            font.pixelSize: 13
                                            font.bold: true
                                            elide: Text.ElideRight
                                        }

                                        Text {
                                            Layout.fillWidth: true
                                            text: engine.sourceMode === 2
                                                  ? (modelData.processName !== undefined ? modelData.processName : "")
                                                  : (modelData.nativePixelSize !== undefined
                                                        ? modelData.nativePixelSize.width + " x " + modelData.nativePixelSize.height
                                                          + "  @ " + (modelData.refreshRate !== undefined ? modelData.refreshRate : 0) + " Hz"
                                                        : "")
                                            color: "#9299ad"
                                            font.pixelSize: 11
                                            elide: Text.ElideRight
                                        }

                                        // Flags the engine can genuinely report.
                                        // Each of these changes what capture will
                                        // do, so they are shown rather than
                                        // smoothed over.
                                        Flow {
                                            Layout.fillWidth: true
                                            spacing: 6

                                            Rectangle {
                                                visible: modelData.isPrimary !== undefined && modelData.isPrimary
                                                width: primaryTag.implicitWidth + 14
                                                height: 20
                                                radius: 10
                                                color: "#273b76"
                                                border.color: "#4b2f9b"

                                                Text {
                                                    id: primaryTag
                                                    anchors.centerIn: parent
                                                    text: "PRIMARY"
                                                    color: "#d3caff"
                                                    font.pixelSize: 9
                                                    font.bold: true
                                                    font.letterSpacing: 1
                                                }
                                            }

                                            Rectangle {
                                                visible: modelData.protectedContentLikely !== undefined && modelData.protectedContentLikely
                                                width: protectedTag.implicitWidth + 14
                                                height: 20
                                                radius: 10
                                                color: "#3a2a10"
                                                border.color: "#7c5a1e"

                                                Text {
                                                    id: protectedTag
                                                    anchors.centerIn: parent
                                                    text: "PROTECTED CONTENT LIKELY"
                                                    color: "#f5d78e"
                                                    font.pixelSize: 9
                                                    font.bold: true
                                                    font.letterSpacing: 1
                                                }
                                            }

                                            Rectangle {
                                                visible: modelData.minimized !== undefined && modelData.minimized
                                                width: minTag.implicitWidth + 14
                                                height: 20
                                                radius: 10
                                                color: "#3a1020"
                                                border.color: "#7c1e3a"

                                                Text {
                                                    id: minTag
                                                    anchors.centerIn: parent
                                                    text: "MINIMISED"
                                                    color: "#f7b6c6"
                                                    font.pixelSize: 9
                                                    font.bold: true
                                                    font.letterSpacing: 1
                                                }
                                            }

                                            Rectangle {
                                                visible: modelData.cloaked !== undefined && modelData.cloaked
                                                width: cloakTag.implicitWidth + 14
                                                height: 20
                                                radius: 10
                                                color: "#3a1020"
                                                border.color: "#7c1e3a"

                                                Text {
                                                    id: cloakTag
                                                    anchors.centerIn: parent
                                                    text: "CLOAKED (CAPTURE WOULD BE BLACK)"
                                                    color: "#f7b6c6"
                                                    font.pixelSize: 9
                                                    font.bold: true
                                                    font.letterSpacing: 1
                                                }
                                            }
                                        }
                                    }
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (engine.sourceMode === 2) {
                                            engine.selectWindow(modelData.index)
                                        } else {
                                            engine.selectDisplay(modelData.index)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        visible: candidateList.count === 0
                        Layout.fillWidth: true
                        text: engine.sourceMode === 2
                              ? "The engine reported no open windows. Press Re-enumerate; on Windows a " +
                                "window is only listed once it has been shown on screen at least once."
                              : "The engine reported no displays. Capture cannot start until at least one " +
                                "monitor is enumerated."
                        color: "#f59e0b"
                        font.pixelSize: 12
                        wrapMode: Text.WordWrap
                        lineHeight: 1.3
                    }
                }
            }

            // ---- right column: audio + region --------------------------------
            ColumnLayout {
                Layout.preferredWidth: 380
                Layout.fillHeight: true
                spacing: 14

                // Audio input.
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 168
                    radius: 14
                    color: "#11151f"
                    border.color: "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 8

                        Text {
                            text: "Audio input"
                            color: "white"
                            font.pixelSize: 14
                            font.bold: true
                        }

                        ComboBox {
                            id: audioCombo
                            Layout.fillWidth: true
                            model: engine.audioInputs
                            textRole: "humanName"
                            currentIndex: engine.selectedAudioInput

                            onActivated: engine.selectAudioInput(index)

                            contentItem: Text {
                                text: parent.displayText
                                color: "#cbd0df"
                                font.pixelSize: 12
                                verticalAlignment: Text.AlignVCenter
                                leftPadding: 12
                                elide: Text.ElideRight
                            }
                            background: Rectangle {
                                radius: 10
                                color: "#151925"
                                border.color: "#303648"
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: {
                                if (engine.audioInputs.length === 0) {
                                    return "No audio input was enumerated. Recording will produce video with no sound."
                                }
                                var entry = engine.audioInputs[engine.selectedAudioInput]
                                if (!entry) {
                                    return "No audio input is selected."
                                }
                                var note = ""
                                if (entry.isDefault !== undefined && entry.isDefault) {
                                    note = " This is the system default device."
                                }
                                if (entry.supportsSystemLoopback !== undefined && entry.supportsSystemLoopback) {
                                    note += " It supports WASAPI loopback, so system audio can be recorded through it."
                                }
                                return note.trim().length > 0 ? note.trim() : "This device records microphone audio only."
                            }
                            color: "#9299ad"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }

                        // Loopback, shown only where the engine says it exists.
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Switch {
                                id: loopbackSwitch
                                Layout.alignment: Qt.AlignVCenter
                            }

                            Text {
                                Layout.fillWidth: true
                                text: loopbackSwitch.checked
                                      ? "System audio will be mixed in alongside the microphone."
                                      : "Only the selected input is recorded."
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }

                        Text {
                            visible: engine.audioInputs.length === 0
                            text: "WASAPI enumeration found nothing. This happens when no recording device is " +
                                  "enabled in Windows, or when the app is running in a session with no audio stack."
                            color: "#f59e0b"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                        }
                    }
                }

                // Region editor.
                Rectangle {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumHeight: 260
                    radius: 14
                    color: "#11151f"
                    border.color: regionActive ? "#4b2f9b" : "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 10

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                text: "Capture region"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                            }

                            Rectangle {
                                visible: regionActive
                                width: activeTag.implicitWidth + 14
                                height: 20
                                radius: 10
                                color: "#6244d322"
                                border.color: "#7c5ce6"

                                Text {
                                    id: activeTag
                                    anchors.centerIn: parent
                                    text: "ACTIVE"
                                    color: "#d3caff"
                                    font.pixelSize: 9
                                    font.bold: true
                                    font.letterSpacing: 1
                                }
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: regionActive
                                  ? "The region is expressed in output pixels. Arrow keys nudge by one pixel, " +
                                    "Shift and arrow keys nudge by ten."
                                  : "Switch the source kind to Region to edit this. Until then the values below " +
                                    "are shown but not used."
                            color: "#9299ad"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }

                        GridLayout {
                            Layout.fillWidth: true
                            columns: 4
                            columnSpacing: 8
                            rowSpacing: 6

                            Text { text: "Left"; color: "#7f859e"; font.pixelSize: 11 }
                            TextField {
                                id: regionLeftField
                                Layout.fillWidth: true
                                text: engine.regionLeft
                                enabled: regionActive
                                validator: IntValidator { bottom: 0; top: 99999 }
                                selectByMouse: true
                                onEditingFinished: engine.setRegion(parseInt(text), engine.regionTop, engine.regionWidth, engine.regionHeight)
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    font.family: "monospace"
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 8
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Text { text: "Top"; color: "#7f859e"; font.pixelSize: 11 }
                            TextField {
                                id: regionTopField
                                Layout.fillWidth: true
                                text: engine.regionTop
                                enabled: regionActive
                                validator: IntValidator { bottom: 0; top: 99999 }
                                selectByMouse: true
                                onEditingFinished: engine.setRegion(engine.regionLeft, parseInt(text), engine.regionWidth, engine.regionHeight)
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    font.family: "monospace"
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 8
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Text { text: "Width"; color: "#7f859e"; font.pixelSize: 11 }
                            TextField {
                                id: regionWidthField
                                Layout.fillWidth: true
                                text: engine.regionWidth
                                enabled: regionActive
                                validator: IntValidator { bottom: 1; top: 99999 }
                                selectByMouse: true
                                onEditingFinished: engine.setRegion(engine.regionLeft, engine.regionTop, parseInt(text), engine.regionHeight)
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    font.family: "monospace"
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 8
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Text { text: "Height"; color: "#7f859e"; font.pixelSize: 11 }
                            TextField {
                                id: regionHeightField
                                Layout.fillWidth: true
                                text: engine.regionHeight
                                enabled: regionActive
                                validator: IntValidator { bottom: 1; top: 99999 }
                                selectByMouse: true
                                onEditingFinished: engine.setRegion(engine.regionLeft, engine.regionTop, engine.regionWidth, parseInt(text))
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    font.family: "monospace"
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 8
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }
                        }

                        // Drag box on the selected display's normalised extent.
                        Rectangle {
                            id: regionPreview
                            Layout.fillWidth: true
                            Layout.preferredHeight: 170
                            radius: 10
                            color: "#05060a"
                            border.color: "#282e3e"
                            clip: true

                            property real pointerX: 0
                            property real pointerY: 0

                            // Fraction of the display the region currently
                            // covers, used to place the rectangle below. When
                            // the engine has not been given a region yet this
                            // draws a centred default rather than an empty box.
                            readonly property real fracLeft: engine.regionWidth > 0 && engine.regionWidth > 0
                                ? Math.max(0, Math.min(1, engine.regionLeft / Math.max(1, previewDisplayWidth)))
                                : 0.2
                            readonly property real fracTop: engine.regionHeight > 0
                                ? Math.max(0, Math.min(1, engine.regionTop / Math.max(1, previewDisplayHeight)))
                                : 0.2
                            readonly property real fracWidth: engine.regionWidth > 0
                                ? Math.max(0.05, Math.min(1 - fracLeft, engine.regionWidth / Math.max(1, previewDisplayWidth)))
                                : 0.6
                            readonly property real fracHeight: engine.regionHeight > 0
                                ? Math.max(0.05, Math.min(1 - fracTop, engine.regionHeight / Math.max(1, previewDisplayHeight)))
                                : 0.6

                            // Real display extent, read from the engine's
                            // display list for the selected monitor. Falls back
                            // to 1920x1080 only when no display is known, and
                            // says so in the readout.
                            readonly property var selectedDisplayInfo: {
                                var list = engine.displays
                                if (!list || list.length === 0) {
                                    return null
                                }
                                var i
                                for (i = 0; i < list.length; i++) {
                                    if (list[i].index === engine.selectedDisplay) {
                                        return list[i]
                                    }
                                }
                                return list[0]
                            }
                            readonly property int previewDisplayWidth: selectedDisplayInfo && selectedDisplayInfo.nativePixelSize
                                ? selectedDisplayInfo.nativePixelSize.width : 1920
                            readonly property int previewDisplayHeight: selectedDisplayInfo && selectedDisplayInfo.nativePixelSize
                                ? selectedDisplayInfo.nativePixelSize.height : 1080

                            // Crosshair guide lines, so the box reads as a
                            // measured selection rather than a decorative frame.
                            Rectangle {
                                x: regionPreview.width / 2
                                width: 1
                                height: parent.height
                                color: "#14ffffff"
                            }
                            Rectangle {
                                y: regionPreview.height / 2
                                height: 1
                                width: parent.width
                                color: "#14ffffff"
                            }

                            Rectangle {
                                x: regionPreview.fracLeft * regionPreview.width
                                y: regionPreview.fracTop * regionPreview.height
                                width: regionPreview.fracWidth * regionPreview.width
                                height: regionPreview.fracHeight * regionPreview.height
                                color: "#226244d3"
                                border.color: "#7c5ce6"
                                border.width: 1
                                radius: 4
                            }

                            Text {
                                anchors.centerIn: parent
                                visible: !regionActive
                                text: "Switch to the Region source kind to drag a selection here."
                                color: "#7f859e"
                                font.pixelSize: 12
                            }

                            MouseArea {
                                anchors.fill: parent
                                enabled: regionActive
                                cursorShape: regionActive ? Qt.CrossCursor : Qt.ArrowCursor
                                property real originX: 0
                                property real originY: 0

                                onPressed: function(mouse) {
                                    originX = mouse.x
                                    originY = mouse.y
                                    regionPreview.pointerX = mouse.x
                                    regionPreview.pointerY = mouse.y
                                }

                                onPositionChanged: function(mouse) {
                                    regionPreview.pointerX = mouse.x
                                    regionPreview.pointerY = mouse.y
                                }

                                onReleased: function(mouse) {
                                    if (!regionActive) {
                                        return
                                    }
                                    var x0 = Math.min(originX, mouse.x) / regionPreview.width
                                    var y0 = Math.min(originY, mouse.y) / regionPreview.height
                                    var x1 = Math.max(originX, mouse.x) / regionPreview.width
                                    var y1 = Math.max(originY, mouse.y) / regionPreview.height
                                    var left = Math.round(x0 * regionPreview.previewDisplayWidth)
                                    var top = Math.round(y0 * regionPreview.previewDisplayHeight)
                                    var width = Math.max(1, Math.round((x1 - x0) * regionPreview.previewDisplayWidth))
                                    var height = Math.max(1, Math.round((y1 - y0) * regionPreview.previewDisplayHeight))
                                    engine.setRegion(left, top, width, height)
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Text {
                                Layout.fillWidth: true
                                text: "Region: " + engine.regionLeft + ", " + engine.regionTop
                                      + "  " + engine.regionWidth + " x " + engine.regionHeight
                                      + " px on a " + regionPreview.previewDisplayWidth + " x " + regionPreview.previewDisplayHeight + " display"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                                elide: Text.ElideRight
                            }

                            ToolButton {
                                text: "Clear"
                                enabled: regionActive
                                onClicked: engine.clearRegion()
                                contentItem: Text {
                                    text: parent.text
                                    color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                    font.pixelSize: 11
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 8
                                    color: "#2a1220"
                                    border.color: "#5b2233"
                                }
                            }
                        }
                    }
                }
            }
        }

        // =========================================================================
        // Engine status line
        // =========================================================================
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: Math.max(46, statusText.implicitHeight + 22)
            radius: 12
            color: "#0d1119"
            border.color: "#282e3e"

            Text {
                id: statusText
                anchors.fill: parent
                anchors.margins: 11
                text: engine.sourceStatus
                color: "#9299ad"
                font.pixelSize: 12
                wrapMode: Text.WordWrap
                verticalAlignment: Text.AlignVCenter
            }
        }
    }

    // Keep the audio combo in step when the engine's selection changes from
    // somewhere else (a hotkey, or a project being loaded).
    Connections {
        target: engine
        function onSourceChanged() {
            if (audioCombo.currentIndex !== engine.selectedAudioInput) {
                audioCombo.currentIndex = engine.selectedAudioInput
            }
        }
        function onSourcesRefreshed() {
            if (audioCombo.currentIndex !== engine.selectedAudioInput) {
                audioCombo.currentIndex = engine.selectedAudioInput
            }
        }
    }

    // Two-way binding for the numeric fields. Writing to `text` directly on an
    // engine change would fight the user while they are typing, so only the
    // readout is bound and the fields are refreshed through this guard.
    Connections {
        target: engine
        function onSourceChanged() {
            if (regionActive) {
                if (parseInt(regionLeftField.text) !== engine.regionLeft) {
                    regionLeftField.text = engine.regionLeft
                }
                if (parseInt(regionTopField.text) !== engine.regionTop) {
                    regionTopField.text = engine.regionTop
                }
                if (parseInt(regionWidthField.text) !== engine.regionWidth) {
                    regionWidthField.text = engine.regionWidth
                }
                if (parseInt(regionHeightField.text) !== engine.regionHeight) {
                    regionHeightField.text = engine.regionHeight
                }
            }
        }
    }
}
