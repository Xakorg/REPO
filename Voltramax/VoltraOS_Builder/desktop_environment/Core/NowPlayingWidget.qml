import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ============================================================================
// VOLT SHELL - NOW PLAYING WIDGET
// ============================================================================
// Binds the REAL media player surface (SoundService): the QMediaPlayer
// position, duration, title and source. Nothing here is simulated.
//
//   - The title is whatever the played file really is (or the title an
//     app passed to desktop.openMedia(path, title)).
//   - The progress bar is the player's actual position, refreshed by the
//     player's own positionChanged signal.
//   - Media library knows only what this session played (real history),
//     nothing invented.
// ============================================================================
Item {
    id: nowPlaying

    property var shell: null

    width: 250
    height: nowPlayingInner.height + 16
    visible: VoltraDaemon.sound.currentSource !== ""
             || mediaPathInput.text.length > 0

    Rectangle {
        id: nowPlayingCard
        anchors.fill: parent
        radius: 12
        color: Qt.rgba(10/255, 12/255, 18/255, 0.92)
        border.color: Qt.rgba(168/255, 85/255, 247/255, 0.4)

        ColumnLayout {
            id: nowPlayingInner
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 10
            spacing: 6

            RowLayout {
                Layout.fillWidth: true

                Text {
                    text: "Now Playing"
                    color: "#a855f7"
                    font.family: "Inter"
                    font.pixelSize: 10
                    font.bold: true
                    Layout.fillWidth: true
                }

                Text {
                    text: VoltraDaemon.sound.playing ? "playing" : "paused"
                    color: VoltraDaemon.sound.playing ? "#34d399" : "#6b7280"
                    font.family: "Inter"
                    font.pixelSize: 10
                }
            }

            Text {
                Layout.fillWidth: true
                text: VoltraDaemon.sound.currentTitle !== ""
                      ? VoltraDaemon.sound.currentTitle
                      : "no media yet"
                color: "white"
                font.family: "Inter"
                font.pixelSize: 13
                font.bold: true
                elide: Text.ElideRight
            }

            Slider {
                id: positionSlider
                Layout.fillWidth: true
                from: 0
                to: Math.max(1, VoltraDaemon.sound.durationMs)
                enabled: VoltraDaemon.sound.durationMs > 0
                value: VoltraDaemon.sound.positionMs
                onMoved: VoltraDaemon.sound.seek(value)
            }

            RowLayout {
                Layout.fillWidth: true

                Text {
                    text: fmt(VoltraDaemon.sound.positionMs)
                    color: "#8d8da8"
                    font.family: "Inter"
                    font.pixelSize: 10
                    Layout.preferredWidth: 44
                }
                Item { Layout.fillWidth: true }
                Text {
                    text: fmt(VoltraDaemon.sound.durationMs)
                    color: "#8d8da8"
                    font.family: "Inter"
                    font.pixelSize: 10
                    Layout.preferredWidth: 44
                    horizontalAlignment: Text.AlignRight
                }
            }

            RowLayout {
                Layout.fillWidth: true

                Item { Layout.fillWidth: true }

                Rectangle {
                    width: 34; height: 30; radius: 8
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.06)
                    Text {
                        anchors.centerIn: parent
                        text: VoltraDaemon.sound.playing ? "II" : ">"
                        color: "white"
                        font.family: "Inter"
                        font.pixelSize: 14
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: VoltraDaemon.sound.togglePlayPause()
                    }
                }

                Rectangle {
                    width: 34; height: 30; radius: 8
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.06)
                    Text {
                        anchors.centerIn: parent
                        text: "S"
                        color: "white"
                        font.family: "Inter"
                        font.pixelSize: 13
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: VoltraDaemon.sound.stop()
                    }
                }

                Item { Layout.fillWidth: true }
            }

            // Real open-row: type a media path on this machine and play it.
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                visible: openRowVisible

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 26
                    radius: 6
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.08)
                    border.color: mediaPathInput.activeFocus
                                  ? "#a855f7" : Qt.rgba(255/255, 255/255, 255/255, 0.15)
                    TextInput {
                        id: mediaPathInput
                        anchors.fill: parent
                        anchors.margins: 5
                        color: "white"
                        font.family: "Inter"
                        font.pixelSize: 11
                        clip: true
                        Keys.onReturnPressed: playTyped()
                        Keys.onEnterPressed: playTyped()
                    }
                    Text {
                        anchors.fill: parent
                        anchors.margins: 5
                        visible: mediaPathInput.text.length === 0
                        text: "media file path..."
                        color: "#6b7280"
                        font.family: "Inter"
                        font.pixelSize: 11
                    }
                }

                Text {
                    text: "Play"
                    color: "#a855f7"
                    font.family: "Inter"
                    font.pixelSize: 12
                    font.bold: true
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: playTyped()
                    }
                }
            }

            Item { Layout.fillHeight: 4 }
        }
    }

    property bool openRowVisible: true

    function playTyped() {
        var p = mediaPathInput.text.trim()
        if (p.length === 0)
            return
        VoltraDaemon.sound.playMedia(p)
    }
    function fmt(ms) {
        var s = Math.floor(ms / 1000)
        var m = Math.floor(s / 60)
        s = s % 60
        return (m < 10 ? "0" + m : m) + ":" + (s < 10 ? "0" + s : s)
    }
}
