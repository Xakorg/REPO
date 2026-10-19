import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ---------------------------------------------------------------------------
// Voltraclip - PublishDialog
// ---------------------------------------------------------------------------
// Everything here talks to the engine's PublishEngine, which performs real HTTP
// against the VoltraMax server. The dialog does no networking of its own; it
// asks the engine to preflight, to start, to pause and to resume, and it renders
// the engine's own preflight report verbatim so the reason a file cannot go up
// is the engine's reason rather than a paraphrase.
//
// The poster frame is read from disk with XHR and base64-encoded here, because
// the engine hands QML a QImage rather than bytes. If that read fails the
// publish still proceeds and the dialog says, in so many words, that no poster
// was attached instead of silently sending a video that shows a placeholder on
// Xakview for ever.
// ---------------------------------------------------------------------------
Rectangle {
    id: publishDialog
    color: "#cc05060a"

    signal closeRequested()

    readonly property var engine: voltraclip
    readonly property var publish: engine.publish()
    readonly property var timeline: engine.timeline()

    // 0 = Xakview, 1 = YouTube, matching PublishEngine::Target exactly.
    property int target: 0

    property string formTitle: ""
    property string formDescription: ""
    property string formVisibility: "private"
    property string formTags: ""

    property var xakviewReport: ({})
    property var youtubeReport: ({})
    property string posterStatus: "No poster frame attached yet."
    property string posterBase64: ""
    property string authorisationUrl: ""

    // Published once so opening the dialog does not re-read the file every time
    // a control repaints.
    property bool posterAttempted: false

    readonly property bool canPublish: publish !== null
                                        && !publish.busy
                                        && engine.masterPath.length > 0
                                        && reportFor(target).state === "ready"

    function reportFor(which) {
        if (which === 1) {
            return youtubeReport
        }
        return xakviewReport
    }

    function runPreflight() {
        var path = engine.masterPath
        if (path.length === 0) {
            xakviewReport = { state: "noFile", message: "There is no recording to publish. Record something first, or open a saved project." }
            youtubeReport = xakviewReport
            return
        }
        xakviewReport = publish.preflightUpload(0, path)
        youtubeReport = publish.preflightUpload(1, path)
    }

    function stateColour(state) {
        if (state === "ready") {
            return "#10b981"
        }
        if (state === "noNetwork" || state === "missing" || state === "empty") {
            return "#f59e0b"
        }
        return "#ef4444"
    }

    // ---- poster frame -------------------------------------------------------
    function readPoster() {
        if (posterAttempted || posterBase64.length > 0) {
            return
        }
        var path = engine.thumbnailPath
        if (!path || path.length === 0) {
            posterAttempted = true
            posterStatus = "The recorder has not written a poster frame for this project, so none is sent."
            return
        }

        var url = path
        if (url.indexOf("file://") !== 0) {
            if (url.charAt(0) !== "/") {
                url = "/" + url
            }
            url = "file://" + url
        }

        var request = new XMLHttpRequest()
        request.open("GET", url, true)
        request.responseType = "arraybuffer"
        request.onreadystatechange = function() {
            if (request.readyState !== 4) {
                return
            }
            posterAttempted = true
            if (request.status !== 0 && request.status !== 200) {
                posterStatus = "The poster frame could not be read (status " + request.status + "), so none is sent."
                return
            }
            try {
                var bytes = new Uint8Array(request.response)
                if (bytes.length === 0) {
                    posterStatus = "The poster frame file is empty, so none is sent."
                    return
                }
                if (bytes.length > 3 * 1024 * 1024) {
                    posterStatus = "The poster frame is larger than 3 MB and would be rejected, so none is sent."
                    return
                }
                posterBase64 = base64Encode(bytes)
                posterStatus = "Poster frame attached (" + bytes.length + " bytes)."
            } catch (error) {
                posterStatus = "The poster frame could not be encoded: " + error
            }
        }
        request.send(null)
    }

    function base64Encode(bytes) {
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        var out = ""
        var i
        var chunk
        for (i = 0; i + 2 < bytes.length; i += 3) {
            chunk = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
            out += alphabet.charAt((chunk >> 18) & 63)
                 + alphabet.charAt((chunk >> 12) & 63)
                 + alphabet.charAt((chunk >> 6) & 63)
                 + alphabet.charAt(chunk & 63)
        }
        var remaining = bytes.length - i
        if (remaining === 1) {
            chunk = bytes[i] << 2
            out += alphabet.charAt((chunk >> 2) & 63) + alphabet.charAt((chunk << 4) & 63) + "=="
        } else if (remaining === 2) {
            chunk = (bytes[i] << 16) | (bytes[i + 1] << 8)
            out += alphabet.charAt((chunk >> 18) & 63)
                 + alphabet.charAt((chunk >> 12) & 63)
                 + alphabet.charAt((chunk >> 6) & 63)
                 + "="
        }
        return out
    }

    function buildMetadata() {
        var video = engine.videoSettings
        var meta = {
            "title": formTitle.length > 0 ? formTitle : "VoltraClip recording",
            "description": formDescription,
            "visibility": formVisibility,
            "tags": formTags,
            "durationUs": timeline.contentDurationUs,
            "width": video.width !== undefined ? video.width : 0,
            "height": video.height !== undefined ? video.height : 0,
            "frameRate": video.frameRate !== undefined ? video.frameRate : 0
        }
        if (posterBase64.length > 0) {
            meta["thumbnailBase64"] = posterBase64
        }
        return meta
    }

    function publishNow() {
        runPreflight()
        if (reportFor(target).state !== "ready") {
            return
        }
        readPoster()
        publish.startUpload(target, engine.masterPath, buildMetadata())
    }

    // ---------------------------------------------------------------------------
    MouseArea {
        anchors.fill: parent
        onClicked: publishDialog.closeRequested()
    }

    Rectangle {
        anchors.centerIn: parent
        width: Math.min(880, publishDialog.width - 60)
        height: Math.min(720, publishDialog.height - 60)
        radius: 22
        color: "#12151f"
        border.color: "#303648"
        border.width: 1
        z: 2

        // Absorb clicks so clicking inside the card does not close the dialog.
        MouseArea {
            anchors.fill: parent
            z: -1
            onClicked: function(mouse) { mouse.accepted = false }
        }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 22
            spacing: 14

            // ---- header -----------------------------------------------------
            RowLayout {
                Layout.fillWidth: true

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2

                    Text {
                        text: "Publish"
                        color: "white"
                        font.pixelSize: 24
                        font.bold: true
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "A recording is uploaded in resumable chunks. Nothing is sent until you " +
                              "press Publish, and you can pause it halfway."
                        color: "#9299ad"
                        font.pixelSize: 12
                        wrapMode: Text.WordWrap
                    }
                }

                ToolButton {
                    text: "Close"
                    onClicked: publishDialog.closeRequested()
                    contentItem: Text {
                        text: parent.text
                        color: "#cbd0df"
                        font.pixelSize: 12
                        font.bold: true
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                    }
                    background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                }
            }

            // ---- target selector --------------------------------------------
            RowLayout {
                Layout.fillWidth: true
                spacing: 8

                Repeater {
                    model: [
                        { index: 0, label: "Xakview", note: "Your Xakview library, visible on the web" },
                        { index: 1, label: "YouTube", note: "Straight to a channel you have connected" }
                    ]

                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        Layout.preferredHeight: 56
                        radius: 12
                        color: publishDialog.target === modelData.index ? "#6244d3" : "#151925"
                        border.color: publishDialog.target === modelData.index ? "#7c5ce6" : "#303648"

                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 10
                            spacing: 1

                            Text {
                                text: modelData.label
                                color: "white"
                                font.pixelSize: 14
                                font.bold: true
                                Layout.alignment: Qt.AlignHCenter
                            }

                            Text {
                                Layout.fillWidth: true
                                text: modelData.note
                                color: publishDialog.target === modelData.index ? "#d3caff" : "#7f859e"
                                font.pixelSize: 10
                                horizontalAlignment: Text.AlignHCenter
                                elide: Text.ElideRight
                            }
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: {
                                publishDialog.target = modelData.index
                                publishDialog.runPreflight()
                            }
                        }
                    }
                }
            }

            // ---- body --------------------------------------------------------
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 14

                // ---- form -------------------------------------------------
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: 10

                    Text {
                        text: "Details"
                        color: "white"
                        font.pixelSize: 14
                        font.bold: true
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "Title"
                        color: "#9299ad"
                        font.pixelSize: 11
                    }

                    TextField {
                        id: titleField
                        Layout.fillWidth: true
                        placeholderText: "VoltraClip recording"
                        placeholderTextColor: "#4a4f61"
                        text: publishDialog.formTitle
                        selectByMouse: true
                        onTextEdited: publishDialog.formTitle = text
                        contentItem: Text {
                            text: parent.text
                            color: "#cbd0df"
                            font.pixelSize: 13
                            verticalAlignment: Text.AlignVCenter
                        }
                        background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "Description"
                        color: "#9299ad"
                        font.pixelSize: 11
                    }

                    TextArea {
                        id: descriptionArea
                        Layout.fillWidth: true
                        Layout.preferredHeight: 110
                        placeholderText: "What is in this recording?"
                        placeholderTextColor: "#4a4f61"
                        text: publishDialog.formDescription
                        selectByMouse: true
                        wrapMode: TextEdit.Wrap
                        onTextChanged: publishDialog.formDescription = text
                        background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                        color: "#cbd0df"
                        font.pixelSize: 13
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 4

                            Text { text: "Visibility"; color: "#9299ad"; font.pixelSize: 11 }

                            ComboBox {
                                Layout.fillWidth: true
                                model: publish.visibilityOptions
                                currentIndex: {
                                    var options = publish.visibilityOptions
                                    var i = options.indexOf(publishDialog.formVisibility)
                                    if (i < 0) {
                                        i = options.indexOf(publishDialog.formVisibility.charAt(0).toUpperCase() + publishDialog.formVisibility.slice(1))
                                    }
                                    return i >= 0 ? i : 0
                                }
                                onActivated: publishDialog.formVisibility = publish.visibilityOptions[index]

                                contentItem: Text {
                                    text: parent.displayText
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    verticalAlignment: Text.AlignVCenter
                                    leftPadding: 12
                                    elide: Text.ElideRight
                                }
                                background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                            }
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 4

                            Text { text: "Tags, comma separated"; color: "#9299ad"; font.pixelSize: 11 }

                            TextField {
                                Layout.fillWidth: true
                                placeholderText: "demo, gameplay, tutorial"
                                placeholderTextColor: "#4a4f61"
                                text: publishDialog.formTags
                                selectByMouse: true
                                onTextEdited: publishDialog.formTags = text
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                            }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: publishDialog.posterStatus
                        color: publishDialog.posterBase64.length > 0 ? "#10b981" : "#f59e0b"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                        lineHeight: 1.3
                    }

                    // Account status, per target.
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: accountColumn.implicitHeight + 24
                        radius: 12
                        color: "#0d1119"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: accountColumn
                            anchors.fill: parent
                            anchors.margins: 12
                            spacing: 8

                            Text {
                                text: publishDialog.target === 1 ? "YouTube channel" : "Xakview account"
                                color: "white"
                                font.pixelSize: 13
                                font.bold: true
                            }

                            // ---- YouTube account controls ----
                            ColumnLayout {
                                visible: publishDialog.target === 1
                                Layout.fillWidth: true
                                spacing: 8

                                Text {
                                    Layout.fillWidth: true
                                    text: publish.youtubeAuthorised
                                          ? "Connected as \"" + publish.youtubeChannelName + "\"."
                                          : "Not connected. Press Connect; the browser opens Google's consent " +
                                            "screen and VoltraClip picks the tokens up afterwards."
                                    color: publish.youtubeAuthorised ? "#10b981" : "#f59e0b"
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                    lineHeight: 1.3
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                    Button {
                                        Layout.fillWidth: true
                                        enabled: !publish.busy
                                        text: publish.youtubeAuthorised ? "Refresh token" : "Connect"
                                        onClicked: {
                                            if (publish.youtubeAuthorised) {
                                                publish.refreshYouTubeToken()
                                            } else {
                                                publish.beginYouTubeAuthorisation()
                                            }
                                        }
                                        contentItem: Text {
                                            text: parent.text
                                            color: "white"
                                            font.pixelSize: 12
                                            font.bold: true
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#6244d3" }
                                    }

                                    Button {
                                        Layout.fillWidth: true
                                        enabled: publish.youtubeAuthorised && !publish.busy
                                        text: "Disconnect"
                                        onClicked: publish.forgetYouTube()
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                            font.pixelSize: 12
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#2a1220"; border.color: "#5b2233" }
                                    }
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: "Scopes granted: " + publish.youtubeScopes().join(" ")
                                    color: "#7f859e"
                                    font.pixelSize: 10
                                    wrapMode: Text.WordWrap
                                }

                                // The engine cannot always open a browser itself,
                                // and in that case it hands back the URL rather
                                // than failing. Showing it means the user can
                                // paste it wherever they like.
                                ColumnLayout {
                                    visible: publishDialog.authorisationUrl.length > 0
                                    Layout.fillWidth: true
                                    spacing: 4

                                    Text {
                                        Layout.fillWidth: true
                                        text: "Open this in a browser to approve:"
                                        color: "#9299ad"
                                        font.pixelSize: 11
                                        wrapMode: Text.WordWrap
                                    }

                                    TextEdit {
                                        Layout.fillWidth: true
                                        Layout.preferredHeight: 54
                                        text: publishDialog.authorisationUrl
                                        readOnly: true
                                        selectByMouse: true
                                        wrapMode: TextEdit.WrapAnywhere
                                        color: "#ffd54a"
                                        font.pixelSize: 11
                                        font.family: "monospace"
                                        background: Rectangle {
                                            radius: 8
                                            color: "#05060a"
                                            border.color: "#282e3e"
                                        }
                                    }
                                }

                                // Device-code paste, for when the browser could
                                // not be opened by the app itself.
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                    TextField {
                                        id: codeField
                                        Layout.fillWidth: true
                                        placeholderText: "Paste the code from Google if it did not open"
                                        placeholderTextColor: "#4a4f61"
                                        selectByMouse: true
                                        contentItem: Text {
                                            text: parent.text
                                            color: "#cbd0df"
                                            font.pixelSize: 12
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                                    }

                                    Button {
                                        enabled: codeField.text.trim().length > 0
                                        text: "Submit code"
                                        onClicked: publish.completeYouTubeAuthorisation(codeField.text.trim())
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#d3caff" : "#4a4f61"
                                            font.pixelSize: 11
                                            font.bold: true
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#273b76"; border.color: "#4b2f9b" }
                                    }
                                }
                            }

                            // ---- Xakview account controls ----
                            ColumnLayout {
                                visible: publishDialog.target === 0
                                Layout.fillWidth: true
                                spacing: 8

                                Text {
                                    Layout.fillWidth: true
                                    text: publish.signedInToXakview
                                          ? "Signed in. The upload will be attached to your Xakview account."
                                          : "No session cookie. Sign in through the browser; VoltraClip never " +
                                            "asks for or stores your password."
                                    color: publish.signedInToXakview ? "#10b981" : "#f59e0b"
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                    lineHeight: 1.3
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                    Button {
                                        Layout.fillWidth: true
                                        enabled: !publish.busy
                                        text: "Check session"
                                        onClicked: publish.verifySession()
                                        contentItem: Text {
                                            text: parent.text
                                            color: "white"
                                            font.pixelSize: 12
                                            font.bold: true
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#6244d3" }
                                    }

                                    Button {
                                        Layout.fillWidth: true
                                        enabled: !publish.busy
                                        text: "Sign out"
                                        onClicked: publish.clearXakviewSessionCookie()
                                        contentItem: Text {
                                            text: parent.text
                                            color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                            font.pixelSize: 12
                                            horizontalAlignment: Text.AlignHCenter
                                            verticalAlignment: Text.AlignVCenter
                                        }
                                        background: Rectangle { radius: 10; color: "#2a1220"; border.color: "#5b2233" }
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        text: "Network: " + publish.networkStatus
                        color: publish.networkAvailable ? "#7f859e" : "#ef4444"
                        font.pixelSize: 11
                        wrapMode: Text.WordWrap
                    }
                }

                // ---- preflight + progress ---------------------------------
                ColumnLayout {
                    Layout.preferredWidth: 380
                    Layout.fillHeight: true
                    spacing: 10

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: Math.max(150, preflightColumn.implicitHeight + 26)
                        radius: 12
                        color: "#0d1119"
                        border.color: publishDialog.stateColour(report.state)
                        border.width: 1

                        ColumnLayout {
                            id: preflightColumn
                            anchors.fill: parent
                            anchors.margins: 13
                            spacing: 8

                            RowLayout {
                                Layout.fillWidth: true

                                Text {
                                    text: "Preflight"
                                    color: "white"
                                    font.pixelSize: 13
                                    font.bold: true
                                    Layout.fillWidth: true
                                }

                                Text {
                                    text: report.state !== undefined ? report.state : "not checked"
                                    color: publishDialog.stateColour(report.state)
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: report.message !== undefined ? report.message : "Press Check to ask the engine."
                                color: "#cbd0df"
                                font.pixelSize: 12
                                wrapMode: Text.WordWrap
                                lineHeight: 1.35
                            }

                            GridLayout {
                                visible: report.sizeBytes !== undefined
                                Layout.fillWidth: true
                                columns: 2
                                columnSpacing: 10
                                rowSpacing: 4

                                Text { text: "File"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: report.fileName !== undefined ? report.fileName : ""
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    Layout.fillWidth: true
                                    elide: Text.ElideRight
                                }

                                Text { text: "Size"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    text: (report.sizeReadable !== undefined ? report.sizeReadable : "") + "B"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }

                                Text { visible: report.width !== undefined; text: "Geometry"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    visible: report.width !== undefined
                                    text: report.width + " x " + report.height
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }

                                Text { visible: report.durationUs !== undefined; text: "Duration"; color: "#7f859e"; font.pixelSize: 11 }
                                Text {
                                    visible: report.durationUs !== undefined
                                    text: (report.durationUs / 1000000).toFixed(1) + " s"
                                    color: "#cbd0df"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                }
                            }

                            Button {
                                Layout.fillWidth: true
                                text: "Check this file"
                                onClicked: publishDialog.runPreflight()
                                contentItem: Text {
                                    text: parent.text
                                    color: "#cbd0df"
                                    font.pixelSize: 12
                                    font.bold: true
                                    horizontalAlignment: Text.AlignHCenter
                                    verticalAlignment: Text.AlignVCenter
                                }
                                background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                            }
                        }
                    }

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: progressColumn.implicitHeight + 26
                        radius: 12
                        color: "#0d1119"
                        border.color: "#282e3e"

                        ColumnLayout {
                            id: progressColumn
                            anchors.fill: parent
                            anchors.margins: 13
                            spacing: 8

                            RowLayout {
                                Layout.fillWidth: true

                                Text {
                                    text: publish.busy ? "Uploading" : "Transfer"
                                    color: "white"
                                    font.pixelSize: 13
                                    font.bold: true
                                    Layout.fillWidth: true
                                }

                                Text {
                                    text: publish.stage.length > 0 ? publish.stage : "idle"
                                    color: "#9299ad"
                                    font.pixelSize: 11
                                    font.family: "monospace"
                                    elide: Text.ElideRight
                                    Layout.maximumWidth: 180
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: publish.activity.length > 0 ? publish.activity : "Nothing in flight."
                                color: "#9299ad"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                            }

                            Rectangle {
                                Layout.fillWidth: true
                                height: 8
                                radius: 4
                                color: "#252a39"

                                Rectangle {
                                    width: Math.max(0, Math.min(1, publish.progress)) * parent.width
                                    height: parent.height
                                    radius: 4
                                    color: publish.busy ? "#6244d3" : "#3d4356"
                                }
                            }

                            Text {
                                Layout.fillWidth: true
                                text: publish.progress > 0 ? (publish.progress * 100).toFixed(1) + "%" : "0%"
                                color: "#cbd0df"
                                font.pixelSize: 11
                                font.family: "monospace"
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: 8

                                Button {
                                    Layout.fillWidth: true
                                    enabled: publish.busy
                                    text: "Pause"
                                    onClicked: publish.pauseUpload()
                                    contentItem: Text {
                                        text: parent.text
                                        color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                        font.pixelSize: 11
                                        horizontalAlignment: Text.AlignHCenter
                                        verticalAlignment: Text.AlignVCenter
                                    }
                                    background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                                }

                                Button {
                                    Layout.fillWidth: true
                                    enabled: !publish.busy
                                    text: "Resume"
                                    onClicked: publish.resumeUpload()
                                    contentItem: Text {
                                        text: parent.text
                                        color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                        font.pixelSize: 11
                                        horizontalAlignment: Text.AlignHCenter
                                        verticalAlignment: Text.AlignVCenter
                                    }
                                    background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                                }

                                Button {
                                    Layout.fillWidth: true
                                    enabled: publish.busy
                                    text: "Cancel"
                                    onClicked: publish.cancelUpload()
                                    contentItem: Text {
                                        text: parent.text
                                        color: parent.enabled ? "#fca5a5" : "#4a4f61"
                                        font.pixelSize: 11
                                        horizontalAlignment: Text.AlignHCenter
                                        verticalAlignment: Text.AlignVCenter
                                    }
                                    background: Rectangle { radius: 8; color: "#2a1220"; border.color: "#5b2233" }
                                }

                                Button {
                                    Layout.fillWidth: true
                                    enabled: !publish.busy
                                    text: "Retry chunk"
                                    onClicked: publish.retryCurrentChunk()
                                    contentItem: Text {
                                        text: parent.text
                                        color: parent.enabled ? "#cbd0df" : "#4a4f61"
                                        font.pixelSize: 11
                                        horizontalAlignment: Text.AlignHCenter
                                        verticalAlignment: Text.AlignVCenter
                                    }
                                    background: Rectangle { radius: 8; color: "#151925"; border.color: "#303648" }
                                }
                            }

                            Text {
                                visible: publish.lastError.length > 0
                                Layout.fillWidth: true
                                text: publish.lastError
                                color: "#fca5a5"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            Text {
                                visible: publish.lastResult.length > 0
                                Layout.fillWidth: true
                                text: publish.lastResult + (publish.lastResultUrl.length > 0 ? "\n" + publish.lastResultUrl : "")
                                color: "#10b981"
                                font.pixelSize: 11
                                wrapMode: Text.WordWrap
                                lineHeight: 1.3
                            }

                            Text {
                                Layout.fillWidth: true
                                text: "Chunk size: " + (publish.resumableChunkBytes / 1024).toFixed(0) + " KiB   |   timeout " + publish.timeoutMs + " ms"
                                color: "#7f859e"
                                font.pixelSize: 10
                                font.family: "monospace"
                            }
                        }
                    }
                }
            }

            // ---- footer -----------------------------------------------------
            RowLayout {
                Layout.fillWidth: true
                spacing: 8

                Text {
                    Layout.fillWidth: true
                    text: engine.masterPath.length > 0
                          ? engine.masterPath
                          : "No master file yet. Record something, or open a saved project."
                    color: "#7f859e"
                    font.pixelSize: 10
                    elide: Text.ElideMiddle
                }

                Button {
                    enabled: !publish.busy
                    text: "Check again"
                    onClicked: publishDialog.runPreflight()
                    contentItem: Text {
                        text: parent.text
                        color: "#cbd0df"
                        font.pixelSize: 12
                        font.bold: true
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                    }
                    background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                }

                Button {
                    enabled: publishDialog.canPublish
                    text: publish.busy ? "Uploading..." : "Publish"
                    onClicked: publishDialog.publishNow()
                    contentItem: Text {
                        text: parent.text
                        color: "white"
                        font.pixelSize: 13
                        font.bold: true
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                    }
                    background: Rectangle {
                        radius: 10
                        color: parent.enabled ? "#6244d3" : "#1d2231"
                        border.color: parent.enabled ? "#7c5ce6" : "#303648"
                    }
                }
            }
        }
    }

    // The preflight report object, whichever target is selected.
    readonly property var report: reportFor(target)

    Connections {
        target: publish
        // uploadFinished carries (target, ok, message, url); only the refresh
        // matters here, but declaring all four keeps the signature honest.
        function onUploadFinished(which, ok, message, resultUrl) {
            publishDialog.runPreflight()
        }
        function onSessionChanged() {
            publishDialog.runPreflight()
        }
        function onYoutubeChanged() {
            publishDialog.runPreflight()
        }
        function onYoutubeAuthorisationRequired(authorisationUrl) {
            publishDialog.authorisationUrl = authorisationUrl
        }
        function onErrorOccurred(message) {
            publishDialog.authorisationUrl = ""
        }
    }

    onVisibleChanged: {
        if (visible) {
            // Seed the form from the project so the first publish does not open
            // with an empty title next to a file called "Untitled".
            if (formTitle.length === 0) {
                formTitle = engine.projectTitle.length > 0 ? engine.projectTitle : ""
            }
            posterAttempted = false
            posterBase64 = ""
            authorisationUrl = ""
            posterStatus = "Reading the poster frame from disk..."
            runPreflight()
            readPoster()
        }
    }
}
