import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property var hunks: []
    property int filesChanged: 0
    property int insertions: 0
    property int deletions: 0
    property string rawDiff: ""
    property int currentHunk: -1
    property var decisions: ({})

    function target() {
        return windowRef ? windowRef.diffTarget : ""
    }

    // ------------------------------------------------------------------
    // Unified diff parser. Turns real `git diff` output into hunks that
    // can be accepted or rejected independently.
    // ------------------------------------------------------------------
    function parseUnifiedDiff(text) {
        var result = []
        var lines = text.split("\n")
        var hunk = null
        var headerLines = []
        for (var i = 0; i < lines.length; ++i) {
            var line = lines[i]
            if (line.indexOf("@@") === 0) {
                var match = line.match(/@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@/)
                hunk = {
                    oldStart: match ? parseInt(match[1]) : 0,
                    oldCount: match && match[2] ? parseInt(match[2]) : 1,
                    newStart: match ? parseInt(match[3]) : 0,
                    newCount: match && match[4] ? parseInt(match[4]) : 1,
                    header: line,
                    lines: []
                }
                result.push(hunk)
            } else if (hunk !== null) {
                if (line.indexOf("---") === 0 || line.indexOf("+++") === 0) {
                    continue
                }
                if (line.length === 0 && i === lines.length - 1) {
                    continue
                }
                hunk.lines.push(line)
            } else if (line.indexOf("diff ") === 0 || line.indexOf("index ") === 0
                       || line.indexOf("---") === 0 || line.indexOf("+++") === 0) {
                headerLines.push(line)
            }
        }
        return result
    }

    function lineType(line) {
        if (line.length === 0) {
            return "context"
        }
        var c = line.charAt(0)
        if (c === "+") return "add"
        if (c === "-") return "del"
        if (c === " ") return "context"
        if (c === "\\") return "meta"
        return "context"
    }

    function lineColor(type) {
        if (type === "add") return "#132a1c"
        if (type === "del") return "#2b1517"
        if (type === "meta") return "#161b22"
        return "transparent"
    }

    function lineTextColor(type) {
        if (type === "add") return "#7ee787"
        if (type === "del") return "#ffa198"
        if (type === "meta") return "#6e7681"
        return "#c9d1d9"
    }

    function hunkTextForApply(h) {
        var out = []
        for (var i = 0; i < h.lines.length; ++i) {
            var type = lineType(h.lines[i])
            if (type === "add" || type === "context") {
                out.push(h.lines[i].length > 0 ? h.lines[i].substring(1) : "")
            }
        }
        return out.join("\n")
    }

    function refresh() {
        var path = target()
        if (path.length === 0) {
            hunks = []
            rawDiff = ""
            return
        }
        rawDiff = XakGitEngine.diff(path)
        if (rawDiff.length === 0) {
            rawDiff = XakGitEngine.diffStaged(path)
        }
        hunks = parseUnifiedDiff(rawDiff)
        countStats()
        decisions = ({})
    }

    function countStats() {
        var add = 0
        var del = 0
        for (var i = 0; i < hunks.length; ++i) {
            for (var j = 0; j < hunks[i].lines.length; ++j) {
                var t = lineType(hunks[i].lines[j])
                if (t === "add") add++
                if (t === "del") del++
            }
        }
        insertions = add
        deletions = del
        filesChanged = hunks.length > 0 ? 1 : 0
    }

    function acceptHunk(index) {
        var h = hunks[index]
        decisions[index] = "accepted"
        decisions = Object.assign({}, decisions)
        if (windowRef) {
            windowRef.applyDiffHunk(h.oldStart, h.oldCount, h.newStart, h.newCount, hunkTextForApply(h), true)
        }
    }

    function rejectHunk(index) {
        decisions[index] = "rejected"
        decisions = Object.assign({}, decisions)
        if (windowRef) {
            windowRef.statusMessage = "Rejected hunk at line " + hunks[index].oldStart
        }
    }

    function acceptAll() {
        for (var i = 0; i < hunks.length; ++i) {
            if (decisions[i] !== "accepted") {
                acceptHunk(i)
            }
        }
    }

    function rejectAll() {
        for (var i = 0; i < hunks.length; ++i) {
            if (decisions[i] !== "rejected") {
                rejectHunk(i)
            }
        }
    }

    function applyAndClose() {
        if (windowRef) {
            windowRef.hideDiff()
            windowRef.statusMessage = "Review complete"
        }
    }

    Connections {
        target: XakGitEngine
        function onStatusChanged() { root.refresh() }
    }

    Component.onCompleted: refresh()

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Header
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 40
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 12
                anchors.rightMargin: 12
                spacing: 10
                Text {
                    text: "DIFF REVIEW"
                    color: "#e3b341"
                    font.pixelSize: 11
                    font.bold: true
                    font.letterSpacing: 1
                }
                Text {
                    text: root.target()
                    color: "#8b949e"
                    font.pixelSize: 11
                    font.family: "monospace"
                    elide: Text.ElideMiddle
                    Layout.maximumWidth: 300
                }
                Rectangle {
                    Layout.preferredWidth: 44
                    Layout.preferredHeight: 18
                    radius: 9
                    color: "#132a1c"
                    Text {
                        anchors.centerIn: parent
                        text: "+" + root.insertions
                        color: "#7ee787"
                        font.pixelSize: 10
                        font.bold: true
                    }
                }
                Rectangle {
                    Layout.preferredWidth: 44
                    Layout.preferredHeight: 18
                    radius: 9
                    color: "#2b1517"
                    Text {
                        anchors.centerIn: parent
                        text: "-" + root.deletions
                        color: "#ffa198"
                        font.pixelSize: 10
                        font.bold: true
                    }
                }
                Text {
                    text: root.hunks.length + " hunk(s)"
                    color: "#6e7681"
                    font.pixelSize: 10
                }
                Item { Layout.fillWidth: true }
                Button {
                    text: "Refresh"
                    onClicked: root.refresh()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Accept All"
                    onClicked: root.acceptAll()
                    background: Rectangle { color: parent.hovered ? "#1f6f3f" : "#1a5c34"; radius: 4 }
                    contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                }
                Button {
                    text: "Reject All"
                    onClicked: root.rejectAll()
                    background: Rectangle { color: parent.hovered ? "#7a2323" : "#5c1a1a"; radius: 4 }
                    contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                }
                Button {
                    text: "Close"
                    onClicked: root.applyAndClose()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }
        }

        // Hunks
        ListView {
            id: hunkView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.hunks
            ScrollBar.vertical: ScrollBar {}
            spacing: 10
            topMargin: 10
            bottomMargin: 10

            delegate: Rectangle {
                id: hunkDelegate
                width: hunkView.width - 20
                x: 10
                height: hunkColumn.implicitHeight + 44
                color: "#11151a"
                radius: 6
                property var hunkData: modelData
                border.color: root.decisions[index] === "accepted" ? "#39d353"
                            : (root.decisions[index] === "rejected" ? "#f85149" : "#21262d")
                border.width: 1

                Column {
                    id: hunkColumn
                    width: parent.width
                    y: 8

                    Row {
                        width: parent.width
                        height: 28
                        spacing: 10
                        anchors.left: parent.left
                        anchors.leftMargin: 10
                        Text {
                            text: "@@ -" + hunkDelegate.hunkData.oldStart + "," + hunkDelegate.hunkData.oldCount
                                  + " +" + hunkDelegate.hunkData.newStart + "," + hunkDelegate.hunkData.newCount + " @@"
                            color: "#8b949e"
                            font.pixelSize: 11
                            font.family: "monospace"
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Item { width: parent.width - 300; height: 1 }
                        Button {
                            text: "Accept"
                            width: 70
                            height: 22
                            anchors.verticalCenter: parent.verticalCenter
                            onClicked: root.acceptHunk(index)
                            background: Rectangle { color: parent.hovered ? "#1f6f3f" : "#1a5c34"; radius: 4 }
                            contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                        }
                        Button {
                            text: "Reject"
                            width: 70
                            height: 22
                            anchors.verticalCenter: parent.verticalCenter
                            onClicked: root.rejectHunk(index)
                            background: Rectangle { color: parent.hovered ? "#7a2323" : "#5c1a1a"; radius: 4 }
                            contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                        }
                    }

                    // Repeater shadows modelData with the row count, so the
                    // hunk payload is reached through hunkDelegate instead.
                    Repeater {
                        model: hunkDelegate.hunkData.lines.length
                        delegate: Rectangle {
                            property int lineIndex: index
                            property string lineValue: hunkDelegate.hunkData.lines[lineIndex]
                            width: hunkColumn.width
                            height: 18
                            color: root.lineColor(root.lineType(lineValue))
                            Text {
                                anchors.left: parent.left
                                anchors.leftMargin: 12
                                anchors.right: parent.right
                                anchors.rightMargin: 8
                                text: parent.lineValue
                                color: root.lineTextColor(root.lineType(parent.lineValue))
                                font.pixelSize: 11
                                font.family: "monospace"
                                elide: Text.ElideRight
                            }
                        }
                    }
                }
            }

            Text {
                anchors.centerIn: parent
                visible: root.hunks.length === 0
                width: hunkView.width - 60
                wrapMode: Text.WordWrap
                horizontalAlignment: Text.AlignHCenter
                text: root.target().length === 0
                      ? "Select a file and run 'Show Diff' to review changes here."
                      : "No differences detected for " + XakFsEngine.fileName(root.target())
                        + " (git diff and staged diff are both empty)."
                color: "#484f58"
                font.pixelSize: 13
            }
        }

        // Raw diff toggle
        Rectangle {
            id: rawBox
            Layout.fillWidth: true
            Layout.preferredHeight: rawVisible ? 150 : 24
            color: "#0f141a"
            property bool rawVisible: false
            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 4
                spacing: 2
                Text {
                    text: rawBox.rawVisible ? "RAW DIFF (click to collapse)" : "RAW DIFF (click to expand)"
                    color: "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    MouseArea {
                        anchors.fill: parent
                        onClicked: rawBox.rawVisible = !rawBox.rawVisible
                    }
                }
                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    visible: rawBox.rawVisible
                    TextArea {
                        text: root.rawDiff
                        readOnly: true
                        color: "#c9d1d9"
                        font.pixelSize: 10
                        font.family: "monospace"
                        wrapMode: TextEdit.NoWrap
                        background: Rectangle { color: "#0d1117" }
                    }
                }
            }
        }
    }
}