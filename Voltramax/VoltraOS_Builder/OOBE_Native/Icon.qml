import QtQuick 2.15

// ---------------------------------------------------------------------------
// Icon - the OOBE's icon system.
//
// Every glyph in setup is drawn here with Canvas primitives instead of being
// typed as an emoji character. Emojis depend on whatever font the host happens
// to ship (and render as inconsistent coloured bitmaps), while these are vector
// paths that use the theme colour, scale cleanly and look the same on every
// machine VoltraOS boots on.
//
// Usage:
//     Icon { name: "wifi"; pixelSize: 28; color: "#4da3ff" }
//
// Add a new glyph by extending paint() with another case; keep every path
// inside the 0..100 unit box so the box maths below stays valid.
// ---------------------------------------------------------------------------
Canvas {
    id: icon

    property string name: "check"
    property real pixelSize: 24
    property color color: "#ffffff"
    property real lineWidth: 6
    property bool filled: false

    implicitWidth: pixelSize
    implicitHeight: pixelSize
    width: pixelSize
    height: pixelSize
    antialiasing: true

    onNameChanged: requestPaint()
    onColorChanged: requestPaint()
    onLineWidthChanged: requestPaint()
    onFilledChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()
    Component.onCompleted: requestPaint()

    onPaint: {
        var ctx = getContext("2d")
        ctx.reset()
        ctx.clearRect(0, 0, width, height)
        var s = Math.min(width, height) / 100.0
        ctx.save()
        ctx.scale(s, s)
        ctx.translate(0, 0)

        var c = String(color)
        ctx.strokeStyle = c
        ctx.fillStyle = c
        ctx.lineWidth = lineWidth
        ctx.lineCap = "round"
        ctx.lineJoin = "round"

        function line(pts) {
            ctx.beginPath()
            ctx.moveTo(pts[0][0], pts[0][1])
            for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
            ctx.stroke()
        }
        function dot(x, y, r) {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
        }
        function ring(x, y, r) {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke()
        }
        function rect(x, y, w, h, r) {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
            else ctx.rect(x, y, w, h)
            ctx.stroke()
        }

        switch (name) {

        // --- navigation ----------------------------------------------------
        case "arrow-right":
            line([[18, 50], [80, 50]])
            line([[56, 26], [80, 50], [56, 74]])
            break
        case "arrow-left":
            line([[82, 50], [20, 50]])
            line([[44, 26], [20, 50], [44, 74]])
            break
        case "chevron-down":
            line([[24, 38], [50, 64], [76, 38]])
            break
        case "chevron-right":
            line([[38, 24], [64, 50], [38, 76]])
            break
        case "refresh":
            ctx.beginPath(); ctx.arc(50, 50, 26, -0.6, 4.4); ctx.stroke()
            line([[64, 16], [78, 30], [62, 38]])
            break

        // --- status --------------------------------------------------------
        case "check":
            line([[24, 52], [44, 72], [78, 30]])
            break
        case "close":
            line([[28, 28], [72, 72]])
            line([[72, 28], [28, 72]])
            break
        case "info":
            ring(50, 50, 30)
            dot(50, 34, 5)
            line([[50, 46], [50, 70]])
            break
        case "warning":
            line([[50, 18], [84, 78], [16, 78], [50, 18]])
            dot(50, 50, 5)
            line([[50, 60], [50, 70]])
            break
        case "plus":
            line([[50, 24], [50, 76]])
            line([[24, 50], [76, 50]])
            break
        case "lock":
            rect(24, 46, 52, 38, 8)
            ctx.beginPath(); ctx.arc(50, 46, 16, Math.PI, 0); ctx.stroke()
            dot(50, 64, 5)
            break
        case "key":
            ring(32, 50, 16)
            line([[46, 50], [82, 50]])
            line([[70, 50], [70, 64]])
            line([[80, 50], [80, 62]])
            break
        case "shield":
            ctx.beginPath()
            ctx.moveTo(50, 16)
            ctx.lineTo(82, 30)
            ctx.lineTo(82, 54)
            ctx.lineTo(50, 86)
            ctx.lineTo(18, 54)
            ctx.lineTo(18, 30)
            ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            break
        case "clock":
            ring(50, 50, 32)
            line([[50, 30], [50, 52], [66, 60]])
            break

        // --- network & place ------------------------------------------------
        case "wifi":
            ctx.lineWidth = lineWidth + 1
            ctx.beginPath(); ctx.arc(50, 74, 6, 0, Math.PI * 2); ctx.fill()
            ctx.beginPath(); ctx.arc(50, 74, 20, -2.5, -0.6); ctx.stroke()
            ctx.beginPath(); ctx.arc(50, 74, 34, -2.5, -0.6); ctx.stroke()
            ctx.beginPath(); ctx.arc(50, 74, 48, -2.5, -0.6); ctx.stroke()
            break
        case "globe":
            ring(50, 50, 34)
            ctx.beginPath(); ctx.ellipse(50, 50, 15, 34, 0, 0, Math.PI * 2); ctx.stroke()
            line([[18, 40], [82, 40]])
            line([[18, 60], [82, 60]])
            break
        case "pin":
            ctx.beginPath(); ctx.arc(50, 40, 20, 0, Math.PI * 2); ctx.stroke()
            line([[50, 60], [50, 84]])
            dot(50, 40, 6)
            break
        case "folder":
            ctx.beginPath()
            ctx.moveTo(18, 32); ctx.lineTo(42, 32); ctx.lineTo(50, 42); ctx.lineTo(82, 42)
            ctx.lineTo(82, 76); ctx.lineTo(18, 76); ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            break
        case "shared":
            ring(28, 50, 12)
            ring(72, 30, 12)
            ring(72, 70, 12)
            line([[38, 44], [62, 35]])
            line([[38, 56], [62, 65]])
            break

        // --- people ---------------------------------------------------------
        case "user":
            ring(50, 36, 16)
            ctx.beginPath(); ctx.arc(50, 78, 26, Math.PI, 0); ctx.stroke()
            break
        case "users":
            ring(36, 38, 14)
            ctx.beginPath(); ctx.arc(36, 74, 22, Math.PI, 0); ctx.stroke()
            ring(68, 42, 12)
            ctx.beginPath(); ctx.arc(68, 76, 18, Math.PI, 0); ctx.stroke()
            break
        case "admin":
            ring(50, 34, 14)
            ctx.beginPath(); ctx.arc(50, 76, 24, Math.PI, 0); ctx.stroke()
            // crown notch to mark the privileged account
            line([[34, 20], [42, 30], [50, 18], [58, 30], [66, 20]])
            break
        case "child":
            ring(50, 42, 14)
            ctx.beginPath(); ctx.arc(50, 80, 20, Math.PI, 0); ctx.stroke()
            line([[36, 22], [64, 22]])
            break

        // --- devices --------------------------------------------------------
        case "laptop":
            rect(22, 26, 56, 38, 5)
            line([[12, 74], [88, 74]])
            line([[12, 74], [16, 80], [84, 80], [88, 74]])
            break
        case "tablet":
            rect(28, 16, 44, 68, 7)
            line([[44, 76], [56, 76]])
            break
        case "console":
            rect(14, 34, 72, 34, 16)
            dot(32, 51, 6)
            line([[56, 44], [56, 58]])
            line([[49, 51], [63, 51]])
            dot(72, 45, 4); dot(72, 58, 4)
            break
        case "chip":
            rect(28, 28, 44, 44, 6)
            for (var p = 40; p <= 60; p += 20) {
                line([[p, 14], [p, 28]])
                line([[p, 72], [p, 86]])
                line([[14, p], [28, p]])
                line([[72, p], [86, p]])
            }
            break

        // --- school & work ---------------------------------------------------
        case "school":
            // graduation cap
            line([[50, 24], [88, 42], [50, 60], [12, 42], [50, 24]])
            ctx.beginPath(); ctx.moveTo(26, 48); ctx.lineTo(26, 68)
            ctx.quadraticCurveTo(50, 84, 74, 68); ctx.lineTo(74, 48); ctx.stroke()
            line([[88, 42], [88, 64]])
            dot(88, 70, 5)
            break
        case "briefcase":
            rect(16, 34, 68, 46, 7)
            ctx.beginPath(); ctx.arc(50, 34, 14, Math.PI, 0); ctx.stroke()
            line([[16, 54], [84, 54]])
            break
        case "home":
            line([[16, 50], [50, 20], [84, 50]])
            line([[26, 46], [26, 80], [74, 80], [74, 46]])
            rect(42, 58, 16, 22, 3)
            break
        case "book":
            line([[50, 30], [50, 80]])
            ctx.beginPath()
            ctx.moveTo(50, 30); ctx.quadraticCurveTo(34, 22, 16, 28); ctx.lineTo(16, 74)
            ctx.quadraticCurveTo(34, 68, 50, 76)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(50, 30); ctx.quadraticCurveTo(66, 22, 84, 28); ctx.lineTo(84, 74)
            ctx.quadraticCurveTo(66, 68, 50, 76)
            ctx.stroke()
            break

        // --- media & input ---------------------------------------------------
        case "mic":
            rect(38, 14, 24, 44, 12)
            ctx.beginPath(); ctx.arc(50, 58, 22, 0.35, Math.PI - 0.35); ctx.stroke()
            line([[50, 80], [50, 90]])
            line([[36, 90], [64, 90]])
            break
        case "gamepad":
            rect(16, 32, 68, 40, 18)
            dot(34, 52, 5)
            line([[26, 52], [42, 52]])
            dot(66, 44, 5); dot(76, 58, 5)
            break
        case "star":
            ctx.beginPath()
            for (var i = 0; i < 10; i++) {
                var ang = -Math.PI / 2 + i * Math.PI / 5
                var rr = (i % 2 === 0) ? 36 : 15
                var xx = 50 + Math.cos(ang) * rr
                var yy = 50 + Math.sin(ang) * rr
                if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy)
            }
            ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            break

        // --- biometrics -------------------------------------------------------
        case "fingerprint":
            for (var b = 0; b < 4; b++) {
                ctx.beginPath()
                ctx.arc(50, 58, 12 + b * 10, Math.PI + 0.5, -0.5 - b * 0.12)
                ctx.stroke()
            }
            line([[50, 70], [50, 84]])
            break
        case "face":
            ctx.beginPath(); ctx.arc(50, 50, 32, 0, Math.PI * 2); ctx.stroke()
            // corner brackets, like a viewfinder
            line([[26, 34], [26, 24], [36, 24]])
            line([[74, 34], [74, 24], [64, 24]])
            line([[26, 66], [26, 76], [36, 76]])
            line([[74, 66], [74, 76], [64, 76]])
            dot(40, 44, 4); dot(60, 44, 4)
            line([[40, 62], [60, 62]])
            break

        // --- messaging -------------------------------------------------------
        case "mail":
            rect(14, 28, 72, 44, 6)
            line([[16, 32], [50, 58], [84, 32]])
            break
        case "chat":
            ctx.beginPath()
            ctx.moveTo(18, 26); ctx.lineTo(82, 26); ctx.lineTo(82, 64); ctx.lineTo(46, 64)
            ctx.lineTo(32, 80); ctx.lineTo(32, 64); ctx.lineTo(18, 64); ctx.closePath()
            ctx.stroke()
            break

        // --- misc ------------------------------------------------------------
        case "qr":
            rect(16, 16, 26, 26, 3)
            rect(58, 16, 26, 26, 3)
            rect(16, 58, 26, 26, 3)
            dot(30, 30, 7); dot(70, 30, 7); dot(30, 70, 7)
            rect(58, 58, 12, 12, 2)
            dot(76, 66, 5); dot(66, 76, 5); dot(78, 80, 4)
            break
        case "gem":
            // the Xak Opal stone: a faceted rhombus
            ctx.beginPath()
            ctx.moveTo(50, 14); ctx.lineTo(84, 50); ctx.lineTo(50, 86); ctx.lineTo(16, 50)
            ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            line([[16, 50], [84, 50]])
            line([[50, 14], [36, 50], [50, 86]])
            line([[50, 14], [64, 50], [50, 86]])
            break
        case "eye":
            ctx.beginPath()
            ctx.moveTo(14, 50); ctx.quadraticCurveTo(50, 20, 86, 50)
            ctx.quadraticCurveTo(50, 80, 14, 50); ctx.closePath()
            ctx.stroke()
            ring(50, 50, 13)
            dot(50, 50, 5)
            break
        case "download":
            line([[50, 18], [50, 62]])
            line([[30, 44], [50, 64], [70, 44]])
            line([[20, 80], [80, 80]])
            break
        case "gauge":
            ctx.beginPath(); ctx.arc(50, 58, 34, Math.PI, 0); ctx.stroke()
            line([[50, 58], [70, 38]])
            dot(50, 58, 5)
            break
        case "moon":
            ctx.beginPath()
            ctx.arc(50, 50, 32, 1.1, 5.0)
            ctx.quadraticCurveTo(44, 50, 50, 18)
            ctx.stroke()
            break
        case "sliders":
            line([[18, 34], [82, 34]])
            line([[18, 66], [82, 66]])
            dot(38, 34, 9); dot(64, 66, 9)
            break
        case "sun":
            ring(50, 50, 18)
            for (var a = 0; a < 8; a++) {
                var ang2 = a * Math.PI / 4
                line([[50 + Math.cos(ang2) * 28, 50 + Math.sin(ang2) * 28],
                      [50 + Math.cos(ang2) * 42, 50 + Math.sin(ang2) * 42]])
            }
            break
        case "bolt":
            line([[56, 12], [30, 54], [50, 54], [42, 88], [72, 44], [50, 44], [56, 12]])
            break
        case "keypad":
            for (var kx = 0; kx < 3; kx++) {
                for (var ky = 0; ky < 3; ky++) {
                    dot(30 + kx * 20, 30 + ky * 20, 5)
                }
            }
            break
        case "pencil":
            line([[24, 76], [30, 58], [66, 22], [78, 34], [42, 70], [24, 76]])
            line([[58, 30], [70, 42]])
            break
        case "sparkle":
            // four-point star, the Xak Opal glint
            ctx.beginPath()
            ctx.moveTo(50, 12)
            ctx.quadraticCurveTo(56, 44, 88, 50)
            ctx.quadraticCurveTo(56, 56, 50, 88)
            ctx.quadraticCurveTo(44, 56, 12, 50)
            ctx.quadraticCurveTo(44, 44, 50, 12)
            ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            line([[74, 22], [74, 34]])
            line([[68, 28], [80, 28]])
            break
        case "search":
            ring(44, 44, 24)
            line([[62, 62], [84, 84]])
            break
        case "pen":
            line([[24, 76], [30, 58], [66, 22], [78, 34], [42, 70], [24, 76]])
            line([[58, 30], [70, 42]])
            break
        case "guest":
            ring(50, 36, 16)
            ctx.setLineDash([7, 7])
            ctx.beginPath(); ctx.arc(50, 78, 26, Math.PI, 0); ctx.stroke()
            ctx.setLineDash([])
            break
        case "grid":
            rect(18, 18, 28, 28, 5)
            rect(54, 18, 28, 28, 5)
            rect(18, 54, 28, 28, 5)
            rect(54, 54, 28, 28, 5)
            break
        case "palette":
            // painter's palette: a rounded blob with thumb hole and paint wells
            ctx.beginPath()
            ctx.moveTo(50, 16)
            ctx.quadraticCurveTo(88, 16, 88, 48)
            ctx.quadraticCurveTo(88, 74, 62, 74)
            ctx.quadraticCurveTo(50, 74, 50, 62)
            ctx.quadraticCurveTo(50, 50, 38, 50)
            ctx.quadraticCurveTo(24, 50, 22, 38)
            ctx.quadraticCurveTo(18, 16, 50, 16)
            ctx.closePath()
            if (filled) ctx.fill(); else ctx.stroke()
            dot(38, 32, 6)
            dot(58, 28, 6)
            dot(74, 42, 6)
            dot(44, 62, 6)
            break
        case "database":
            ctx.beginPath(); ctx.ellipse(50, 28, 32, 12, 0, 0, Math.PI * 2); ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(18, 28); ctx.lineTo(18, 72)
            ctx.ellipse(50, 72, 32, 12, 0, Math.PI, 0, true)
            ctx.lineTo(82, 28)
            ctx.stroke()
            ctx.beginPath(); ctx.ellipse(50, 50, 32, 12, 0, 0, Math.PI, true); ctx.stroke()
            break
        case "spinner":
            ctx.beginPath(); ctx.arc(50, 50, 32, 0.4, 5.2); ctx.stroke()
            break
        default:
            // Unknown name: draw a dashed box so the mistake is visible in the
            // UI rather than silently rendering nothing.
            ctx.setLineDash([8, 8])
            rect(12, 12, 76, 76, 8)
            ctx.setLineDash([])
            break
        }

        ctx.restore()
    }
}
