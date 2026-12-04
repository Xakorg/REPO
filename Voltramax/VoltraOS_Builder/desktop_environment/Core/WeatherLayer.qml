// =============================================================================
// WeatherLayer - the live weather wallpaper engine
// =============================================================================
// A full-screen particle/ambient layer whose BEHAVIOUR is driven by real
// readings from WeatherService (VoltraDaemon.weather):
//
//   weatherType    WMO family: clear | cloud | fog | rain | snow |
//                  thunderstorm          (real code -> describeCode)
//   isDay          real is_day from the API
//   windSpeed      real km/h  -> streak slant + drift speed of every particle
//   windDirection  real degrees -> which way particles are pushed
//   precipitation  real mm    -> density of the rain when reported
//
// What it renders per family:
//   clear (day)    breathing sun bloom + slow light shafts
//   clear (night)  a real star field with per-star twinkle
//   cloud          layered soft cloud banks drifting with the real wind
//   fog            slow horizontal haze bands
//   rain           batched streaks slanted by the real wind vector
//   snow           flakes with sinusoidal drift, density scaled by intensity
//   thunderstorm   heavy rain + dark ceiling + timed lightning: each strike
//                  flashes the sky, draws a bolt and emits lightningStrike
//                  (AnimatedCharacter flinches on that signal)
//
// The engine never invents weather: it only animates what the service says
// is happening. status != "ok" still animates the last known family (or the
// neutral "cloud"), because a wallpaper must paint SOMETHING - but every
// numeric driver stays at its honest default until data arrives.
//
// Parallax comes from Desktop.qml through parallaxX/parallaxY and is applied
// with a Translate transform (anchors never move).
// =============================================================================
import QtQuick

