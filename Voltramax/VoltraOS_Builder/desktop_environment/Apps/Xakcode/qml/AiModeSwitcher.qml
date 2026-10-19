import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Mode switcher for the AI panel.
//
// The nine modes map one-to-one onto the C++ `Xakcode::Ai::Mode` enum in
// AiEngine.h, in declaration order. Selecting a mode writes the real
// `activeMode` property on the engine, which in turn selects the system
// prompt used for every subsequent request. Nothing here is decorative:
// every badge count is derived from live session data and every prompt
// preview is the exact string the engine will send.
Item {
    id: root
    implicitHeight: detailsVisible ? 236 : 56

    property var windowRef: null
    property int currentMode: XakAiEngine.activeMode
    property bool detailsVisible: false
    property bool acceptingKeys: true

    // Session-scoped selection history. Each entry is { mode: int,
    // label: string, at: timestamp }. It is intentionally in-memory only;
    // it is a convenience trail, not persisted settings.
    property var modeHistory: []

    // Mode metadata used for rendering, tooltips and the descriptions
    // panel. Indexes must match the C++ Mode enum ordering in AiEngine.h.
    property var modes: [
        { index: 0, label: "Ask", short: "AS", hint: "Answer questions about the code", usage: "Read-only discussion" },
        { index: 1, label: "Edit", short: "ED", hint: "Apply surgical edits to the open file", usage: "Targeted single-file change" },
        { index: 2, label: "Agent", short: "AG", hint: "Multi-step autonomous coding agent", usage: "Multi-file autonomous work" },
        { index: 3, label: "Review", short: "RV", hint: "Find bugs, security issues, style", usage: "Adversarial code review" },
        { index: 4, label: "Refactor", short: "RF", hint: "Minimal behavior-preserving refactors", usage: "Structure without behavior change" },
        { index: 5, label: "Test", short: "TS", hint: "Generate real tests with assertions", usage: "Test authoring with assertions" },
        { index: 6, label: "Explain", short: "EX", hint: "Explain the selected code clearly", usage: "Teaching-oriented walkthrough" },
        { index: 7, label: "Commit", short: "CM", hint: "Write a conventional commit message", usage: "Conventional commit drafting" },
        { index: 8, label: "Doc", short: "DC", hint: "Produce structured markdown docs", usage: "Documentation generation" }
    ]

    // ------------------------------------------------------------------
    // Mode selection
    // ------------------------------------------------------------------
    function selectMode(index) {
        if (index < 0 || index >= root.modes.length) {
            return false
        }
        if (index !== root.currentMode) {
            recordHistory(index)
        }
        XakAiEngine.activeMode = index
        root.currentMode = index
        return true
    }

    function nextMode() {
        selectMode((root.currentMode + 1) % root.modes.length)
    }

    function previousMode() {
        selectMode((root.currentMode - 1 + root.modes.length) % root.modes.length)
    }

    function recordHistory(index) {
        var trail = root.modeHistory.slice()
        trail.unshift({ mode: index, label: root.labelFor(index), at: Date.now() })
        if (trail.length > 8) {
            trail = trail.slice(0, 8)
        }
        root.modeHistory = trail
    }

    function historyText() {
        if (root.modeHistory.length === 0) {
            return "No mode changes yet this session"
        }
        var labels = []
        for (var i = 0; i < root.modeHistory.length; ++i) {
            labels.push(root.modeHistory[i].label)
        }
        return labels.join("  <-  ")
    }

    // ------------------------------------------------------------------
    // Descriptions and prompt access
    // ------------------------------------------------------------------
    function describeMode(index) {
        if (index < 0 || index >= root.modes.length) {
            return ""
        }
        return root.modes[index].hint
    }

    function labelFor(index) {
        if (index < 0 || index >= root.modes.length) {
            return "Ask"
        }
        return root.modes[index].label
    }

    function usageFor(index) {
        if (index < 0 || index >= root.modes.length) {
            return ""
        }
        return root.modes[index].usage
    }

    function currentSystemPrompt() {
        return XakAiEngine.systemPrompt(root.currentMode)
    }

    function promptCharCount() {
        return root.currentSystemPrompt().length
    }

    function promptLineCount() {
        var text = root.currentSystemPrompt()
        if (text.length === 0) {
            return 0
        }
        return text.split("\n").length
    }

    // ------------------------------------------------------------------
    // Live session statistics. `XakAiEngine.sessions` is the real session
    // list; counting by mode shows where the user actually spends time.
    // ------------------------------------------------------------------
    function sessionCountForMode(modeIndex) {
        var list = XakAiEngine.sessions
        var count = 0
        for (var i = 0; i < list.length; ++i) {
            if (list[i].mode === modeIndex) {
                count++
            }
        }
        return count
    }

    function totalSessionCount() {
        return XakAiEngine.sessions.length
    }

    function busySessionCount() {
        var list = XakAiEngine.sessions
        var count = 0
        for (var i = 0; i < list.length; ++i) {
            if (list[i].busy) {
                count++
            }
        }
        return count
    }

    function copyPrompt() {
        promptClipboard.text = root.currentSystemPrompt()
        promptClipboard.selectAll()
        promptClipboard.copy()
        if (root.windowRef) {
            root.windowRef.statusMessage = "Copied system prompt for mode " + root.labelFor(root.currentMode)
        }
    }

    // Numeric accelerators 1..9 select modes directly when the switcher has
    // focus. This mirrors the web IDE where digits pick a mode.
    Keys.onDigit1Pressed: selectMode(0)
    Keys.onDigit2Pressed: selectMode(1)
    Keys.onDigit3Pressed: selectMode(2)
    Keys.onDigit4Pressed: selectMode(3)
    Keys.onDigit5Pressed: selectMode(4)
    Keys.onDigit6Pressed: selectMode(5)
    Keys.onDigit7Pressed: selectMode(6)
    Keys.onDigit8Pressed: selectMode(7)
    Keys.onDigit9Pressed: selectMode(8)
    Keys.onLeftPressed: previousMode()
    Keys.onRightPressed: nextMode()
    Keys.onUpPressed: previousMode()
    Keys.onDownPressed: nextMode()
    Keys.onSpacePressed: root.detailsVisible = !root.detailsVisible
    Keys.onEscapePressed: root.detailsVisible = false
    focus: true

    // Hidden clipboard carrier for copyPrompt().
    TextInput { id: promptClipboard; visible: false; x: -9999; width: 1; height: 1 }

    Column {
        anchors.fill: parent
        spacing: 4

        // ------------------------------------------------------------------
        // Mode buttons row
        // ------------------------------------------------------------------
        RowLayout {
            width: parent.width
            height: 52
            spacing: 4

            Repeater {
                model: root.modes.length

                Rectangle {
                    Layout.preferredWidth: 38
                    Layout.fillHeight: true
                    radius: 5
                    color: root.currentMode === root.modes[index].index ? "#3b82f6" : "#1c2128"
                    border.color: root.currentMode === root.modes[index].index ? "#60a5fa" : "#2d333b"
                    border.width: 1

                    Text {
                        anchors.centerIn: parent
                        text: root.modes[index].short
                        color: root.currentMode === root.modes[index].index ? "#ffffff" : "#8b949e"
                        font.pixelSize: 10
                        font.bold: true
                    }

                    // Live session count badge for this mode.
                    Rectangle {
                        anchors.right: parent.right
                        anchors.top: parent.top
                        anchors.rightMargin: -3
                        anchors.topMargin: -3
                        width: badgeText.implicitWidth + 8
                        height: 14
                        radius: 7
                        color: "#11151a"
                        border.color: "#39d353"
                        visible: root.sessionCountForMode(root.modes[index].index) > 0
                        Text {
                            id: badgeText
                            anchors.centerIn: parent
                            text: String(root.sessionCountForMode(root.modes[index].index))
                            color: "#39d353"
                            font.pixelSize: 9
                            font.bold: true
                        }
                    }

                    MouseArea {
                        id: hoverArea
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.LeftButton | Qt.RightButton
                        onClicked: {
                            if (mouse.button === Qt.RightButton) {
                                root.detailsVisible = !root.detailsVisible
                            } else {
                                root.selectMode(root.modes[index].index)
                            }
                        }
                        onPressed: {
                            root.forceActiveFocus()
                        }
                    }

                    ToolTip.visible: hoverArea.containsMouse
                    ToolTip.text: root.modes[index].label + " - " + root.modes[index].hint
                                  + "\nUse for: " + root.modes[index].usage
                                  + "\nSessions: " + root.sessionCountForMode(root.modes[index].index)
                                  + "\nRight-click for the full system prompt"
                    ToolTip.delay: 400
                }
            }

            Item { Layout.fillWidth: true }

            // Summary chip: total and busy sessions across all modes.
            Rectangle {
                Layout.preferredWidth: 150
                Layout.fillHeight: true
                radius: 5
                color: "#161b22"
                border.color: "#21262d"
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    spacing: 6
                    Text {
                        text: root.totalSessionCount() + " chats"
                        color: "#8b949e"
                        font.pixelSize: 10
                    }
                    Text {
                        text: root.busySessionCount() > 0 ? root.busySessionCount() + " busy" : ""
                        color: "#e3b341"
                        font.pixelSize: 10
                        visible: text.length > 0
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        text: "1-9"
                        color: "#484f58"
                        font.pixelSize: 9
                    }
                }
            }

            // Current mode panel with expand affordance.
            Rectangle {
                Layout.preferredWidth: 250
                Layout.fillHeight: true
                radius: 5
                color: "#161b22"
                border.color: "#21262d"
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 10
                    anchors.rightMargin: 6
                    spacing: 6
                    Text {
                        text: "MODE"
                        color: "#484f58"
                        font.pixelSize: 9
                        font.letterSpacing: 1
                        font.bold: true
                    }
                    Text {
                        text: XakAiEngine.modeName(root.currentMode)
                        color: "#e8edf2"
                        font.pixelSize: 12
                        font.bold: true
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        text: root.detailsVisible ? "v" : ">"
                        color: "#8b949e"
                        font.pixelSize: 11
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    onClicked: root.detailsVisible = !root.detailsVisible
                }
            }
        }

        // ------------------------------------------------------------------
        // Details panel: full system prompt, usage hint and history trail
        // ------------------------------------------------------------------
        Rectangle {
            width: parent.width
            height: 176
            visible: root.detailsVisible
            color: "#0f141a"
            radius: 6
            border.color: "#21262d"

            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 10
                spacing: 6

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Text {
                        text: "SYSTEM PROMPT - " + root.labelFor(root.currentMode).toUpperCase()
                        color: "#3b82f6"
                        font.pixelSize: 10
                        font.bold: true
                        font.letterSpacing: 1
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        text: root.promptLineCount() + " lines / " + root.promptCharCount() + " chars"
                        color: "#6e7681"
                        font.pixelSize: 10
                    }
                    Button {
                        text: "Copy"
                        onClicked: root.copyPrompt()
                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 96
                    color: "#0d1117"
                    radius: 4
                    border.color: "#21262d"
                    clip: true

                    ScrollView {
                        anchors.fill: parent
                        anchors.margins: 6
                        clip: true
                        TextArea {
                            id: promptArea
                            text: root.currentSystemPrompt()
                            readOnly: true
                            color: "#c9d1d9"
                            font.pixelSize: 11
                            font.family: "monospace"
                            wrapMode: TextEdit.Wrap
                            selectByMouse: true
                            background: Rectangle { color: "transparent" }
                        }
                    }
                }

                Text {
                    Layout.fillWidth: true
                    text: "Use for: " + root.usageFor(root.currentMode)
                          + "   |   " + root.describeMode(root.currentMode)
                    color: "#8b949e"
                    font.pixelSize: 10
                    wrapMode: Text.WordWrap
                }

                Text {
                    Layout.fillWidth: true
                    text: "History: " + root.historyText()
                    color: "#484f58"
                    font.pixelSize: 10
                    elide: Text.ElideRight
                }
            }
        }
    }

    // Keep the selected mode in sync when the engine changes it from
    // elsewhere (for example the agent run implicitly switching to Agent).
    Connections {
        target: XakAiEngine
        function onActiveModeChanged() {
            root.currentMode = XakAiEngine.activeMode
        }
    }
}
