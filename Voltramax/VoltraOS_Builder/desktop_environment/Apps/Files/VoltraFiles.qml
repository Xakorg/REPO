import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtQuick.Window 2.15

Window {
    id: fileManagerWindow
    width: 1400
    height: 900
    visible: true
    title: "VoltraFiles"
    color: "transparent"
    
    flags: Qt.Window | Qt.FramelessWindowHint

    // Glassmorphism Window Background
    Rectangle {
        id: bgBlur
        anchors.fill: parent
        color: Qt.rgba(20/255, 20/255, 25/255, 0.85)
        radius: 12
        border.color: "#33FFFFFF"
        border.width: 1

        // Drag Area (Title Bar)
        MouseArea {
            id: dragArea
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            height: 40
            cursorShape: Qt.OpenHandCursor
            property point startPos: Qt.point(0, 0)
            
            onPressed: { cursorShape = Qt.ClosedHandCursor; startPos = Qt.point(mouse.x, mouse.y) }
            onPositionChanged: {
                if (pressed) {
                    fileManagerWindow.x += mouse.x - startPos.x
                    fileManagerWindow.y += mouse.y - startPos.y
                }
            }
            onReleased: { cursorShape = Qt.OpenHandCursor }
        }

        // Window Controls (Top Left)
        Row {
            anchors.left: parent.left
            anchors.top: parent.top
            anchors.leftMargin: 20
            anchors.topMargin: 15
            spacing: 10
            
            Rectangle { width: 14; height: 14; radius: 7; color: "#FF5F56"; MouseArea { anchors.fill: parent; onClicked: fileManagerWindow.close() } } // Close
            Rectangle { width: 14; height: 14; radius: 7; color: "#FFBD2E"; MouseArea { anchors.fill: parent; onClicked: fileManagerWindow.showMinimized() } } // Minimize
            Rectangle { width: 14; height: 14; radius: 7; color: "#27C93F"; MouseArea { anchors.fill: parent; onClicked: fileManagerWindow.visibility = (fileManagerWindow.visibility === Window.Maximized) ? Window.Windowed : Window.Maximized } } // Maximize
        }
        
        // Navigation Bar
        RowLayout {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.leftMargin: 100
            anchors.topMargin: 10
            anchors.rightMargin: 20
            height: 40
            spacing: 15
            
            // Back Button
            Rectangle {
                width: 30; height: 30; radius: 15; color: "#22FFFFFF"
                Text { anchors.centerIn: parent; text: "◀"; color: "white" }
                MouseArea { anchors.fill: parent; onClicked: VoltraDaemon.fileSystem.navigateUp() }
            }
            
            // Path Breadcrumbs
            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: 30
                radius: 15
                color: "#11FFFFFF"
                border.color: "#22FFFFFF"
                
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 15
                    text: VoltraDaemon.fileSystem.currentPath
                    color: "white"
                    font.family: "Inter"
                    font.pixelSize: 13
                }
            }
            
            // Xak AI Organize Button
            Rectangle {
                id: xakOrganizeBtn
                width: 140; height: 30; radius: 15
                color: "#11FFFFFF"
                border.color: "#FFD700" // Glowing yellow border
                
                RowLayout {
                    anchors.centerIn: parent
                    spacing: 5
                    Text { text: "AI"; font.pixelSize: 12; color: "#FFD700"; font.bold: true }
                    Text { text: "Organize"; color: "#FFD700"; font.family: "Inter"; font.bold: true; font.pixelSize: 12 }
                }
                
                MouseArea {
                    anchors.fill: parent
                    onClicked: {
                        xakOrganizeBtn.opacity = 0.5
                        VoltraDaemon.fileSystem.xakAutoOrganize()
                    }
                }
                
                Connections {
                    target: VoltraDaemon.fileSystem
                    function onAiOrganizationComplete(summary) {
                        xakOrganizeBtn.opacity = 1.0
                        console.log(summary)
                    }
                }
            }

            // New Folder
            Rectangle {
                width: 110; height: 30; radius: 15
                color: "#11FFFFFF"
                border.color: "#55FFFFFF"
                Text { anchors.centerIn: parent; text: "New Folder"; color: "white"; font.family: "Inter"; font.pixelSize: 12 }
                MouseArea {
                    anchors.fill: parent
                    onClicked: { namePrompt.mode = "newFolder"; namePrompt.fieldText = "New Folder"; namePrompt.openPrompt() }
                }
            }
        }

        // Main Layout (Sidebar + Grid View + Preview Pane)
        RowLayout {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.topMargin: 60
            spacing: 0
            
            // 1. Sidebar
            Rectangle {
                Layout.preferredWidth: 220
                Layout.fillHeight: true
                color: "transparent"
                border.color: "#11FFFFFF"
                
                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 15
                    spacing: 10
                    
                    Text { text: "FAVORITES"; color: "#66FFFFFF"; font.family: "Inter"; font.pixelSize: 11; font.bold: true }
                    
                    ListModel {
                        id: sidebarModel
                        ListElement { name: "Home"; icon: "H" }
                        ListElement { name: "Documents"; icon: "D" }
                        ListElement { name: "Downloads"; icon: "L" }
                        ListElement { name: "Pictures"; icon: "P" }
                    }
                    
                    Repeater {
                        model: sidebarModel
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 36
                            radius: 8
                            color: sbMouse.containsMouse ? "#22FFFFFF" : "transparent"
                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 10
                                spacing: 10
                                Text { text: model.icon; font.pixelSize: 14; color: "#CCFFFFFF" }
                                Text { text: model.name; color: "white"; font.family: "Inter"; font.pixelSize: 14 }
                            }
                            MouseArea {
                                id: sbMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: {
                                    if (model.name === "Home") VoltraDaemon.fileSystem.currentPath = VoltraDaemon.fileSystem.homePath()
                                    else if (model.name === "Documents") VoltraDaemon.fileSystem.currentPath = VoltraDaemon.fileSystem.documentsPath()
                                    else if (model.name === "Downloads") VoltraDaemon.fileSystem.currentPath = VoltraDaemon.fileSystem.downloadsPath()
                                    else if (model.name === "Pictures") VoltraDaemon.fileSystem.currentPath = VoltraDaemon.fileSystem.picturesPath()
                                }
                            }
                        }
                    }
                    
                    Item { Layout.fillHeight: true } // Spacer
                    
                    // Storage Indicator
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 80
                        radius: 12
                        color: "#11FFFFFF"
                        
                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 15
                            spacing: 5
                            Text { text: "Storage"; color: "white"; font.family: "Inter"; font.bold: true; font.pixelSize: 13 }
                            Rectangle {
                                Layout.fillWidth: true
                                height: 6; radius: 3; color: "#33FFFFFF"
                                Rectangle { width: parent.width * (VoltraDaemon !== null && VoltraDaemon.metrics !== null && VoltraDaemon.metrics.storageTotal > 0 ? VoltraDaemon.metrics.storageUsed / VoltraDaemon.metrics.storageTotal : 0); height: parent.height; radius: 3; color: "#a855f7" }
                            }
                            Text { text: VoltraDaemon !== null && VoltraDaemon.metrics !== null ? (Math.round(VoltraDaemon.metrics.storageUsed * 10) / 10 + " / " + Math.round(VoltraDaemon.metrics.storageTotal * 10) / 10 + " GB used") : "storage readout unavailable"; color: "#99FFFFFF"; font.family: "Inter"; font.pixelSize: 11 }
                        }
                    }
                }
            }
            
            // Divider
            Rectangle { Layout.preferredWidth: 1; Layout.fillHeight: true; color: "#11FFFFFF" }
            
            // 2. Main Grid View
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                color: "transparent"
                
                GridView {
                    id: fileGrid
                    anchors.fill: parent
                    anchors.margins: 20
                    cellWidth: 140
                    cellHeight: 140
                    
                    // Connect directly to the C++ VoltraFileSystemModel
                    model: VoltraDaemon.fileSystem
                    
                    property int selectedIndex: -1
                    
                    delegate: Rectangle {
                        width: 120
                        height: 120
                        radius: 12
                        color: fileGrid.selectedIndex === index ? "#33a855f7" : (fileMouse.containsMouse ? "#11FFFFFF" : "transparent")
                        border.color: fileGrid.selectedIndex === index ? "#a855f7" : "transparent"
                        
                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 10
                            spacing: 10
                            
                            Text {
                                Layout.alignment: Qt.AlignHCenter
                                text: model.fileIcon
                                font.pixelSize: 48
                            }
                            
                            Text {
                                Layout.alignment: Qt.AlignHCenter
                                Layout.fillWidth: true
                                text: model.fileName
                                color: "white"
                                font.family: "Inter"
                                font.pixelSize: 12
                                horizontalAlignment: Text.AlignHCenter
                                wrapMode: Text.Wrap
                                elide: Text.ElideRight
                                maximumLineCount: 2
                            }
                        }
                        
                        MouseArea {
                            id: fileMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            onClicked: fileGrid.selectedIndex = index
                            onDoubleClicked: {
                                if (model.fileType === "directory") {
                                    VoltraDaemon.fileSystem.openFolder(index)
                                } else if (model.fileType === "executable") {
                                    VoltraDaemon.fileSystem.executeFile(index)
                                }
                            }
                        }
                    }
                }
            }
            
            // Divider
            Rectangle { Layout.preferredWidth: 1; Layout.fillHeight: true; color: "#11FFFFFF" }
            
            // 3. Right Details Pane
            Rectangle {
                Layout.preferredWidth: 280
                Layout.fillHeight: true
                color: "transparent"
                visible: fileGrid.selectedIndex !== -1
                
                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 20
                    spacing: 20
                    
                    // Huge Preview Icon
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 200
                        radius: 12
                        color: "#11FFFFFF"
                        Text {
                            anchors.centerIn: parent
                            text: fileGrid.selectedIndex !== -1 ? VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 261) : "" // IconRole
                            font.pixelSize: 48
                            color: "white"
                        }
                    }
                    
                    // Metadata
                    ColumnLayout {
                        spacing: 8
                        Text { 
                            text: fileGrid.selectedIndex !== -1 ? VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 257) : "" // NameRole
                            color: "white"; font.family: "Inter"; font.bold: true; font.pixelSize: 18; wrapMode: Text.Wrap; Layout.fillWidth: true
                        }
                        Text { 
                            text: fileGrid.selectedIndex !== -1 ? VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 258) : "" // TypeRole
                            color: "#88FFFFFF"; font.family: "Inter"; font.pixelSize: 12
                        }
                        
                        Rectangle { Layout.fillWidth: true; height: 1; color: "#22FFFFFF"; Layout.topMargin: 10; Layout.bottomMargin: 10 }
                        
                        RowLayout {
                            Text { text: "Size:"; color: "#88FFFFFF"; font.family: "Inter"; font.pixelSize: 12; Layout.preferredWidth: 80 }
                            Text { text: fileGrid.selectedIndex !== -1 ? VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 259) : ""; color: "white"; font.family: "Inter"; font.pixelSize: 12 }
                        }
                        RowLayout {
                            Text { text: "Modified:"; color: "#88FFFFFF"; font.family: "Inter"; font.pixelSize: 12; Layout.preferredWidth: 80 }
                            Text { text: fileGrid.selectedIndex !== -1 ? VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 260) : ""; color: "white"; font.family: "Inter"; font.pixelSize: 12 }
                        }
                    }
                    
                    Item { Layout.fillHeight: true } // Push down
                    
                    // Open Action
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 40
                        radius: 8
                        color: "#a855f7"
                        Text { anchors.centerIn: parent; text: "Open"; color: "white"; font.family: "Inter"; font.bold: true }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: {
                                if (fileGrid.selectedIndex !== -1) {
                                    var type = VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 258)
                                    if (type === "directory") VoltraDaemon.fileSystem.openFolder(fileGrid.selectedIndex)
                                    else VoltraDaemon.fileSystem.executeFile(fileGrid.selectedIndex)
                                }
                            }
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Rectangle {
                            Layout.fillWidth: true; height: 34; radius: 8; color: "#22FFFFFF"
                            Text { anchors.centerIn: parent; text: "Rename"; color: "white"; font.family: "Inter"; font.pixelSize: 12 }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: {
                                    if (fileGrid.selectedIndex !== -1) {
                                        namePrompt.mode = "rename"
                                        namePrompt.fieldText = VoltraDaemon.fileSystem.data(VoltraDaemon.fileSystem.index(fileGrid.selectedIndex, 0), 257)
                                        namePrompt.openPrompt()
                                    }
                                }
                            }
                        }
                        Rectangle {
                            Layout.fillWidth: true; height: 34; radius: 8; color: "#33FF5F56"
                            Text { anchors.centerIn: parent; text: "Delete"; color: "#FFB4AF"; font.family: "Inter"; font.pixelSize: 12 }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: {
                                    if (fileGrid.selectedIndex !== -1) {
                                        VoltraDaemon.fileSystem.deleteAt(fileGrid.selectedIndex)
                                        fileGrid.selectedIndex = -1
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Simple name prompt for New Folder / Rename (real FS operations via VoltraDaemon.fileSystem)
    Popup {
        id: namePrompt
        property string mode: "newFolder"
        property alias fieldText: nameField.text
        modal: true
        focus: true
        width: 360
        height: 170
        anchors.centerIn: parent
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        background: Rectangle { color: Qt.rgba(20/255,20/255,28/255,0.96); radius: 12; border.color: "#44FFFFFF" }

        function openPrompt() { open(); nameField.forceActiveFocus(); nameField.selectAll() }
        function commit() {
            if (mode === "newFolder") VoltraDaemon.fileSystem.newFolder(nameField.text)
            else if (mode === "rename" && fileGrid.selectedIndex !== -1) VoltraDaemon.fileSystem.renameAt(fileGrid.selectedIndex, nameField.text)
            close()
        }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 16
            spacing: 10
            Text { text: namePrompt.mode === "rename" ? "Rename" : "New folder name"; color: "white"; font.family: "Inter"; font.bold: true }
            TextField {
                id: nameField
                Layout.fillWidth: true
                color: "white"
                placeholderTextColor: "#88FFFFFF"
                background: Rectangle { color: "#11FFFFFF"; radius: 8; border.color: "#33FFFFFF" }
                onAccepted: namePrompt.commit()
            }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                spacing: 8
                Button { text: "Cancel"; onClicked: namePrompt.close() }
                Button { text: "OK"; onClicked: namePrompt.commit() }
            }
        }
    }

    // --------------------------------------------------------------------
    // REAL Tools panel: content search, Xak natural-language ops, Voltra
    // document formats, executable conversion verdicts, duplicate finder.
    // Every action below calls a real backend service on VoltraDaemon.
    // --------------------------------------------------------------------
    Rectangle {
        id: toolsToggle
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.rightMargin: 20
        anchors.topMargin: 15
        width: 90; height: 30; radius: 15
        color: "#11FFFFFF"
        border.color: "#55FFFFFF"
        Text { anchors.centerIn: parent; text: "Tools"; color: "white"; font.family: "Inter"; font.pixelSize: 12 }
        MouseArea { anchors.fill: parent; onClicked: toolsPopup.open() }
        z: 5
    }

    Popup {
        id: toolsPopup
        modal: true
        focus: true
        width: 720
        height: 560
        anchors.centerIn: parent
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        background: Rectangle { color: Qt.rgba(20/255,20/255,28/255,0.97); radius: 12; border.color: "#44FFFFFF" }

        property int activeTab: 0
        property string searchQuery: ""
        property string searchRoot: VoltraDaemon.fileSystem.currentPath
        property string searchStatus: ""
        property var searchResults: []
        property string xakRequest: ""
        property string xakResult: ""
        property string fmtKind: "vdoc"
        property string fmtTitle: "Untitled"
        property string fmtResult: ""
        property string convPath: ""
        property string convResult: ""
        property string dupRoot: VoltraDaemon.fileSystem.currentPath
        property string dupStatus: ""
        property var dupGroups: []

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 16
            spacing: 10

            RowLayout {
                spacing: 6
                Repeater {
                    model: ["Search", "Xak Ops", "Formats", "Convert", "Duplicates"]
                    Rectangle {
                        width: 96; height: 28; radius: 6
                        color: toolsPopup.activeTab === index ? "#a855f7" : "#22FFFFFF"
                        Text { anchors.centerIn: parent; text: modelData; color: "white"; font.pixelSize: 11; font.bold: true }
                        MouseArea { anchors.fill: parent; onClicked: toolsPopup.activeTab = index }
                    }
                }
                Item { Layout.fillWidth: true }
                Button { text: "Close"; onClicked: toolsPopup.close() }
            }

            // Tab 0: content search
            ColumnLayout {
                visible: toolsPopup.activeTab === 0
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8
                RowLayout {
                    TextField { Layout.fillWidth: true; placeholderText: "search text"; text: toolsPopup.searchQuery; onTextChanged: toolsPopup.searchQuery = text; color: "white" }
                    TextField { Layout.preferredWidth: 220; placeholderText: "root folder"; text: toolsPopup.searchRoot; onTextChanged: toolsPopup.searchRoot = text; color: "white" }
                }
                RowLayout {
                    Button {
                        text: "Search (real)"
                        onClicked: {
                            toolsPopup.searchStatus = "searching..."
                            toolsPopup.searchResults = []
                            VoltraDaemon.fileSearch.search(toolsPopup.searchRoot, toolsPopup.searchQuery, "plain", false, "", 0, 100)
                        }
                    }
                    Button { text: "Stop"; onClicked: VoltraDaemon.fileSearch.cancel() }
                    Button { text: "Clear"; onClicked: { toolsPopup.searchResults = []; VoltraDaemon.fileSearch.clearResults() } }
                }
                Connections {
                    target: VoltraDaemon.fileSearch
                    function onResultsChanged() { toolsPopup.searchResults = VoltraDaemon.fileSearch.results }
                    function onStatusChanged() { toolsPopup.searchStatus = VoltraDaemon.fileSearch.statusLine }
                }
                Text { text: toolsPopup.searchStatus; color: "#99FFFFFF"; font.pixelSize: 11; wrapMode: Text.Wrap; Layout.fillWidth: true }
                ListView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    model: toolsPopup.searchResults
                    delegate: Rectangle {
                        width: ListView.view.width
                        height: 34
                        color: index % 2 === 0 ? "#08FFFFFF" : "transparent"
                        RowLayout {
                            anchors.fill: parent
                            anchors.margins: 6
                            Text { text: modelData.path; color: "white"; font.pixelSize: 10; elide: Text.ElideMiddle; Layout.fillWidth: true }
                            Text { text: "L" + modelData.line; color: "#a855f7"; font.pixelSize: 10 }
                        }
                    }
                }
            }

            // Tab 1: Xak natural-language ops
            ColumnLayout {
                visible: toolsPopup.activeTab === 1
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8
                TextField { Layout.fillWidth: true; placeholderText: "e.g. find all pdfs larger than 10 mb in my home"; text: toolsPopup.xakRequest; onTextChanged: toolsPopup.xakRequest = text; color: "white" }
                RowLayout {
                    Button {
                        text: "Run (stage)"
                        onClicked: { toolsPopup.xakResult = VoltraDaemon.fileOpsAssistant.handleFileRequest(toolsPopup.xakRequest, false) }
                    }
                    Button {
                        text: "Confirm pending"
                        onClicked: { toolsPopup.xakResult = VoltraDaemon.fileOpsAssistant.commitPending("delete") }
                    }
                    Button { text: "Clear"; onClicked: { VoltraDaemon.fileOpsAssistant.clearPending(); toolsPopup.xakResult = "" } }
                }
                Connections {
                    target: VoltraDaemon.fileOpsAssistant
                    function onLastActionChanged() { toolsPopup.xakResult = VoltraDaemon.fileOpsAssistant.lastActionText }
                }
                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    TextArea { text: toolsPopup.xakResult; color: "white"; readOnly: true; wrapMode: Text.Wrap; font.pixelSize: 11 }
                }
            }

            // Tab 2: Voltra formats
            ColumnLayout {
                visible: toolsPopup.activeTab === 2
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8
                RowLayout {
                    ComboBox {
                        model: VoltraDaemon.formattedDocuments.supportedKinds()
                        onCurrentTextChanged: toolsPopup.fmtKind = currentText
                    }
                    TextField { Layout.fillWidth: true; placeholderText: "title"; text: toolsPopup.fmtTitle; onTextChanged: toolsPopup.fmtTitle = text; color: "white" }
                }
                RowLayout {
                    Button {
                        text: "Create real container"
                        onClicked: { toolsPopup.fmtResult = VoltraDaemon.formattedDocuments.createDocument(toolsPopup.fmtKind, toolsPopup.fmtTitle, "") }
                    }
                    Button { text: "Refresh view"; onClicked: VoltraDaemon.fileSystem.refreshView() }
                }
                Text { text: toolsPopup.fmtResult; color: "#99FFFFFF"; font.pixelSize: 11; wrapMode: Text.Wrap; Layout.fillWidth: true }
                Text { text: "Open any .vdoc/.vsheet/.vslide/.vnote/.vart/.vmx file with the Open button to read its real container."; color: "#66FFFFFF"; font.pixelSize: 10; wrapMode: Text.Wrap; Layout.fillWidth: true }
            }

            // Tab 3: executable conversion
            ColumnLayout {
                visible: toolsPopup.activeTab === 3
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8
                TextField { Layout.fillWidth: true; placeholderText: "path to .exe/.deb/.dmg"; text: toolsPopup.convPath; onTextChanged: toolsPopup.convPath = text; color: "white" }
                RowLayout {
                    Button {
                        text: "Inspect (real magic bytes)"
                        onClicked: {
                            var r = VoltraDaemon.execConvert.inspect(toolsPopup.convPath)
                            toolsPopup.convResult = "kind=" + r.kind + "\n" + r.note + "\nwine=" + r.wineAvailable
                        }
                    }
                    Button {
                        text: "Convert to flatpak"
                        onClicked: { toolsPopup.convResult = VoltraDaemon.execConvert.convert(toolsPopup.convPath, "flatpak") }
                    }
                }
                ScrollView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    TextArea { text: toolsPopup.convResult; color: "white"; readOnly: true; wrapMode: Text.Wrap; font.pixelSize: 11 }
                }
            }

            // Tab 4: duplicate finder
            ColumnLayout {
                visible: toolsPopup.activeTab === 4
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8
                TextField { Layout.fillWidth: true; placeholderText: "root folder"; text: toolsPopup.dupRoot; onTextChanged: toolsPopup.dupRoot = text; color: "white" }
                RowLayout {
                    Button {
                        text: "Scan (real SHA-256)"
                        onClicked: { toolsPopup.dupStatus = "scanning..."; VoltraDaemon.duplicateFinder.scan(toolsPopup.dupRoot, 0, 0, "") }
                    }
                    Button { text: "Stop"; onClicked: VoltraDaemon.duplicateFinder.cancel() }
                    Button { text: "Clear"; onClicked: { VoltraDaemon.duplicateFinder.clearGroups(); toolsPopup.dupGroups = []; toolsPopup.dupStatus = "" } }
                }
                Connections {
                    target: VoltraDaemon.duplicateFinder
                    function onGroupsChanged() { toolsPopup.dupGroups = VoltraDaemon.duplicateFinder.groups }
                    function onStatusChanged() { toolsPopup.dupStatus = VoltraDaemon.duplicateFinder.statusLine }
                }
                Text { text: toolsPopup.dupStatus; color: "#99FFFFFF"; font.pixelSize: 11; wrapMode: Text.Wrap; Layout.fillWidth: true }
                ListView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    model: toolsPopup.dupGroups
                    delegate: Rectangle {
                        width: ListView.view.width
                        height: 60
                        color: "#08FFFFFF"
                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 4
                            Text { text: "group " + index + "  digest " + modelData.digest + "  wasted " + modelData.wastedBytes; color: "#a855f7"; font.pixelSize: 10 }
                            Repeater {
                                model: modelData.rows
                                Text { text: modelData.path + "  (" + modelData.size + ")"; color: "white"; font.pixelSize: 9; elide: Text.ElideMiddle }
                            }
                        }
                    }
                }
            }
        }
    }
}
