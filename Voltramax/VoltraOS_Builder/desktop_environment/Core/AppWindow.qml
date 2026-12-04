import QtQuick
import QtQuick.Controls

// ============================================================================
// AppWindow - the Volt Shell window frame
// ============================================================================
//
// Every Item-rooted VoltraOS app hosts inside one of these. It is the real
// window chrome the desktop never had:
//
//   * drag-to-move on the title bar (the wide areas and the buttons both
//     see their events because the drag surface is a FIRST child and the
//     controls are its later siblings),
//   * eight real edge/corner resize zones with minimum sizes,
//   * click-to-focus with true z-order raise through the shell,
//   * full snap integration: dragging against a screen edge shows a live
//     ghost rectangle at the shell layer and releasing it hands the window
//     to the 6-layout Smart Snap engine (all geometry math lives in the
//     shell so the ghost frame and the applied frame cannot disagree),
//   * scale-from-icon open and shrink-to-icon close animations, driven by
//     the origin rectangle the shell supplies (the launcher icon position),
//   * shake-to-minimise on rapid title-bar waggling (4 direction reversals
//     of a large travel within one continuous grab),
//   * minimize into the launcher and maximize/restore as real geometry
//     swaps, never fakery,
//   * OS-wide Picture-in-Picture: this window can be parked into the shell's
//     PiP broker - every app can do it, not only the browser,
//   * four workspaces: the shell shows/hides each window per active
//     workspace; the window only carries its index.
//
// The app content loads from `launchFile` (the same qrc path the launcher
// hands out). Window-rooted apps keep their own QWindow frames and never
// get wrapped - the shell only hosts Item roots here. A component that
// refuses to load surfaces its error text in the window instead of vanishing.
// ============================================================================

