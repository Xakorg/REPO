import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 13 — Multi-user
//
// Add the other people who'll use this laptop (OOBE.addUser with role
// "standard"; children route through the parental page). Every account can
// hold admin rights — this OS does not cap admins at one — and each row can
// connect its own Xakteir account: adults sign in at xakteir.com, child
// accounts bind at family.xakteir.com (the parental-controls site, and only
// that). The final admin authority lives in the admin panel at
// xakteir.com/admin, not in a local file: that copy is on the page
// because it is the truth of how the system is built.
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

    property string addName: ""
    property string pendingRole: "standard"    // "standard" | "child"

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 60
        spacing: 8
        Text {
            text: root.tr("oobe.multi.title", "Who else uses this laptop?")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.multi.subtitle",
                          "Each person gets their own login, files and settings. Anyone can be made an admin — as many as your household needs.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — add people
    // =====================================================================
    Rectangle {
        x: 90; y: 190
        width: 700; height: 480
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Column {
            anchors.fill: parent
            anchors.margins: 32
            spacing: 20

            Text {
                text: root.tr("oobe.multi.addTitle", "Add an account")
                font.pixelSize: 23
                font.weight: Font.Bold
                color: mainWindow.cText
            }

            Rectangle {
                width: 636; height: 62; radius: 18
                color: mainWindow.cSurfaceAlt
                border.color: addField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                border.width: addField.activeFocus ? 2 : 1
                TextField {
                    id: addField
                    anchors.fill: parent
                    anchors.margins: 4
                    background: Item { }
                    placeholderText: root.tr("oobe.multi.namePh", "Their name")
                    placeholderTextColor: mainWindow.cMuted
                    font.pixelSize: 19
                    color: mainWindow.cText
                    onTextChanged: root.addName = text
                    onAccepted: root.doAdd()
                }
                Keys.onReturnPressed: root.doAdd()
                Keys.onEnterPressed: root.doAdd()
            }

            // role choice: adult or child
            Row {
                spacing: 14
                Repeater {
                    model: [
                        { key: "standard", icon: "user",
                          label: root.tr("oobe.multi.roleAdult", "Adult or teen") },
                        { key: "child", icon: "child",
                          label: root.tr("oobe.multi.roleChild", "Child (with controls)") }
                    ]
                    delegate: Rectangle {
                        width: 311; height: 96; radius: 20
                        color: root.pendingRole === modelData.key ? "#142f6df6" : mainWindow.cSurfaceAlt
                        border.color: root.pendingRole === modelData.key ? mainWindow.cAccent : mainWindow.cBorder
                        border.width: root.pendingRole === modelData.key ? 2 : 1
                        Row {
                            anchors.centerIn: parent
                            spacing: 14
                            Icon {
                                anchors.verticalCenter: parent.verticalCenter
                                name: modelData.icon
                                pixelSize: 26
                                color: root.pendingRole === modelData.key ? mainWindow.cAccent : mainWindow.cText2
                            }
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: modelData.label
                                font.pixelSize: 17
                                font.weight: Font.DemiBold
                                color: mainWindow.cText
                            }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.pendingRole = modelData.key
                        }
                    }
                }
            }

            Rectangle {
                id: addBtn
                width: 636; height: 64; radius: 20
                enabled: root.addName.trim().length > 0
                opacity: enabled ? 1.0 : 0.5
                gradient: Gradient {
                    GradientStop { position: 0.0; color: mainWindow.cAccent }
                    GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                }
                Row {
                    anchors.centerIn: parent
                    spacing: 10
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "plus"; pixelSize: 20; color: "white" }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.multi.addBtn", "Add to this laptop")
                        font.pixelSize: 19
                        font.weight: Font.Bold
                        color: "white"
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    enabled: parent.enabled
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.doAdd()
                }
            }

            // backend's honest status line
            Text {
                visible: OOBE.userStatus.length > 0
                width: 636
                wrapMode: Text.WordWrap
                text: OOBE.userStatus
                font.pixelSize: 14.5
                font.weight: Font.DemiBold
                color: mainWindow.cText2
            }

            // guest sessions toggle — real, persisted
            Rectangle {
                width: 636; height: 72; radius: 20
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                Row {
                    anchors.fill: parent
                    anchors.margins: 16
                    spacing: 14
                    Icon {
                        anchors.verticalCenter: parent.verticalCenter
                        name: "guest"
                        pixelSize: 24
                        color: OOBE.guestSessions ? mainWindow.cAccent : mainWindow.cMuted
                    }
                    Column {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 440
                        spacing: 2
                        Text {
                            text: root.tr("oobe.multi.guestTitle", "Guest sessions")
                            font.pixelSize: 16.5
                            font.weight: Font.DemiBold
                            color: mainWindow.cText
                        }
                        Text {
                            width: parent.width
                            wrapMode: Text.WordWrap
                            text: root.tr("oobe.multi.guestSub",
                                          "Visitors can borrow the laptop without an account; everything they make is deleted on logout.")
                            font.pixelSize: 13
                            color: mainWindow.cText2
                        }
                    }
                    // switch
                    Item {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 66; height: 36
                        Rectangle {
                            anchors.fill: parent
                            radius: 18
                            color: OOBE.guestSessions ? mainWindow.cAccent : "#d3dae9"
                            Behavior on color { ColorAnimation { duration: 150 } }
                        }
                        Rectangle {
                            x: OOBE.guestSessions ? parent.width - 32 : 4
                            anchors.verticalCenter: parent.verticalCenter
                            width: 28; height: 28; radius: 14
                            color: "white"
                            Behavior on x { NumberAnimation { duration: 150; easing.type: Easing.OutCubic } }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: OOBE.setGuestSessions(!OOBE.guestSessions)
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // LEFT BOTTOM — the website-holds-the-keys card
    // =====================================================================
    Rectangle {
        x: 90; y: 690
        width: 700; height: 240
        radius: 28
        color: "#102f6df6"
        border.color: "#332f6df6"

        Row {
            anchors.fill: parent
            anchors.margins: 30
            spacing: 22

            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 64; height: 64; radius: 20
                gradient: Gradient {
                    GradientStop { position: 0.0; color: mainWindow.cAccent }
                    GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                }
                Icon { anchors.centerIn: parent; name: "shield"; pixelSize: 28; color: "white" }
            }

            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: 560
                spacing: 10
                Text {
                    text: root.tr("oobe.multi.webTitle", "Admin rights live in the admin panel")
                    font.pixelSize: 21
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    width: parent.width
                    wrapMode: Text.WordWrap
                    text: root.tr("oobe.multi.webBody",
                                  "Granting or revoking admin happens in the Xakteir admin panel at xakteir.com/admin, not in a local file — so a lost laptop can't be promoted by someone who finds it, and you can change permissions from your phone anywhere.")
                    font.pixelSize: 15
                    color: mainWindow.cText2
                }
                MouseArea {
                    cursorShape: Qt.PointingHandCursor
                    onClicked: Qt.openUrlExternally("https://xakteir.com/admin")
                    Text {
                        text: root.tr("oobe.multi.webLink", "Open the admin panel")
                        font.pixelSize: 15
                        font.weight: Font.DemiBold
                        color: mainWindow.cAccent
                        underline: parent.containsMouse
                    }
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — the account list
    // =====================================================================
    Rectangle {
        x: 850; y: 190
        width: 980; height: 740
        radius: 28
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder

        Column {
            anchors.fill: parent
            anchors.margins: 30
            spacing: 18

            Row {
                width: 920
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.multi.listTitle", "Accounts on this laptop")
                    font.pixelSize: 23
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.right: parent.right
                    text: OOBE.localUsers.length + root.tr("oobe.multi.countSuffix", " total")
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                    color: mainWindow.cMuted
                }
            }

            ListView {
                id: userList
                width: 920
                height: 620
                clip: true
                spacing: 12
                model: OOBE.localUsers

                delegate: Rectangle {
                    width: userList.width
                    height: 128
                    radius: 22
                    color: uHover.hovered ? "#f7f9fe" : mainWindow.cSurfaceAlt
                    border.color: uAdmin ? "rgba(47,109,246,0.35)" : mainWindow.cBorder
                    border.width: uAdmin ? 2 : 1

                    readonly property bool uAdmin: (modelData.role === "admin")
                    readonly property string uName: modelData.name
                    readonly property string uRole: modelData.role

                    HoverHandler { id: uHover }

                    Row {
                        anchors.fill: parent
                        anchors.margins: 20
                        spacing: 18

                        // avatar disc — initial on a coloured disc
                        Rectangle {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 72; height: 72; radius: 36
                            gradient: Gradient {
                                GradientStop {
                                    position: 0.0
                                    color: root.avatarHue(uName)
                                }
                                GradientStop {
                                    position: 1.0
                                    color: Qt.darker(root.avatarHue(uName), 1.2)
                                }
                            }
                            Text {
                                anchors.centerIn: parent
                                text: uName.length > 0 ? uName.charAt(0).toUpperCase() : "?"
                                font.pixelSize: 30
                                font.weight: Font.Bold
                                color: "white"
                            }
                        }

                        Column {
                            anchors.verticalCenter: parent.verticalCenter
                            width: 420
                            spacing: 6
                            Row {
                                spacing: 10
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: uName
                                    font.pixelSize: 20
                                    font.weight: Font.DemiBold
                                    color: mainWindow.cText
                                }
                                Rectangle {               // ADMIN pill
                                    visible: uAdmin
                                    width: adminTxt.width + 16; height: 22; radius: 7
                                    color: "rgba(47,109,246,0.14)"
                                    Text {
                                        id: adminTxt
                                        anchors.centerIn: parent
                                        text: root.tr("oobe.multi.adminPill", "ADMIN")
                                        font.pixelSize: 10.5
                                        font.weight: Font.Bold
                                        font.letterSpacing: 1
                                        color: mainWindow.cAccent
                                    }
                                }
                                Rectangle {               // CHILD pill
                                    visible: uRole === "child"
                                    width: childTxt.width + 16; height: 22; radius: 7
                                    color: "rgba(217,119,6,0.14)"
                                    Text {
                                        id: childTxt
                                        anchors.centerIn: parent
                                        text: root.tr("oobe.multi.childPill", "CHILD")
                                        font.pixelSize: 10.5
                                        font.weight: Font.Bold
                                        font.letterSpacing: 1
                                        color: mainWindow.cWarn
                                    }
                                }
                            }
                            Text {
                                text: uRole === "admin"
                                      ? root.tr("oobe.multi.roleAdminDesc", "Can install apps and change settings")
                                      : (uRole === "child"
                                         ? root.tr("oobe.multi.roleChildDesc", "Covered by parental controls")
                                         : root.tr("oobe.multi.roleStdDesc", "Standard account — can be promoted any time"))
                                font.pixelSize: 13.5
                                color: mainWindow.cText2
                            }
                        }

                        // per-account actions
                        Row {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.right: parent.right
                            spacing: 10

                            Rectangle {                 // Connect Xakteir account
                                width: connectRow.width + 26; height: 44; radius: 16
                                color: mainWindow.cSurface
                                border.color: mainWindow.cBorder
                                Row {
                                    id: connectRow
                                    anchors.centerIn: parent
                                    spacing: 8
                                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "mail"; pixelSize: 15; color: mainWindow.cAccent }
                                    Text {
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: root.tr("oobe.multi.connect", "Connect account")
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                        color: mainWindow.cText
                                    }
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (uRole === "child") {
                                            // A child account binds to the
                                            // family site — that link is
                                            // exactly what parental controls
                                            // (screen time, approvals) use.
                                            Qt.openUrlExternally("https://family.xakteir.com/connect/"
                                                                 + OOBE.connectToken + "/" + uName)
                                        } else {
                                            // Adults and teens sign in on
                                            // the main Xakteir site; the
                                            // session binds to this person.
                                            Qt.openUrlExternally("https://xakteir.com")
                                        }
                                    }
                                }
                            }

                            Rectangle {                 // Make admin / demote
                                visible: uRole !== "child"
                                width: adminBtnRow.width + 26; height: 44; radius: 16
                                color: uAdmin ? "rgba(47,109,246,0.10)" : mainWindow.cAccent
                                border.color: uAdmin ? "rgba(47,109,246,0.3)" : "transparent"
                                Row {
                                    id: adminBtnRow
                                    anchors.centerIn: parent
                                    spacing: 8
                                    Icon {
                                        anchors.verticalCenter: parent.verticalCenter
                                        name: uAdmin ? "user" : "admin"
                                        pixelSize: 15
                                        color: uAdmin ? mainWindow.cAccent : "white"
                                    }
                                    Text {
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: uAdmin ? root.tr("oobe.multi.demote", "Demote")
                                                     : root.tr("oobe.multi.makeAdmin", "Make admin")
                                        font.pixelSize: 14
                                        font.weight: Font.DemiBold
                                        color: uAdmin ? mainWindow.cAccent : "white"
                                    }
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: uAdmin ? OOBE.removeAdmin(uName)
                                                      : OOBE.makeAdmin(uName)
                                }
                            }

                            Rectangle {                 // Remove
                                visible: uRole !== "admin" || OOBE.localUsers.length > 1
                                width: 44; height: 44; radius: 16
                                color: removeHover.containsMouse ? "rgba(220,38,38,0.12)" : mainWindow.cSurface
                                border.color: removeHover.containsMouse ? "rgba(220,38,38,0.3)" : mainWindow.cBorder
                                HoverHandler { id: removeHover }
                                Icon {
                                    anchors.centerIn: parent
                                    name: "close"
                                    pixelSize: 17
                                    color: removeHover.containsMouse ? mainWindow.cDanger : mainWindow.cMuted
                                }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: OOBE.removeUser(uName)
                                }
                            }
                        }
                    }
                }

                // empty state
                Text {
                    anchors.centerIn: parent
                    visible: OOBE.localUsers.length === 0
                    text: root.tr("oobe.multi.empty", "No accounts yet — add the first one on the left.")
                    font.pixelSize: 17
                    color: mainWindow.cMuted
                }
            }
        }
    }

    // =====================================================================
    // Actions
    // =====================================================================
    Rectangle {
        id: continueBtn
        x: 1440; y: 950
        width: 390; height: 76
        radius: 24
        gradient: Gradient {
            GradientStop { position: 0.0; color: mainWindow.cAccent }
            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
        }
        Row {
            anchors.centerIn: parent
            spacing: 12
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.continue", "Continue")
                font.pixelSize: 22
                font.weight: Font.Bold
                color: "white"
            }
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 21; color: "white" }
        }
        HoverHandler { onHoveredChanged: continueBtn.scale = hovered ? 1.03 : 1.0 }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutQuad } }
        TapHandler {
            onTapped: {
                // Any child on the box routes through the parental wizard
                // once, so its controls are set before the desktop starts.
                var hasChild = false
                for (var i = 0; i < OOBE.localUsers.length; i++)
                    if (OOBE.localUsers[i].role === "child")
                        hasChild = true
                if (hasChild && !OOBE.parentalPinSet)
                    stackView.push("ParentalControlsPage.qml")
                else
                    stackView.push("CompletePage.qml")
            }
        }
    }

    Rectangle {
        x: 1260; y: 958
        width: 150; height: 60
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
    // Helpers
    // =====================================================================
    function doAdd() {
        var name = addName.trim()
        if (name.length === 0)
            return
        var status = OOBE.addUser(name, pendingRole)
        console.log("[OOBE][users]", status)
        addField.text = ""
        addName = ""
        if (pendingRole === "child")
            stackView.push("ParentalControlsPage.qml")
    }

    function avatarHue(name) {
        // deterministic disc colour per name — same person, same colour,
        // every time (hash of the characters, not random)
        var h = 0
        for (var i = 0; i < name.length; i++)
            h = (h * 31 + name.charCodeAt(i)) % 360
        return Qt.hsla(h / 360, 0.55, 0.45, 1.0)
    }
}
