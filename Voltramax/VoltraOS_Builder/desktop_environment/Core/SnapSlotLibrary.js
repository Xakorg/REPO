// SnapSlotLibrary.js - the single source of truth for Smart Snap slot
// rectangles, in normalised screen ratios (x, y, width, height).
//
// Desktop.qml imports this SAME table for snapGeometry(), SnapLayoutsPanel
// imports it for the card thumbnails. One table means the ghost preview, the
// card thumbnail and the applied frame can never disagree.
//
// The six layouts:
//   halves    - two equal columns
//   thirds    - three equal vertical strips
//   quads     - a 2x2 quarter grid
//   mainLeft  - large left pane (2/3) + two stacked panes right
//   mainRight - mirrored main layout
//   stages    - two upper halves over a full-width lower band
//
// Edge-screen zones (drag-to-edge snap) are the "halves" flow plus
// top-zone maximize, also mapped in Desktop.qml.

.pragma library

var LAYOUTS = {
    "halves": [
        { x: 0.0,  y: 0.0, width: 0.5,  height: 1.0 },
        { x: 0.5,  y: 0.0, width: 0.5,  height: 1.0 }
    ],
    "thirds": [
        { x: 0.0, y: 0.0, width: 0.3333, height: 1.0 },
        { x: 0.3333, y: 0.0, width: 0.3334, height: 1.0 },
        { x: 0.6667, y: 0.0, width: 0.3333, height: 1.0 }
    ],
    "quads": [
        { x: 0.0, y: 0.0,   width: 0.5, height: 0.5 },
        { x: 0.5, y: 0.0,   width: 0.5, height: 0.5 },
        { x: 0.0, y: 0.5,   width: 0.5, height: 0.5 },
        { x: 0.5, y: 0.5,   width: 0.5, height: 0.5 }
    ],
    "mainLeft": [
        { x: 0.0, y: 0.0, width: 0.6667, height: 1.0 },
        { x: 0.6667, y: 0.0, width: 0.3333, height: 0.5 },
        { x: 0.6667, y: 0.5, width: 0.3333, height: 0.5 }
    ],
    "mainRight": [
        { x: 0.3333, y: 0.0, width: 0.6667, height: 1.0 },
        { x: 0.0, y: 0.0, width: 0.3333, height: 0.5 },
        { x: 0.0, y: 0.5, width: 0.3333, height: 0.5 }
    ],
    "stages": [
        { x: 0.0, y: 0.0, width: 0.5,  height: 0.6667 },
        { x: 0.5, y: 0.0, width: 0.5,  height: 0.6667 },
        { x: 0.0, y: 0.6667, width: 1.0, height: 0.3333 }
    ]
};

function layoutIds() {
    return ["halves", "thirds", "quads", "mainLeft", "mainRight", "stages"];
}

function slotRectsFor(layoutId) {
    if (LAYOUTS[layoutId] !== undefined)
        return LAYOUTS[layoutId];
    return LAYOUTS["halves"];
}

function slotCount(layoutId) {
    var r = LAYOUTS[layoutId];
    return r !== undefined ? r.length : 0;
}
