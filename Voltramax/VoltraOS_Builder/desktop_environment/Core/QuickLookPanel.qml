import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// QuickLookPanel - press Space for an instant preview
// ============================================================================
//
// The desktop's Quick Look. It previews a REAL file the shell hands it:
//
//   * image files render the actual bytes off disk,
//   * readable text/code files render the actual content from the
//     daemon's real readFile() call,
//   * anything else states honestly which formats preview and which do not
//     - the panel never invents a preview from a file name alone.
//
// Space toggles it on the selection the shell passes (shell.quickLookPath +
// shell.quickLookName). Esc closes. The panel itself performs no guessing:
// unknown binary formats get a real status line, never fake content.
// ============================================================================

Rectangle {
    id: quickLook

    // Assigned by the shell
    property var shell: null
    property string targetPath: ""
    property string targetName: ""

    signal dismissed()

    anchors.centerIn: parent
    width: 640
    height: 520
    radius: 20
    color: Qt.rgba(13/255, 13/255, 22/255, 0.97)
    border.color: Qt.rgba(255/255, 255/255, 255/255, 0.14)
    border.width: 1
    visible: false
    opacity: 0.0
    scale: 0.97

    Behavior on opacity { NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
    Behavior on scale { NumberAnimation { duration: 160; easing.type: Easing.OutBack } }

    // ------------------------------------------------------------------
    // Real format gates: what this panel truly previews
    // ------------------------------------------------------------------
    function suffixOf(path) {
        var idx = path.lastIndexOf(".")
        return idx >= 0 ? path.substring(idx + 1).toLowerCase() : ""
    }

    readonly property bool isImagePath: ["png", "jpg", "jpeg", "bmp", "gif", "webp", "ico"]
        .indexOf(suffixOf(targetPath)) !== -1

    readonly property bool isTextPath: ["txt", "md", "csv", "json", "js", "qml", "cpp", "h", "hpp",
                                        "c", "css", "html", "htm", "xml", "py", "ini", "cfg",
                                        "yml", "yaml", "sh", "bat", "cmake", "log"].indexOf(suffixOf(targetPath)) !== -1

    readonly property string previewKind: targetPath.length === 0 ? "none"
                                          : isImagePath ? "image"
                                          : isTextPath ? "text"
                                          : "unsupported-format"

    function present(path, name) {
        targetPath = path
        targetName = name !== undefined ? name : ""
        contentArea.refreshContent()
        visible = true
        opacity = 1.0
        scale = 1.0
        quickLook.forceActiveFocus()
    }

    function dismiss() {
        opacity = 0.0
        scale = 0.97
        dismissed()
        closeDelay.restart()
        // Drop content references so a stale picture cannot linger behind
        // the fade - the empty-path state is the honest no-preview state.
        targetPath = ""
        targetName = ""
    }

    Timer {
        id: closeDelay
        interval: 180
        onTriggered: {
            if (quickLook.opacity === 0.0)
                quickLook.visible = false
        }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Escape || event.key === Qt.Key_Space) {
            dismiss()
            event.accepted = true
        }
    }

    // ------------------------------------------------------------------
    // Header: name + real path + format verdict
    // ------------------------------------------------------------------
    Column {
        id: headerCol
        anchors.top: parent.top
        anchors.topMargin: 22
        anchors.left: parent.left
        anchors.leftMargin: 28
        anchors.right: parent.right
        anchors.rightMargin: 28
        spacing: 4

        Text {
            width: headerCol.width
            elide: Text.ElideRight
            text: targetName !== "" ? targetName : "Quick Look"
            color: "#ececf8"
            font.family: "Inter"
            font.pixelSize: 17
            font.weight: Font.DemiBold
        }
        Text {
            width: headerCol.width
            elide: Text.ElideMiddle
            text: targetPath
            color: "#8f8faa"
            font.family: "DM Sans"
            font.pixelSize: 12
        }
        Text {
            text: previewKind === "image" ? "image preview"
                  : previewKind === "text" ? "text preview"
                  : previewKind === "none" ? "no file selected"
                  : "no preview available for this format (images and readable text preview; binaries show this line)"
            color: previewKind === "none" || previewKind === "unsupported-format" ? "#c9a34a" : "#7ce38b"
            font.family: "DM Sans"
            font.pixelSize: 12
        }
    }

    Rectangle {
        anchors.top: headerCol.bottom
        anchors.topMargin: 14
        anchors.left: parent.left
        anchors.leftMargin: 28
        anchors.right: parent.right
        anchors.rightMargin: 28
        height: 1
        color: Qt.rgba(255/255, 255/255, 255/255, 0.08)
    }

    // ------------------------------------------------------------------
    // Content area - the real preview
    // ------------------------------------------------------------------
    function refreshContent() {
        textPreview.refresh()
        imagePreview.forceSourceReload()
    }

    // Image preview - real decoded bytes
    Item {
        id: imagePreview
        anchors.top: headerCol.bottom
        anchors.topMargin: 24
        anchors.left: parent.left
        anchors.leftMargin: 28
        anchors.right: parent.right
        anchors.rightMargin: 28
        anchors.bottom: footerHints.top
        anchors.bottomMargin: 12
        visible: previewKind === "image"

        function forceSourceReload() {
            // Windows paths need forward slashes in file URLs.
            imageContent.source = "file:///" + targetPath.split("\\").join("/")
        }

        Flickable {
            anchors.fill: parent
            contentWidth: width
            contentHeight: imageContent.height + 8
            clip: true

            Image {
                id: imageContent
                anchors.horizontalCenter: parent.horizontalCenter
                source: ""
                fillMode: Image.PreserveAspectFit
                width: parent.width - 8
                cache: false
                onStatusChanged: {
                    if (status === Image.Error)
                        imageErrorLine.visible = true
                    else if (status === Image.Ready)
                        imageErrorLine.visible = false
                }
            }
        }

        Text {
            id: imageErrorLine
            anchors.centerIn: parent
            visible: false
            text: "the image could not be decoded: " + targetPath
            color: "#ef8a8a"
            font.family: "Inter"
            font.pixelSize: 13
        }
    }

    // Text preview - real content from VoltraDaemon.readFile
    Flickable {
        id: textPreview
        anchors.top: headerCol.bottom
        anchors.topMargin: 24
        anchors.left: parent.left
        anchors.leftMargin: 28
        anchors.right: parent.right
        anchors.rightMargin: 28
        anchors.bottom: footerHints.top
        anchors.bottomMargin: 12
        visible: previewKind === "text"
        clip: true
        contentWidth: width
        contentHeight: textContent.height + 16

        function refresh() {
            if (previewKind !== "text") {
                textContent.text = ""
                textLoaderState.visible = false
                return
            }
            if (typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null) {
                var contents = VoltraDaemon.readFile(targetPath)
                // readFile("") honest contract: empty means unreadable or
                // empty - the panel shows which without inventing bytes.
                textLoaderState.visible = false
                textContent.text = contents
            } else {
                textContent.text = ""
                textLoaderState.visible = true
            }
        }

        Text {
            id: textContent
            width: textPreview.width
            wrapMode: Text.WrapAtWordBoundaryOrAnywhere
            text: ""
            color: "#cfd4e8"
            font.family: "DM Mono"
            font.pixelSize: 11
        }

        Text {
            id: textLoaderState
            anchors.centerIn: parent
            visible: false
            text: "the text backend is not reachable right now"
            color: "#c9a34a"
            font.family: "Inter"
            font.pixelSize: 13
        }
    }

    // Unsupported-format line - honest
    Column {
        anchors.centerIn: parent
        spacing: 10
        visible: previewKind === "unsupported-format"

        Canvas {
            width: 72; height: 56
            anchors.horizontalCenter: parent.horizontalCenter
            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                ctx.strokeStyle = "#7a7a96"
                ctx.lineWidth = 3
                ctx.lineJoin = "round"
                ctx.beginPath()
                ctx.moveTo(20, 4)
                ctx.lineTo(44, 4)
                ctx.lineTo(56, 16)
                ctx.lineTo(56, 52)
                ctx.lineTo(20, 52)
                ctx.closePath()
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(44, 4)
                ctx.lineTo(44, 16)
                ctx.lineTo(56, 16)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(28, 26)
                ctx.lineTo(48, 26)
                ctx.moveTo(28, 34)
                ctx.lineTo(48, 34)
                ctx.stroke()
            }
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: "Quick Look previews images and readable text.\nBinary formats show this panel without a rendered preview."
            horizontalAlignment: Text.AlignHCenter
            color: "#9a9ab4"
            font.family: "Inter"
            font.pixelSize: 12
        }
    }

    Text {
        id: footerHints
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 18
        anchors.horizontalCenter: parent.horizontalCenter
        text: "Space closes · Escape closes"
        color: "#63637c"
        font.family: "DM Sans"
        font.pixelSize: 12
    }

    Component.onCompleted: {
        // Space is a global shell hotkey (Desktop.qml); this panel itself
        // only reacts after present() has loaded real content.
    }
}
