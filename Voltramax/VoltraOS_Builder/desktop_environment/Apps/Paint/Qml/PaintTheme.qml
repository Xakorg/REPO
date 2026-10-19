import QtQuick 2.15

/*
    PaintTheme.qml

    A single, instantiable palette object for the whole Paint application. The
    root window creates exactly one instance and hands it to every child as the
    `theme` property. Doing it this way (rather than a QML singleton) keeps the
    theme overridable and testable: a component can be instantiated with a
    different theme object without any global state.

    Every token below is a real value used by at least one component in this
    application. There is no "just in case" colour; if a token is not referenced
    anywhere it does not belong here.

    The two palettes are complete, not deltas: `darkTheme` and `lightTheme` both
    define the same key set, so switching theme.dark at runtime never leaves a
    stale colour behind on a binding.
*/

QtObject {
    id: theme

    // -----------------------------------------------------------------------
    // Which palette is active. QML can bind this to a toggle; every other
    // property below is derived from it and therefore updates automatically.
    // -----------------------------------------------------------------------
    property bool dark: true

    // -----------------------------------------------------------------------
    // Surfaces. Ordered from furthest-back to nearest-to-content so the
    // stacking is readable in the components.
    // -----------------------------------------------------------------------
    readonly property color windowBg: dark ? "#0b0d13" : "#f4f5f7"
    readonly property color chromeBg: dark ? "#11141c" : "#ffffff"
    readonly property color panelBg: dark ? "#141823" : "#fbfbfd"
    readonly property color panelAlt: dark ? "#1a1f2c" : "#eef0f5"
    readonly property color fieldBg: dark ? "#0f131c" : "#ffffff"
    readonly property color canvasFrame: dark ? "#05060a" : "#d9dce3"
    readonly property color raised: dark ? "#202636" : "#e7eaf1"

    // -----------------------------------------------------------------------
    // Lines and separators drawn on top of surfaces.
    // -----------------------------------------------------------------------
    readonly property color border: dark ? "#2a3040" : "#d8dbe3"
    readonly property color borderStrong: dark ? "#3a4256" : "#c2c7d2"
    readonly property color divider: dark ? "#232a38" : "#e6e8ee"

    // -----------------------------------------------------------------------
    // Text.
    // -----------------------------------------------------------------------
    readonly property color text: dark ? "#e7eaf2" : "#1b1f28"
    readonly property color textDim: dark ? "#9aa2b6" : "#5c6577"
    readonly property color textFaint: dark ? "#6b7385" : "#8b93a3"
    readonly property color textOnAccent: "#0b0d13"

    // -----------------------------------------------------------------------
    // Brand / accent. Amber is the Paint accent so it stands apart from the
    // blue used by other VoltraMax apps.
    // -----------------------------------------------------------------------
    readonly property color accent: dark ? "#eab308" : "#c99000"
    readonly property color accentDim: dark ? "#8a6a08" : "#e0b64a"
    readonly property color accentText: dark ? "#fde68a" : "#7a5c00"

    // -----------------------------------------------------------------------
    // State colours.
    // -----------------------------------------------------------------------
    readonly property color danger: dark ? "#ef4444" : "#dc2626"
    readonly property color warning: dark ? "#f59e0b" : "#d97706"
    readonly property color ok: dark ? "#22c55e" : "#16a34a"
    readonly property color info: dark ? "#38bdf8" : "#0284c7"

    // -----------------------------------------------------------------------
    // Tool colours. Each drawing tool has a stable hue so the palette reads
    // as a legend once a user has used the app for a minute.
    // -----------------------------------------------------------------------
    readonly property color toolInk: dark ? "#c7d0e0" : "#374151"
    readonly property color toolEraser: dark ? "#f0a5a5" : "#c0392b"
    readonly property color toolShape: dark ? "#a5c8f0" : "#1d4ed8"
    readonly property color toolText: dark ? "#f0d5a5" : "#a16207"
    readonly property color toolSelect: dark ? "#a5f0c8" : "#047857"
    readonly property color toolUtility: dark ? "#c9a5f0" : "#7c3aed"

    // -----------------------------------------------------------------------
    // Selection / overlay colours. The marching-ants preview and the snap hint
    // share these so an isolated selection looks the same everywhere.
    // -----------------------------------------------------------------------
    readonly property color selectionEdge: dark ? "#38bdf8" : "#0284c7"
    readonly property color selectionFill: dark ? "#1f38bdf8" : "#280284c7"
    readonly property color symAxis: dark ? "#f472b6" : "#db2777"
    readonly property color gridLine: dark ? "#202836" : "#e2e5ec"
    readonly property color guideLine: dark ? "#16a34a80" : "#16a34a60"
    readonly property color snapHint: dark ? "#fbbf24" : "#b45309"

    // -----------------------------------------------------------------------
    // Geometry. A small, fixed radius scale keeps every rounded corner in the
    // app consistent without every component inventing its own number.
    // -----------------------------------------------------------------------
    readonly property int radiusSm: 6
    readonly property int radiusMd: 10
    readonly property int radiusLg: 16
    readonly property int radiusPill: 999

    readonly property int spaceXs: 4
    readonly property int spaceSm: 8
    readonly property int spaceMd: 12
    readonly property int spaceLg: 18
    readonly property int spaceXl: 26

    readonly property int controlHeight: 30
    readonly property int controlHeightLg: 36
    readonly property int toolButton: 40
    readonly property int topBarHeight: 76
    readonly property int statusBarHeight: 30
    readonly property int sidePanelWidth: 300

    // -----------------------------------------------------------------------
    // Type. The UI uses a compact sans stack; document text (rendered by
    // TextEngine) picks its own family and is not affected by these.
    // -----------------------------------------------------------------------
    readonly property string fontFamily: "Segoe UI"
    readonly property string monoFamily: "Cascadia Mono"
    readonly property int fontXs: 10
    readonly property int fontSm: 11
    readonly property int fontMd: 13
    readonly property int fontLg: 16
    readonly property int fontXl: 20

    // -----------------------------------------------------------------------
    // Motion. Durations are deliberately short; a drawing tool must feel
    // instant even when the dock is animating.
    // -----------------------------------------------------------------------
    readonly property int durFast: 90
    readonly property int durMed: 160
    readonly property int durSlow: 260

    // -----------------------------------------------------------------------
    // Helper: pick a readable foreground for an arbitrary colour. Used by the
    // swatch grid and the recent-colour chips so a label is always legible on
    // whatever the user chose. Accepts either a colour or a hex string: the
    // probe property coerces a string, which is the only way to turn a string
    // into a colour in QML without hand-writing a parser.
    // -----------------------------------------------------------------------
    property color _probe: "transparent"

    function onColour(c) {
        _probe = c
        // Rec. 709 luma; 0.55 is the knee where dark text starts to beat light.
        var luma = (0.2126 * _probe.r + 0.7152 * _probe.g + 0.0722 * _probe.b)
        return luma > 0.55 ? "#101319" : "#f4f6fb"
    }

    // -----------------------------------------------------------------------
    // Helper: alpha-blend `over` visually onto `under` without needing a
    // Rectangle. Returns a plain colour string. Used where a component needs
    // the composited result for a text-on-chip legibility decision.
    // -----------------------------------------------------------------------
    function blend(over, under) {
        var a = over.a
        return Qt.rgba(over.r * a + under.r * (1 - a),
                       over.g * a + under.g * (1 - a),
                       over.b * a + under.b * (1 - a),
                       under.a)
    }

    // -----------------------------------------------------------------------
    // Helper: the short label shown on a tool button. Kept here rather than in
    // the palette so the palette and the shortcut sheet cannot disagree.
    // -----------------------------------------------------------------------
    function toolShortLabel(toolId) {
        switch (toolId) {
        case 0: return "P"    // pencil
        case 1: return "N"    // pen
        case 2: return "B"    // brush
        case 3: return "M"    // marker
        case 4: return "A"    // airbrush
        case 5: return "C"    // calligraphy
        case 6: return "E"    // eraser stroke
        case 7: return "EP"   // eraser pixel
        case 8: return "F"    // fill
        case 9: return "I"    // eyedropper
        case 10: return "L"   // line
        case 11: return "R"   // rectangle
        case 12: return "O"   // ellipse
        case 13: return "Y"   // polygon
        case 14: return "PL"  // polyline
        case 15: return "S"   // star
        case 16: return "AR"  // arrow
        case 17: return "T"   // text
        case 18: return "MS"  // marquee
        case 19: return "LS"  // lasso
        case 20: return "W"   // wand
        case 21: return "V"   // move
        case 22: return "TR"  // transform
        default: return "?"
        }
    }

    // -----------------------------------------------------------------------
    // Helper: the full tool name. Mirrors the C++ toolName() table so the UI
    // never has to round-trip to the engine just to label a button.
    // -----------------------------------------------------------------------
    function toolFullName(toolId) {
        switch (toolId) {
        case 0: return "Pencil"
        case 1: return "Pen"
        case 2: return "Brush"
        case 3: return "Marker"
        case 4: return "Airbrush"
        case 5: return "Calligraphy"
        case 6: return "Eraser"
        case 7: return "Pixel Eraser"
        case 8: return "Flood Fill"
        case 9: return "Eyedropper"
        case 10: return "Line"
        case 11: return "Rectangle"
        case 12: return "Ellipse"
        case 13: return "Polygon"
        case 14: return "Polyline"
        case 15: return "Star"
        case 16: return "Arrow"
        case 17: return "Text"
        case 18: return "Rectangle Select"
        case 19: return "Lasso"
        case 20: return "Magic Wand"
        case 21: return "Move"
        case 22: return "Transform"
        default: return "Tool"
        }
    }

    // -----------------------------------------------------------------------
    // Helper: the accent colour a tool button highlights with, grouped by the
    // category the tool belongs to.
    // -----------------------------------------------------------------------
    function toolAccent(toolId) {
        if (toolId <= 7)
            return toolInk
        if (toolId === 8 || toolId === 9)
            return toolUtility
        if (toolId >= 10 && toolId <= 16)
            return toolShape
        if (toolId === 17)
            return toolText
        return toolSelect
    }

    // -----------------------------------------------------------------------
    // Helper: blend-mode display names, indexed the same way as the C++
    // BlendModeId enum. Kept in sync by hand with PaintTypes.h.
    // -----------------------------------------------------------------------
    readonly property var blendNames: [
        "Normal", "Multiply", "Screen", "Overlay", "Darken", "Lighten",
        "Colour Dodge", "Colour Burn", "Hard Light", "Soft Light",
        "Difference", "Exclusion", "Add", "Subtract", "Divide"
    ]

    function blendName(id) {
        if (id < 0 || id >= blendNames.length)
            return "Normal"
        return blendNames[id]
    }

    // -----------------------------------------------------------------------
    // Helper: symmetry mode display names, indexed like SymmetryModeId.
    // -----------------------------------------------------------------------
    readonly property var symmetryNames: [
        "Off", "Mirror Vertical", "Mirror Horizontal", "Mirror Quad", "Radial"
    ]

    function symmetryName(id) {
        if (id < 0 || id >= symmetryNames.length)
            return "Off"
        return symmetryNames[id]
    }

    // -----------------------------------------------------------------------
    // Helper: nib mode display names, indexed like NibModeId.
    // -----------------------------------------------------------------------
    readonly property var nibNames: ["Round", "Chisel", "Fountain"]

    function nibName(id) {
        if (id < 0 || id >= nibNames.length)
            return "Round"
        return nibNames[id]
    }

    // -----------------------------------------------------------------------
    // Helper: a human-readable byte size, used by the layer memory readout and
    // the autosave budget indicator. Binary units because this is memory, not
    // network throughput.
    // -----------------------------------------------------------------------
    function bytes(n) {
        if (n === undefined || n === null || n < 0)
            return "0 B"
        if (n < 1024)
            return n + " B"
        if (n < 1024 * 1024)
            return (n / 1024).toFixed(1) + " KB"
        if (n < 1024 * 1024 * 1024)
            return (n / (1024 * 1024)).toFixed(1) + " MB"
        return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB"
    }

    // -----------------------------------------------------------------------
    // Helper: format a zoom factor the way a drawing app does, e.g. 1 -> 100%,
    // 0.25 -> 25%, 4 -> 400%.
    // -----------------------------------------------------------------------
    function zoomPercent(z) {
        if (z >= 1)
            return Math.round(z * 100) + "%"
        return (z * 100).toFixed(0) + "%"
    }
}