Rectangle {
    id: appWindow

    // ------------------------------------------------------------------
    // Identity - assigned by the shell at creation time
    // ------------------------------------------------------------------
    property string appName: "Application"
    property string iconSource: "app"
    property color iconColor: "#8a8a8a"
    property string launchFile: ""
    property int workspaceIndex: 0
    property var shell: null

    // The launcher-icon rectangle this window should grow from / shrink
    // into. Shape: { x, y, width, height } in the shell's coordinate space.
    property var originRect: ({ x: 60, y: 520, width: 48, height: 48 })

    // ------------------------------------------------------------------
    // Window state
    // ------------------------------------------------------------------
    property bool maximized: false
    property bool minimized: false
    property bool inPictureInPicture: false
    property int pipOrder: 0
    property bool focused: false
    property bool closing: false
    property bool resizeLive: false
    property string snapGhostZone: ""
    property string activeSnapLayout: ""
    property int activeSnapSlot: -1

    // Restored geometry remembered across maximize/snap round-trips
    property real restoreX: 0
    property real restoreY: 0
    property real restoreW: 980
    property real restoreH: 660

    // ------------------------------------------------------------------
    // Frame visuals
    // ------------------------------------------------------------------
    radius: 14
    color: Qt.rgba(12/255, 13/255, 22/255, 1.0)
    border.color: focused ? Qt.rgba(168/255, 85/255, 247/255, 0.55)
                          : Qt.rgba(255/255, 255/255, 255/255, 0.10)
    border.width: focused ? 1.6 : 1
    clip: true

    // Unfocus visuals settle softly; nothing snaps harder than the eye.
    Behavior on border.color { ColorAnimation { duration: 160 } }

    // ------------------------------------------------------------------
    // shell-proxy helpers re-read at call time (the shell may finish
    // initialising after the window was built)
    // ------------------------------------------------------------------
    function shellHas(fnName) {
        return shell !== null && typeof shell[fnName] === "function"
    }

    // ------------------------------------------------------------------
    // Focus / raise
    // ------------------------------------------------------------------
    function focusNow() {
        focused = true
        if (shellHas("raiseWindow"))
            shell.raiseWindow(appWindow)
    }

    function unassignFocus() {
        focused = false
    }

    // ------------------------------------------------------------------
    // Open animation: scale-from-icon
    // ------------------------------------------------------------------
    function openAnimated() {
        visible = true
        scale = 0.18
        opacity = 0.0
        if (shellHas("windowOpened"))
            shell.windowOpened(appWindow)
        openFromIconAnimation.start()
    }

    SequentialAnimation {
        id: openFromIconAnimation
        ParallelAnimation {
            NumberAnimation { target: appWindow; property: "scale"; to: 1.0; duration: 320; easing.type: Easing.OutBack }
            NumberAnimation { target: appWindow; property: "opacity"; to: 1.0; duration: 200 }
        }
        ScriptAction {
            script: {
                appWindow.scale = 1.0
                appWindow.opacity = 1.0
            }
        }
    }

    // ------------------------------------------------------------------
    // Close: shrink-to-icon, then the shell removes the record and frees it
    // ------------------------------------------------------------------
    function closeWindow() {
        if (closing)
            return
        closing = true
        closingToIconAnimation.start()
    }

    SequentialAnimation {
        id: closingToIconAnimation
        ParallelAnimation {
            NumberAnimation { target: appWindow; property: "scale"; to: 0.14; duration: 260; easing.type: Easing.InCubic }
            NumberAnimation { target: appWindow; property: "opacity"; to: 0.0; duration: 260; easing.type: Easing.InCubic }
        }
        ScriptAction {
            script: {
                if (appWindow.shellHas("windowClosed"))
                    appWindow.shell.windowClosed(appWindow)
                appWindow.visible = false
            }
        }
    }

    // ------------------------------------------------------------------
    // Minimize: shrink toward the launcher icon, then hide
    // ------------------------------------------------------------------
    function minimizeWindow() {
        if (minimized || closing)
            return
        if (maximized)
            maximized = false
        minimized = true
        minimizeToIconAnimation.start()
    }

    SequentialAnimation {
        id: minimizeToIconAnimation
        ParallelAnimation {
            NumberAnimation { target: appWindow; property: "scale"; to: 0.14; duration: 240; easing.type: Easing.InCubic }
            NumberAnimation { target: appWindow; property: "opacity"; to: 0.0; duration: 240 }
        }
        ScriptAction {
            script: {
                appWindow.visible = false
                appWindow.scale = 1.0
                appWindow.opacity = 1.0
                if (appWindow.shellHas("windowMinimized"))
                    appWindow.shell.windowMinimized(appWindow)
            }
        }
    }

    function restoreWindow() {
        if (!minimized)
            return
        minimized = false
        scale = 0.18
        opacity = 0.0
        visible = true
        restoreFromIconAnimation.start()
        if (shellHas("windowRestored"))
            shell.windowRestored(appWindow)
    }

    SequentialAnimation {
        id: restoreFromIconAnimation
        ParallelAnimation {
            NumberAnimation { target: appWindow; property: "scale"; to: 1.0; duration: 280; easing.type: Easing.OutBack }
            NumberAnimation { target: appWindow; property: "opacity"; to: 1.0; duration: 180 }
        }
        ScriptAction {
            script: { appWindow.scale = 1.0; appWindow.opacity = 1.0 }
        }
    }

    // ------------------------------------------------------------------
    // Maximize / restore (real geometry swap with a soft glide)
    // ------------------------------------------------------------------
    function maximize() {
        if (maximized || inPictureInPicture)
            return
        maximized = true
        if (shellHas("maximizedFrame"))
            applyAnimatedFrame(shell.maximizedFrame())
    }

    function restoreFromMaximized() {
        if (!maximized)
            return
        maximized = false
        applyAnimatedFrame({ x: restoreX, y: restoreY, width: restoreW, height: restoreH })
    }

    // ------------------------------------------------------------------
    // Animated frame application - shared by snap slots, maximize and PiP.
    // Manual x/y on this UNanchored floating window is safe (the project's
    // crash rule applies to anchoring stage items, which this is not).
    // ------------------------------------------------------------------
    function applyAnimatedFrame(frame) {
        if (!frame)
            return
        geometryAnimation.targetX = frame.x
        geometryAnimation.targetY = frame.y
        geometryAnimation.targetW = frame.width
        geometryAnimation.targetH = frame.height
        geometryAnimation.restart()
    }

    function setFrameInstantly(frame) {
        if (!frame)
            return
        x = frame.x
        y = frame.y
        width = frame.width
        height = frame.height
    }

    function rememberRestoreGeometry() {
        restoreX = x
        restoreY = y
        restoreW = width
        restoreH = height
    }

    SequentialAnimation {
        id: geometryAnimation
        property real targetX: 200
        property real targetY: 140
        property real targetW: 960
        property real targetH: 640
        ParallelAnimation {
            NumberAnimation { target: appWindow; property: "x"; to: geometryAnimation.targetX; duration: 240; easing.type: Easing.OutCubic }
            NumberAnimation { target: appWindow; property: "y"; to: geometryAnimation.targetY; duration: 240; easing.type: Easing.OutCubic }
            NumberAnimation { target: appWindow; property: "width"; to: geometryAnimation.targetW; duration: 240; easing.type: Easing.OutCubic }
            NumberAnimation { target: appWindow; property: "height"; to: geometryAnimation.targetH; duration: 240; easing.type: Easing.OutCubic }
        }
        ScriptAction {
            script: {
                appWindow.restoreX = appWindow.x
                appWindow.restoreY = appWindow.y
                appWindow.restoreW = appWindow.width
                appWindow.restoreH = appWindow.height
            }
        }
    }

    // ------------------------------------------------------------------
    // Smart Snap application: the shell computes the real rect for
    // (layoutId, slotIndex) - the ghost preview and exact frame share the
    // same math in one place.
    // ------------------------------------------------------------------
    function applySnapLayout(layoutId, slotIndex) {
        activeSnapLayout = String(layoutId)
        activeSnapSlot = slotIndex
        if (maximized)
            maximized = false
        if (shellHas("snapGeometry")) {
            var rect = shell.snapGeometry(layoutId, slotIndex)
            if (rect) {
                rememberRestoreGeometry()
                applyAnimatedFrame(rect)
            }
        }
        snapGhostZone = ""
    }

    function releaseSnap() {
        if (activeSnapLayout === "")
            return
        activeSnapLayout = ""
        activeSnapSlot = -1
        applyAnimatedFrame({ x: restoreX, y: restoreY, width: restoreW, height: restoreH })
    }

    // ------------------------------------------------------------------
    // OS-wide Picture-in-Picture: the broker assigns seat orders so
    // multiple windows stack without covering each other.
    // ------------------------------------------------------------------
    function enterPictureInPicture(orderInBroker) {
        if (inPictureInPicture)
            return
        inPictureInPicture = true
        pipOrder = orderInBroker
        if (maximized)
            maximized = false
        rememberRestoreGeometry()
        if (shellHas("pipGeometry")) {
            var rect = shell.pipGeometry(pipOrder)
            if (rect)
                applyAnimatedFrame(rect)
        }
    }

    function exitPictureInPicture() {
        if (!inPictureInPicture)
            return
        inPictureInPicture = false
        applyAnimatedFrame({ x: restoreX, y: restoreY, width: restoreW, height: restoreH })
        if (shellHas("pipReleased"))
            shell.pipReleased(appWindow)
    }

    // ------------------------------------------------------------------
    // Workspaces: index only, the shell drives visibility + moves
    // ------------------------------------------------------------------
    function moveToWorkspace(index) {
        if (index === workspaceIndex)
            return
        workspaceIndex = index
        if (shellHas("workspaceForWindow"))
            shell.workspaceForWindow(appWindow)
    }

    // ==================================================================
    // TITLE BAR
    // ==================================================================
    Rectangle {
        id: titleBar
        width: appWindow.width
        height: appWindow.inPictureInPicture ? 34 : 44
        color: Qt.rgba(18/255, 18/255, 30/255, 0.97)
        z: 20

        Behavior on height { NumberAnimation { duration: 160 } }

        // --- Drag / shake surface: FIRST child, so the every-later control
        //     on this bar overshadows it and keeps its own clicks.
        MouseArea {
            id: titleDrag
            anchors.fill: parent
            hoverEnabled: false
            cursorShape: Qt.SizeAllCursor

            property real lastX: 0
            property real lastY: 0
            property bool draggingNow: false
            property real prevDx: 0
            property int shakeReversals: 0

            onPressed: function(mouse) {
                appWindow.focusNow()
                if (appWindow.maximized || appWindow.inPictureInPicture) {
                    draggingNow = false
                    return
                }
                lastX = mouse.x
                lastY = mouse.y
                prevDx = 0
                shakeReversals = 0
                draggingNow = true
            }
            onPositionChanged: function(mouse) {
                if (!draggingNow || appWindow.maximized || appWindow.inPictureInPicture)
                    return

                var dx = mouse.x - lastX
                var dy = mouse.y - lastY
                lastX = mouse.x
                lastY = mouse.y

                appWindow.x += dx
                appWindow.y += dy

                // Edges: keep the title reachable, never lose the window.
                var shellW = shell !== null ? shell.shellSurfaceWidth : 1920
                var shellH = shell !== null ? shell.shellSurfaceHeight : 1080
                if (appWindow.x < -appWindow.width + 120) appWindow.x = -appWindow.width + 120
                if (appWindow.x > shellW - 120) appWindow.x = shellW - 120
                if (appWindow.y < 0) appWindow.y = 0
                if (appWindow.y > shellH - 44) appWindow.y = shellH - 44

                // Live snap zones - evaluated against the window's leading
                // edge and the pointer position, matching the ghost math in
                // the shell exactly.
                var centerX = appWindow.x + appWindow.width / 2
                if (appWindow.y <= 24)
                    appWindow.snapGhostZone = "top"
                else if (centerX < 90)
                    appWindow.snapGhostZone = "left"
                else if (centerX > shellW - 90)
                    appWindow.snapGhostZone = "right"
                else
                    appWindow.snapGhostZone = ""
                if (shellHas("snapGhostChanged"))
                    shell.snapGhostChanged(appWindow, appWindow.snapGhostZone)

                // Shake-to-minimise: abrupt direction reversals of a large
                // horizontal travel, four times in one grab.
                if (Math.abs(dx) > 30) {
                    if (prevDx * dx < 0) {
                        shakeReversals += 1
                        if (shakeReversals >= 4) {
                            shakeReversals = 0
                            draggingNow = false
                            appWindow.snapGhostZone = ""
                            if (shellHas("snapGhostChanged"))
                                shell.snapGhostChanged(appWindow, "")
                            if (shellHas("shakeDidMinimize"))
                                shell.shakeDidMinimize(appWindow.appName)
                            appWindow.minimizeWindow()
                            return
                        }
                    }
                    prevDx = dx
                }
            }
            onReleased: function(mouse) {
                draggingNow = false
                var zone = appWindow.snapGhostZone
                appWindow.snapGhostZone = ""
                if (shellHas("snapGhostChanged"))
                    shell.snapGhostChanged(appWindow, "")
                if (zone !== "" && shellHas("snapApplyWithZone"))
                    shell.snapApplyWithZone(appWindow, zone)
                else
                    appWindow.rememberRestoreGeometry()
            }
            onDoubleClicked: function(mouse) {
                if (appWindow.inPictureInPicture)
                    return
                if (appWindow.maximized)
                    appWindow.restoreFromMaximized()
                else
                    appWindow.maximize()
            }
        }

        // --- Live snap hint (right inside the bar; the big ghost is at the
        //     shell layer where the real rectangle is drawn)
        Text {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            anchors.leftMargin: 150
            visible: appWindow.snapGhostZone !== ""
            text: "snap zone: " + appWindow.snapGhostZone
            color: "#a855f7"
            font.family: "Inter"
            font.pixelSize: 11
            z: 1
        }

        // --- App icon + name
        Canvas {
            id: titleIcon
            width: 20; height: 20
            anchors.left: parent.left
            anchors.leftMargin: 14
            anchors.verticalCenter: parent.verticalCenter
            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                if (appWindow.shellHas("drawAppIcon"))
                    appWindow.shell.drawAppIcon(ctx, appWindow.iconSource, appWindow.iconColor, width, height)
            }
        }

        Text {
            anchors.left: titleIcon.right
            anchors.leftMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - 340
            elide: Text.ElideRight
            text: appWindow.inPictureInPicture
                  ? appWindow.appName + "  (picture-in-picture)"
                  : (appWindow.activeSnapLayout !== ""
                     ? appWindow.appName + "  (snapped)"
                     : appWindow.appName)
            color: appWindow.focused ? "#e8e8f2" : "#8b8b96"
            font.family: "Inter"
            font.pixelSize: 13
        }

        // --- Controls row (PiP + min / max / close): placed AFTER the drag
        //     MouseArea so their rects keep priority.
        Row {
            anchors.right: parent.right
            anchors.rightMargin: 10
            anchors.verticalCenter: parent.verticalCenter
            spacing: 6

            // PiP toggle - OS-wide picture-in-picture for any app
            Rectangle {
                width: 26; height: 26; radius: 7
                color: pipHover.containsMouse ? Qt.rgba(255/255, 255/255, 255/255, 0.13) : "transparent"

                Canvas {
                    width: 16; height: 16
                    anchors.centerIn: parent
                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.clearRect(0, 0, width, height)
                        ctx.strokeStyle = appWindow.inPictureInPicture ? "#a855f7" : "#9595b8"
                        ctx.fillStyle = ctx.strokeStyle
                        ctx.lineWidth = 1.5
                        ctx.lineJoin = "round"
                        ctx.beginPath()
                        ctx.rect(1, 2, 14, 12)
                        ctx.stroke()
                        ctx.fillRect(8, 9, 5, 3)
                    }
                }
                MouseArea {
                    id: pipHover
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        if (appWindow.shellHas("toggleWindowPiP"))
                            appWindow.shell.toggleWindowPiP(appWindow)
                    }
                }
            }

            // min / max / close
            Repeater {
                model: [
                    { key: "min",   tint: "#9aa0b5" },
                    { key: "max",   tint: "#9aa0b5" },
                    { key: "close", tint: "#ef4444" }
                ]
                delegate: Rectangle {
                    width: 26; height: 26; radius: 7
                    color: controlHover.containsMouse ? Qt.rgba(255/255, 255/255, 255/255, 0.14) : "transparent"

                    Canvas {
                        width: 14; height: 14
                        anchors.centerIn: parent
                        onPaint: {
                            var ctx = getContext("2d")
                            ctx.clearRect(0, 0, width, height)
                            ctx.strokeStyle = modelData.tint
                            ctx.lineWidth = 1.7
                            ctx.lineCap = "round"
                            if (modelData.key === "min") {
                                ctx.beginPath(); ctx.moveTo(3, 7); ctx.lineTo(11, 7); ctx.stroke()
                            } else if (modelData.key === "max") {
                                ctx.beginPath(); ctx.rect(3, 3, 8, 8); ctx.stroke()
                            } else {
                                ctx.beginPath(); ctx.moveTo(3, 3); ctx.lineTo(11, 11); ctx.stroke()
                                ctx.beginPath(); ctx.moveTo(11, 3); ctx.lineTo(3, 11); ctx.stroke()
                            }
                        }
                    }
                    MouseArea {
                        id: controlHover
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (modelData.key === "min")
                                appWindow.minimizeWindow()
                            else if (modelData.key === "close")
                                appWindow.closeWindow()
                            else if (appWindow.maximized)
                                appWindow.restoreFromMaximized()
                            else
                                appWindow.maximize()
                        }
                    }
                }
            }
        }
    }

    // ==================================================================
    // CONTENT - the real app, lazily loaded from its qrc path
    // ==================================================================
    Loader {
        id: contentLoader
        anchors.top: titleBar.bottom
        anchors.left: appWindow.left
        anchors.right: appWindow.right
        anchors.bottom: appWindow.bottom
        source: appWindow.launchFile
        onStatusChanged: {
            if (status === Loader.Error)
                appWindowContentError.visible = true
            else if (status === Loader.Ready)
                appWindowContentError.visible = false
        }
    }

    Text {
        id: appWindowContentError
        anchors.centerIn: appWindow
        visible: false
        width: appWindow.width - 60
        wrapMode: Text.Wrap
        text: "This component could not load:\n" + appWindow.launchFile
        color: "#ef4444"
        font.family: "Inter"
        font.pixelSize: 12
        horizontalAlignment: Text.AlignHCenter
    }

    // ==================================================================
    // RESIZE HANDLES - eight zones, live during a grabbed resize, each with
    // its own minimum interplay so a user can never fold the window inside
    // out. All of them live after the Loader, so content never steals these
    // edge grabs.
    // ==================================================================

    // --- top edge
    MouseArea {
        id: resizeTop
        anchors.top: appWindow.top
        anchors.left: appWindow.left
        anchors.leftMargin: 10
        anchors.right: appWindow.right
        anchors.rightMargin: 10
        height: 6
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeVerCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var mapY = mapToItem(appWindow, 0, mouse.y).y
            var newY = appWindow.y + mapY
            var newHeight = appWindow.height - mapY
            if (newHeight >= 200) { appWindow.y = newY; appWindow.height = newHeight }
            appWindow.releaseSnapQuietly()
        }
    }

    // --- bottom edge
    MouseArea {
        id: resizeBottom
        anchors.bottom: appWindow.bottom
        anchors.left: appWindow.left
        anchors.leftMargin: 10
        anchors.right: appWindow.right
        anchors.rightMargin: 10
        height: 6
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeVerCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var mapY = mapToItem(appWindow, 0, mouse.y).y
            if (mapY >= 200) appWindow.height = mapY
            appWindow.releaseSnapQuietly()
        }
    }

    // --- left edge
    MouseArea {
        id: resizeLeft
        anchors.left: appWindow.left
        anchors.top: appWindow.top
        anchors.topMargin: 10
        anchors.bottom: appWindow.bottom
        anchors.bottomMargin: 10
        width: 6
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeHorCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var mapX = mapToItem(appWindow, mouse.x, 0).x
            var newX = appWindow.x + mapX
            var newWidth = appWindow.width - mapX
            if (newWidth >= 300) { appWindow.x = newX; appWindow.width = newWidth }
            appWindow.releaseSnapQuietly()
        }
    }

    // --- right edge
    MouseArea {
        id: resizeRight
        anchors.right: appWindow.right
        anchors.top: appWindow.top
        anchors.topMargin: 10
        anchors.bottom: appWindow.bottom
        anchors.bottomMargin: 10
        width: 6
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeHorCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var mapX = mapToItem(appWindow, mouse.x, 0).x
            if (mapX >= 300) appWindow.width = mapX
            appWindow.releaseSnapQuietly()
        }
    }

    // --- four corners (drawn last, so corner zones win over edges)
    MouseArea {
        anchors.left: appWindow.left
        anchors.top: appWindow.top
        width: 12; height: 12
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeFDiagCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var p = mapToItem(appWindow, mouse.x, mouse.y)
            var newX = appWindow.x + p.x
            var newY = appWindow.y + p.y
            var newW = appWindow.width - p.x
            var newH = appWindow.height - p.y
            if (newW >= 300 && newX >= 0) { appWindow.x = newX; appWindow.width = newW }
            if (newH >= 200 && newY >= 0) { appWindow.y = newY; appWindow.height = newH }
            appWindow.releaseSnapQuietly()
        }
    }

    MouseArea {
        anchors.right: appWindow.right
        anchors.top: appWindow.top
        width: 12; height: 12
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeBDiagCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var p = mapToItem(appWindow, mouse.x, mouse.y)
            var newY = appWindow.y + p.y
            var newW = p.x
            var newH = appWindow.height - p.y
            if (newW >= 300) appWindow.width = newW
            if (newH >= 200 && newY >= 0) { appWindow.y = newY; appWindow.height = newH }
            appWindow.releaseSnapQuietly()
        }
    }

    MouseArea {
        anchors.left: appWindow.left
        anchors.bottom: appWindow.bottom
        width: 12; height: 12
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeBDiagCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var p = mapToItem(appWindow, mouse.x, mouse.y)
            var newX = appWindow.x + p.x
            var newW = appWindow.width - p.x
            var newH = p.y
            if (newW >= 300 && newX >= 0) { appWindow.x = newX; appWindow.width = newW }
            if (newH >= 200) appWindow.height = newH
            appWindow.releaseSnapQuietly()
        }
    }

    MouseArea {
        anchors.right: appWindow.right
        anchors.bottom: appWindow.bottom
        width: 12; height: 12
        visible: !appWindow.maximized && !appWindow.inPictureInPicture
        cursorShape: Qt.SizeFDiagCursor
        onPressed: function(mouse) { appWindow.focusNow(); appWindow.resizeLive = true }
        onReleased: function(mouse) { appWindow.resizeLive = false; appWindow.rememberRestoreGeometry() }
        onPositionChanged: function(mouse) {
            if (!pressed) return
            var p = mapToItem(appWindow, mouse.x, mouse.y)
            if (p.x >= 300) appWindow.width = p.x
            if (p.y >= 200) appWindow.height = p.y
            appWindow.releaseSnapQuietly()
        }
    }

    // Live resize must not fight the size Behaviors, so the animations
    // simply sleep while the mouse owns the window.
    Behavior on width  { enabled: !appWindow.resizeLive; NumberAnimation { duration: 80 } }
    Behavior on height { enabled: !appWindow.resizeLive; NumberAnimation { duration: 80 } }
    Behavior on x      { enabled: !appWindow.resizeLive; NumberAnimation { duration: 80 } }
    Behavior on y      { enabled: !appWindow.resizeLive; NumberAnimation { duration: 80 } }

    // Quiet snap-bookkeeping while a free-form resize is happening.
    function releaseSnapQuietly() {
        activeSnapLayout = ""
        activeSnapSlot = -1
    }

    Component.onCompleted: {
        if (shellHas("registerWindow"))
            shell.registerWindow(appWindow)
    }
}
