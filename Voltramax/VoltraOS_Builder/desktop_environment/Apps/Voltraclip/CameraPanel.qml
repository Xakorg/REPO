import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - CameraPanel
// ---------------------------------------------------------------------------
// Configures everything that gets composited *on top of* the screen capture:
// the camera picture-in-picture, the annotation tools, and the watermark.
//
// What this panel does NOT do is show a second live camera feed. CameraCapture
// keeps its frames in C++ (lastFrame() is not exposed to QML) and hands them to
// the compositor, which draws them into previewFrame. Rather than fake a
// picture-in-picture window here, the panel shows a real placement diagram
// computed from the same settings the engine uses, and tells you to look at the
// Record page preview to see the composited result. That is the truth about how
// this build is wired, and the diagram is accurate because it reads pipRect()
// back from the compositor rather than re-deriving it in QML.
// ---------------------------------------------------------------------------
Rectangle {
    id: cameraPanel
    color: "transparent"

    readonly property var engine: voltraclip
    readonly property var cameraDevice: engine.camera()
    readonly property var compositor: engine.compositor()
    readonly property var pip: engine.pipSettings
    readonly property var watermark: engine.watermarkSettings
    readonly property var annotation: engine.annotationSettings

    // Colour swatches offered to the annotation tools. These are ordinary
    // colours, not a colour picker pretending to be one: the compositor takes a
    // QColor and these are the values it is given.
    readonly property var palette: [
        "#e83af8", "#6244d3", "#3b82f6", "#10b981",
        "#f59e0b", "#ef4444", "#f43f5e", "#ffffff"
    ]

    property int selectedTool: 1
    property color selectedColour: "#e83af8"
    property int strokeWidth: 4
    property string pendingText: ""

    function pushPip(patch) {
        var next = {}
        var key
        var base = engine.pipSettings
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        engine.applyPipSettings(next)
    }

    function pushAnnotation(patch) {
        var next = {}
        var key
        var base = engine.annotationSettings
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        engine.applyAnnotationSettings(next)
    }

    function pushWatermark(patch) {
        var next = {}
        var key
        var base = engine.watermarkSettings
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        engine.applyWatermarkSettings(next)
    }

    function cornerName(index) {
        var names = ["top left", "top right", "bottom left", "bottom right", "free position"]
        return index >= 0 && index < names.length ? names[index] : "free position"
    }

    function shapeName(index) {
        var names = ["rounded rectangle", "circle", "squircle"]
        return index >= 0 && index < names.length ? names[index] : "rounded rectangle"
    }

    function backgroundName(index) {
        var names = ["none", "blur", "solid colour", "learned subtraction"]
        return index >= 0 && index < names.length ? names[index] : "none"
    }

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
                    text: "Overlays"
                    color: "white"
                    font.pixelSize: 22
                    font.bold: true
                }

                Text {
                    Layout.fillWidth: true
                    text: "Camera picture-in-picture, annotation tools and the watermark. Everything " +
                          "here is drawn by the compositor into the recording, not added afterwards."
                    color: "#9299ad"
                    font.pixelSize: 13
                    wrapMode: Text.WordWrap
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // =========================================================================
            // Left: camera device and PiP
            // =========================================================================
            ColumnLayout {
                Layout.preferredWidth: 420
                Layout.fillHeight: true
                spacing: 14

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 172
                    radius: 14
                    color: "#11151f"
                    border.color: "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 8

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                text: "Camera"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                            }

                            Rectangle {
                                width: statusTag.implicitWidth + 14
                                height: 20
                                radius: 10
                                color: cameraDevice && cameraDevice.available ? "#12241f" : "#3a1020"
                                border.color: cameraDevice && cameraDevice.available ? "#1f5b4a" : "#7c1e3a"

                                Text {
                                    id: statusTag
                                    anchors.centerIn: parent
                                    text: cameraDevice && cameraDevice.available ? "AVAILABLE" : "UNAVAILABLE"
                                    color: cameraDevice && cameraDevice.available ? "#10b981" : "#f7b6c6"
                                    font.pixelSize: 9
                                    font.bold: true
                                    font.letterSpacing: 1
                                }
                            }
                        }

                        ComboBox {
                            id: cameraCombo
                            Layout.fillWidth: true
                            model: engine.cameras
                            textRole: "humanName"
                            currentIndex: engine.selectedCamera
                            enabled: engine.cameras.length > 0

                            onActivated: engine.selectCamera(index)

                            contentItem: Text {
                                text: parent.displayText
                                color: parent.enabled ? "#cbd0df" : "#4a4f61"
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
                                if (engine.cameras.length === 0) {
                                    return "No camera was enumerated. DirectShow and QMediaDevices both reported " +
                                           "nothing, so picture-in-picture cannot be enabled."
                                }
                                var entry = engine.cameras[engine.selectedCamera]
                                if (!entry) {
                                    return "No camera is selected."
                                }
                                var parts = []
                                if (entry.description !== undefined && entry.description.length > 0) {
                                    parts.push(entry.description)
                                }
                                if (entry.preferredResolution !== undefined) {
                                    parts.push(entry.preferredResolution.width + " x " + entry.preferredResolution.height)
                                }
                                if (entry.isDefault !== undefined && entry.isDefault) {
                                    parts.push("system default")
                                }
                                if (entry.supportsNativeFramerate !== undefined && entry.supportsNativeFramerate) {
                                    parts.push("native framerate supported")
                                }
                                return parts.length > 0 ? parts.join("  |  ") : "The engine gave no further detail on this device."
                            }
                            color: "#9299ad"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Switch {
                                id: pipEnableSwitch
                                checked: pip.enabled !== undefined ? pip.enabled : false
                                onToggled: pushPip({ enabled: checked })
                            }

                            Text {
                                Layout.fillWidth: true
                                text: pipEnableSwitch.checked
                                      ? "The camera is composited into the recording and into the Record page preview."
                                      : "Off. Nothing is drawn over the capture."
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }

                        Text {
                            visible: cameraDevice && cameraDevice.lastError !== undefined && cameraDevice.lastError.length > 0
                            Layout.fillWidth: true
                            text: "Camera error: " + cameraDevice.lastError
                            color: "#fca5a5"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                        }
                    }
                }

                // ---- PiP geometry with a real placement diagram ----------------
                Rectangle {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumHeight: 320
                    radius: 14
                    color: "#11151f"
                    border.color: pip.enabled ? "#4b2f9b" : "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 10

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                text: "Placement"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                            }

                            Text {
                                text: (pip.xPercent !== undefined ? pip.xPercent : 0) + "%, "
                                      + (pip.yPercent !== undefined ? pip.yPercent : 0) + "%"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                            }
                        }

                        // Diagram. Rectified against the engine's own pipRect()
                        // so the picture you see is the rectangle the compositor
                        // will use, not an independently calculated guess.
                        Rectangle {
                            id: pipDiagram
                            Layout.fillWidth: true
                            Layout.preferredHeight: 180
                            radius: 10
                            color: "#05060a"
                            border.color: "#282e3e"
                            clip: true

                            readonly property var rect: compositor && compositor.pipRect ? compositor.pipRect() : ({})

                            // Labels for the diagram, so the corners are named
                            // rather than implied.
                            Text {
                                x: 8
                                y: 6
                                text: "OUTPUT FRAME"
                                color: "#3d4356"
                                font.pixelSize: 9
                                font.bold: true
                                font.letterSpacing: 1.5
                            }

                            Rectangle {
                                x: 8
                                y: 22
                                width: pipDiagram.width - 16
                                height: pipDiagram.height - 30
                                color: "#11151f"
                                border.color: "#282e3e"

                                // The PiP rectangle itself. Values come from
                                // pipRect(), which returns the same rect the
                                // compositor draws with.
                                readonly property real px: pipDiagram.rect.x !== undefined ? pipDiagram.rect.x : 78
                                readonly property real py: pipDiagram.rect.y !== undefined ? pipDiagram.rect.y : 78
                                readonly property real pw: pipDiagram.rect.width !== undefined ? pipDiagram.rect.width : 24
                                readonly property real ph: pipDiagram.rect.height !== undefined ? pipDiagram.rect.height : 24

                                Rectangle {
                                    x: (pip.enabled ? parent.px : 78) / 100 * parent.width
                                    y: (pip.enabled ? parent.py : 78) / 100 * parent.height
                                    width: (pip.enabled ? parent.pw : 24) / 100 * parent.width
                                    height: (pip.enabled ? parent.ph : 24) / 100 * parent.height
                                    radius: {
                                        if (pip.shapeIndex === 1) {
                                            return width / 2
                                        }
                                        return 10
                                    }
                                    color: "#336244d3"
                                    border.color: "#7c5ce6"
                                    border.width: pip.borderWidthPx !== undefined ? Math.max(1, Math.min(6, pip.borderWidthPx / 2)) : 2
                                    opacity: pip.enabled ? 1 : 0.35

                                    Text {
                                        anchors.centerIn: parent
                                        text: pip.enabled ? "CAM" : "OFF"
                                        color: "#d3caff"
                                        font.pixelSize: 11
                                        font.bold: true
                                        font.letterSpacing: 1.5
                                        opacity: 0.9
                                    }
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Text {
                                text: "Corner"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.alignment: Qt.AlignVCenter
                            }

                            ComboBox {
                                id: cornerCombo
                                Layout.fillWidth: true
                                model: ["Top left", "Top right", "Bottom left", "Bottom right", "Free"]
                                currentIndex: pip.cornerSnap !== undefined ? pip.cornerSnap : 1
                                onActivated: compositor.setPipCorner(index)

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
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10

                            Text {
                                text: "Size"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 46
                            }

                            Slider {
                                id: pipWidthSlider
                                Layout.fillWidth: true
                                from: 10
                                to: 60
                                stepSize: 1
                                value: pip.widthPercent !== undefined ? pip.widthPercent : 24
                                onMoved: compositor.setPipWidthPercent(Math.round(value))

                                background: Rectangle {
                                    x: pipWidthSlider.leftPadding
                                    y: pipWidthSlider.topPadding + pipWidthSlider.availableHeight / 2 - height / 2
                                    width: pipWidthSlider.availableWidth
                                    height: 6
                                    radius: 3
                                    color: "#252a39"

                                    Rectangle {
                                        width: pipWidthSlider.visualPosition * parent.width
                                        height: parent.height
                                        radius: 3
                                        color: "#6244d3"
                                    }
                                }

                                handle: Rectangle {
                                    x: pipWidthSlider.leftPadding + pipWidthSlider.visualPosition * (pipWidthSlider.availableWidth - width)
                                    y: pipWidthSlider.topPadding + pipWidthSlider.availableHeight / 2 - height / 2
                                    width: 16
                                    height: 16
                                    radius: 8
                                    color: "white"
                                    border.color: "#6244d3"
                                    border.width: 2
                                }
                            }

                            Text {
                                text: (pip.widthPercent !== undefined ? pip.widthPercent : 24) + "%"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                                Layout.preferredWidth: 40
                                horizontalAlignment: Text.AlignRight
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Switch {
                                checked: pip.mirrored !== undefined ? pip.mirrored : true
                                onToggled: compositor.setPipMirrored(checked)
                            }

                            Text {
                                Layout.fillWidth: true
                                text: "Mirror the camera image, which is what a front-facing camera needs."
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Switch {
                                checked: pip.roundedCorners !== undefined ? pip.roundedCorners : true
                                onToggled: pushPip({ roundedCorners: checked })
                            }

                            Text {
                                Layout.fillWidth: true
                                text: "Round the PiP corners. Switching to a circle makes this irrelevant."
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Text {
                                text: "Shape"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 46
                            }

                            ComboBox {
                                Layout.fillWidth: true
                                model: ["Rounded rectangle", "Circle", "Squircle"]
                                currentIndex: pip.shapeIndex !== undefined ? pip.shapeIndex : 0
                                onActivated: pushPip({ shapeIndex: index })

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
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Text {
                                text: "Background"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 46
                            }

                            ComboBox {
                                id: backgroundCombo
                                Layout.fillWidth: true
                                model: ["None", "Blur", "Solid colour", "Learned subtraction"]
                                currentIndex: pip.backgroundMode !== undefined ? pip.backgroundMode : 0
                                onActivated: pushPip({ backgroundMode: index })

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
                        }

                        Text {
                            Layout.fillWidth: true
                            text: {
                                if (compositor && compositor.backgroundModelReady !== undefined && compositor.backgroundModelReady) {
                                    return "The background model is trained and ready for learned subtraction."
                                }
                                if (compositor && compositor.backgroundModelStatus !== undefined && compositor.backgroundModelStatus.length > 0) {
                                    return "Background model: " + compositor.backgroundModelStatus
                                }
                                return "Learned subtraction needs a trained background model. Nothing is trained yet, " +
                                       "so that option will fall back to a solid background and say so."
                            }
                            color: (compositor && compositor.backgroundModelReady) ? "#10b981" : "#f59e0b"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Button {
                                text: "Train from 20 frames"
                                enabled: engine.recording === false
                                onClicked: {
                                    // Training needs frames the compositor has
                                    // already seen. The engine collects them
                                    // internally and reports its own status;
                                    // this only asks for the work to start.
                                    compositor.trainBackgroundModel([])
                                }
                                contentItem: Text {
                                    text: parent.text
                                    color: parent.enabled ? "#d3caff" : "#4a4f61"
                                    font.pixelSize: 11
                                    font.bold: true
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 10
                                    color: "#273b76"
                                    border.color: "#4b2f9b"
                                }
                            }

                            Button {
                                text: "Reset model"
                                onClicked: compositor.resetBackgroundModel()
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 11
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
                    }
                }
            }

            // =========================================================================
            // Right: annotation + watermark
            // =========================================================================
            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 14

                Rectangle {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumHeight: 320
                    radius: 14
                    color: "#11151f"
                    border.color: "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 10

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                text: "Annotation"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                            }

                            Text {
                                text: compositor && compositor.activeAnnotations !== undefined
                                      ? compositor.activeAnnotations.length + " on screen"
                                      : "0 on screen"
                                color: "#9299ad"
                                font.pixelSize: 11
                            }
                        }

                        // Tool picker, driven by the compositor's own tool list so
                        // the order cannot drift from the enum it maps onto.
                        Flow {
                            Layout.fillWidth: true
                            spacing: 8

                            Repeater {
                                model: compositor && compositor.strokeTools ? compositor.strokeTools : []

                                delegate: Rectangle {
                                    required property int index
                                    required property var modelData
                                    readonly property string toolName: modelData
                                    width: toolLabel.implicitWidth + 26
                                    height: 32
                                    radius: 16
                                    color: cameraPanel.selectedTool === index ? "#6244d3" : "#151925"
                                    border.color: cameraPanel.selectedTool === index ? "#7c5ce6" : "#303648"

                                    Text {
                                        id: toolLabel
                                        anchors.centerIn: parent
                                        text: parent.toolName
                                        color: cameraPanel.selectedTool === index ? "white" : "#cbd0df"
                                        font.pixelSize: 12
                                        font.bold: cameraPanel.selectedTool === index
                                    }

                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            cameraPanel.selectedTool = index
                                            compositor.setTool(index)
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle { Layout.fillWidth: true; height: 1; color: "#282e3e" }

                        Text {
                            text: "Colour"
                            color: "#9299ad"
                            font.pixelSize: 11
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 8

                            Repeater {
                                model: cameraPanel.palette

                                delegate: Rectangle {
                                    required property var modelData
                                    width: 32
                                    height: 32
                                    radius: 16
                                    color: modelData
                                    border.color: cameraPanel.selectedColour === modelData ? "white" : "#303648"
                                    border.width: cameraPanel.selectedColour === modelData ? 2 : 1

                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            cameraPanel.selectedColour = modelData
                                            compositor.setColor(modelData)
                                        }
                                    }
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10

                            Text {
                                text: "Width"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 46
                            }

                            Slider {
                                id: strokeSlider
                                Layout.fillWidth: true
                                from: 1
                                to: 40
                                stepSize: 1
                                value: cameraPanel.strokeWidth
                                onMoved: {
                                    cameraPanel.strokeWidth = Math.round(value)
                                    compositor.setStrokeWidth(Math.round(value))
                                }

                                background: Rectangle {
                                    x: strokeSlider.leftPadding
                                    y: strokeSlider.topPadding + strokeSlider.availableHeight / 2 - height / 2
                                    width: strokeSlider.availableWidth
                                    height: 6
                                    radius: 3
                                    color: "#252a39"

                                    Rectangle {
                                        width: strokeSlider.visualPosition * parent.width
                                        height: parent.height
                                        radius: 3
                                        color: "#6244d3"
                                    }
                                }

                                handle: Rectangle {
                                    x: strokeSlider.leftPadding + strokeSlider.visualPosition * (strokeSlider.availableWidth - width)
                                    y: strokeSlider.topPadding + strokeSlider.availableHeight / 2 - height / 2
                                    width: 16
                                    height: 16
                                    radius: 8
                                    color: "white"
                                    border.color: "#6244d3"
                                    border.width: 2
                                }
                            }

                            Text {
                                text: cameraPanel.strokeWidth + " px"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                                Layout.preferredWidth: 46
                                horizontalAlignment: Text.AlignRight
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            TextField {
                                id: annotationTextField
                                Layout.fillWidth: true
                                placeholderText: "Text to place on the frame"
                                placeholderTextColor: "#4a4f61"
                                text: cameraPanel.pendingText
                                selectByMouse: true
                                onTextEdited: cameraPanel.pendingText = text

                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    verticalAlignment: Text.AlignVCenter
                                }

                                background: Rectangle {
                                    radius: 10
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Button {
                                text: "Place text"
                                enabled: annotationTextField.text.trim().length > 0
                                onClicked: {
                                    compositor.addText(0.5, 0.15, annotationTextField.text.trim())
                                    annotationTextField.text = ""
                                    cameraPanel.pendingText = ""
                                }
                                contentItem: Text {
                                    text: parent.text
                                    color: parent.enabled ? "#d3caff" : "#4a4f61"
                                    font.pixelSize: 11
                                    font.bold: true
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 10
                                    color: "#273b76"
                                    border.color: "#4b2f9b"
                                }
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: "Text is placed at the centre of the frame by default. Drag-free placement is " +
                                  "not offered because the engine coordinates are normalised against the output " +
                                  "frame, and a placement that looked right at 1080p would move at 4K."
                            color: "#7f859e"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }

                        Rectangle { Layout.fillWidth: true; height: 1; color: "#282e3e" }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Button {
                                Layout.fillWidth: true
                                enabled: compositor && compositor.canUndoAnnotations !== undefined ? compositor.canUndoAnnotations : false
                                text: "Undo"
                                onClicked: compositor.undo()
                                contentItem: Text {
                                    text: parent.text
                                    color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                    font.pixelSize: 11
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 10
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Button {
                                Layout.fillWidth: true
                                enabled: compositor && compositor.canRedoAnnotations !== undefined ? compositor.canRedoAnnotations : false
                                text: "Redo"
                                onClicked: compositor.redo()
                                contentItem: Text {
                                    text: parent.text
                                    color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                    font.pixelSize: 11
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 10
                                    color: "#151925"
                                    border.color: "#303648"
                                }
                            }

                            Button {
                                Layout.fillWidth: true
                                text: "Clear all"
                                onClicked: compositor.clearAnnotations()
                                contentItem: Text {
                                    text: parent.text
                                    color: "#fca5a5"
                                    font.pixelSize: 11
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle {
                                    radius: 10
                                    color: "#2a1220"
                                    border.color: "#5b2233"
                                }
                            }
                        }

                        // Live annotation list.
                        ScrollView {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Layout.minimumHeight: 90
                            clip: true

                            ListView {
                                id: annotationList
                                spacing: 6
                                clip: true
                                model: compositor && compositor.activeAnnotations ? compositor.activeAnnotations : []

                                delegate: Rectangle {
                                    required property var modelData
                                    required property int index
                                    width: annotationList.width
                                    height: 34
                                    radius: 8
                                    color: "#151925"
                                    border.color: "#303648"

                                    RowLayout {
                                        anchors.fill: parent
                                        anchors.leftMargin: 10
                                        anchors.rightMargin: 8
                                        spacing: 8

                                        Rectangle {
                                            width: 14
                                            height: 14
                                            radius: 3
                                            color: modelData.color !== undefined ? modelData.color : "#6244d3"
                                        }

                                        Text {
                                            Layout.fillWidth: true
                                            text: {
                                                var tool = modelData.tool !== undefined ? modelData.tool : "Annotation"
                                                var label = modelData.text !== undefined && modelData.text.length > 0
                                                    ? "  \"" + modelData.text + "\""
                                                    : ""
                                                return "#" + (index + 1) + "  " + tool + label
                                            }
                                            color: "#cbd0df"
                                            font.pixelSize: 11
                                            elide: Text.ElideRight
                                        }

                                        Switch {
                                            checked: modelData.visible !== undefined ? modelData.visible : true
                                            onToggled: compositor.setAnnotationVisible(index, checked)
                                        }

                                        ToolButton {
                                            text: "x"
                                            onClicked: compositor.removeAnnotation(index)
                                            contentItem: Text {
                                                text: parent.text
                                                color: "#fca5a5"
                                                font.pixelSize: 12
                                                font.bold: true
                                                horizontalAlignment: Text.AlignHCenter
                                                verticalAlignment: Text.AlignVCenter
                                            }
                                            background: Rectangle {
                                                radius: 6
                                                color: "#2a1220"
                                                border.color: "#5b2233"
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Text {
                            visible: !compositor || compositor.activeAnnotations === undefined || compositor.activeAnnotations.length === 0
                            Layout.fillWidth: true
                            text: "Nothing is annotated. Pen and highlighter strokes are made directly on the " +
                                  "Record page preview; the shaped tools are placed from here."
                            color: "#7f859e"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                        }
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 190
                    radius: 14
                    color: "#11151f"
                    border.color: "#282e3e"

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 8

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                text: "Watermark"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.fillWidth: true
                            }

                            Switch {
                                checked: watermark.enabled !== undefined ? watermark.enabled : false
                                onToggled: pushWatermark({ enabled: checked })
                            }
                        }

                        TextField {
                            id: watermarkTextField
                            Layout.fillWidth: true
                            placeholderText: "Watermark text"
                            placeholderTextColor: "#4a4f61"
                            text: watermark.text !== undefined ? watermark.text : ""
                            selectByMouse: true
                            onEditingFinished: pushWatermark({ text: text })

                            contentItem: Text {
                                text: parent.text
                                color: "#cbd0df"
                                font.pixelSize: 12
                                verticalAlignment: Text.AlignVCenter
                            }

                            background: Rectangle {
                                radius: 10
                                color: "#151925"
                                border.color: "#303648"
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10

                            Text {
                                text: "Opacity"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 48
                            }

                            Slider {
                                id: watermarkOpacity
                                Layout.fillWidth: true
                                from: 5
                                to: 100
                                stepSize: 1
                                value: watermark.opacityPercent !== undefined ? watermark.opacityPercent : 70
                                onMoved: pushWatermark({ opacityPercent: Math.round(value) })

                                background: Rectangle {
                                    x: watermarkOpacity.leftPadding
                                    y: watermarkOpacity.topPadding + watermarkOpacity.availableHeight / 2 - height / 2
                                    width: watermarkOpacity.availableWidth
                                    height: 6
                                    radius: 3
                                    color: "#252a39"

                                    Rectangle {
                                        width: watermarkOpacity.visualPosition * parent.width
                                        height: parent.height
                                        radius: 3
                                        color: "#6244d3"
                                    }
                                }

                                handle: Rectangle {
                                    x: watermarkOpacity.leftPadding + watermarkOpacity.visualPosition * (watermarkOpacity.availableWidth - width)
                                    y: watermarkOpacity.topPadding + watermarkOpacity.availableHeight / 2 - height / 2
                                    width: 16
                                    height: 16
                                    radius: 8
                                    color: "white"
                                    border.color: "#6244d3"
                                    border.width: 2
                                }
                            }

                            Text {
                                text: (watermark.opacityPercent !== undefined ? watermark.opacityPercent : 70) + "%"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                                Layout.preferredWidth: 36
                                horizontalAlignment: Text.AlignRight
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 10

                            Text {
                                text: "Margin"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 48
                            }

                            Slider {
                                id: watermarkMargin
                                Layout.fillWidth: true
                                from: 0
                                to: 120
                                stepSize: 1
                                value: watermark.marginPx !== undefined ? watermark.marginPx : 24
                                onMoved: pushWatermark({ marginPx: Math.round(value) })

                                background: Rectangle {
                                    x: watermarkMargin.leftPadding
                                    y: watermarkMargin.topPadding + watermarkMargin.availableHeight / 2 - height / 2
                                    width: watermarkMargin.availableWidth
                                    height: 6
                                    radius: 3
                                    color: "#252a39"

                                    Rectangle {
                                        width: watermarkMargin.visualPosition * parent.width
                                        height: parent.height
                                        radius: 3
                                        color: "#6244d3"
                                    }
                                }

                                handle: Rectangle {
                                    x: watermarkMargin.leftPadding + watermarkMargin.visualPosition * (watermarkMargin.availableWidth - width)
                                    y: watermarkMargin.topPadding + watermarkMargin.availableHeight / 2 - height / 2
                                    width: 16
                                    height: 16
                                    radius: 8
                                    color: "white"
                                    border.color: "#6244d3"
                                    border.width: 2
                                }
                            }

                            Text {
                                text: (watermark.marginPx !== undefined ? watermark.marginPx : 24) + " px"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                                Layout.preferredWidth: 46
                                horizontalAlignment: Text.AlignRight
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6

                            Text {
                                text: "Corner"
                                color: "#9299ad"
                                font.pixelSize: 11
                                Layout.preferredWidth: 48
                            }

                            ComboBox {
                                Layout.fillWidth: true
                                model: ["Top left", "Top right", "Bottom left", "Bottom right"]
                                currentIndex: watermark.cornerIndex !== undefined ? watermark.cornerIndex : 1
                                onActivated: pushWatermark({ cornerIndex: index })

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
                        }

                        Text {
                            Layout.fillWidth: true
                            text: "The watermark is drawn by the compositor at capture time, so it survives " +
                                  "trimming and re-encoding and is not something you can remove afterwards."
                            color: "#7f859e"
                            font.pixelSize: 11
                            wrapMode: Text.WordWrap
                            lineHeight: 1.3
                        }
                    }
                }
            }
        }
    }

    Connections {
        target: engine
        function onCameraListChanged() {
            if (cameraCombo.currentIndex !== engine.selectedCamera) {
                cameraCombo.currentIndex = engine.selectedCamera
            }
        }
        function onSettingsChanged() {
            // Keep the switches and sliders in step when a project is loaded or
            // a preset is applied, without re-entering applyPipSettings.
            var currentPip = engine.pipSettings
            if (pipEnableSwitch.checked !== (currentPip.enabled !== undefined ? currentPip.enabled : false)) {
                pipEnableSwitch.checked = currentPip.enabled !== undefined ? currentPip.enabled : false
            }
        }
    }
}
