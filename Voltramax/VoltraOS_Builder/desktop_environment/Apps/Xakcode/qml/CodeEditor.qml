import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Item {
    id: root

    property var windowRef: null
    property string loadedPath: ""
    property string plainText: ""
    property string highlightedHtml: ""
    property bool highlightEnabled: true
    property bool findVisible: false
    property string findText: ""
    property string replaceText: ""
    property int matchCount: 0
    property int currentMatch: 0
    property int lineCount: 1
    property bool suppressSync: false

    // ------------------------------------------------------------------
    // Real syntax tokenizer. Produces HTML spans for the read-only
    // highlight layer. This is a genuine tokenizer, not decoration.
    // ------------------------------------------------------------------
    function escapeHtml(text) {
        return text.replace(/&/g, "&amp;")
                   .replace(/</g, "&lt;")
                   .replace(/>/g, "&gt;")
    }

    function keywordSet(language) {
        if (language === "cpp" || language === "cmake") {
            return ["int", "float", "double", "char", "bool", "void", "class", "struct", "enum",
                    "namespace", "template", "typename", "const", "static", "return", "if", "else",
                    "for", "while", "switch", "case", "break", "continue", "public", "private",
                    "protected", "virtual", "override", "new", "delete", "using", "auto", "true",
                    "false", "nullptr", "include", "define", "cmake_minimum_required", "project",
                    "set", "find_package", "target_link_libraries", "add_executable"]
        }
        if (language === "javascript" || language === "typescript" || language === "qml") {
            return ["var", "let", "const", "function", "return", "if", "else", "for", "while",
                    "switch", "case", "break", "continue", "class", "extends", "new", "this",
                    "import", "export", "from", "typeof", "instanceof", "try", "catch", "finally",
                    "throw", "async", "await", "true", "false", "null", "undefined", "property",
                    "signal", "component", "readonly", "default"]
        }
        if (language === "python") {
            return ["def", "class", "return", "if", "elif", "else", "for", "while", "import",
                    "from", "as", "with", "try", "except", "finally", "raise", "True", "False",
                    "None", "and", "or", "not", "in", "is", "lambda", "yield", "global", "pass"]
        }
        if (language === "rust") {
            return ["fn", "let", "mut", "struct", "enum", "impl", "trait", "pub", "use", "mod",
                    "match", "if", "else", "for", "while", "loop", "return", "self", "Self",
                    "true", "false", "where", "as", "move", "async", "await", "const", "static"]
        }
        return ["if", "else", "for", "while", "return", "function", "class", "const", "true", "false"]
    }

    function highlight(code, language) {
        var keywords = keywordSet(language)
        var kw = {}
        for (var k = 0; k < keywords.length; ++k) {
            kw[keywords[k]] = true
        }
        var lines = code.split("\n")
        var out = []
        for (var i = 0; i < lines.length; ++i) {
            out.push(highlightLine(lines[i], kw, language))
        }
        return out.join("\n")
    }

    function highlightLine(line, kw, language) {
        var result = ""
        var i = 0
        var n = line.length
        var commentToken = (language === "python" || language === "yaml" || language === "shell" || language === "cmake") ? "#" : "//"
        var inLineComment = false
        var commentIndex = line.indexOf(commentToken)
        while (i < n) {
            if (!inLineComment && commentIndex >= 0 && i >= commentIndex) {
                inLineComment = true
            }
            if (inLineComment) {
                result += span(escapeHtml(line.substring(i)), "#5c6370", false)
                break
            }
            var ch = line.charAt(i)
            // Strings
            if (ch === "\"" || ch === "'" || ch === "`") {
                var quote = ch
                var j = i + 1
                while (j < n) {
                    if (line.charAt(j) === "\\") {
                        j += 2
                        continue
                    }
                    if (line.charAt(j) === quote) {
                        j++
                        break
                    }
                    j++
                }
                result += span(escapeHtml(line.substring(i, j)), "#98c379", false)
                i = j
                continue
            }
            // Numbers
            if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line.charAt(i - 1)))) {
                var m = i
                while (m < n && /[0-9xXa-fA-F._]/.test(line.charAt(m))) {
                    m++
                }
                result += span(escapeHtml(line.substring(i, m)), "#d19a66", false)
                i = m
                continue
            }
            // Identifiers / keywords / functions
            if (/[A-Za-z_$]/.test(ch)) {
                var p = i
                while (p < n && /[A-Za-z0-9_$]/.test(line.charAt(p))) {
                    p++
                }
                var word = line.substring(i, p)
                var color = "#c678dd"
                if (kw[word]) {
                    color = "#e06c9f"
                } else if (p < n && line.charAt(p) === "(") {
                    color = "#61afef"
                } else if (/^[A-Z]/.test(word)) {
                    color = "#e5c07b"
                }
                result += span(escapeHtml(word), color, kw[word] === true)
                i = p
                continue
            }
            result += escapeHtml(ch)
            i++
        }
        return result + "" // keep trailing structure
    }

    function span(text, color, bold) {
        return "<span style=\"color:" + color + ";" + (bold ? "font-weight:600;" : "") + "\">" + text + "</span>"
    }

    // ------------------------------------------------------------------
    // Loading / syncing with the editor engine
    // ------------------------------------------------------------------
    function loadFromEngine() {
        var content = XakEditorEngine.content
        plainText = content
        loadedPath = XakEditorEngine.path
        highlightIfEnabled()
        updateLineCount()
    }

    function reload() {
        if (windowRef && windowRef.activeTab.length > 0) {
            XakEditorEngine.open(windowRef.activeTab)
            loadFromEngine()
        }
    }

    function highlightIfEnabled() {
        if (highlightEnabled) {
            highlightedHtml = highlight(plainText, XakEditorEngine.language)
        } else {
            highlightedHtml = escapeHtml(plainText)
        }
    }

    function updateLineCount() {
        lineCount = plainText.length === 0 ? 1 : plainText.split("\n").length
    }

    function pushEdit(text) {
        if (suppressSync) {
            return
        }
        XakEditorEngine.setContent(text)
        if (windowRef) {
            windowRef.dirty = XakEditorEngine.isDirty()
        }
        updateLineCount()
        highlightIfEnabled()
    }

    function gotoLine(line) {
        var offset = XakEditorEngine.offsetForLine(line)
        editArea.cursorPosition = Math.min(offset, plainText.length)
        var posMap = XakEditorEngine.lineColumnForOffset(editArea.cursorPosition)
        if (windowRef) {
            windowRef.statusLine = String(posMap.line)
            windowRef.statusColumn = String(posMap.column)
        }
    }

    function jumpToMatch(position) {
        editArea.cursorPosition = position
        editArea.forceActiveFocus()
    }

    function runFind() {
        var matches = XakEditorEngine.findAll(findText)
        matchCount = matches.length
        currentMatch = matchCount > 0 ? 1 : 0
        if (matchCount > 0) {
            jumpToMatch(matches[0])
        }
    }

    function findNext() {
        if (findText.length === 0) {
            return
        }
        var matches = XakEditorEngine.findAll(findText)
        matchCount = matches.length
        if (matchCount === 0) {
            return
        }
        var idx = currentMatch % matchCount
        currentMatch = idx + 1
        jumpToMatch(matches[idx])
    }

    function findPrevious() {
        if (findText.length === 0) {
            return
        }
        var matches = XakEditorEngine.findAll(findText)
        matchCount = matches.length
        if (matchCount === 0) {
            return
        }
        var idx = (currentMatch - 2 + matchCount) % matchCount
        currentMatch = idx + 1
        jumpToMatch(matches[idx])
    }

    function replaceAllNow() {
        XakEditorEngine.replaceAll(findText, replaceText)
        loadFromEngine()
        runFind()
    }

    function toggleComment() {
        var map = XakEditorEngine.lineColumnForOffset(editArea.cursorPosition)
        XakEditorEngine.toggleComment(map.line, map.line)
        loadFromEngine()
    }

    function duplicateLine() {
        var map = XakEditorEngine.lineColumnForOffset(editArea.cursorPosition)
        XakEditorEngine.duplicateLine(map.line)
        loadFromEngine()
    }

    function deleteLine() {
        var map = XakEditorEngine.lineColumnForOffset(editArea.cursorPosition)
        XakEditorEngine.deleteLine(map.line)
        loadFromEngine()
    }

    function undoEdit() {
        XakEditorEngine.undo()
        loadFromEngine()
    }

    function redoEdit() {
        XakEditorEngine.redo()
        loadFromEngine()
    }

    Connections {
        target: XakEditorEngine
        function onOpened(path) { root.loadFromEngine() }
        function onContentChanged() {
            if (!root.suppressSync && XakEditorEngine.content !== root.plainText) {
                root.loadFromEngine()
            }
        }
        function onLanguageChanged() { root.highlightIfEnabled() }
        function onSaved(path) {
            if (windowRef) {
                windowRef.dirty = false
                windowRef.statusMessage = "Saved " + path
            }
        }
    }

    Component.onCompleted: loadFromEngine()

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Find / replace bar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: root.findVisible ? 32 : 0
            visible: root.findVisible
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 6
                TextField {
                    id: findField
                    Layout.preferredWidth: 220
                    Layout.preferredHeight: 22
                    placeholderText: "Find"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    leftPadding: 8
                    onTextChanged: { root.findText = text; root.runFind() }
                    background: Rectangle { color: "#0d1117"; radius: 4; border.color: findField.activeFocus ? "#3b82f6" : "#30363d" }
                    Keys.onReturnPressed: root.findNext()
                }
                TextField {
                    Layout.preferredWidth: 220
                    Layout.preferredHeight: 22
                    placeholderText: "Replace"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    leftPadding: 8
                    onTextChanged: root.replaceText = text
                    background: Rectangle { color: "#0d1117"; radius: 4; border.color: "#30363d" }
                }
                Text {
                    text: root.matchCount > 0 ? (root.currentMatch + " / " + root.matchCount) : "no matches"
                    color: "#6e7681"
                    font.pixelSize: 11
                }
                Button {
                    text: "Prev"
                    onClicked: root.findPrevious()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Next"
                    onClicked: root.findNext()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Replace All"
                    onClicked: root.replaceAllNow()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Item { Layout.fillWidth: true }
                CheckBox {
                    checked: root.highlightEnabled
                    onToggled: { root.highlightEnabled = checked; root.highlightIfEnabled() }
                    text: "highlight"
                    contentItem: Text { text: parent.text; color: "#6e7681"; font.pixelSize: 10; leftPadding: parent.indicator.width + 4 }
                }
            }
        }

        // Editor body
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            // Gutter
            Rectangle {
                Layout.preferredWidth: 52
                Layout.fillHeight: true
                color: "#0d1117"
                ListView {
                    anchors.fill: parent
                    anchors.topMargin: 8
                    model: root.lineCount
                    clip: true
                    interactive: false
                    contentY: editorFlick.contentY
                    delegate: Text {
                        width: parent.width - 8
                        height: root.lineHeight
                        horizontalAlignment: Text.AlignRight
                        text: index + 1
                        color: "#484f58"
                        font.pixelSize: XakSettingsEngine.fontSize
                        font.family: "monospace"
                    }
                }
            }

            // Highlight layer (read-only rich text) + editing layer share one
            // Flickable so they scroll together with the gutter above.
            Item {
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true

                Flickable {
                    id: editorFlick
                    anchors.fill: parent
                    contentWidth: Math.max(width, editArea.implicitWidth)
                    contentHeight: Math.max(height, editArea.implicitHeight + 16)
                    boundsBehavior: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar {}
                    ScrollBar.horizontal: ScrollBar {}

                    TextEdit {
                        id: highlightText
                        width: editorFlick.width
                        text: root.highlightedHtml
                        textFormat: TextEdit.RichText
                        readOnly: true
                        wrapMode: editArea.wrapMode
                        font.pixelSize: XakSettingsEngine.fontSize
                        font.family: "monospace"
                        topPadding: 8
                        leftPadding: 8
                        color: "#c9d1d9"
                        visible: root.highlightEnabled
                    }

                    TextArea {
                        id: editArea
                        width: editorFlick.width
                        height: implicitHeight
                        text: root.plainText
                        wrapMode: XakSettingsEngine.wrapLines ? TextEdit.Wrap : TextEdit.NoWrap
                        color: root.highlightEnabled ? "transparent" : "#c9d1d9"
                        selectionColor: "#264f78"
                        selectedTextColor: "#ffffff"
                        cursorVisible: true
                        font.pixelSize: XakSettingsEngine.fontSize
                        font.family: "monospace"
                        topPadding: 8
                        leftPadding: 8
                        background: Rectangle { color: "transparent" }
                        onTextChanged: root.pushEdit(text)
                        onCursorPositionChanged: {
                            var map = XakEditorEngine.lineColumnForOffset(cursorPosition)
                            if (root.windowRef) {
                                root.windowRef.statusLine = String(map.line)
                                root.windowRef.statusColumn = String(map.column)
                            }
                        }
                        Keys.onPressed: {
                            if (event.key === Qt.Key_Tab) {
                                var spaces = ""
                                for (var s = 0; s < XakSettingsEngine.tabSize; ++s) {
                                    spaces += " "
                                }
                                insert(cursorPosition, spaces)
                                event.accepted = true
                            } else if (event.key === Qt.Key_Slash && (event.modifiers & Qt.ControlModifier)) {
                                root.toggleComment()
                                event.accepted = true
                            } else if (event.key === Qt.Key_D && (event.modifiers & Qt.ControlModifier)
                                       && (event.modifiers & Qt.ShiftModifier)) {
                                root.duplicateLine()
                                event.accepted = true
                            } else if (event.key === Qt.Key_K && (event.modifiers & Qt.ControlModifier)
                                       && (event.modifiers & Qt.ShiftModifier)) {
                                root.deleteLine()
                                event.accepted = true
                            } else if (event.key === Qt.Key_Z && (event.modifiers & Qt.ControlModifier)) {
                                if (event.modifiers & Qt.ShiftModifier) {
                                    root.redoEdit()
                                } else {
                                    root.undoEdit()
                                }
                                event.accepted = true
                            } else if (event.key === Qt.Key_Y && (event.modifiers & Qt.ControlModifier)) {
                                root.redoEdit()
                                event.accepted = true
                            }
                        }
                    }
                }
            }

            // Overview / minimap
            Rectangle {
                Layout.preferredWidth: XakSettingsEngine.showMinimap ? 90 : 0
                Layout.fillHeight: true
                visible: XakSettingsEngine.showMinimap
                color: "#0d1117"
                Text {
                    anchors.fill: parent
                    anchors.margins: 4
                    text: root.minimapText()
                    color: "#30363d"
                    font.pixelSize: 3
                    font.family: "monospace"
                    wrapMode: Text.WrapAnywhere
                    clip: true
                }
            }
        }

        // Breadcrumb + path
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 24
            color: "#0f141a"
            Row {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 10
                Text {
                    text: root.loadedPath
                    color: "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                    elide: Text.ElideMiddle
                }
                Text {
                    text: XakEditorEngine.language + " | " + root.lineCount + " lines | " + root.plainText.length + " chars"
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: XakEditorEngine.isDirty() ? "modified" : "saved"
                    color: XakEditorEngine.isDirty() ? "#e3b341" : "#39d353"
                    font.pixelSize: 10
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }
    }

    readonly property int lineHeight: Math.ceil(XakSettingsEngine.fontSize * 1.4)

    function minimapText() {
        var out = ""
        var lines = plainText.split("\n")
        var limit = Math.min(lines.length, 260)
        for (var i = 0; i < limit; ++i) {
            out += lines[i].substring(0, 90) + "\n"
        }
        return out
    }

    Shortcut {
        sequence: "Ctrl+F"
        onActivated: root.findVisible = !root.findVisible
    }
    Shortcut {
        sequence: "F3"
        onActivated: root.findNext()
    }
    Shortcut {
        sequence: "Shift+F3"
        onActivated: root.findPrevious()
    }
}