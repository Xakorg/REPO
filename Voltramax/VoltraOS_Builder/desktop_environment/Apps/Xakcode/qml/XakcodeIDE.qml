import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtQuick.Dialogs 1.3

Window {
    id: window
    width: 1560
    height: 980
    minimumWidth: 1080
    minimumHeight: 700
    visible: true
    title: "Xakcode IDE"
    color: "#0d1117"

    // ------------------------------------------------------------------------
    // Inline components
    // ------------------------------------------------------------------------
    component ActivityButton: Rectangle {
        property string text: ""
        property string tooltip: ""
        property bool active: false
        color: active ? "#21262d" : "transparent"
        border.color: active ? "#3b82f6" : "transparent"
        border.width: active ? 2 : 0
        radius: 5
        Text {
            anchors.centerIn: parent
            text: parent.text
            color: parent.active ? "#e8edf2" : "#8b949e"
            font.pixelSize: 12
            font.bold: true
        }
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            onClicked: parent.clicked()
        }
        ToolTip.visible: hover
        ToolTip.text: tooltip
    }

    component BottomTab: Rectangle {
        property string name: ""
        property string label: ""
        color: window.activeBottom === name && window.bottomVisible ? "#1c2128" : "transparent"
        radius: 4
        implicitHeight: 22
        implicitWidth: label.length * 8 + 24
        Text {
            anchors.centerIn: parent
            text: parent.label
            color: window.activeBottom === name && window.bottomVisible ? "#e8edf2" : "#6e7681"
            font.pixelSize: 10
            font.bold: true
            font.letterSpacing: 1
        }
        MouseArea {
            anchors.fill: parent
            onClicked: window.setBottom(name)
        }
    }

    component EmptyState: Rectangle {
        color: "#0d1117"
        Column {
            anchors.centerIn: parent
            spacing: 14
            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: window.currentWorkspace.length > 0 ? "Select a file from the explorer" : "Open a workspace folder to begin"
                color: "#8b949e"
                font.pixelSize: 18
                font.bold: true
            }
            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: window.currentWorkspace.length > 0 ? "Ctrl+P to open the command palette" : "Use Open Folder in the title bar"
                color: "#484f58"
                font.pixelSize: 13
            }
        }
    }

    // ------------------------------------------------------------------------
    // Application state shared with all panels
    // ------------------------------------------------------------------------
    property var tabs: []
    property string activeTab: ""
    property string activeView: "explorer"      // explorer | ai | settings
    property string activeBottom: "terminal"    // terminal | problems | output | browser | preview
    property bool bottomVisible: true
    property bool paletteVisible: false
    property bool settingsVisible: false
    property bool diffVisible: false
    property string diffTarget: ""
    property string statusLine: "1"
    property string statusColumn: "1"
    property string statusMessage: "Ready"
    property string statusBranch: "no-repo"
    property bool dirty: false
    property int workspaceRoot: 0
    property string currentWorkspace: ""

    // ------------------------------------------------------------------------
    // Shared helpers callable from every component
    // ------------------------------------------------------------------------
    function openFile(path) {
        if (!path || path.length === 0) {
            return
        }
        if (!XakFsEngine.exists(path)) {
            statusMessage = "File not found: " + path
            return
        }
        var idx = tabs.indexOf(path)
        if (idx < 0) {
            tabs = tabs.concat([path])
            activeTab = path
        } else {
            tabs = tabs.slice()
            activeTab = path
        }
        XakEditorEngine.open(path)
        dirty = XakEditorEngine.isDirty()
        diffVisible = false
        statusMessage = "Opened " + XakFsEngine.fileName(path)
    }

    function closeTab(path) {
        var idx = tabs.indexOf(path)
        if (idx < 0) {
            return
        }
        var copy = tabs.slice()
        copy.splice(idx, 1)
        tabs = copy
        if (activeTab === path) {
            if (tabs.length > 0) {
                var next = tabs[Math.max(0, idx - 1)]
                activeTab = next
                XakEditorEngine.open(next)
            } else {
                activeTab = ""
                XakEditorEngine.close()
            }
        }
    }

    function closeAllTabs() {
        tabs = []
        activeTab = ""
        XakEditorEngine.close()
    }

    function selectTab(path) {
        if (tabs.indexOf(path) < 0) {
            return
        }
        activeTab = path
        XakEditorEngine.open(path)
        dirty = XakEditorEngine.isDirty()
        diffVisible = false
    }

    function setView(view) {
        activeView = view
        if (view === "settings") {
            settingsVisible = true
        }
    }

    function setBottom(name) {
        activeBottom = name
        bottomVisible = true
    }

    function toggleBottom() {
        bottomVisible = !bottomVisible
    }

    function saveActive() {
        if (activeTab.length > 0 && dirty) {
            XakEditorEngine.save()
            dirty = false
            statusMessage = "Saved " + XakFsEngine.fileName(activeTab)
        }
    }

    function showDiffFor(path) {
        diffVisible = true
        diffTarget = path
        activeView = "explorer"
        diffViewer.refresh()
    }

    function hideDiff() {
        diffVisible = false
        diffTarget = ""
    }

    function applyDiffHunk(oldStart, oldCount, newStart, newCount, hunkText, accept) {
        if (!diffTarget) {
            return
        }
        var current = XakEditorEngine.content
        var lines = current.split("\n")
        var result = []
        var prefixLines = lines.slice(0, oldStart - 1)
        result = result.concat(prefixLines)
        if (accept) {
            var incoming = hunkText.split("\n")
            for (var i = 0; i < incoming.length; ++i) {
                result.push(incoming[i])
            }
        }
        var tail = lines.slice(oldStart - 1 + oldCount)
        result = result.concat(tail)
        XakEditorEngine.setContent(result.join("\n"))
        dirty = XakEditorEngine.isDirty()
        statusMessage = accept ? ("Applied hunk to " + XakFsEngine.fileName(diffTarget))
                               : ("Rejected hunk in " + XakFsEngine.fileName(diffTarget))
    }

    function openFolderViaDialog() {
        folderDialog.visible = true
    }

    function setWorkspace(path) {
        currentWorkspace = path
        XakFsEngine.rootPath = path
        XakGitEngine.repoPath = path
        XakSettingsEngine.setLastWorkspace(path)
        XakcodeEngine.initialize(path)
        statusMessage = "Workspace: " + path
        tabs = []
        activeTab = ""
        statusBranch = XakGitEngine.isRepo() ? XakGitEngine.currentBranch() : "no-repo"
        XakWorkspaceModel.rootPath = path
        if (leftLoader.item && leftLoader.item.rebuild) {
            leftLoader.item.rebuild()
        }
    }

    // ------------------------------------------------------------------------
    // Crash recovery. The open-tab set is written to QSettings on every
    // change and read back on launch. A clean exit clears it so the next
    // launch starts empty instead of restoring stale tabs.
    // ------------------------------------------------------------------------
    function persistSession() {
        XakcodeEngine.saveSessionState(tabs, activeTab, activeBottom, activeView)
    }

    function restoreSession() {
        if (!XakcodeEngine.hasRecoverableSession()) {
            return false
        }
        var state = XakcodeEngine.restoreSessionState()
        var list = state.tabs
        var restored = []
        for (var i = 0; i < list.length; ++i) {
            if (XakFsEngine.exists(list[i])) {
                restored.push(list[i])
            }
        }
        if (restored.length === 0) {
            return false
        }
        tabs = restored
        if (restored.indexOf(state.activeTab) >= 0) {
            activeTab = state.activeTab
        } else {
            activeTab = restored[0]
        }
        XakEditorEngine.open(activeTab)
        if (state.bottom && state.bottom.length > 0) {
            activeBottom = state.bottom
        }
        if (state.view === "ai" || state.view === "explorer") {
            activeView = state.view
        }
        statusMessage = "Session restored: " + restored.length + " tab(s)"
        return true
    }

    onTabsChanged: persistSession()
    onActiveTabChanged: persistSession()

    FolderDialog {
        id: folderDialog
        title: "Open Workspace Folder"
        onAccepted: {
            var url = folderDialog.folder.toString()
            var path = decodeURIComponent(url.replace(/^(file:\/{2})/, ""))
            if (Qt.platform.os === "windows") {
                path = path.replace(/^\//, "")
            }
            setWorkspace(path)
        }
    }

    Component.onCompleted: {
        var last = XakSettingsEngine.lastWorkspace
        if (last && XakFsEngine.exists(last)) {
            currentWorkspace = last
            XakFsEngine.rootPath = last
            XakGitEngine.repoPath = last
            XakcodeEngine.initialize(last)
            XakWorkspaceModel.rootPath = last
            statusBranch = XakGitEngine.isRepo() ? XakGitEngine.currentBranch() : "no-repo"
            statusMessage = "Workspace restored: " + last
            restoreSession()
        }
    }

    // A clean shutdown voids the recovery snapshot. If the process dies
    // abruptly this handler never runs, which is exactly when the snapshot
    // must survive for the next launch.
    onClosing: XakcodeEngine.clearSessionState()

    // ------------------------------------------------------------------------
    // Background
    // ------------------------------------------------------------------------
    Rectangle {
        anchors.fill: parent
        color: "#0d1117"
    }

    // ------------------------------------------------------------------------
    // Title bar
    // ------------------------------------------------------------------------
    Rectangle {
        id: titleBar
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        height: 36
        color: "#161b22"
        border.color: "#21262d"
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 14
            anchors.rightMargin: 14
            spacing: 10
            Text {
                text: "XAKCODE"
                color: "#3b82f6"
                font.pixelSize: 13
                font.bold: true
                font.letterSpacing: 2
            }
            Rectangle { width: 1; height: 18; color: "#2d333b" }
            Text {
                text: window.currentWorkspace.length > 0 ? window.currentWorkspace : "No workspace open"
                color: "#8b949e"
                font.pixelSize: 12
                elide: Text.ElideMiddle
                Layout.fillWidth: true
            }
            Button {
                text: "Recent"
                enabled: XakcodeEngine.recentWorkspaces.length > 0
                onClicked: recentMenu.open()
                background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                contentItem: Text { text: parent.text; color: parent.enabled ? "#c9d1d9" : "#484f58"; font.pixelSize: 12 }
                Menu {
                    id: recentMenu
                    width: 360
                    Repeater {
                        model: XakcodeEngine.recentWorkspaces
                        delegate: MenuItem {
                            text: modelData.name + "    " + modelData.path
                            enabled: modelData.valid
                            onTriggered: window.setWorkspace(modelData.path)
                        }
                    }
                    MenuSeparator {}
                    MenuItem {
                        text: "Clear Recent Workspaces"
                        onTriggered: XakcodeEngine.clearRecentWorkspaces()
                    }
                }
            }
            Button {
                text: "Open Folder"
                onClicked: window.openFolderViaDialog()
                background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12 }
            }
            Button {
                text: "Command Palette"
                onClicked: window.paletteVisible = !window.paletteVisible
                background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12 }
            }
            Button {
                text: "Settings"
                onClicked: window.settingsVisible = !window.settingsVisible
                background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12 }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Activity bar
    // ------------------------------------------------------------------------
    Rectangle {
        id: activityBar
        anchors.top: titleBar.bottom
        anchors.left: parent.left
        anchors.bottom: statusBar.top
        width: 48
        color: "#161b22"
        border.color: "#21262d"
        Column {
            anchors.fill: parent
            spacing: 2
            ActivityButton {
                width: parent.width
                height: 46
                text: "EX"
                tooltip: "Explorer"
                active: window.activeView === "explorer"
                onClicked: window.setView("explorer")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "AI"
                tooltip: "AI Chat"
                active: window.activeView === "ai"
                onClicked: window.setView("ai")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "GE"
                tooltip: "Settings"
                active: window.settingsVisible
                onClicked: window.settingsVisible = !window.settingsVisible
            }
            Item { width: 1; height: 10 }
            Rectangle { width: 24; height: 1; color: "#2d333b"; anchors.horizontalCenter: parent.horizontalCenter }
            Item { width: 1; height: 10 }
            ActivityButton {
                width: parent.width
                height: 46
                text: "TM"
                tooltip: "Terminal"
                active: window.activeBottom === "terminal" && window.bottomVisible
                onClicked: window.setBottom("terminal")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "PR"
                tooltip: "Problems"
                active: window.activeBottom === "problems" && window.bottomVisible
                onClicked: window.setBottom("problems")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "OP"
                tooltip: "Output"
                active: window.activeBottom === "output" && window.bottomVisible
                onClicked: window.setBottom("output")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "BR"
                tooltip: "Browser"
                active: window.activeBottom === "browser" && window.bottomVisible
                onClicked: window.setBottom("browser")
            }
            ActivityButton {
                width: parent.width
                height: 46
                text: "PV"
                tooltip: "Preview"
                active: window.activeBottom === "preview" && window.bottomVisible
                onClicked: window.setBottom("preview")
            }
        }
    }

    // ------------------------------------------------------------------------
    // Content row: left view + center editor + bottom dock
    // ------------------------------------------------------------------------
    Item {
        anchors.top: titleBar.bottom
        anchors.left: activityBar.right
        anchors.right: parent.right
        anchors.bottom: statusBar.top
        RowLayout {
            anchors.fill: parent
            spacing: 0
            // Left panel
            Rectangle {
                Layout.preferredWidth: 300
                Layout.fillHeight: true
                color: "#11151a"
                border.color: "#21262d"
                clip: true
                Loader {
                    id: leftLoader
                    anchors.fill: parent
                    sourceComponent: window.activeView === "ai" ? chatPanelComponent : fileTreeComponent
                }
            }
            // Center column
            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0
                TabBar {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 36
                    windowRef: window
                }
                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    CodeEditor {
                        id: codeEditor
                        anchors.fill: parent
                        visible: window.activeTab.length > 0
                        windowRef: window
                    }
                    EmptyState {
                        anchors.fill: parent
                        visible: window.activeTab.length === 0
                    }
                    DiffViewer {
                        id: diffViewer
                        anchors.fill: parent
                        visible: window.diffVisible
                        windowRef: window
                    }
                }
                // Bottom dock
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: window.bottomVisible ? 240 : 26
                    color: "#11151a"
                    border.color: "#21262d"
                    ColumnLayout {
                        anchors.fill: parent
                        spacing: 0
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 26
                            color: "#161b22"
                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 8
                                anchors.rightMargin: 8
                                spacing: 4
                                BottomTab { name: "terminal"; label: "TERMINAL" }
                                BottomTab { name: "problems"; label: "PROBLEMS" }
                                BottomTab { name: "output"; label: "OUTPUT" }
                                BottomTab { name: "browser"; label: "BROWSER" }
                                BottomTab { name: "preview"; label: "PREVIEW" }
                                Item { Layout.fillWidth: true }
                                Text {
                                    text: window.activeBottom.toUpperCase()
                                    color: "#484f58"
                                    font.pixelSize: 10
                                    font.letterSpacing: 1
                                }
                            }
                        }
                        Loader {
                            id: bottomLoader
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            sourceComponent: {
                                switch (window.activeBottom) {
                                case "problems": return problemsPanelComponent
                                case "output": return outputPanelComponent
                                case "browser": return browserPanelComponent
                                case "preview": return previewPanelComponent
                                default: return terminalPanelComponent
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Status bar
    // ------------------------------------------------------------------------
    Rectangle {
        id: statusBar
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        height: 26
        color: "#3b82f6"
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 12
            anchors.rightMargin: 12
            spacing: 14
            Text { text: statusBranch; color: "#ffffff"; font.pixelSize: 11; font.bold: true }
            Text { text: statusMessage; color: "#e6f0ff"; font.pixelSize: 11; elide: Text.ElideRight; Layout.fillWidth: true }
            Rectangle { width: 1; height: 14; color: "#80ffffff" }
            Text { text: "Ln " + statusLine + ", Col " + statusColumn; color: "#ffffff"; font.pixelSize: 11 }
            Rectangle { width: 1; height: 14; color: "#80ffffff" }
            Text { text: "Spaces: " + XakSettingsEngine.tabSize; color: "#ffffff"; font.pixelSize: 11 }
            Rectangle { width: 1; height: 14; color: "#80ffffff" }
            Text { text: XakAiEngine.modeName(XakAiEngine.activeMode); color: "#ffffff"; font.pixelSize: 11; font.bold: true }
            Rectangle { width: 1; height: 14; color: "#80ffffff" }
            Text { text: XakMcpEngine.connectedCount + " MCP"; color: "#ffffff"; font.pixelSize: 11 }
        }
    }

    // ------------------------------------------------------------------------
    // Overlays
    // ------------------------------------------------------------------------
    CommandPalette {
        visible: window.paletteVisible
        anchors.fill: parent
        windowRef: window
    }

    SettingsPanel {
        visible: window.settingsVisible
        anchors.fill: parent
        windowRef: window
    }

    // ------------------------------------------------------------------------
    // Keyboard shortcuts
    // ------------------------------------------------------------------------
    Shortcut {
        sequence: "Ctrl+P"
        onActivated: window.paletteVisible = !window.paletteVisible
    }
    Shortcut {
        sequence: "Ctrl+S"
        onActivated: window.saveActive()
    }
    Shortcut {
        sequence: "Ctrl+W"
        onActivated: if (window.activeTab.length > 0) window.closeTab(window.activeTab)
    }
    Shortcut {
        sequence: "Ctrl+`"
        onActivated: window.setBottom("terminal")
    }
    Shortcut {
        sequence: "Ctrl+,"
        onActivated: window.settingsVisible = !window.settingsVisible
    }
    Shortcut {
        sequence: "Ctrl+K"
        onActivated: window.toggleBottom()
    }
    Shortcut {
        sequence: "Ctrl+Shift+S"
        onActivated: window.saveActive()
    }
    Shortcut {
        sequence: "F5"
        onActivated: window.runPreview()
    }

    function runPreview() {
        window.setBottom("preview")
        if (bottomLoader.item && bottomLoader.item.refresh) {
            bottomLoader.item.refresh()
        }
    }

    function gotoLine(line) {
        if (codeEditor && codeEditor.gotoLine) {
            codeEditor.gotoLine(line)
        }
    }

    function showOutputChannel(name) {
        setBottom("output")
        if (bottomLoader.item && typeof bottomLoader.item.channelFilter !== "undefined") {
            bottomLoader.item.channelFilter = name
        }
    }

    // ------------------------------------------------------------------------
    // Component registrations
    // ------------------------------------------------------------------------
    Component {
        id: fileTreeComponent
        FileTree { windowRef: window }
    }
    Component {
        id: chatPanelComponent
        ChatPanel { windowRef: window }
    }
    Component {
        id: settingsPanelComponent
        SettingsPanel { windowRef: window }
    }
    Component {
        id: terminalPanelComponent
        TerminalPanel { windowRef: window }
    }
    Component {
        id: problemsPanelComponent
        ProblemsPanel { windowRef: window }
    }
    Component {
        id: outputPanelComponent
        OutputPanel { windowRef: window }
    }
    Component {
        id: browserPanelComponent
        BrowserPanel { windowRef: window }
    }
    Component {
        id: previewPanelComponent
        PreviewPanel { windowRef: window }
    }
}