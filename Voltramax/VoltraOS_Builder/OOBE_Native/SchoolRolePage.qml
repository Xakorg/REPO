import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 4b — School role (only reached when the School card was chosen)
//
// Two kinds of school laptop, mirroring the roles the real Classroom app in
// src/app/classroom already uses (teacher runs classes, student joins them
// with a code):
//
//   * Student laptop -> an allowlisted machine. The admin picks exactly which
//     websites and which apps may open — makecode.microbit.org and the File
//     Explorer are only the starter suggestions, anything can be added or
//     removed below — and the policy is written by OOBE.addAllowedSite() and
//     friends, persisted for the OS layer to enforce. Everything not on the
//     list stays blocked.
//   * Teacher laptop -> unrestricted; they run the class.
//
// The setup code panel is how a whole lab gets configured: a teacher sets up
// one laptop, generates a code on the Complete screen, and the next machine
// copies every setting — including the full allowlist — by typing or scanning
// it, no network required.
//
// Continue -> XakteirAccountPage.qml.
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    property string role: OOBE.schoolRole.length > 0 ? OOBE.schoolRole : ""
    property bool codeApplied: OOBE.setupCodeStatus.indexOf("applied") >= 0
                               || OOBE.setupCodeStatus.indexOf("Applied") >= 0

    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 56
        spacing: 8
        Text {
            text: root.tr("oobe.role.title", "Teacher or student?")
            font.family: "Syne"
            font.pixelSize: 50
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.role.subtitle", "School laptops come in two kinds.")
            font.pixelSize: 18
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // Role cards
    // =====================================================================
    Row {
        id: cardsRow
        x: 350; y: 170
        spacing: 40

        Repeater {
            model: [
                { key: "teacher", icon: "briefcase",
                  tkey: "oobe.role.teacher", title: "Teacher laptop",
                  dkey: "oobe.role.teacher.desc",
                  desc: "Full access — create classes, set work, see progress." },
                { key: "student", icon: "child",
                  tkey: "oobe.role.student", title: "Student laptop",
                  dkey: "oobe.role.student.desc",
                  desc: "Restricted — only the sites and apps you allow below." }
            ]

            delegate: Rectangle {
                id: card
                property var data: modelData
                property bool selected: root.role === card.data.key

                width: 590
                height: 360
                radius: 26
                color: card.selected ? "rgba(47,109,246,0.06)" : mainWindow.cSurface
                border.color: card.selected ? mainWindow.cAccent
                              : (roleHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                border.width: card.selected ? 3 : 1
                scale: card.selected ? 1.02 : 0.99
                Behavior on scale { SpringAnimation { spring: 7; damping: 0.35 } }
                Behavior on border.color { ColorAnimation { duration: 200 } }
                Behavior on color { ColorAnimation { duration: 200 } }
                HoverHandler { id: roleHover }

                Column {
                    anchors.fill: parent
                    anchors.margins: 30
                    spacing: 12

                    Rectangle {
                        anchors.horizontalCenter: parent.horizontalCenter
                        width: 76; height: 76; radius: 22
                        color: card.selected ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        Behavior on color { ColorAnimation { duration: 180 } }
                        Icon {
                            anchors.centerIn: parent
                            name: card.data.icon
                            pixelSize: 34
                            color: card.selected ? "white" : mainWindow.cText2
                        }
                    }

                    Text {
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: root.tr(card.data.tkey, card.data.title)
                        font.pixelSize: 26
                        font.weight: Font.Bold
                        color: mainWindow.cText
                    }
                    Text {
                        width: parent.width
                        wrapMode: Text.WordWrap
                        horizontalAlignment: Text.AlignHCenter
                        text: root.tr(card.data.dkey, card.data.desc)
                        font.pixelSize: 15
                        color: mainWindow.cText2
                    }

                    // Live policy summary — exactly what the OS will let a
                    // student open, straight from the editable allowlist.
                    Flow {
                        visible: card.data.key === "student"
                        width: parent.width
                        spacing: 8

                        Rectangle {
                            width: sitesChipLabel.implicitWidth + 26
                            height: 32
                            radius: 10
                            color: "rgba(22,163,74,0.10)"
                            border.color: "rgba(22,163,74,0.35)"
                            Row {
                                anchors.centerIn: parent
                                spacing: 7
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "globe"; pixelSize: 15; color: mainWindow.cSuccess }
                                Text {
                                    id: sitesChipLabel
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr("oobe.role.sitesCount", "%1 sites allowed")
                                              .arg(OOBE.siteAllowlist.length)
                                    font.pixelSize: 13
                                    color: mainWindow.cSuccess
                                }
                            }
                        }

                        Rectangle {
                            width: appsChipLabel.implicitWidth + 26
                            height: 32
                            radius: 10
                            color: "rgba(22,163,74,0.10)"
                            border.color: "rgba(22,163,74,0.35)"
                            Row {
                                anchors.centerIn: parent
                                spacing: 7
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "folder"; pixelSize: 15; color: mainWindow.cSuccess }
                                Text {
                                    id: appsChipLabel
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr("oobe.role.appsCount", "%1 apps allowed")
                                              .arg(OOBE.appAllowlist.length)
                                    font.pixelSize: 13
                                    color: mainWindow.cSuccess
                                }
                            }
                        }

                        Rectangle {
                            width: blockedLabel.implicitWidth + 26
                            height: 32
                            radius: 10
                            color: "rgba(220,38,38,0.08)"
                            border.color: "rgba(220,38,38,0.3)"
                            Row {
                                anchors.centerIn: parent
                                spacing: 7
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "close"; pixelSize: 14; color: mainWindow.cDanger }
                                Text {
                                    id: blockedLabel
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: root.tr("oobe.role.blocked", "Everything else blocked")
                                    font.pixelSize: 13
                                    color: mainWindow.cDanger
                                }
                            }
                        }
                    }

                    Rectangle {
                        width: parent.width; height: 48; radius: 15
                        color: card.selected ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        border.color: card.selected ? "transparent" : mainWindow.cBorder
                        Behavior on color { ColorAnimation { duration: 160 } }
                        Text {
                            anchors.centerIn: parent
                            text: card.selected
                                  ? root.tr("oobe.common.selected", "Selected")
                                  : root.tr("oobe.common.select", "Choose")
                            color: card.selected ? "white" : mainWindow.cText2
                            font.pixelSize: 16
                            font.weight: Font.DemiBold
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                root.role = card.data.key
                                OOBE.setSchoolRole(card.data.key)
                            }
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // Allowlist editor (student laptops only)
    // =====================================================================
    Rectangle {
        id: allowPanel
        visible: root.role === "student"
        x: 340; y: 560
        width: 1240
        height: allowCol.implicitHeight + 36
        radius: 24
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        opacity: visible ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 180 } }

        Column {
            id: allowCol
            anchors.fill: parent
            anchors.margins: 18
            spacing: 10

            Row {
                spacing: 10
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "globe"; pixelSize: 19; color: mainWindow.cAccent }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.role.allowTitle",
                                  "What this student laptop may open")
                    font.pixelSize: 18
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.role.allowHint",
                                  "Add any websites and any apps — only these will open.")
                    font.pixelSize: 14
                    color: mainWindow.cMuted
                }
            }

            // ---- Websites ---------------------------------------------
            Row {
                width: parent.width
                spacing: 10

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 90
                    text: root.tr("oobe.role.sites", "Websites")
                    font.pixelSize: 14
                    color: mainWindow.cText2
                }

                Flow {
                    width: parent.width - 90 - 280 - 96 - 30
                    spacing: 8

                    Repeater {
                        model: OOBE.siteAllowlist
                        delegate: Rectangle {
                            height: 34
                            radius: 10
                            color: "rgba(22,163,74,0.10)"
                            border.color: "rgba(22,163,74,0.35)"
                            width: siteChip.implicitWidth + 18

                            Row {
                                id: siteChip
                                anchors.centerIn: parent
                                spacing: 8
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "globe"; pixelSize: 14; color: mainWindow.cSuccess }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData
                                    font.pixelSize: 13
                                    color: mainWindow.cText
                                }
                                Rectangle {
                                    width: 22; height: 22; radius: 7
                                    color: siteX.containsMouse ? "rgba(220,38,38,0.12)" : "transparent"
                                    anchors.verticalCenter: parent.verticalCenter
                                    Icon { anchors.centerIn: parent; name: "close"; pixelSize: 11; color: mainWindow.cDanger }
                                    MouseArea {
                                        id: siteX
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: OOBE.removeAllowedSite(modelData)
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        visible: OOBE.siteAllowlist.length === 0
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.role.allowEmpty",
                                      "Nothing allowed yet — everything stays blocked.")
                        font.pixelSize: 13
                        color: mainWindow.cDanger
                    }
                }

                TextField {
                    id: siteInput
                    width: 280
                    height: 42
                    placeholderText: "makecode.microbit.org"
                    placeholderTextColor: mainWindow.cMuted
                    font.pixelSize: 14
                    background: Rectangle {
                        color: mainWindow.cSurfaceAlt
                        radius: 10
                        border.color: siteInput.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    }
                    padding: 10
                    Keys.onReturnPressed: root.addSite()
                }

                Rectangle {
                    width: 96; height: 42; radius: 12
                    color: siteInput.text.trim().length > 0 ? mainWindow.cAccent : "#d3dae9"
                    Behavior on color { ColorAnimation { duration: 140 } }
                    Text {
                        anchors.centerIn: parent
                        text: root.tr("oobe.role.add", "Add")
                        color: "white"
                        font.pixelSize: 14
                        font.weight: Font.Bold
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.addSite()
                    }
                }
            }

            // ---- Apps ---------------------------------------------------
            Row {
                width: parent.width
                spacing: 10

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: 90
                    text: root.tr("oobe.role.apps", "Apps")
                    font.pixelSize: 14
                    color: mainWindow.cText2
                }

                Flow {
                    width: parent.width - 90 - 280 - 96 - 30
                    spacing: 8

                    Repeater {
                        model: OOBE.appAllowlist
                        delegate: Rectangle {
                            height: 34
                            radius: 10
                            color: "rgba(22,163,74,0.10)"
                            border.color: "rgba(22,163,74,0.35)"
                            width: appChip.implicitWidth + 18

                            Row {
                                id: appChip
                                anchors.centerIn: parent
                                spacing: 8
                                Icon { anchors.verticalCenter: parent.verticalCenter; name: "folder"; pixelSize: 14; color: mainWindow.cSuccess }
                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData
                                    font.pixelSize: 13
                                    color: mainWindow.cText
                                }
                                Rectangle {
                                    width: 22; height: 22; radius: 7
                                    color: appX.containsMouse ? "rgba(220,38,38,0.12)" : "transparent"
                                    anchors.verticalCenter: parent.verticalCenter
                                    Icon { anchors.centerIn: parent; name: "close"; pixelSize: 11; color: mainWindow.cDanger }
                                    MouseArea {
                                        id: appX
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: OOBE.removeAllowedApp(modelData)
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        visible: OOBE.appAllowlist.length === 0
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.role.allowEmpty",
                                      "Nothing allowed yet — everything stays blocked.")
                        font.pixelSize: 13
                        color: mainWindow.cDanger
                    }
                }

                TextField {
                    id: appInput
                    width: 280
                    height: 42
                    placeholderText: "File Explorer"
                    placeholderTextColor: mainWindow.cMuted
                    font.pixelSize: 14
                    background: Rectangle {
                        color: mainWindow.cSurfaceAlt
                        radius: 10
                        border.color: appInput.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    }
                    padding: 10
                    Keys.onReturnPressed: root.addApp()
                }

                Rectangle {
                    width: 96; height: 42; radius: 12
                    color: appInput.text.trim().length > 0 ? mainWindow.cAccent : "#d3dae9"
                    Behavior on color { ColorAnimation { duration: 140 } }
                    Text {
                        anchors.centerIn: parent
                        text: root.tr("oobe.role.add", "Add")
                        color: "white"
                        font.pixelSize: 14
                        font.weight: Font.Bold
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.addApp()
                    }
                }
            }

            // ---- Tappable starting suggestions ------------------------
            Row {
                spacing: 8
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.role.try", "Try:")
                    font.pixelSize: 13
                    color: mainWindow.cMuted
                }
                Repeater {
                    model: [
                        { label: "makecode.microbit.org", kind: "site" },
                        { label: "code.org", kind: "site" },
                        { label: "wikipedia.org", kind: "site" },
                        { label: "File Explorer", kind: "app" },
                        { label: "Browser", kind: "app" }
                    ]
                    delegate: Rectangle {
                        height: 30
                        radius: 10
                        color: suggestArea.containsMouse ? "rgba(47,109,246,0.10)" : mainWindow.cSurfaceAlt
                        border.color: mainWindow.cBorder
                        width: suggestLabel.implicitWidth + 22

                        Text {
                            id: suggestLabel
                            anchors.centerIn: parent
                            text: modelData.label
                            font.pixelSize: 12
                            color: mainWindow.cText2
                        }
                        MouseArea {
                            id: suggestArea
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                if (modelData.kind === "site")
                                    OOBE.addAllowedSite(modelData.label)
                                else
                                    OOBE.addAllowedApp(modelData.label)
                            }
                        }
                    }
                }
            }

            // Real answer from the backend: added, refused as duplicate,
            // rejected as empty — shown exactly as returned.
            Text {
                visible: OOBE.schoolPolicyStatus.length > 0
                text: OOBE.schoolPolicyStatus
                font.pixelSize: 13
                color: mainWindow.cText2
            }
        }
    }

    // =====================================================================
    // Setup code panel — clone a whole lab
    // =====================================================================
    Rectangle {
        x: 510; y: 810
        width: 900
        height: codeColumn.implicitHeight + 40
        radius: 22
        color: mainWindow.cSurface
        border.color: OOBE.setupCodeStatus.length > 0
                      ? (root.codeApplied ? mainWindow.cSuccess : mainWindow.cDanger)
                      : mainWindow.cBorder

        Column {
            id: codeColumn
            anchors.fill: parent
            anchors.margins: 18
            spacing: 10

            Row {
                spacing: 10
                Icon { anchors.verticalCenter: parent.verticalCenter; name: "qr"; pixelSize: 20; color: mainWindow.cAccent2 }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.role.codeTitle", "Have a setup code?")
                    font.pixelSize: 17
                    font.weight: Font.Bold
                    color: mainWindow.cText
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.role.codeHint",
                                  "Type the code from another school laptop to copy every setting.")
                    font.pixelSize: 14
                    color: mainWindow.cMuted
                }
            }

            Row {
                width: parent.width
                spacing: 12

                TextField {
                    id: codeInput
                    width: parent.width - 170
                    height: 50
                    placeholderText: "VMX1-..."
                    placeholderTextColor: mainWindow.cMuted
                    font.pixelSize: 16
                    font.family: "Consolas"
                    background: Rectangle {
                        color: mainWindow.cSurfaceAlt
                        radius: 12
                        border.color: codeInput.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    }
                    padding: 13
                    Keys.onReturnPressed: root.applyCode()
                }

                Rectangle {
                    width: 150; height: 50; radius: 13
                    color: codeInput.text.trim().length > 8 ? mainWindow.cAccent2 : "#d3dae9"
                    Behavior on color { ColorAnimation { duration: 140 } }
                    Text {
                        anchors.centerIn: parent
                        text: root.tr("oobe.role.applyCode", "Apply code")
                        color: "white"
                        font.pixelSize: 15
                        font.weight: Font.Bold
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.applyCode()
                    }
                }
            }

            // Real result from the decoder: applied, or exactly why not.
            Text {
                visible: OOBE.setupCodeStatus.length > 0
                text: OOBE.setupCodeStatus
                font.pixelSize: 14
                color: root.codeApplied ? mainWindow.cSuccess : mainWindow.cDanger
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
        enabled: root.role.length > 0 || root.codeApplied
        opacity: enabled ? 1.0 : 0.5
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
        HoverHandler { onHoveredChanged: if (continueBtn.enabled) continueBtn.scale = hovered ? 1.03 : 1.0 }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutQuad } }
        MouseArea {
            anchors.fill: parent
            enabled: parent.enabled
            cursorShape: Qt.PointingHandCursor
            onClicked: stackView.push("XakteirAccountPage.qml")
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
    function addSite() {
        if (siteInput.text.trim().length === 0)
            return
        OOBE.addAllowedSite(siteInput.text.trim())
        siteInput.text = ""
    }

    function addApp() {
        if (appInput.text.trim().length === 0)
            return
        OOBE.addAllowedApp(appInput.text.trim())
        appInput.text = ""
    }

    function applyCode() {
        if (codeInput.text.trim().length <= 8)
            return
        if (OOBE.applySetupCode(codeInput.text))
            root.role = OOBE.schoolRole
    }
}
