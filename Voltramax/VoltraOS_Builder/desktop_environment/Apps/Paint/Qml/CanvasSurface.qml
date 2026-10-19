import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

/*
    CanvasSurface.qml

    Hosts the C++ canvas item returned by PaintEngine.createCanvasItem(). The
    item owns all of the heavy painting: layer compositing, stroke replay, grid,
    guides, symmetry axes, selection marching ants, the shape preview and the
    snap hint. This file only owns the surrounding chrome - the frame, the
    floating zoom controls, and the live input readout - so the drawing surface
    itself never depends on QML timing.

    The item is created once and re-parented here. Resizing the host writes the
    new size straight through to the item, which repaints itself whenever the
    engine raises compositeChanged.
*/

Item {
    id: surface

    property var theme
    property var engine

    // Mirror of the engine's zoom, kept so the zoom pill can animate smoothly
    // without writing to the engine on every frame of the animation.
    property real shownZoom: engine ? engine.zoom : 1.0

    // -----------------------------------------------------------------------
    // The actual canvas. A dark frame sits behind the item so the painted page
    // always reads as a page even before the first composite arrives.
    // -----------------------------------------------------------------------
    Rectangle {
        id: frame
        anchors.fill: parent
        color: surface.theme.canvasFrame
        clip: true

        // The item is created here rather than declared inline because it is a
        // C++ type that is not registered with the QML engine; the factory on
        // PaintEngine is the only sanctioned way to make one.
        Item {
            id: canvasHost
            anchors.fill: parent
            anchors.margins: 0
            focus: true

            property var canvasItem: null

            function attachCanvas() {
                if (!surface.engine)
                    return
                if (canvasItem)
                    return
                canvasItem = surface.engine.createCanvasItem()
                if (!canvasItem)
                    return
                canvasItem.parent = canvasHost
                canvasItem.x = 0
                canvasItem.y = 0
                canvasItem.width = canvasHost.width
                canvasItem.height = canvasHost.height
                canvasItem.focus = true
                canvasItem.forceActiveFocus()
            }

            function syncSize() {
                if (!canvasItem)
                    return
                canvasItem.width = canvasHost.width
                canvasItem.height = canvasHost.height
            }

            Component.onCompleted: attachCanvas()
            onWidthChanged: syncSize()
            onHeightChanged: syncSize()
        }

        // A soft inner border so the page edge is visible against the frame.
        Rectangle {
            anchors.fill: parent
            color: "transparent"
            border.color: surface.theme.border
            border.width: 1
            z: 5
        }
    }

    // -----------------------------------------------------------------------
    // Live input HUD. Bottom-left. Reads the engine's live properties, which
    // only ever hold real values from the last pointer event.
    // -----------------------------------------------------------------------
    Rectangle {
        id: inputHud
        visible: surface.engine && surface.engine.pointerName !== ""
        anchors.left: parent.left
        anchors.bottom: parent.bottom
        anchors.margins: surface.theme.spaceMd
        width: hudColumn.width + surface.theme.spaceLg
        height: hudColumn.height + surface.theme.spaceMd
        radius: surface.theme.radiusMd
        color: Qt.rgba(0, 0, 0, surface.theme.dark ? 0.55 : 0.35)
        border.color: surface.theme.borderStrong

        Column {
            id: hudColumn
            anchors.centerIn: parent
            spacing: 3

            Row {
                spacing: surface.theme.spaceSm
                Text {
                    text: "DEVICE"
                    color: surface.theme.textFaint
                    font.family: surface.theme.fontFamily
                    font.pixelSize: surface.theme.fontXs
                }
                Text {
                    text: surface.engine ? surface.engine.pointerName : ""
                    color: surface.theme.text
                    font.family: surface.theme.fontFamily
                    font.pixelSize: surface.theme.fontSm
                    font.bold: true
                }
            }

            Row {
                spacing: surface.theme.spaceSm
                Text {
                    text: "PRESSURE"
                    color: surface.theme.textFaint
                    font.family: surface.theme.fontFamily
                    font.pixelSize: surface.theme.fontXs
                }
                Text {
                    text: surface.engine
                          ? (surface.engine.livePressure * 100).toFixed(0) + "%"
                          : "-"
                    color: surface.theme.text
                    font.family: surface.theme.monoFamily
                    font.pixelSize: surface.theme.fontSm
                }
            }

            Row {
                spacing: surface.theme.spaceSm
                Text {
                    text: "TILT"
                    color: surface.theme.textFaint
                    font.family: surface.theme.fontFamily
                    font.pixelSize: surface.theme.fontXs
                }
                Text {
                    text: surface.engine
                          ? surface.engine.liveTilt.toFixed(1) + " deg"
                          : "-"
                    color: surface.theme.text
                    font.family: surface.theme.monoFamily
                    font.pixelSize: surface.theme.fontSm
                }
            }

            Text {
                text: surface.engine ? surface.engine.liveReadout : ""
                visible: text.length > 0
                color: surface.theme.textFaint
                font.family: surface.theme.monoFamily
                font.pixelSize: surface.theme.fontXs
            }
        }
    }

    // -----------------------------------------------------------------------
    // Floating zoom pill. Top-right. Anchored so it never covers the page
    // centre where the user is almost certainly drawing.
    // -----------------------------------------------------------------------
    Rectangle {
        id: zoomPill
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: surface.theme.spaceMd
        width: zoomRow.width + surface.theme.spaceMd
        height: surface.theme.controlHeight
        radius: surface.theme.radiusPill
        color: Qt.rgba(0, 0, 0, surface.theme.dark ? 0.55 : 0.30)
        border.color: surface.theme.borderStrong

        Row {
            id: zoomRow
            anchors.centerIn: parent
            spacing: 2

            Button {
                text: "-"
                width: 34
                height: parent.parent.height - 4
                enabled: surface.engine && surface.engine.zoom > 0.021
                flat: true
                onClicked: surface.engine.zoomAt(
                               Qt.point(surface.width / 2, surface.height / 2),
                               1 / 1.25)
                contentItem: Text {
                    text: parent.text
                    color: parent.enabled ? surface.theme.text : surface.theme.textFaint
                    font.pixelSize: surface.theme.fontLg
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
                background: Rectangle {
                    radius: surface.theme.radiusPill
                    color: parent.hovered ? surface.theme.raised : "transparent"
                }
            }

            Text {
                id: zoomLabel
                text: surface.engine
                      ? surface.theme.zoomPercent(surface.shownZoom)
                      : "100%"
                color: surface.theme.text
                font.family: surface.theme.monoFamily
                font.pixelSize: surface.theme.fontSm
                width: 52
                horizontalAlignment: Text.AlignHCenter
                verticalAlignment: Text.AlignVCenter
            }

            Button {
                text: "+"
                width: 34
                height: parent.parent.height - 4
                enabled: surface.engine && surface.engine.zoom < 63.9
                flat: true
                onClicked: surface.engine.zoomAt(
                               Qt.point(surface.width / 2, surface.height / 2),
                               1.25)
                contentItem: Text {
                    text: parent.text
                    color: parent.enabled ? surface.theme.text : surface.theme.textFaint
                    font.pixelSize: surface.theme.fontLg
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
                background: Rectangle {
                    radius: surface.theme.radiusPill
                    color: parent.hovered ? surface.theme.raised : "transparent"
                }
            }

            Rectangle { width: 1; height: 16; color: surface.theme.divider }

            Button {
                text: "Fit"
                height: parent.parent.height - 4
                flat: true
                onClicked: surface.engine.zoomToFit(surface.width, surface.height)
                contentItem: Text {
                    text: parent.text
                    color: surface.theme.text
                    font.pixelSize: surface.theme.fontXs
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
                background: Rectangle {
                    radius: surface.theme.radiusPill
                    color: parent.hovered ? surface.theme.raised : "transparent"
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Tool badge. Top-left. Shows the active tool so a user returning to the
    // app always knows what a stroke will do.
    // -----------------------------------------------------------------------
    Rectangle {
        id: toolBadge
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.margins: surface.theme.spaceMd
        width: toolBadgeRow.width + surface.theme.spaceLg
        height: surface.theme.controlHeight
        radius: surface.theme.radiusPill
        color: Qt.rgba(0, 0, 0, surface.theme.dark ? 0.55 : 0.30)
        border.color: surface.engine
                      ? surface.theme.toolAccent(surface.engine.tool)
                      : surface.theme.borderStrong

        Row {
            id: toolBadgeRow
            anchors.centerIn: parent
            spacing: surface.theme.spaceSm

            Rectangle {
                width: 18
                height: 18
                radius: 4
                color: surface.engine
                       ? surface.theme.toolAccent(surface.engine.tool)
                       : surface.theme.raised
                Text {
                    anchors.centerIn: parent
                    text: surface.engine
                          ? surface.theme.toolShortLabel(surface.engine.tool)
                          : "?"
                    color: surface.theme.textOnAccent
                    font.pixelSize: 9
                    font.bold: true
                }
            }

            Text {
                text: surface.engine ? surface.engine.toolLabel : "Tool"
                color: surface.theme.text
                font.family: surface.theme.fontFamily
                font.pixelSize: surface.theme.fontSm
                font.bold: true
            }
        }
    }

    // -----------------------------------------------------------------------
    // Selection chip. Bottom-right, only while a selection exists. Shows the
    // kind and pixel count so the user can tell a stray one-pixel selection
    // from a full-canvas marquee.
    // -----------------------------------------------------------------------
    Rectangle {
        id: selectionChip
        visible: surface.engine && surface.engine.selectionActive
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.margins: surface.theme.spaceMd
        width: selRow.width + surface.theme.spaceLg
        height: surface.theme.controlHeight
        radius: surface.theme.radiusPill
        color: Qt.rgba(0, 0, 0, surface.theme.dark ? 0.55 : 0.30)
        border.color: surface.theme.selectionEdge

        Row {
            id: selRow
            anchors.centerIn: parent
            spacing: surface.theme.spaceSm

            Text {
                text: surface.engine ? surface.engine.selectionKind : ""
                color: surface.theme.selectionEdge
                font.family: surface.theme.fontFamily
                font.pixelSize: surface.theme.fontSm
                font.bold: true
            }

            Text {
                text: surface.engine
                      ? (surface.engine.selectionBounds.width.toFixed(0)
                         + " x " + surface.engine.selectionBounds.height.toFixed(0))
                      : ""
                color: surface.theme.text
                font.family: surface.theme.monoFamily
                font.pixelSize: surface.theme.fontXs
            }

            Text {
                text: surface.engine
                      ? (surface.engine.selectionFillRatio * 100).toFixed(1) + "%"
                      : ""
                color: surface.theme.textDim
                font.family: surface.theme.monoFamily
                font.pixelSize: surface.theme.fontXs
            }
        }
    }

    // -----------------------------------------------------------------------
    // Empty-state hint. Only ever visible if the engine somehow hands back no
    // canvas item, which is a real (not hypothetical) failure mode when the
    // QML engine is torn down mid-session.
    // -----------------------------------------------------------------------
    Column {
        anchors.centerIn: parent
        spacing: surface.theme.spaceSm
        visible: canvasHost.canvasItem === null
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: "Canvas unavailable"
            color: surface.theme.textDim
            font.pixelSize: surface.theme.fontLg
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: "PaintEngine.createCanvasItem() returned no item."
            color: surface.theme.textFaint
            font.pixelSize: surface.theme.fontSm
        }
    }
}
