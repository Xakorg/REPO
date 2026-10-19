import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtWebEngine 1.10

Rectangle {
    id: root
    color: "#0d1117"

    property var windowRef: null
    property string entryPath: ""
    property int shotCount: 0
    property string lastShot: ""
    property string lastError: ""
    property bool inspectMode: false
    property string consoleOutput: ""

    // ------------------------------------------------------------------
    // Entry point resolution. The preview is a real Chromium view
    // pointed at a real file in the workspace (or a real generated
    // page describing why nothing could be previewed). Nothing here
    // fabricates application output.
    // ------------------------------------------------------------------
    function resolveEntry() {
        var ws = XakFsEngine.rootPath
        if (!ws || ws.length === 0) {
            return ""
        }
        var configured = XakSettingsEngine.entryPoint
        if (configured && configured.length > 0) {
            var candidate = /[\\/]/.test(configured) ? configured : ws + "/" + configured
            if (XakFsEngine.exists(candidate)) {
                return candidate
            }
        }
        var fallbacks = ["index.html", "public/index.html", "src/index.html", "dist/index.html"]
        for (var i = 0; i < fallbacks.length; ++i) {
            var full = ws + "/" + fallbacks[i]
            if (XakFsEngine.exists(full)) {
                return full
            }
        }
        return ""
    }

    function fileUrl(path) {
        var clean = path.replace(/\\/g, "/")
        if (clean.charAt(0) !== "/") {
            clean = "/" + clean
        }
        return "file://" + clean
    }

    function noEntryHtml() {
        var ws = XakFsEngine.rootPath
        var body = "<!doctype html><html><head><meta charset=\"utf-8\">"
                 + "<style>body{background:#0d1117;color:#c9d1d9;font-family:monospace;padding:40px}"
                 + "h1{color:#3b82f6;font-size:18px}code{color:#7ee787}"
                 + "li{margin:6px 0;color:#8b949e}</style></head><body>"
                 + "<h1>Xakcode Preview</h1>"
                 + "<p>No previewable entry point was found in this workspace.</p>"
                 + "<p>Workspace: <code>" + (ws.length > 0 ? ws : "(none opened)") + "</code></p>"
                 + "<ul>"
                 + "<li>Set an entry point under Settings &gt; Workspace.</li>"
                 + "<li>Or add one of: index.html, public/index.html, src/index.html, dist/index.html.</li>"
                 + "<li>Preview executes real files through the embedded Chromium engine.</li>"
                 + "</ul></body></html>"
        return body
    }

    function refresh() {
        entryPath = resolveEntry()
        lastError = ""
        if (entryPath.length === 0) {
            preview.loadHtml(noEntryHtml(), fileUrl(XakFsEngine.rootPath.length > 0 ? XakFsEngine.rootPath : "/"))
            if (windowRef) {
                windowRef.statusMessage = "Preview: no entry point found"
            }
            return
        }
        preview.url = fileUrl(entryPath)
        if (windowRef) {
            windowRef.statusMessage = "Preview: " + XakFsEngine.fileName(entryPath)
        }
    }

    function reloadPreview() {
        if (entryPath.length > 0) {
            preview.reload()
        } else {
            refresh()
        }
    }

    // ------------------------------------------------------------------
    // Screenshots: real grabToImage of the live item surface, persisted
    // to <workspace>/.xakcode/screenshots so the artifact survives
    // restarts. saveToFile() reports failure and is surfaced, never
    // silently swallowed.
    // ------------------------------------------------------------------
    function captureScreenshot() {
        if (XakFsEngine.rootPath.length === 0) {
            lastError = "Open a workspace before taking screenshots."
            return
        }
        preview.grabToImage(function (result) {
            var dir = XakFsEngine.rootPath + "/.xakcode/screenshots"
            XakFsEngine.createDir(dir)
            var stamp = new Date().toISOString().replace(/[:.]/g, "-")
            var target = dir + "/preview-" + stamp + ".png"
            var saved = result.saveToFile(fileUrl(target))
            shotCount = shotCount + 1
            lastShot = target
            if (saved) {
                lastError = ""
                if (windowRef) {
                    windowRef.statusMessage = "Screenshot saved: " + XakFsEngine.fileName(target)
                }
            } else {
                lastError = "Could not write screenshot to " + target
            }
        })
    }

    function toggleDevTools() {
        inspectMode = !inspectMode
        preview.runJavaScript(
            "document.body.style.outline = '" + (inspectMode ? "1px dashed #e3b341" : "none") + "'",
            function (result) {}
        )
    }

    function copyUrl() {
        urlClipboard.text = preview.url.toString()
        urlClipboard.selectAll()
        urlClipboard.copy()
    }

    function evaluate(expression) {
        preview.runJavaScript(expression, function (result) {
            consoleOutput = String(result)
        })
    }

    Connections {
        target: preview
        function onLoadingChanged(loadRequest) {
            if (loadRequest.status === WebEngineView.LoadStartedStatus) {
                root.lastError = ""
            } else if (loadRequest.status === WebEngineView.LoadFailedStatus) {
                // Chromium reports DNS / missing-file failures here.
                root.lastError = loadRequest.errorString
                if (root.windowRef) {
                    root.windowRef.statusMessage = "Preview load failed: " + loadRequest.errorString
                }
            }
        }
    }

    Component.onCompleted: refresh()

    TextInput { id: urlClipboard; visible: false; x: -9999; width: 1; height: 1 }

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
                Rectangle {
                    Layout.preferredWidth: 8
                    Layout.preferredHeight: 8
                    radius: 4
                    color: preview.loading ? "#e3b341" : "#39d353"
                }
                Text {
                    text: "LIVE"
                    color: "#39d353"
                    font.pixelSize: 9
                    font.bold: true
                    font.letterSpacing: 1
                }
                Text {
                    text: root.entryPath.length > 0 ? root.entryPath : "(no entry point)"
                    color: "#8b949e"
                    font.pixelSize: 11
                    font.family: "monospace"
                    elide: Text.ElideMiddle
                    Layout.fillWidth: true
                }
                Text {
                    text: preview.loading ? "loading " + Math.round(preview.loadProgress) + "%" : "idle"
                    color: "#484f58"
                    font.pixelSize: 10
                }
                Button {
                    text: "Refresh"
                    onClicked: root.reloadPreview()
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Screenshot"
                    onClicked: root.captureScreenshot()
                    background: Rectangle { color: parent.hovered ? "#1f6f3f" : "#1a5c34"; radius: 4 }
                    contentItem: Text { text: parent.text; color: "#ffffff"; font.pixelSize: 11 }
                }
                Button {
                    text: root.inspectMode ? "Inspect: on" : "Inspect"
                    onClicked: root.toggleDevTools()
                    background: Rectangle { color: root.inspectMode ? "#3a2f14" : (parent.hovered ? "#21262d" : "#1f242c"); radius: 4; border.color: root.inspectMode ? "#e3b341" : "#30363d" }
                    contentItem: Text { text: parent.text; color: root.inspectMode ? "#e3b341" : "#c9d1d9"; font.pixelSize: 11 }
                }
                Button {
                    text: "Open in Browser"
                    onClicked: {
                        if (root.windowRef && root.entryPath.length > 0) {
                            root.windowRef.setBottom("browser")
                        }
                    }
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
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
                text: "Load error: " + root.lastError
                color: "#ffa198"
                font.pixelSize: 11
            }
        }

        // The live engine
        WebEngineView {
            id: preview
            Layout.fillWidth: true
            Layout.fillHeight: true
            backgroundColor: "#0d1117"
            settings.javascriptEnabled: true
            settings.localContentCanAccessRemoteUrls: false
            settings.localContentCanAccessFileUrls: true

            onNewViewRequested: function (request) {
                // Preview never spawns popups; route to the browser panel instead.
                root.lastError = "Popup blocked in preview: " + request.requestedUrl
            }
        }
    }

    // Console / evaluation strip
    Rectangle {
        id: consoleBox
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        height: consoleVisible ? 60 : 22
        color: "#0f141a"
        property bool consoleVisible: false
        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 4
            spacing: 2
            RowLayout {
                Layout.fillWidth: true
                spacing: 6
                Text {
                    text: consoleBox.consoleVisible ? "CONSOLE (click to collapse)" : "CONSOLE (click to expand)"
                    color: "#6e7681"
                    font.pixelSize: 10
                    font.family: "monospace"
                    MouseArea {
                        anchors.fill: parent
                        onClicked: consoleBox.consoleVisible = !consoleBox.consoleVisible
                    }
                }
                Item { Layout.fillWidth: true }
                Text {
                    text: root.shotCount + " screenshot(s)"
                    color: "#484f58"
                    font.pixelSize: 10
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                visible: consoleBox.consoleVisible
                spacing: 6
                TextField {
                    id: evalField
                    Layout.fillWidth: true
                    placeholderText: "Evaluate JavaScript in the previewed page"
                    placeholderTextColor: "#484f58"
                    color: "#c9d1d9"
                    font.pixelSize: 11
                    font.family: "monospace"
                    background: Rectangle { color: "#0d1117"; radius: 4; border.color: evalField.activeFocus ? "#3b82f6" : "#30363d" }
                    Keys.onReturnPressed: root.evaluate(text)
                }
                Button {
                    text: "Run"
                    onClicked: root.evaluate(evalField.text)
                    background: Rectangle { color: parent.hovered ? "#21262d" : "#1f242c"; radius: 4; border.color: "#30363d" }
                    contentItem: Text { text: parent.text; color: "#c9d1d9"; font.pixelSize: 11 }
                }
                Text {
                    text: root.consoleOutput
                    color: "#7ee787"
                    font.pixelSize: 10
                    font.family: "monospace"
                    elide: Text.ElideRight
                    Layout.maximumWidth: 300
                }
            }
        }
    }
}
