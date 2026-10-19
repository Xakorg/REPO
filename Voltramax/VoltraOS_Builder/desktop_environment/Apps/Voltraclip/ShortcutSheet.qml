import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - ShortcutSheet
// ---------------------------------------------------------------------------
// The shortcut sheet is a thin skin over HotkeyManager. It does not invent a
// keyboard layer of its own: every binding it shows comes from
// HotkeyManager::shortcutList(), every change goes back through
// registerAction(), and every refusal is the engine's own sentence rather than
// a paraphrase.
//
// Two facts drive the whole layout:
//
//   1. While this sheet is open the engine releases every registered chord so
//      the combination the user is about to type does not fire an action
//      underneath. setCapturing(true) is called when the sheet becomes visible
//      and setCapturing(false) when it closes, so the "Released while open"
//      chips are literal, not decorative.
//
//   2. A conflict is a real fact about the machine. RegisterHotKey fails when
//      another application owns the chord, and VoltraClip reports it. The sheet
//      never steals a chord from another process; hooking the keyboard to take
//      one over is a security decision, not a feature.
//
// The chord recorder below builds a combination string in the same dialect the
// engine parses ("Ctrl+Shift+F9", "Alt+Space"). It captures keys itself and
// hands the string to registerAction(); it deliberately does not call
// parseCombination() because that invokable takes pointer out-parameters that
// QML cannot supply.
// ---------------------------------------------------------------------------
Rectangle {
    id: shortcutSheet
    color: "#cc05060a"

    signal closeRequested()

    readonly property var engine: voltraclip
    readonly property var hotkeys: engine.hotkeys()
    readonly property var playSupport: engine.playSupport()

    // The action currently being re-recorded, or -1. Index into HotkeyManager's
    // Action enum, which is stable on disk.
    property int captureAction: -1
    property string capturePreview: ""
    property string captureFeedback: ""
    property bool captureFailed: false

    readonly property bool platformReady: hotkeys !== null && hotkeys.platformSupported

    // A count of bindings that currently carry a request, used by the banner so
    // it can say how many chords were released rather than making the user
    // count rows.
    function requestedCount() {
        var list = hotkeys ? hotkeys.shortcuts : []
        var total = 0
        for (var i = 0; i < list.length; ++i) {
            if (list[i].requested && list[i].requested.length > 0) {
                ++total
            }
        }
        return total
    }

    function actionNameFor(action) {
        var list = hotkeys ? hotkeys.shortcuts : []
        for (var i = 0; i < list.length; ++i) {
            if (list[i].action === action) {
                return list[i].name
            }
        }
        return "action " + action
    }

    // ---- status derivation ---------------------------------------------------
    // The engine's dynamic `conflicted` flag is computed from `registered`, and
    // `registered` is false for every row while the sheet holds the keyboard.
    // Trusting it here would paint every row red the moment the sheet opens, so
    // the sheet derives status from the stable fields (requested + reason) and
    // applies the suspend state first.
    function statusFor(row) {
        if (!row.available) {
            return { label: "Unavailable", colour: "#6b7280" }
        }
        if (!row.requested || row.requested.length === 0) {
            return { label: "Not bound", colour: "#6b7280" }
        }
        if (hotkeys.capturing) {
            return { label: "Released while open", colour: "#f59e0b" }
        }
        if (row.registered) {
            return { label: "Active", colour: "#10b981" }
        }
        return { label: "Refused", colour: "#ef4444" }
    }

    function bindingTextFor(row) {
        if (row.binding && row.binding.length > 0) {
            return row.binding
        }
        if (row.requested && row.requested.length > 0) {
            return row.requested
        }
        return "Not set"
    }

    // ---- capture mode --------------------------------------------------------
    function beginCapture(action) {
        if (!platformReady) {
            return
        }
        captureAction = action
        capturePreview = ""
        captureFeedback = "Press the combination you want, then release. Esc cancels."
        captureFailed = false
        composer.forceActiveFocus()
    }

    function endCapture() {
        captureAction = -1
        capturePreview = ""
        captureFeedback = ""
        captureFailed = false
    }

    // Turns a Qt key code into the token HotkeyManager::parseCombination()
    // understands. Returns "" for modifier and unknown keys so a held modifier
    // only updates the live preview.
    function keyToken(key) {
        if (key >= Qt.Key_A && key <= Qt.Key_Z) {
            return String.fromCharCode(key)
        }
        if (key >= Qt.Key_0 && key <= Qt.Key_9) {
            return String.fromCharCode(key)
        }
        if (key >= Qt.Key_F1 && key <= Qt.Key_F24) {
            return "F" + (key - Qt.Key_F1 + 1)
        }
        switch (key) {
        case Qt.Key_Space:     return "Space"
        case Qt.Key_Return:
        case Qt.Key_Enter:     return "Enter"
        case Qt.Key_Escape:    return "Esc"
        case Qt.Key_Tab:       return "Tab"
        case Qt.Key_Backspace: return "Backspace"
        case Qt.Key_Delete:    return "Delete"
        case Qt.Key_Insert:    return "Insert"
        case Qt.Key_Home:      return "Home"
        case Qt.Key_End:       return "End"
        case Qt.Key_PageUp:    return "PageUp"
        case Qt.Key_PageDown:  return "PageDown"
        case Qt.Key_Left:      return "Left"
        case Qt.Key_Right:     return "Right"
        case Qt.Key_Up:        return "Up"
        case Qt.Key_Down:      return "Down"
        case Qt.Key_Equal:
        case Qt.Key_Plus:      return "="
        case Qt.Key_Minus:     return "-"
        case Qt.Key_Comma:     return ","
        case Qt.Key_Period:    return "."
        case Qt.Key_Slash:     return "/"
        case Qt.Key_Backslash: return "\\"
        case Qt.Key_BracketLeft:  return "["
        case Qt.Key_BracketRight: return "]"
        case Qt.Key_Semicolon: return ";"
        case Qt.Key_Apostrophe: return "'"
        case Qt.Key_Quote:
        case Qt.Key_QuoteLeft: return "`"
        default:               return ""
        }
    }

    function modifiersFrom(flags) {
        var parts = []
        if (flags & Qt.ControlModifier) {
            parts.push("Ctrl")
        }
        if (flags & Qt.AltModifier) {
            parts.push("Alt")
        }
        if (flags & Qt.ShiftModifier) {
            parts.push("Shift")
        }
        if (flags & Qt.MetaModifier) {
            parts.push("Win")
        }
        return parts
    }

    // ---- binding changes -----------------------------------------------------
    function applyCapture(text) {
        var action = captureAction
        if (action < 0) {
            return
        }
        var ok = hotkeys.registerAction(action, text)
        if (ok) {
            captureFeedback = actionNameFor(action) + " is now " + text + "."
            captureFailed = false
            endCapture()
        } else {
            // The engine stores the attempted combination even on refusal, which
            // is what lets the row keep showing what the user asked for next to
            // the reason it did not take.
            captureFeedback = hotkeys.lastError.length > 0
                    ? hotkeys.lastError
                    : "Windows refused that combination."
            captureFailed = true
        }
    }

    function clearBinding(action) {
        hotkeys.unregisterAction(action)
    }

    function rowColour(row) {
        var status = statusFor(row)
        if (status.label === "Active") {
            return "#10b981"
        }
        if (status.label === "Refused" || status.label === "Unavailable") {
            return "#ef4444"
        }
        return "#6b7280"
    }

    // The sheet releases global chords on the way in and puts them back on the
    // way out. That pairing is the entire reason capturing exists.
    onVisibleChanged: {
        if (hotkeys === null) {
            return
        }
        if (visible) {
            hotkeys.setCapturing(true)
        } else {
            hotkeys.setCapturing(false)
            endCapture()
        }
    }

    // ---------------------------------------------------------------------------
    MouseArea {
        anchors.fill: parent
        onClicked: shortcutSheet.closeRequested()
    }

    Rectangle {
        id: card
        anchors.centerIn: parent
        width: Math.min(920, shortcutSheet.width - 60)
        height: Math.min(760, shortcutSheet.height - 60)
        radius: 22
        color: "#12151f"
        border.color: "#303648"
        border.width: 1
        z: 2

        // Absorb clicks so clicking inside the card never closes the sheet.
        MouseArea {
            anchors.fill: parent
            z: -1
            onClicked: function(mouse) { mouse.accepted = false }
        }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 22
            spacing: 12

            // =================================================================
            // Header
            // =================================================================
            RowLayout {
                Layout.fillWidth: true

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2

                    Text {
                        text: "Keyboard shortcuts"
                        color: "white"
                        font.pixelSize: 24
                        font.bold: true
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "Global chords are registered with Windows while Voltraclip is running. " +
                              "They are released while this sheet is open so a chord you type here " +
                              "cannot fire an action underneath."
                        color: "#9299ad"
                        font.pixelSize: 12
                        wrapMode: Text.WordWrap
                    }
                }

                ToolButton {
                    text: "Close"
                    onClicked: shortcutSheet.closeRequested()
                    contentItem: Text {
                        text: parent.text
                        color: "#cbd0df"
                        font.pixelSize: 12
                        font.bold: true
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                    }
                    background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                }
            }

            // =================================================================
            // Capability banner
            // =================================================================
            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: bannerText.implicitHeight + 22
                radius: 12
                color: platformReady ? "#12251d" : "#2a1c12"
                border.color: platformReady ? "#1c8f66" : "#b2801f"

                Text {
                    id: bannerText
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    text: platformReady
                          ? "Windows global hotkeys are available on this machine. " +
                            (hotkeys.capturing
                             ? requestedCount() + " binding" + (requestedCount() === 1 ? "" : "s") +
                               " released while this sheet is open; they return when it closes."
                             : hotkeys.registeredCount + " of " + hotkeys.shortcutList().length +
                               " shortcuts are active.")
                          : "Global hotkeys are not available here. " + hotkeys.platformStatus
                    color: platformReady ? "#8ff0c4" : "#f5cd7a"
                    font.pixelSize: 12
                    wrapMode: Text.WordWrap
                }
            }

            // =================================================================
            // Live controls
            // =================================================================
            RowLayout {
                Layout.fillWidth: true
                spacing: 10

                Rectangle {
                    Layout.preferredWidth: 210
                    Layout.preferredHeight: 54
                    radius: 12
                    color: "#151925"
                    border.color: "#303648"

                    RowLayout {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 8

                        CheckBox {
                            id: suspendBox
                            checked: hotkeys.suspendAllOnIdle
                            enabled: platformReady
                            onToggled: hotkeys.suspendAllOnIdle = checked
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 0

                            Text {
                                text: "Suspend when idle"
                                color: "#e6e9f2"
                                font.pixelSize: 12
                                font.bold: true
                            }

                            Text {
                                Layout.fillWidth: true
                                text: "Release chords while a recording is not running."
                                color: "#7f859e"
                                font.pixelSize: 10
                                wrapMode: Text.WordWrap
                            }
                        }
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 54
                    radius: 12
                    color: "#151925"
                    border.color: "#303648"

                    Text {
                        anchors.fill: parent
                        anchors.margins: 10
                        text: hotkeys.statusLine.length > 0
                              ? hotkeys.statusLine
                              : "No shortcut has been changed in this session yet."
                        color: "#9299ad"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                        verticalAlignment: Text.AlignVCenter
                    }
                }

                Rectangle {
                    Layout.preferredWidth: 220
                    Layout.preferredHeight: 54
                    radius: 12
                    color: hotkeys.recorderActive ? "#2a1c12" : "#151925"
                    border.color: hotkeys.recorderActive ? "#b2801f" : "#303648"

                    Text {
                        anchors.fill: parent
                        anchors.margins: 10
                        text: hotkeys.recorderActive
                              ? "A recording is running, so the start/stop chord currently means Stop."
                              : "The start/stop chord currently means Start."
                        color: hotkeys.recorderActive ? "#f5cd7a" : "#7f859e"
                        font.pixelSize: 10
                        wrapMode: Text.WordWrap
                        verticalAlignment: Text.AlignVCenter
                    }
                }
            }

            // =================================================================
            // Recorder strip
            // =================================================================
            Rectangle {
                Layout.fillWidth: true
                visible: shortcutSheet.captureAction >= 0
                Layout.preferredHeight: visible ? recorderColumn.implicitHeight + 20 : 0
                radius: 12
                color: "#171a26"
                border.color: captureFailed ? "#ef4444" : "#6244d3"
                clip: true

                ColumnLayout {
                    id: recorderColumn
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.margins: 12
                    spacing: 2

                    Text {
                        Layout.fillWidth: true
                        text: "Recording a chord for " +
                              shortcutSheet.actionNameFor(shortcutSheet.captureAction)
                        color: "white"
                        font.pixelSize: 13
                        font.bold: true
                    }

                    Text {
                        Layout.fillWidth: true
                        text: shortcutSheet.capturePreview.length > 0
                              ? shortcutSheet.capturePreview + " ..."
                              : shortcutSheet.captureFeedback
                        color: captureFailed ? "#ff9f9f"
                                             : (capturePreview.length > 0 ? "#c9bcff" : "#9299ad")
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8

                        Button {
                            text: "Cancel"
                            onClicked: shortcutSheet.endCapture()
                            contentItem: Text {
                                text: parent.text
                                color: "#cbd0df"
                                font.pixelSize: 11
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle {
                                radius: 8
                                color: "#151925"
                                border.color: "#303648"
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            text: "Ctrl, Alt, Shift and Win are modifiers; the last non-modifier " +
                                  "key finishes the chord. Ctrl+Alt+Delete belongs to Windows and " +
                                  "cannot be registered by any application."
                            color: "#6f7690"
                            font.pixelSize: 10
                            wrapMode: Text.WordWrap
                        }
                    }
                }

                // Focus target that actually receives the keystrokes.
                Item {
                    id: composer
                    anchors.fill: parent
                    focus: true
                    z: 5
                    opacity: 0

                    Keys.onPressed: function(event) {
                        if (shortcutSheet.captureAction < 0) {
                            return
                        }
                        var mods = shortcutSheet.modifiersFrom(event.modifiers)
                        var token = shortcutSheet.keyToken(event.key)

                        if (event.key === Qt.Key_Escape && mods.length === 0) {
                            shortcutSheet.endCapture()
                            event.accepted = true
                            return
                        }

                        if (token.length === 0) {
                            // A modifier on its own. Show it so the user sees the
                            // chord building without pretending it is finished.
                            shortcutSheet.capturePreview = mods.length > 0
                                    ? mods.join("+") + "+"
                                    : ""
                            event.accepted = true
                            return
                        }

                        if (mods.length === 0) {
                            shortcutSheet.captureFeedback = "Hold Ctrl, Alt, Shift or Win as well. " +
                                                            "A bare key would be swallowed system " +
                                                            "wide, so Windows will not register it."
                            shortcutSheet.captureFailed = true
                            event.accepted = true
                            return
                        }

                        shortcutSheet.applyCapture(mods.join("+") + "+" + token)
                        event.accepted = true
                    }

                    Keys.onReleased: function(event) {
                        if (shortcutSheet.captureAction >= 0) {
                            event.accepted = true
                        }
                    }
                }
            }

            // =================================================================
            // Shortcut list
            // =================================================================
            Text {
                Layout.fillWidth: true
                text: "Bindings"
                color: "#e6e9f2"
                font.pixelSize: 14
                font.bold: true
            }

            ListView {
                id: shortcutList
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                spacing: 6
                model: hotkeys.shortcuts
                boundsBehavior: Flickable.StopAtBounds

                delegate: Rectangle {
                    required property var modelData

                    width: shortcutList.width
                    height: 58
                    radius: 12
                    color: "#151925"
                    border.color: modelData.action === shortcutSheet.captureAction
                                  ? "#6244d3" : "#252a38"

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 12
                        anchors.rightMargin: 12
                        spacing: 10

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 1

                            Text {
                                Layout.fillWidth: true
                                text: modelData.name
                                color: "#e6e9f2"
                                font.pixelSize: 13
                                font.bold: true
                                elide: Text.ElideRight
                            }

                            Text {
                                Layout.fillWidth: true
                                text: modelData.reason && modelData.reason.length > 0
                                      ? modelData.reason
                                      : (modelData.requested && modelData.requested.length > 0
                                         ? "Requested " + modelData.requested
                                         : "No chord assigned.")
                                color: modelData.reason && modelData.reason.length > 0
                                       ? "#ff9f9f" : "#6f7690"
                                font.pixelSize: 10
                                elide: Text.ElideRight
                            }
                        }

                        Rectangle {
                            Layout.preferredWidth: 150
                            Layout.preferredHeight: 28
                            radius: 8
                            color: "#0f1320"
                            border.color: "#303648"

                            Text {
                                anchors.centerIn: parent
                                text: shortcutSheet.bindingTextFor(modelData)
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "Consolas"
                            }
                        }

                        Rectangle {
                            Layout.preferredWidth: 150
                            Layout.preferredHeight: 28
                            radius: 8
                            color: "#0f1320"
                            border.color: shortcutSheet.rowColour(modelData)

                            Text {
                                anchors.centerIn: parent
                                text: shortcutSheet.statusFor(modelData).label
                                color: shortcutSheet.rowColour(modelData)
                                font.pixelSize: 10
                            }
                        }

                        Button {
                            text: "Record"
                            enabled: shortcutSheet.platformReady
                            onClicked: shortcutSheet.beginCapture(modelData.action)
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#e6e9f2" : "#5b6070"
                                font.pixelSize: 11
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle {
                                radius: 8
                                color: parent.hovered && parent.enabled ? "#252a38" : "#151925"
                                border.color: "#303648"
                            }
                        }

                        Button {
                            text: "Clear"
                            enabled: shortcutSheet.platformReady
                                    && modelData.requested && modelData.requested.length > 0
                            onClicked: shortcutSheet.clearBinding(modelData.action)
                            contentItem: Text {
                                text: parent.text
                                color: parent.enabled ? "#e6e9f2" : "#5b6070"
                                font.pixelSize: 11
                                horizontalAlignment: Text.AlignHCenter
                                verticalAlignment: Text.AlignVCenter
                            }
                            background: Rectangle {
                                radius: 8
                                color: parent.hovered && parent.enabled ? "#252a38" : "#151925"
                                border.color: "#303648"
                            }
                        }
                    }
                }
            }

            // =================================================================
            // VoltraPlay ceiling
            // =================================================================
            Text {
                Layout.fillWidth: true
                visible: playSupport.hotkeyCeiling.length > 0
                text: playSupport.isHandheld
                      ? "VoltraPlay handheld ceiling"
                      : "What VoltraPlay allows"
                color: "#e6e9f2"
                font.pixelSize: 13
                font.bold: true
            }

            RowLayout {
                Layout.fillWidth: true
                Layout.preferredHeight: 74
                visible: playSupport.hotkeyCeiling.length > 0
                spacing: 8

                Repeater {
                    model: playSupport.hotkeyCeiling

                    delegate: Rectangle {
                        required property var modelData

                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        radius: 10
                        color: modelData.available ? "#12251d" : "#2a1c12"
                        border.color: modelData.available ? "#1c8f66" : "#b2801f"

                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 9
                            spacing: 2

                            Text {
                                Layout.fillWidth: true
                                text: modelData.combination && modelData.combination.length > 0
                                      ? modelData.combination
                                      : (modelData.scope === "global"
                                         ? "Global hotkeys" : "In-app")
                                color: modelData.available ? "#8ff0c4" : "#f5cd7a"
                                font.pixelSize: 11
                                font.bold: true
                                font.family: "Consolas"
                                elide: Text.ElideRight
                            }

                            Text {
                                Layout.fillWidth: true
                                text: modelData.note
                                color: modelData.available ? "#7ad0ac" : "#d8b26a"
                                font.pixelSize: 9
                                wrapMode: Text.WordWrap
                                elide: Text.ElideRight
                                maximumLineCount: 3
                            }
                        }
                    }
                }
            }

            // =================================================================
            // Footer
            // =================================================================
            Text {
                Layout.fillWidth: true
                text: "Voltraclip never hooks the keyboard to take a chord away from another " +
                      "application. If Windows refuses a combination, the row says so and keeps " +
                      "the last chord that did work."
                color: "#6f7690"
                font.pixelSize: 10
                wrapMode: Text.WordWrap
            }
        }
    }
}
