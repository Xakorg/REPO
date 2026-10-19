import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property var buffer: []
    property string inputLine: ""
    property int historyIndex: -1
    property bool autoScroll: true

    function levelColor(level) {
        if (level === 1) {
            return "#f85149"
        }
        if (level === 2) {
            return "#8b949e"
        }
        return "#c9d1d9"
    }

    function levelPrefix(level) {
        if (level === 1) {
            return "!"
        }
        if (level === 2) {
            return "#"
        }
        return " "
    }

    function refreshBuffer() {
        buffer = XakTermEngine.getBuffer()
        if (autoScroll) {
            logView.positionViewAtEnd()
        }
    }

    function submit() {
        var command = inputLine
        if (command.trim().length === 0) {
            command = ""
        }
        if (!XakTermEngine.running) {
            XakTermEngine.start(XakSettingsEngine.lastWorkspace)
            XakTermEngine.execute(command)
        } else {
            XakTermEngine.execute(command)
        }
        inputLine = ""
        historyIndex = -1
        if (windowRef) {
            windowRef.statusMessage = "Terminal: " + (command.length > 0 ? command : "(newline)")
        }
    }

    function historyPrevious() {
        var history = XakTermEngine.history
        if (history.length === 0) {
            return
        }
        if (historyIndex < 0) {
            historyIndex = history.length - 1
        } else if (historyIndex > 0) {
            historyIndex--
        }
        inputLine = String(history[historyIndex])
    }

    function historyNext() {
        var history = XakTermEngine.history
        if (historyIndex < 0) {
            return
        }
        historyIndex++
        if (historyIndex >= history.length) {
            historyIndex = -1
            inputLine = ""
        } else {
            inputLine = String(history[historyIndex])
        }
    }

    function interruptProcess() {
        if (XakTermEngine.running) {
            XakTermEngine.interrupt()
        }
    }

    function clearBuffer() {
        XakTermEngine.clear()
        buffer = []
    }

    Component.onCompleted: {
        refreshBuffer()
        if (!XakTermEngine.running && XakSettingsEngine.lastWorkspace.length > 0) {
            XakTermEngine.start(XakSettingsEngine.lastWorkspace)
        }
    }

    Connections {
        target: XakTermEngine
        function onOutputReceived(data, channel) {
            root.refreshBuffer()
        }
        function onLineReceived(line, level) {
            root.refreshBuffer()
        }
        function onStarted() {
            root.refreshBuffer()
        }
        function onStopped() {
            root.refreshBuffer()
        }
        function onError(message) {
            root.refreshBuffer()
        }
        function onProcessExit(code) {
            root.refreshBuffer()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Toolbar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 30
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 8

                Text {
                    text: "TERMINAL"
                    color: "#8b949e"
                    font.pixelSize: 10
                    font.bold: true
                    font.letterSpacing: 1
                }
                Rectangle {
                    width: 8
                    height: 8
                    radius: 4
                    color: XakTermEngine.running ? "#39d353" : "#f85149"
                }
                Text {
                    text: XakTermEngine.running ? XakTermEngine.shellPath : "not running"
                    color: "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    elide: Text.ElideMiddle
                    Layout.maximumWidth: 260
                }
                Item { Layout.fillWidth: true }
                Text {
                    text: "SANDBOXED SESSION - scoped to workspace"
                    color: "#484f58"
                    font.pixelSize: 9
                    font.letterSpacing: 1
                }
                Button {
                    text: XakTermEngine.running ? "Stop" : "Start"
                    onClicked: {
                        if (XakTermEngine.running) {
                            XakTermEngine.stop()
                        } else {
                            XakTermEngine.start(XakSettingsEngine.lastWorkspace)
                        }
                    }
                    background: Rectangle {
                        color: parent.hovered ? "#21262d" : "#1f242c"
                        radius: 4
                        border.color: "#30363d"
                    }
                    contentItem: Text {
                        text: parent.text
                        color: XakTermEngine.running ? "#f85149" : "#39d353"
                        font.pixelSize: 11
                    }
                }
                Button {
                    text: "Ctrl+C"
                    onClicked: root.interruptProcess()
                    background: Rectangle {
                        color: parent.hovered ? "#21262d" : "#1f242c"
                        radius: 4
                        border.color: "#30363d"
                    }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Clear"
                    onClicked: root.clearBuffer()
                    background: Rectangle {
                        color: parent.hovered ? "#21262d" : "#1f242c"
                        radius: 4
                        border.color: "#30363d"
                    }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }
        }

        // Output view
        ListView {
            id: logView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.buffer.length
            ScrollBar.vertical: ScrollBar { id: termScrollBar }
            reuseItems: true
            spacing: 0

            delegate: Rectangle {
                width: logView.width
                height: lineText.implicitHeight + 4
                color: "transparent"

                Text {
                    id: lineText
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    text: root.levelPrefix(root.buffer[index].level) + " " + root.buffer[index].text
                    color: root.levelColor(root.buffer[index].level)
                    font.pixelSize: 12
                    font.family: "monospace"
                    wrapMode: Text.WrapAnywhere
                }
            }

            Text {
                anchors.centerIn: parent
                visible: root.buffer.length === 0
                text: XakTermEngine.running ? "Waiting for shell output..." : "Shell is stopped - press Start"
                color: "#484f58"
                font.pixelSize: 13
                font.family: "monospace"
            }
        }

        // Input line
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 34
            color: "#11151a"
            border.color: "#21262d"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 8
                spacing: 8

                Text {
                    text: XakTermEngine.running ? (">") : "(stopped)"
                    color: XakTermEngine.running ? "#39d353" : "#f85149"
                    font.pixelSize: 13
                    font.family: "monospace"
                    font.bold: true
                }
                Text {
                    text: XakFsEngine.fileName(XakTermEngine.cwd)
                    color: "#6e7681"
                    font.pixelSize: 11
                    font.family: "monospace"
                    Layout.maximumWidth: 140
                    elide: Text.ElideRight
                }
                TextField {
                    id: commandField
                    Layout.fillWidth: true
                    Layout.preferredHeight: 26
                    text: root.inputLine
                    color: "#e8edf2"
                    font.pixelSize: 12
                    font.family: "monospace"
                    placeholderText: XakTermEngine.running ? "type a command..." : "start the shell to type commands"
                    placeholderTextColor: "#484f58"
                    leftPadding: 4
                    background: Rectangle {
                        color: "#0d1117"
                        radius: 3
                        border.color: commandField.activeFocus ? "#3b82f6" : "transparent"
                    }
                    onTextChanged: root.inputLine = text
                    Keys.onPressed: {
                        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                            root.submit()
                            event.accepted = true
                        } else if (event.key === Qt.Key_Up) {
                            root.historyPrevious()
                            event.accepted = true
                        } else if (event.key === Qt.Key_Down) {
                            root.historyNext()
                            event.accepted = true
                        } else if (event.key === Qt.Key_C && (event.modifiers & Qt.ControlModifier)) {
                            root.interruptProcess()
                            event.accepted = true
                        } else if (event.key === Qt.Key_L && (event.modifiers & Qt.ControlModifier)) {
                            root.clearBuffer()
                            event.accepted = true
                        }
                    }
                }
                Button {
                    text: "Run"
                    onClicked: root.submit()
                    background: Rectangle {
                        color: parent.hovered ? "#3b82f6" : "#2563eb"
                        radius: 4
                    }
                    contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11; font.bold: true }
                }
            }
        }

        // Status strip
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 20
            color: "#0f141a"
            Row {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                spacing: 16
                Text {
                    text: "cwd: " + XakTermEngine.cwd
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: "history: " + XakTermEngine.history.length
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: "exit: " + XakTermEngine.exitCode
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: "buffer: " + root.buffer.length + "/" + XakTermEngine.bufferSize
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Item { width: parent.width > 500 ? parent.width - 420 : 10 }
                CheckBox {
                    checked: root.autoScroll
                    onToggled: root.autoScroll = checked
                    text: "auto-scroll"
                    font.pixelSize: 10
                    contentItem: Text {
                        text: parent.text
                        color: "#6e7681"
                        font.pixelSize: 10
                        leftPadding: parent.indicator.width + 4
                        verticalAlignment: Text.AlignVCenter
                    }
                }
            }
        }
    }
}