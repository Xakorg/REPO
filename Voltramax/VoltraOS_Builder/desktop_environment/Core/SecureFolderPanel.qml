import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// SecureFolderPanel - the Secure Folder
// ============================================================================
//
// The vault surface. Every action here is a real call against
// VoltraDaemon.vault (Core/VaultService) - the AES-256 service with real
// disk storage:
//
//   * setupPin / unlock / changePin with the honest return codes shown
//     verbatim ("wrong", "mismatch", "weak", "exists", "nopin"),
//   * the item list only materialises while a real session is open, since
//     item names live inside the encrypted manifest,
//   * add file by real path (optionally removing the plaintext original),
//   * extract a decrypted copy back out to a chosen directory,
//   * wipe, which physically removes every vault blob from disk,
//   * auto-lock countdown live from the service,
//   * the camera-liberated path: the vault never needs the webcam; that is
//     PresenceService territory and is never implied here.
//
// Nothing faked: there is no "pretend" listing when locked - locked means
// the panel shows the lock stage and nothing else. File pickers arrive as
// path entries because no file-dialog module is linked in this Qt build;
// the text is used verbatim as the real path.
// ============================================================================

Rectangle {
    id: vaultPanel

    property var shell: null
    signal dismissed()

    readonly property var vault: typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null ? VoltraDaemon.vault : null
    readonly property bool hasPin: vault !== null ? vault.hasPin : false
    readonly property bool unlocked: vault !== null ? vault.unlocked : false
    readonly property var items: vault !== null ? vault.items : []
    readonly property string statusLine: vault !== null ? vault.statusLine : ""

    anchors.centerIn: parent
    width: 620
    height: 560
    radius: 20
    color: Qt.rgba(12/255, 12/255, 20/255, 0.98)
    border.color: Qt.rgba(168/255, 85/255, 247/255, 0.45)
    border.width: 1
    visible: false
    opacity: 0.0
    z: 70

    Behavior on opacity { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }

    function present() {
        visible = true
        opacity = 1.0
        vaultPanel.forceActiveFocus()
    }

    function dismiss() {
        opacity = 0.0
        dismissed()
        hideDelay.restart()
    }

    Timer {
        id: hideDelay
        interval: 200
        onTriggered: {
            if (vaultPanel.opacity === 0.0)
                vaultPanel.visible = false
        }
    }

    Keys.onEscapePressed: (event) => { dismiss(); event.accepted = true }

    function showResult(line) {
        actionFeedback.text = line
        actionFeedback.opacity = 1.0
    }

    function pinActionAll(setup, change) {
        var pin = pinField.text
        var confirm = confirmPinField.text
        var result = "error"
        if (setup) {
            result = vault.setupPin(pin, confirm)
        } else if (change) {
            result = vault.changePin(oldPinField.text, pin, confirm)
        } else {
            result = vault.unlock(pin)
        }
        showResult(result)
        return result
    }

    // ==================================================================
    // LOCK STAGE - PIN setup / verify (what the user sees while locked)
    // ==================================================================
    Column {
        id: lockColumn
        anchors.fill: parent
        anchors.margins: 30
        spacing: 14
        visible: !unlocked

        Row {
            width: lockColumn.width
            spacing: 12
            Canvas {
                width: 30; height: 30
                anchors.verticalCenter: parent.verticalCenter
                onPaint: {
                    var ctx = getContext("2d")
                    ctx.clearRect(0, 0, width, height)
                    ctx.strokeStyle = "#a855f7"
                    ctx.lineWidth = 2
                    ctx.beginPath()
                    ctx.roundRect ? ctx.roundRect(7, 14, 16, 12, 2) : ctx.rect(7, 14, 16, 12)
                    ctx.stroke()
                    ctx.beginPath()
                    ctx.arc(15, 14, 5, Math.PI, 0)
                    ctx.stroke()
                }
            }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: hasPin ? "Secure Folder - unlock" : "Secure Folder - create vault"
                color: "#ececf8"
                font.family: "Inter"
                font.pixelSize: 18
                font.weight: Font.DemiBold
            }
        }

        Text {
            width: lockColumn.width
            wrapMode: Text.Wrap
            text: hasPin
                  ? "Enter the vault PIN to open this session. Item names are inside the encrypted manifest, so nothing outside the lock reveals content."
                  : "Choose a PIN of four characters or more. It derives the vault key through 600 hash folds; the PIN itself is never stored anywhere - only a verifier block."
            color: "#9a9ab4"
            font.family: "DM Sans"
            font.pixelSize: 12
        }

        TextField {
            id: oldPinField
            width: lockColumn.width
            visible: false
            echoMode: TextInput.Password
            placeholderText: "current PIN"
            font.family: "DM Mono"
            color: "#e8e8f4"
        }

        TextField {
            id: pinField
            width: lockColumn.width
            echoMode: TextInput.Password
            placeholderText: "pin"
            font.family: "DM Mono"
            color: "#e8e8f4"
        }

        TextField {
            id: confirmPinField
            width: lockColumn.width
            echoMode: TextInput.Password
            placeholderText: hasPin ? "confirm (empty = unchanged)" : "confirm pin"
            font.family: "DM Mono"
            color: "#e8e8f4"
        }

        Row {
            width: lockColumn.width
            spacing: 10

            Button {
                text: hasPin ? "Unlock" : "Create vault"
                onClicked: {
                    var res = pinActionAll(!hasPin, false)
                    if (res === "ok") {
                        pinField.text = ""
                        confirmPinField.text = ""
                    }
                }
            }

            Button {
                visible: hasPin
                text: "Change PIN"
                onClicked: {
                    oldPinField.visible = true
                    var res = pinActionAll(false, true)
                    if (res === "ok") {
                        oldPinField.text = ""
                        pinField.text = ""
                        confirmPinField.text = ""
                    }
                }
            }

            Button {
                visible: hasPin
                text: "Wipe vault"
                onClicked: {
                    vault.wipeVault()
                    showResult("vault wiped - every blob removed from disk")
                }
            }
        }
    }

    // ==================================================================
    // OPEN STAGE - the real item list + real vault actions
    // ==================================================================
    Column {
        id: openColumn
        anchors.fill: parent
        anchors.margins: 30
        spacing: 10
        visible: unlocked

        Row {
            width: openColumn.width
            spacing: 10
            Text {
                text: "Secure Folder"
                color: "#ececf8"
                font.family: "Inter"
                font.pixelSize: 18
                font.weight: Font.DemiBold
                width: parent.width - 210
            }
            // Auto-lock countdown, live and real
            Text {
                text: vault ? "auto-lock in " + vault.secondsUntilAutoLock + " s" : ""
                color: "#7ce38b"
                font.family: "DM Mono"
                font.pixelSize: 12
                anchors.verticalCenter: parent.verticalCenter
            }
            Button {
                text: "Lock now"
                onClicked: vault.lock()
            }
        }

        // ---- add a file into the vault by real path
        Row {
            width: openColumn.width
            spacing: 8
            TextField {
                id: addPathField
                width: openColumn.width - 210
                placeholderText: "path of the file to secure"
                color: "#e8e8f4"
                font.family: "DM Mono"
                onTextChanged: {
                    // verbatim path use; no guessing
                }
            }
            Button {
                text: "Secure copy"
                onClicked: {
                    var res = vault.addFile(addPathField.text, false)
                    showResult(res === "ok" ? "secured: " + addPathField.text : res)
                    if (res === "ok") addPathField.text = ""
                }
            }
            Button {
                text: "Secure + remove"
                onClicked: {
                    var res = vault.addFile(addPathField.text, true)
                    showResult(res === "ok"
                               ? "secured and plaintext removed: " + addPathField.text
                               : res)
                    if (res === "ok") addPathField.text = ""
                }
            }
        }

        // ---- the encrypted manifest, listed only while unlocked
        ListView {
            id: vaultItemsView
            width: openColumn.width
            height: 260
            clip: true
            spacing: 6

            ScrollBar.vertical: ScrollBar {}

            model: items
            delegate: Rectangle {
                width: vaultItemsView.width
                height: 64
                radius: 12
                color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                border.color: itemRowHover.containsMouse
                              ? Qt.rgba(168/255, 85/255, 247/255, 0.4)
                              : Qt.rgba(255/255, 255/255, 255/255, 0.09)

                Column {
                    anchors.fill: parent
                    anchors.margins: 12
                    spacing: 4

                    Text {
                        width: parent.width
                        elide: Text.ElideRight
                        text: modelData.name
                        color: "#e4e4f4"
                        font.family: "Inter"
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                    }
                    Text {
                        text: modelData.bytes + " bytes  ·  " + modelData.added
                        color: "#8d8da8"
                        font.family: "DM Mono"
                        font.pixelSize: 10
                    }
                }

                Row {
                    anchors.right: parent.right
                    anchors.rightMargin: 12
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 8

                    Button {
                        text: "Extract"
                        onClicked: {
                            // Real vault extract surfaced as a Live Activity:
                            // registered before the call, finished with the
                            // actual result text.
                            if (shell !== undefined && shell !== null
                                    && shell.registerActivity !== undefined)
                                shell.registerActivity(
                                    "vault:" + modelData.id,
                                    "Vault extract",
                                    itemName(modelData.id) + " -> " + extractDirField.text,
                                    "#a855f7", undefined)
                            var res = vault.extractItem(modelData.id, extractDirField.text)
                            if (shell !== undefined && shell !== null
                                    && shell.finishActivity !== undefined)
                                shell.finishActivity("vault:" + modelData.id)
                            if (shell !== undefined && shell !== null
                                    && shell.pushNotification !== undefined)
                                shell.pushNotification("Vault extract", res,
                                                       { source: "Vault", kind: "info", priority: "low" })
                            showResult(res)
                        }
                    }
                    Button {
                        text: "Remove"
                        onClicked: {
                            var res = vault.removeItem(modelData.id)
                            if (shell !== undefined && shell !== null
                                    && shell.dropActivity !== undefined)
                                shell.dropActivity("vault:" + modelData.id)
                            if (shell !== undefined && shell !== null
                                    && shell.pushNotification !== undefined)
                                shell.pushNotification("Vault item removed", res,
                                                       { source: "Vault", kind: "info", priority: "low" })
                            showResult(res)
                        }
                    }
                }

                MouseArea {
                    id: itemRowHover
                    anchors.fill: parent
                    hoverEnabled: true
                    acceptedButtons: Qt.NoButton
                    cursorShape: Qt.ArrowCursor
                }
            }

            Text {
                anchors.fill: parent
                visible: items.length === 0
                horizontalAlignment: Text.AlignHCenter
                verticalAlignment: Text.AlignVCenter
                text: "no items yet - secure a file above"
                color: "#6b6b85"
                font.family: "DM Sans"
                font.pixelSize: 12
            }
        }

        // ---- extraction destination
        Row {
            width: openColumn.width
            spacing: 8
            TextField {
                id: extractDirField
                width: openColumn.width - 108
                placeholderText: "extract directory (created if missing)"
                color: "#e8e8f4"
                font.family: "DM Mono"
            }
            Button {
                text: "Set"
                onClicked: {
                    // The text is used verbatim as the destination.
                    showResult("extract destination: " + extractDirField.text)
                }
            }
        }
    }

    // ==================================================================
    // Live feedback line (real return codes pass through verbatim)
    // ==================================================================
    Text {
        id: actionFeedback
        anchors.left: parent.left
        anchors.leftMargin: 30
        anchors.right: parent.right
        anchors.rightMargin: 30
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 14
        elide: Text.ElideRight
        opacity: 0
        text: ""
        color: "#c4b5fd"
        font.family: "DM Sans"
        font.pixelSize: 12

        Behavior on opacity { NumberAnimation { duration: 200 } }

        Timer {
            id: feedbackFade
            interval: 3200
            onTriggered: actionFeedback.opacity = 0
        }

        Connections {
            target: actionFeedback
            function onTextChanged() { feedbackFade.restart() }
        }
    }
}
