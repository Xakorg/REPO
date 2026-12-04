// =============================================================================
// VoltraOS Boot Screen - the 2.8 second cinematic power-on sequence
// =============================================================================
// This is the boot stage of the COMBINED host (Boot -> OOBE -> lock screen,
// one exe). It is derived from the desktop Core/BootSplash.qml with these
// deliberate differences:
//   1. the import is Qt5Compat.GraphicalEffects (Qt 6 registers the legacy
//      QtGraphicalEffects 1.15 types under the Qt5Compat namespace),
//   2. it does not pick or load the next stage itself - at 2800 ms it calls
//      StageFlow.bootDone() and the C++ stage machine in main.cpp loads OOBE
//      on a first boot or the lock screen on every later one, closing this
//      window, and
//   3. the look is the BRIGHT variant: an electric blue-violet sky instead of
//      pure black, a hotter bloom behind the logo, and a real loading section
//      (spinning ring + pulsing dots) under the wordmark so the 2.8 seconds
//      read as "the system is coming up" rather than a stalled animation.
//
// The context property is named StageFlow, never "Flow" - QtQuick ships a Flow
// layout type, and an unqualified Flow in QML resolves to that type instead of
// the context property, which silently swallows the hand-off call.
//
// Contract (from the VoltraOS spec):
//   0 - 200 ms   pure black flash, nothing drawn at all
//   200 ms       the real Xakteir X logo snaps in (glitch rainbow, glowing)
//   ~650 ms      "VoltraOS" fades in under the logo, letter-spacing closing
//   ~980 ms      the loading ring + dots fade in and start spinning
//   200 - 2800   lightning radiates outward from the logo, glow pulses
//   2800 ms      StageFlow.bootDone() -> main.cpp advances the stage machine
//
// Everything is drawn locally: the logo is rasterised into a Canvas so the
// chromatic-split glitch, the rainbow tint pass and the slice tearing can be
// applied per frame. Lightning is a second full-screen Canvas so the bolts and
// the sky flash are not clipped by the logo's bounding box. The loading ring
// is a third tiny Canvas (a static gradient arc) that the RotationAnimator
// spins - no per-frame repaint cost for the spinner.
//
// The source artwork is Core/assets/x-logo.png, aliased into lock.qrc at
// qrc:/assets/x-logo.png.
// =============================================================================
import QtQuick 2.15
import QtQuick.Window 2.15
import Qt5Compat.GraphicalEffects

