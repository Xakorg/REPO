import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects

// ============================================================================
// AltTabOverlay - every window and browser tab, grouped and searchable
// ============================================================================
//
// The desktop's real window switcher. It renders exactly what the shell's
// live registry `altTabEntries` holds:
//
//   * every in-shell window (AppWindow) with its live z-order position,
//   * every minimized and picture-in-picture window, tagged honestly,
//   * every Window-rooted app (own frame), tagged "own frame",
//   * browser windows grouped with their tab entries when the running
//     browser exposes a real tab list; when the web engine is unavailable
//     the group carries the honest status line instead of invented tabs.
//
// The shell refreshes `altTabEntries` whenever the window registry changes;
// the overlay only ever renders the truth it was handed, filtered by the
// search field.
//
// Interaction:
//   * Alt+Tab held - the shell calls advance(+1) / advance(-1) on every
//     repeat and commit() when Alt is released,
//   * Escape - cancel(); returns to the previously focused window,
//   * click or Enter - commit the selected entry,
//   * typing filters entries live; Enter then applies the first match.
// ============================================================================

Rectangle {
    id: altTabOverlay

    // Assigned by the shell on creation
    property var shell: null
    property var entries: shell !== null && shell.altTabEntries !== undefined ? shell.altTabEntries : []

    // Selection state across live entries (index into the FILTERED list)
    property int selectedIndex: 0
    property string filterText: ""

    signal committed(var entry)
    signal cancelled()

    anchors.fill: parent
    color: Qt.rgba(5/255, 5/255, 10/255, 0.75)
    visible: false
    opacity: 0.0

    Behavior on opacity { NumberAnimation { duration: 140 } }

    // ------------------------------------------------------------------
    // Present / advance / commit / cancel - driven by the shell's key
    // handling (Alt+Tab chord) and by Escape.
    // ------------------------------------------------------------------
    function present() {
        filterText = ""
        searchField.text = ""
        selectedIndex = 0
        visible = true
        opacity = 1.0
        altTabOverlay.forceActiveFocus()
        searchField.forceActiveFocus()
    }

    function filteredEntries() {
        var q = filterText.trim().toLowerCase()
        var out = []
        for (var i = 0; i < entries.length; i++) {
            if (q.length === 0
                    || entries[i].appName.toLowerCase().indexOf(q) !== -1
                    || (entries[i].tabText !== undefined
                        && entries[i].tabText.length > 0
                        && entries[i].tabText.toLowerCase().indexOf(q) !== -1)) {
                out.push(entries[i])
            }
        }
        return out
    }

    function advance(direction) {
        var list = filteredEntries()
        if (list.length === 0)
            return
        var next = selectedIndex + direction
        if (next < 0) next = list.length - 1
        if (next >= list.length) next = 0
        selectedIndex = next
        innerList.positionViewAtIndex(selectedIndex, ListView.Contain)
    }

    function commit() {
        var list = filteredEntries()
        if (list.length === 0) {
            cancel()
            return
        }
        var entry = list[Math.min(selectedIndex, list.length - 1)]
        hideOverlay()
        committed(entry)
        if (shell !== null && shell.activateAltTabEntry !== undefined)
            shell.activateAltTabEntry(entry.key)
    }

    function cancel() {
        hideOverlay()
        cancelled()
        if (shell !== null && shell.cancelAltTab !== undefined)
            shell.cancelAltTab()
    }

    function hideOverlay() {
        opacity = 0.0
        visibleTimerWindow.restart()
    }

    Timer {
        id: visibleTimerWindow
        interval: 160
        onTriggered: {
            if (altTabOverlay.opacity === 0.0)
                altTabOverlay.visible = false
        }
    }

    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Escape) {
            cancel()
            event.accepted = true
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            commit()
            event.accepted = true
        } else if (event.key === Qt.Key_Down || event.key === Qt.Key_Right) {
            advance(1)
            event.accepted = true
        } else if (event.key === Qt.Key_Up || event.key === Qt.Key_Left) {
            advance(-1)
            event.accepted = true
        }
    }

    // ------------------------------------------------------------------
    // The switcher card
    // ------------------------------------------------------------------
    Rectangle {
        id: switcherCard
        anchors.centerIn: parent
        width: 860
        height: 540
        radius: 20
        color: Qt.rgba(14/255, 14/255, 24/255, 0.96)
        border.color: Qt.rgba(168/255, 85/255, 247/255, 0.4)
        border.width: 1

        // --- Search field
        Rectangle {
            id: searchFrame
            anchors.top: parent.top
            anchors.topMargin: 22
            anchors.left: parent.left
            anchors.leftMargin: 26
            anchors.right: parent.right
            anchors.rightMargin: 26
            height: 46
            radius: 12
            color: Qt.rgba(255/255, 255/255, 255/255, 0.06)
            border.color: searchField.activeFocus ? "#a855f7" : Qt.rgba(255/255, 255/255, 255/255, 0.12)

            TextField {
                id: searchField
                anchors.fill: parent
                anchors.margins: 10
                background: null
                placeholderText: "search windows and tabs..."
                font.family: "Inter"
                font.pixelSize: 14
                color: "#e8e8f4"
                onTextChanged: {
                    altTabOverlay.filterText = text
                    altTabOverlay.selectedIndex = 0
                }
                Keys.forwardTo: [altTabOverlay]
            }
        }

        Text {
            anchors.bottom: innerList.top
            anchors.bottomMargin: 6
            anchors.left: parent.left
            anchors.leftMargin: 28
            text: {
                var list = filteredEntries()
                var kinds = 0
                var seen = {}
                for (var i = 0; i < list.length; i++) {
                    var g = list[i].groupKey
                    if (!seen[g]) { seen[g] = true; kinds += 1 }
                }
                return list.length + " entries in " + kinds + " groups" + (altTabOverlay.filterText !== "" ? " (filtered)" : "")
            }
            color: "#8d8da8"
            font.family: "DM Sans"
            font.pixelSize: 12
        }

        // --- The entries list, grouped by section headers
        ListView {
            id: innerList
            anchors.top: searchFrame.bottom
            anchors.topMargin: 14
            anchors.left: parent.left
            anchors.leftMargin: 26
            anchors.right: parent.right
            anchors.rightMargin: 26
            anchors.bottom: hintText.top
            anchors.bottomMargin: 12
            clip: true
            spacing: 4

            // Real incremental grouping: sections render when the group key
            // differs from the previous entry, straight off the shell data.
            // A single direct delegate keeps every model role resolvable
            // (a Loader would drop the model context inside its Components).
            model: filteredEntriesProxy

            // Derived filter model: rebuilt whenever entries or the filter
            // change; group headers are real rows.
            property var filteredEntriesProxy: {
                var raw = filteredEntries()
                var rows = []
                var prevGroup = null
                for (var i = 0; i < raw.length; i++) {
                    var g = raw[i].groupKey
                    if (g !== prevGroup) {
                        rows.push({ rowKind: "header", groupKey: g, groupLabel: raw[i].groupLabel !== undefined ? raw[i].groupLabel : g })
                        prevGroup = g
                    }
                    rows.push({
                                  rowKind: "entry",
                                  entryIndex: i,
                                  key: raw[i].key,
                                  appName: raw[i].appName,
                                  iconSource: raw[i].iconSource,
                                  iconColor: raw[i].iconColor,
                                  kindTag: raw[i].kind,
                                  tabText: raw[i].tabText !== undefined ? raw[i].tabText : "",
                                  detail: raw[i].detail !== undefined ? raw[i].detail : ""
                              })
                }
                if (rows.length === 0)
                    rows.push({ rowKind: "empty" })
                return rows
            }
            onFilteredEntriesProxyChanged: positionViewAtIndex(0, ListView.Beginning)

            delegate: Item {
                width: innerList.width
                height: rowKind === "header" ? 30 : rowKind === "empty" ? 40 : 52

                // --- group section header row
                Row {
                    visible: rowKind === "header"
                    anchors.bottom: parent.bottom
                    anchors.left: parent.left
                    spacing: 10
                    Text {
                        text: groupLabel
                        color: "#a2a2c0"
                        font.family: "Inter"
                        font.pixelSize: 12
                        font.weight: Font.DemiBold
                    }
                    Rectangle {
                        width: innerList.width - 160
                        height: 1
                        anchors.verticalCenter: parent.verticalCenter
                        color: Qt.rgba(255/255, 255/255, 255/255, 0.08)
                    }
                }

                // --- empty filter row
                Text {
                    visible: rowKind === "empty"
                    anchors.fill: parent
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                    text: "nothing matches the filter"
                    color: "#6b6b85"
                    font.family: "DM Sans"
                    font.pixelSize: 12
                }

                // --- one selectable entry row
                Rectangle {
                    visible: rowKind === "entry"
                    anchors.fill: parent
                    radius: 10

                    // Real selection: current when this row's entry index
                    // equals the overlay's selected position.
                    property bool isCurrent: entryIndex === altTabOverlay.selectedIndex

                    color: rowHover.containsMouse || isCurrent
                           ? Qt.rgba(168/255, 85/255, 247/255, 0.18)
                           : Qt.rgba(255/255, 255/255, 255/255, 0.03)
                    border.color: isCurrent ? Qt.rgba(168/255, 85/255, 247/255, 0.7) : "transparent"
                    border.width: isCurrent ? 1.4 : 0
                    Behavior on color { ColorAnimation { duration: 120 } }

                    Row {
                        anchors.fill: parent
                        anchors.margins: 10
                        spacing: 12

                        Canvas {
                            width: 30; height: 30
                            anchors.verticalCenter: parent.verticalCenter
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                if (shell !== null && shell.drawAppIcon !== undefined)
                                    shell.drawAppIcon(ctx, iconSource, iconColor, width, height)
                            }
                        }

                        Column {
                            anchors.verticalCenter: parent.verticalCenter
                            width: parent.width - 42 - kindTagText.width - 24
                            spacing: 2
                            Text {
                                width: parent.width
                                elide: Text.ElideRight
                                text: tabText.length > 0 ? appName + "  -  " + tabText : appName
                                color: "#e4e4f4"
                                font.family: "Inter"
                                font.pixelSize: 14
                            }
                            Text {
                                visible: detail.length > 0
                                width: parent.width
                                elide: Text.ElideRight
                                text: detail
                                color: "#84849e"
                                font.family: "DM Sans"
                                font.pixelSize: 11
                            }
                        }

                        Text {
                            id: kindTagText
                            anchors.verticalCenter: parent.verticalCenter
                            text: kindTag
                            color: "#7979a0"
                            font.family: "DM Sans"
                            font.pixelSize: 11
                        }
                    }

                    MouseArea {
                        id: rowHover
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            altTabOverlay.selectedIndex = entryIndex
                            altTabOverlay.commit()
                        }
                        onEntered: altTabOverlay.selectedIndex = entryIndex
                    }
                }
            }
        }

        Text {
            id: hintText
            anchors.bottom: parent.bottom
            anchors.bottomMargin: 20
            anchors.horizontalCenter: parent.horizontalCenter
            text: "Tab cycles · Enter applies · Escape cancels · type to filter"
            color: "#63637c"
            font.family: "DM Sans"
            font.pixelSize: 12
        }
    }
}
