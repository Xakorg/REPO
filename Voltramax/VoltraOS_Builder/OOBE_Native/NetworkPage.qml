import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 3 — Network
//
// Right half: the real radio scan — OOBE.networks is filled from a live OS
// scan (netsh on the Windows host, nmcli under VoltraOS), with signal
// strength, security and saved-profile state straight from the backend.
// Secured networks expand an inline password row; saved ones are tried
// automatically once, exactly like the desktop will do later.
//
// Left half: a drawn router scene with live connection state, so the page
// has a face to go with the list.
// ---------------------------------------------------------------------------
Item {
    id: root

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so picking a language anywhere in setup repaints this page.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    width: 1920
    height: 1080

    property string pendingSsid: ""
    property bool passwordPrompt: false
    property bool autoTried: false

    // =====================================================================
    // LEFT — headline + router scene
    // =====================================================================
    Column {
        x: 110; y: 150
        spacing: 14

        Text {
            text: root.tr("oobe.net.title", "Stay connected")
            font.family: "Syne"
            font.pixelSize: 54
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            width: 700
            wrapMode: Text.WordWrap
            text: root.tr("oobe.net.subtitle", "Wi-Fi makes setup fly — sign-in, time and updates all arrive over the air.")
            font.pixelSize: 20
            color: mainWindow.cText2
        }
    }

    // ---- router illustration ---------------------------------------------
    Item {
        id: routerArt
        x: 170; y: 400
        width: 640; height: 420

        // signal arcs above the router, drawn live
        Canvas {
            id: signalCanvas
            x: 190; y: 0; width: 260; height: 160
            onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                var cx = width / 2, cy = height - 6
                var live = OOBE.currentNetwork !== "" || OOBE.scanning
                var radii = [40, 76, 112, 148]
                ctx.lineWidth = 9
                ctx.lineCap = "round"
                for (var i = 0; i < radii.length; i++) {
                    var alpha = live ? (0.9 - i * 0.17) : 0.18
                    ctx.strokeStyle = (OOBE.currentNetwork !== "")
                            ? "rgba(22,163,74," + alpha + ")"
                            : (OOBE.scanning ? "rgba(47,109,246," + alpha + ")"
                                             : "rgba(147,159,189," + alpha + ")")
                    ctx.beginPath()
                    ctx.arc(cx, cy, radii[i], Math.PI * 1.2, Math.PI * 1.8)
                    ctx.stroke()
                }
            }
        }
        Timer {
            interval: 700
            running: OOBE.scanning || OOBE.currentNetwork !== ""
            repeat: true
            onTriggered: signalCanvas.requestPaint()
        }
        Connections {
            target: OOBE
            function onCurrentNetworkChanged() { signalCanvas.requestPaint() }
            function onScanningChanged() { signalCanvas.requestPaint() }
        }

        // router body
        Rectangle {
            x: 120; y: 170; width: 400; height: 150; radius: 28
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder
            border.width: 2

            // antennas
            Rectangle {
                x: 60; y: -74; width: 12; height: 84; radius: 6
                color: "#33436b"
                transform: Rotation { origin.x: 6; origin.y: 84; angle: -18 }
            }
            Rectangle {
                x: 328; y: -74; width: 12; height: 84; radius: 6
                color: "#33436b"
                transform: Rotation { origin.x: 6; origin.y: 84; angle: 18 }
            }

            // status LEDs
            Row {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 36
                spacing: 18
                Repeater {
                    model: 3
                    Rectangle {
                        width: 18; height: 18; radius: 9
                        color: index === 0
                               ? (OOBE.currentNetwork !== "" ? mainWindow.cSuccess
                                  : (OOBE.scanning ? mainWindow.cAccent : "#c3cce0"))
                               : (index === 1 ? (OOBE.isConnecting ? mainWindow.cWarn : "#dde3f0")
                                              : "#dde3f0")
                        SequentialAnimation on opacity {
                            running: (index === 1 && OOBE.isConnecting) || (index === 0 && OOBE.scanning)
                            loops: Animation.Infinite
                            NumberAnimation { to: 0.35; duration: 500 }
                            NumberAnimation { to: 1.0; duration: 500 }
                        }
                    }
                }
            }

            // ssid readout on the router face
            Text {
                anchors.verticalCenter: parent.verticalCenter
                anchors.right: parent.right
                anchors.rightMargin: 36
                text: OOBE.currentNetwork !== "" ? OOBE.currentNetwork
                      : (OOBE.scanning ? root.tr("oobe.net.scanningShort", "Scanning…")
                                       : root.tr("oobe.net.noConnShort", "Not connected"))
                font.pixelSize: 19
                font.weight: Font.DemiBold
                color: OOBE.currentNetwork !== "" ? mainWindow.cSuccess : mainWindow.cMuted
            }
        }

        // device cards floating beside the router
        Repeater {
            model: [
                { icon: "laptop",  label: root.tr("oobe.net.devThis", "This device"), dx: 0,   dy: 0 },
                { icon: "tablet",  label: root.tr("oobe.net.devTablet", "Tablet"),     dx: 470, dy: 40 },
                { icon: "console", label: root.tr("oobe.net.devConsole", "Console"),   dx: 40,  dy: 330 }
            ]
            delegate: Rectangle {
                x: modelData.dx; y: modelData.dy
                width: 168; height: 64; radius: 18
                color: mainWindow.cSurface
                border.color: mainWindow.cBorder
                Row {
                    anchors.centerIn: parent
                    spacing: 12
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: modelData.icon; pixelSize: 24; color: mainWindow.cAccent }
                    Text { anchors.verticalCenter: parent.verticalCenter; text: modelData.label; font.pixelSize: 15; font.weight: Font.DemiBold; color: mainWindow.cText2 }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite
                    PauseAnimation { duration: index * 500 }
                    NumberAnimation { to: modelData.dy - 10; duration: 2200; easing.type: Easing.InOutSine }
                    NumberAnimation { to: modelData.dy; duration: 2200; easing.type: Easing.InOutSine }
                }
            }
        }

        // saved-profiles stat (real backend count)
        Rectangle {
            x: 210; y: 340
            width: statRow.width + 44; height: 56; radius: 18
            color: "#142f6df6"
            border.color: "#332f6df6"
            Row {
                id: statRow
                anchors.centerIn: parent
                spacing: 10
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "key"; pixelSize: 19; color: mainWindow.cAccent }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: OOBE.knownNetworks.length + " " + root.tr("oobe.net.savedWord", "saved profile(s) on this device")
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                    color: mainWindow.cAccent
                }
            }
        }
    }

    // =====================================================================
    // Xak Opal prompt — the assistant offers the two things it can really
    // do here: run a fresh scan, or try the saved profiles once. Shown only
    // when Xak AI is enabled (a user who turned it off gets no chatter),
    // and dismissible for the rest of setup.
    // =====================================================================
    Rectangle {
        id: xakPrompt
        visible: OOBE.enableXakAI && !xakPrompt.dismissed
        x: 110; y: 860
        width: 830; height: 160
        radius: 24
        color: "rgba(124,58,237,0.06)"
        border.color: "rgba(124,58,237,0.3)"

        property bool dismissed: false

        opacity: visible ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 220 } }

        Row {
            anchors.fill: parent
            anchors.margins: 22
            spacing: 18

            // Xak's face — the sparkle mark on a gradient disc
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 62; height: 62; radius: 20
                gradient: Gradient {
                    GradientStop { position: 0.0; color: mainWindow.cAccent }
                    GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                }
                Icon { anchors.centerIn: parent; name: "sparkle"; pixelSize: 28; color: "white" }
            }

            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: 540
                spacing: 8

                Text {
                    text: root.tr("oobe.net.xakTitle", "Xak Opal can handle this")
                    font.pixelSize: 19
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.net.xakBody",
                                  "Want me to rescan, or try the networks this laptop already knows? Both run the same real commands the desktop uses.")
                    font.pixelSize: 14.5
                    color: mainWindow.cText2
                }

                Row {
                    spacing: 10

                    Rectangle {                       // rescan for me
                        width: scanRow.width + 26; height: 42; radius: 14
                        color: mainWindow.cAccent
                        Row {
                            id: scanRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "refresh"; pixelSize: 15; color: "white" }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.net.xakScan", "Rescan for me")
                                font.pixelSize: 14.5
                                font.weight: Font.DemiBold
                                color: "white"
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: OOBE.scanNetworks()
                        }
                    }

                    Rectangle {                       // connect what I know
                        width: autoRow.width + 26; height: 42; radius: 14
                        color: mainWindow.cSurface
                        border.color: mainWindow.cBorder
                        Row {
                            id: autoRow
                            anchors.centerIn: parent
                            spacing: 8
                            Icon { anchors.verticalCenter: parent.verticalCenter; name: "wifi"; pixelSize: 15; color: mainWindow.cAccent2 }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: root.tr("oobe.net.xakAuto", "Connect what I know")
                                font.pixelSize: 14.5
                                font.weight: Font.DemiBold
                                color: mainWindow.cText
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: OOBE.autoConnectKnown()
                        }
                    }
                }
            }

            // dismiss — Xak stays quiet for the rest of setup
            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                anchors.right: parent.right
                width: 34; height: 34; radius: 12
                color: dismissHover.containsMouse ? "rgba(124,58,237,0.14)" : "transparent"
                HoverHandler { id: dismissHover }
                Icon { anchors.centerIn: parent; name: "close"; pixelSize: 15; color: mainWindow.cText2 }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: xakPrompt.dismissed = true
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — status + network list + actions
    // =====================================================================
    Rectangle {
        id: panel
        x: 1030; y: 110
        width: 800; height: 860
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        // ---- status strip -----------------------------------------------
        RowLayout {
            anchors {
                top: parent.top; topMargin: 24
                left: parent.left; leftMargin: 28
                right: parent.right; rightMargin: 28
            }
            height: 60
            spacing: 16

            Rectangle {
                width: 52; height: 52; radius: 26
                color: OOBE.currentNetwork !== "" ? "#1e16a34a" : "#142f6df6"
                Icon {
                    anchors.centerIn: parent
                    name: OOBE.currentNetwork !== "" ? "check"
                          : (OOBE.isConnecting || OOBE.scanning ? "spinner" : "wifi")
                    pixelSize: 25
                    color: OOBE.currentNetwork !== "" ? mainWindow.cSuccess : mainWindow.cAccent
                }
                RotationAnimation on rotation {
                    running: OOBE.isConnecting
                    loops: Animation.Infinite
                    from: 0; to: 360; duration: 1400
                }
            }

            Column {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    text: OOBE.currentNetwork !== ""
                          ? root.tr("oobe.net.connectedTo", "Connected to ") + OOBE.currentNetwork
                          : (OOBE.isConnecting
                             ? root.tr("oobe.net.connecting", "Connecting…")
                             : (OOBE.scanStatus.length > 0 ? OOBE.scanStatus
                                                           : root.tr("oobe.net.ready", "Ready to scan")))
                    font.pixelSize: 20
                    font.weight: Font.DemiBold
                    color: mainWindow.cText
                }
                Text {
                    text: OOBE.scanning
                          ? root.tr("oobe.net.scanning", "Scanning the airwaves…")
                          : OOBE.networks.length + " " + root.tr("oobe.net.networksFound", "network(s) in range")
                    font.pixelSize: 14
                    color: mainWindow.cMuted
                }
            }

            Rectangle {                       // rescan pill
                width: rescanRow.width + 30; height: 42; radius: 21
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                Row {
                    id: rescanRow
                    anchors.centerIn: parent
                    spacing: 8
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "refresh"; pixelSize: 15; color: mainWindow.cAccent }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: OOBE.scanning ? root.tr("oobe.net.scanningShort", "Scanning…")
                                            : root.tr("oobe.net.rescan", "Rescan")
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        color: mainWindow.cAccent
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: OOBE.scanNetworks()
                }
            }
        }

        // ---- network list -----------------------------------------------
        ListView {
            id: netList
            anchors {
                top: parent.top; topMargin: 104
                left: parent.left; leftMargin: 28
                right: parent.right; rightMargin: 28
                bottom: logBox.top; bottomMargin: 18
            }
            clip: true
            spacing: 10
            model: OOBE.networks

            // empty state
            Text {
                anchors.centerIn: parent
                visible: OOBE.networks.length === 0
                text: OOBE.scanning ? root.tr("oobe.net.scanning", "Scanning the airwaves…")
                                     : root.tr("oobe.net.none", "No networks visible — rescan when you move")
                font.pixelSize: 17
                color: mainWindow.cMuted
            }

            delegate: Rectangle {
                id: row
                width: netList.width
                height: expanded ? 170 : 80
                radius: 18
                color: connectedHere ? "#1216a34a"
                       : (hover.hovered ? "#f7f9fe" : mainWindow.cSurfaceAlt)
                border.color: connectedHere ? mainWindow.cSuccess
                              : (root.pendingSsid === ssid ? mainWindow.cAccent2 : mainWindow.cBorder)
                border.width: connectedHere || root.pendingSsid === ssid ? 2 : 1

                property bool connectedHere: OOBE.currentNetwork === ssid
                property bool expanded: root.pendingSsid === ssid && root.passwordPrompt
                property int sig: signal

                Behavior on height { NumberAnimation { duration: 200; easing.type: Easing.OutCubic } }
                HoverHandler { id: hover }

                RowLayout {
                    anchors {
                        top: parent.top; topMargin: 18
                        left: parent.left; leftMargin: 20
                        right: parent.right; rightMargin: 20
                    }
                    height: 44
                    spacing: 16

                    // signal bars
                    Row {
                        spacing: 3
                        Repeater {
                            model: 4
                            Rectangle {
                                width: 6
                                height: 8 + index * 5
                                radius: 2
                                color: (row.sig >= (index + 1) * 25)
                                       ? (row.sig > 60 ? mainWindow.cSuccess
                                          : (row.sig > 30 ? mainWindow.cWarn : mainWindow.cDanger))
                                       : "#d3dae9"
                            }
                        }
                    }

                    Column {
                        Layout.fillWidth: true
                        spacing: 3
                        Row {
                            spacing: 8
                            Text {
                                text: ssid
                                font.pixelSize: 18
                                font.weight: Font.DemiBold
                                color: mainWindow.cText
                            }
                            Rectangle {               // SAVED pill
                                visible: known
                                width: savedLabel.width + 16; height: 21; radius: 7
                                color: "#1e16a34a"
                                Text {
                                    id: savedLabel
                                    text: root.tr("oobe.net.saved", "SAVED")
                                    font.pixelSize: 10.5
                                    font.weight: Font.Bold
                                    font.letterSpacing: 1
                                    color: mainWindow.cSuccess
                                    anchors.centerIn: parent
                                }
                            }
                            Rectangle {               // CONNECTED pill
                                visible: row.connectedHere
                                width: connLabel.width + 16; height: 21; radius: 7
                                color: "#1e16a34a"
                                Text {
                                    id: connLabel
                                    text: root.tr("oobe.net.connectedPill", "CONNECTED")
                                    font.pixelSize: 10.5
                                    font.weight: Font.Bold
                                    font.letterSpacing: 1
                                    color: mainWindow.cSuccess
                                    anchors.centerIn: parent
                                }
                            }
                        }
                        Row {
                            spacing: 8
                            Text {
                                text: (security && security.length > 0 ? security : root.tr("oobe.net.open", "Open"))
                                font.pixelSize: 13.5
                                color: mainWindow.cMuted
                            }
                            Icon {
                                visible: security && security.length > 0
                                anchors.verticalCenter: parent.verticalCenter
                                name: "lock"; pixelSize: 13; color: mainWindow.cMuted
                            }
                        }
                    }

                    Icon {
                        visible: !row.connectedHere
                        name: "chevron-right"
                        pixelSize: 18
                        color: mainWindow.cMuted
                    }
                    Icon {
                        visible: row.connectedHere
                        name: "check"
                        pixelSize: 20
                        color: mainWindow.cSuccess
                    }
                }

                // inline password row
                RowLayout {
                    visible: row.expanded
                    anchors {
                        top: parent.top; topMargin: 92
                        left: parent.left; leftMargin: 20
                        right: parent.right; rightMargin: 20
                    }
                    height: 56
                    spacing: 12

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 52
                        radius: 16
                        color: "white"
                        border.color: pwField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                        TextField {
                            id: pwField
                            anchors.fill: parent
                            anchors.margins: 4
                            background: Item { }
                            placeholderText: root.tr("oobe.net.pwPlaceholder", "Network password")
                            placeholderTextColor: mainWindow.cMuted
                            echoMode: TextInput.Password
                            font.pixelSize: 16
                            color: mainWindow.cText
                            Keys.onReturnPressed: OOBE.connectToNetwork(root.pendingSsid, text)
                        }
                    }
                    Rectangle {
                        Layout.preferredWidth: 150
                        Layout.preferredHeight: 52
                        radius: 16
                        color: mainWindow.cAccent
                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.net.connect", "Connect")
                            font.pixelSize: 17
                            font.weight: Font.Bold
                            color: "white"
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: OOBE.connectToNetwork(root.pendingSsid, pwField.text)
                        }
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    enabled: !row.expanded
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        if (row.connectedHere)
                            return
                        if (security && security.length > 0) {
                            root.pendingSsid = ssid
                            root.passwordPrompt = true
                        } else {
                            OOBE.connectToNetwork(ssid, "")
                        }
                    }
                }
            }
        }

        // ---- connection log ----------------------------------------------
        Column {
            id: logBox
            anchors {
                bottom: parent.bottom; bottomMargin: 24
                left: parent.left; leftMargin: 28
                right: parent.right; rightMargin: 28
            }
            spacing: 8
            visible: OOBE.connectionLog.length > 0

            Text {
                text: root.tr("oobe.net.logTitle", "Activity")
                font.pixelSize: 12.5
                font.weight: Font.DemiBold
                font.letterSpacing: 1
                color: mainWindow.cMuted
            }
            Repeater {
                model: Math.min(OOBE.connectionLog.length, 3)
                delegate: Text {
                    text: "· " + OOBE.connectionLog[OOBE.connectionLog.length - 1 - index]
                    font.pixelSize: 13
                    color: mainWindow.cText2
                    elide: Text.ElideRight
                    width: logBox.width
                }
            }
        }
    }

    // ---- Continue (bottom right) + Back ----------------------------------
    Rectangle {
        id: continueBtn
        x: 1420; y: 1000
        width: 410; height: 64
        radius: 22
        enabled: !OOBE.isConnecting
        opacity: enabled ? 1.0 : 0.55
        gradient: Gradient {
            GradientStop { position: 0.0; color: mainWindow.cAccent }
            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
        }
        Row {
            anchors.centerIn: parent
            spacing: 12
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: OOBE.isConnecting ? root.tr("oobe.net.pleaseWait", "Please wait…")
                                        : root.tr("oobe.common.continue", "Continue")
                font.pixelSize: 21
                font.weight: Font.Bold
                color: "white"
            }
            Icon {
                anchors.verticalCenter: parent.verticalCenter
                visible: !OOBE.isConnecting
                name: "arrow-right"; pixelSize: 21; color: "white"
            }
        }
        TapHandler {
            enabled: !OOBE.isConnecting
            onTapped: stackView.push("AccountTypePage.qml")
        }
    }

    Rectangle {
        x: 1240; y: 1005
        width: 150; height: 54
        radius: 18
        color: backHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
        border.color: mainWindow.cBorder
        HoverHandler { id: backHover }
        Row {
            anchors.centerIn: parent
            spacing: 8
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-left"; pixelSize: 17; color: mainWindow.cText2 }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.back", "Back")
                font.pixelSize: 17
                font.weight: Font.DemiBold
                color: mainWindow.cText2
            }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: stackView.pop()
        }
    }

    // =====================================================================
    // Lifecycle: ask for the region once (shared with Language) and start a
    // real scan; saved profiles are tried automatically the first time the
    // airwaves answer — the same order the desktop session will use.
    // =====================================================================
    Component.onCompleted: {
        OOBE.detectRegion()
        OOBE.scanNetworks()
    }

    Connections {
        target: OOBE
        function onNetworksChanged() {
            if (!root.autoTried && OOBE.networks.length > 0) {
                root.autoTried = true
                if (OOBE.currentNetwork === "")
                    OOBE.autoConnectKnown()
            }
        }
        function onNetworkConnectionSuccess() {
            root.pendingSsid = ""
            root.passwordPrompt = false
        }
        function onNetworkConnectionFailed() {
            // keep the prompt open so the password can be corrected
        }
    }
}
