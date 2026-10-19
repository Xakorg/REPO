import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#11151a"

    property var windowRef: null
    property string draft: ""
    property string streamingText: ""
    property string renameTarget: ""
    property string renameValue: ""
    property bool showArchived: false
    property var liveMessages: []

    function sessionId() {
        return XakAiEngine.activeSessionId
    }

    function sessions() {
        var all = XakAiEngine.sessions
        var out = []
        for (var i = 0; i < all.length; ++i) {
            if (root.showArchived || !all[i].archived) {
                out.push(all[i])
            }
        }
        return out
    }

    function refreshMessages() {
        liveMessages = XakAiEngine.messages(root.sessionId())
        chatView.positionViewAtEnd()
    }

    function messageColor(role) {
        if (role === "user") return "#3b82f6"
        if (role === "assistant") return "#39d353"
        if (role === "system") return "#8b949e"
        return "#8b949e"
    }

    function roleLabel(role) {
        if (role === "user") return "YOU"
        if (role === "assistant") return "XAK"
        if (role === "system") return "SYSTEM"
        return role.toUpperCase()
    }

    function send() {
        var text = draft.trim()
        if (text.length === 0) {
            return
        }
        var sid = root.sessionId()
        if (sid.length === 0) {
            sid = XakAiEngine.newSession(XakAiEngine.activeMode)
        }
        XakAiEngine.sendMessage(sid, text)
        draft = ""
        if (windowRef) {
            windowRef.statusMessage = "Message sent to AI"
        }
    }

    function runAgent() {
        var text = draft.trim()
        if (text.length === 0) {
            return
        }
        var sid = root.sessionId()
        if (sid.length === 0) {
            sid = XakAiEngine.newSession(2)
        }
        XakAiEngine.activeMode = 2
        XakAiEngine.runAgent(sid, text)
        draft = ""
    }

    function stopAll() {
        XakAiEngine.stopStreaming()
        XakAiEngine.stopAgent()
    }

    function newChat() {
        XakAiEngine.newSession(XakAiEngine.activeMode)
        refreshMessages()
    }

    function renameSession(session) {
        renameTarget = session.id
        renameValue = session.title
        renameDialog.open()
    }

    function commitRename() {
        if (renameTarget.length > 0 && renameValue.trim().length > 0) {
            XakAiEngine.renameSession(renameTarget, renameValue.trim())
        }
        renameTarget = ""
    }

    function deleteSession(session) {
        XakAiEngine.deleteSession(session.id)
        refreshMessages()
    }

    function modeName(session) {
        return XakAiEngine.modeName(session.mode)
    }

    function formatTime(ts) {
        var d = new Date(ts)
        function pad(n) { return n < 10 ? "0" + n : String(n) }
        return pad(d.getHours()) + ":" + pad(d.getMinutes())
    }

    Connections {
        target: XakAiEngine
        function onActiveSessionIdChanged() { root.refreshMessages() }
        function onSessionsChanged() { root.liveMessages = root.liveMessages.slice() }
        function onMessageReceived(sessionId, msg) {
            if (sessionId === root.sessionId()) {
                root.refreshMessages()
            }
        }
        function onStreamingDelta(sessionId, delta) {
            if (sessionId === root.sessionId()) {
                root.streamingText += delta
                chatView.positionViewAtEnd()
            }
        }
        function onStreamingComplete(sessionId) {
            if (sessionId === root.sessionId()) {
                root.streamingText = ""
                root.refreshMessages()
            }
        }
        function onAgentStep(sessionId, step) {
            if (sessionId === root.sessionId()) {
                root.streamingText = ""
                root.refreshMessages()
                if (root.windowRef) {
                    root.windowRef.statusMessage = "Agent step " + step.step + " complete"
                }
            }
        }
        function onError(message) {
            if (root.windowRef) {
                root.windowRef.statusMessage = "AI error: " + message
            }
        }
    }

    Component.onCompleted: refreshMessages()

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Header with mode switcher
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 58
            color: "#161b22"
            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 6
                spacing: 4
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Text {
                        text: "XAK AI"
                        color: "#c678dd"
                        font.pixelSize: 11
                        font.bold: true
                        font.letterSpacing: 1
                    }
                    Text {
                        text: XakAiEngine.model
                        color: "#484f58"
                        font.pixelSize: 10
                        font.family: "monospace"
                    }
                    Item { Layout.fillWidth: true }
                    Text {
                        text: XakAiEngine.hasApiKey() ? "key set" : "no key"
                        color: XakAiEngine.hasApiKey() ? "#39d353" : "#f85149"
                        font.pixelSize: 10
                    }
                    Button {
                        text: "New"
                        onClicked: root.newChat()
                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                    }
                    Button {
                        text: root.showArchived ? "Hide Archived" : "Show Archived"
                        onClicked: root.showArchived = !root.showArchived
                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                        contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                    }
                }
                AiModeSwitcher {
                    windowRef: root.windowRef
                }
            }
        }

        // Session list
        ListView {
            id: sessionList
            Layout.fillWidth: true
            Layout.preferredHeight: 96
            clip: true
            model: root.sessions()
            ScrollBar.vertical: ScrollBar {}
            spacing: 1

            delegate: Rectangle {
                width: sessionList.width
                height: 30
                color: modelData.id === root.sessionId() ? "#1f2933" : (sessionMouse.containsMouse ? "#1c2128" : "transparent")
                border.color: modelData.id === root.sessionId() ? "#c678dd" : "transparent"
                border.width: 0

                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 10
                    spacing: 6
                    Text {
                        text: modelData.pinned ? "P" : (modelData.archived ? "A" : ".")
                        color: modelData.pinned ? "#e3b341" : "#484f58"
                        font.pixelSize: 10
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        width: sessionList.width - 130
                        text: modelData.title
                        color: modelData.id === root.sessionId() ? "#e8edf2" : "#8b949e"
                        font.pixelSize: 11
                        elide: Text.ElideRight
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Text {
                        text: root.modeName(modelData)
                        color: "#484f58"
                        font.pixelSize: 9
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }

                MouseArea {
                    id: sessionMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    acceptedButtons: Qt.LeftButton | Qt.RightButton
                    onClicked: {
                        if (mouse.button === Qt.RightButton) {
                            sessionMenu.session = modelData
                            sessionMenu.popup()
                        } else {
                            XakAiEngine.selectSession(modelData.id)
                            root.refreshMessages()
                        }
                    }
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 1
            color: "#21262d"
        }

        // Messages
        ListView {
            id: chatView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.liveMessages
            ScrollBar.vertical: ScrollBar {}
            spacing: 8
            topMargin: 8
            bottomMargin: 8

            delegate: Rectangle {
                width: chatView.width - 16
                x: 8
                height: bubble.implicitHeight + 16
                color: modelData.role === "user" ? "#14213a" : (modelData.role === "system" ? "#141821" : "#0f1a14")
                radius: 6
                border.color: root.messageColor(modelData.role)
                border.width: 1

                Column {
                    id: bubble
                    width: parent.width - 20
                    x: 10
                    y: 8
                    spacing: 4
                    Row {
                        spacing: 8
                        Text {
                            text: root.roleLabel(modelData.role)
                            color: root.messageColor(modelData.role)
                            font.pixelSize: 10
                            font.bold: true
                            font.letterSpacing: 1
                        }
                        Text {
                            text: root.formatTime(modelData.timestamp)
                            color: "#484f58"
                            font.pixelSize: 9
                        }
                    }
                    Text {
                        width: parent.width
                        text: modelData.content
                        color: "#d7dbe2"
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                        textFormat: Text.PlainText
                    }
                }
            }

            // Live streaming bubble
            Rectangle {
                width: chatView.width - 16
                x: 8
                height: streamBubble.implicitHeight + 16
                visible: root.streamingText.length > 0
                color: "#0f1a14"
                radius: 6
                border.color: "#39d353"
                Column {
                    id: streamBubble
                    width: parent.width - 20
                    x: 10
                    y: 8
                    spacing: 4
                    Row {
                        spacing: 8
                        Text { text: "XAK"; color: "#39d353"; font.pixelSize: 10; font.bold: true; font.letterSpacing: 1 }
                        Text { text: "streaming..."; color: "#484f58"; font.pixelSize: 9 }
                    }
                    Text {
                        width: parent.width
                        text: root.streamingText
                        color: "#d7dbe2"
                        font.pixelSize: 12
                        wrapMode: Text.Wrap
                    }
                }
            }

            Text {
                anchors.centerIn: parent
                visible: root.liveMessages.length === 0
                text: XakAiEngine.hasApiKey() ? "Ask anything. Responses stream from Gemini." : "Set a Gemini API key in Settings to enable responses."
                color: "#484f58"
                font.pixelSize: 12
                width: chatView.width - 40
                wrapMode: Text.WordWrap
                horizontalAlignment: Text.AlignHCenter
            }
        }

        // Input
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 116
            color: "#161b22"
            border.color: "#21262d"
            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 8
                spacing: 6
                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    TextArea {
                        id: promptArea
                        placeholderText: "Describe a task, paste code, or ask a question..."
                        placeholderTextColor: "#484f58"
                        color: "#e8edf2"
                        font.pixelSize: 12
                        wrapMode: TextEdit.Wrap
                        background: Rectangle {
                            color: "#0d1117"
                            radius: 4
                            border.color: promptArea.activeFocus ? "#c678dd" : "#30363d"
                        }
                        onTextChanged: root.draft = text
                        Keys.onPressed: {
                            if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter)
                                    && !(event.modifiers & Qt.ShiftModifier)) {
                                root.send()
                                event.accepted = true
                            }
                        }
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    Text {
                        text: XakAiEngine.streaming ? "streaming" : (XakAiEngine.runningAgent ? "agent running" : "ready")
                        color: XakAiEngine.streaming || XakAiEngine.runningAgent ? "#e3b341" : "#39d353"
                        font.pixelSize: 10
                        font.family: "monospace"
                    }
                    Text {
                        text: "max steps: " + XakAiEngine.maxSteps
                        color: "#484f58"
                        font.pixelSize: 10
                    }
                    Item { Layout.fillWidth: true }
                    Button {
                        text: "Agent"
                        visible: !XakAiEngine.runningAgent
                        onClicked: root.runAgent()
                        background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                        contentItem: Text { text: parent.text; color: "#e3b341"; font.pixelSize: 11 }
                    }
                    Button {
                        text: "Stop"
                        visible: XakAiEngine.streaming || XakAiEngine.runningAgent
                        onClicked: root.stopAll()
                        background: Rectangle { color: "#3a1c1c"; radius: 4; border.color: "#f85149" }
                        contentItem: Text { text: parent.text; color: "#f85149"; font.pixelSize: 11 }
                    }
                    Button {
                        text: "Send"
                        onClicked: root.send()
                        background: Rectangle { color: parent.hovered ? "#7c3aed" : "#6d28d9"; radius: 4 }
                        contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11; font.bold: true }
                    }
                }
            }
        }
    }

    Menu {
        id: sessionMenu
        property var session: null
        MenuItem {
            text: "Rename"
            onTriggered: if (sessionMenu.session) root.renameSession(sessionMenu.session)
        }
        MenuItem {
            text: sessionMenu.session && sessionMenu.session.pinned ? "Unpin" : "Pin"
            onTriggered: if (sessionMenu.session) XakAiEngine.pinSession(sessionMenu.session.id, !sessionMenu.session.pinned)
        }
        MenuItem {
            text: sessionMenu.session && sessionMenu.session.archived ? "Unarchive" : "Archive"
            onTriggered: if (sessionMenu.session) XakAiEngine.archiveSession(sessionMenu.session.id, !sessionMenu.session.archived)
        }
        MenuSeparator {}
        MenuItem {
            text: "Clear Messages"
            onTriggered: if (sessionMenu.session) { XakAiEngine.clearSession(sessionMenu.session.id); root.refreshMessages() }
        }
        MenuItem {
            text: "Delete"
            onTriggered: if (sessionMenu.session) root.deleteSession(sessionMenu.session)
        }
    }

    Dialog {
        id: renameDialog
        title: "Rename Chat"
        modal: true
        width: 340
        anchors.centerIn: parent
        standardButtons: Dialog.Ok | Dialog.Cancel
        onAccepted: root.commitRename()
        TextField {
            width: parent.width
            text: root.renameValue
            color: "#c9d1d9"
            font.pixelSize: 12
            onTextChanged: root.renameValue = text
            background: Rectangle { color: "#0d1117"; radius: 4; border.color: "#30363d" }
        }
    }

    Shortcut {
        sequence: "Ctrl+Shift+A"
        onActivated: root.runAgent()
    }
}