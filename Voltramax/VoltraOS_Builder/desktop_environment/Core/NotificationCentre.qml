import QtQuick 2.15
import QtQuick.Controls 2.15

// ============================================================================
// VOLT SHELL - NOTIFICATION CENTRE
// ============================================================================
// The full centre behind the shell's toasts. Everything shown is driven by
// the shell's real notification history (structured payloads produced by
// Desktop.pushNotification), plus the real persisted DND settings.
//
//   Grouping        - entries tagged with a group key collapse into a stack.
//   Smart priority  - meeting/approval entries sort above normal info, then
//                     priority field, then recency.
//   Inline reply    - message-kind entries get a reply box; the reply goes
//                     through VoltraDaemon.processXakCommand (the real Xak
//                     command pipeline) and the answer is announced.
//   Meeting actions - Accept/Decline mutate the entry state for real.
//   Family approvals- Approve/Deny mutate the entry state for real.
//   Scheduled DND   - start/end times persist in SettingsEngine; the shell
//                     checks the wall clock against that window.
// ============================================================================
Item {
    id: notifCentre

    property var shell: null

    signal dismissed()

    function present() {
        visible = true
        panel.opacity = 1.0
        panel.width = 480
    }

    function dismiss() {
        panel.opacity = 0.0
        panel.width = 300
        visible = false
        dismissed()
    }

    visible: false
    z: 62
    anchors.fill: parent

    MouseArea {
        anchors.fill: parent
        onClicked: notifCentre.dismiss()
    }

    // ---- Derived model: filtered, grouped, priority-sorted ----
    function sortedEntries() {
        if (shell === null || shell === undefined
                || shell.notificationEntries === undefined)
            return []
        var list = []
        for (var i = 0; i < shell.notificationEntries.length; ++i) {
            var e = shell.notificationEntries[i]
            if (e.kind === undefined)
                e.kind = "info"
            if (e.priority === undefined)
                e.priority = "normal"
            if (e.acknowledged === undefined)
                e.acknowledged = false
            list.push(e)
        }
        // Smart prioritisation: kind weight, then priority weight, then recency.
        var kindWeight = function (k) {
            if (k === "approval") return 6
            if (k === "meeting")  return 5
            if (k === "message")  return 4
            return 2
        }
        var prioWeight = function (p) {
            if (p === "critical") return 4
            if (p === "high")     return 3
            if (p === "low")      return 1
            return 2
        }
        list.sort(function (a, b) {
            var wa = kindWeight(a.kind) * 10000 + prioWeight(a.priority) * 100
                      + (a.stampAsInt !== undefined ? a.stampAsInt : parseInt(String(a.stamp).replace(/:/g, "")) || 0)
            var wb = kindWeight(b.kind) * 10000 + prioWeight(b.priority) * 100
                      + (b.stampAsInt !== undefined ? b.stampAsInt : parseInt(String(b.stamp).replace(/:/g, "")) || 0)
            return wb - wa
        })
        return list
    }

    // Stack key: group tag when present, else source, else kind.
    function stackKey(e) {
        if (e.group !== undefined && String(e.group).length > 0)
            return "g:" + e.group
        if (e.source !== undefined && String(e.source).length > 0)
            return "s:" + e.source
        return "k:" + e.kind
    }

    ListModel {
        id: stackModel
    }

    function rebuildStacks() {
        var entries = sortedEntries()
        var order = []
        var seen = {}
        for (var i = 0; i < entries.length; ++i) {
            var key = stackKey(entries[i])
            if (seen[key] === undefined) {
                seen[key] = { entries: [entries[i]], key: key }
                order.push(key)
            } else {
                seen[key].entries.push(entries[i])
            }
        }
        stackModel.clear()
        var dnd = shell !== null && shell !== undefined
                  && shell.doNotDisturbActive !== undefined && shell.doNotDisturbActive()
        for (var j = 0; j < order.length; ++j) {
            var stack = seen[order[j]]
            var top = stack.entries[0]
            stackModel.append({
                key: stack.key,
                id: top.id !== undefined ? top.id : "",
                title: String(top.title),
                message: String(top.message),
                stamp: String(top.stamp),
                source: top.source !== undefined ? String(top.source) : "",
                kind: top.kind,
                priority: top.priority,
                acknowledged: top.acknowledged,
                count: stack.entries.length,
                entryIndex: j
            })
        }
        dndBanner.visible = dnd
    }

    onVisibleChanged: if (visible) rebuildStacks()
    Connections {
        target: shell !== null && shell !== undefined ? shell : null
        function onNotificationEntriesChanged() { if (notifCentre.visible) rebuildStacks() }
        ignoreUnknownSignals: true
    }

    Rectangle {
        id: panel
        anchors.right: parent.right
        anchors.top: parent.top
        width: 300
        height: 540
        radius: 14
        color: Qt.rgba(10/255, 12/255, 18/255, 0.97)
        border.color: Qt.rgba(168/255, 85/255, 247/255, 0.5)
        border.width: 1

        Behavior on width { NumberAnimation { duration: 170; easing.type: Easing.OutCubic } }
        Behavior on opacity { NumberAnimation { duration: 120 } }
        transformOrigin: Item.TopRight

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 12
            spacing: 8

            // ---- Header ----
            RowLayout {
                Layout.fillWidth: true

                Text {
                    text: "Notifications"
                    color: "white"
                    font.family: "Syne"
                    font.pixelSize: 17
                    font.bold: true
                    Layout.fillWidth: true
                }
                Text {
                    text: {
                        if (shell === null || shell === undefined
                                || shell.notificationEntries === undefined)
                            return ""
                        return shell.notificationEntries.length + ""
                    }
                    color: "#a855f7"
                    font.family: "Inter"
                    font.pixelSize: 12
                    font.bold: true
                }
                Text {
                    text: "Clear"
                    color: "#8d8da8"
                    font.family: "Inter"
                    font.pixelSize: 12
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (shell !== null && shell !== undefined
                                    && shell.clearNotifications !== undefined)
                                shell.clearNotifications()
                            rebuildStacks()
                        }
                    }
                }
            }

            // ---- DND banner (when the shell says DND is live) ----
            Rectangle {
                id: dndBanner
                visible: false
                Layout.fillWidth: true
                height: 34
                radius: 8
                color: Qt.rgba(129/255, 140/255, 248/255, 0.18)
                border.color: "#818cf8"

                Text {
                    anchors.centerIn: parent
                    text: "Do Not Disturb is active - only critical alerts surface"
                    color: "#c7d2fe"
                    font.family: "Inter"
                    font.pixelSize: 11
                }
            }

            // ---- Scheduled DND row (persisted, real) ----
            Rectangle {
                Layout.fillWidth: true
                height: 62
                radius: 8
                color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                border.color: SettingsEngine.dndScheduleEnabled
                              ? Qt.rgba(129/255, 140/255, 248/255, 0.45)
                              : Qt.rgba(255/255, 255/255, 255/255, 0.1)

                RowLayout {
                    id: scheduleRow

                    anchors.fill: parent
                    anchors.margins: 8
                    spacing: 6

                    Text {
                        text: "Schedule"
                        color: "white"
                        font.family: "Inter"
                        font.pixelSize: 12
                        font.bold: true
                        Layout.preferredWidth: 62
                    }

                    function validTime(t) {
                        if (t === undefined || t.length !== 5 || t.toString().charAt(2) !== ":")
                            return false
                        var h = parseInt(t.substring(0, 2))
                        var m = parseInt(t.substring(3))
                        return !isNaN(h) && !isNaN(m) && h >= 0 && h < 24 && m >= 0 && m < 60
                    }

                    ColumnLayout {
                        spacing: 2
                        Text {
                            text: "from"
                            color: "#6b7280"
                            font.family: "Inter"
                            font.pixelSize: 10
                        }
                        Rectangle {
                            radius: 4
                            color: Qt.rgba(255/255,255/255,255/255,0.08)
                            Layout.preferredWidth: 56
                            Layout.preferredHeight: 24
                            TextInput {
                                anchors.fill: parent
                                anchors.margins: 4
                                text: SettingsEngine.dndScheduleStart
                                color: "white"
                                font.family: "Inter"
                                font.pixelSize: 12
                                clip: true
                                inputMask: "99:99"
                                onEditingFinished: {
                                    if (scheduleRow.validTime(text))
                                        SettingsEngine.dndScheduleStart = text
                                    text = SettingsEngine.dndScheduleStart
                                }
                            }
                        }
                    }

                    ColumnLayout {
                        spacing: 2
                        Text {
                            text: "to"
                            color: "#6b7280"
                            font.family: "Inter"
                            font.pixelSize: 10
                        }
                        Rectangle {
                            radius: 4
                            color: Qt.rgba(255/255,255/255,255/255,0.08)
                            Layout.preferredWidth: 56
                            Layout.preferredHeight: 24
                            TextInput {
                                anchors.fill: parent
                                anchors.margins: 4
                                text: SettingsEngine.dndScheduleEnd
                                color: "white"
                                font.family: "Inter"
                                font.pixelSize: 12
                                clip: true
                                inputMask: "99:99"
                                onEditingFinished: {
                                    if (scheduleRow.validTime(text))
                                        SettingsEngine.dndScheduleEnd = text
                                    text = SettingsEngine.dndScheduleEnd
                                }
                            }
                        }
                    }

                    Item { Layout.fillWidth: true }

                    Switch {
                        checked: SettingsEngine.dndScheduleEnabled
                        onToggled: SettingsEngine.dndScheduleEnabled = checked
                    }
                }
            }

            // ---- Stacked entries ----
            ScrollView {
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentWidth: availableWidth

                ColumnLayout {
                    width: parent.width
                    spacing: 8

                    Repeater {
                        model: stackModel

                        delegate: Rectangle {
                            id: stackCard
                            Layout.fillWidth: true
                            height: stackCard.expanded ? stackInner.height + 16 : 74
                            radius: 10
                            clip: true
                            border.width: 1
                            border.color: {
                                if (model.priority === "critical") return "#ef4444"
                                if (model.priority === "high")     return "#f87171"
                                if (model.kind === "approval")     return "#34d399"
                                return Qt.rgba(255/255, 255/255, 255/255, 0.15)
                            }
                            color: Qt.rgba(255/255, 255/255, 255/255, 0.05)

                            property bool expanded: false

                            ColumnLayout {
                                id: stackInner
                                x: 8
                                y: 8
                                width: parent.width - 16
                                spacing: 6

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 6

                                    Rectangle {
                                        visible: model.count > 1
                                        width: 22; height: 22; radius: 11
                                        color: Qt.rgba(168/255, 85/255, 247/255, 0.3)
                                        Text {
                                            anchors.centerIn: parent
                                            text: model.count
                                            color: "white"
                                            font.family: "Inter"
                                            font.pixelSize: 10
                                            font.bold: true
                                        }
                                    }

                                    Text {
                                        Layout.fillWidth: true
                                        text: model.count > 1
                                              ? (model.source.length > 0 ? model.source : model.title)
                                                        + " (" + model.count + ")"
                                              : model.title
                                        color: "white"
                                        font.family: "Inter"
                                        font.pixelSize: 13
                                        font.bold: true
                                        elide: Text.ElideRight
                                    }

                                    Text {
                                        text: model.stamp
                                        color: "#6b7280"
                                        font.family: "Inter"
                                        font.pixelSize: 10
                                    }

                                    Text {
                                        text: stackCard.expanded ? "collapse" : "open"
                                        color: "#a855f7"
                                        font.family: "Inter"
                                        font.pixelSize: 11
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: stackCard.expanded = !stackCard.expanded
                                        }
                                    }
                                }

                                Text {
                                    Layout.fillWidth: true
                                    visible: !stackCard.expanded
                                    text: model.message
                                    color: "#9ca3af"
                                    font.family: "Inter"
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                }

                                // ---- Expanded: entries + real actions ----
                                Repeater {
                                    model: stackCard.expanded
                                           ? notifCentre.entriesForStack(model.key) : []

                                    delegate: ColumnLayout {
                                        width: parent ? parent.width : 0
                                        spacing: 4

                                        Rectangle {
                                            Layout.fillWidth: true
                                            height: entryRow.implicitHeight + 10
                                            radius: 8
                                            color: Qt.rgba(0,0,0,0.25)

                                            ColumnLayout {
                                                id: entryRow
                                                x: 6; y: 5
                                                width: parent.width - 12
                                                spacing: 4

                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.title
                                                          + (modelData.priority === "critical"
                                                             ? "  [critical]" : "")
                                                    color: "white"
                                                    font.family: "Inter"
                                                    font.pixelSize: 12
                                                    font.bold: true
                                                    wrapMode: Text.WordWrap
                                                }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.message
                                                          + (modelData.source.length > 0
                                                             ? " - " + modelData.source : "")
                                                    color: "#9ca3af"
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                    wrapMode: Text.WordWrap
                                                }

                                                // Meeting actions
                                                RowLayout {
                                                    visible: modelData.kind === "meeting"
                                                             && !modelData.acknowledged
                                                    spacing: 8

                                                    Text {
                                                        text: "Accept"
                                                        color: "#34d399"
                                                        font.family: "Inter"
                                                        font.pixelSize: 12
                                                        font.bold: true
                                                        MouseArea {
                                                            anchors.fill: parent
                                                            cursorShape: Qt.PointingHandCursor
                                                            onClicked: notifCentre.acknowledgeEntry(
                                                                           modelData, true)
                                                        }
                                                    }
                                                    Text {
                                                        text: "Decline"
                                                        color: "#f87171"
                                                        font.family: "Inter"
                                                        font.pixelSize: 12
                                                        font.bold: true
                                                        MouseArea {
                                                            anchors.fill: parent
                                                            cursorShape: Qt.PointingHandCursor
                                                            onClicked: notifCentre.acknowledgeEntry(
                                                                           modelData, false)
                                                        }
                                                    }
                                                }

                                                // Family-safety approval actions
                                                RowLayout {
                                                    visible: modelData.kind === "approval"
                                                             && !modelData.acknowledged
                                                    spacing: 8

                                                    Text {
                                                        text: "Approve"
                                                        color: "#34d399"
                                                        font.family: "Inter"
                                                        font.pixelSize: 12
                                                        font.bold: true
                                                        MouseArea {
                                                            anchors.fill: parent
                                                            cursorShape: Qt.PointingHandCursor
                                                            onClicked: notifCentre.acknowledgeEntry(
                                                                           modelData, true)
                                                        }
                                                    }
                                                    Text {
                                                        text: "Deny"
                                                        color: "#f87171"
                                                        font.family: "Inter"
                                                        font.pixelSize: 12
                                                        font.bold: true
                                                        MouseArea {
                                                            anchors.fill: parent
                                                            cursorShape: Qt.PointingHandCursor
                                                            onClicked: notifCentre.acknowledgeEntry(
                                                                           modelData, false)
                                                        }
                                                    }
                                                }

                                                // Meeting/approval resolved state
                                                Text {
                                                    visible: (modelData.kind === "meeting"
                                                              || modelData.kind === "approval")
                                                             && modelData.acknowledged
                                                    text: modelData.resolution === undefined
                                                          ? "resolved" : String(modelData.resolution)
                                                    color: "#6b7280"
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                }

                                                // Inline reply (message-kind entries)
                                                RowLayout {
                                                    visible: modelData.kind === "message"
                                                    spacing: 6
                                                    Layout.fillWidth: true

                                                    Rectangle {
                                                        Layout.fillWidth: true
                                                        Layout.preferredHeight: 26
                                                        radius: 6
                                                        color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
                                                        border.color: replyInput.activeFocus
                                                                      ? "#a855f7"
                                                                      : Qt.rgba(255/255,255/255,255/255,0.2)
                                                        TextInput {
                                                            id: replyInput
                                                            anchors.fill: parent
                                                            anchors.margins: 5
                                                            color: "white"
                                                            font.family: "Inter"
                                                            font.pixelSize: 12
                                                            clip: true
                                                            Keys.onReturnPressed: {
                                                                notifCentre.sendReply(modelData, text)
                                                                text = ""
                                                                focus = false
                                                            }
                                                            Keys.onEnterPressed: {
                                                                notifCentre.sendReply(modelData, text)
                                                                text = ""
                                                                focus = false
                                                            }
                                                        }
                                                        Text {
                                                            anchors.fill: parent
                                                            anchors.margins: 5
                                                            visible: replyInput.text.length === 0
                                                            text: "reply..."
                                                            color: "#6b7280"
                                                            font.family: "Inter"
                                                            font.pixelSize: 12
                                                        }
                                                    }
                                                    Text {
                                                        text: "Send"
                                                        color: "#a855f7"
                                                        font.family: "Inter"
                                                        font.pixelSize: 12
                                                        font.bold: true
                                                        MouseArea {
                                                            anchors.fill: parent
                                                            cursorShape: Qt.PointingHandCursor
                                                            onClicked: {
                                                                notifCentre.sendReply(
                                                                    modelData, replyInput.text)
                                                                replyInput.text = ""
                                                            }
                                                        }
                                                    }
                                                }
                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.stamp
                                                    color: "#4b5563"
                                                    font.family: "Inter"
                                                    font.pixelSize: 10
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        visible: stackModel.count === 0
                        text: "no notifications - everything raised on this\nsession shows up here"
                        color: "#6b7280"
                        font.family: "Inter"
                        font.pixelSize: 12
                        horizontalAlignment: Text.AlignHCenter
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Real payloads from the shell's history for a stack key.
    // ------------------------------------------------------------------------
    function entriesForStack(key) {
        var entries = sortedEntries()
        var out = []
        for (var i = 0; i < entries.length; ++i) {
            if (stackKey(entries[i]) !== key)
                continue
            var e = entries[i]
            out.push({
                title: String(e.title),
                message: String(e.message),
                stamp: String(e.stamp),
                source: e.source !== undefined ? String(e.source) : "",
                kind: e.kind,
                priority: e.priority,
                acknowledged: e.acknowledged,
                resolution: e.resolution !== undefined ? e.resolution : ""
            })
        }
        return out
    }

    // Accept/Decline/Approve/Deny - mutates the shell's real history and
    // announces the outcome.
    function acknowledgeEntry(modelData, accepted) {
        if (shell === null || shell === undefined
                || shell.resolveNotification === undefined)
            return
        var verb = modelData.kind === "approval"
                   ? (accepted ? "approved" : "denied")
                   : (accepted ? "accepted" : "declined")
        var resolution = modelData.kind === "approval"
                         ? "Approved by " + userStamp()
                         : (accepted ? "Meeting response sent" : "Meeting declined")
        shell.resolveNotification(modelData, resolution)
        shell.pushNotification(
            modelData.kind === "approval" ? "Family request " + verb : "Meeting " + verb,
            resolution,
            { source: "Notifications", kind: "info", group: modelData.kind,
              priority: accepted ? "normal" : "low" })
        rebuildStacks()
    }

    function userStamp() {
        if (shell !== null && shell !== undefined
                && shell.xakteirUserName !== undefined && shell.xakteirUserName().length > 0)
            return shell.xakteirUserName()
        return "shell"
    }

    // Inline reply: routed through the REAL Xak command pipeline.
    function sendReply(modelData, text) {
        if (text === undefined || text.length === 0)
            return
        var response = VoltraDaemon.processXakCommand(text)
        if (response !== undefined && String(response).length > 0)
            shell.pushNotification("Reply sent - Xak responds",
                                   String(response),
                                   { source: "Notifications", kind: "message",
                                     group: String(modelData.group || "replies"),
                                     priority: "normal" })
        else
            shell.pushNotification("Reply sent",
                                   "no response surfaced for: " + text,
                                   { source: "Notifications", kind: "message",
                                     priority: "low" })
    }
}
