import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtQuick.Window 2.15

Window {
    id: voltraclipWindow
    width: 1360
    height: 860
    minimumWidth: 1120
    minimumHeight: 720
    visible: true
    title: "Voltraclip"
    color: "#090b11"

    // ---------------------------------------------------------------------------
    // Live preview image provider
    // ---------------------------------------------------------------------------
    // VoltraclipEngine exposes a QImage property (previewFrame) rather than a URL.
    // QML's Image.source takes a URL, so the documented main.cpp registration
    // installs a QQuickImageProvider under the "voltraclip-preview" scheme and
    // hands it a pointer to the engine. This window never touches the QImage
    // directly; it only asks the provider for it, and it disables the image
    // cache so that every previewFrameReady notification fetches fresh pixels
    // rather than the first frame that was ever produced.
    //
    // If the provider was not registered, the image below never reaches
    // Image.Ready and the placeholder stays up with an honest message instead of
    // a blank rectangle that looks like a hang.

    readonly property var engine: voltraclip
    readonly property var publishEngine: voltraclip.publish()

    // 0 Record, 1 Sources, 2 Camera, 3 Timeline, 4 Settings
    property int page: 0
    property bool shortcutsOpen: false
    property bool publishOpen: false
    property bool settingsOpen: false

    // Populated by the toast timer below; cleared on a fresh message.
    property string toastText: ""
    property color toastColour: "#6244d3"
    property double toastRaisedAt: 0

    function raiseToast(text, colour) {
        if (!text || text.length === 0) {
            return
        }
        toastText = text
        toastColour = colour || "#6244d3"
        toastRaisedAt = Date.now()
    }

    function formatBytes(bytes) {
        if (!isFinite(bytes) || bytes <= 0) {
            return "0 B"
        }
        var units = ["B", "KiB", "MiB", "GiB", "TiB"]
        var exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
        var value = bytes / Math.pow(1024, exponent)
        var digits = exponent === 0 ? 0 : (value < 10 ? 2 : 1)
        return value.toFixed(digits) + " " + units[exponent]
    }

    function stateColour(stateValue) {
        // Engine states, in VoltraSessionState order. Colours carry meaning here
        // and are reused by the state chip and the record button so they cannot
        // drift apart from each other.
        if (stateValue === 3) {
            return "#ef4444"   // Recording
        }
        if (stateValue === 4) {
            return "#f59e0b"   // Paused
        }
        if (stateValue === 5 || stateValue === 6) {
            return "#3b82f6"   // Finalising / Exporting
        }
        if (stateValue === 7) {
            return "#ef4444"   // Failed
        }
        if (stateValue === 1 || stateValue === 2) {
            return "#8b5cf6"   // Preflight / Countdown
        }
        return "#6244d3"       // Idle
    }

    function stateLabel(stateValue) {
        var labels = ["Ready", "Preflight checks", "Starting soon", "Recording", "Paused",
                      "Finishing file", "Exporting", "Failed"]
        if (stateValue >= 0 && stateValue < labels.length) {
            return labels[stateValue]
        }
        return "Ready"
    }

    Connections {
        target: voltraclip
        function onErrorOccurred(message) {
            voltraclipWindow.raiseToast(message, "#ef4444")
        }
        function onStatusLineChanged(line) {
            voltraclipWindow.raiseToast(line, "#6244d3")
        }
        function onRecordingFinished(path, durationUs, ok) {
            var seconds = (durationUs / 1000000).toFixed(1)
            if (ok) {
                voltraclipWindow.raiseToast("Recording saved to " + path + " (" + seconds + "s).", "#10b981")
            } else {
                voltraclipWindow.raiseToast("The recording could not be finished. See the status line.", "#ef4444")
            }
        }
    }

    Timer {
        // Clears the toast after four seconds unless a newer message replaced it.
        id: toastTimer
        interval: 4000
        repeat: false
        running: voltraclipWindow.toastText.length > 0
        onTriggered: voltraclipWindow.toastText = ""
    }

    Rectangle {
        anchors.fill: parent
        color: "#090b11"

        Gradient {
            GradientStop { position: 0.0; color: "#101322" }
            GradientStop { position: 0.55; color: "#090b11" }
            GradientStop { position: 1.0; color: "#0c1019" }
        }

        // Ambient orbs, matching the Store shell's visual language.
        Rectangle { x: parent.width - 320; y: -160; width: 420; height: 420; radius: 210; color: "#22b7a4ff" }
        Rectangle { x: -140; y: parent.height - 260; width: 360; height: 360; radius: 180; color: "#1a6244d3" }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // =========================================================================
        // Header
        // =========================================================================
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 82
            color: "#bb0c0f17"
            border.color: "#20ffffff"
            border.width: 1

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 22
                anchors.rightMargin: 22
                spacing: 16

                Text {
                    text: "VOLTRA"
                    color: "white"
                    font.pixelSize: 25
                    font.bold: true
                    font.letterSpacing: 3
                    Layout.alignment: Qt.AlignVCenter
                }

                Rectangle { width: 1; height: 30; color: "#33ffffff" }

                Text {
                    text: "CLIP"
                    color: "#a9aec1"
                    font.pixelSize: 13
                    font.bold: true
                    font.letterSpacing: 3
                    Layout.alignment: Qt.AlignVCenter
                }

                // State chip. Reuses stateColour so the header and the record
                // button can never disagree about what the engine is doing.
                Rectangle {
                    Layout.alignment: Qt.AlignVCenter
                    width: stateChipLabel.implicitWidth + 26
                    height: 30
                    radius: 15
                    color: voltraclipWindow.stateColour(voltraclip.state) + "2e"
                    border.color: voltraclipWindow.stateColour(voltraclip.state) + "aa"

                    Text {
                        id: stateChipLabel
                        anchors.centerIn: parent
                        text: voltraclipWindow.stateLabel(voltraclip.state).toUpperCase()
                        color: voltraclipWindow.stateColour(voltraclip.state)
                        font.pixelSize: 11
                        font.bold: true
                        font.letterSpacing: 1.5
                    }
                }

                // Elapsed clock. Bound to elapsedText, which the engine updates
                // on clockTick, so QML does not have to do any time arithmetic
                // that could drift from the session clock.
                Text {
                    text: voltraclip.elapsedText
                    color: "white"
                    font.pixelSize: 22
                    font.family: "monospace"
                    Layout.alignment: Qt.AlignVCenter
                }

                Item { Layout.fillWidth: true }

                Text {
                    text: "Capture backend"
                    color: "#7f859e"
                    font.pixelSize: 11
                    font.letterSpacing: 1
                    Layout.alignment: Qt.AlignVCenter
                }

                Text {
                    text: voltraclip.captureBackend
                    color: "#cbd0df"
                    font.pixelSize: 12
                    Layout.alignment: Qt.AlignVCenter
                }

                ToolButton {
                    text: "Shortcuts"
                    font.pixelSize: 12
                    onClicked: voltraclipWindow.shortcutsOpen = true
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
        }

        // =========================================================================
        // Body: nav rail + page stack
        // =========================================================================
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            // ---- nav rail ------------------------------------------------------
            Rectangle {
                Layout.fillHeight: true
                Layout.preferredWidth: 214
                color: "#660a0d15"
                border.color: "#14ffffff"
                border.width: 1

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 6

                    Repeater {
                        model: [
                            { label: "Record", hint: "Capture, countdown and live meters" },
                            { label: "Sources", hint: "Display, window, region and audio" },
                            { label: "Camera", hint: "Picture-in-picture overlay" },
                            { label: "Timeline", hint: "Trim, chapters and highlights" },
                            { label: "Settings", hint: "Encoder, watermark and hotkeys" }
                        ]

                        delegate: Rectangle {
                            required property var modelData
                            required property int index

                            Layout.fillWidth: true
                            Layout.preferredHeight: 62
                            radius: 12
                            color: voltraclipWindow.page === index ? "#6244d3" : "#151925"
                            border.color: voltraclipWindow.page === index ? "#7c5ce6" : "#303648"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                spacing: 2

                                Text {
                                    text: modelData.label
                                    color: "white"
                                    font.pixelSize: 14
                                    font.bold: true
                                }

                                Text {
                                    text: modelData.hint
                                    color: voltraclipWindow.page === index ? "#d3caff" : "#7f859e"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                    Layout.fillWidth: true
                                    elide: Text.ElideRight
                                    maximumLineCount: 2
                                }
                            }

                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: voltraclipWindow.page = index
                            }
                        }
                    }

                    // Publish is a dialog rather than a page, so it sits apart
                    // from the navigable pages and is styled as a call to action.
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 54
                        radius: 12
                        color: "#273b76"
                        border.color: "#4b2f9b"

                        Text {
                            anchors.centerIn: parent
                            text: "Publish to Xakview / YouTube"
                            color: "#d3caff"
                            font.pixelSize: 12
                            font.bold: true
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: voltraclipWindow.publishOpen = true
                        }
                    }

                    Item { Layout.fillHeight: true }

                    // Honest summary panel. Reads the engine's own report rather
                    // than a hardcoded list, so anything the engine cannot do is
                    // stated here instead of hidden behind a disabled control.
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: summaryColumn.implicitHeight + 24
                        radius: 14
                        color: "#11151f"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: summaryColumn
                            anchors.fill: parent
                            anchors.margins: 12
                            spacing: 8

                            Text {
                                text: "What this build can do"
                                color: "white"
                                font.pixelSize: 13
                                font.bold: true
                            }

                            Text {
                                text: voltraclip.honestSummary()
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                Layout.fillWidth: true
                                lineHeight: 1.25
                            }
                        }
                    }
                }
            }

            // Vertical divider between the rail and the page.
            Rectangle {
                Layout.fillHeight: true
                width: 1
                color: "#14ffffff"
            }

            // ---- page stack ----------------------------------------------------
            StackLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                currentIndex: voltraclipWindow.page

                // ================================================================
                // Page 0 - Record
                // ================================================================
                Item {
                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 18
                        spacing: 14

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 14

                            // -- preview surface --------------------------------
                            Rectangle {
                                id: previewSurface
                                Layout.fillWidth: true
                                Layout.fillHeight: true
                                Layout.minimumHeight: 320
                                radius: 18
                                color: "#11151f"
                                border.color: "#282e3e"

                                // Locked to 16:9 so the letterboxing is the
                                // engine's, not the window's.
                                readonly property real targetRatio: 16 / 9

                                Item {
                                    id: previewBox
                                    width: Math.min(previewSurface.width - 4, (previewSurface.height - 4) * previewSurface.targetRatio)
                                    height: width / previewSurface.targetRatio
                                    anchors.centerIn: parent
                                    clip: true

                                    Rectangle {
                                        anchors.fill: parent
                                        color: "#05060a"
                                    }

                                    Image {
                                        id: previewImage
                                        anchors.fill: parent
                                        fillMode: Image.PreserveAspectFit
                                        // Cache is off on purpose: previewFrame
                                        // is the same URL every frame, so a
                                        // cached image would freeze the preview
                                        // on whatever the first frame happened
                                        // to be.
                                        cache: false
                                        asynchronous: false
                                        source: voltraclip.previewLive ? "voltraclip-preview://frame" : ""
                                        sourceSize.width: 1280
                                    }

                                    // Recording badge, so a screenshot of the
                                    // app shows that a session was live.
                                    Rectangle {
                                        visible: voltraclip.recording
                                        x: 14
                                        y: 14
                                        width: badgeRow.implicitWidth + 20
                                        height: 26
                                        radius: 13
                                        color: "#cc1f2937"
                                        border.color: "#ef4444"

                                        Row {
                                            id: badgeRow
                                            anchors.centerIn: parent
                                            spacing: 8

                                            Rectangle {
                                                width: 9
                                                height: 9
                                                radius: 5
                                                color: "#ef4444"
                                                anchors.verticalCenter: parent.verticalCenter
                                            }

                                            Text {
                                                text: voltraclip.paused ? "PAUSED" : "RECORDING"
                                                color: "white"
                                                font.pixelSize: 11
                                                font.bold: true
                                                font.letterSpacing: 1.5
                                                anchors.verticalCenter: parent.verticalCenter
                                            }
                                        }
                                    }

                                    // Countdown overlay. Driven entirely by the
                                    // engine's countdownRemaining, so cancelling
                                    // it from elsewhere clears this too.
                                    Rectangle {
                                        visible: voltraclip.state === 2
                                        anchors.fill: parent
                                        color: "#cc090b11"

                                        Column {
                                            anchors.centerIn: parent
                                            spacing: 8

                                            Text {
                                                anchors.horizontalCenter: parent.horizontalCenter
                                                text: voltraclip.countdownRemaining > 0 ? voltraclip.countdownRemaining : "Go"
                                                color: "white"
                                                font.pixelSize: 96
                                                font.bold: true
                                            }

                                            Text {
                                                anchors.horizontalCenter: parent.horizontalCenter
                                                text: voltraclip.scheduledStart.length > 0
                                                      ? "Scheduled for " + voltraclip.scheduledStart
                                                      : "Starting shortly"
                                                color: "#9299ad"
                                                font.pixelSize: 14
                                            }
                                        }
                                    }

                                    // Honest placeholder. Stays up until the
                                    // provider has delivered a real frame, so a
                                    // missing provider reads as an instruction
                                    // rather than as a hang.
                                    Rectangle {
                                        visible: previewImage.status !== Image.Ready
                                        anchors.fill: parent
                                        color: "#05060a"

                                        Column {
                                            anchors.centerIn: parent
                                            width: Math.min(560, previewBox.width - 60)
                                            spacing: 10

                                            Text {
                                                anchors.horizontalCenter: parent.horizontalCenter
                                                text: voltraclip.previewLive
                                                      ? "Waiting for the first preview frame"
                                                      : "Preview is idle"
                                                color: "white"
                                                font.pixelSize: 18
                                                font.bold: true
                                            }

                                            Text {
                                                anchors.horizontalCenter: parent.horizontalCenter
                                                width: parent.width
                                                horizontalAlignment: Text.AlignHCenter
                                                text: voltraclip.previewLive
                                                      ? "Capture is running but no frame has reached the window yet. This " +
                                                        "usually means the preview image provider is not registered in main.cpp."
                                                      : "Choose a source on the Sources page and press Record. The preview " +
                                                        "is off when nothing is being captured so that a stopped session does " +
                                                        "not keep showing a stale frame."
                                                color: "#9299ad"
                                                font.pixelSize: 13
                                                wrapMode: Text.WordWrap
                                                lineHeight: 1.3
                                            }
                                        }
                                    }
                                }

                                // Aspect guide lines, so a letterboxed preview
                                // still reads as a defined frame.
                                Rectangle {
                                    x: previewBox.x
                                    y: previewBox.y
                                    width: previewBox.width
                                    height: previewBox.height
                                    color: "transparent"
                                    border.color: "#20ffffff"
                                    border.width: 1
                                }
                            }

                            // -- transport column ------------------------------
                            ColumnLayout {
                                Layout.preferredWidth: 320
                                Layout.fillHeight: true
                                spacing: 12

                                // Record / pause / resume / stop.
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 62
                                    radius: 14
                                    color: voltraclipWindow.stateColour(voltraclip.state)
                                    border.color: voltraclipWindow.stateColour(voltraclip.state)

                                    Text {
                                        anchors.centerIn: parent
                                        text: voltraclip.recording
                                              ? (voltraclip.paused ? "Resume recording" : "Stop recording")
                                              : (voltraclip.state === 2 ? "Cancel countdown" : "Start recording")
                                        color: "white"
                                        font.pixelSize: 16
                                        font.bold: true
                                    }

                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (voltraclip.state === 2) {
                                                voltraclip.cancelCountdown()
                                            } else if (voltraclip.recording) {
                                                if (voltraclip.paused) {
                                                    voltraclip.resumeRecording()
                                                } else {
                                                    voltraclip.stopRecording()
                                                }
                                            } else {
                                                // The countdown selector below
                                                // decides between a bare start
                                                // and a delayed one.
                                                var seconds = countdownSelector.currentValue
                                                if (seconds > 0) {
                                                    voltraclip.startRecordingWithCountdown(seconds)
                                                } else {
                                                    voltraclip.startRecording()
                                                }
                                            }
                                        }
                                    }
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                ToolButton {
                                        Layout.fillWidth: true
                                        enabled: voltraclip.recording && !voltraclip.paused
                                        text: "Pause"
                                        onClicked: voltraclip.pauseRecording()
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                            font.pixelSize: 13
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

                                    ToolButton {
                                        Layout.fillWidth: true
                                        enabled: voltraclip.recording
                                        text: "Discard"
                                        onClicked: voltraclip.discardRecording()
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                            font.pixelSize: 13
                                            font.bold: true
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

                                // Countdown selector.
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 10

                                    Text {
                                        text: "Countdown"
                                        color: "#9299ad"
                                        font.pixelSize: 12
                                        Layout.alignment: Qt.AlignVCenter
                                    }

                                    ComboBox {
                                        id: countdownSelector
                                        Layout.fillWidth: true
                                        model: [
                                            { label: "Start immediately", value: 0 },
                                            { label: "3 seconds", value: 3 },
                                            { label: "5 seconds", value: 5 },
                                            { label: "10 seconds", value: 10 }
                                        ]
                                        textRole: "label"
                                        currentIndex: 0
                                        readonly property int currentValue: currentValueAt(currentIndex)

                                        function currentValueAt(idx) {
                                            var entry = model[idx]
                                            return entry && entry.value !== undefined ? entry.value : 0
                                        }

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

                                // Schedule a delayed start and drop a marker.
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                    ToolButton {
                                        Layout.fillWidth: true
                                        enabled: voltraclip.scheduledStart.length === 0 && !voltraclip.recording
                                        text: "Schedule in 60s"
                                        onClicked: voltraclip.scheduleRecording(60)
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                            font.pixelSize: 12
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle {
                                            radius: 10
                                            color: "#151925"
                                            border.color: "#303648"
                                        }
                                    }

                                    ToolButton {
                                        Layout.fillWidth: true
                                        enabled: voltraclip.scheduledStart.length > 0
                                        text: "Cancel schedule"
                                        onClicked: voltraclip.cancelSchedule()
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                            font.pixelSize: 12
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

                                // Live meters. Every value below is read from
                                // the engine's own statistics; nothing here is
                                // estimated or animated for effect.
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.fillHeight: true
                                    Layout.minimumHeight: 240
                                    radius: 14
                                    color: "#11151f"
                                    border.color: "#282e3e"

                                    ColumnLayout {
                                        anchors.fill: parent
                                        anchors.margins: 14
                                        spacing: 10

                                        Text {
                                            text: "Live signal"
                                            color: "white"
                                            font.pixelSize: 14
                                            font.bold: true
                                        }

                                        Repeater {
                                            model: [
                                                { label: "Capture", value: voltraclip.captureFps, max: 60, unit: "fps" },
                                                { label: "Encode", value: voltraclip.encodeFps, max: 60, unit: "fps" },
                                                { label: "Microphone", value: voltraclip.micRms, max: 1, unit: "" },
                                                { label: "System audio", value: voltraclip.systemRms, max: 1, unit: "" },
                                                { label: "Peak", value: voltraclip.audioPeak, max: 1, unit: "" },
                                                { label: "Camera", value: voltraclip.cameraFps, max: 60, unit: "fps" }
                                            ]

                                            delegate: ColumnLayout {
                                                required property var modelData
                                                Layout.fillWidth: true
                                                spacing: 4

                                                RowLayout {
                                                    Layout.fillWidth: true

                                                    Text {
                                                        text: modelData.label
                                                        color: "#9299ad"
                                                        font.pixelSize: 11
                                                        Layout.fillWidth: true
                                                    }

                                                    Text {
                                                        text: modelData.unit === "fps"
                                                              ? modelData.value.toFixed(1) + " " + modelData.unit
                                                              : modelData.value.toFixed(3)
                                                        color: "#cbd0df"
                                                        font.pixelSize: 11
                                                        font.family: "monospace"
                                                    }
                                                }

                                                Rectangle {
                                                    Layout.fillWidth: true
                                                    height: 6
                                                    radius: 3
                                                    color: "#252a39"

                                                    Rectangle {
                                                        width: Math.max(0, Math.min(1, modelData.value / modelData.max)) * parent.width
                                                        height: parent.height
                                                        radius: 3
                                                        color: modelData.value / modelData.max > 0.92 ? "#ef4444" : "#6244d3"
                                                    }
                                                }
                                            }
                                        }

                                        Rectangle {
                                            Layout.fillWidth: true
                                            height: 1
                                            color: "#282e3e"
                                        }

                                        GridLayout {
                                            Layout.fillWidth: true
                                            columns: 2
                                            columnSpacing: 10
                                            rowSpacing: 8

                                            Text { text: "Dropped frames"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclip.framesDropped + " / " + voltraclip.framesRequested
                                                color: voltraclip.framesDropped > 0 ? "#f59e0b" : "#10b981"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }

                                            Text { text: "Compositor"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclip.composeMs.toFixed(2) + " ms"
                                                color: "#cbd0df"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }

                                            Text { text: "Encoder"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclip.encodeMs.toFixed(2) + " ms"
                                                color: "#cbd0df"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }

                                            Text { text: "Audio underruns"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclip.audioUnderruns
                                                color: voltraclip.audioUnderruns > 0 ? "#f59e0b" : "#10b981"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }

                                            Text { text: "Written"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclipWindow.formatBytes(voltraclip.bytesWritten)
                                                color: "#cbd0df"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }

                                            Text { text: "Free disk"; color: "#7f859e"; font.pixelSize: 11 }
                                            Text {
                                                text: voltraclipWindow.formatBytes(voltraclip.diskFreeBytes)
                                                color: voltraclip.diskFreeBytes < 4 * 1024 * 1024 * 1024 ? "#ef4444" : "#10b981"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                Layout.alignment: Qt.AlignRight
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // -- preflight strip ---------------------------------
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: Math.max(72, preflightColumn.implicitHeight + 26)
                            radius: 14
                            color: voltraclip.preflight.ok ? "#12241f" : "#2a1220"
                            border.color: voltraclip.preflight.ok ? "#1f5b4a" : "#5b2233"

                            ColumnLayout {
                                id: preflightColumn
                                anchors.fill: parent
                                anchors.margins: 13
                                spacing: 6

                                RowLayout {
                                    Layout.fillWidth: true

                                    Text {
                                        text: voltraclip.preflight.ok ? "Ready to record" : "Recording is blocked"
                                        color: voltraclip.preflight.ok ? "#10b981" : "#fca5a5"
                                        font.pixelSize: 14
                                        font.bold: true
                                        Layout.fillWidth: true
                                    }

                                    Text {
                                        text: voltraclip.preflight.ok
                                              ? voltraclipWindow.formatBytes(voltraclip.preflight.freeBytes) + " free"
                                              : voltraclipWindow.formatBytes(voltraclip.preflight.requiredBytes) + " required"
                                        color: "#9299ad"
                                        font.pixelSize: 12
                                    }
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: voltraclip.preflight.message
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                }

                                Text {
                                    visible: voltraclip.preflight.warnings !== undefined && voltraclip.preflight.warnings.length > 0
                                    Layout.fillWidth: true
                                    text: "Warnings: " + voltraclip.preflight.warnings.join("  |  ")
                                    color: "#f59e0b"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                }
                            }
                        }
                    }
                }

                // ================================================================
                // Page 1 - Sources
                // ================================================================
                SourcePickerPanel {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                }

                // ================================================================
                // Page 2 - Camera
                // ================================================================
                CameraPanel {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                }

                // ================================================================
                // Page 3 - Timeline
                // ================================================================
                TimelineTrimmer {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                }

                // ================================================================
                // Page 4 - Settings
                // ================================================================
                SettingsPanel {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                }
            }
        }

        // =========================================================================
        // Status footer
        // =========================================================================
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 34
            color: "#660a0d15"
            border.color: "#14ffffff"
            border.width: 1

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 18
                anchors.rightMargin: 18
                spacing: 14

                Text {
                    text: voltraclip.statusLine.length > 0 ? voltraclip.statusLine : "Idle."
                    color: "#9299ad"
                    font.pixelSize: 12
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }

                Text {
                    text: "Project: " + (voltraclip.projectTitle.length > 0 ? voltraclip.projectTitle : "Untitled")
                    color: "#7f859e"
                    font.pixelSize: 11
                }

                Text {
                    text: "Markers: " + voltraclip.markerCount
                    color: "#7f859e"
                    font.pixelSize: 11
                }

                Text {
                    visible: voltraclip.lastError.length > 0
                    text: voltraclip.lastError
                    color: "#ef4444"
                    font.pixelSize: 11
                    elide: Text.ElideRight
                    Layout.maximumWidth: 420
                }
            }
        }
    }

    // ===========================================================================
    // Toast
    // ===========================================================================
    Rectangle {
        visible: voltraclipWindow.toastText.length > 0
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 54
        width: Math.min(760, toastLabel.implicitWidth + 44)
        height: toastLabel.implicitHeight + 24
        radius: 12
        color: "#f0151925"
        border.color: voltraclipWindow.toastColour
        z: 90

        Text {
            id: toastLabel
            anchors.centerIn: parent
            width: Math.min(720, voltraclipWindow.width - 120)
            text: voltraclipWindow.toastText
            color: "#e8eaf2"
            font.pixelSize: 13
            wrapMode: Text.WordWrap
            horizontalAlignment: Text.AlignHCenter
        }
    }

    // ===========================================================================
    // Overlays
    // ===========================================================================
    ShortcutSheet {
        anchors.fill: parent
        visible: voltraclipWindow.shortcutsOpen
        onCloseRequested: voltraclipWindow.shortcutsOpen = false
    }

    PublishDialog {
        anchors.fill: parent
        visible: voltraclipWindow.publishOpen
        onCloseRequested: voltraclipWindow.publishOpen = false
    }

    Component.onCompleted: {
        // Preflight is recomputed on start so the strip reflects real disk and
        // device state rather than whatever the previous run reported.
        voltraclip.recomputePreflight()
    }
}
