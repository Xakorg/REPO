import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#11151a"

    property var windowRef: null
    property var problemList: []
    property string filterSeverity: "all"
    property string searchText: ""
    property bool sortBySeverity: true
    property int selectedIndex: -1

    property int errorCount: countSeverity(3)
    property int warningCount: countSeverity(2)
    property int infoCount: countSeverity(1)

    function severityLabel(sev) {
        if (sev >= 3) {
            return "error"
        }
        if (sev === 2) {
            return "warning"
        }
        return "info"
    }

    function severityColor(sev) {
        if (sev >= 3) {
            return "#f85149"
        }
        if (sev === 2) {
            return "#e3b341"
        }
        return "#3b82f6"
    }

    function severityRank(sev) {
        if (sev >= 3) {
            return 0
        }
        if (sev === 2) {
            return 1
        }
        return 2
    }

    function countSeverity(sev) {
        var n = 0
        for (var i = 0; i < problemList.length; ++i) {
            if (problemList[i].severity === sev) {
                n++
            }
        }
        return n
    }

    function setFilter(sev) {
        // Clicking an active badge again clears the filter.
        filterSeverity = filterSeverity === sev ? "all" : sev
    }

    function refresh() {
        problemList = XakEditorEngine.diagnostics()
        if (selectedIndex >= problemList.length) {
            selectedIndex = problemList.length - 1
        }
    }

    function filteredProblems() {
        var out = []
        var query = searchText.trim().toLowerCase()
        for (var i = 0; i < problemList.length; ++i) {
            var p = problemList[i]
            var label = severityLabel(p.severity)
            if (filterSeverity !== "all" && filterSeverity !== label) {
                continue
            }
            if (query.length > 0) {
                var hay = (String(p.message) + " " + String(p.code) + " " + String(p.source)).toLowerCase()
                if (hay.indexOf(query) < 0) {
                    continue
                }
            }
            out.push(p)
        }
        if (sortBySeverity) {
            out.sort(function (a, b) {
                var ra = severityRank(a.severity)
                var rb = severityRank(b.severity)
                if (ra !== rb) {
                    return ra - rb
                }
                if (a.line !== b.line) {
                    return a.line - b.line
                }
                return a.column - b.column
            })
        }
        return out
    }

    function copyDiagnostics() {
        var list = filteredProblems()
        var lines = []
        var file = windowRef && windowRef.activeTab.length > 0 ? windowRef.activeTab : "(no file)"
        lines.push("Diagnostics for " + file)
        lines.push("")
        for (var i = 0; i < list.length; ++i) {
            var p = list[i]
            lines.push(severityLabel(p.severity) + " " + p.line + ":" + p.column
                       + " [" + (p.code ? p.code : "-") + "] " + p.message)
        }
        clipboard.text = lines.join("\n")
        clipboard.selectAll()
        clipboard.copy()
        if (windowRef) {
            windowRef.statusMessage = "Copied " + list.length + " diagnostic(s)"
        }
    }

    function moveSelection(delta) {
        var list = filteredProblems()
        if (list.length === 0) {
            selectedIndex = -1
            return
        }
        var next = selectedIndex + delta
        if (next < 0) next = 0
        if (next >= list.length) next = list.length - 1
        selectedIndex = next
        problemView.positionViewAtIndex(next, ListView.Contain)
    }

    function activateSelection() {
        var list = filteredProblems()
        if (selectedIndex >= 0 && selectedIndex < list.length) {
            jumpToProblem(list[selectedIndex])
        }
    }

    function jumpToProblem(p) {
        if (!windowRef) {
            return
        }
        windowRef.statusMessage = "Problem: " + p.message
        windowRef.setBottom("problems")
        if (windowRef.activeTab.length > 0) {
            XakEditorEngine.setCursor(p.line, p.column, 0)
        }
        windowRef.statusLine = String(p.line)
        windowRef.statusColumn = String(p.column)
    }

    TextInput { id: clipboard; visible: false; x: -9999; width: 1; height: 1 }

    Component.onCompleted: refresh()

    Connections {
        target: XakEditorEngine
        function onDiagnosticsChanged() {
            root.refresh()
        }
        function onOpened() {
            root.refresh()
        }
        function onSaved() {
            root.refresh()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Toolbar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 34
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 8

                Text {
                    text: "PROBLEMS"
                    color: "#8b949e"
                    font.pixelSize: 10
                    font.bold: true
                    font.letterSpacing: 1
                }

                Rectangle {
                    Layout.preferredWidth: errText.implicitWidth + 14
                    Layout.preferredHeight: 18
                    radius: 9
                    color: root.filterSeverity === "error" ? "#4a1d1f" : "#2b1517"
                    border.color: root.filterSeverity === "error" ? "#f85149" : "transparent"
                    Text {
                        id: errText
                        anchors.centerIn: parent
                        text: String(root.errorCount)
                        color: "#f85149"
                        font.pixelSize: 10
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: root.setFilter("error")
                        ToolTip.visible: containsMouse
                        ToolTip.text: "Filter to errors"
                    }
                }
                Rectangle {
                    Layout.preferredWidth: warnText.implicitWidth + 14
                    Layout.preferredHeight: 18
                    radius: 9
                    color: root.filterSeverity === "warning" ? "#3d3218" : "#2a2314"
                    border.color: root.filterSeverity === "warning" ? "#e3b341" : "transparent"
                    Text {
                        id: warnText
                        anchors.centerIn: parent
                        text: String(root.warningCount)
                        color: "#e3b341"
                        font.pixelSize: 10
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: root.setFilter("warning")
                        ToolTip.visible: containsMouse
                        ToolTip.text: "Filter to warnings"
                    }
                }
                Rectangle {
                    Layout.preferredWidth: infoText.implicitWidth + 14
                    Layout.preferredHeight: 18
                    radius: 9
                    color: root.filterSeverity === "info" ? "#1b3050" : "#14213a"
                    border.color: root.filterSeverity === "info" ? "#3b82f6" : "transparent"
                    Text {
                        id: infoText
                        anchors.centerIn: parent
                        text: String(root.infoCount)
                        color: "#3b82f6"
                        font.pixelSize: 10
                        font.bold: true
                    }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: root.setFilter("info")
                        ToolTip.visible: containsMouse
                        ToolTip.text: "Filter to information"
                    }
                }

                Item { Layout.fillWidth: true }

                TextField {
                    id: filterField
                    Layout.preferredWidth: 180
                    Layout.preferredHeight: 22
                    placeholderText: "Filter problems"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    leftPadding: 8
                    onTextChanged: root.searchText = text
                    background: Rectangle {
                        color: "#0d1117"
                        radius: 4
                        border.color: filterField.activeFocus ? "#3b82f6" : "#30363d"
                    }
                }

                ComboBox {
                    Layout.preferredWidth: 110
                    Layout.preferredHeight: 22
                    model: ["all", "error", "warning", "info"]
                    currentIndex: ["all", "error", "warning", "info"].indexOf(root.filterSeverity)
                    onActivated: root.filterSeverity = currentText
                    font.pixelSize: 11
                }

                Button {
                    text: root.sortBySeverity ? "Sort: severity" : "Sort: file order"
                    onClicked: {
                        root.sortBySeverity = !root.sortBySeverity
                        root.selectedIndex = -1
                    }
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                }

                Button {
                    text: "Copy"
                    onClicked: root.copyDiagnostics()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                }

                Button {
                    text: "Refresh"
                    onClicked: root.refresh()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }
        }

        // Problem list
        ListView {
            id: problemView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.filteredProblems()
            currentIndex: root.selectedIndex
            focus: true
            ScrollBar.vertical: ScrollBar {}
            Keys.onUpPressed: root.moveSelection(-1)
            Keys.onDownPressed: root.moveSelection(1)
            Keys.onReturnPressed: root.activateSelection()
            Keys.onEnterPressed: root.activateSelection()

            delegate: Rectangle {
                width: problemView.width
                height: rowContent.implicitHeight + 12
                color: index === root.selectedIndex ? "#1f2933"
                     : (problemMouse.containsMouse ? "#1c2128" : "transparent")

                Rectangle {
                    width: 3
                    height: parent.height
                    color: root.severityColor(modelData.severity)
                    visible: index === root.selectedIndex
                }

                RowLayout {
                    id: rowContent
                    anchors.fill: parent
                    anchors.margins: 6
                    anchors.leftMargin: 12
                    spacing: 10

                    Rectangle {
                        width: 8
                        height: 8
                        radius: 4
                        color: root.severityColor(modelData.severity)
                    }

                    Text {
                        text: modelData.message
                        color: "#c9d1d9"
                        font.pixelSize: 12
                        elide: Text.ElideRight
                        Layout.fillWidth: true
                    }

                    Text {
                        text: modelData.code && modelData.code.length > 0 ? modelData.code : ""
                        color: "#6e7681"
                        font.pixelSize: 11
                        visible: text.length > 0
                    }

                    Text {
                        text: "[" + modelData.line + ", " + modelData.column + "]"
                        color: "#6e7681"
                        font.pixelSize: 11
                        font.family: "monospace"
                    }

                    Text {
                        text: modelData.source ? modelData.source : "editor"
                        color: "#484f58"
                        font.pixelSize: 10
                    }
                }

                MouseArea {
                    id: problemMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    onClicked: {
                        root.selectedIndex = index
                        root.jumpToProblem(modelData)
                    }
                }
            }

            // Empty states
            Column {
                anchors.centerIn: parent
                spacing: 6
                visible: root.problemList.length === 0 || root.filteredProblems().length === 0
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: root.problemList.length === 0 ? "No problems detected" : "No problems match the filter"
                    color: "#8b949e"
                    font.pixelSize: 14
                    font.bold: true
                }
                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: root.problemList.length === 0
                          ? "Diagnostics from the editor engine appear here after a file is opened and saved."
                          : "Adjust the severity filter or search text."
                    color: "#484f58"
                    font.pixelSize: 11
                }
            }
        }

        // Footer summary
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 22
            color: "#0f141a"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 14
                Text {
                    text: windowRef && windowRef.activeTab.length > 0
                          ? "file: " + XakFsEngine.fileName(windowRef.activeTab)
                          : "no active file"
                    color: "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    Layout.fillWidth: true
                    elide: Text.ElideMiddle
                }
                Text {
                    text: root.filteredProblems().length + " shown / " + root.problemList.length + " total"
                    color: "#484f58"
                    font.pixelSize: 10
                }
                Text {
                    text: "filter: " + root.filterSeverity
                    color: "#484f58"
                    font.pixelSize: 10
                }
                Text {
                    text: "Up/Down + Enter to jump"
                    color: "#484f58"
                    font.pixelSize: 10
                }
            }
        }
    }
}