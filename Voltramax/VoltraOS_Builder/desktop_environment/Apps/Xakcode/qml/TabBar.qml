import QtQuick 2.15
import QtQuick.Controls 2.15

Rectangle {
    id: root
    color: "#161b22"
    border.color: "#21262d"
    border.width: 0

    property var windowRef: null
    property int contextIndex: -1

    function tabsSource() {
        return windowRef ? windowRef.tabs : []
    }

    function isActive(path) {
        return windowRef && windowRef.activeTab === path
    }

    function displayName(path) {
        if (!path) {
            return ""
        }
        var clean = path.replace(/\\/g, "/")
        var name = clean.substring(clean.lastIndexOf("/") + 1)
        return name
    }

    function displayDir(path) {
        if (!path) {
            return ""
        }
        var clean = path.replace(/\\/g, "/")
        var idx = clean.lastIndexOf("/")
        if (idx <= 0) {
            return ""
        }
        return clean.substring(0, idx)
    }

    function selectAt(index) {
        var list = tabsSource()
        if (index >= 0 && index < list.length && windowRef) {
            windowRef.selectTab(list[index])
        }
    }

    function closeAt(index) {
        var list = tabsSource()
        if (index >= 0 && index < list.length && windowRef) {
            windowRef.closeTab(list[index])
        }
    }

    function closeOthers(index) {
        var list = tabsSource()
        if (!windowRef || index < 0 || index >= list.length) {
            return
        }
        var keep = list[index]
        for (var i = 0; i < list.length; ++i) {
            if (i !== index) {
                windowRef.closeTab(list[i])
            }
        }
        windowRef.selectTab(keep)
    }

    function closeAllTabs() {
        if (windowRef) {
            windowRef.closeAllTabs()
        }
    }

    function copyPath(index) {
        var list = tabsSource()
        if (index >= 0 && index < list.length) {
            textClipboard.text = list[index]
            textClipboard.selectAll()
            textClipboard.copy()
        }
    }

    function revealInExplorer(index) {
        var list = tabsSource()
        if (index >= 0 && index < list.length && windowRef) {
            windowRef.setView("explorer")
            windowRef.statusMessage = "Revealed " + displayName(list[index])
        }
    }

    function activateNext() {
        var list = tabsSource()
        if (list.length === 0) {
            return
        }
        var idx = list.indexOf(windowRef.activeTab)
        var next = (idx + 1) % list.length
        selectAt(next)
    }

    function activatePrevious() {
        var list = tabsSource()
        if (list.length === 0) {
            return
        }
        var idx = list.indexOf(windowRef.activeTab)
        var prev = (idx - 1 + list.length) % list.length
        selectAt(prev)
    }

    // Hidden clipboard helper for Copy Path
    TextInput {
        id: textClipboard
        visible: false
        x: -9999
        width: 1
        height: 1
    }

    Shortcut {
        sequence: "Ctrl+Tab"
        onActivated: root.activateNext()
    }
    Shortcut {
        sequence: "Ctrl+Shift+Tab"
        onActivated: root.activatePrevious()
    }

    Row {
        anchors.fill: parent
        anchors.right: plusBtn.left
        spacing: 0

        Repeater {
            model: root.tabsSource().length

            Rectangle {
                id: tabDelegate
                width: Math.min(Math.max(nameLabel.implicitWidth + 74, 96), 240)
                height: root.height
                color: root.isActive(root.tabsSource()[index]) ? "#0d1117" : "#161b22"
                border.color: root.isActive(root.tabsSource()[index]) ? "#3b82f6" : "transparent"
                border.width: root.isActive(root.tabsSource()[index]) ? 0 : 0

                Rectangle {
                    // Active tab top accent line
                    anchors.top: parent.top
                    anchors.left: parent.left
                    anchors.right: parent.right
                    height: 2
                    color: "#3b82f6"
                    visible: root.isActive(root.tabsSource()[index])
                }

                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 10
                    spacing: 7

                    Rectangle {
                        width: 7
                        height: 7
                        radius: 4
                        color: "#e3b341"
                        anchors.verticalCenter: parent.verticalCenter
                        visible: root.isActive(root.tabsSource()[index]) && XakEditorEngine.isDirty()
                        MouseArea {
                            anchors.fill: parent
                            onClicked: {
                                if (windowRef) {
                                    windowRef.saveActive()
                                }
                            }
                            ToolTip.visible: containsMouse
                            ToolTip.text: "Unsaved changes - click to save"
                        }
                    }

                    Rectangle {
                        width: 7
                        height: 7
                        radius: 4
                        color: "#484f58"
                        anchors.verticalCenter: parent.verticalCenter
                        visible: root.isActive(root.tabsSource()[index]) && !XakEditorEngine.isDirty()
                    }

                    Text {
                        id: nameLabel
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.displayName(root.tabsSource()[index])
                        color: root.isActive(root.tabsSource()[index]) ? "#e8edf2" : "#8b949e"
                        font.pixelSize: 12
                        elide: Text.ElideMiddle
                        width: Math.max(40, tabDelegate.width - 68)
                    }
                }

                Rectangle {
                    id: closeBtn
                    width: 18
                    height: 18
                    radius: 4
                    anchors.right: parent.right
                    anchors.rightMargin: 8
                    anchors.verticalCenter: parent.verticalCenter
                    color: closeArea.containsMouse ? "#30363d" : "transparent"
                    visible: closeArea.containsMouse || root.isActive(root.tabsSource()[index])

                    Text {
                        anchors.centerIn: parent
                        text: "x"
                        color: "#8b949e"
                        font.pixelSize: 11
                        font.bold: true
                    }

                    MouseArea {
                        id: closeArea
                        anchors.fill: parent
                        hoverEnabled: true
                        onClicked: root.closeAt(index)
                    }
                }

                MouseArea {
                    // Main tab area: select on click, middle-click close, right-click menu
                    anchors.fill: parent
                    anchors.rightMargin: closeBtn.visible ? 26 : 0
                    acceptedButtons: Qt.LeftButton | Qt.MiddleButton | Qt.RightButton
                    hoverEnabled: true
                    onClicked: {
                        if (mouse.button === Qt.MiddleButton) {
                            root.closeAt(index)
                        } else if (mouse.button === Qt.RightButton) {
                            root.contextIndex = index
                            contextMenu.popup()
                        } else {
                            root.selectAt(index)
                        }
                    }
                    onDoubleClicked: {
                        root.revealInExplorer(index)
                    }
                }
            }
        }
    }

    Menu {
        id: contextMenu
        MenuItem {
            text: "Close"
            onTriggered: root.closeAt(root.contextIndex)
        }
        MenuItem {
            text: "Close Others"
            onTriggered: root.closeOthers(root.contextIndex)
        }
        MenuItem {
            text: "Close All"
            onTriggered: root.closeAllTabs()
        }
        MenuSeparator {}
        MenuItem {
            text: "Copy Path"
            onTriggered: root.copyPath(root.contextIndex)
        }
        MenuItem {
            text: "Reveal in Explorer"
            onTriggered: root.revealInExplorer(root.contextIndex)
        }
        MenuSeparator {}
        MenuItem {
            text: "Save"
            enabled: windowRef !== null && windowRef.activeTab !== ""
            onTriggered: {
                if (windowRef) {
                    windowRef.saveActive()
                }
            }
        }
    }

    Rectangle {
        id: plusBtn
        anchors.right: parent.right
        anchors.rightMargin: 6
        anchors.verticalCenter: parent.verticalCenter
        width: 24
        height: 24
        radius: 4
        color: plusArea.containsMouse ? "#21262d" : "transparent"
        Text {
            anchors.centerIn: parent
            text: "+"
            color: "#8b949e"
            font.pixelSize: 16
        }
        MouseArea {
            id: plusArea
            anchors.fill: parent
            hoverEnabled: true
            onClicked: {
                if (windowRef) {
                    windowRef.paletteVisible = true
                    windowRef.statusMessage = "Command palette - type a file name to open"
                }
            }
        }
        ToolTip.visible: plusArea.containsMouse
        ToolTip.text: "Open file (Ctrl+P)"
    }

    // Empty state hint when no tabs are open
    Text {
        anchors.left: parent.left
        anchors.leftMargin: 14
        anchors.verticalCenter: parent.verticalCenter
        visible: root.tabsSource().length === 0
        text: "No editors open - press Ctrl+P to find a file"
        color: "#484f58"
        font.pixelSize: 11
        font.italic: true
    }

    Rectangle {
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        height: 1
        color: "#21262d"
    }
}