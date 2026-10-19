import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#11151a"

    property var windowRef: null
    property var entries: []
    property string channelFilter: "all"
    property string searchText: ""
    property bool debugMode: false
    property int maxEntries: 2000

    function timestamp() {
        var d = new Date()
        function pad(n) { return n < 10 ? "0" + n : String(n) }
        return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds())
    }

    function append(channel, message) {
        var entry = { time: timestamp(), channel: channel, message: message, level: 0 }
        entries = entries.concat([entry])
        if (entries.length > maxEntries) {
            entries = entries.slice(entries.length - maxEntries)
        }
        logView.positionViewAtEnd()
        if (windowRef) {
            windowRef.statusMessage = "[" + channel + "] " + message
        }
    }

    function appendError(channel, message) {
        var entry = { time: timestamp(), channel: channel, message: message, level: 2 }
        entries = entries.concat([entry])
        if (entries.length > maxEntries) {
            entries = entries.slice(entries.length - maxEntries)
        }
        logView.positionViewAtEnd()
    }

    function clearAll() {
        entries = []
    }

    function copyAll() {
        var text = ""
        for (var i = 0; i < entries.length; ++i) {
            text += entries[i].time + " [" + entries[i].channel + "] " + entries[i].message + "\n"
        }
        clipboard.text = text
        clipboard.selectAll()
        clipboard.copy()
    }

    function filteredEntries() {
        var out = []
        var query = searchText.trim().toLowerCase()
        for (var i = 0; i < entries.length; ++i) {
            var e = entries[i]
            if (channelFilter !== "all" && e.channel !== channelFilter) {
                continue
            }
            if (query.length > 0 && e.message.toLowerCase().indexOf(query) < 0) {
                continue
            }
            out.push(e)
        }
        return out
    }

    function channelColor(channel) {
        switch (channel) {
        case "git": return "#e3b341"
        case "ai": return "#c678dd"
        case "mcp": return "#39d353"
        case "terminal": return "#58a6ff"
        case "error": return "#f85149"
        default: return "#8b949e"
        }
    }

    Component.onCompleted: {
        append("system", "Output channel attached. Events from git, AI, MCP, and the core engine stream here.")
    }

    Connections {
        target: XakGitEngine
        function onOutput(text, channel) {
            root.append(channel && channel.length > 0 ? channel : "git", text)
        }
        function onCommitted(hash, message) {
            root.append("git", "Committed " + hash.substring(0, 8) + " - " + message)
        }
        function onError(message) {
            root.appendError("git", message)
        }
        function onStatusChanged() {
            root.append("git", "Status refreshed: " + XakGitEngine.changedCount() + " changed file(s), branch " + XakGitEngine.currentBranch())
        }
    }

    Connections {
        target: XakAiEngine
        function onError(message) {
            root.appendError("ai", message)
        }
        function onAgentComplete(sessionId) {
            root.append("ai", "Agent run completed for session " + sessionId.substring(0, 8))
        }
        function onStreamingComplete(sessionId) {
            root.append("ai", "Response complete for session " + sessionId.substring(0, 8))
        }
    }

    Connections {
        target: XakMcpEngine
        function onServerConnected(id) {
            root.append("mcp", "Connected: " + id)
        }
        function onServerDisconnected(id) {
            root.append("mcp", "Disconnected: " + id)
        }
        function onServerError(id, message) {
            root.appendError("mcp", id + ": " + message)
        }
    }

    Connections {
        target: XakcodeEngine
        function onEventLogged(category, message) {
            root.append(category, message)
        }
        function onWorkspaceValidated(path, valid) {
            root.append(valid ? "core" : "error", valid ? ("Workspace OK: " + path) : ("Workspace invalid: " + path))
        }
    }

    TextInput {
        id: clipboard
        visible: false
        x: -9999
        width: 1
        height: 1
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 34
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 6

                Text {
                    text: "OUTPUT"
                    color: "#8b949e"
                    font.pixelSize: 10
                    font.bold: true
                    font.letterSpacing: 1
                }

                ComboBox {
                    id: channelBox
                    Layout.preferredWidth: 120
                    Layout.preferredHeight: 22
                    model: ["all", "git", "ai", "mcp", "terminal", "core", "system"]
                    currentIndex: ["all", "git", "ai", "mcp", "terminal", "core", "system"].indexOf(root.channelFilter)
                    onActivated: root.channelFilter = currentText
                    font.pixelSize: 11
                }

                TextField {
                    id: searchField
                    Layout.preferredWidth: 170
                    Layout.preferredHeight: 22
                    placeholderText: "Search output"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    leftPadding: 8
                    onTextChanged: root.searchText = text
                    background: Rectangle {
                        color: "#0d1117"
                        radius: 4
                        border.color: searchField.activeFocus ? "#3b82f6" : "#30363d"
                    }
                }

                Item { Layout.fillWidth: true }

                Text {
                    text: root.debugMode ? "DEBUG CONSOLE" : "LOG VIEW"
                    color: "#484f58"
                    font.pixelSize: 9
                    font.letterSpacing: 1
                }

                Button {
                    text: root.debugMode ? "Log" : "Debug"
                    onClicked: root.debugMode = !root.debugMode
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Copy"
                    onClicked: root.copyAll()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Clear"
                    onClicked: root.clearAll()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }
        }

        // Debug console: real runtime data from the core engine.
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: root.debugMode ? 96 : 0
            visible: root.debugMode
            color: "#0d1117"
            Flickable {
                anchors.fill: parent
                anchors.margins: 8
                contentHeight: debugCol.implicitHeight
                clip: true
                Column {
                    id: debugCol
                    width: parent.width
                    spacing: 3
                    Repeater {
                        model: [
                            { k: "uptimeMs", v: String(XakcodeEngine.runtimeInfo.uptimeMs || 0) },
                            { k: "threadCount", v: String(XakcodeEngine.runtimeInfo.threadCount || 0) },
                            { k: "initialized", v: String(XakcodeEngine.initialized) },
                            { k: "workspace", v: XakcodeEngine.workspacePath },
                            { k: "version", v: XakcodeEngine.versionString() },
                            { k: "mcp.connected", v: String(XakMcpEngine.connectedCount) },
                            { k: "ai.streaming", v: String(XakAiEngine.streaming) },
                            { k: "editor.dirty", v: String(XakEditorEngine.isDirty()) }
                        ]
                        delegate: Row {
                            spacing: 10
                            Text {
                                width: 130
                                text: modelData.k
                                color: "#3b82f6"
                                font.pixelSize: 11
                                font.family: "monospace"
                            }
                            Text {
                                text: modelData.v
                                color: "#c9d1d9"
                                font.pixelSize: 11
                                font.family: "monospace"
                            }
                        }
                    }
                }
            }
        }

        ListView {
            id: logView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.filteredEntries()
            ScrollBar.vertical: ScrollBar {}
            spacing: 1

            delegate: Rectangle {
                width: logView.width
                height: entryRow.implicitHeight + 6
                color: index % 2 === 0 ? "#0f141a" : "#11151a"

                RowLayout {
                    id: entryRow
                    anchors.fill: parent
                    anchors.leftMargin: 12
                    anchors.rightMargin: 12
                    spacing: 10

                    Text {
                        text: modelData.time
                        color: "#484f58"
                        font.pixelSize: 10
                        font.family: "monospace"
                    }
                    Text {
                        Layout.preferredWidth: 64
                        text: modelData.channel
                        color: root.channelColor(modelData.channel)
                        font.pixelSize: 10
                        font.bold: true
                        font.family: "monospace"
                    }
                    Text {
                        text: modelData.message
                        color: modelData.level >= 2 ? "#f85149" : "#c9d1d9"
                        font.pixelSize: 11
                        font.family: "monospace"
                        elide: Text.ElideRight
                        Layout.fillWidth: true
                    }
                }
            }

            Column {
                anchors.centerIn: parent
                spacing: 6
                visible: root.entries.length === 0
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: "No output yet"
                    color: "#8b949e"
                    font.pixelSize: 14
                    font.bold: true
                }
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: "Git, AI, MCP, and core events are logged here in real time."
                    color: "#484f58"
                    font.pixelSize: 11
                }
            }
        }
    }
}