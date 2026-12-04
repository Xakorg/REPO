import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ============================================================================
// VOLT SHELL - LIVE ACTIVITIES
// ============================================================================
// Panels live on shell.data.launched / raiseApplicationRoot for real sources:
//
//   Game telemetry  - real GameAggregatorService.telemetryUpdated pushes.
//   Vault extracts  - real Secure Vault extract progress pushes.
//   Downloads / scores / deliveries - any shell provider can push through the
//                     public API (registerActivity/updateActivity/finishActivity).
//                     If none has pushed, the panel says exactly that:
//                     "no provider has pushed an activity" - nothing invented.
// ============================================================================
Item {
    id: livePanel

    property var shell: null

    signal dismissed()

    function present() {
        visible = true
        panel.opacity = 1.0
    }

    function dismiss() {
        panel.opacity = 0.0
        visible = false
        dismissed()
    }

    visible: false
    z: 61
    x: 16
    y: 64
    width: 300
    height: Math.min(420, activitiesColumn.height + 70)

    MouseArea { anchors.fill: parent; onClicked: livePanel.dismiss() }

    Rectangle {
        id: panel
        anchors.fill: parent
        radius: 14
        color: Qt.rgba(10/255, 12/255, 18/255, 0.95)
        border.color: Qt.rgba(52/255, 211/255, 153/255, 0.45)
        opacity: 0

        Behavior on opacity { NumberAnimation { duration: 120 } }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 12
            spacing: 8

            RowLayout {
                Layout.fillWidth: true

                Text {
                    text: "Live Activities"
                    color: "white"
                    font.family: "Syne"
                    font.pixelSize: 15
                    font.bold: true
                    Layout.fillWidth: true
                }
                Text {
                    text: livePanel.activityCount() + ""
                    color: "#34d399"
                    font.family: "Inter"
                    font.pixelSize: 12
                    font.bold: true
                }
            }

            Repeater {
                model: shell !== null && shell !== undefined
                       && shell.liveActivities !== undefined ? shell.liveActivities : []

                delegate: Rectangle {
                    Layout.fillWidth: true
                    height: 64
                    radius: 10
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                    border.color: livePanel.tintBorder(modelData.tint)

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 8
                        spacing: 3

                        RowLayout {
                            Layout.fillWidth: true

                            Text {
                                Layout.fillWidth: true
                                text: modelData.title
                                color: "white"
                                font.family: "Inter"
                                font.pixelSize: 12
                                font.bold: true
                                elide: Text.ElideRight
                            }
                            Text {
                                text: modelData.finished ? "done" : ""
                                color: "#34d399"
                                font.family: "Inter"
                                font.pixelSize: 10
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: modelData.subtitle
                            color: "#9ca3af"
                            font.family: "Inter"
                            font.pixelSize: 11
                            elide: Text.ElideRight
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            visible: !modelData.finished
                                     && modelData.progress !== undefined

                            Rectangle {
                                width: parent.width - progressLabel.width - 8
                                height: 5
                                radius: 2
                                color: Qt.rgba(255/255, 255/255, 255/255, 0.1)

                                Rectangle {
                                    anchors.left: parent.left
                                    anchors.top: parent.top
                                    anchors.bottom: parent.bottom
                                    width: parent.width
                                           * Math.max(0, Math.min(1, modelData.progress === undefined ? 0 : modelData.progress))
                                    radius: 2
                                    color: modelData.tint !== undefined ? modelData.tint : "#34d399"                                }
                            }
                            Text {
                                id: progressLabel
                                text: Math.round((modelData.progress === undefined ? 0 : modelData.progress) * 100) + "%"
                                color: "#6b7280"
                                font.family: "Inter"
                                font.pixelSize: 10
                            }
                        }
                    }
                }
            }

            Text {
                Layout.fillWidth: true
                visible: livePanel.activityCount() === 0
                text: "no provider has pushed an activity\n(games, vault extracts and download providers push here)"
                color: "#6b7280"
                font.family: "Inter"
                font.pixelSize: 11
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.WordWrap
            }

            Item { Layout.fillHeight: true }
        }
    }

    function activityCount() {
        if (shell === null || shell === undefined
                || shell.liveActivities === undefined)
            return 0
        return shell.liveActivities.length
    }

    // tint can be any color (string or QColor). Strings win for robustness.
    function tintBorder(tint) {
        if (tint === undefined || tint === null)
            return Qt.rgba(255/255, 255/255, 255/255, 0.12)
        return tint
    }
}
