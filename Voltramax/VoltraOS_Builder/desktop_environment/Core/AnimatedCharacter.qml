// =============================================================================
// AnimatedCharacter - the desktop's weather companion
// =============================================================================
// A small creature drawn entirely with Canvas (vector art, no emoji, no
// external assets) that lives in the bottom-left of the wallpaper and reacts
// to what the weather service actually reports:
//
//   clear + day     content, wearing sunglasses, gentle sway
//   clear + night   asleep - closed eyes, slow breathing
//   cloud           idle blinking, looking around
//   rain            holds an umbrella that TILTS with the real wind vector
//   snow            shivering with a scarf (speed of the shiver is art, the
//                   state itself comes from the real WMO code)
//   thunderstorm    startled: flinches on every lightningStrike from
//                   WeatherLayer, then settles back to a worried idle
//   fog             squinting into the haze
//
// Driven by:
//   weatherType / isDay   - real WMO family + is_day from WeatherService
//   windSpeed/Direction   - real wind tilts the umbrella and leans the body
//   flinch()              - called by Desktop.qml on WeatherLayer.lightning
//
// Like the other stage pieces it never moves its anchors: parallax is a
// Translate transform fed from Desktop.qml's pointer tracking.
// =============================================================================
import QtQuick

Item {
    id: buddy

    // ---- real inputs --------------------------------------------------------
    property string weatherType: "cloud"
    property bool isDay: true
    property real windSpeed: 0
    property int windDirection: 0
    property real parallaxX: 0
    property real parallaxY: 0

    // ---- engine state -------------------------------------------------------
    property real t: 0                 // engine time, ms
    property real startle: 0           // 0..1 flinch envelope (storm)
    property real blinkPhase: 0        // 0..1 -> eyes closed near 1.0

    width: 340
    height: 380

    readonly property real windLean: -Math.sin(windDirection * Math.PI / 180)
                                     * Math.min(6, windSpeed * 0.08)

    transform: Translate {
        x: buddy.parallaxX
        Behavior on x { NumberAnimation { duration: 500; easing.type: Easing.OutCubic } }
        y: buddy.parallaxY
        Behavior on y { NumberAnimation { duration: 500; easing.type: Easing.OutCubic } }
    }

    // -------------------------------------------------------------------------
    // Frame driver (25 fps is plenty for this character)
    // -------------------------------------------------------------------------
    Timer {
        interval: 40
        repeat: true
        running: buddy.visible
        onTriggered: {
            buddy.t += 40
            if (buddy.startle > 0.003)
                buddy.startle *= 0.93
            else
                buddy.startle = 0
            // Blink: eyes shut for ~150 ms every ~3.6 s (deterministic).
            var cycle = (buddy.t % 3600) / 3600
            buddy.blinkPhase = (cycle > 0.96 || cycle < 0.04) ? 1 : 0
            face.requestPaint()
        }
    }

    // Called by Desktop.qml each time WeatherLayer fires lightningStrike.
    function flinch() {
        startle = 1.0
    }

    // ---- mood derived from the real family ----------------------------------
    readonly property string mood: {
        if (weatherType === "thunderstorm") return "storm"
        if (weatherType === "rain") return "rain"
        if (weatherType === "snow") return "cold"
        if (weatherType === "fog") return "fog"
        if (weatherType === "clear" && !isDay) return "sleep"
        if (weatherType === "clear") return "sun"
        return "cloud"
    }

    // -------------------------------------------------------------------------
    // The character itself. One Canvas, redrawn every frame; all geometry is
    // functions of t/startle/mood so poses interpolate smoothly.
    // -------------------------------------------------------------------------
    Canvas {
        id: face
        anchors.fill: parent
        antialiasing: true

        onPaint: {
            var ctx = getContext("2d")
            ctx.clearRect(0, 0, width, height)

            var mood = buddy.mood
            var t = buddy.t
            var st = buddy.startle

            // ---- idle motion -------------------------------------------------
            var bob = Math.sin(t / 620) * 4                    // breathing lift
            var sway = Math.sin(t / 900) * 0.035               // body sway
            var shiver = (mood === "cold") ? Math.sin(t / 42) * 1.6 : 0
            var lean = buddy.windLean * 0.6

            // Storm crouch: the body compresses while startled.
            var squash = 1 - st * 0.14
            var lift = bob + st * 10

            var cx = width / 2 + shiver
            var groundY = height - 34

            // ---- ground shadow ----------------------------------------------
            ctx.save()
            ctx.globalAlpha = 0.35
            ctx.beginPath()
            ctx.ellipse(cx, groundY + 12, 74 - st * 8, 15, 0, 0, Math.PI * 2)
            ctx.fillStyle = "#000000"
            ctx.fill()
            ctx.restore()

            ctx.save()
            ctx.translate(cx, groundY - lift)
            ctx.rotate(sway)
            ctx.translate(lean, 0)
            ctx.scale(1, squash)

            // Body metrics
            var bodyW = 132, bodyH = 150
            var bodyTop = -bodyH

            // ---- body ---------------------------------------------------------
            var bodyGrad = ctx.createLinearGradient(0, bodyTop, 0, 0)
            if (mood === "storm") {
                bodyGrad.addColorStop(0, "#7c68e6")
                bodyGrad.addColorStop(1, "#4c3fae")
            } else if (mood === "cold") {
                bodyGrad.addColorStop(0, "#7dd3fc")
                bodyGrad.addColorStop(1, "#3b82f6")
            } else if (mood === "sleep" || mood === "fog") {
                bodyGrad.addColorStop(0, "#6366f1")
                bodyGrad.addColorStop(1, "#3730a3")
            } else {
                bodyGrad.addColorStop(0, "#8b5cf6")
                bodyGrad.addColorStop(1, "#5b21b6")
            }

            ctx.beginPath()
            ctx.moveTo(-bodyW / 2, 0)
            ctx.lineTo(-bodyW / 2, bodyTop + 40)
            ctx.quadraticCurveTo(-bodyW / 2, bodyTop, -bodyW / 2 + 40, bodyTop)
            ctx.lineTo(bodyW / 2 - 40, bodyTop)
            ctx.quadraticCurveTo(bodyW / 2, bodyTop, bodyW / 2, bodyTop + 40)
            ctx.lineTo(bodyW / 2, 0)
            ctx.quadraticCurveTo(bodyW / 2, 12, bodyW / 2 - 16, 12)
            ctx.lineTo(-bodyW / 2 + 16, 12)
            ctx.quadraticCurveTo(-bodyW / 2, 12, -bodyW / 2, 0)
            ctx.closePath()
            ctx.fillStyle = bodyGrad
            ctx.fill()

            // Belly patch
            ctx.beginPath()
            ctx.ellipse(0, -52, 40, 46, 0, 0, Math.PI * 2)
            ctx.fillStyle = "rgba(255,255,255,0.14)"
            ctx.fill()

            // Top highlight
            ctx.beginPath()
            ctx.ellipse(-24, bodyTop + 30, 26, 14, -0.5, 0, Math.PI * 2)
            ctx.fillStyle = "rgba(255,255,255,0.18)"
            ctx.fill()

            // ---- feet ----------------------------------------------------------
            ctx.fillStyle = "#312e81"
            ctx.beginPath()
            ctx.ellipse(-30, 12, 20, 9, 0, 0, Math.PI * 2)
            ctx.ellipse(30, 12, 20, 9, 0, 0, Math.PI * 2)
            ctx.fill()

            // ---- arms ----------------------------------------------------------
            ctx.strokeStyle = "#4c3fae"
            ctx.lineWidth = 12
            ctx.lineCap = "round"
            // Left arm: swings idly.
            var armSwing = Math.sin(t / 620) * 0.25
            ctx.beginPath()
            ctx.moveTo(-bodyW / 2 + 6, -86)
            ctx.lineTo(-bodyW / 2 - 22, -50 + armSwing * 14)
            ctx.stroke()
            // Right arm: raised to the umbrella when it rains, else idle.
            ctx.beginPath()
            if (mood === "rain" || mood === "storm") {
                ctx.moveTo(bodyW / 2 - 6, -92)
                ctx.lineTo(bodyW / 2 + 34, -128)
            } else {
                ctx.moveTo(bodyW / 2 - 6, -86)
                ctx.lineTo(bodyW / 2 + 22, -50 - armSwing * 14)
            }
            ctx.stroke()

            // ---- head ----------------------------------------------------------
            var headY = bodyTop - 6
            var headR = 58
            var headGrad = ctx.createLinearGradient(0, headY - headR, 0, headY + headR)
            headGrad.addColorStop(0, "#a78bfa")
            headGrad.addColorStop(1, "#7c3aed")
            ctx.beginPath()
            ctx.ellipse(0, headY, headR, headR * 0.94, 0, 0, Math.PI * 2)
            ctx.fillStyle = headGrad
            ctx.fill()

            // Antenna (Voltra spark tip)
            ctx.strokeStyle = "#c4b5fd"
            ctx.lineWidth = 4
            ctx.beginPath()
            ctx.moveTo(0, headY - headR * 0.92)
            ctx.quadraticCurveTo(6, headY - headR - 22, 16, headY - headR - 26)
            ctx.stroke()
            ctx.beginPath()
            ctx.arc(18, headY - headR - 27, 6, 0, Math.PI * 2)
            ctx.fillStyle = mood === "storm" ? "#facc15" : "#22d3ee"
            ctx.fill()

            // ---- eyes ------------------------------------------------------------
            var eyeDX = 24
            var eyeY = headY + 2
            var eyeR = 15

            function closedEye(ex) {
                ctx.beginPath()
                ctx.arc(ex, eyeY, 11, 0.15 * Math.PI, 0.85 * Math.PI)
                ctx.strokeStyle = "#1e1b4b"
                ctx.lineWidth = 3.5
                ctx.lineCap = "round"
                ctx.stroke()
            }

            if (mood === "sleep" || buddy.blinkPhase > 0.5) {
                // Asleep / blinking: gentle closed arcs.
                closedEye(-eyeDX)
                closedEye(eyeDX)
            } else if (mood === "fog") {
                // Squinting into the haze.
                ctx.fillStyle = "#ffffff"
                ctx.beginPath()
                ctx.ellipse(-eyeDX, eyeY, 13, 5, 0, 0, Math.PI * 2)
                ctx.ellipse(eyeDX, eyeY, 13, 5, 0, 0, Math.PI * 2)
                ctx.fill()
                ctx.fillStyle = "#1e1b4b"
                ctx.beginPath()
                ctx.arc(-eyeDX, eyeY, 4, 0, Math.PI * 2)
                ctx.arc(eyeDX, eyeY, 4, 0, Math.PI * 2)
                ctx.fill()
            } else {
                // Open eyes. Startle widens them and shrinks the pupils.
                var wide = 1 + st * 0.35
                var pupil = 6.5 - st * 2.5
                ctx.fillStyle = "#ffffff"
                ctx.beginPath()
                ctx.ellipse(-eyeDX, eyeY, eyeR * 0.8 * wide, eyeR * wide, 0, 0, Math.PI * 2)
                ctx.ellipse(eyeDX, eyeY, eyeR * 0.8 * wide, eyeR * wide, 0, 0, Math.PI * 2)
                ctx.fill()
                ctx.fillStyle = "#1e1b4b"
                ctx.beginPath()
                ctx.arc(-eyeDX + 2, eyeY + 1, pupil, 0, Math.PI * 2)
                ctx.arc(eyeDX + 2, eyeY + 1, pupil, 0, Math.PI * 2)
                ctx.fill()
                ctx.fillStyle = "#ffffff"
                ctx.beginPath()
                ctx.arc(-eyeDX + 4, eyeY - 3, 2, 0, Math.PI * 2)
                ctx.arc(eyeDX + 4, eyeY - 3, 2, 0, Math.PI * 2)
                ctx.fill()
            }

            // ---- mouth ------------------------------------------------------------
            ctx.strokeStyle = "#1e1b4b"
            ctx.lineWidth = 3.5
            ctx.lineCap = "round"
            ctx.beginPath()
            if (mood === "cold") {
                // Wavy shiver mouth.
                ctx.moveTo(-14, eyeY + 26)
                ctx.quadraticCurveTo(-7, eyeY + 21, 0, eyeY + 26)
                ctx.quadraticCurveTo(7, eyeY + 31, 14, eyeY + 26)
            } else if (mood === "storm" || st > 0.25) {
                // Startled small o.
                ctx.moveTo(-7, eyeY + 27)
                ctx.arc(0, eyeY + 27, 7, 0, Math.PI * 2)
            } else if (mood === "sleep") {
                // Tiny content line.
                ctx.moveTo(-9, eyeY + 26)
                ctx.lineTo(9, eyeY + 26)
            } else {
                // Smile.
                ctx.moveTo(-14, eyeY + 22)
                ctx.quadraticCurveTo(0, eyeY + 36, 14, eyeY + 22)
            }
            ctx.stroke()

            // ---- mood props ----------------------------------------------------
            if (mood === "sun") {
                // Sunglasses (daytime clear sky).
                ctx.fillStyle = "rgba(20,24,40,0.9)"
                ctx.beginPath()
                ctx.ellipse(-eyeDX, eyeY, 20, 14, 0, 0, Math.PI * 2)
                ctx.ellipse(eyeDX, eyeY, 20, 14, 0, 0, Math.PI * 2)
                ctx.fill()
                ctx.fillRect(-8, eyeY - 3, 16, 5)
                ctx.fillStyle = "rgba(255,255,255,0.35)"
                ctx.beginPath()
                ctx.ellipse(-eyeDX - 5, eyeY - 5, 6, 3, -0.5, 0, Math.PI * 2)
                ctx.ellipse(eyeDX - 5, eyeY - 5, 6, 3, -0.5, 0, Math.PI * 2)
                ctx.fill()
            }

            if (mood === "cold") {
                // Scarf: band + hanging end that flaps in the real wind.
                ctx.fillStyle = "#ef4444"
                ctx.beginPath()
                ctx.roundRect ? ctx.roundRect(-46, headY + headR - 16, 92, 20, 10)
                              : ctx.rect(-46, headY + headR - 16, 92, 20)
                ctx.fill()
                var flap = Math.sin(t / 300) * 4 + buddy.windLean * 2
                ctx.beginPath()
                ctx.moveTo(18, headY + headR)
                ctx.lineTo(34 + flap, headY + headR + 46)
                ctx.lineTo(12 + flap, headY + headR + 50)
                ctx.closePath()
                ctx.fill()
            }

            if (mood === "rain" || mood === "storm") {
                // Umbrella, tilted by the real wind vector.
                var tilt = buddy.windLean * 0.05 + (mood === "storm" ? 0.12 : 0)
                ctx.save()
                ctx.translate(bodyW / 2 + 34, -128)
                ctx.rotate(tilt)

                // shaft
                ctx.strokeStyle = "#94a3b8"
                ctx.lineWidth = 5
                ctx.beginPath()
                ctx.moveTo(0, -6)
                ctx.lineTo(0, 96)
                ctx.stroke()

                // canopy
                var canW = 96, canH = 46
                ctx.beginPath()
                ctx.moveTo(-canW, -6)
                ctx.quadraticCurveTo(-canW * 0.5, -canH - 26, 0, -canH - 20)
                ctx.quadraticCurveTo(canW * 0.5, -canH - 26, canW, -6)
                ctx.quadraticCurveTo(canW * 0.75, canH * 0.16, canW * 0.5, -6)
                ctx.quadraticCurveTo(canW * 0.25, canH * 0.16, 0, -6)
                ctx.quadraticCurveTo(-canW * 0.25, canH * 0.16, -canW * 0.5, -6)
                ctx.quadraticCurveTo(-canW * 0.75, canH * 0.16, -canW, -6)
                ctx.closePath()
                var canGrad = ctx.createLinearGradient(0, -canH - 20, 0, 0)
                canGrad.addColorStop(0, mood === "storm" ? "#312e81" : "#2563eb")
                canGrad.addColorStop(1, mood === "storm" ? "#1e1b4b" : "#1d4ed8")
                ctx.fillStyle = canGrad
                ctx.fill()

                // drops pinging off the rim (art motion, real rain state)
                ctx.strokeStyle = "rgba(190,225,255,0.8)"
                ctx.lineWidth = 2
                for (var d = 0; d < 4; d++) {
                    var ph = ((t / 260) + d * 0.25) % 1
                    var rx = -canW + d * (canW * 0.66)
                    var ry = -6 + ph * 34
                    ctx.globalAlpha = 1 - ph
                    ctx.beginPath()
                    ctx.arc(rx, ry, 3, 0, Math.PI * 2)
                    ctx.stroke()
                }
                ctx.globalAlpha = 1
                ctx.restore()
            }

            ctx.restore()   // end body transform
        }
    }

    // Fade the whole companion in when the desktop first shows it.
    opacity: 0.0
    SequentialAnimation on opacity {
        running: buddy.visible
        NumberAnimation { to: 1.0; duration: 700; easing.type: Easing.OutQuad }
    }
}
