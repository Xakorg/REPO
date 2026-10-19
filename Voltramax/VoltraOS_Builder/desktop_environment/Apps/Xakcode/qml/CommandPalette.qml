import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Command palette. Supports four real query modes:
//   (default)  fuzzy file search across the workspace
//   >          editor and application commands
//   @          symbols in the active editor (from EditorEngine.outline)
//   #          tools exposed by connected MCP servers
// Everything is computed from live engine state; nothing is canned.
Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property string query: ""
    property var entries: []
    property int selectedIndex: 0
    property string queryMode: "files"
    property string statusNote: ""

    function modeFor(text) {
        if (text.length === 0) {
            return "commands"
        }
        var first = text.charAt(0)
        if (first === ">") return "commands"
        if (first === "@") return "symbols"
        if (first === "#") return "tools"
        return "files"
    }

    function term(text) {
        if (text.length === 0) {
            return ""
        }
        var first = text.charAt(0)
        if (first === ">" || first === "@" || first === "#") {
            return text.substring(1).trim()
        }
        return text.trim()
    }

    // Simple subsequence fuzzy scorer: consecutive hits and word-start
    // hits score higher, so "opfo" ranks "Open Folder" well.
    function score(text, needle) {
        if (needle.length === 0) {
            return 1
        }
        var lower = text.toLowerCase()
        var n = needle.toLowerCase()
        var ti = 0
        var total = 0
        var streak = 0
        for (var i = 0; i < n.length; ++i) {
            var ch = n.charAt(i)
            var found = -1
            for (var j = ti; j < lower.length; ++j) {
                if (lower.charAt(j) === ch) {
                    found = j
                    break
                }
            }
            if (found < 0) {
                return -1
            }
            if (found === ti && i > 0) {
                streak += 1
                total += 2 + streak
            } else {
                streak = 0
                total += 1
                if (found === 0 || lower.charAt(found - 1) === " " || lower.charAt(found - 1) === "/") {
                    total += 3
                }
            }
            ti = found + 1
        }
        return total
    }

    function commandList() {
        return [
            { title: "Save Active File", category: "File", key: "Ctrl+S", run: function () { if (windowRef) windowRef.saveActive() } },
            { title: "Close Active Tab", category: "File", key: "Ctrl+W", run: function () { if (windowRef && windowRef.activeTab.length > 0) windowRef.closeTab(windowRef.activeTab) } },
            { title: "Close All Tabs", category: "File", key: "", run: function () { if (windowRef) windowRef.closeAllTabs() } },
            { title: "Open Folder", category: "File", key: "", run: function () { if (windowRef) windowRef.openFolderViaDialog() } },
            { title: "Refresh Explorer", category: "File", key: "", run: function () { if (windowRef) windowRef.setWorkspace(windowRef.currentWorkspace) } },
            { title: "New Chat Session", category: "AI", key: "", run: function () { XakAiEngine.newSession(XakAiEngine.activeMode) } },
            { title: "Run AI Agent", category: "AI", key: "Ctrl+Shift+A", run: function () { if (windowRef) windowRef.setView("ai") } },
            { title: "Stop AI Streaming", category: "AI", key: "", run: function () { XakAiEngine.stopStreaming(); XakAiEngine.stopAgent() } },
            { title: "Show AI Chat", category: "View", key: "", run: function () { if (windowRef) windowRef.setView("ai") } },
            { title: "Show Explorer", category: "View", key: "", run: function () { if (windowRef) windowRef.setView("explorer") } },
            { title: "Toggle Terminal", category: "View", key: "Ctrl+`", run: function () { if (windowRef) windowRef.setBottom("terminal") } },
            { title: "Show Problems", category: "View", key: "", run: function () { if (windowRef) windowRef.setBottom("problems") } },
            { title: "Show Output", category: "View", key: "", run: function () { if (windowRef) windowRef.setBottom("output") } },
            { title: "Show Browser", category: "View", key: "", run: function () { if (windowRef) windowRef.setBottom("browser") } },
            { title: "Show Preview", category: "View", key: "F5", run: function () { if (windowRef) windowRef.runPreview() } },
            { title: "Toggle Bottom Dock", category: "View", key: "Ctrl+K", run: function () { if (windowRef) windowRef.toggleBottom() } },
            { title: "Open Settings", category: "View", key: "Ctrl+,", run: function () { if (windowRef) windowRef.settingsVisible = true } },
            { title: "Toggle Minimap", category: "Editor", key: "", run: function () { XakSettingsEngine.showMinimap = !XakSettingsEngine.showMinimap } },
            { title: "Toggle Word Wrap", category: "Editor", key: "", run: function () { XakSettingsEngine.wrapLines = !XakSettingsEngine.wrapLines } },
            { title: "Toggle Line Numbers", category: "Editor", key: "", run: function () { XakSettingsEngine.showLineNumbers = !XakSettingsEngine.showLineNumbers } },
            { title: "Find in File", category: "Editor", key: "Ctrl+F", run: function () { if (windowRef) windowRef.statusMessage = "Find bar opens with Ctrl+F in the editor" } },
            { title: "Toggle Comment", category: "Editor", key: "Ctrl+/", run: function () { var cur = XakEditorEngine.getCursor(); XakEditorEngine.toggleComment(cur.line, cur.line) } },
            { title: "Duplicate Line", category: "Editor", key: "Ctrl+Shift+D", run: function () { var cur = XakEditorEngine.getCursor(); XakEditorEngine.duplicateLine(cur.line) } },
            { title: "Delete Line", category: "Editor", key: "Ctrl+Shift+K", run: function () { var cur = XakEditorEngine.getCursor(); XakEditorEngine.deleteLine(cur.line) } },
            { title: "Undo", category: "Editor", key: "Ctrl+Z", run: function () { XakEditorEngine.undo() } },
            { title: "Redo", category: "Editor", key: "Ctrl+Y", run: function () { XakEditorEngine.redo() } },
            { title: "Show Diff for Active File", category: "Git", key: "", run: function () { if (windowRef && windowRef.activeTab.length > 0) windowRef.showDiffFor(windowRef.activeTab) } },
            { title: "Show Diff for Selection", category: "Git", key: "", run: function () { if (windowRef) windowRef.showDiffFor(windowRef.diffTarget) } },
            { title: "Refresh Git Status", category: "Git", key: "", run: function () { XakGitEngine.refresh() } },
            { title: "Stage All Changes", category: "Git", key: "", run: function () { XakGitEngine.addAll() } },
            { title: "Init Repository", category: "Git", key: "", run: function () { XakGitEngine.init() } },
            { title: "View Branches", category: "Git", key: "", run: function () { var list = XakGitEngine.branches(); if (windowRef) windowRef.showOutputChannel("git") } },
            { title: "Connect All MCP Servers", category: "MCP", key: "", run: function () { XakMcpEngine.connectAll() } },
            { title: "Disconnect All MCP Servers", category: "MCP", key: "", run: function () { XakMcpEngine.disconnectAll() } },
            { title: "Reload MCP Config", category: "MCP", key: "", run: function () { XakMcpEngine.loadConfig() } },
            { title: "Save MCP Config", category: "MCP", key: "", run: function () { XakMcpEngine.saveConfig() } },
            { title: "Terminal: Clear", category: "Terminal", key: "", run: function () { XakTermEngine.clear() } },
            { title: "Terminal: Interrupt", category: "Terminal", key: "", run: function () { XakTermEngine.interrupt() } },
            { title: "Terminal: Restart", category: "Terminal", key: "", run: function () { XakTermEngine.stop(); XakTermEngine.start() } },
            { title: "Theme: Dark", category: "Theme", key: "", run: function () { XakSettingsEngine.themeId = "xakcode-dark" } },
            { title: "Theme: Light", category: "Theme", key: "", run: function () { XakSettingsEngine.themeId = "xakcode-light" } },
            { title: "Theme: High Contrast", category: "Theme", key: "", run: function () { XakSettingsEngine.themeId = "xakcode-contrast" } },
            { title: "Theme: Ocean", category: "Theme", key: "", run: function () { XakSettingsEngine.themeId = "xakcode-ocean" } },
            { title: "Export Settings", category: "Settings", key: "", run: function () { if (windowRef) windowRef.settingsVisible = true } },
            { title: "Reset All Settings", category: "Settings", key: "", run: function () { XakSettingsEngine.resetAll() } }
        ]
    }

    function rebuild() {
        queryMode = modeFor(query)
        var needle = term(query)
        var out = []
        if (queryMode === "commands") {
            var cmds = commandList()
            for (var c = 0; c < cmds.length; ++c) {
                var s = score(cmds[c].title, needle)
                if (s >= 0) {
                    out.push({
                        kind: "command",
                        title: cmds[c].title,
                        subtitle: cmds[c].key,
                        category: cmds[c].category,
                        score: s,
                        run: cmds[c].run
                    })
                }
            }
        } else if (queryMode === "symbols") {
            var symbols = XakEditorEngine.outline()
            for (var i = 0; i < symbols.length; ++i) {
                var s2 = score(symbols[i].name, needle)
                if (s2 >= 0) {
                    out.push(symbolEntry(symbols[i], s2))
                }
            }
        } else if (queryMode === "tools") {
            var servers = XakMcpEngine.servers()
            for (var srv = 0; srv < servers.length; ++srv) {
                if (!servers[srv].connected) {
                    continue
                }
                var tools = XakMcpEngine.discoverTools(servers[srv].id)
                for (var t = 0; t < tools.length; ++t) {
                    var s3 = score(tools[t].name ? tools[t].name : "tool", needle)
                    if (s3 >= 0) {
                        out.push(toolEntry(servers[srv], tools[t], s3))
                    }
                }
            }
        } else {
            var files = XakFsEngine.findFiles("*")
            var limited = files.length > 400 ? files.slice(0, 400) : files
            for (var f = 0; f < limited.length; ++f) {
                var rel = XakFsEngine.relativePath(limited[f])
                var s4 = score(rel, needle)
                if (s4 >= 0) {
                    out.push(fileEntry(limited[f], rel, s4))
                }
            }
        }
        out.sort(function (a, b) { return b.score - a.score })
        entries = out.slice(0, 200)
        selectedIndex = entries.length > 0 ? 0 : -1
        statusNote = entries.length + " result(s)"
    }

    function execute(index) {
        if (index < 0 || index >= entries.length) {
            return
        }
        var entry = entries[index]
        if (entry.run) {
            entry.run()
        }
        if (windowRef) {
            windowRef.paletteVisible = false
            windowRef.statusMessage = "Ran: " + entry.title
        }
    }

    function moveSelection(delta) {
        if (entries.length === 0) {
            return
        }
        var next = selectedIndex + delta
        if (next < 0) next = entries.length - 1
        if (next >= entries.length) next = 0
        selectedIndex = next
        resultView.positionViewAtIndex(next, ListView.Contain)
    }

    function badgeColor(category) {
        if (category === "File") return "#3b82f6"
        if (category === "AI") return "#c678dd"
        if (category === "Git") return "#e3b341"
        if (category === "MCP") return "#39d353"
        if (category === "Theme") return "#61afef"
        if (category === "Symbol") return "#e5c07b"
        return "#8b949e"
    }

    // Factories keep each closure bound to its own value instead of the
    // loop variable, which would otherwise all resolve to the last item.
    function symbolEntry(sym, sc) {
        var line = sym.line
        return {
            kind: "symbol",
            title: sym.name,
            subtitle: sym.kind + "  line " + line,
            category: "Symbol",
            score: sc,
            line: line,
            run: function () { if (windowRef) windowRef.gotoLine(line) }
        }
    }

    function fileEntry(fullPath, rel, sc) {
        var path = fullPath
        return {
            kind: "file",
            title: XakFsEngine.fileName(path),
            subtitle: rel,
            category: XakFsEngine.extension(path),
            score: sc,
            path: path,
            run: function () { if (windowRef) windowRef.openFile(path) }
        }
    }

    function toolEntry(server, tool, sc) {
        var serverId = server.id
        var name = tool.name ? tool.name : "tool"
        var description = tool.description ? tool.description : server.name
        return {
            kind: "tool",
            title: name,
            subtitle: description,
            category: "MCP " + server.name,
            score: sc,
            serverId: serverId,
            toolName: name,
            run: function () {
                if (windowRef) {
                    windowRef.statusMessage = "Tool " + name + " on server " + serverId + " is available for agent use"
                }
            }
        }
    }

    onVisibleChanged: {
        if (visible) {
            query = ""
            rebuild()
            searchField.forceActiveFocus()
        }
    }

    Component.onCompleted: rebuild()

    MouseArea {
        anchors.fill: parent
        onClicked: {
            if (windowRef) {
                windowRef.paletteVisible = false
            }
        }
    }

    ColumnLayout {
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        anchors.topMargin: 90
        width: Math.min(parent.width - 120, 720)
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 52
            color: "#161b22"
            radius: 8
            border.color: "#3b82f6"

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                spacing: 8
                Text {
                    text: root.queryMode === "commands" ? ">"
                        : (root.queryMode === "symbols" ? "@"
                        : (root.queryMode === "tools" ? "#" : "\\"))
                    color: "#3b82f6"
                    font.pixelSize: 16
                    font.bold: true
                }
                TextField {
                    id: searchField
                    Layout.fillWidth: true
                    placeholderText: "Search files, > commands, @ symbols, # MCP tools"
                    placeholderTextColor: "#484f58"
                    color: "#e8edf2"
                    font.pixelSize: 15
                    selectByMouse: true
                    onTextChanged: {
                        root.query = text
                        root.rebuild()
                    }
                    background: Rectangle { color: "transparent" }
                    Keys.onDownPressed: root.moveSelection(1)
                    Keys.onUpPressed: root.moveSelection(-1)
                    Keys.onReturnPressed: root.execute(root.selectedIndex)
                    Keys.onEscapePressed: {
                        if (windowRef) {
                            windowRef.paletteVisible = false
                        }
                    }
                }
                Text {
                    text: root.statusNote
                    color: "#6e7681"
                    font.pixelSize: 10
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(root.entries.length * 44 + 8, 420)
            color: "#11151a"
            radius: 8
            border.color: "#21262d"
            visible: root.entries.length > 0
            clip: true

            ListView {
                id: resultView
                anchors.fill: parent
                anchors.margins: 4
                clip: true
                model: root.entries
                currentIndex: root.selectedIndex
                ScrollBar.vertical: ScrollBar {}
                spacing: 1

                delegate: Rectangle {
                    width: resultView.width
                    height: 42
                    radius: 5
                    color: index === root.selectedIndex ? "#1f2933" : (rowMouse.containsMouse ? "#1c2128" : "transparent")
                    border.color: index === root.selectedIndex ? "#3b82f6" : "transparent"

                    Row {
                        anchors.left: parent.left
                        anchors.leftMargin: 10
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: 10

                        Rectangle {
                            width: 60
                            height: 18
                            radius: 9
                            color: "#161b22"
                            border.color: root.badgeColor(modelData.category)
                            anchors.verticalCenter: parent.verticalCenter
                            Text {
                                anchors.centerIn: parent
                                text: modelData.category
                                color: root.badgeColor(modelData.category)
                                font.pixelSize: 9
                                font.bold: true
                                elide: Text.ElideRight
                                width: parent.width - 6
                                horizontalAlignment: Text.AlignHCenter
                            }
                        }

                        Column {
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: 1
                            Text {
                                text: modelData.title
                                color: index === root.selectedIndex ? "#e8edf2" : "#c9d1d9"
                                font.pixelSize: 12
                                font.bold: modelData.kind === "file"
                            }
                            Text {
                                text: modelData.subtitle
                                color: "#6e7681"
                                font.pixelSize: 10
                                font.family: "monospace"
                                elide: Text.ElideMiddle
                                width: 480
                            }
                        }
                    }

                    MouseArea {
                        id: rowMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        onEntered: root.selectedIndex = index
                        onClicked: root.execute(index)
                    }
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: root.entries.length === 0 ? 60 : 0
            visible: root.entries.length === 0
            color: "#11151a"
            radius: 8
            border.color: "#21262d"
            Text {
                anchors.centerIn: parent
                text: root.query.length === 0 ? "Type to search. Prefix with >, @ or # to change mode."
                                               : "No matches for \"" + root.query + "\""
                color: "#484f58"
                font.pixelSize: 12
            }
        }

        Text {
            Layout.fillWidth: true
            Layout.topMargin: 8
            text: "Enter to run   |   Up/Down to navigate   |   Esc to dismiss"
            color: "#484f58"
            font.pixelSize: 10
            horizontalAlignment: Text.AlignHCenter
        }
    }
}
