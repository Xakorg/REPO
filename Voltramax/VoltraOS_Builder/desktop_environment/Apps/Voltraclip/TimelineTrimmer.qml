import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - TimelineTrimmer
// ---------------------------------------------------------------------------
// The edit surface. Everything on this page is the engine's own RecorderTimeline
// and ProjectStore rather than a parallel model the QML maintains:
//
//   segments    the real pause-aware segments the compositor recorded
//   highlights  analysis samples the engine accumulated while capturing
//   chapters    explicit and detector-promoted chapters
//   markers     marker maps dropped by the engine or by a hotkey
//   trim        in/out points in session microseconds, so pausing does not
//               move them (paused frames are never written)
//
// Exports go through the engine's own file export path and write into the
// project's export folder, so a failed export cannot silently land somewhere
// the user did not ask for.
// ---------------------------------------------------------------------------
Rectangle {
    id: timelinePanel
    color: "transparent"

    readonly property var engine: voltraclip
    readonly property var timeline: engine.timeline()
    readonly property var thumbnailer: engine.thumbnailer()
    readonly property var store: engine.store()

    property int chapterColumns: 3
    property int chapterRows: 3
    property string pendingChapterTitle: ""

    // The currently hovered or drag position, 0..1 of the session.
    property real playheadPercent: 0

    function formatUs(us) {
        if (!isFinite(us) || us <= 0) {
            return "00:00.000"
        }
        var totalMs = Math.floor(us / 1000)
        var ms = totalMs % 1000
        var totalSec = Math.floor(totalMs / 1000)
        var s = totalSec % 60
        var m = Math.floor(totalSec / 60) % 60
        var h = Math.floor(totalSec / 3600)
        function pad(number, width) {
            var digits = "" + number
            while (digits.length < width) {
                digits = "0" + digits
            }
            return digits
        }
        if (h > 0) {
            return pad(h, 2) + ":" + pad(m, 2) + ":" + pad(s, 2) + "." + pad(ms, 3)
        }
        return pad(m, 2) + ":" + pad(s, 2) + "." + pad(ms, 3)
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

    function percentOfSession(timeUs) {
        var total = timeline.sessionDurationUs
        if (!isFinite(total) || total <= 0) {
            return 0
        }
        return Math.max(0, Math.min(1, timeUs / total))
    }

    function exportFolder() {
        var projectId = store.currentProjectId
        if (!projectId || projectId.length === 0) {
            return ""
        }
        return store.exportFolderFor(projectId, "exports")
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
                    text: "Timeline and trim"
                    color: "white"
                    font.pixelSize: 22
                    font.bold: true
                }

                Text {
                    Layout.fillWidth: true
                    text: "Trim points are stored in session microseconds, so pausing the recording " +
                          "does not shift them. Nothing is written until you press Export."
                    color: "#9299ad"
                    font.pixelSize: 13
                    wrapMode: Text.WordWrap
                }
            }

            Text {
                text: formatUs(timeline.contentDurationUs) + " of content"
                color: "#cbd0df"
                font.pixelSize: 13
                font.family: "monospace"
                Layout.alignment: Qt.AlignVCenter
            }

            ToolButton {
                text: timeline.trimmed ? "Reset trim" : "Trim not set"
                enabled: timeline.trimmed
                onClicked: timeline.resetTrim()
                contentItem: Text {
                    text: parent.text
                    color: parent.enabled ? "#fca5a5" : "#4a4f61"
                    font.pixelSize: 12
                    font.bold: true
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
                background: Rectangle {
                    radius: 10
                    color: parent.enabled ? "#2a1220" : "#151925"
                    border.color: parent.enabled ? "#5b2233" : "#303648"
                }
            }
        }

        // =========================================================================
        // The strip
        // =========================================================================
        Rectangle {
            id: strip
            Layout.fillWidth: true
            Layout.preferredHeight: 156
            radius: 14
            color: "#11151f"
            border.color: "#282e3e"

            // Real extent of the session, read from the timeline, so the strip
            // stretches only when there is something to show.
            readonly property real totalUs: timeline.sessionDurationUs
            readonly property real bodyX: 14
            readonly property real bodyWidth: strip.width - 28
            readonly property real trackY: 40
            readonly property real trackHeight: 54

            // ---------------------------------------------------------------
            // Segment layer: the actual captured spans, with gaps where the
            // recording was paused. These are the engine's numbers.
            // ---------------------------------------------------------------
            Repeater {
                model: timeline.segments

                delegate: Rectangle {
                    required property var modelData
                    readonly property real left: strip.bodyX + percentOfSession(modelData.startUs) * strip.bodyWidth
                    readonly property real right: strip.bodyX + percentOfSession(modelData.endUs) * strip.bodyWidth
                    x: left
                    y: strip.trackY
                    width: Math.max(2, right - left)
                    height: strip.trackHeight
                    radius: 4
                    color: "#4b2f9b"
                    border.color: "#7c5ce6"
                    border.width: 1
                    opacity: 0.85

                    Text {
                        visible: parent.width > 46
                        anchors.centerIn: parent
                        text: formatUs(modelData.endUs - modelData.startUs)
                        color: "#d3caff"
                        font.pixelSize: 9
                        font.family: "monospace"
                    }
                }
            }

            // Paused gap indicator: anything the segments do not cover.
            Rectangle {
                visible: timeline.segments.length === 0
                x: strip.bodyX
                y: strip.trackY
                width: strip.bodyWidth
                height: strip.trackHeight
                radius: 4
                color: "#1a1e2b"
                border.color: "#282e3e"

                Text {
                    anchors.centerIn: parent
                    text: timeline.sessionDurationUs > 0
                          ? "Timeline data has not been built for this session yet."
                          : "No recording yet. The strip fills as frames are captured."
                    color: "#7f859e"
                    font.pixelSize: 12
                }
            }

            // ---------------------------------------------------------------
            // Highlight bands, drawn over the segments.
            // ---------------------------------------------------------------
            Repeater {
                model: timeline.highlights

                delegate: Rectangle {
                    required property var modelData
                    x: strip.bodyX + percentOfSession(modelData.startUs) * strip.bodyWidth
                    y: strip.trackY + strip.trackHeight - 14
                    width: Math.max(3, (percentOfSession(modelData.endUs) - percentOfSession(modelData.startUs)) * strip.bodyWidth)
                    height: 14
                    radius: 3
                    color: "#66f59e0b"
                    border.color: "#f59e0b"
                    border.width: 1

                    MouseArea {
                        id: highlightMouse
                        anchors.fill: parent
                        hoverEnabled: true
                    }

                    Tooltip {
                        visible: highlightMouse.containsMouse
                        text: "Score " + (modelData.score !== undefined ? modelData.score.toFixed(2) : "?")
                             + "  |  motion " + (modelData.motionEnergy !== undefined ? modelData.motionEnergy.toFixed(3) : "?")
                             + "  |  audio " + (modelData.audioEnergy !== undefined ? modelData.audioEnergy.toFixed(3) : "?")
                        delay: 400
                    }
                }
            }

            // ---------------------------------------------------------------
            // Chapter ticks.
            // ---------------------------------------------------------------
            Repeater {
                model: timeline.chapters

                delegate: Item {
                    required property var modelData
                    readonly property real at: strip.bodyX + percentOfSession(modelData.timeUs) * strip.bodyWidth
                    x: at
                    y: strip.trackY - 18
                    width: 2
                    height: strip.trackHeight + 18

                    Rectangle {
                        width: 2
                        height: parent.height
                        color: modelData.fromDetector ? "#10b981" : "#3b82f6"
                    }

                    Rectangle {
                        y: 0
                        width: 8
                        height: 8
                        radius: 4
                        color: modelData.fromDetector ? "#10b981" : "#3b82f6"
                    }

                    Tooltip {
                        visible: chapterTickMouse.containsMouse
                        text: modelData.title + "  |  " + formatUs(modelData.timeUs)
                        delay: 300
                    }

                    MouseArea {
                        id: chapterTickMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: timeline.setInPointUs(modelData.timeUs)
                    }
                }
            }

            // ---------------------------------------------------------------
            // Marker ticks.
            // ---------------------------------------------------------------
            Repeater {
                model: engine.markers()

                delegate: Rectangle {
                    required property var modelData
                    x: strip.bodyX + percentOfSession(modelData.atUs) * strip.bodyWidth - 1
                    y: strip.trackY - 8
                    width: 3
                    height: strip.trackHeight + 8
                    radius: 1.5
                    color: "#e83af8"
                    opacity: 0.9
                }
            }

            // ---------------------------------------------------------------
            // In and out handles. Dragging writes through setInPercent /
            // setOutPercent, which are the engine's own setters.
            // ---------------------------------------------------------------
            Rectangle {
                id: outShade
                x: strip.bodyX + timeline.outPercent / 100 * strip.bodyWidth
                y: strip.trackY - 6
                width: Math.max(0, strip.bodyX + strip.bodyWidth - x)
                height: strip.trackHeight + 12
                color: "#8805060a"
            }

            Rectangle {
                id: inShade
                x: strip.bodyX
                y: strip.trackY - 6
                width: Math.max(0, timeline.inPercent / 100 * strip.bodyWidth)
                height: strip.trackHeight + 12
                color: "#8805060a"
            }

            Rectangle {
                id: inHandle
                x: strip.bodyX + timeline.inPercent / 100 * strip.bodyWidth - 6
                y: strip.trackY - 10
                width: 12
                height: strip.trackHeight + 20
                radius: 3
                color: "#10b981"
                border.color: "#ffffff44"

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.SizeHorCursor
                    drag.target: inHandle
                    drag.axis: Drag.XAxis
                    drag.minimumX: strip.bodyX
                    drag.maximumX: outHandle.x - 4

                    onPositionChanged: {
                        var pct = (inHandle.x + 6 - strip.bodyX) / strip.bodyWidth * 100
                        timeline.setInPercent(Math.max(0, Math.min(timeline.outPercent - 0.1, pct)))
                    }

                    onReleased: {
                        // Snap the handle back onto the engine's value so the
                        // UI cannot drift from what is actually stored.
                        inHandle.x = strip.bodyX + timeline.inPercent / 100 * strip.bodyWidth - 6
                    }
                }
            }

            Rectangle {
                id: outHandle
                x: strip.bodyX + timeline.outPercent / 100 * strip.bodyWidth - 6
                y: strip.trackY - 10
                width: 12
                height: strip.trackHeight + 20
                radius: 3
                color: "#f59e0b"
                border.color: "#ffffff44"

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.SizeHorCursor
                    drag.target: outHandle
                    drag.axis: Drag.XAxis
                    drag.minimumX: inHandle.x + 4
                    drag.maximumX: strip.bodyX + strip.bodyWidth

                    onPositionChanged: {
                        var pct = (outHandle.x + 6 - strip.bodyX) / strip.bodyWidth * 100
                        timeline.setOutPercent(Math.min(100, Math.max(timeline.inPercent + 0.1, pct)))
                    }

                    onReleased: {
                        outHandle.x = strip.bodyX + timeline.outPercent / 100 * strip.bodyWidth - 6
                    }
                }
            }

            // Readouts above the strip.
            Text {
                x: strip.bodyX
                y: 8
                text: "IN  " + formatUs(timeline.inPointUs) + "   OUT  " + formatUs(timeline.outPointUs)
                      + "   SELECTED  " + formatUs(timeline.selectionDurationUs)
                color: "#cbd0df"
                font.pixelSize: 11
                font.family: "monospace"
            }

            Text {
                anchors.right: parent.right
                anchors.rightMargin: 14
                anchors.top: parent.top
                anchors.topMargin: 8
                text: timeline.trimmed ? "trimmed" : "full session"
                color: timeline.trimmed ? "#10b981" : "#7f859e"
                font.pixelSize: 10
                font.bold: true
                font.letterSpacing: 1.5
            }

            // Legend, so the colours are explained instead of guessed.
            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 8
                spacing: 16

                Repeater {
                    model: [
                        { label: "Captured segment", colour: "#7c5ce6" },
                        { label: "Highlight", colour: "#f59e0b" },
                        { label: "Chapter", colour: "#3b82f6" },
                        { label: "Detector chapter", colour: "#10b981" },
                        { label: "Marker", colour: "#e83af8" }
                    ]

                    delegate: Row {
                        required property var modelData
                        spacing: 5
                        Rectangle {
                            width: 9
                            height: 9
                            radius: 2
                            color: modelData.colour
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            text: modelData.label
                            color: "#7f859e"
                            font.pixelSize: 10
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                }
            }
        }

        // =========================================================================
        // Trim precision controls + export
        // =========================================================================
        RowLayout {
            Layout.fillWidth: true
            spacing: 14

            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: 132
                radius: 14
                color: "#11151f"
                border.color: "#282e3e"

                GridLayout {
                    anchors.fill: parent
                    anchors.margins: 14
                    columns: 4
                    columnSpacing: 10
                    rowSpacing: 8

                    Text { text: "In"; color: "#7f859e"; font.pixelSize: 11 }
                    Text {
                        text: formatUs(timeline.inPointUs)
                        color: "#10b981"
                        font.pixelSize: 13
                        font.family: "monospace"
                        Layout.fillWidth: true
                    }
                    Text { text: "Out"; color: "#7f859e"; font.pixelSize: 11 }
                    Text {
                        text: formatUs(timeline.outPointUs)
                        color: "#f59e0b"
                        font.pixelSize: 13
                        font.family: "monospace"
                        Layout.fillWidth: true
                    }

                    Text { text: "Selected"; color: "#7f859e"; font.pixelSize: 11 }
                    Text {
                        text: formatUs(timeline.selectionDurationUs)
                        color: "white"
                        font.pixelSize: 13
                        font.family: "monospace"
                        Layout.fillWidth: true
                    }
                    Text { text: "Session"; color: "#7f859e"; font.pixelSize: 11 }
                    Text {
                        text: formatUs(timeline.sessionDurationUs)
                        color: "#cbd0df"
                        font.pixelSize: 13
                        font.family: "monospace"
                        Layout.fillWidth: true
                    }

                    // Frame nudges. The engine converts frames to microseconds
                    // using the session's real frame rate, so a nudge lands on
                    // an actual frame boundary rather than an approximation.
                    Button {
                        text: "In -1 frame"
                        onClicked: timeline.nudgeInPoint(-1)
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                    }

                    Button {
                        text: "In +1 frame"
                        onClicked: timeline.nudgeInPoint(1)
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                    }

                    Button {
                        text: "Out -1 frame"
                        onClicked: timeline.nudgeOutPoint(-1)
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                    }

                    Button {
                        text: "Out +1 frame"
                        onClicked: timeline.nudgeOutPoint(1)
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                    }

                    Button {
                        text: "Marker here"
                        onClicked: engine.dropMarker(timeline.inPointUs)
                        contentItem: Text {
                            text: parent.text
                            color: "#e6b8ec"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#2a1220"; border.color: "#5b2233" }
                    }

                    Button {
                        text: "Trim report"
                        onClicked: timelinePanel.pendingChapterTitle = JSON.stringify(timeline.trimReport())
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 11
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                    }

                    Item { Layout.columnSpan: 2; Layout.fillWidth: true }
                }
            }

            Rectangle {
                Layout.preferredWidth: 340
                Layout.preferredHeight: 132
                radius: 14
                color: "#11151f"
                border.color: "#282e3e"

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 8

                    Text {
                        text: "Export"
                        color: "white"
                        font.pixelSize: 14
                        font.bold: true
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.sessionDurationUs > 0 && exportFolder().length > 0
                            text: "Export trimmed"
                            onClicked: engine.exportTrimmed(
                                store.exportFolderFor(store.currentProjectId, "exports") + "/trimmed.mp4",
                                timeline.inPointUs, timeline.outPointUs)
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "white" : "#4a4f61"
                                font.pixelSize: 12
                                font.bold: true
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: parent.enabled ? "#6244d3" : "#151925" }
                        }

                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.sessionDurationUs > 0
                            text: "Audio only"
                            onClicked: engine.exportAudioOnly(
                                store.exportFolderFor(store.currentProjectId, "exports") + "/audio.m4a")
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#d3caff" : "#4a4f61"
                                font.pixelSize: 12
                                font.bold: true
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: "#273b76"; border.color: "#4b2f9b" }
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        SpinBox {
                            id: sheetColumns
                            from: 1
                            to: 8
                            value: timelinePanel.chapterColumns
                            onValueModified: timelinePanel.chapterColumns = value
                        }
                        Text { text: "x"; color: "#7f859e"; font.pixelSize: 11 }
                        SpinBox {
                            from: 1
                            to: 8
                            value: timelinePanel.chapterRows
                            onValueModified: timelinePanel.chapterRows = value
                        }
                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.sessionDurationUs > 0
                            text: "Contact sheet"
                            onClicked: engine.exportContactSheet(
                                store.exportFolderFor(store.currentProjectId, "exports") + "/sheet.jpg",
                                timelinePanel.chapterColumns, timelinePanel.chapterRows)
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                font.pixelSize: 11
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: thumbnailer && thumbnailer.decoderAvailable
                              ? ("Poster decoder: " + thumbnailer.decoderStatus)
                              : ("No video decoder is linked into this build ("
                                 + (thumbnailer ? thumbnailer.decoderStatus : "unavailable")
                                 + "), so contact sheets and poster frames fall back "
                                 + "to whatever frames the compositor still holds in memory.")
                        color: thumbnailer && thumbnailer.decoderAvailable ? "#9299ad" : "#f59e0b"
                        font.pixelSize: 10
                        wrapMode: Text.WordWrap
                        lineHeight: 1.25
                    }
                }
            }
        }

        // =========================================================================
        // Analysis + chapters
        // =========================================================================
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // ---- analysis -----------------------------------------------------
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 200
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
                            text: "Highlight detection"
                            color: "white"
                            font.pixelSize: 14
                            font.bold: true
                            Layout.fillWidth: true
                        }

                        Text {
                            text: timeline.highlightCount + " found"
                            color: "#f59e0b"
                            font.pixelSize: 12
                            font.family: "monospace"
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: timeline.analysisStatus
                        color: "#9299ad"
                        font.pixelSize: 12
                        wrapMode: Text.WordWrap
                        lineHeight: 1.3
                    }

                    GridLayout {
                        Layout.fillWidth: true
                        columns: 4
                        columnSpacing: 12
                        rowSpacing: 6

                        Text { text: "Samples"; color: "#7f859e"; font.pixelSize: 11 }
                        Text {
                            text: timeline.analysisSampleCount
                            color: "#cbd0df"
                            font.pixelSize: 11
                            font.family: "monospace"
                        }
                        Text { text: "Mean motion"; color: "#7f859e"; font.pixelSize: 11 }
                        Text {
                            text: timeline.meanMotionEnergy.toFixed(3)
                            color: "#cbd0df"
                            font.pixelSize: 11
                            font.family: "monospace"
                        }

                        Text { text: "Segments"; color: "#7f859e"; font.pixelSize: 11 }
                        Text {
                            text: timeline.segments.length
                            color: "#cbd0df"
                            font.pixelSize: 11
                            font.family: "monospace"
                        }
                        Text { text: "Markers"; color: "#7f859e"; font.pixelSize: 11 }
                        Text {
                            text: engine.markerCount
                            color: "#cbd0df"
                            font.pixelSize: 11
                            font.family: "monospace"
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.analysisSampleCount > 0
                            text: "Detect highlights"
                            onClicked: timeline.analyseHighlights()
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "white" : "#4a4f61"
                                font.pixelSize: 12
                                font.bold: true
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: parent.enabled ? "#6244d3" : "#151925" }
                        }

                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.highlightCount > 0
                            text: "Promote to chapters"
                            onClicked: timeline.promoteHighlightsToChapters(12)
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#d3caff" : "#4a4f61"
                                font.pixelSize: 12
                                font.bold: true
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: "#273b76"; border.color: "#4b2f9b" }
                        }

                        Button {
                            Layout.fillWidth: true
                            enabled: timeline.analysisSampleCount > 0 || timeline.highlightCount > 0
                            text: "Clear analysis"
                            onClicked: {
                                timeline.clearAnalysis()
                            }
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                font.pixelSize: 12
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: "#2a1220"; border.color: "#5b2233" }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        visible: timeline.analysisSampleCount === 0
                        text: "Detection runs on samples collected while recording: frame difference, mixed " +
                              "audio RMS and a histogram distance for hard cuts. With no session yet there " +
                              "is nothing to analyse, and the button stays off rather than pretending."
                        color: "#7f859e"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                        lineHeight: 1.3
                    }

                    // Suggested titles, straight from the engine's analysis.
                    ColumnLayout {
                        Layout.fillWidth: true
                        visible: timeline.suggestedTitles.length > 0
                        spacing: 4

                        Text {
                            text: "Titles the analysis suggests"
                            color: "#9299ad"
                            font.pixelSize: 11
                            font.bold: true
                        }

                        Repeater {
                            model: timeline.suggestedTitles

                            delegate: Rectangle {
                                required property var modelData
                                Layout.fillWidth: true
                                height: 30
                                radius: 8
                                color: "#151925"
                                border.color: "#303648"

                                Text {
                                    anchors.fill: parent
                                    anchors.leftMargin: 10
                                    anchors.rightMargin: 10
                                    text: modelData
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                    verticalAlignment: Text.AlignVCenter
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: engine.setProjectTitle(modelData)
                                }
                            }
                        }
                    }
                }
            }

            // ---- chapters -----------------------------------------------------
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 200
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
                            text: "Chapters"
                            color: "white"
                            font.pixelSize: 14
                            font.bold: true
                            Layout.fillWidth: true
                        }

                        Button {
                            text: "Add at in-point"
                            onClicked: {
                                var title = timelinePanel.pendingChapterTitle.trim()
                                if (title.length === 0) {
                                    title = "Chapter " + (timeline.chapters.length + 1)
                                }
                                timeline.addChapter(title, timeline.inPointUs)
                            }
                            contentItem: Text {
                                text: parent.text
                                color: "#d3caff"
                                font.pixelSize: 11
                                font.bold: true
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle { radius: 10; color: "#273b76"; border.color: "#4b2f9b" }
                        }
                    }

                    TextField {
                        Layout.fillWidth: true
                        placeholderText: "Chapter title"
                        placeholderTextColor: "#4a4f61"
                        text: timelinePanel.pendingChapterTitle
                        selectByMouse: true
                        onTextEdited: timelinePanel.pendingChapterTitle = text
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 12
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                    }

                    ScrollView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        Layout.minimumHeight: 90
                        clip: true

                        ListView {
                            id: chapterList
                            spacing: 6
                            clip: true
                            model: timeline.chapters

                            delegate: Rectangle {
                                required property var modelData
                                required property int index
                                width: chapterList.width
                                height: 40
                                radius: 8
                                color: "#151925"
                                border.color: "#303648"

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: 10
                                    anchors.rightMargin: 8
                                    spacing: 8

                                    Rectangle {
                                        width: 8
                                        height: 8
                                        radius: 4
                                        color: modelData.fromDetector ? "#10b981" : "#3b82f6"
                                    }

                                    Text {
                                        text: formatUs(modelData.timeUs)
                                        color: "#9299ad"
                                        font.pixelSize: 11
                                        font.family: "monospace"
                                    }

                                    TextField {
                                        Layout.fillWidth: true
                                        text: modelData.title
                                        selectByMouse: true
                                        onEditingFinished: timeline.updateChapter(index, text, modelData.timeUs)
                                        contentItem: Text {
                                            text: parent.text
                                            color: "#cbd0df"
                                            font.pixelSize: 12
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 6; color: "#11151f"; border.color: "#20ffffff" }
                                    }

                                    ToolButton {
                                        text: "x"
                                        onClicked: timeline.removeChapter(index)
                                        contentItem: Text {
                                            text: parent.text
                                            color: "#fca5a5"
                                            font.pixelSize: 12
                                            font.bold: true
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 6; color: "#2a1220"; border.color: "#5b2233" }
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        visible: timeline.chapters.length === 0
                        Layout.fillWidth: true
                        text: "No chapters. Add one at the in-point, or promote highlights once the " +
                              "analysis has run."
                        color: "#7f859e"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }

                    Rectangle { Layout.fillWidth: true; height: 1; color: "#282e3e" }

                    Text {
                        Layout.fillWidth: true
                        visible: timeline.chapters.length > 0
                        text: "Chapters copy out as a YouTube description. " + timeline.chapters.length + " chapter(s), ready to paste."
                        color: "#7f859e"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }

                    Button {
                        Layout.fillWidth: true
                        visible: timeline.chapters.length > 0
                        text: "Copy chapters as YouTube description"
                        onClicked: {
                            // The engine renders the canonical text; this only
                            // places it on the clipboard so it can be pasted.
                            textAreaForCopy.text = timeline.chaptersAsYouTubeDescription
                            textAreaForCopy.selectAll()
                            textAreaForCopy.copy()
                            copyConfirmed.visible = true
                        }
                        contentItem: Text {
                            text: parent.text
                            color: "#d3caff"
                            font.pixelSize: 11
                            font.bold: true
                            horizontalAlignment: Text.AlignHCenter
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 10; color: "#273b76"; border.color: "#4b2f9b" }
                    }

                    Text {
                        id: copyConfirmed
                        visible: false
                        Layout.fillWidth: true
                        text: "Copied. Switch to your browser and paste it into the description box."
                        color: "#10b981"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                        onVisibleChanged: {
                            if (visible) {
                                copyResetTimer.restart()
                            }
                        }
                    }

                    Timer {
                        id: copyResetTimer
                        interval: 4000
                        repeat: false
                        onTriggered: copyConfirmed.visible = false
                    }

                    TextArea {
                        id: textAreaForCopy
                        visible: false
                        text: timeline.chaptersAsYouTubeDescription
                        readOnly: true
                    }
                }
            }
        }
    }

    // Keep the drag handles aligned whenever the engine changes the trim from
    // somewhere else, such as a hotkey or the nudge buttons above.
    Connections {
        target: timeline
        function onTrimChanged() {
            inHandle.x = strip.bodyX + timeline.inPercent / 100 * strip.bodyWidth - 6
            outHandle.x = strip.bodyX + timeline.outPercent / 100 * strip.bodyWidth - 6
        }
    }
}
