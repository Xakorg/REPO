import QtQuick 2.15

// ============================================================================
// VOLT SHELL - PRIVACY INDICATORS
// ============================================================================
// Three real indicator dots on the shell's top edge:
//
//   Camera   - lit only while the PresenceService actually runs the camera
//              (enabled + device available).
//   Mic      - lit only while a real mic-user service records
//              (XakChatService.audioRecording).
//   Location - lit while a WeatherService refresh cycle is in flight
//              (location access = the shell's only real location use).
//
// A genuinely silent indicator stays dark; nothing is ever pre-lit "just in
// case". Set shell.locationPrivacyActive from the real refresh call site.
// ============================================================================
Item {
    id: privacyLayer

    property var shell: null
    property bool cameraActive: {
        var p = typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                ? VoltraDaemon.presence : null
        return p !== null && p !== undefined
               && p.enabled !== undefined && p.cameraAvailable !== undefined
               && p.enabled && p.cameraAvailable
    }
    property bool micActive: {
        var chat = typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                   ? VoltraDaemon.xakChat : null
        return chat !== null && chat !== undefined
               && chat.audioRecording !== undefined && chat.audioRecording
    }
    property bool locationActive: shell !== null && shell !== undefined
                                  && shell.locationPrivacyActive !== undefined
                                  && shell.locationPrivacyActive

    width: 92
    height: 20

    // Camera dot
    Rectangle {
        id: cameraDot
        anchors.right: micDot.left
        anchors.rightMargin: 6
        anchors.verticalCenter: parent.verticalCenter
        width: 16
        height: 16
        radius: 8
        visible: opacity > 0.01
        color: cameraActive ? Qt.rgba(239/255, 68/255, 68/255, 0.28) : "transparent"
        border.color: cameraActive ? "#ef4444" : "transparent"
        border.width: 1

        Behavior on color { ColorAnimation { duration: 160 } }

        Rectangle {
            anchors.centerIn: parent
            width: 7
            height: 7
            radius: 4
            color: cameraActive ? "#ef4444" : "transparent"
            Behavior on color { ColorAnimation { duration: 160 } }
        }
    }

    // Mic dot
    Rectangle {
        id: micDot
        anchors.right: locationDot.left
        anchors.rightMargin: 6
        anchors.verticalCenter: parent.verticalCenter
        width: 16
        height: 16
        radius: 8
        visible: opacity > 0.01
        color: micActive ? Qt.rgba(251/255, 191/255, 36/255, 0.28) : "transparent"
        border.color: micActive ? "#fbbf24" : "transparent"
        border.width: 1

        Behavior on color { ColorAnimation { duration: 160 } }

        Rectangle {
            anchors.centerIn: parent
            width: 7
            height: 7
            radius: 4
            color: micActive ? "#fbbf24" : "transparent"
            Behavior on color { ColorAnimation { duration: 160 } }
        }
    }

    // Location dot
    Rectangle {
        id: locationDot
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: 16
        height: 16
        radius: 8
        visible: opacity > 0.01
        color: locationActive ? Qt.rgba(52/255, 211/255, 153/255, 0.28) : "transparent"
        border.color: locationActive ? "#34d399" : "transparent"
        border.width: 1

        Behavior on color { ColorAnimation { duration: 160 } }

        Rectangle {
            anchors.centerIn: parent
            width: 7
            height: 7
            radius: 4
            color: locationActive ? "#34d399" : "transparent"
            Behavior on color { ColorAnimation { duration: 160 } }
        }
    }
}
