import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Full-window settings overlay. Every control writes through
// XakSettingsEngine, which persists to QSettings (org Xakteir,
// application Xakcode) and notifies all live panels.
Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property int section: 0
    property string apiKeyDraft: ""
    property string configDraft: ""
    property string statusNote: ""

    readonly property var sections: [
        { id: "appearance", title: "Appearance", hint: "Theme and colour scheme" },
        { id: "editor", title: "Editor", hint: "Type, spacing and rendering" },
        { id: "ai", title: "AI", hint: "Model, credentials and agent limits" },
        { id: "network", title: "Network", hint: "Allowed hosts for proxied traffic" },
        { id: "workspace", title: "Workspace", hint: "Project identity and entry point" },
        { id: "sessions", title: "Sessions", hint: "Chat persistence and storage" },
        { id: "shortcuts", title: "Shortcuts", hint: "Keyboard bindings" },
        { id: "about", title: "About", hint: "Version and boundaries" }
    ]

    readonly property var shortcuts: [
        { keys: "Ctrl+P", action: "Command palette" },
        { keys: "Ctrl+S", action: "Save active file" },
        { keys: "Ctrl+Shift+S", action: "Save active file (alternate)" },
        { keys: "Ctrl+W", action: "Close active tab" },
        { keys: "Ctrl+`", action: "Focus terminal" },
        { keys: "Ctrl+K", action: "Toggle bottom dock" },
        { keys: "Ctrl+,", action: "Toggle settings" },
        { keys: "Ctrl+F", action: "Find in editor" },
        { keys: "Ctrl+/", action: "Toggle comment" },
        { keys: "Ctrl+Shift+D", action: "Duplicate line" },
        { keys: "Ctrl+Shift+K", action: "Delete line" },
        { keys: "Ctrl+Shift+A", action: "Run AI agent" },
        { keys: "F3", action: "Find next" },
        { keys: "Shift+F3", action: "Find previous" },
        { keys: "F5", action: "Refresh preview" }
    ]

    function close() {
        if (windowRef) {
            windowRef.settingsVisible = false
        }
    }

    function applyApiKey() {
        var trimmed = apiKeyDraft.trim()
        if (trimmed.length === 0) {
            statusNote = "Enter a key before saving."
            return
        }
        XakSettingsEngine.setAiApiKey(trimmed)
        apiKeyDraft = ""
        statusNote = XakSettingsEngine.hasAiApiKey() ? "API key stored." : "Key was not stored."
    }

    function clearApiKey() {
        XakSettingsEngine.setAiApiKey("")
        statusNote = "API key cleared."
    }

    function doExport() {
        configDraft = XakSettingsEngine.exportConfig()
        statusNote = "Settings exported into the box below."
    }

    function doImport() {
        if (configDraft.trim().length === 0) {
            statusNote = "Paste a configuration JSON document first."
            return
        }
        XakSettingsEngine.importConfig(configDraft)
        statusNote = "Configuration imported."
    }

    function doResetAll() {
        XakSettingsEngine.resetAll()
        statusNote = "All settings reset to defaults."
    }

    function swatch(themeId) {
        return XakSettingsEngine.theme(themeId)
    }

    MouseArea {
        anchors.fill: parent
        onClicked: {} // swallow clicks so the overlay does not fall through
    }

    Rectangle {
        id: card
        anchors.centerIn: parent
        width: Math.min(parent.width - 80, 1040)
        height: Math.min(parent.height - 60, 720)
        color: "#11151a"
        radius: 8
        border.color: "#2d333b"

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 14
            spacing: 10

            // Header
            RowLayout {
                Layout.fillWidth: true
                spacing: 10
                Text {
                    text: "SETTINGS"
                    color: "#3b82f6"
                    font.pixelSize: 13
                    font.bold: true
                    font.letterSpacing: 2
                }
                Rectangle { width: 1; height: 16; color: "#2d333b" }
                Text {
                    text: root.statusNote
                    color: "#39d353"
                    font.pixelSize: 11
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }
                Button {
                    text: "Close"
                    onClicked: root.close()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: "#21262d" }

            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 12

                // Section navigation
                Rectangle {
                    Layout.preferredWidth: 210
                    Layout.fillHeight: true
                    color: "#0d1117"
                    radius: 6
                    border.color: "#21262d"

                    ListView {
                        id: navList
                        anchors.fill: parent
                        anchors.margins: 6
                        clip: true
                        model: root.sections
                        currentIndex: root.section
                        spacing: 2
                        delegate: Rectangle {
                            width: navList.width
                            height: 44
                            radius: 5
                            color: index === root.section ? "#1f2933" : (navMouse.containsMouse ? "#1c2128" : "transparent")
                            border.color: index === root.section ? "#3b82f6" : "transparent"

                            Column {
                                anchors.left: parent.left
                                anchors.leftMargin: 10
                                anchors.verticalCenter: parent.verticalCenter
                                spacing: 1
                                Text {
                                    text: modelData.title
                                    color: index === root.section ? "#e8edf2" : "#c9d1d9"
                                    font.pixelSize: 12
                                    font.bold: index === root.section
                                }
                                Text {
                                    text: modelData.hint
                                    color: "#6e7681"
                                    font.pixelSize: 10
                                }
                            }

                            MouseArea {
                                id: navMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: root.section = index
                            }
                        }
                    }
                }

                // Section content
                Rectangle {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    color: "#0d1117"
                    radius: 6
                    border.color: "#21262d"
                    clip: true

                    ScrollView {
                        anchors.fill: parent
                        anchors.margins: 12
                        clip: true

                        Column {
                            width: parent.width - 8
                            spacing: 12

                            // ---------------- Appearance ----------------
                            Column {
                                width: parent.width
                                spacing: 8
                                visible: root.section === 0
                                Text {
                                    text: "Theme"
                                    color: "#8b949e"
                                    font.pixelSize: 11
                                    font.bold: true
                                    font.letterSpacing: 1
                                }
                                Repeater {
                                    model: XakSettingsEngine.themes()
                                    delegate: Rectangle {
                                        width: parent.width
                                        height: 46
                                        radius: 5
                                        color: modelData === XakSettingsEngine.themeId ? "#1f2933" : (themeMouse.containsMouse ? "#1c2128" : "transparent")
                                        border.color: modelData === XakSettingsEngine.themeId ? "#3b82f6" : "#21262d"
                                        property var themeData: XakSettingsEngine.theme(modelData)
                                        Row {
                                            anchors.left: parent.left
                                            anchors.leftMargin: 10
                                            anchors.verticalCenter: parent.verticalCenter
                                            spacing: 10
                                            Row {
                                                spacing: 3
                                                anchors.verticalCenter: parent.verticalCenter
                                                Repeater {
                                                    model: ["background", "foreground", "accent", "syntaxKeyword", "syntaxString"]
                                                    delegate: Rectangle {
                                                        width: 16
                                                        height: 16
                                                        radius: 3
                                                        color: parent.parent.parent.themeData[modelData]
                                                        border.color: "#2d333b"
                                                    }
                                                }
                                            }
                                            Column {
                                                anchors.verticalCenter: parent.verticalCenter
                                                Text {
                                                    text: parent.parent.parent.themeData.name
                                                    color: "#e8edf2"
                                                    font.pixelSize: 12
                                                }
                                                Text {
                                                    text: modelData
                                                    color: "#6e7681"
                                                    font.pixelSize: 10
                                                    font.family: "monospace"
                                                }
                                            }
                                        }
                                        MouseArea {
                                            id: themeMouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            onClicked: {
                                                XakSettingsEngine.themeId = modelData
                                                root.statusNote = "Theme set to " + modelData
                                            }
                                        }
                                    }
                                }
                            }

                            // ---------------- Editor ----------------
                            Column {
                                width: parent.width
                                spacing: 12
                                visible: root.section === 1
                                Text { text: "EDITOR"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }

                                Row {
                                    width: parent.width
                                    spacing: 12
                                    Text { text: "Font size"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    Slider {
                                        id: fontSlider
                                        width: parent.width - 240
                                        from: 9
                                        to: 28
                                        stepSize: 1
                                        value: XakSettingsEngine.fontSize
                                        onMoved: XakSettingsEngine.fontSize = Math.round(value)
                                    }
                                    Text { text: XakSettingsEngine.fontSize + " px"; color: "#6e7681"; font.pixelSize: 11; anchors.verticalCenter: parent.verticalCenter }
                                }

                                Row {
                                    width: parent.width
                                    spacing: 12
                                    Text { text: "Tab size"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    Slider {
                                        width: parent.width - 240
                                        from: 2
                                        to: 8
                                        stepSize: 1
                                        value: XakSettingsEngine.tabSize
                                        onMoved: XakSettingsEngine.tabSize = Math.round(value)
                                    }
                                    Text { text: XakSettingsEngine.tabSize + " spaces"; color: "#6e7681"; font.pixelSize: 11; anchors.verticalCenter: parent.verticalCenter }
                                }

                                Switch {
                                    text: "Wrap long lines"
                                    checked: XakSettingsEngine.wrapLines
                                    onToggled: XakSettingsEngine.wrapLines = checked
                                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; leftPadding: parent.indicator.width + 8; anchors.verticalCenter: parent.verticalCenter }
                                }
                                Switch {
                                    text: "Show minimap"
                                    checked: XakSettingsEngine.showMinimap
                                    onToggled: XakSettingsEngine.showMinimap = checked
                                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; leftPadding: parent.indicator.width + 8; anchors.verticalCenter: parent.verticalCenter }
                                }
                                Switch {
                                    text: "Show line numbers"
                                    checked: XakSettingsEngine.showLineNumbers
                                    onToggled: XakSettingsEngine.showLineNumbers = checked
                                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; leftPadding: parent.indicator.width + 8; anchors.verticalCenter: parent.verticalCenter }
                                }
                            }

                            // ---------------- AI ----------------
                            Column {
                                width: parent.width
                                spacing: 12
                                visible: root.section === 2
                                Text { text: "AI"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    Text { text: "Model"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    TextField {
                                        id: modelField
                                        width: parent.width - 170
                                        text: XakSettingsEngine.defaultAiModel
                                        color: "#c9d1d9"
                                        font.pixelSize: 12
                                        background: Rectangle { color: "#161b22"; radius: 4; border.color: modelField.activeFocus ? "#3b82f6" : "#30363d" }
                                        onEditingFinished: {
                                            XakSettingsEngine.defaultAiModel = text
                                            root.statusNote = "Default model set to " + text
                                        }
                                    }
                                }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    Text { text: "Max agent steps"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    Slider {
                                        width: parent.width - 240
                                        from: 1
                                        to: 40
                                        stepSize: 1
                                        value: XakSettingsEngine.maxAiSteps
                                        onMoved: XakSettingsEngine.maxAiSteps = Math.round(value)
                                    }
                                    Text { text: XakSettingsEngine.maxAiSteps + " steps"; color: "#6e7681"; font.pixelSize: 11; anchors.verticalCenter: parent.verticalCenter }
                                }

                                Text {
                                    text: XakSettingsEngine.hasAiApiKey() ? "A Gemini API key is configured." : "No API key configured. AI replies will fail until one is set."
                                    color: XakSettingsEngine.hasAiApiKey() ? "#39d353" : "#f85149"
                                    font.pixelSize: 11
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    TextField {
                                        id: keyField
                                        width: parent.width - 230
                                        echoMode: TextInput.Password
                                        placeholderText: "Paste Gemini API key"
                                        placeholderTextColor: "#484f58"
                                        color: "#c9d1d9"
                                        font.pixelSize: 12
                                        onTextChanged: root.apiKeyDraft = text
                                        background: Rectangle { color: "#161b22"; radius: 4; border.color: keyField.activeFocus ? "#3b82f6" : "#30363d" }
                                    }
                                    Button {
                                        text: "Save Key"
                                        onClicked: root.applyApiKey()
                                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                                    }
                                    Button {
                                        text: "Clear"
                                        onClicked: root.clearApiKey()
                                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                                    }
                                }
                            }

                            // ---------------- Network ----------------
                            Column {
                                width: parent.width
                                spacing: 8
                                visible: root.section === 3
                                Text { text: "NETWORK"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }
                                Text {
                                    text: "These hosts are the allow-list consulted before any browser, preview or MCP HTTP traffic leaves the machine."
                                    color: "#6e7681"
                                    font.pixelSize: 11
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                }
                                Repeater {
                                    model: XakSettingsEngine.netAllowList
                                    delegate: Rectangle {
                                        width: parent.width
                                        height: 26
                                        color: "#161b22"
                                        radius: 4
                                        Text {
                                            anchors.left: parent.left
                                            anchors.leftMargin: 10
                                            anchors.verticalCenter: parent.verticalCenter
                                            text: modelData
                                            color: "#c9d1d9"
                                            font.pixelSize: 11
                                            font.family: "monospace"
                                        }
                                    }
                                }
                                Text {
                                    text: XakSettingsEngine.netAllowList.length + " host(s) allowed"
                                    color: "#484f58"
                                    font.pixelSize: 10
                                }
                            }

                            // ---------------- Workspace ----------------
                            Column {
                                width: parent.width
                                spacing: 12
                                visible: root.section === 4
                                Text { text: "WORKSPACE"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    Text { text: "Project name"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    TextField {
                                        id: projectField
                                        width: parent.width - 170
                                        text: XakSettingsEngine.projectName
                                        color: "#c9d1d9"
                                        font.pixelSize: 12
                                        background: Rectangle { color: "#161b22"; radius: 4; border.color: projectField.activeFocus ? "#3b82f6" : "#30363d" }
                                        onEditingFinished: XakSettingsEngine.projectName = text
                                    }
                                }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    Text { text: "Preview entry"; color: "#c9d1d9"; font.pixelSize: 12; width: 150; anchors.verticalCenter: parent.verticalCenter }
                                    TextField {
                                        id: entryField
                                        width: parent.width - 170
                                        text: XakSettingsEngine.entryPoint
                                        placeholderText: "index.html"
                                        placeholderTextColor: "#484f58"
                                        color: "#c9d1d9"
                                        font.pixelSize: 12
                                        background: Rectangle { color: "#161b22"; radius: 4; border.color: entryField.activeFocus ? "#3b82f6" : "#30363d" }
                                        onEditingFinished: XakSettingsEngine.entryPoint = text
                                    }
                                }

                                Text {
                                    text: "Last workspace: " + (XakSettingsEngine.lastWorkspace.length > 0 ? XakSettingsEngine.lastWorkspace : "(none)")
                                    color: "#6e7681"
                                    font.pixelSize: 11
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                }

                                Button {
                                    text: "Open Folder Picker"
                                    onClicked: {
                                        if (root.windowRef) {
                                            root.windowRef.openFolderViaDialog()
                                        }
                                    }
                                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                                }
                            }

                            // ---------------- Sessions ----------------
                            Column {
                                width: parent.width
                                spacing: 10
                                visible: root.section === 5
                                Text { text: "SESSIONS"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }
                                Switch {
                                    text: "Persist chat sessions between launches"
                                    checked: XakSettingsEngine.persistSessions
                                    onToggled: XakSettingsEngine.persistSessions = checked
                                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; leftPadding: parent.indicator.width + 8; anchors.verticalCenter: parent.verticalCenter }
                                }
                                Text {
                                    text: "Chat sessions: " + XakAiEngine.sessions.length
                                          + "   |   MCP servers connected: " + XakMcpEngine.connectedCount
                                          + "   |   Open tabs: " + (root.windowRef ? root.windowRef.tabs.length : 0)
                                    color: "#6e7681"
                                    font.pixelSize: 11
                                }
                            }

                            // ---------------- Shortcuts ----------------
                            Column {
                                width: parent.width
                                spacing: 4
                                visible: root.section === 6
                                Text { text: "KEYBOARD SHORTCUTS"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }
                                Repeater {
                                    model: root.shortcuts
                                    delegate: Rectangle {
                                        width: parent.width
                                        height: 26
                                        color: index % 2 === 0 ? "#11151a" : "transparent"
                                        radius: 3
                                        Row {
                                            anchors.left: parent.left
                                            anchors.leftMargin: 8
                                            anchors.verticalCenter: parent.verticalCenter
                                            spacing: 16
                                            Text {
                                                text: modelData.keys
                                                color: "#7ee787"
                                                font.pixelSize: 11
                                                font.family: "monospace"
                                                width: 140
                                            }
                                            Text {
                                                text: modelData.action
                                                color: "#c9d1d9"
                                                font.pixelSize: 11
                                            }
                                        }
                                    }
                                }
                            }

                            // ---------------- About ----------------
                            Column {
                                width: parent.width
                                spacing: 10
                                visible: root.section === 7
                                Text { text: "ABOUT"; color: "#8b949e"; font.pixelSize: 11; font.bold: true; font.letterSpacing: 1 }
                                Text { text: "Xakcode IDE (native)"; color: "#e8edf2"; font.pixelSize: 14; font.bold: true }
                                Text {
                                    text: "Version " + XakcodeEngine.versionString()
                                    color: "#6e7681"
                                    font.pixelSize: 11
                                }
                                Text {
                                    text: "C++ engines back every panel: a real QProcess terminal, real git in the workspace, a real JSON-RPC MCP client over stdio and HTTP, live Gemini streaming, and a real file editor. The preview and browser panels embed Chromium through QtWebEngineQuick."
                                    color: "#8b949e"
                                    font.pixelSize: 11
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                }
                                Text {
                                    text: "Runtime: initialized=" + XakcodeEngine.runtimeInfo["initialized"]
                                          + " / threads " + XakcodeEngine.runtimeInfo["threadCount"]
                                          + " / uptime " + Math.round(XakcodeEngine.runtimeInfo["uptimeMs"] / 1000) + "s"
                                    color: "#6e7681"
                                    font.pixelSize: 11
                                }

                                Rectangle { width: parent.width; height: 1; color: "#21262d" }

                                Row {
                                    width: parent.width
                                    spacing: 8
                                    Button {
                                        text: "Export Settings"
                                        onClicked: root.doExport()
                                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                                    }
                                    Button {
                                        text: "Import Settings"
                                        onClicked: root.doImport()
                                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                                    }
                                    Button {
                                        text: "Reset All"
                                        onClicked: root.doResetAll()
                                        background: Rectangle { color: parent.hovered ? "#7a2323" : "#5c1a1a"; radius: 4 }
                                        contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                                    }
                                }

                                TextArea {
                                    id: configArea
                                    width: parent.width
                                    height: 140
                                    text: root.configDraft
                                    color: "#c9d1d9"
                                    font.pixelSize: 10
                                    font.family: "monospace"
                                    wrapMode: TextEdit.WrapAnywhere
                                    onTextChanged: root.configDraft = text
                                    background: Rectangle { color: "#161b22"; radius: 4; border.color: "#30363d" }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Shortcut {
        sequence: "Escape"
        onActivated: root.close()
    }
}
