import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "#11151a"

    property var windowRef: null
    property var flat: []
    property var expanded: ({})
    property string selectedPath: ""
    property string filterText: ""
    property string pendingParent: ""
    property string pendingKind: "file"
    property string renameTarget: ""
    property string deleteTarget: ""
    property string clipboardPath: ""

    // ------------------------------------------------------------------
    // Tree construction: walk the real filesystem through XakFsEngine.
    // Only expanded directories are descended into, matching IDE behavior.
    // ------------------------------------------------------------------
    function rebuild() {
        flat = []
        var rootPath = XakFsEngine.rootPath
        if (!rootPath || rootPath.length === 0) {
            return
        }
        walk(rootPath, 0)
        flat = flat.slice()
    }

    function walk(dirPath, depth) {
        var entries = XakFsEngine.listDir(dirPath, false)
        var dirs = []
        var files = []
        for (var i = 0; i < entries.length; ++i) {
            var e = entries[i]
            if (e.name === ".git") {
                continue
            }
            if (e.isDir) {
                dirs.push(e)
            } else {
                files.push(e)
            }
        }
        dirs.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1 })
        files.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1 })
        var ordered = dirs.concat(files)
        for (var j = 0; j < ordered.length; ++j) {
            var entry = ordered[j]
            if (filterText.length > 0 && entry.name.toLowerCase().indexOf(filterText.toLowerCase()) < 0) {
                // Filter hides the row but still descends into expanded dirs.
                if (entry.isDir && expanded[entry.path]) {
                    walk(entry.path, depth + 1)
                }
                continue
            }
            flat.push({
                path: entry.path,
                name: entry.name,
                isDir: entry.isDir,
                size: entry.size,
                modified: entry.modified,
                extension: entry.extension,
                depth: depth,
                expanded: entry.isDir ? !!expanded[entry.path] : false
            })
            if (entry.isDir && expanded[entry.path]) {
                walk(entry.path, depth + 1)
            }
        }
    }

    function toggle(node) {
        if (!node.isDir) {
            return
        }
        if (expanded[node.path]) {
            delete expanded[node.path]
        } else {
            expanded[node.path] = true
        }
        expanded = Object.assign({}, expanded)
        rebuild()
    }

    function activate(node) {
        if (node.isDir) {
            toggle(node)
        } else if (windowRef) {
            selectedPath = node.path
            windowRef.openFile(node.path)
        }
    }

    function collapseAll() {
        expanded = ({})
        rebuild()
    }

    function expandTo(path) {
        var parts = path.replace(/\\/g, "/").split("/")
        var acc = ""
        var rootPath = XakFsEngine.rootPath.replace(/\\/g, "/")
        for (var i = 0; i < parts.length - 1; ++i) {
            acc = acc.length === 0 ? parts[i] : acc + "/" + parts[i]
            if (acc.length > rootPath.length) {
                expanded[acc] = true
            }
        }
        expanded = Object.assign({}, expanded)
        rebuild()
    }

    function gitBadge(path) {
        var map = XakGitEngine.statusMap()
        if (map && map[path]) {
            return String(map[path]).trim().substring(0, 1)
        }
        return ""
    }

    function badgeColor(badge) {
        if (badge === "M") return "#e3b341"
        if (badge === "A" || badge === "?") return "#39d353"
        if (badge === "D") return "#f85149"
        return "#8b949e"
    }

    function iconFor(node) {
        if (node.isDir) {
            return node.expanded ? "-" : "+"
        }
        var ext = (node.extension || "").toLowerCase()
        if (ext === "qml" || ext === "cpp" || ext === "h") return "c"
        if (ext === "js" || ext === "ts" || ext === "tsx") return "j"
        if (ext === "md") return "m"
        if (ext === "json") return "{}"
        return "."
    }

    function requestNewFile(parentPath) {
        pendingParent = parentPath
        pendingKind = "file"
        nameField.text = ""
        itemDialog.title = "New File"
        itemDialog.open()
    }

    function requestNewFolder(parentPath) {
        pendingParent = parentPath
        pendingKind = "folder"
        nameField.text = ""
        itemDialog.title = "New Folder"
        itemDialog.open()
    }

    function commitNewItem() {
        var name = nameField.text.trim()
        if (name.length === 0 || pendingParent.length === 0) {
            return
        }
        if (pendingKind === "file") {
            XakFsEngine.createFile(pendingParent + "/" + name)
        } else {
            XakFsEngine.createDir(pendingParent + "/" + name)
        }
        expanded[pendingParent] = true
        expanded = Object.assign({}, expanded)
        rebuild()
        if (windowRef) {
            windowRef.statusMessage = "Created " + name
        }
    }

    function requestRename(node) {
        renameTarget = node.path
        nameField.text = node.name
        itemDialog.title = "Rename"
        pendingKind = "rename"
        itemDialog.open()
    }

    function commitRename() {
        var name = nameField.text.trim()
        if (name.length === 0 || renameTarget.length === 0) {
            return
        }
        var newPath = XakFsEngine.parentDir(renameTarget) + "/" + name
        XakFsEngine.rename(renameTarget, newPath)
        rebuild()
        if (windowRef) {
            windowRef.statusMessage = "Renamed to " + name
        }
    }

    function requestDelete(node) {
        deleteTarget = node.path
        deleteDialog.target = node.path
        deleteDialog.open()
    }

    function commitDelete() {
        if (deleteTarget.length === 0) {
            return
        }
        XakFsEngine.remove(deleteTarget)
        rebuild()
        if (windowRef) {
            windowRef.statusMessage = "Deleted " + XakFsEngine.fileName(deleteTarget)
        }
        deleteTarget = ""
    }

    function copyPath(node) {
        clipboard.text = node.path
        clipboard.selectAll()
        clipboard.copy()
    }

    Component.onCompleted: rebuild()

    Connections {
        target: XakFsEngine
        function onDirectoryChanged(path) {
            root.rebuild()
        }
        function onFileChanged(path) {
            root.rebuild()
        }
        function onRootPathChanged() {
            root.collapseAll()
            root.rebuild()
        }
    }

    TextInput { id: clipboard; visible: false; x: -9999; width: 1; height: 1 }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 40
            color: "#161b22"
            Column {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 6
                anchors.topMargin: 6
                Row {
                    width: parent.width
                    spacing: 6
                    Text {
                        text: "EXPLORER"
                        color: "#8b949e"
                        font.pixelSize: 10
                        font.bold: true
                        font.letterSpacing: 1
                        anchors.verticalCenter: parent.verticalCenter
                    }
                    Item { width: parent.parent.width - 220; height: 1 }
                    Text {
                        text: "+F"
                        color: "#6e7681"
                        font.pixelSize: 11
                        anchors.verticalCenter: parent.verticalCenter
                        MouseArea {
                            anchors.fill: parent
                            onClicked: root.requestNewFile(root.currentParent())
                            ToolTip.visible: containsMouse
                            ToolTip.text: "New file"
                        }
                    }
                    Text {
                        text: "+D"
                        color: "#6e7681"
                        font.pixelSize: 11
                        anchors.verticalCenter: parent.verticalCenter
                        MouseArea {
                            anchors.fill: parent
                            onClicked: root.requestNewFolder(root.currentParent())
                            ToolTip.visible: containsMouse
                            ToolTip.text: "New folder"
                        }
                    }
                    Text {
                        text: "COLLAPSE"
                        color: "#6e7681"
                        font.pixelSize: 9
                        anchors.verticalCenter: parent.verticalCenter
                        MouseArea {
                            anchors.fill: parent
                            onClicked: root.collapseAll()
                        }
                    }
                }
                TextField {
                    id: filterField
                    width: parent.width - 6
                    height: 22
                    placeholderText: "Filter files"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    leftPadding: 8
                    onTextChanged: { root.filterText = text; root.rebuild() }
                    background: Rectangle {
                        color: "#0d1117"
                        radius: 4
                        border.color: filterField.activeFocus ? "#3b82f6" : "#30363d"
                    }
                }
            }
        }

        ListView {
            id: treeView
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: root.flat
            ScrollBar.vertical: ScrollBar {}
            boundsBehavior: Flickable.StopAtBounds
            reuseItems: true

            delegate: Rectangle {
                id: nodeRow
                width: treeView.width
                height: 22
                color: root.selectedPath === modelData.path ? "#1f2933"
                     : (mouseArea.containsMouse ? "#1c2128" : "transparent")

                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 6 + modelData.depth * 14
                    spacing: 5

                    Text {
                        width: 12
                        text: root.iconFor(modelData)
                        color: modelData.isDir ? "#3b82f6" : "#6e7681"
                        font.pixelSize: 11
                        font.bold: modelData.isDir
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    Text {
                        text: modelData.name
                        color: modelData.isDir ? "#c9d1d9" : "#a9b1ba"
                        font.pixelSize: 12
                        anchors.verticalCenter: parent.verticalCenter
                        elide: Text.ElideRight
                        width: Math.max(40, nodeRow.width - (74 + modelData.depth * 14))
                    }

                    Text {
                        text: root.gitBadge(modelData.path)
                        color: root.badgeColor(root.gitBadge(modelData.path))
                        font.pixelSize: 10
                        font.bold: true
                        visible: text.length > 0
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }

                MouseArea {
                    id: mouseArea
                    anchors.fill: parent
                    hoverEnabled: true
                    acceptedButtons: Qt.LeftButton | Qt.RightButton
                    drag.target: nodeRow
                    onClicked: {
                        if (mouse.button === Qt.RightButton) {
                            root.selectedPath = modelData.path
                            if (modelData.isDir) {
                                root.pendingParent = modelData.path
                            }
                            treeMenu.popup()
                        } else {
                            root.activate(modelData)
                        }
                    }
                    onDoubleClicked: {
                        if (modelData.isDir) {
                            root.toggle(modelData)
                        } else if (windowRef) {
                            windowRef.openFile(modelData.path)
                        }
                    }
                }

                // Drag source: files and folders can be dragged onto folders.
                Drag.active: mouseArea.drag.active
                Drag.source: nodeRow
                Drag.hotSpot.x: width / 2
                Drag.hotSpot.y: height / 2
                Drag.mimeData: { "text/plain": modelData.path }

                // Drop target for folders
                DropArea {
                    anchors.fill: parent
                    enabled: modelData.isDir
                    onDropped: {
                        var src = drop.text
                        if (src && src !== modelData.path) {
                            var target = modelData.path + "/" + XakFsEngine.fileName(src)
                            XakFsEngine.move(src, target)
                            root.expandTo(modelData.path)
                            root.rebuild()
                            if (windowRef) {
                                windowRef.statusMessage = "Moved " + XakFsEngine.fileName(src)
                            }
                        }
                    }
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 22
            color: "#0f141a"
            Row {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 14
                Text {
                    text: XakFsEngine.watching ? "watching" : "idle"
                    color: XakFsEngine.watching ? "#39d353" : "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: XakWorkspaceModel.fileCount + " files, " + XakWorkspaceModel.dirCount + " folders"
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: XakGitEngine.isRepo() ? XakGitEngine.currentBranch() : "no repo"
                    color: "#484f58"
                    font.pixelSize: 10
                    font.family: "monospace"
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }
    }

    function currentParent() {
        if (selectedPath.length > 0) {
            var node = findNode(selectedPath)
            if (node && node.isDir) {
                return selectedPath
            }
            return XakFsEngine.parentDir(selectedPath)
        }
        return XakFsEngine.rootPath
    }

    function findNode(path) {
        for (var i = 0; i < flat.length; ++i) {
            if (flat[i].path === path) {
                return flat[i]
            }
        }
        return null
    }

    Menu {
        id: treeMenu
        MenuItem { text: "Open"; onTriggered: root.activate(root.findNode(root.selectedPath)) }
        MenuSeparator {}
        MenuItem {
            text: "New File"
            onTriggered: root.requestNewFile(root.currentParent())
        }
        MenuItem {
            text: "New Folder"
            onTriggered: root.requestNewFolder(root.currentParent())
        }
        MenuSeparator {}
        MenuItem {
            text: "Rename"
            onTriggered: { var n = root.findNode(root.selectedPath); if (n) root.requestRename(n) }
        }
        MenuItem {
            text: "Delete"
            onTriggered: { var n = root.findNode(root.selectedPath); if (n) root.requestDelete(n) }
        }
        MenuSeparator {}
        MenuItem {
            text: "Copy Path"
            onTriggered: { var n = root.findNode(root.selectedPath); if (n) root.copyPath(n) }
        }
        MenuItem {
            text: "Refresh"
            onTriggered: root.rebuild()
        }
    }

    Dialog {
        id: itemDialog
        modal: true
        width: 340
        anchors.centerIn: parent
        standardButtons: Dialog.Ok | Dialog.Cancel
        onAccepted: {
            if (pendingKind === "rename") {
                commitRename()
            } else {
                commitNewItem()
            }
        }
        TextField {
            id: nameField
            width: parent.width
            placeholderText: "name"
            color: "#c9d1d9"
            font.pixelSize: 12
            background: Rectangle { color: "#0d1117"; radius: 4; border.color: "#30363d" }
        }
    }

    Dialog {
        id: deleteDialog
        modal: true
        width: 360
        property string target: ""
        anchors.centerIn: parent
        standardButtons: Dialog.Ok | Dialog.Cancel
        onAccepted: root.commitDelete()
        Text {
            width: parent.width
            text: "Delete " + XakFsEngine.fileName(target) + "? This cannot be undone."
            color: "#c9d1d9"
            font.pixelSize: 12
            wrapMode: Text.WordWrap
        }
    }
}