Window {
    id: bootSplash

    width: 1920
    height: 1080
    visible: true
    title: "VoltraOS Booting..."
    flags: Qt.FramelessWindowHint | Qt.Window
    visibility: Window.FullScreen
    color: "#000000"

    // -------------------------------------------------------------------------
    // Timeline
    // -------------------------------------------------------------------------
    readonly property int flashMs: 200        // the black power-on flash
    readonly property int totalMs: 2800        // hand-off happens here
    readonly property int tickMs: 16           // ~60 fps driver

    property int t: 0                          // ms since the window appeared
    property bool handOffDone: false
    property real flashLevel: 0                // 0..1 lightning sky illumination

    // Derived animation curves, all pure functions of t so the paint callbacks
    // and the declarative items agree frame for frame.
    readonly property int anim: Math.max(0, t - flashMs)
    readonly property real skyReveal: easeOutCubic(clamp01(anim / 650))
    readonly property real logoOpacity: clamp01(anim / 300)
    readonly property real logoScale: 1 + 0.24 * (1 - easeOutExpo(clamp01(anim / 560)))
    readonly property real glitch: anim < 1500 ? Math.max(0, 1 - anim / 1500) : 0
    readonly property real brandReveal: easeOutCubic(clamp01((anim - 620) / 780))
    readonly property real brandSpacing: 48 - 40 * easeOutExpo(clamp01((anim - 620) / 900))
    readonly property real glowPulse: 0.62 + 0.14 * Math.sin(anim / 210) + flashLevel * 2.4
    readonly property real loadReveal: easeOutCubic(clamp01((anim - 780) / 520))

    // -------------------------------------------------------------------------
    // Easing helpers (QML's JS engine has no Math.clamp)
    // -------------------------------------------------------------------------
    function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v) }
    function easeOutExpo(v) { return v >= 1 ? 1 : 1 - Math.pow(2, -10 * v) }
    function easeOutCubic(v) { return 1 - Math.pow(1 - v, 3) }

    // -------------------------------------------------------------------------
    // Driver: one tick every 16 ms until the hand-off point
    // -------------------------------------------------------------------------
    Timer {
        id: bootTimer
        interval: bootSplash.tickMs
        repeat: true
        running: true
        onTriggered: {
            bootSplash.t += bootSplash.tickMs;
            if (bootSplash.t >= bootSplash.totalMs)
                bootSplash.handOff();
        }
    }

    // -------------------------------------------------------------------------
    // Background: pure black for the first 200 ms, then the bright sky.
    // The sky is a vertical brand gradient (midnight blue into violet) with a
    // wide electric bloom sitting behind the logo and two aurora pools that
    // breathe slowly, so the frame is never flat while the bolts fire.
    // -------------------------------------------------------------------------
    Rectangle {
        anchors.fill: parent
        color: "#000000"
    }

    Rectangle {
        id: skyBase
        anchors.fill: parent
        opacity: bootSplash.skyReveal

        gradient: Gradient {
            GradientStop { position: 0.00; color: "#121B42" }
            GradientStop { position: 0.46; color: "#1B307E" }
            GradientStop { position: 1.00; color: "#261B60" }
        }
    }

    // The wide bloom that puts light behind the whole logo column.
    RadialGradient {
        id: skyBloom
        anchors.centerIn: parent
        width: 2100
        height: 1400
        horizontalRadius: width / 2
        verticalRadius: height / 2
        opacity: bootSplash.skyReveal * (0.55 + 0.08 * Math.sin(bootSplash.anim / 430))

        GradientStop { position: 0.00; color: "#5C86E8" }
        GradientStop { position: 0.45; color: "#2C49A8" }
        GradientStop { position: 1.00; color: "#00000000" }
    }

    // Two aurora pools, static in place but breathing in opacity (no positional
    // animation on purpose - the stage scaling rule keeps transforms simple).
    RadialGradient {
        id: auroraLeft
        x: -260
        y: 120
        width: 1150
        height: 820
        horizontalRadius: width / 2
        verticalRadius: height / 2
        opacity: bootSplash.skyReveal * (0.34 + 0.10 * Math.sin(bootSplash.anim / 620))

        GradientStop { position: 0.00; color: "#3F8CFF55" }
        GradientStop { position: 1.00; color: "#00000000" }
    }

    RadialGradient {
        id: auroraRight
        anchors.right: parent.right
        anchors.rightMargin: -320
        anchors.bottom: parent.bottom
        anchors.bottomMargin: -180
        width: 1250
        height: 900
        horizontalRadius: width / 2
        verticalRadius: height / 2
        opacity: bootSplash.skyReveal * (0.30 + 0.10 * Math.sin(bootSplash.anim / 540 + 2.1))

        GradientStop { position: 0.00; color: "#B14BFF4D" }
        GradientStop { position: 1.00; color: "#00000000" }
    }

    // Corner vignette - pulls the eye back to the lit centre of the frame.
    RadialGradient {
        anchors.fill: parent
        horizontalRadius: width / 2
        verticalRadius: height / 2
        opacity: bootSplash.skyReveal

        GradientStop { position: 0.55; color: "#00000000" }
        GradientStop { position: 1.00; color: "#5904060F" }
    }

    // Sky flash kicked up by each lightning strike (brighter than the old
    // black-base build: 0.22 over a lit sky still reads as a real strike).
    Rectangle {
        anchors.fill: parent
        color: "#9FC2FF"
        opacity: bootSplash.flashLevel * 0.22
        visible: opacity > 0.001
    }

    // -------------------------------------------------------------------------
    // The glow behind the logo. RadialGradient so the falloff is spherical
    // rather than the linear sweep a Rectangle gradient can only offer.
    // -------------------------------------------------------------------------
    RadialGradient {
        id: logoGlow
        anchors.centerIn: parent
        width: 960 + bootSplash.glitch * 190
        height: width
        horizontalRadius: width / 2
        verticalRadius: height / 2
        opacity: bootSplash.logoOpacity * bootSplash.glowPulse
        visible: opacity > 0.004

        GradientStop { position: 0.00; color: "#CFFFFFFF" }
        GradientStop { position: 0.26; color: "#597FD4FF" }
        GradientStop { position: 0.60; color: "#1E44A0FF" }
        GradientStop { position: 1.00; color: "#00000000" }
    }

    // -------------------------------------------------------------------------
    // Lightning + light rays, full screen so the bolts leave the logo box
    // -------------------------------------------------------------------------
    Canvas {
        id: fxCanvas
        anchors.fill: parent

        // Schedule of bolt strikes, measured from the end of the black flash.
        property var schedule: [140, 470, 860, 1240, 1660, 2100, 2470]
        property int firedCount: 0
        property var bolts: []

        onPaint: {
            var ctx = getContext("2d");
            ctx.clearRect(0, 0, width, height);
            if (bootSplash.t < bootSplash.flashMs)
                return;

            var now = bootSplash.anim;
            var cx = width / 2;
            var cy = height / 2 - 40;

            // Fire every strike whose time has come, then drop expired ones.
            while (firedCount < schedule.length && now >= schedule[firedCount]) {
                var born = makeBolt(cx, cy, now, firedCount);
                bolts.push(born);
                firedCount++;
            }
            var alive = [];
            for (var i = 0; i < bolts.length; i++) {
                if (now - bolts[i].born < 420)
                    alive.push(bolts[i]);
            }
            bolts = alive;

            drawRays(ctx, cx, cy, now);
            drawBolts(ctx, now);

            var level = 0;
            for (var k = 0; k < bolts.length; k++) {
                var age = now - bolts[k].born;
                if (age >= 0 && age < 300)
                    level = Math.max(level, 1 - age / 300);
            }
            bootSplash.flashLevel = level;
        }

        // Radiating spokes: short-lived light streaks flung out of the logo.
        function drawRays(ctx, cx, cy, now) {
            var burst = bootSplash.logoOpacity * (0.34 + bootSplash.glitch * 0.60);
            if (burst <= 0.01)
                return;

            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            for (var a = 0; a < 24; a++) {
                var ang = (a / 24) * Math.PI * 2 + now / 1400;
                var wob = 0.65 + 0.35 * Math.sin(now / 90 + a * 1.7);
                var len = 260 + 340 * wob;
                var g = ctx.createLinearGradient(cx, cy, cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
                var hue = (a * 15 + now / 12) % 360;
                g.addColorStop(0, "hsla(" + hue + ",100%,72%," + (0.55 * burst).toFixed(3) + ")");
                g.addColorStop(1, "hsla(" + hue + ",100%,62%,0)");
                ctx.strokeStyle = g;
                ctx.lineWidth = 1.6 + wob;
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.lineTo(cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
                ctx.stroke();
            }
            ctx.restore();
        }

        // One strike: a jittered main polyline plus two forked branches.
        function makeBolt(cx, cy, now, index) {
            var base = (index * 2.399963) + Math.random() * 0.6;
            var pts = trace(cx, cy, base, 640 + Math.random() * 320, 11, 26);
            var branches = [];
            var mid = pts[Math.floor(pts.length * 0.55)];
            branches.push(trace(mid.x, mid.y, base + 0.75, 260, 6, 16));
            var mid2 = pts[Math.floor(pts.length * 0.72)];
            branches.push(trace(mid2.x, mid2.y, base - 0.85, 210, 5, 14));
            return {
                born: now,
                pts: pts,
                branches: branches,
                hue: (index * 47 + 190) % 360
            };
        }

        // Random-walk polyline with perpendicular jitter at every segment.
        function trace(x0, y0, ang, len, steps, jitter) {
            var pts = [{ x: x0, y: y0 }];
            var step = len / steps;
            var x = x0, y = y0;
            for (var s = 0; s < steps; s++) {
                var a = ang + (Math.random() - 0.5) * 0.55;
                x += Math.cos(a) * step;
                y += Math.sin(a) * step;
                pts.push({
                    x: x + (Math.random() - 0.5) * jitter,
                    y: y + (Math.random() - 0.5) * jitter
                });
            }
            return pts;
        }

        function strokePath(ctx, pts, color, width, alpha) {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (var i = 1; i < pts.length; i++)
                ctx.lineTo(pts[i].x, pts[i].y);
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.globalAlpha = alpha;
            ctx.stroke();
        }

        function drawBolts(ctx, now) {
            if (bolts.length === 0)
                return;
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.lineCap = "round";
            ctx.lineJoin = "round";

            for (var b = 0; b < bolts.length; b++) {
                var bolt = bolts[b];
                var age = now - bolt.born;
                if (age < 0 || age > 420)
                    continue;
                var fade = Math.pow(1 - age / 420, 1.6);
                var halo = "hsla(" + bolt.hue + ",100%,64%,1)";
                var paths = [bolt.pts];
                for (var j = 0; j < bolt.branches.length; j++)
                    paths.push(bolt.branches[j]);

                for (var p = 0; p < paths.length; p++) {
                    strokePath(ctx, paths[p], halo, 16, 0.16 * fade);
                    strokePath(ctx, paths[p], halo, 7, 0.44 * fade);
                    strokePath(ctx, paths[p], "#FFFFFF", 2.6, 0.97 * fade);
                }

                // Expanding shockwave ring around the strike origin.
                ctx.globalAlpha = 0.38 * fade;
                ctx.strokeStyle = halo;
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(bolt.pts[0].x, bolt.pts[0].y, 60 + age * 2.6, 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = 1;
            }
            ctx.restore();
        }

        // Repaint on every driver tick.
        property int frame: bootSplash.t
        onFrameChanged: requestPaint()

        Component.onCompleted: requestPaint()
    }

    // -------------------------------------------------------------------------
    // The logo itself: glitch, chromatic split, rainbow tint and slice tearing
    // -------------------------------------------------------------------------
    Canvas {
        id: logoCanvas
        width: 520
        height: 520
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.verticalCenter: parent.verticalCenter
        anchors.verticalCenterOffset: -46

        opacity: bootSplash.logoOpacity
        scale: bootSplash.logoScale
        antialiasing: true

        property string source: "qrc:/assets/x-logo.png"

        Component.onCompleted: loadImage(source)
        onImageLoaded: requestPaint()

        property int frame: bootSplash.t
        onFrameChanged: requestPaint()

        onPaint: {
            var ctx = getContext("2d");
            ctx.clearRect(0, 0, width, height);
            if (bootSplash.t < bootSplash.flashMs)
                return;

            var ready = isImageReady(source);
            var pad = 26;
            var box = width - pad * 2;
            var x = pad, y = pad;
            var g = bootSplash.glitch;

            if (ready) {
                var img = image(source);

                // Chromatic split: two ghost copies pushed apart horizontally.
                if (g > 0.01) {
                    ctx.save();
                    ctx.globalCompositeOperation = "lighter";
                    var kick = (Math.random() - 0.5) * 34 * g;
                    ctx.globalAlpha = 0.45 * g;
                    ctx.drawImage(img, x - Math.abs(kick) - 6 * g, y, box, box);
                    ctx.drawImage(img, x + Math.abs(kick) + 6 * g, y, box, box);
                    ctx.globalAlpha = 1;
                    ctx.restore();
                }

                // Base pass, unpainted so the real artwork colours show through.
                ctx.drawImage(img, x, y, box, box);

                // Rainbow wash applied only where the logo already is.
                if (g > 0.01) {
                    ctx.save();
                    ctx.globalCompositeOperation = "source-atop";
                    ctx.globalAlpha = 0.42 * g;
                    var wash = ctx.createLinearGradient(x, y, x + box, y + box);
                    wash.addColorStop(0.00, "#FF0040");
                    wash.addColorStop(0.25, "#FFB300");
                    wash.addColorStop(0.50, "#38FF88");
                    wash.addColorStop(0.75, "#29A2FF");
                    wash.addColorStop(1.00, "#C46BFF");
                    ctx.fillStyle = wash;
                    ctx.fillRect(x - 40, y - 40, box + 80, box + 80);
                    ctx.restore();
                }

                // Slice tearing: horizontal bands dragged sideways.
                if (g > 0.02) {
                    var slices = 4 + Math.floor(g * 5);
                    for (var s = 0; s < slices; s++) {
                        var bandY = y + Math.random() * box;
                        var bandH = 8 + Math.random() * 34 * g;
                        if (bandY + bandH > y + box)
                            bandH = (y + box) - bandY;
                        if (bandH <= 1)
                            continue;
                        var shift = (Math.random() - 0.5) * 60 * g;
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(x, bandY, box, bandH);
                        ctx.clip();
                        ctx.clearRect(x - 80, bandY, box + 160, bandH);
                        ctx.drawImage(img, x + shift, y, box, box);
                        ctx.restore();
                    }

                    // Occasional scan bar sweeping the artwork.
                    var barY = y + ((bootSplash.anim / 3) % box);
                    ctx.save();
                    ctx.globalCompositeOperation = "source-atop";
                    ctx.globalAlpha = 0.5 * g;
                    var bar = ctx.createLinearGradient(x, barY, x + box, barY);
                    bar.addColorStop(0, "rgba(255,255,255,0)");
                    bar.addColorStop(0.5, "rgba(255,255,255,1)");
                    bar.addColorStop(1, "rgba(255,255,255,0)");
                    ctx.fillStyle = bar;
                    ctx.fillRect(x, barY - 5, box, 10);
                    ctx.restore();
                }
            } else {
                drawFallbackX(ctx, x, y, box);
            }
        }

        // Vector stand-in used only if the PNG ever fails to resolve, so the
        // splash still renders a rainbow X instead of an empty screen.
        function drawFallbackX(ctx, x, y, size) {
            ctx.save();
            ctx.lineWidth = size * 0.19;
            ctx.lineCap = "round";
            var grad = ctx.createLinearGradient(x, y, x + size, y + size);
            grad.addColorStop(0.00, "#FF0040");
            grad.addColorStop(0.33, "#FFD000");
            grad.addColorStop(0.66, "#22C1FF");
            grad.addColorStop(1.00, "#B14BFF");
            ctx.strokeStyle = grad;
            ctx.beginPath();
            ctx.moveTo(x + size * 0.16, y + size * 0.16);
            ctx.lineTo(x + size * 0.84, y + size * 0.84);
            ctx.moveTo(x + size * 0.84, y + size * 0.16);
            ctx.lineTo(x + size * 0.16, y + size * 0.84);
            ctx.stroke();
            ctx.restore();
        }
    }

    // -------------------------------------------------------------------------
    // Brand wordmark: fades in below the logo while the tracking closes up
    // -------------------------------------------------------------------------
    Column {
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 300
        spacing: 22

        Text {
            id: brandText
            anchors.horizontalCenter: parent.horizontalCenter
            text: "VoltraOS"
            color: "#FFFFFF"
            font.family: "Syne"
            font.pixelSize: 58
            font.letterSpacing: bootSplash.brandSpacing
            font.bold: true
            opacity: bootSplash.brandReveal
            horizontalAlignment: Text.AlignHCenter
            layer.enabled: opacity > 0.01
            layer.effect: DropShadow {
                color: "#B0FFD24A"
                radius: 28
                samples: 36
                spread: 0.25
                horizontalOffset: 0
                verticalOffset: 0
            }
        }

        Text {
            id: brandSub
            anchors.horizontalCenter: parent.horizontalCenter
            text: "from Xakteir"
            color: "#B9C2E4"
            font.family: "DM Sans"
            font.pixelSize: 17
            font.letterSpacing: 7 * bootSplash.brandReveal
            opacity: bootSplash.brandReveal * 0.9
            horizontalAlignment: Text.AlignHCenter
        }
    }

    // -------------------------------------------------------------------------
    // Loading section: a spinning gradient ring over a breathing halo, with
    // "Loading" and three pulsing dots under it. Fades in from ~980 ms and
    // keeps spinning until the hand-off, so the tail of the boot always reads
    // as work in progress instead of a frozen frame.
    //
    // The ring rotates via RotationAnimator on a plain Item; the arc itself is
    // painted once into a Canvas (the drawing is rotation-invariant), so the
    // spinner costs no repaints per frame.
    // -------------------------------------------------------------------------
    Column {
        id: loadBlock
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 116
        spacing: 18
        opacity: bootSplash.loadReveal
        scale: 0.92 + 0.08 * bootSplash.loadReveal

        Item {
            id: ringWrap
            width: 340
            height: 112

            Item {
                id: ringDial
                width: 108
                height: 108
                anchors.centerIn: parent

                RotationAnimator on rotation {
                    from: 0
                    to: 360
                    duration: 1300
                    loops: Animation.Infinite
                    running: bootSplash.loadReveal > 0.05
                }

                // Halo: a faint circle that keeps breathing outward behind the
                // arc, so the ring never sits dead still between rotations.
                Rectangle {
                    id: ringHalo
                    anchors.centerIn: parent
                    width: 108
                    height: 108
                    radius: 54
                    color: "transparent"
                    border.width: 2
                    border.color: "#5FD0FFFF"
                    opacity: 0.0
                    scale: 1.0

                    SequentialAnimation on opacity {
                        running: bootSplash.loadReveal > 0.05
                        loops: Animation.Infinite
                        NumberAnimation { to: 0.5; duration: 300; easing.type: Easing.OutQuad }
                        NumberAnimation { to: 0.0; duration: 1400; easing.type: Easing.InOutQuad }
                    }
                    SequentialAnimation on scale {
                        running: bootSplash.loadReveal > 0.05
                        loops: Animation.Infinite
                        NumberAnimation { to: 1.45; duration: 1700; easing.type: Easing.OutQuad }
                        PropertyAction { target: ringHalo; property: "scale"; value: 1.0 }
                    }
                }

                // Track: the quiet full circle the bright arc rides on.
                Rectangle {
                    anchors.centerIn: parent
                    width: 108
                    height: 108
                    radius: 54
                    color: "transparent"
                    border.width: 3
                    border.color: "#33FFFFFF"
                }

                // The arc: painted once (clear, glow pass, core pass), then the
                // whole dial spins. The gradient runs white -> sky -> electric
                // blue so the trail reads as motion even in a screenshot.
                Canvas {
                    id: arcCanvas
                    anchors.fill: parent
                    antialiasing: true

                    onPaint: {
                        var ctx = getContext("2d");
                        ctx.clearRect(0, 0, width, height);
                        var c = width / 2;
                        var r = c - 5;
                        var start = -Math.PI / 2;
                        var sweep = Math.PI * 1.55;   // ~279 degrees

                        ctx.lineCap = "round";

                        // Wide glow pass under the core.
                        ctx.strokeStyle = "#3F8CFFFF";
                        ctx.lineWidth = 11;
                        ctx.globalAlpha = 0.35;
                        ctx.beginPath();
                        ctx.arc(c, c, r, start, start + sweep);
                        ctx.stroke();

                        // Bright core with a white-to-blue trail gradient.
                        var grad = ctx.createLinearGradient(0, 0, width, height);
                        grad.addColorStop(0.00, "#FFFFFF");
                        grad.addColorStop(0.45, "#9FD8FF");
                        grad.addColorStop(1.00, "#3C8CFF");
                        ctx.strokeStyle = grad;
                        ctx.lineWidth = 5;
                        ctx.globalAlpha = 1;
                        ctx.beginPath();
                        ctx.arc(c, c, r, start, start + sweep);
                        ctx.stroke();
                    }

                    Component.onCompleted: requestPaint()
                }
            }
        }

        // "Loading" + three dots pulsing in sequence (990 ms cycle each, with
        // pauses balanced so the trio stays in step forever). The composite is
        // centered by anchoring the line inside a fixed-width item; the dots
        // ride in their own fixed-height wrapper so their vertical centering
        // never fights the Row layout.
        Item {
            id: loadingRow
            width: 340
            height: 20

            Row {
                id: loadingLine
                anchors.centerIn: parent
                spacing: 10

                Text {
                    id: loadingLabel
                    text: "Loading"
                    color: "#DCE6FF"
                    font.family: "DM Sans"
                    font.pixelSize: 16
                    font.letterSpacing: 3
                    verticalAlignment: Text.AlignVCenter
                    opacity: 0.92
                }

                Item {
                    width: 32
                    height: loadingLabel.height

                    Row {
                        id: loadingDots
                        anchors.centerIn: parent
                        spacing: 7

                        Repeater {
                            model: 3

                            delegate: Rectangle {
                                required property int index
                                width: 6
                                height: 6
                                radius: 3
                                color: "#FFFFFF"
                                opacity: 0.22

                                // Delay this dot starts its cycle at.
                                readonly property int dotDelay: index * 160

                        // One cycle = 990 ms for every dot: leading delay,
                        // 170 in + 200 hold + 260 out (630), then the
                        // balancing pause 360 - delay so all three restart
                        // together and stay in step forever.
                        SequentialAnimation on opacity {
                            running: bootSplash.loadReveal > 0.99
                            loops: Animation.Infinite

                            PauseAnimation { duration: dotDelay }
                            NumberAnimation { to: 1.0; duration: 170; easing.type: Easing.OutQuad }
                            PauseAnimation { duration: 200 }
                            NumberAnimation { to: 0.22; duration: 260; easing.type: Easing.InQuad }
                            PauseAnimation { duration: 360 - dotDelay }
                        }
                    }
                }
            }
        }
        }
    }

    }

    // -------------------------------------------------------------------------
    // Hand-off: tell the C++ stage machine the animation is complete. The
    // next stage (OOBE on a first boot, lock screen otherwise) is loaded over
    // this window by main.cpp, which also closes it - this file never picks
    // a stage itself.
    //
    // NB: the context property is StageFlow. Never rename it back to "Flow":
    // QtQuick.Flow shadows context properties of that name and the call then
    // dies as a TypeError with the boot stuck on screen.
    // -------------------------------------------------------------------------
    function handOff() {
        if (handOffDone)
            return;
        handOffDone = true;
        bootTimer.stop();
        console.log("[BootScreen] 2800 ms elapsed, requesting stage advance");
        if (typeof StageFlow !== "undefined" && StageFlow)
            StageFlow.bootDone();
        else
            console.error("[BootScreen] StageFlow context property missing - stuck on boot");
    }
}