Item {
    id: layer

    // ---- real inputs --------------------------------------------------------
    property string weatherType: "cloud"
    property bool isDay: true
    property real windSpeed: 0          // km/h
    property int windDirection: 0        // degrees, meteorological (from)
    property real precipitation: -1      // mm; -1 = not reported
    property var location: ({})
    property real parallaxX: 0
    property real parallaxY: 0
    property real baseOpacity: 1.0

    // ---- engine state -------------------------------------------------------
    property real t: 0                   // ms of engine time (drives phases)
    property var drops: []
    property var flakes: []
    property var clouds: []
    property var stars: []
    property var fogBands: []

    // Lightning state (thunderstorm only)
    property real flashAlpha: 0
    property real nextStrikeIn: 4000
    property var bolt: []
    property real boltLife: 0

    // ---- derived art drivers ------------------------------------------------
    // Real wind vector -> horizontal push for falling particles (px/frame).
    readonly property real windPush: -Math.sin(windDirection * Math.PI / 180)
                                     * (0.35 + windSpeed * 0.045)
    // Rain density: scale by the reported precipitation when known (0-1),
    // otherwise the family's default density. Never above 1.
    readonly property real rainDensity: {
        if (precipitation < 0)
            return 0.65
        return Math.max(0.2, Math.min(1, precipitation / 8))
    }

    signal lightningStrike

    anchors.fill: parent
    opacity: baseOpacity

    // Drift with the pointer (smoothed), same contract as CentreClock.
    transform: Translate {
        x: layer.parallaxX
        Behavior on x { NumberAnimation { duration: 600; easing.type: Easing.OutCubic } }
        y: layer.parallaxY
        Behavior on y { NumberAnimation { duration: 600; easing.type: Easing.OutCubic } }
    }

    // -------------------------------------------------------------------------
    // Frame driver: ~30 fps only while visible.
    // -------------------------------------------------------------------------
    Timer {
        id: frameTimer
        interval: 33
        repeat: true
        running: layer.visible
        onTriggered: layer.tick()
    }

    // -------------------------------------------------------------------------
    // Particle construction - deterministic so the wallpaper doesn't
    // reshuffle on every rebuild (same weather always looks the same).
    // -------------------------------------------------------------------------
    function rnd(i, salt) {
        var x = Math.sin((i + 1) * 127.1 + salt * 311.7) * 43758.5453
        return x - Math.floor(x)
    }

    function rebuild() {
        var w = width, h = height
        var i, n

        // Rain streaks: count follows the real precipitation density.
        n = Math.round(60 + rainDensity * 140)
        drops = []
        for (i = 0; i < n; i++) {
            drops.push({
                x: rnd(i, 1) * (w + 200) - 100,
                y: rnd(i, 2) * h,
                len: 14 + rnd(i, 3) * 26,
                spd: 16 + rnd(i, 4) * 14,
                a: 0.25 + rnd(i, 5) * 0.5
            })
        }

        // Snow flakes.
        n = 90
        flakes = []
        for (i = 0; i < n; i++) {
            flakes.push({
                x: rnd(i, 6) * w,
                y: rnd(i, 7) * h,
                r: 1.2 + rnd(i, 8) * 2.6,
                spd: 1.4 + rnd(i, 9) * 2.0,
                phase: rnd(i, 10) * Math.PI * 2,
                a: 0.4 + rnd(i, 11) * 0.55
            })
        }

        // Cloud banks: wide, soft, drifting with the wind.
        n = 7
        clouds = []
        for (i = 0; i < n; i++) {
            clouds.push({
                x: rnd(i, 12) * (w + 400) - 200,
                y: h * (0.02 + rnd(i, 13) * 0.42),
                rx: 190 + rnd(i, 14) * 260,
                ry: 60 + rnd(i, 15) * 70,
                a: 0.10 + rnd(i, 16) * 0.16,
                spd: 0.10 + rnd(i, 17) * 0.22
            })
        }

        // Star field (clear nights only).
        n = 130
        stars = []
        for (i = 0; i < n; i++) {
            stars.push({
                x: rnd(i, 18) * w,
                y: rnd(i, 19) * h * 0.72,
                r: 0.6 + rnd(i, 20) * 1.5,
                phase: rnd(i, 21) * Math.PI * 2,
                tw: 0.6 + rnd(i, 22) * 2.4
            })
        }

        // Fog bands.
        n = 6
        fogBands = []
        for (i = 0; i < n; i++) {
            fogBands.push({
                y: h * (0.15 + rnd(i, 23) * 0.75),
                x: rnd(i, 24) * w,
                hgt: 50 + rnd(i, 25) * 90,
                a: 0.05 + rnd(i, 26) * 0.09,
                spd: 0.15 + rnd(i, 27) * 0.35
            })
        }

        canvas.requestPaint()
    }

    onWeatherTypeChanged: rebuild()
    onPrecipitationChanged: {
        // Density follows the real mm reading - rebuild keeps counts honest.
        if (weatherType === "rain" || weatherType === "thunderstorm")
            rebuild()
    }
    onWidthChanged: rebuild()
    onHeightChanged: rebuild()

    Component.onCompleted: rebuild()

    // -------------------------------------------------------------------------
    // Frame step: advance every system, then repaint.
    // -------------------------------------------------------------------------
    function tick() {
        t += 33
        var w = width, h = height, i, p
        var push = windPush

        // ---- rain ------------------------------------------------------------
        if (weatherType === "rain" || weatherType === "thunderstorm") {
            for (i = 0; i < drops.length; i++) {
                p = drops[i]
                p.y += p.spd
                p.x += push * 2.2
                if (p.y > h) { p.y = -p.len; p.x = rnd(i, Math.floor(t / 1000)) * (w + 200) - 100 }
                if (p.x < -120) p.x += w + 240
                if (p.x > w + 120) p.x -= w + 240
            }
        }

        // ---- snow ------------------------------------------------------------
        if (weatherType === "snow") {
            for (i = 0; i < flakes.length; i++) {
                p = flakes[i]
                p.y += p.spd
                p.phase += 0.03
                p.x += Math.sin(p.phase) * 0.9 + push * 0.5
                if (p.y > h + 6) { p.y = -6; p.x = rnd(i, 40 + Math.floor(t / 5000)) * w }
                if (p.x < -10) p.x += w + 20
                if (p.x > w + 10) p.x -= w + 20
            }
        }

        // ---- clouds ----------------------------------------------------------
        if (weatherType === "cloud" || weatherType === "rain" ||
            weatherType === "thunderstorm" || weatherType === "fog" ||
            weatherType === "clear") {
            for (i = 0; i < clouds.length; i++) {
                p = clouds[i]
                p.x += (p.spd + push * 0.3)
                if (p.x - p.rx > w + 60) p.x = -p.rx - 60
                if (p.x + p.rx < -60) p.x = w + p.rx + 60
            }
        }

        // ---- fog -------------------------------------------------------------
        if (weatherType === "fog") {
            for (i = 0; i < fogBands.length; i++) {
                p = fogBands[i]
                p.x += p.spd + push * 0.4
                if (p.x > w) p.x = -w
            }
        }

        // ---- lightning (thunderstorm) ----------------------------------------
        if (weatherType === "thunderstorm") {
            nextStrikeIn -= 33
            if (nextStrikeIn <= 0) {
                fireLightning()
                nextStrikeIn = 2600 + rnd(Math.floor(t), 77) * 5200
            }
        }
        if (flashAlpha > 0.002)
            flashAlpha *= 0.86
        else
            flashAlpha = 0
        if (boltLife > 0)
            boltLife -= 33

        canvas.requestPaint()
    }

    function fireLightning() {
        var w = width, h = height
        // A jagged polyline from the cloud ceiling to somewhere on the ground.
        var x0 = w * (0.15 + rnd(Math.floor(t / 10), 50) * 0.7)
        var pts = [{ x: x0, y: h * 0.05 }]
        var x = x0, y = h * 0.05
        var steps = 9 + Math.floor(rnd(Math.floor(t), 51) * 5)
        for (var i = 1; i <= steps; i++) {
            y += (h * 0.9) / steps
            x += (rnd(i + Math.floor(t / 10), 52) - 0.5) * 130
            pts.push({ x: x, y: y })
        }
        bolt = pts
        boltLife = 340
        flashAlpha = 0.55
        lightningStrike()
    }

    // -------------------------------------------------------------------------
    // Paint: ambient layer first, precipitation second, flash on top.
    // -------------------------------------------------------------------------
    Canvas {
        id: canvas
        anchors.fill: parent
        visible: layer.baseOpacity > 0.004

        onPaint: {
            var ctx = getContext("2d")
            var w = width, h = height
            ctx.clearRect(0, 0, w, h)
            var type = layer.weatherType
            var i, p

            // ================= ambient =====================================
            if (type === "clear" && layer.isDay) {
                // Breathing sun bloom, upper right; faint rotating shafts.
                var breathe = 0.5 + 0.06 * Math.sin(layer.t / 1400)
                var g1 = ctx.createRadialGradient(w * 0.78, h * 0.18, 0,
                                                  w * 0.78, h * 0.18, w * 0.42)
                g1.addColorStop(0, "rgba(255,226,150," + breathe + ")")
                g1.addColorStop(0.4, "rgba(255,196,92," + (breathe * 0.35) + ")")
                g1.addColorStop(1, "rgba(255,196,92,0)")
                ctx.fillStyle = g1
                ctx.fillRect(0, 0, w, h)

                ctx.save()
                ctx.globalCompositeOperation = "lighter"
                for (i = 0; i < 5; i++) {
                    var ang = -0.9 + i * 0.22 + Math.sin(layer.t / 5200 + i) * 0.03
                    var lg = ctx.createLinearGradient(w * 0.78, h * 0.18,
                                                      w * 0.78 + Math.cos(ang) * w,
                                                      h * 0.18 + Math.sin(ang) * w)
                    lg.addColorStop(0, "rgba(255,240,200,0.10)")
                    lg.addColorStop(1, "rgba(255,240,200,0)")
                    ctx.fillStyle = lg
                    ctx.beginPath()
                    ctx.moveTo(w * 0.78, h * 0.18)
                    ctx.lineTo(w * 0.78 + Math.cos(ang - 0.03) * w * 1.2, h * 0.18 + Math.sin(ang - 0.03) * w * 1.2)
                    ctx.lineTo(w * 0.78 + Math.cos(ang + 0.05) * w * 1.2, h * 0.18 + Math.sin(ang + 0.05) * w * 1.2)
                    ctx.closePath()
                    ctx.fill()
                }
                ctx.restore()
            }

            if (type === "clear" && !layer.isDay) {
                // Real star field: static positions, per-star twinkle phase.
                for (i = 0; i < layer.stars.length; i++) {
                    p = layer.stars[i]
                    var tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(layer.t / 300 * p.tw + p.phase))
                    ctx.beginPath()
                    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
                    ctx.fillStyle = "rgba(226,232,255," + tw.toFixed(3) + ")"
                    ctx.fill()
                }
                // Moon halo (the glyph itself lives on the clock/character).
                var mg = ctx.createRadialGradient(w * 0.76, h * 0.16, 0,
                                                  w * 0.76, h * 0.16, w * 0.20)
                mg.addColorStop(0, "rgba(214,224,255,0.30)")
                mg.addColorStop(1, "rgba(214,224,255,0)")
                ctx.fillStyle = mg
                ctx.fillRect(0, 0, w, h)
            }

            // Cloud banks: present for every sky state (they are the depth
            // layer), tinted darker for storms.
            if (layer.clouds.length > 0) {
                var tint = type === "thunderstorm" ? "30,36,58"
                         : (type === "snow" ? "214,224,240" : "150,166,190")
                if (type === "clear" && layer.isDay) tint = "255,236,210"
                if (type === "clear" && !layer.isDay) tint = "70,80,120"
                for (i = 0; i < layer.clouds.length; i++) {
                    p = layer.clouds[i]
                    var cg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.rx)
                    cg.addColorStop(0, "rgba(" + tint + "," + p.a.toFixed(3) + ")")
                    cg.addColorStop(1, "rgba(" + tint + ",0)")
                    ctx.fillStyle = cg
                    ctx.save()
                    ctx.translate(p.x, p.y)
                    ctx.scale(1, p.ry / p.rx)
                    ctx.beginPath()
                    ctx.arc(0, 0, p.rx, 0, Math.PI * 2)
                    ctx.fill()
                    ctx.restore()
                }
            }

            // Fog bands: flat horizontal haze, batched.
            if (type === "fog") {
                for (i = 0; i < layer.fogBands.length; i++) {
                    p = layer.fogBands[i]
                    var fg = ctx.createLinearGradient(p.x, 0, p.x + w, 0)
                    fg.addColorStop(0, "rgba(203,213,225,0)")
                    fg.addColorStop(0.5, "rgba(203,213,225," + p.a.toFixed(3) + ")")
                    fg.addColorStop(1, "rgba(203,213,225,0)")
                    ctx.fillStyle = fg
                    ctx.fillRect(0, p.y, w, p.hgt)
                }
            }

            // ================= precipitation ================================
            if (type === "rain" || type === "thunderstorm") {
                // One batched path for every streak: cheap at 1920x1080.
                var slant = layer.windPush * 2.4
                ctx.lineCap = "round"
                ctx.lineWidth = 1.6
                ctx.beginPath()
                for (i = 0; i < layer.drops.length; i++) {
                    p = layer.drops[i]
                    ctx.moveTo(p.x, p.y)
                    ctx.lineTo(p.x - slant, p.y - p.len)
                }
                ctx.strokeStyle = type === "thunderstorm"
                                  ? "rgba(148,197,255,0.55)"
                                  : "rgba(160,205,255,0.5)"
                ctx.stroke()
                // Brighter near-ground splash line so rain reads as landing.
                ctx.beginPath()
                for (i = 0; i < layer.drops.length; i++) {
                    p = layer.drops[i]
                    if (p.y > h - 40 && p.y < h) {
                        ctx.moveTo(p.x - 4, p.y)
                        ctx.lineTo(p.x + 4, p.y)
                    }
                }
                ctx.strokeStyle = "rgba(200,230,255,0.35)"
                ctx.stroke()
            }

            if (type === "snow") {
                ctx.fillStyle = "#eef4ff"
                for (i = 0; i < layer.flakes.length; i++) {
                    p = layer.flakes[i]
                    ctx.globalAlpha = p.a
                    ctx.beginPath()
                    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
                    ctx.fill()
                }
                ctx.globalAlpha = 1
            }

            // ================= lightning ===================================
            if (layer.flashAlpha > 0.002) {
                ctx.fillStyle = "rgba(226,236,255," + layer.flashAlpha.toFixed(3) + ")"
                ctx.fillRect(0, 0, w, h)
            }
            if (layer.boltLife > 0 && layer.bolt.length > 1) {
                var life = layer.boltLife / 340
                ctx.save()
                ctx.lineJoin = "round"
                ctx.lineCap = "round"
                ctx.beginPath()
                ctx.moveTo(layer.bolt[0].x, layer.bolt[0].y)
                for (i = 1; i < layer.bolt.length; i++)
                    ctx.lineTo(layer.bolt[i].x, layer.bolt[i].y)
                ctx.strokeStyle = "rgba(255,255,255," + (0.9 * life).toFixed(3) + ")"
                ctx.lineWidth = 3
                ctx.stroke()
                ctx.strokeStyle = "rgba(160,190,255," + (0.5 * life).toFixed(3) + ")"
                ctx.lineWidth = 10
                ctx.stroke()
                ctx.restore()
            }
        }
    }
}
