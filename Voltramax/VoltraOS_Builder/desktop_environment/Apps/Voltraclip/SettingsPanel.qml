import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - SettingsPanel
// ---------------------------------------------------------------------------
// Output, audio, project storage, VoltraPlay ceilings and the honest capability
// matrix.
//
// Every write goes through the engine's own apply*Settings so the encoder is
// told about the change rather than the UI merely holding it. The helpers below
// copy the whole settings map and patch only the keys they are asked to change,
// which is deliberately conservative: `videoSettings` carries fields this panel
// does not expose (encoderName, pacing, keyframe interval), and rebuilding the
// map from the visible controls would quietly reset them.
//
// The VoltraPlay section renders the engine's real ceiling table. Nothing in it
// is decorative: those ceilings are applied to a recording made on a handheld,
// and the cartridge loader is disabled with its reason shown because the
// handheld runtime is not present in this build.
// ---------------------------------------------------------------------------
Rectangle {
    id: settingsPanel
    color: "transparent"

    readonly property var engine: voltraclip
    readonly property var encoder: engine.encoder()
    readonly property var mixer: engine.audio()
    readonly property var store: engine.store()
    readonly property var playSupport: engine.playSupport()

    function pushVideo(patch) {
        var base = engine.videoSettings
        var next = {}
        var key
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        return engine.applyVideoSettings(next)
    }

    function pushAudio(patch) {
        var base = engine.audioSettings
        var next = {}
        var key
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        return engine.applyAudioSettings(next)
    }

    function pushCompositing(patch) {
        var base = engine.compositingSettings
        var next = {}
        var key
        for (key in base) {
            next[key] = base[key]
        }
        for (key in patch) {
            next[key] = patch[key]
        }
        return engine.applyCompositingSettings(next)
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

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 18
        spacing: 14

        // =========================================================================
        // Header
        // =========================================================================
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 2

            Text {
                text: "Settings"
                color: "white"
                font.pixelSize: 22
                font.bold: true
            }

            Text {
                Layout.fillWidth: true
                text: "Changes apply to the next session. The encoder cannot be reconfigured while a " +
                      "recording is running, and the controls say so when it is."
                color: "#9299ad"
                font.pixelSize: 13
                wrapMode: Text.WordWrap
            }
        }

        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true

            ColumnLayout {
                width: Math.max(1, availableWidth)
                spacing: 14

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 14

                    // ================================================================
                    // Output
                    // ================================================================
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: outputColumn.implicitHeight + 28
                        radius: 14
                        color: "#11151f"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: outputColumn
                            anchors.fill: parent
                            anchors.margins: 14
                            spacing: 10

                            RowLayout {
                                Layout.fillWidth: true

                                Text {
                                    text: "Output"
                                    color: "white"
                                    font.pixelSize: 14
                                    font.bold: true
                                    Layout.fillWidth: true
                                }

                                Text {
                                    text: encoder && encoder.hardwareAccelerated ? "HARDWARE" : "SOFTWARE"
                                    color: encoder && encoder.hardwareAccelerated ? "#10b981" : "#f59e0b"
                                    font.pixelSize: 10
                                    font.bold: true
                                    font.letterSpacing: 1.5
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10

                                Text { text: "Resolution"; color: "#9299ad"; font.pixelSize: 11; Layout.preferredWidth: 74 }

                                ComboBox {
                                    Layout.fillWidth: true
                                    model: ["1920 x 1080", "1280 x 720", "2560 x 1440", "3840 x 2160", "Match source"]
                                    onActivated: {
                                        if (index === 4) {
                                            var sourceSize = engine.capture() !== null ? engine.capture().sourceSize : null
                                            if (sourceSize && sourceSize.width > 0) {
                                                pushVideo({ width: sourceSize.width, height: sourceSize.height })
                                            } else {
                                                engine.setStatus("No source size is known yet, so resolution was left unchanged.")
                                            }
                                        } else {
                                            var label = currentText
                                            var parts = label.split("x")
                                            pushVideo({ width: parseInt(parts[0].trim()), height: parseInt(parts[1].trim()) })
                                        }
                                    }
                                    contentItem: Text {
                                        text: parent.displayText
                                        color: "#cbd0df"
                                        font.pixelSize: 12
                                        verticalAlignment: Text.AlignVCenter
                                        leftPadding: 12
                                        elide: Text.ElideRight
                                    }
                                    background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10

                                Text { text: "Frame rate"; color: "#9299ad"; font.pixelSize: 11; Layout.preferredWidth: 74 }

                                Repeater {
                                    model: [24, 30, 60]

                                    delegate: Rectangle {
                                        required property var modelData
                                        width: 54
                                        height: 30
                                        radius: 8
                                        color: engine.videoSettings.frameRate === modelData ? "#6244d3" : "#151925"
                                        border.color: engine.videoSettings.frameRate === modelData ? "#7c5ce6" : "#303648"

                                        Text {
                                            anchors.centerIn: parent
                                            text: modelData + " fps"
                                            color: engine.videoSettings.frameRate === modelData ? "white" : "#cbd0df"
                                            font.pixelSize: 11
                                            font.bold: engine.videoSettings.frameRate === modelData
                                        }

                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: pushVideo({ frameRate: modelData })
                                        }
                                    }
                                }

                                Item { Layout.fillWidth: true }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10

                                Text { text: "Quality"; color: "#9299ad"; font.pixelSize: 11; Layout.preferredWidth: 74 }

                                Slider {
                                    id: bitrateSlider
                                    Layout.fillWidth: true
                                    from: 1000
                                    to: 40000
                                    stepSize: 500
                                    value: engine.videoSettings.videoBitrateKbps
                                    onMoved: pushVideo({ videoBitrateKbps: Math.round(value) })

                                    background: Rectangle {
                                        x: bitrateSlider.leftPadding
                                        y: bitrateSlider.topPadding + bitrateSlider.availableHeight / 2 - height / 2
                                        width: bitrateSlider.availableWidth
                                        height: 6
                                        radius: 3
                                        color: "#252a39"

                                        Rectangle {
                                            width: bitrateSlider.visualPosition * parent.width
                                            height: parent.height
                                            radius: 3
                                            color: "#6244d3"
                                        }
                                    }

                                    handle: Rectangle {
                                        x: bitrateSlider.leftPadding + bitrateSlider.visualPosition * (bitrateSlider.availableWidth - width)
                                        y: bitrateSlider.topPadding + bitrateSlider.availableHeight / 2 - height / 2
                                        width: 16
                                        height: 16
                                        radius: 8
                                        color: "white"
                                        border.color: "#6244d3"
                                        border.width: 2
                                    }
                                }

                                Text {
                                    text: (engine.videoSettings.videoBitrateKbps / 1000).toFixed(1) + " Mb/s"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                    Layout.preferredWidth: 72
                                    horizontalAlignment: Text.AlignRight
                                }
                            }

                            GridLayout {
                                Layout.fillWidth: true
                                columns: 4
                                columnSpacing: 10
                                rowSpacing: 8

                                Text { text: "Encoder"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    Layout.fillWidth: true
                                    text: encoder && encoder.encoderName.length > 0 ? encoder.encoderName : "not opened"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                }

                                Text { text: "Keyframe"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: engine.videoSettings.keyFrameIntervalSeconds + " s"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }

                                Text { text: "Bitrate mode"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: {
                                        var modes = ["constant", "variable", "quality"]
                                        var index = engine.videoSettings.codecBitrateMode
                                        return index >= 0 && index < modes.length ? modes[index] : String(index)
                                    }
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                }

                                Text { text: "Pacing"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: {
                                        var pacing = engine.videoSettings.pacing
                                        return typeof pacing === "string" ? pacing.toUpperCase() : String(pacing)
                                    }
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Switch {
                                    checked: engine.videoSettings.hardwareAcceleration !== undefined
                                             ? engine.videoSettings.hardwareAcceleration : true
                                    onToggled: pushVideo({ hardwareAcceleration: checked })
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: "Hardware encoding. Turning this off forces the CPU encoder, which is " +
                                          "slower and uses more battery but is available on every machine."
                                    color: "#9299ad"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: encoder && encoder.available
                                      ? "Candidates in this build: " + encoder.encoderCandidates.join(", ")
                                      : "No encoder is compiled into this build, so recording cannot start."
                                color: encoder && encoder.available ? "#7f859e" : "#fca5a5"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            // Live encoder counters, so a user can see the
                            // encoder is genuinely working.
                            GridLayout {
                                Layout.fillWidth: true
                                columns: 4
                                columnSpacing: 10
                                rowSpacing: 6
                                visible: encoder && encoder.open

                                Text { text: "Frames"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: encoder ? encoder.framesWritten : 0; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Bytes"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: formatBytes(encoder ? encoder.bytesWritten : 0); color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Avg encode"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: encoder ? encoder.averageFrameEncodeMs.toFixed(2) + " ms" : "0 ms"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Audio samples"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: encoder ? encoder.audioSamplesWritten : 0; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                            }

                            Text {
                                visible: encoder && encoder.lastError.length > 0
                                Layout.fillWidth: true
                                text: encoder.lastError
                                color: "#fca5a5"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }
                    }

                    // ================================================================
                    // Audio
                    // ================================================================
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: audioColumn.implicitHeight + 28
                        radius: 14
                        color: "#11151f"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: audioColumn
                            anchors.fill: parent
                            anchors.margins: 14
                            spacing: 10

                            RowLayout {
                                Layout.fillWidth: true

                                Text {
                                    text: "Audio"
                                    color: "white"
                                    font.pixelSize: 14
                                    font.bold: true
                                    Layout.fillWidth: true
                                }

                                Text {
                                    text: mixer && mixer.available ? "WASAPI" : "unavailable"
                                    color: mixer && mixer.available ? "#10b981" : "#ef4444"
                                    font.pixelSize: 10
                                    font.bold: true
                                    font.letterSpacing: 1.5
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Switch {
                                    checked: mixer && mixer.microphoneMuted
                                    onToggled: mixer.microphoneMuted = checked
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: "Mute microphone"
                                    color: "#9299ad"
                                    font.pixelSize: 12
                                    verticalAlignment: Text.AlignVCenter
                                }

                                Switch {
                                    checked: mixer && mixer.systemAudioMuted
                                    onToggled: mixer.systemAudioMuted = checked
                                }
                                Text {
                                    Layout.fillWidth: true
                                    text: "Mute system audio"
                                    color: "#9299ad"
                                    font.pixelSize: 12
                                    verticalAlignment: Text.AlignVCenter
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10

                                Text { text: "Mic gain"; color: "#9299ad"; font.pixelSize: 11; Layout.preferredWidth: 62 }

                                Slider {
                                    id: micGainSlider
                                    Layout.fillWidth: true
                                    from: -24
                                    to: 24
                                    stepSize: 1
                                    value: mixer ? mixer.microphoneGainDb : 0
                                    onMoved: mixer.microphoneGainDb = value

                                    background: Rectangle {
                                        x: micGainSlider.leftPadding
                                        y: micGainSlider.topPadding + micGainSlider.availableHeight / 2 - height / 2
                                        width: micGainSlider.availableWidth
                                        height: 6
                                        radius: 3
                                        color: "#252a39"

                                        Rectangle {
                                            x: micGainSlider.leftPadding + micGainSlider.position * parent.width
                                            width: micGainSlider.visualPosition * parent.width - micGainSlider.position * parent.width
                                            height: parent.height
                                            radius: 3
                                            color: "#6244d3"
                                        }
                                    }

                                    handle: Rectangle {
                                        x: micGainSlider.leftPadding + micGainSlider.visualPosition * (micGainSlider.availableWidth - width)
                                        y: micGainSlider.topPadding + micGainSlider.availableHeight / 2 - height / 2
                                        width: 16
                                        height: 16
                                        radius: 8
                                        color: "white"
                                        border.color: "#6244d3"
                                        border.width: 2
                                    }
                                }

                                Text {
                                    text: (mixer ? mixer.microphoneGainDb : 0).toFixed(0) + " dB"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                    Layout.preferredWidth: 54
                                    horizontalAlignment: Text.AlignRight
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 10

                                Text { text: "Sys gain"; color: "#9299ad"; font.pixelSize: 11; Layout.preferredWidth: 62 }

                                Slider {
                                    id: systemGainSlider
                                    Layout.fillWidth: true
                                    from: -24
                                    to: 24
                                    stepSize: 1
                                    value: mixer ? mixer.systemGainDb : 0
                                    onMoved: mixer.systemGainDb = value

                                    background: Rectangle {
                                        x: systemGainSlider.leftPadding
                                        y: systemGainSlider.topPadding + systemGainSlider.availableHeight / 2 - height / 2
                                        width: systemGainSlider.availableWidth
                                        height: 6
                                        radius: 3
                                        color: "#252a39"

                                        Rectangle {
                                            width: systemGainSlider.visualPosition * parent.width
                                            height: parent.height
                                            radius: 3
                                            color: "#6244d3"
                                        }
                                    }

                                    handle: Rectangle {
                                        x: systemGainSlider.leftPadding + systemGainSlider.visualPosition * (systemGainSlider.availableWidth - width)
                                        y: systemGainSlider.topPadding + systemGainSlider.availableHeight / 2 - height / 2
                                        width: 16
                                        height: 16
                                        radius: 8
                                        color: "white"
                                        border.color: "#6244d3"
                                        border.width: 2
                                    }
                                }

                                Text {
                                    text: (mixer ? mixer.systemGainDb : 0).toFixed(0) + " dB"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                    Layout.preferredWidth: 54
                                    horizontalAlignment: Text.AlignRight
                                }
                            }

                            GridLayout {
                                Layout.fillWidth: true
                                columns: 4
                                columnSpacing: 10
                                rowSpacing: 6

                                Text { text: "Sample rate"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: mixer ? mixer.sampleRate + " Hz" : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Channels"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: mixer ? mixer.channelCount : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }

                                Text { text: "Mic level"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: mixer ? mixer.microphoneLevel.toFixed(3) : "0.000"
                                    color: mixer && mixer.microphoneClipping ? "#ef4444" : "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }
                                Text { text: "Sys level"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: mixer ? mixer.systemLevel.toFixed(3) : "0.000"
                                    color: mixer && mixer.systemClipping ? "#ef4444" : "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: {
                                    if (!mixer) {
                                        return "The mixer could not be created."
                                    }
                                    if (mixer.microphoneClipping || mixer.systemClipping) {
                                        return "A channel is clipping. Lower that gain before recording; clipped audio " +
                                               "cannot be repaired afterwards."
                                    }
                                    if (!mixer.microphoneAvailable && !mixer.systemAudioAvailable) {
                                        return "No microphone and no loopback device were found. The recording will be silent."
                                    }
                                    return "Microphone " + (mixer.microphoneAvailable ? "found" : "missing")
                                         + ", system audio " + (mixer.systemAudioAvailable ? "found" : "missing") + "."
                                }
                                color: {
                                    if (mixer && (mixer.microphoneClipping || mixer.systemClipping)) {
                                        return "#ef4444"
                                    }
                                    if (mixer && !mixer.microphoneAvailable && !mixer.systemAudioAvailable) {
                                        return "#f59e0b"
                                    }
                                    return "#9299ad"
                                }
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            Text {
                                visible: mixer && mixer.lastError.length > 0
                                Layout.fillWidth: true
                                text: mixer.lastError
                                color: "#fca5a5"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }
                        }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 14

                    // ================================================================
                    // Project storage and autosave
                    // ================================================================
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: projectColumn.implicitHeight + 28
                        radius: 14
                        color: "#11151f"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: projectColumn
                            anchors.fill: parent
                            anchors.margins: 14
                            spacing: 10

                            Text {
                                text: "Project and autosave"
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Switch {
                                    checked: store ? store.autosaveEnabled : true
                                    onToggled: store.autosaveEnabled = checked
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: "Autosave the project while recording. Saves go through a temp file and an " +
                                          "atomic rename, so a power cut cannot corrupt the previous good copy."
                                    color: "#9299ad"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Text { text: "Every"; color: "#9299ad"; font.pixelSize: 11 }

                                SpinBox {
                                    from: 5
                                    to: 600
                                    stepSize: 5
                                    value: store ? store.autosaveIntervalSeconds : 30
                                    onValueModified: store.autosaveIntervalSeconds = value
                                }

                                Text { text: "seconds"; color: "#9299ad"; font.pixelSize: 11 }

                                Item { Layout.fillWidth: true }

                                Button {
                                    text: "Save now"
                                    onClicked: engine.saveProject()
                                    contentItem: Text {
                                        text: parent.text
                                        color: "white"
                                        font.pixelSize: 11
                                        font.bold: true
                                        horizontalAlignment: Text.AlignHCenter
                                        verticalAlignment: Text.AlignVCenter
                                    }
                                    background: Rectangle { radius: 8; color: "#6244d3" }
                                }
                            }

                            GridLayout {
                                Layout.fillWidth: true
                                columns: 2
                                columnSpacing: 10
                                rowSpacing: 6

                                Text { text: "Root"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    Layout.fillWidth: true
                                    text: store ? store.rootPath : "-"
                                    color: store && store.writable ? "#cbd0df" : "#fca5a5"
                                    font.pixelSize: 11
                                    elide: Text.ElideMiddle
                                }

                                Text { text: "Status"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    Layout.fillWidth: true
                                    text: store ? store.rootStatus : "-"
                                    color: store && store.writable ? "#10b981" : "#fca5a5"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                }

                                Text { text: "Saved"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: store ? store.saveCount + " times" : "-"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                }

                                Text { text: "Free on disk"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: store ? formatBytes(store.freeBytes()) : "-"
                                    color: store && store.freeBytes() < 4 * 1024 * 1024 * 1024 ? "#ef4444" : "#10b981"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }

                                Text { text: "Project library"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: store ? store.projects.length + " saved" : "-"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                }
                            }

                            Text {
                                visible: store && store.lockedByAnotherInstance
                                Layout.fillWidth: true
                                text: "Another VoltraClip instance is holding the project lock, so this one will " +
                                      "not autosave into the same folder. That is deliberate: two writers would " +
                                      "interleave and corrupt the project."
                                color: "#f59e0b"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            // Crash recovery, rendered from the store's own
                            // scan rather than a banner that promises a
                            // recovery the store has not found.
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 6
                                visible: store && store.recoverableSessions.length > 0

                                Text {
                                    text: "Left over from a previous run"
                                    color: "#f59e0b"
                                    font.pixelSize: 12
                                    font.bold: true
                                }

                                Repeater {
                                    model: store ? store.recoverableSessions : []

                                    delegate: Rectangle {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        height: recoveryRow.implicitHeight + 20
                                        radius: 10
                                        color: "#1a1610"
                                        border.color: "#5b4a1e"

                                        RowLayout {
                                            id: recoveryRow
                                            anchors.fill: parent
                                            anchors.margins: 10
                                            spacing: 10

                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                spacing: 2

                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.title !== undefined ? modelData.title : "Untitled session"
                                                    color: "white"
                                                    font.pixelSize: 12
                                                    font.bold: true
                                                    elide: Text.ElideRight
                                                }

                                                Text {
                                                    Layout.fillWidth: true
                                                    text: {
                                                        var bits = []
                                                        if (modelData.framesWritten !== undefined) {
                                                            bits.push(modelData.framesWritten + " frames written")
                                                        }
                                                        if (modelData.finalised !== undefined) {
                                                            bits.push(modelData.finalised ? "file finalised and playable"
                                                                                         : "file not finalised, not playable")
                                                        }
                                                        return bits.join("  |  ")
                                                    }
                                                    color: "#9299ad"
                                                    font.pixelSize: 11
                                                    wrapMode: Text.WordWrap
                                                }
                                            }

                                            Button {
                                                text: "Keep"
                                                onClicked: store.adoptRecoveryBundle(modelData.path)
                                                contentItem: Text {
                                                    text: parent.text
                                                    color: "#d3caff"
                                                    font.pixelSize: 11
                                                    font.bold: true
                                                    horizontalAlignment: Text.AlignHCenter
                                                    verticalAlignment: Text.AlignVCenter
                                                }
                                                background: Rectangle { radius: 8; color: "#273b76"; border.color: "#4b2f9b" }
                                            }

                                            Button {
                                                text: "Discard"
                                                onClicked: store.discardRecoveryBundle(modelData.path)
                                                contentItem: Text {
                                                    text: parent.text
                                                    color: "#fca5a5"
                                                    font.pixelSize: 11
                                                    horizontalAlignment: Text.AlignHCenter
                                                    verticalAlignment: Text.AlignVCenter
                                                }
                                                background: Rectangle { radius: 8; color: "#2a1220"; border.color: "#5b2233" }
                                            }
                                        }
                                    }
                                }
                            }

                            Text {
                                visible: store && store.recoverableSessions.length === 0
                                text: "No abandoned sessions were found in the project folder."
                                color: "#7f859e"
                                font.pixelSize: 11
                            }
                        }
                    }

                    // ================================================================
                    // VoltraPlay ceilings
                    // ================================================================
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: playColumn.implicitHeight + 28
                        radius: 14
                        color: "#11151f"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: playColumn
                            anchors.fill: parent
                            anchors.margins: 14
                            spacing: 10

                            RowLayout {
                                Layout.fillWidth: true

                                Text {
                                    text: "VoltraPlay handheld"
                                    color: "white"
                                    font.pixelSize: 14
                                    font.bold: true
                                    Layout.fillWidth: true
                                }

                                Text {
                                    text: playSupport ? playSupport.runtimeIdentity : "-"
                                    color: playSupport && playSupport.isHandheld ? "#10b981" : "#7f859e"
                                    font.pixelSize: 10
                                    font.bold: true
                                    font.letterSpacing: 1
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: playSupport ? playSupport.handheldStatus : "-"
                                color: playSupport && playSupport.isHandheld ? "#10b981" : "#f59e0b"
                                font.pixelSize: 12
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            GridLayout {
                                Layout.fillWidth: true
                                columns: 4
                                columnSpacing: 10
                                rowSpacing: 6
                                visible: playSupport !== null

                                Text { text: "Max width"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: playSupport ? playSupport.maxWidth : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Max height"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: playSupport ? playSupport.maxHeight : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }

                                Text { text: "Max fps"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: playSupport ? playSupport.maxFrameRate : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                                Text { text: "Memory"; color: "#7f859e"; font.pixelSize: 11 }
                                Text { text: playSupport ? playSupport.memoryBudgetMb + " MB" : "-"; color: "#cbd0df"; font.pixelSize: 11; font.family: "monospace" }
                            }

                            // Features the ceiling table removes, with the
                            // engine's own explanation attached to each.
                            ColumnLayout {
                                Layout.fillWidth: true
                                spacing: 6
                                visible: playSupport && playSupport.disabledFeatures.length > 0

                                Text {
                                    text: "Not available on the handheld"
                                    color: "#9299ad"
                                    font.pixelSize: 11
                                    font.bold: true
                                }

                                Repeater {
                                    model: playSupport ? playSupport.disabledFeatures : []

                                    delegate: Rectangle {
                                        required property var modelData
                                        Layout.fillWidth: true
                                        height: disabledRow.implicitHeight + 16
                                        radius: 8
                                        color: "#151925"
                                        border.color: "#303648"

                                        RowLayout {
                                            id: disabledRow
                                            anchors.fill: parent
                                            anchors.margins: 8
                                            spacing: 8

                                            Text {
                                                Layout.fillWidth: true
                                                text: {
                                                    if (typeof modelData === "string") {
                                                        return modelData
                                                    }
                                                    var name = modelData.feature !== undefined ? modelData.feature : modelData.name
                                                    var reason = modelData.reason !== undefined ? modelData.reason : ""
                                                    return reason.length > 0 ? name + " - " + reason : name
                                                }
                                                color: "#cbd0df"
                                                font.pixelSize: 11
                                                wrapMode: Text.WordWrap
                                            }
                                        }
                                    }
                                }
                            }

                            Rectangle { Layout.fillWidth: true; height: 1; color: "#282e3e" }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Text {
                                    Layout.fillWidth: true
                                    text: playSupport
                                          ? (playSupport.cartridgeLoadingEnabled
                                                ? "Cartridge loading is enabled."
                                                : "Cartridge loading is disabled: " + playSupport.cartridgeDisabledReason)
                                          : "-"
                                    color: playSupport && playSupport.cartridgeLoadingEnabled ? "#10b981" : "#f59e0b"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                    lineHeight: 1.3
                                }

                                Text {
                                    text: playSupport ? "v" + playSupport.cartridgeManifestVersion : ""
                                    color: "#7f859e"
                                    font.pixelSize: 10
                                    font.family: "monospace"
                                }
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Text {
                                    Layout.fillWidth: true
                                    text: playSupport
                                          ? (playSupport.syncAvailable
                                                ? "Sync: " + playSupport.syncStatus
                                                : "Sync unavailable: " + playSupport.syncStatus)
                                          : "-"
                                    color: "#9299ad"
                                    font.pixelSize: 11
                                    wrapMode: Text.WordWrap
                                }
                            }
                        }
                    }
                }

                // ================================================================
                // Honest capability matrix
                // ================================================================
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: capabilityColumn.implicitHeight + 28
                    radius: 14
                    color: "#11151f"
                    border.color: "#282e3e"

                    ColumnLayout {
                        id: capabilityColumn
                        anchors.fill: parent
                        anchors.margins: 14
                        spacing: 10

                        Text {
                            text: "What this build can actually do"
                            color: "white"
                            font.pixelSize: 14
                            font.bold: true
                        }

                        Text {
                            Layout.fillWidth: true
                            text: engine.honestSummary()
                            color: "#cbd0df"
                            font.pixelSize: 12
                            wrapMode: Text.WordWrap
                            lineHeight: 1.35
                        }

                        Flow {
                            Layout.fillWidth: true
                            spacing: 8

                            Repeater {
                                model: engine.capabilityMatrix()

                                delegate: Rectangle {
                                    required property var modelData
                                    width: capabilityChip.implicitWidth + 26
                                    height: 30
                                    radius: 15
                                    color: modelData.available ? "#12241f" : "#2a1518"
                                    border.color: modelData.available ? "#1f5b4a" : "#5b2233"

                                    Text {
                                        id: capabilityChip
                                        anchors.centerIn: parent
                                        text: {
                                            var label = modelData.name !== undefined ? modelData.name : String(modelData)
                                            var suffix = modelData.available ? "" : " - unavailable"
                                            return label + suffix
                                        }
                                        color: modelData.available ? "#6ee7b7" : "#f7b6c6"
                                        font.pixelSize: 11
                                    }

                                    Tooltip {
                                        visible: capabilityMouse.containsMouse
                                        text: modelData.reason !== undefined ? modelData.reason : ""
                                        delay: 300
                                    }

                                    MouseArea {
                                        id: capabilityMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                    }
                                }
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: engine.captureBackend
                            color: "#7f859e"
                            font.pixelSize: 11
                        }
                    }
                }
            }
        }
    }
}
