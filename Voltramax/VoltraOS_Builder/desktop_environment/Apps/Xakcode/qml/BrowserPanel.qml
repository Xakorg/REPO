import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtWebEngine 1.10

Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property string address: "https://www.google.com"
    property var history: []
    property int historyIndex: -1
    property string pageTitle: ""
    property string lastError: ""
    property bool bookmarksVisible: false
    property bool historyVisible: false
    property var bookmarks: []
    property real zoomLevel: 1.0
    property string homeUrl: "https://www.google.com"

    function normalize(input) {
        var text = input.trim()
        if (text.length === 0) {
            return homeUrl
        }
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
            return text
        }
        if (/^localhost(:\d+)?(\/|$)/.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)) {
            return "http://" + text
        }
        if (text.indexOf(" ") < 0 && text.indexOf(".") > 0) {
            return "https://" + text
        }
        return "https://www.google.com/search?q=" + encodeURIComponent(text)
    }

    function navigate(input, record) {
        var url = normalize(input)
        address = url
        view.url = url
        if (record !== false) {
            pushHistory(url)
        }
        if (windowRef) {
            windowRef.statusMessage = "Browsing " + url
        }
    }

    function pushHistory(url) {
        if (historyIndex >= 0 && history[historyIndex] === url) {
            return
        }
        var trimmed = history.slice(0, historyIndex + 1)
        trimmed.push(url)
        history = trimmed
        historyIndex = trimmed.length - 1
    }

    function goBack() {
        if (view.canGoBack) {
            view.goBack()
        } else if (historyIndex > 0) {
            historyIndex = historyIndex - 1
            navigate(history[historyIndex], false)
        }
    }

    function goForward() {
        if (view.canGoForward) {
            view.goForward()
        } else if (historyIndex < history.length - 1) {
            historyIndex = historyIndex + 1
            navigate(history[historyIndex], false)
        }
    }

    function reloadPage() {
        if (address.length === 0) {
            navigate(homeUrl)
        } else {
            view.reload()
        }
    }

    function openExternal() {
        var target = view.url.toString()
        if (target.length > 0) {
            Qt.openUrlExternally(target)
        }
    }

    function toggleBookmark() {
        var current = view.url.toString()
        if (current.length === 0) {
            return
        }
        var list = bookmarks.slice()
        var idx = list.indexOf(current)
        if (idx >= 0) {
            list.splice(idx, 1)
        } else {
            list.push(current)
        }
        bookmarks = list
    }

    function isBookmarked() {
        return bookmarks.indexOf(view.url.toString()) >= 0
    }

    function clearHistory() {
        history = []
        historyIndex = -1
    }

    function zoomBy(delta) {
        zoomLevel = Math.max(0.25, Math.min(4.0, zoomLevel + delta))
        view.zoomFactor = zoomLevel
    }

    function resetZoom() {
        zoomLevel = 1.0
        view.zoomFactor = 1.0
    }

    Connections {
        target: view
        function onLoadingChanged(loadRequest) {
            if (loadRequest.status === WebEngineView.LoadStartedStatus) {
                root.lastError = ""
            } else if (loadRequest.status === WebEngineView.LoadFailedStatus) {
                root.lastError = loadRequest.errorString
            } else if (loadRequest.status === WebEngineView.LoadSucceededStatus) {
                root.address = view.url.toString()
                root.pageTitle = view.title
                if (root.historyIndex < 0) {
                    root.pushHistory(root.address)
                }
            }
        }
        function onTitleChanged() {
            root.pageTitle = view.title
        }
        function onUrlChanged() {
            if (view.url.toString().length > 0) {
                root.address = view.url.toString()
            }
        }
    }

    Component.onCompleted: navigate(homeUrl)

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Navigation toolbar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 36
            color: "#161b22"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 8
                anchors.rightMargin: 8
                spacing: 6

                Button {
                    text: "<"
                    enabled: view.canGoBack || historyIndex > 0
                    onClicked: root.goBack()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: parent.enabled ? "#c9d1d9" : "#484f58"; font.pixelSize: 13; font.bold: true; horizontalAlignment: Text.AlignHCenter }
                }
                Button {
                    text: ">"
                    enabled: view.canGoForward || historyIndex < history.length - 1
                    onClicked: root.goForward()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: parent.enabled ? "#c9d1d9" : "#484f58"; font.pixelSize: 13; font.bold: true; horizontalAlignment: Text.AlignHCenter }
                }
                Button {
                    text: view.loading ? "X" : "R"
                    onClicked: view.loading ? view.stop() : root.reloadPage()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; horizontalAlignment: Text.AlignHCenter }
                }
                Button {
                    text: "H"
                    onClicked: root.navigate(root.homeUrl)
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12; horizontalAlignment: Text.AlignHCenter }
                }

                TextField {
                    id: addressField
                    Layout.fillWidth: true
                    Layout.preferredHeight: 24
                    text: root.address
                    placeholderText: "Enter URL or search terms"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 12
                    leftPadding: 8
                    selectByMouse: true
                    onAccepted: root.navigate(text)
                    onActiveFocusChanged: if (activeFocus) selectAll()
                    background: Rectangle {
                        color: "#0d1117"
                        radius: 12
                        border.color: addressField.activeFocus ? "#3b82f6" : "#30363d"
                    }
                }

                Button {
                    text: root.isBookmarked() ? "*" : "+"
                    onClicked: root.toggleBookmark()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: root.isBookmarked() ? "#e3b341" : "#c9d1d9"; font.pixelSize: 12 }
                }
                Button {
                    text: "History"
                    onClicked: { root.historyVisible = !root.historyVisible; root.bookmarksVisible = false }
                    background: Rectangle { color: root.historyVisible ? "#21262d" : (parent.hovered ? "#21262d" : "#1f242c"); radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "-"
                    onClicked: root.zoomBy(-0.1)
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12 }
                }
                Text {
                    text: Math.round(root.zoomLevel * 100) + "%"
                    color: "#6e7681"
                    font.pixelSize: 10
                }
                Button {
                    text: "+"
                    onClicked: root.zoomBy(0.1)
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 12 }
                }
                Button {
                    text: "Open"
                    onClicked: root.openExternal()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
            }
        }

        // Progress bar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 2
            color: "#0d1117"
            Rectangle {
                height: parent.height
                width: view.loading ? parent.width * (view.loadProgress / 100.0) : 0
                color: "#3b82f6"
                Behavior on width { NumberAnimation { duration: 80 } }
            }
        }

        // Error banner
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: root.lastError.length > 0 ? 24 : 0
            visible: root.lastError.length > 0
            color: "#2b1517"
            Text {
                anchors.left: parent.left
                anchors.leftMargin: 10
                anchors.verticalCenter: parent.verticalCenter
                text: "Navigation failed: " + root.lastError
                color: "#ffa198"
                font.pixelSize: 11
                elide: Text.ElideRight
                width: parent.width - 20
            }
        }

        // Content row: web view + optional side panel
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            WebEngineView {
                id: view
                Layout.fillWidth: true
                Layout.fillHeight: true
                backgroundColor: "#ffffff"
                settings.javascriptEnabled: true
                settings.pluginsEnabled: false

                onNewViewRequested: function (request) {
                    // Single-tab browser: new windows navigate in place.
                    root.navigate(request.requestedUrl.toString())
                }
            }

            // History / bookmarks side panel
            Rectangle {
                Layout.preferredWidth: (root.historyVisible || root.bookmarksVisible) ? 260 : 0
                Layout.fillHeight: true
                visible: root.historyVisible || root.bookmarksVisible
                color: "#11151a"
                border.color: "#21262d"

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 6
                    spacing: 6

                    RowLayout {
                        Layout.fillWidth: true
                        Text {
                            text: root.historyVisible ? "HISTORY" : "BOOKMARKS"
                            color: "#8b949e"
                            font.pixelSize: 10
                            font.bold: true
                            font.letterSpacing: 1
                        }
                        Item { Layout.fillWidth: true }
                        Button {
                            text: "Clear"
                            visible: root.historyVisible
                            onClicked: root.clearHistory()
                            background: Rectangle { color: parent.hovered ? "#21262d" : "transparent"; radius: 4; border.color: "#30363d" }
                            contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                        }
                        Button {
                            text: root.historyVisible ? "Bookmarks" : "History"
                            onClicked: {
                                var wasHistory = root.historyVisible
                                root.historyVisible = !wasHistory
                                root.bookmarksVisible = wasHistory
                            }
                            background: Rectangle { color: parent.hovered ? "#21262d" : "transparent"; radius: 4; border.color: "#30363d" }
                            contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 10 }
                        }
                    }

                    ListView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        clip: true
                        model: root.historyVisible ? root.history : root.bookmarks
                        ScrollBar.vertical: ScrollBar {}
                        spacing: 1
                        delegate: Rectangle {
                            width: parent.width
                            height: 26
                            color: entryMouse.containsMouse ? "#1c2128" : "transparent"
                            Text {
                                anchors.left: parent.left
                                anchors.leftMargin: 6
                                anchors.right: parent.right
                                anchors.rightMargin: 6
                                anchors.verticalCenter: parent.verticalCenter
                                text: modelData
                                color: (root.historyVisible && index === root.historyIndex) ? "#e8edf2" : "#8b949e"
                                font.pixelSize: 10
                                font.family: "monospace"
                                elide: Text.ElideMiddle
                            }
                            MouseArea {
                                id: entryMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: {
                                    if (root.historyVisible) {
                                        root.historyIndex = index
                                    }
                                    root.navigate(modelData, false)
                                }
                            }
                        }
                        Text {
                            anchors.centerIn: parent
                            visible: root.historyVisible ? root.history.length === 0 : root.bookmarks.length === 0
                            text: root.historyVisible ? "No history yet" : "No bookmarks yet"
                            color: "#484f58"
                            font.pixelSize: 12
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "This panel drives the same embedded Chromium engine used by the Preview panel. Navigation performs real network requests."
                        color: "#484f58"
                        font.pixelSize: 10
                        wrapMode: Text.WordWrap
                    }
                }
            }
        }

        // Status strip
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 22
            color: "#0f141a"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 10
                anchors.rightMargin: 10
                spacing: 12
                Text {
                    text: root.pageTitle.length > 0 ? root.pageTitle : "(untitled)"
                    color: "#8b949e"
                    font.pixelSize: 10
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }
                Text {
                    text: root.history.length + " visited"
                    color: "#484f58"
                    font.pixelSize: 10
                }
                Text {
                    text: "zoom " + Math.round(root.zoomLevel * 100) + "%"
                    color: "#484f58"
                    font.pixelSize: 10
                }
            }
        }
    }
}
