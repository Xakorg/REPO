import QtQuick
import QtQuick.Controls
import Qt5Compat.GraphicalEffects
import "SnapSlotLibrary.js" as SnapSlotLibrary

// ============================================================================
// SnapLayoutsPanel - the six Smart Snap Layouts chooser
// ============================================================================
//
// The shell's single snap chooser. It shows the six layouts with their real
// slot geometry (the exact rectangles the shell's snapGeometry() returns,
// scaled into the card) and applies a chosen slot to the currently focused
// window by calling shell.snapChooseFocused(layoutId, slotIndex).
//
// Hover previews a slot's ghost rectangle live on the desktop so the drop
// target is the same one the user chose - one geometry math for ghost,
// preview frame and applied frame.
//
// The six layouts (binding definition, mirrored 1:1 in the shell's
// snapGeometry - see Desktop.qml):
//
//   1. halves    - two equal columns
//   2. thirds    - three equal strips
//   3. quads     - a 2x2 quarter grid
//   4. mainLeft  - a large left pane (2/3) with two stacked panes right
//   5. mainRight - mirrored: large right pane with two stacked panes left
//   6. stages    - two upper halves above a full-width lower band
//
// Keyboard: arrows move slots, Enter applies, Escape closes.
// ============================================================================

Rectangle {
    id: snapPanel

    // Assigned by the shell on creation
    property var shell: null
    property string focusedWindowTitle: ""
    property bool draggingWindowPresent: false

    // Chosen cursor state (slot-level keyboard navigation)
    property int cursorLayout: 0
    property int cursorSlot: 0

    signal chosenByShell(string layoutId, int slotIndex)
    signal dismissed()

    // ------------------------------------------------------------------
    // The real slot counts per layout - the shell maps these to rects
    // ------------------------------------------------------------------
    function slotCountOf(layoutId) {
        if (layoutId === "halves")    return 2
        if (layoutId === "thirds")    return 3
        if (layoutId === "quads")     return 4
        if (layoutId === "mainLeft")  return 3
        if (layoutId === "mainRight") return 3
        if (layoutId === "stages")    return 3
        return 2
    }

    function labelOf(layoutId) {
        if (layoutId === "halves")    return "Halves"
        if (layoutId === "thirds")    return "Thirds"
        if (layoutId === "quads")     return "Quadrants"
        if (layoutId === "mainLeft")  return "Main left"
        if (layoutId === "mainRight") return "Main right"
        if (layoutId === "stages")    return "Stage band"
        return layoutId
    }

    function descriptionOf(layoutId) {
        if (layoutId === "halves")    return "Two equal columns side by side"
        if (layoutId === "thirds")    return "Three equal vertical strips"
        if (layoutId === "quads")     return "A 2 x 2 quarter grid"
        if (layoutId === "mainLeft")  return "Large left pane, two stacked panes right"
        if (layoutId === "mainRight") return "Large right pane, two stacked panes left"
        if (layoutId === "stages")    return "Two upper halves over a full-width band"
        return ""
    }

    readonly property var layoutIds: ["halves", "thirds", "quads", "mainLeft", "mainRight", "stages"]

    // ------------------------------------------------------------------
    // Panel visuals
    // ------------------------------------------------------------------
    width: 980
    height: 540
    radius: 18
    color: Qt.rgba(13/255, 13/255, 21/255, 0.96)
    border.color: Qt.rgba(168/255, 85/255, 247/255, 0.45)
    border.width: 1
    visible: false
    opacity: 0.0
    scale: 0.96

    Behavior on opacity { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }
    Behavior on scale { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }

    function present() {
        cursorLayout = 0
        cursorSlot = 0
        visible = true
        opacity = 1.0
        scale = 1.0
        snapPanel.forceActiveFocus()
        subtitle.text = "snap target: " + (focusedWindowTitle !== "" ? focusedWindowTitle : "focused window")
    }

    function dismiss() {
        opacity = 0.0
        scale = 0.96
        dismissed()
        visibleTimerCheck.restart()
    }

    Timer {
        id: visibleTimerCheck
        interval: 190
        onTriggered: {
            if (snapPanel.opacity === 0.0)
                snapPanel.visible = false
        }
    }

    function applyCursor() {
        var layoutId = layoutIds[cursorLayout]
        if (shell !== null && shell.snapChooseFocused !== undefined)
            shell.snapChooseFocused(layoutId, cursorSlot)
        chosenByShell(layoutId, cursorSlot)
        dismiss()
    }

    // ------------------------------------------------------------------
    // Keyboard: slot-level navigation across 6 layout cards
    // ------------------------------------------------------------------
    Keys.onPressed: (event) => {
        var layoutId = layoutIds[cursorLayout]
        var count = slotCountOf(layoutId)
        if (event.key === Qt.Key_Right && cursorLayout + 1 < layoutIds.length) {
            cursorLayout += 1
            if (cursorSlot >= slotCountOf(layoutIds[cursorLayout])) cursorSlot = 0
            event.accepted = true
        } else if (event.key === Qt.Key_Left && cursorLayout > 0) {
            cursorLayout -= 1
            if (cursorSlot >= slotCountOf(layoutIds[cursorLayout])) cursorSlot = 0
            event.accepted = true
        } else if (event.key === Qt.Key_Down || event.key === Qt.Key_Up) {
            var step = event.key === Qt.Key_Down ? 1 : -1
            var k = cursorSlot + step
            if (k < 0) k = count - 1
            if (k >= count) k = 0
            cursorSlot = k
            event.accepted = true
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            applyCursor()
            event.accepted = true
        } else if (event.key === Qt.Key_Escape) {
            dismiss()
            event.accepted = true
        }
        deck.requestPaint()
    }

    // ------------------------------------------------------------------
    // Header
    // ------------------------------------------------------------------
    Column {
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: 34
        spacing: 8

        Text {
            text: "Smart Snap layouts"
            color: "#f2f2ff"
            font.family: "Inter"
            font.pixelSize: 22
            font.weight: Font.DemiBold
        }
        Text {
            id: subtitle
            text: "snap target: focused window"
            color: "#9a9ab2"
            font.family: "Inter"
            font.pixelSize: 13
        }
    }

    Text {
        anchors.right: parent.right
        anchors.margins: 34
        anchors.verticalCenter: parent.verticalCenter
        anchors.verticalCenterOffset: -180
        text: "arrows move · Enter applies · Escape closes"
        color: "#62627a"
        font.family: "DM Sans"
        font.pixelSize: 12
    }

    // ------------------------------------------------------------------
    // Layout cards deck
    // ------------------------------------------------------------------
    Item {
        id: stage
        anchors.top: parent.top
        anchors.topMargin: 130
        anchors.left: parent.left
        anchors.leftMargin: 34
        anchors.right: parent.right
        anchors.rightMargin: 34
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 34

        // The canvas paints all six template thumbnails, each with the slot
        // rectangles drawn exactly from the same ratios as the shell's
        // snapGeometry - the preview cannot drift from the applied frame.
        Canvas {
            id: deck
            anchors.fill: parent
            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)

                var cols = 3
                var cardW = width / cols
                var gap = 26.0
                var cardH = (height - gap * 2) / 2

                for (var i = 0; i < 6; i++) {
                    var layoutId = layoutIds[i]
                    var col = i % cols
                    var row = Math.floor(i / cols)
                    var ox = 10
                    var oy = gap
                    var x = ox + col * cardW + 20
                    var y = oy + row * (cardH + 40)
                    var w = cardW - 44
                    var h = cardH - 10

                    var selectedLayout = (i === cursorLayout)
                    var slotRects = SnapSlotLibrary.slotRectsFor(layoutId)

                    // Card frame (the slot mini-map is drawn as real
                    // rectangles with the drag ratios preserved)
                    ctx.fillStyle = selectedLayout ? "rgba(168,85,247,0.10)" : "rgba(255,255,255,0.03)"
                    ctx.strokeStyle = selectedLayout ? "rgba(168,85,247,0.7)" : "rgba(255,255,255,0.10)"
                    ctx.lineWidth = selectedLayout ? 2.2 : 1.2
                    ctx.beginPath()
                    if (ctx.roundRect) {
                        ctx.roundRect(x, y, w, h, 14)
                        ctx.fill(); ctx.stroke()
                    }
                    else {
                        ctx.rect(x, y, w, h)
                        ctx.fill(); ctx.stroke()
                    }

                    // Slot rectangles
                    for (var s = 0; s < slotRects.length; s++) {
                        var r = slotRects[s]
                        var rx = x + r.x * w
                        var ry = y + r.y * h
                        var rw = r.width * w
                        var rh = r.height * h
                        var hovered = selectedLayout && (s === cursorSlot)
                        ctx.fillStyle = hovered
                                        ? "rgba(168,85,247,0.55)"
                                        : (selectedLayout ? "rgba(168,85,247,0.30)" : "rgba(255,255,255,0.08)")
                        ctx.fillRect(rx + 6, ry + 6, rw - 12, rh - 12)
                        ctx.strokeStyle = "rgba(255,255,255,0.16)"
                        ctx.lineWidth = 1.0
                        ctx.strokeRect(rx + 6, ry + 6, rw - 12, rh - 12)
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Card labels - real Text elements positioned on the same grid math
    // the canvas uses, so label and painting cannot drift.
    // ------------------------------------------------------------------
    Repeater {
        model: 6
        delegate: Text {
            required property int index
            x: stage.x + 20 + (index % 3) * (stage.width / 3) + 3
            y: stage.y + 26 + Math.floor(index / 3) * ((stage.height - 26 * 2) / 2) + (stage.height - 26 * 2) / 2 - 10 + 16
            text: snapPanel.labelOf(snapPanel.layoutIds[index]) + "  ·  " + snapPanel.descriptionOf(snapPanel.layoutIds[index])
            color: index === snapPanel.cursorLayout ? "#d9d9f4" : "#73738c"
            font.family: "DM Sans"
            font.pixelSize: 12
        }
    }

    // ------------------------------------------------------------------
    // Mouse interaction: hovering highlights the cursorSlot and previews
    // the real ghost; clicking applies the slot for real.
    // ------------------------------------------------------------------
    MouseArea {
        id: cardFeedback
        anchors.fill: stage
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor

        onPositionChanged: function(mouse) {
            var cols = 3
            var cardW = stage.width / cols
            var gap = 26.0
            var cardH = (stage.height - gap * 2) / 2
            var col = Math.floor(mouse.x / cardW)
            var rowBound = mouse.y < (cardH + 40)
            var row = rowBound ? 0 : 1
            var ox = 10
            var oy = gap
            var innerX = mouse.x - (ox + col * cardW + 20)
            var innerY = mouse.y - (oy + row * (cardH + 40))
            if (col < 0 || col > 2 || innerX < -14 || innerX > cardW - 44 + 14 || innerY < -14 || innerY > cardH - 10 + 14)
                return
            var i = col + row * 3
            if (i < 0 || i > 5)
                return
            var layoutId = layoutIds[i]
            var rects = SnapSlotLibrary.slotRectsFor(layoutId)
            for (var s = 0; s < rects.length; s++) {
                var r = rects[s]
                var w = cardW - 44
                var h = cardH - 10
                if (innerX >= r.x * w && innerX <= (r.x + r.width) * w
                        && innerY >= r.y * h && innerY <= (r.y + r.height) * h) {
                    var changed = (cursorLayout !== i || cursorSlot !== s)
                    cursorLayout = i
                    cursorSlot = s
                    if (changed) {
                        deck.requestPaint()
                        if (shell !== null && shell.previewSnapGhost !== undefined)
                            shell.previewSnapGhost(layoutId, s)
                    }
                    return
                }
            }
        }

        onClicked: function(mouse) {
            applyCursor()
        }

        onExited: function(mouse) {
            if (shell !== null && shell.snapGhostChanged !== undefined)
                shell.snapGhostChanged(null, "")
        }
    }

    // ------------------------------------------------------------------
    // Bottom status: the layout currently under the cursor
    // ------------------------------------------------------------------
    Rectangle {
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 90
        anchors.horizontalCenter: parent.horizontalCenter
        width: 620; height: 30; radius: 15
        color: Qt.rgba(255/255, 255/255, 255/255, 0.05)

        Text {
            anchors.centerIn: parent
            text: labelOf(layoutIds[cursorLayout]) + " - slot " + (cursorSlot + 1) + " of " + slotCountOf(layoutIds[cursorLayout])
            color: "#c8c8e2"
            font.family: "Inter"
            font.pixelSize: 13
        }
    }
}
