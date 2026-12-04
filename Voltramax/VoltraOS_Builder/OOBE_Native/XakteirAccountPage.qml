import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects

// ---------------------------------------------------------------------------
// Screen 5 — Xakteir account
//
// Everything on this screen is a real flow against the shared account layer
// in desktop_environment/Shared/Account (XakteirAccount over the one
// HttpClient):
//
//   * email + password  -> accounts:signInWithPassword / accounts:signUp
//   * forgot password   -> accounts:sendOobCode (a real reset mail)
//   * Google            -> OAuth in the system browser, code back to a
//                          loopback socket, exchanged for a Firebase session
//   * Apple             -> deliberately absent. Xakteir has no Apple sign-in.
//   * no guest/anonymous path: an account is either a real signed-in Xakteir
//     account or the local users set up later in this OOBE.
//
// nextPage: normally "AccountPage.qml" (local profile setup follows sign-in).
// The child-intent route pushes this page with nextPage = "BiometricPage.qml"
// so the flow continues past the profile screen it already visited.
// ---------------------------------------------------------------------------
Item {
    id: root
    width: 1920
    height: 1080

    // "signin" or "create". Both hit the same identitytoolkit backend.
    property string mode: "signin"
    property string nextPage: "AccountPage.qml"

    readonly property bool emailValid:
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput.text.trim())
    readonly property bool passwordValid: passwordInput.text.length >= 6
    readonly property bool nameValid: mode === "create" ? nameInput.text.trim().length >= 1 : true
    readonly property bool formReady: emailValid && passwordValid && nameValid
                                      && !OOBE.account.busy
    readonly property bool done: OOBE.account.signedIn

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so a language change repaints this page immediately.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    function submit() {
        if (!formReady) return
        if (mode === "create")
            OOBE.accountSignUp(emailInput.text.trim(), passwordInput.text, nameInput.text.trim())
        else
            OOBE.accountSignIn(emailInput.text.trim(), passwordInput.text)
    }

    function advance() {
        stackView.push(root.nextPage)
    }

    // =====================================================================
    // Left half — branding + what the account gives you
    // =====================================================================
    Column {
        x: 130; y: 200
        width: 660
        spacing: 28

        Rectangle {
            width: 88; height: 88; radius: 24
            color: mainWindow.cSurface
            border.color: mainWindow.cBorder
            border.width: 1
            Image {
                anchors.fill: parent
                anchors.margins: 12
                source: "qrc:/assets/x-logo.png"
                sourceSize.width: 96
                sourceSize.height: 96
                fillMode: Image.PreserveAspectFit
                asynchronous: false
            }
        }

        Text {
            text: root.tr("oobe.signin.title", "Sign in to Xakteir")
            font.family: "Syne"
            font.pixelSize: 48
            font.weight: Font.Bold
            color: mainWindow.cText
        }

        Text {
            width: 640
            wrapMode: Text.WordWrap
            text: root.tr("oobe.signin.blurb",
                          "One account across every VoltraOS device — files, settings, purchases and parental links follow you. Setup continues either way; signing in just makes the next screens faster.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }

        // what you get — three honest bullets
        Column {
            spacing: 18
            Repeater {
                model: [
                    { icon: "shared", text: root.tr("oobe.signin.bulletSync", "Settings and files sync between your devices") },
                    { icon: "shield", text: root.tr("oobe.signin.bulletFind", "Find My Device and remote lock go live immediately") },
                    { icon: "users",  text: root.tr("oobe.signin.bulletFamily", "Family links — screen time and approvals — attach to this account") }
                ]
                delegate: Row {
                    spacing: 16
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 44; height: 44; radius: 14
                        color: "rgba(47,109,246,0.10)"
                        Icon { anchors.centerIn: parent; name: modelData.icon; pixelSize: 20; color: mainWindow.cAccent }
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        width: 560
                        wrapMode: Text.WordWrap
                        text: modelData.text
                        font.pixelSize: 16.5
                        color: mainWindow.cText2
                    }
                }
            }
        }

        Text {
            width: 640
            wrapMode: Text.WordWrap
            text: root.tr("oobe.signin.noAccount",
                          "No account yet? Create one right here on the form, or visit xakteir.com")
            font.pixelSize: 15
            color: mainWindow.cMuted
        }
    }

    // =====================================================================
    // Right half — the real form
    // =====================================================================
    Rectangle {
        x: 940; y: 120
        width: 830; height: 840
        radius: 30
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        Column {
            anchors.fill: parent
            anchors.margins: 44
            spacing: 18

            // ---- Mode switch: sign in or create --------------------------
            Rectangle {
                width: parent.width; height: 52
                radius: 14
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder

                Row {
                    anchors.fill: parent
                    anchors.margins: 5

                    Rectangle {
                        width: parent.width / 2
                        height: parent.height
                        radius: 11
                        color: root.mode === "signin" ? mainWindow.cAccent : "transparent"
                        Behavior on color { ColorAnimation { duration: 150 } }

                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.signin.tabSignIn", "Sign in")
                            color: root.mode === "signin" ? "white" : mainWindow.cText2
                            font.pixelSize: 16
                            font.bold: root.mode === "signin"
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.mode = "signin"
                        }
                    }

                    Rectangle {
                        width: parent.width / 2
                        height: parent.height
                        radius: 11
                        color: root.mode === "create" ? mainWindow.cAccent : "transparent"
                        Behavior on color { ColorAnimation { duration: 150 } }

                        Text {
                            anchors.centerIn: parent
                            text: root.tr("oobe.signin.tabCreate", "Create account")
                            color: root.mode === "create" ? "white" : mainWindow.cText2
                            font.pixelSize: 16
                            font.bold: root.mode === "create"
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.mode = "create"
                        }
                    }
                }
            }

            // ---- Display name (create mode only) -------------------------
            TextField {
                id: nameInput
                width: parent.width
                visible: root.mode === "create"
                height: visible ? 62 : 0
                placeholderText: root.tr("oobe.signin.name", "Your name")
                font.pixelSize: 18
                background: Rectangle {
                    color: mainWindow.cSurfaceAlt
                    radius: 16
                    border.color: nameInput.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                    border.width: nameInput.activeFocus ? 2 : 1
                }
                padding: 14
            }

            // ---- Email ----------------------------------------------------
            TextField {
                id: emailInput
                width: parent.width
                height: 62
                placeholderText: "you@xakteir.com"
                placeholderTextColor: mainWindow.cMuted
                font.pixelSize: 18
                background: Rectangle {
                    color: mainWindow.cSurfaceAlt
                    radius: 16
                    border.color: {
                        if (emailInput.activeFocus) return mainWindow.cAccent
                        if (emailInput.text.length > 0 && !root.emailValid) return mainWindow.cDanger
                        return mainWindow.cBorder
                    }
                    border.width: emailInput.activeFocus ? 2 : 1
                }
                padding: 14
            }

            Text {
                visible: emailInput.text.length > 0 && !root.emailValid
                text: root.tr("oobe.signin.invalidEmail", "That doesn't look like an email address.")
                font.pixelSize: 13
                color: mainWindow.cDanger
            }

            // ---- Password --------------------------------------------------
            TextField {
                id: passwordInput
                width: parent.width
                height: 62
                echoMode: showPassword.checked ? TextInput.Normal : TextInput.Password
                placeholderText: root.tr("oobe.signin.password", "Password")
                placeholderTextColor: mainWindow.cMuted
                font.pixelSize: 18
                background: Rectangle {
                    color: mainWindow.cSurfaceAlt
                    radius: 16
                    border.color: {
                        if (passwordInput.activeFocus) return mainWindow.cAccent
                        if (passwordInput.text.length > 0 && !root.passwordValid) return mainWindow.cDanger
                        return mainWindow.cBorder
                    }
                    border.width: passwordInput.activeFocus ? 2 : 1
                }
                padding: 14
                rightPadding: 56
                Keys.onReturnPressed: root.submit()
                Keys.onEnterPressed: root.submit()

                // Show/hide, drawn rather than typed as a glyph.
                Item {
                    anchors.right: parent.right
                    anchors.rightMargin: 16
                    anchors.verticalCenter: parent.verticalCenter
                    width: 28
                    height: 28

                    Icon {
                        anchors.centerIn: parent
                        name: "eye"
                        pixelSize: 22
                        color: showPassword.checked ? mainWindow.cAccent : mainWindow.cMuted
                    }
                    CheckBox {
                        id: showPassword
                        anchors.fill: parent
                        opacity: 0
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: showPassword.checked = !showPassword.checked
                    }
                }
            }

            Text {
                visible: passwordInput.text.length > 0 && !root.passwordValid
                text: root.tr("oobe.signin.weakPassword", "Password must be at least 6 characters.")
                font.pixelSize: 13
                color: mainWindow.cDanger
            }

            // ---- Forgot password: a real reset mail ------------------------
            Text {
                visible: root.mode === "signin"
                text: root.tr("oobe.signin.forgot", "Forgot password?")
                color: mainWindow.cAccent
                font.pixelSize: 14.5
                font.weight: Font.DemiBold
                horizontalAlignment: Text.AlignRight
                width: parent.width
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    enabled: root.emailValid
                    opacity: enabled ? 1 : 0.4
                    onClicked: OOBE.accountResetPassword(emailInput.text.trim())
                }
            }

            // ---- Real server errors (identitytoolkit / transport) ---------
            Rectangle {
                width: parent.width
                visible: OOBE.account.accountError.length > 0
                height: visible ? errorRow.implicitHeight + 24 : 0
                radius: 12
                color: "rgba(220,38,38,0.08)"
                border.color: mainWindow.cDanger
                border.width: 1

                RowLayout {
                    id: errorRow
                    anchors.fill: parent
                    anchors.margins: 12
                    spacing: 10
                    Icon { name: "warning"; pixelSize: 20; color: mainWindow.cDanger }
                    Text {
                        Layout.fillWidth: true
                        text: OOBE.account.accountError
                        font.pixelSize: 14
                        color: mainWindow.cDanger
                        wrapMode: Text.WordWrap
                    }
                }
            }

            // ---- Flow notices (Google config missing, reset mail sent...) --
            Rectangle {
                width: parent.width
                visible: OOBE.authNotice.length > 0
                height: visible ? noticeText.implicitHeight + 24 : 0
                radius: 12
                color: "rgba(47,109,246,0.08)"
                border.color: mainWindow.cAccent
                border.width: 1

                Text {
                    id: noticeText
                    anchors.fill: parent
                    anchors.margins: 12
                    text: OOBE.authNotice
                    font.pixelSize: 14
                    color: mainWindow.cAccent
                    wrapMode: Text.WordWrap
                }
            }

            // ---- Primary action -------------------------------------------
            Rectangle {
                width: parent.width
                height: 62
                radius: 18
                enabled: root.formReady
                opacity: enabled ? 1.0 : 0.55
                gradient: Gradient {
                    GradientStop { position: 0.0; color: mainWindow.cAccent }
                    GradientStop { position: 1.0; color: mainWindow.cAccent2 }
                }

                RowLayout {
                    anchors.centerIn: parent
                    spacing: 12

                    Icon {
                        name: "spinner"
                        pixelSize: 20
                        color: "white"
                        visible: OOBE.account.busy
                        RotationAnimation on rotation {
                            running: OOBE.account.busy
                            loops: Animation.Infinite
                            from: 0; to: 360; duration: 900
                        }
                    }
                    Image {
                        visible: !OOBE.account.busy
                        source: "qrc:/assets/x-logo.png"
                        sourceSize.width: 24
                        sourceSize.height: 24
                        width: 24
                        height: 24
                        fillMode: Image.PreserveAspectFit
                    }
                    Text {
                        text: OOBE.account.busy
                              ? root.tr("oobe.signin.busy", "Talking to Xakteir...")
                              : (root.mode === "create"
                                 ? root.tr("oobe.signin.createAction", "Create account")
                                 : root.tr("oobe.signin.action", "Sign in with Xakteir"))
                        color: "white"
                        font.pixelSize: 18
                        font.bold: true
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: root.formReady ? Qt.PointingHandCursor : Qt.ArrowCursor
                    enabled: root.formReady
                    onClicked: root.submit()
                }
            }

            // ---- Divider ---------------------------------------------------
            Row {
                width: parent.width
                spacing: 15
                Item { width: 1; height: 1 }
                Rectangle { height: 1; width: parent.width * 0.36; color: mainWindow.cBorder; anchors.verticalCenter: parent.verticalCenter }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.tr("oobe.signin.or", "or")
                    color: mainWindow.cMuted
                    font.pixelSize: 14
                }
                Rectangle { height: 1; width: parent.width * 0.36; color: mainWindow.cBorder; anchors.verticalCenter: parent.verticalCenter }
                Item { width: 1; height: 1 }
            }

            // ---- Google: real OAuth through the system browser ------------
            Rectangle {
                width: parent.width
                height: 60
                radius: 18
                color: mainWindow.cSurfaceAlt
                border.color: googleHover.hovered ? mainWindow.cAccent : mainWindow.cBorder
                border.width: 1

                HoverHandler { id: googleHover }

                RowLayout {
                    anchors.centerIn: parent
                    spacing: 12

                    // The Google G drawn as four arcs would be theatre; the
                    // neutral mark keeps it honest without borrowing the
                    // trademark artwork from a font we cannot guarantee.
                    Icon { name: "globe"; pixelSize: 20; color: "#4285F4" }
                    Text {
                        text: root.tr("oobe.signin.google", "Continue with Google")
                        color: mainWindow.cText
                        font.pixelSize: 17
                        font.bold: true
                    }
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    enabled: !OOBE.account.busy
                    onClicked: OOBE.accountGoogleSignIn()
                }
            }

            // ---- Sign-up link (opens the real site) -----------------------
            Text {
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                text: root.tr("oobe.signin.noAccountLink",
                              "Prefer the browser? Sign up at xakteir.com")
                font.pixelSize: 13.5
                color: mainWindow.cMuted
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: Qt.openUrlExternally("https://xakteir.com")
                }
            }
        }
    }

    // ---- Signed-in confirmation + way forward ----------------------------
    Rectangle {
        visible: root.done
        width: doneRow.implicitWidth + 56
        height: 82
        radius: 20
        color: mainWindow.cSurface
        border.color: mainWindow.cSuccess
        border.width: 2
        opacity: visible ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 250 } }
        anchors {
            bottom: parent.bottom
            horizontalCenter: parent.horizontalCenter
            bottomMargin: 40
        }

        RowLayout {
            id: doneRow
            anchors.centerIn: parent
            spacing: 14

            Icon {
                name: "check"
                pixelSize: 26
                color: mainWindow.cSuccess
            }
            ColumnLayout {
                spacing: 2
                Text {
                    text: root.tr("oobe.signin.verified", "Xakteir account verified")
                    font.pixelSize: 16
                    font.bold: true
                    color: mainWindow.cSuccess
                }
                Text {
                    text: OOBE.account.email.length > 0 ? OOBE.account.email : OOBE.account.uid
                    font.pixelSize: 13
                    color: mainWindow.cText2
                }
            }

            Rectangle {
                width: 170
                height: 50
                radius: 14
                color: mainWindow.cSuccess

                Row {
                    anchors.centerIn: parent
                    spacing: 8
                    Text {
                        text: root.tr("oobe.common.continue", "Continue")
                        color: "white"
                        font.pixelSize: 17
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Icon {
                        name: "arrow-right"
                        pixelSize: 17
                        color: "white"
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.advance()
                }
            }
        }
    }

    // ---- Skip: an account is optional, setup never blocks on it ----------
    Rectangle {
        width: skipRow.width + 44
        height: 60
        radius: 18
        color: skipHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
        border.color: mainWindow.cBorder
        anchors {
            right: parent.right
            bottom: parent.bottom
            rightMargin: 60
            bottomMargin: 44
        }
        HoverHandler { id: skipHover }

        Row {
            id: skipRow
            anchors.centerIn: parent
            spacing: 10
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-right"; pixelSize: 18; color: mainWindow.cText2 }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.signin.skip", "Skip — local account only")
                font.pixelSize: 17
                font.weight: Font.DemiBold
                color: mainWindow.cText2
            }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: root.advance()
        }
    }

    // ---- Back to the account-type screen ---------------------------------
    Text {
        text: "← " + root.tr("oobe.common.back", "Back")
        font.pixelSize: 15.5
        font.weight: Font.DemiBold
        color: mainWindow.cText2
        anchors {
            left: parent.left
            bottom: parent.bottom
            margins: 60
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: stackView.pop()
        }
    }
}
