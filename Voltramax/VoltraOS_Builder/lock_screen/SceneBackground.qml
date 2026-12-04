import QtQuick 2.15

// ==========================================================================
// SceneBackground — the animated, weather-driven world behind the lock stage.
// Addme.md section D + E.
//
// WHAT DRIVES IT (all real, never faked):
//   - WMO weather code + is_day from the LockWeather instance (property wx)
//   - the REAL sunrise/sunset fetched with the forecast: sky light, sun arc,
//     moon, stars and every scene's night state follow the actual clock, so
//     the light changes at the exact minute the sun sets
//   - wind km/h + bearing for cloud drift, tree sway, kite, snow slant
//   - temperature for scene choice nuance (extreme heat keeps the beach up)
//
// TRANSITION DESIGN (Addme.md section E — option B, in-scene evolution):
//   - weather changes interpolate INSIDE a scene: particle kind/amount/speed
//     lerp toward their targets (nothing resets), snow cover grows and melts,
//     the street wets up and dries, character timelines keep running
//   - the LOCATION (beach / park / square / street / interior / snowyard /
//     hill / fog) only changes when the weather family or day/night demands
//     it — then it crossfades (250 + 270 ms): the A-style swap reserved for
//     places, behind a 900 ms "settle" breath so the weather calms first
//
// SCENES (characters + props, every one has a night variant on real sun time):
//   beach     clear day     swimmer, walker, umbrella, gull, waves
//   hill      clear night   stargazer, campfire, fireflies
//   park      partly cloudy kite flyer (wind-driven), picnic, tree
//   square    overcast      fountain, pecking pigeons, lit windows
//   fog       fog           lighthouse with sweeping beam, fog banks
//   street    rain family   umbrella walk | cafe window | careful walk
//   snowyard  snow          snowman (grows with cover), sled pull
//   interior  storm / hail  watching the storm through the window
// ==========================================================================
Item {
    id: root
    anchors.fill: parent
    clip: true

    // ---- host wiring -----------------------------------------------------
    property bool active: false          // host: true once the forecast is real
    property var  wx: null               // the LockWeather instance

    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)
    readonly property bool reduceMotion: os ? os.animationSpeed === 0 : false

    // Fade the whole world in/out instead of popping over the wallpaper.
    opacity: active ? 1 : 0
    visible: opacity > 0.01
    Behavior on opacity { NumberAnimation { duration: 600; easing.type: Easing.InOutQuad } }

    // ---- inputs pulled from the weather card ----------------------------
    readonly property bool haveWx: wx !== null && wx !== undefined && wx.status === "ok"
    readonly property int  code:     haveWx ? wx.weatherCode : -1
    readonly property real windKmh:  haveWx && wx.wind >= 0 ? wx.wind : 0
    readonly property int  bearing:  haveWx && wx.windDir >= 0 ? wx.windDir : 0
    readonly property real tempC:    haveWx && !isNaN(wx.temperature) ? wx.temperature : 15
    readonly property bool apiIsDay: haveWx ? wx.isDay : true

    // ---- the real sun clock ---------------------------------------------
    property date clock: new Date()
    Timer {
        interval: 1000; running: root.visible; repeat: true
        onTriggered: root.clock = new Date()
    }

    function toMin(hhmm) {
        if (!hhmm || hhmm.length < 5) return -1
        var m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
        return isNaN(m) ? -1 : m
    }
    readonly property string sunrise: haveWx ? wx.sunrise : ""
    readonly property string sunset:  haveWx ? wx.sunset : ""
    readonly property int riseMin: toMin(sunrise)
    readonly property int setMin:  toMin(sunset)
    readonly property real nowMin: clock.getHours() * 60 + clock.getMinutes()
                                   + clock.getSeconds() / 60

    // 0 = full night, 1 = full day, ramped over 40 real minutes each edge.
    readonly property real light: {
        if (riseMin < 0 || setMin <= riseMin)
            return apiIsDay ? 1 : 0
        var ramp = 40
        if (nowMin <= riseMin - ramp) return 0
        if (nowMin < riseMin + ramp)  return (nowMin - (riseMin - ramp)) / (2 * ramp)
        if (nowMin < setMin - ramp)   return 1
        if (nowMin < setMin + ramp)   return 1 - (nowMin - (setMin - ramp)) / (2 * ramp)
        return 0
    }
    // 0 at sunrise, 1 at sunset, -1 when the sun times are unknown.
    readonly property real dayFrac: {
        if (riseMin < 0 || setMin <= riseMin) return apiIsDay ? 0.5 : -1
        return Math.max(0, Math.min(1, (nowMin - riseMin) / (setMin - riseMin)))
    }
    // Peaks at 1 exactly during the ramps — the golden-hour tint.
    readonly property real duskGlow: 4 * light * (1 - light)

    // ---- weather family --------------------------------------------------
    readonly property string family: {
        if (!haveWx) return "calm"
        var c = code
        if (c === 45 || c === 48) return "fog"
        if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "snow"
        if (c === 96 || c === 99) return "hail"
        if (c === 95) return "storm"
        if (c === 66 || c === 67) return "freezing"
        if (c === 51 || c === 53 || c === 55 || c === 56 || c === 57) return "drizzle"
        if (c === 61 || c === 63 || c === 65 || c === 80 || c === 81 || c === 82) return "rain"
        if (c === 3) return "overcast"
        if (c === 0) return "clear"
        return "partly"
    }
    readonly property bool windy: windKmh >= 38
    readonly property bool stormy: family === "storm" || family === "hail"
    // Which way things lean under the real bearing (east half blows +, west -).
    readonly property real bearingSign: (bearing > 90 && bearing < 270) ? -1 : 1

    // ---- location choice + the A/B transition machine --------------------
    function locationFor(fam, lit) {
        // Wind owns the meadow while the sky is otherwise dry — bending
        // trees, snapping flag, leaves streaking past (Addme.md "Wind").
        if (windy && (fam === "clear" || fam === "partly"
                      || fam === "overcast" || fam === "calm"))
            return "meadow"
        if (fam === "clear")    return lit > 0.45 ? "beach" : "hill"
        if (fam === "partly")   return lit > 0.45 ? "park" : "hill"
        if (fam === "overcast") return "square"
        if (fam === "fog")      return "fog"
        if (fam === "rain" || fam === "drizzle" || fam === "freezing") return "street"
        if (fam === "snow")     return heavySnow() ? "slope" : "snowyard"
        if (fam === "hail" || fam === "storm") return "interior"
        return lit > 0.45 ? "park" : "hill"          // "calm" (no data yet)
    }
    function heavySnow() {                            // WMO 73/75/85/86
        return code === 73 || code === 75 || code === 85 || code === 86
    }
    function streetVariant() {                        // weather-driven, in-scene
        if (family === "drizzle") return "cafe"
        if (family === "freezing") return "careful"
        return "walk"
    }
    readonly property string wantedLocation: locationFor(family, light)
    property string location: "park"                 // what is on stage
    property string pending: ""                      // waiting out the settle breath
    property bool started: false                     // guards signals fired mid-construction

    // ---- scenario rotation: several situations per weather ---------------
    // Every location cycles its scenarios about once a minute (B-style
    // crossfade through the same machinery as a location swap) so the same
    // weather never shows the same little story forever.
    property int scenario: 0                          // which situation is on
    property int pendingScenario: -1                  // waiting out the breath
    readonly property int variantCount: {
        switch (location) {
        case "beach": case "hill": case "park": case "square":
        case "fog": case "snowyard": case "interior": return 3
        case "street": return streetVariant() === "walk" ? 3 : 1
        case "meadow": case "slope": return 2
        default: return 1
        }
    }
    // street + interior fade their own scenario groups in place, so the
    // whole-stage crossfade only runs for the component-swapped locations.
    readonly property bool stageSwappedScenarios:
        location !== "street" && location !== "interior"

    onLocationChanged: {
        scenario = 0
        pendingScenario = -1
        settle.stop()
    }
    onVariantCountChanged: if (scenario >= variantCount) scenario = 0
    onScenarioChanged: {
        if (!started) return
        if (!stageSwappedScenarios || swapOut.running) return
        if (reduceMotion) return
        scenarioOut.restart()
    }
    Timer {
        interval: 58000
        running: root.visible && !root.reduceMotion && root.variantCount > 1
        repeat: true
        onTriggered: {
            root.pendingScenario = (root.scenario + 1) % root.variantCount
            scenarioBreath.restart()
        }
    }
    Timer { id: scenarioBreath; interval: 700
            onTriggered: root.beginScenarioSwap() }
    function beginScenarioSwap() {
        if (pendingScenario < 0 || pendingScenario === scenario) return
        if (!stageSwappedScenarios) {      // street/interior fade in place
            scenario = pendingScenario
            pendingScenario = -1
            return
        }
        if (reduceMotion) { scenario = pendingScenario; pendingScenario = -1; return }
        scenarioOut.restart()
    }
    SequentialAnimation { id: scenarioOut
        NumberAnimation {
            target: sceneHolder; property: "opacity"; to: 0
            duration: 300; easing.type: Easing.InQuad
        }
        ScriptAction { script: {
            root.scenario = root.pendingScenario
            root.pendingScenario = -1
            sceneHolder.opacity = 0
        } }
        NumberAnimation {
            target: sceneHolder; property: "opacity"; to: 1
            duration: 340; easing.type: Easing.OutQuad
        }
    }

    onWantedLocationChanged: {
        if (!started) return                         // ids below may not exist yet
        if (wantedLocation === location) { pending = ""; return }
        pending = wantedLocation
        settle.restart()
    }
    Component.onCompleted: {
        location = wantedLocation       // first paint lands on the right scene
        started = true
    }
    Timer { id: settle; interval: 900; onTriggered: root.beginSwap() }

    function beginSwap() {
        if (pending === "" || pending === location) return
        pendingScenario = -1                      // the location swap wins
        if (reduceMotion) {           // no crossfade when motion is reduced
            location = pending
            pending = ""
            return
        }
        swapOut.restart()
    }
    SequentialAnimation { id: swapOut
        NumberAnimation {
            target: sceneHolder; property: "opacity"; to: 0
            duration: 250; easing.type: Easing.InQuad
        }
        ScriptAction { script: {
            root.location = root.pending
            root.pending = ""
            sceneHolder.opacity = 0
        } }
        NumberAnimation {
            target: sceneHolder; property: "opacity"; to: 1
            duration: 270; easing.type: Easing.OutQuad
        }
    }

    // ---- shared palettes (arrays, mixed through mixc) --------------------
    readonly property var NIGHT_TOP:    [ 6,  9, 22]
    readonly property var NIGHT_HORIZON:[16, 24, 52]
    readonly property var DAY_TOP:      [46, 110, 190]
    readonly property var DAY_HORIZON:  [156, 200, 236]
    readonly property var DUSK:         [255, 142, 84]

    function mixc(a, b, t) {
        t = t < 0 ? 0 : (t > 1 ? 1 : t)
        return [Math.round(a[0] + (b[0] - a[0]) * t),
                Math.round(a[1] + (b[1] - a[1]) * t),
                Math.round(a[2] + (b[2] - a[2]) * t)]
    }
    function css(c, a) {
        return a === undefined ? "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"
                               : "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")"
    }
    // Horizon and zenith for the sky canvas and every scene's distance haze.
    readonly property var horizonCol: root.mixc(root.mixc(NIGHT_HORIZON, DAY_HORIZON, light),
                                           DUSK, duskGlow * 0.7)
    readonly property var zenithCol:  root.mixc(root.mixc(NIGHT_TOP, DAY_TOP, light),
                                           [92, 70, 120], duskGlow * 0.35)
    // Flat silhouette colour for distant shapes — darker as the light drops.
    readonly property var farCol: root.mixc([26, 34, 58], [132, 156, 190], light)

    // Ground line shared by every scene (fractions of height).
    readonly property real groundY: height * 0.78

    // ---- world-state lerps (B-style: nothing jumps) ----------------------
    property real cover: 0        // snow blanket 0..1
    property real wet: 0          // wet ground 0..1
    property real gust: 0         // smoothed wind 0..1

    // Weather family changed -> walk the ground state to its new value.
    onFamilyChanged: {
        coverTargetAnim.to = (family === "snow") ? 1 : 0
        coverTargetAnim.start()
        wetTargetAnim.to = ((family === "rain" || family === "drizzle"
                             || family === "freezing" || family === "storm"
                             || family === "hail") && location !== "interior") ? 1 : 0
        wetTargetAnim.start()
    }
    NumberAnimation { id: coverTargetAnim; target: root; property: "cover"
                      duration: 6000; easing.type: Easing.InOutSine }
    NumberAnimation { id: wetTargetAnim; target: root; property: "wet"
                      duration: 3500; easing.type: Easing.InOutSine }
    // Smooth the raw wind so trees and flags lean rather than twitch.
    Timer {
        interval: 500; running: root.visible; repeat: true
        onTriggered: {
            var target = root.windKmh <= 0 ? 0 : Math.min(1, root.windKmh / 60)
            root.gust += (target - root.gust) * 0.25
        }
    }
    readonly property real gustW: reduceMotion ? 0.2 : gust

    // ---- the stage order: sky -> scene -> ground state -> precipitation --
    // ---- sky: real sun arc, real night, drifting clouds ------------------
    Canvas {
        id: sky
        anchors.fill: parent
        z: 0
        onPaint: {
            var ctx = getContext("2d")
            var w = width, h = height
            if (w < 2 || h < 2) return
            ctx.clearRect(0, 0, w, h)

            // Zenith -> horizon gradient, tinted by the real clock.
            var g = ctx.createLinearGradient(0, 0, 0, h)
            g.addColorStop(0.0, root.css(root.zenithCol))
            g.addColorStop(0.55, root.css(root.mixc(root.zenithCol, root.horizonCol, 0.6)))
            g.addColorStop(1.0, root.css(root.horizonCol))
            ctx.fillStyle = g
            ctx.fillRect(0, 0, w, h)

            // Stars fade up as the light drops; fixed positions, gentle twinkle.
            if (root.light < 0.82) {
                var a = Math.pow(1 - root.light, 1.4)
                var t = Date.now() / 1000
                for (var i = 0; i < sky.stars.length; ++i) {
                    var s = sky.stars[i]
                    var tw = s.tw ? (0.55 + 0.45 * Math.sin(t * 1.7 + i)) : 1
                    ctx.fillStyle = "rgba(226,232,248," + (a * 0.9 * tw).toFixed(3) + ")"
                    ctx.beginPath()
                    ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2)
                    ctx.fill()
                }
            }

            // Sun — only between the real sunrise and sunset.
            if (root.dayFrac >= 0 && root.light > 0.01) {
                var sx = w * (0.08 + 0.84 * root.dayFrac)
                var sy = root.groundY - Math.sin(Math.PI * root.dayFrac) * h * 0.62
                var halo = ctx.createRadialGradient(sx, sy, 4, sx, sy, 90)
                halo.addColorStop(0, "rgba(255,244,214,0.95)")
                halo.addColorStop(0.35, "rgba(255,214,140,0.35)")
                halo.addColorStop(1, "rgba(255,200,120,0)")
                ctx.fillStyle = halo
                ctx.fillRect(sx - 92, sy - 92, 184, 184)
                ctx.fillStyle = root.duskGlow > 0.4 ? "#ffd9a0" : "#fff4d6"
                ctx.beginPath(); ctx.arc(sx, sy, 17, 0, Math.PI * 2); ctx.fill()
            }

            // Moon — rides the real night window (sunset -> sunrise).
            if (root.light < 0.9 && root.setMin >= 0 && root.riseMin >= 0) {
                var span = (root.riseMin + 1440 - root.setMin) % 1440
                if (span > 30) {
                    var nm = root.nowMin < root.setMin ? root.nowMin + 1440 : root.nowMin
                    var nf = (nm - root.setMin) / span
                    var mx = w * (0.10 + 0.80 * nf)
                    var my = h * 0.55 - Math.sin(Math.PI * nf) * h * 0.42
                    var na = Math.pow(1 - root.light, 1.2)
                    var mg = ctx.createRadialGradient(mx, my, 3, mx, my, 64)
                    mg.addColorStop(0, "rgba(232,238,255," + (0.5 * na) + ")")
                    mg.addColorStop(1, "rgba(200,214,255,0)")
                    ctx.fillStyle = mg
                    ctx.fillRect(mx - 66, my - 66, 132, 132)
                    ctx.fillStyle = "rgba(238,242,255," + na + ")"
                    ctx.beginPath(); ctx.arc(mx, my, 13, 0, Math.PI * 2); ctx.fill()
                    ctx.fillStyle = root.css(root.mixc(root.zenithCol, [40, 50, 86], 0.5), 0.92)
                    ctx.beginPath(); ctx.arc(mx + 6, my - 3, 11, 0, Math.PI * 2); ctx.fill()
                }
            }

            // Clouds — density from the weather family, drift from real wind.
            var hev = sky.heavy[root.family] === undefined ? 0.3 : sky.heavy[root.family]
            var col = root.mixc([238, 242, 250], [34, 40, 58],
                                Math.min(1, hev * 0.75 + (1 - root.light) * 0.45))
            var drift = (Date.now() / 1000) * (4 + root.windKmh * 0.8)
            var n = sky.counts[root.family] === undefined ? 2 : sky.counts[root.family]
            for (var k = 0; k < n; ++k) {
                var c = sky.layout[k]
                var cx = ((c.x * w + drift * c.s) % (w + 320)) - 160
                var cy = h * c.y
                var alpha = Math.min(0.92, 0.35 + hev * 0.55) * (0.55 + 0.45 * root.light)
                sky.drawCloud(ctx, cx, cy, 46 * c.s, col, alpha)
            }
        }
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()

        property var stars: []
        property var layout: []
        readonly property var counts: ({
            "clear": 1, "partly": 3, "calm": 2, "overcast": 6, "rain": 6,
            "drizzle": 4, "freezing": 4, "snow": 5, "fog": 2, "storm": 7,
            "hail": 7
        })
        readonly property var heavy: ({
            "clear": 0.1, "partly": 0.25, "calm": 0.2, "overcast": 0.7,
            "rain": 0.8, "drizzle": 0.5, "freezing": 0.6, "snow": 0.6,
            "fog": 0.3, "storm": 0.9, "hail": 0.9
        })
        function drawCloud(ctx, x, y, s, col, a) {
            ctx.fillStyle = "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + a + ")"
            ctx.beginPath()
            ctx.ellipse(x, y, s, s * 0.42, 0, 0, Math.PI * 2)
            ctx.ellipse(x - s * 0.5, y + s * 0.12, s * 0.62, s * 0.32, 0, 0, Math.PI * 2)
            ctx.ellipse(x + s * 0.55, y + s * 0.1, s * 0.58, s * 0.3, 0, 0, Math.PI * 2)
            ctx.ellipse(x + s * 0.1, y - s * 0.3, s * 0.55, s * 0.4, 0, 0, Math.PI * 2)
            ctx.fill()
        }
        Component.onCompleted: {
            // Deterministic layouts — the same sky every boot, never random noise.
            var seed = 20261025
            function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648
                             return seed / 2147483648 }
            var st = [], ly = []
            for (var i = 0; i < 70; ++i)
                st.push({ x: rnd(), y: rnd() * 0.72, r: 0.6 + rnd() * 1.5, tw: i % 4 === 0 })
            for (var j = 0; j < 7; ++j)
                ly.push({ x: rnd(), y: 0.08 + rnd() * 0.3, s: 0.7 + rnd() * 0.8 })
            stars = st
            layout = ly
        }
    }
    Timer {
        interval: 120; running: root.visible; repeat: true
        onTriggered: sky.requestPaint()
    }

    // ---- ground state: snow blanket + wet sheen (lerped, never cut) ------
    Rectangle {
        anchors.left: parent.left; anchors.right: parent.right
        anchors.bottom: parent.bottom
        height: parent.height * 0.14
        z: 2
        opacity: root.cover * 0.95
        color: root.css(root.mixc([224, 234, 246], [154, 172, 200], 1 - light))
        // The blanket settles with a soft lip rather than a hard edge.
        Rectangle {
            anchors.left: parent.left; anchors.right: parent.right
            anchors.bottom: parent.top; height: 14
            radius: 7
            color: parent.color
            opacity: 0.75
        }
    }
    Rectangle {
        anchors.left: parent.left; anchors.right: parent.right
        anchors.bottom: parent.bottom
        height: parent.height * 0.12
        z: 2
        opacity: wet * 0.6
        gradient: Gradient {
            GradientStop { position: 0.0; color: root.css([16, 22, 36], 0.0) }
            GradientStop { position: 1.0; color: root.css(root.mixc([10, 14, 26], [60, 78, 110], light), 0.85) }
        }
    }

    // ---- the scene stage -------------------------------------------------
    Item {
        id: sceneHolder
        anchors.fill: parent
        z: 1
        Loader {
            id: sceneLoader
            anchors.fill: parent
            sourceComponent: {
                var sc = root.scenario
                switch (root.location) {
                case "beach":    return sc === 1 ? cBeachB : sc === 2 ? cBeachC : cBeach
                case "hill":     return sc === 1 ? cHillB : sc === 2 ? cHillC : cHill
                case "park":     return sc === 1 ? cParkB : sc === 2 ? cParkC : cPark
                case "square":   return sc === 1 ? cSquareB : sc === 2 ? cSquareC : cSquare
                case "fog":      return sc === 1 ? cFogB : sc === 2 ? cFogC : cFog
                case "street":   return cStreet      // scenarios fade in place
                case "snowyard": return sc === 1 ? cSnowB : sc === 2 ? cSnowC : cSnowyard
                case "interior": return cInterior     // scenarios fade in place
                case "meadow":   return sc === 1 ? cMeadowB : cMeadow
                case "slope":    return sc === 1 ? cSlopeB : cSlope
                default:         return cPark
                }
            }
        }
    }

    // ======================= SCENE: beach (clear day) ======================
    Component {
        id: cBeach
        Item {
            anchors.fill: parent

            // Sea and sand — colours follow the real light.
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.52; height: root.height * 0.30
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([14, 34, 66], [58, 132, 186], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([8, 20, 42], [32, 96, 150], root.light)) }
                }
                // Sun glitter on the water at golden hour.
                Rectangle {
                    anchors.left: parent.left; anchors.right: parent.right
                    anchors.top: parent.top; height: 26
                    opacity: root.duskGlow * 0.8
                    gradient: Gradient {
                        GradientStop { position: 0; color: "#ffd9a0" }
                        GradientStop { position: 1; color: "#00ffd9a0" }
                    }
                }
                // Three wave lines rolling toward the shore.
                Repeater {
                    model: 3
                    delegate: Rectangle {
                        required property int index
                        x: -60
                        y: parent.height - 16 - index * 22
                        width: parent.width + 120
                        height: 4
                        radius: 2
                        opacity: 0.35
                        color: "#e8f4ff"
                        SequentialAnimation on x {
                            loops: Animation.Infinite
                            running: !root.reduceMotion
                            NumberAnimation { to: -20; duration: 3400 - index * 500
                                               easing.type: Easing.InOutSine }
                            NumberAnimation { to: -60; duration: 3400 - index * 500
                                               easing.type: Easing.InOutSine }
                        }
                    }
                }
            }
            Rectangle {   // sand
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.22
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([46, 42, 44], [214, 190, 152], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([30, 28, 32], [188, 164, 126], root.light)) }
                }
            }

            // Swimmer bobbing beyond the break.
            Item {
                x: root.width * 0.30; y: root.height * 0.60
                Rectangle { width: 16; height: 16; radius: 8
                    color: root.css(root.mixc([24, 28, 44], [70, 56, 48], root.light)) }
                Rectangle { x: 14; y: 6; width: 22; height: 7; radius: 3.5
                    color: root.css(root.mixc([24, 28, 44], [70, 56, 48], root.light)) }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.60 + 6; duration: 1500
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * 0.60 - 2; duration: 1500
                                       easing.type: Easing.InOutSine }
                }
            }

            // Beachgoer strolling the shoreline — enters, exits, re-enters.
            Item {
                id: beachWalker
                x: -70; y: root.groundY - 6
                Column { spacing: 0
                    Rectangle { width: 14; height: 26; radius: 4
                        color: root.css(root.mixc([16, 20, 34], [52, 44, 46], root.light)) }
                    Rectangle { x: 1; width: 5; height: 18; radius: 2
                        color: root.css(root.mixc([16, 20, 34], [52, 44, 46], root.light)) }
                    Rectangle { x: 8; width: 5; height: 18; radius: 2
                        color: root.css(root.mixc([16, 20, 34], [52, 44, 46], root.light)) }
                }
                Rectangle { x: 1; y: -14; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([16, 20, 34], [52, 44, 46], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width + 80; duration: 30000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: beachWalker.x = -70 }
                }
            }

            // Parasol leaning with the real wind.
            Item {
                x: root.width * 0.68; y: root.groundY - 6
                Rectangle { x: 26; y: -64; width: 4; height: 64
                    color: root.css(root.mixc([30, 26, 30], [90, 76, 60], root.light)) }
                Rectangle { x: 2; y: -92; width: 52; height: 28
                    topLeftRadius: 26; topRightRadius: 26
                    color: root.css(root.mixc([70, 34, 44], [226, 108, 96], root.light)) }
                transform: Rotation { origin.x: 28; origin.y: 0
                    angle: root.gustW * 7 * root.bearingSign }
            }

            // Gull crossing the sky (drawn once, moved by transforms).
            Item {
                id: gull
                x: -40; y: root.height * 0.22
                Canvas {
                    width: 30; height: 14
                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.strokeStyle = "rgba(240,244,252,0.9)"
                        ctx.lineWidth = 2
                        ctx.beginPath()
                        ctx.moveTo(1, 10); ctx.quadraticCurveTo(9, 1, 15, 8)
                        ctx.quadraticCurveTo(21, 1, 29, 10)
                        ctx.stroke()
                    }
                    Component.onCompleted: requestPaint()
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width + 60; duration: 26000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: gull.x = -40 }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.26; duration: 2600
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * 0.20; duration: 2600
                                       easing.type: Easing.InOutSine }
                }
            }
        }
    }

    // ======================= SCENE: hill (clear night) =====================
    Component {
        id: cHill
        Item {
            anchors.fill: parent

            // The hill dome.
            Rectangle {
                x: -root.width * 0.2; y: root.groundY - root.height * 0.10
                width: root.width * 1.4; height: root.height * 0.6
                radius: width / 2
                color: root.css(root.mixc([10, 14, 26], [44, 62, 52], root.light))
            }

            // Campfire.
            Item {
                x: root.width * 0.62; y: root.groundY - 4
                Rectangle { x: -14; y: -4; width: 34; height: 7; radius: 3; rotation: -8
                    color: "#2c2320" }
                Rectangle { x: -16; y: -8; width: 34; height: 7; radius: 3; rotation: 9
                    color: "#241c1a" }
                Rectangle { id: flameCore; x: -4; y: -26; width: 12; height: 24; radius: 6
                    color: "#ffb545"
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 0.6; duration: 260 }
                        NumberAnimation { to: 1; duration: 320 }
                    }
                    Behavior on scale { NumberAnimation { duration: 200 } }
                }
                Rectangle { x: -9; y: -18; width: 8; height: 16; radius: 4
                    color: "#ff7a3c"; opacity: 0.85
                    SequentialAnimation on height {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 12; duration: 300 }
                        NumberAnimation { to: 18; duration: 240 }
                    }
                }
                // Warm pool of light on the grass.
                Rectangle { x: -70; y: -8; width: 140; height: 44; radius: 22
                    color: "#ffb545"; opacity: 0.14 }
            }

            // Stargazer with a small telescope, watching the real sky.
            Item {
                x: root.width * 0.44; y: root.groundY - 2
                Rectangle { x: 0; y: -20; width: 18; height: 22; radius: 5; rotation: -12
                    color: "#0d1120" }
                Rectangle { x: 4; y: -34; width: 13; height: 13; radius: 6.5
                    color: "#0d1120" }
                Rectangle { x: 20; y: -34; width: 4; height: 34; radius: 2; rotation: 26
                    color: "#151b2e" }
                Rectangle { x: 30; y: -52; width: 24; height: 7; radius: 3.5; rotation: 26
                    color: "#1d2440" }
            }

            // Fireflies — only once the light is really gone.
            Repeater {
                model: root.light < 0.35 && !root.reduceMotion ? 4 : 0
                delegate: Rectangle {
                    required property int index
                    width: 4; height: 4; radius: 2
                    color: "#d9f79a"
                    x: root.width * (0.3 + index * 0.12)
                    y: root.groundY - 30 - index * 8
                    opacity: 0.7
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        NumberAnimation { to: 0.1; duration: 900 + index * 180 }
                        NumberAnimation { to: 0.8; duration: 900 + index * 180 }
                    }
                    SequentialAnimation on x {
                        loops: Animation.Infinite
                        NumberAnimation { to: root.width * (0.34 + index * 0.12)
                                          duration: 2600; easing.type: Easing.InOutSine }
                        NumberAnimation { to: root.width * (0.28 + index * 0.12)
                                          duration: 2600; easing.type: Easing.InOutSine }
                    }
                }
            }
        }
    }

    // ======================= SCENE: park (partly cloudy) ===================
    Component {
        id: cPark
        Item {
            anchors.fill: parent

            Rectangle {   // grass
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.24
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([16, 26, 24], [92, 138, 78], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([12, 18, 20], [70, 112, 62], root.light)) }
                }
            }
            Rectangle {   // path across the lawn
                anchors.left: parent.left; anchors.right: parent.right
                y: root.groundY + root.height * 0.08; height: root.height * 0.045
                opacity: 0.55
                color: root.css(root.mixc([28, 30, 34], [176, 164, 142], root.light))
            }

            // The tree — canopy leans with the real wind.
            Item {
                x: root.width * 0.16; y: root.groundY + 4
                Rectangle { x: 18; y: -110; width: 16; height: 112; radius: 4
                    color: root.css(root.mixc([20, 16, 16], [86, 64, 44], root.light)) }
                Item {
                    id: canopy
                    x: -24; y: -178
                    // Sway lives on the Item (Behaviours target real properties);
                    // the Rotation below only reads it — Rotation takes no children.
                    property real sway: root.gustW * 4 * root.bearingSign
                    Behavior on sway { NumberAnimation { duration: 1200
                        easing.type: Easing.InOutSine } }
                    Rectangle { x: 10; y: 30; width: 76; height: 58; radius: 29
                        color: root.css(root.mixc([14, 28, 22], [64, 122, 62], root.light)) }
                    Rectangle { x: 44; y: 0; width: 64; height: 54; radius: 27
                        color: root.css(root.mixc([17, 33, 26], [78, 138, 70], root.light)) }
                    Rectangle { x: 74; y: 34; width: 56; height: 46; radius: 23
                        color: root.css(root.mixc([12, 25, 20], [58, 112, 56], root.light)) }
                    transform: Rotation { origin.x: 62; origin.y: 90
                        angle: canopy.sway }
                }
            }

            // Kite — its height and lean come from the real wind speed.
            Item {
                id: kite
                x: root.width * 0.62 + root.gustW * 40 * root.bearingSign
                y: root.height * (0.24 - root.gustW * 0.08)
                property real lean: -18 + root.gustW * 22 * root.bearingSign
                Behavior on lean { NumberAnimation { duration: 900 } }
                Rectangle { width: 22; height: 22; radius: 3; rotation: 45
                    color: root.css(root.mixc([110, 60, 70], [236, 132, 96], root.light)) }
                Rectangle { x: 7; y: 20; width: 3; height: 9; radius: 1.5; rotation: 45
                    color: root.css(root.mixc([90, 50, 60], [210, 110, 84], root.light)) }
                transform: Rotation { origin.x: 11; origin.y: 11
                    angle: kite.lean }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.16; duration: 2400
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * 0.26; duration: 2400
                                       easing.type: Easing.InOutSine }
                }
            }
            // The string, redrawn whenever the kite moves.
            Canvas {
                id: kiteLine
                anchors.fill: parent
                // Repaint only while the kite actually moves.
                Connections {
                    target: kite
                    function onXChanged() { kiteLine.requestPaint() }
                    function onYChanged() { kiteLine.requestPaint() }
                }
                onPaint: {
                    var ctx = getContext("2d")
                    ctx.clearRect(0, 0, width, height)
                    ctx.strokeStyle = "rgba(230,236,248,0.5)"
                    ctx.lineWidth = 1.2
                    ctx.beginPath()
                    var hx = root.width * 0.46, hy = root.groundY - 46
                    ctx.moveTo(hx, hy)
                    ctx.quadraticCurveTo((hx + kite.x) / 2, (hy + kite.y) / 2 + 26,
                                         kite.x + 11, kite.y + 11)
                    ctx.stroke()
                }
                Component.onCompleted: requestPaint()
            }
            // The flyer, arm up toward the string.
            Item {
                x: root.width * 0.44; y: root.groundY + 2
                Rectangle { x: 0; y: -28; width: 15; height: 30; radius: 5
                    color: root.css(root.mixc([16, 20, 34], [56, 50, 62], root.light)) }
                Rectangle { x: 1; y: -42; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([16, 20, 34], [56, 50, 62], root.light)) }
                Rectangle { x: 12; y: -46; width: 5; height: 22; radius: 2.5; rotation: -34
                    color: root.css(root.mixc([16, 20, 34], [56, 50, 62], root.light)) }
            }

            // Picnic blanket with two seated silhouettes.
            Item {
                x: root.width * 0.74; y: root.groundY + root.height * 0.05
                Rectangle { x: -34; y: 0; width: 96; height: 30; radius: 4
                    color: root.css(root.mixc([60, 34, 40], [196, 96, 92], root.light)) }
                Rectangle { x: -34; y: 8; width: 96; height: 5
                    color: root.css(root.mixc([44, 26, 30], [236, 226, 214], root.light), 0.6) }
                Rectangle { x: -34; y: 20; width: 96; height: 5
                    color: root.css(root.mixc([44, 26, 30], [236, 226, 214], root.light), 0.6) }
                Rectangle { x: -14; y: -20; width: 16; height: 22; radius: 6
                    color: root.css(root.mixc([14, 18, 30], [48, 44, 58], root.light)) }
                Rectangle { x: 34; y: -18; width: 15; height: 20; radius: 6
                    color: root.css(root.mixc([14, 18, 30], [54, 46, 50], root.light)) }
            }
        }
    }

    // ======================= SCENE: square (overcast) ======================
    Component {
        id: cSquare
        Item {
            anchors.fill: parent

            // Skyline with windows that light up as the sun goes down.
            Row {
                anchors.bottom: parent.bottom
                anchors.bottomMargin: root.height * 0.2
                spacing: 6
                Repeater {
                    model: 6
                    delegate: Rectangle {
                        required property int index
                        width: [110, 84, 132, 96, 120, 76][index]
                        height: [150, 210, 176, 240, 190, 138][index]
                        color: root.css(root.mixc([12, 15, 26], [96, 106, 128], root.light * 0.8))
                        Column {
                            anchors.centerIn: parent
                            spacing: 8
                            Repeater {
                                model: 6
                                delegate: Rectangle {
                                    required property int index
                                    width: 14; height: 10
                                    color: "#ffd88a"
                                    opacity: (1 - root.light)
                                             * ((index * 7) % 3 !== 0 ? 0.9 : 0.15)
                                }
                            }
                        }
                    }
                }
            }
            Rectangle {   // pavement
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.2
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([24, 26, 32], [138, 142, 152], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([16, 18, 24], [104, 108, 118], root.light)) }
                }
            }

            // Fountain — the jet pulses, the basin ripples.
            Item {
                x: root.width * 0.30; y: root.groundY + 6
                Rectangle { x: -56; y: -10; width: 112; height: 24; radius: 12
                    color: root.css(root.mixc([30, 34, 44], [150, 156, 168], root.light)) }
                Rectangle { x: -50; y: -6; width: 100; height: 14; radius: 7
                    color: root.css(root.mixc([20, 34, 50], [110, 158, 196], root.light)) }
                Rectangle { id: jet; x: -3; y: -66; width: 6; height: 56; radius: 3
                    opacity: 0.8
                    color: root.css(root.mixc([60, 90, 130], [198, 226, 246], root.light))
                    SequentialAnimation on height {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 44; duration: 900; easing.type: Easing.InOutSine }
                        NumberAnimation { to: 56; duration: 900; easing.type: Easing.InOutSine }
                    }
                }
                Repeater {
                    model: 2
                    delegate: Rectangle {
                        required property int index
                        x: index ? 10 : -16; y: -52; width: 4; height: 34; radius: 2
                        opacity: 0.6
                        color: root.css(root.mixc([60, 90, 130], [198, 226, 246], root.light))
                        rotation: index ? 26 : -26
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite; running: !root.reduceMotion
                            NumberAnimation { to: 0.25; duration: 700 }
                            NumberAnimation { to: 0.7; duration: 700 }
                        }
                    }
                }
            }

            // Pigeons pecking at the paving.
            Repeater {
                model: 3
                delegate: Item {
                    required property int index
                    x: root.width * (0.52 + index * 0.08)
                    y: root.groundY + root.height * (0.04 + index * 0.02)
                    Rectangle { width: 16; height: 9; radius: 4.5
                        color: root.css(root.mixc([40, 44, 56], [132, 138, 150], root.light)) }
                    Item {
                        id: head
                        x: 13; y: -7
                        Rectangle { width: 7; height: 7; radius: 3.5
                            color: root.css(root.mixc([40, 44, 56], [132, 138, 150], root.light)) }
                        Rectangle { x: 6; y: 3; width: 5; height: 2; radius: 1
                            color: root.css(root.mixc([60, 50, 40], [216, 170, 96], root.light)) }
                        transform: Rotation { origin.x: 2; origin.y: 6
                            angle: head.peck }
                        property real peck: 0
                        SequentialAnimation on peck {
                            loops: Animation.Infinite
                            running: !root.reduceMotion
                            NumberAnimation { to: 34; duration: 420
                                easing.type: Easing.InOutQuad }
                            PauseAnimation { duration: 260 + index * 130 }
                            NumberAnimation { to: 0; duration: 420
                                easing.type: Easing.InOutQuad }
                            PauseAnimation { duration: 900 + index * 220 }
                        }
                    }
                    SequentialAnimation on x {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        PauseAnimation { duration: 1400 + index * 500 }
                        NumberAnimation { to: root.width * (0.56 + index * 0.08)
                                          duration: 2200; easing.type: Easing.InOutQuad }
                        PauseAnimation { duration: 1600 }
                        NumberAnimation { to: root.width * (0.52 + index * 0.08)
                                          duration: 2200; easing.type: Easing.InOutQuad }
                    }
                }
            }
        }
    }

    // ======================= SCENE: fog (lighthouse) =======================
    Component {
        id: cFog
        Item {
            anchors.fill: parent

            Rectangle {   // cold sea
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.62; height: parent.height * 0.38
                color: root.css(root.mixc([16, 22, 32], [128, 146, 158], root.light * 0.7))
            }
            Rectangle {   // rock the tower stands on
                x: root.width * 0.60; y: root.height * 0.60
                width: root.width * 0.34; height: root.height * 0.18
                radius: 40
                color: root.css(root.mixc([14, 17, 26], [82, 88, 98], root.light))
            }

            // Lighthouse: stacked taper, real day/night lamp.
            Item {
                x: root.width * 0.70; y: root.height * 0.62
                Column {
                    anchors.horizontalCenter: parent.horizontalCenter
                    y: -190
                    Rectangle { width: 54; height: 46
                        color: root.css(root.mixc([50, 54, 66], [214, 216, 220], root.light)) }
                    Rectangle { width: 48; height: 46
                        color: root.css(root.mixc([110, 44, 48], [200, 92, 86], root.light)) }
                    Rectangle { width: 42; height: 46
                        color: root.css(root.mixc([50, 54, 66], [214, 216, 220], root.light)) }
                    Rectangle { width: 36; height: 46
                        color: root.css(root.mixc([110, 44, 48], [200, 92, 86], root.light)) }
                    Rectangle { width: 32; height: 44
                        color: root.css(root.mixc([50, 54, 66], [214, 216, 220], root.light)) }
                }
                // Lamp room + the sweeping beam.
                Rectangle {
                    anchors.horizontalCenter: parent.horizontalCenter
                    y: -224; width: 34; height: 26; radius: 4
                    color: "#242a38"
                    Rectangle {
                        anchors.centerIn: parent; width: 18; height: 16; radius: 3
                        color: "#ffe9a8"; opacity: 0.95
                    }
                }
                Item {
                    id: beamPivot
                    x: 0; y: -212
                    property real beamAngle: -14
                    SequentialAnimation on beamAngle {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 16; duration: 3800
                            easing.type: Easing.InOutSine }
                        NumberAnimation { to: -14; duration: 3800
                            easing.type: Easing.InOutSine }
                    }
                    Rectangle {
                        x: 0; y: -16; width: root.width * 0.55; height: 32
                        transformOrigin: Item.Left
                        gradient: Gradient {
                            GradientStop { position: 0; color: "#80ffe9a8" }
                            GradientStop { position: 1; color: "#00ffe9a8" }
                        }
                        opacity: (1 - root.light) * 0.8
                    }
                    transform: Rotation { origin.x: 0; origin.y: 0
                        angle: beamPivot.beamAngle }
                }
            }

            // Drifting fog banks.
            Repeater {
                model: 3
                delegate: Rectangle {
                    required property int index
                    x: -140
                    y: root.height * (0.42 + index * 0.13)
                    width: root.width * 0.9; height: root.height * 0.14
                    radius: height / 2
                    color: root.css(root.mixc([150, 160, 176], [236, 240, 246], root.light), 0.4)
                    SequentialAnimation on x {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.width * 0.4
                                          duration: 26000 + index * 7000
                                          easing.type: Easing.InOutSine }
                        NumberAnimation { to: -140
                                          duration: 26000 + index * 7000
                                          easing.type: Easing.InOutSine }
                    }
                }
            }
        }
    }

    // ======================= SCENE: street (rain family) ===================
    // Variants swap INSIDE the scene (option B): the location never changes,
    // only what is happening on it — rain walk, drizzle cafe, icy careful.
    Component {
        id: cStreet
        Item {
            id: street
            anchors.fill: parent
            readonly property string variant: root.family === "drizzle" ? "cafe"
                                            : root.family === "freezing" ? "careful"
                                            : "walk"

            // Buildings framing the road.
            Rectangle {
                x: 0; y: root.height * 0.16; width: root.width * 0.20
                height: root.groundY - root.height * 0.16 + 10
                color: root.css(root.mixc([12, 15, 26], [86, 92, 108], root.light * 0.7))
            }
            Rectangle {
                x: root.width * 0.82; y: root.height * 0.10
                width: root.width * 0.20
                height: root.groundY - root.height * 0.10 + 10
                color: root.css(root.mixc([10, 13, 24], [74, 80, 96], root.light * 0.7))
            }
            // A couple of lit windows high up.
            Repeater {
                model: 4
                delegate: Rectangle {
                    required property int index
                    x: index < 2 ? root.width * 0.05 : root.width * 0.86
                    y: root.height * (0.24 + (index % 2) * 0.14)
                    width: 26; height: 20
                    color: "#ffd88a"
                    opacity: (1 - root.light) * 0.85
                }
            }

            Rectangle {   // pavement
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.22
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([22, 24, 32], [118, 122, 134], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([14, 16, 24], [88, 92, 104], root.light)) }
                }
            }

            // Streetlamp + its pool of light (drawn from the real daylight).
            Canvas {
                id: lampCone
                x: root.width * 0.50 - 90; y: root.groundY - 186
                width: 180; height: 190
                onPaint: {
                    var ctx = getContext("2d")
                    ctx.clearRect(0, 0, width, height)
                    var a = (1 - root.light) * 0.5
                    if (a < 0.02) return
                    var g = ctx.createLinearGradient(0, 0, 0, height)
                    g.addColorStop(0, "rgba(255,220,150," + a + ")")
                    g.addColorStop(1, "rgba(255,220,150,0)")
                    ctx.fillStyle = g
                    ctx.beginPath()
                    ctx.moveTo(84, 0); ctx.lineTo(96, 0)
                    ctx.lineTo(172, height); ctx.lineTo(8, height)
                    ctx.closePath(); ctx.fill()
                }
                Connections {
                    target: root
                    function onLightChanged() { lampCone.requestPaint() }
                }
                Component.onCompleted: requestPaint()
            }
            Rectangle {   // lamp post + head
                x: root.width * 0.50 - 3; y: root.groundY - 176
                width: 6; height: 176
                color: root.css(root.mixc([18, 20, 30], [56, 60, 72], root.light))
            }
            Rectangle {
                x: root.width * 0.50 - 20; y: root.groundY - 186
                width: 40; height: 12; radius: 5
                color: root.css(root.mixc([18, 20, 30], [56, 60, 72], root.light))
                Rectangle {
                    anchors.horizontalCenter: parent.horizontalCenter
                    anchors.bottom: parent.bottom
                    width: 18; height: 5; radius: 2.5
                    color: "#ffe6b0"
                    opacity: 0.4 + (1 - root.light) * 0.6
                }
            }

            // ---- scenario A (rain): umbrella walk, steady pace ------------
            // ---- scenario A (walk): umbrella walk past the shelter --------
            Item {
                readonly property bool here: street.variant === "walk"
                                             && root.scenario === 0
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                x: root.width * 0.06; y: root.groundY - 4
                // Bus shelter.
                Rectangle { x: 0; y: -96; width: 120; height: 8; radius: 4
                    color: root.css(root.mixc([26, 30, 42], [96, 104, 120], root.light)) }
                Rectangle { x: 4; y: -90; width: 7; height: 90
                    color: root.css(root.mixc([22, 26, 38], [80, 88, 102], root.light)) }
                Rectangle { x: 108; y: -90; width: 7; height: 90
                    color: root.css(root.mixc([22, 26, 38], [80, 88, 102], root.light)) }
                Rectangle { x: 18; y: -34; width: 80; height: 7; radius: 3
                    color: root.css(root.mixc([26, 30, 42], [104, 112, 126], root.light)) }
                Rectangle { x: 96; y: -78; width: 14; height: 40; radius: 3
                    color: "#ffd88a"; opacity: 0.25 + (1 - root.light) * 0.55 }
            }
            Item {
                id: walker
                readonly property bool here: street.variant === "walk"
                                             && root.scenario === 0
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                x: root.width + 80; y: root.groundY
                // Umbrella.
                Rectangle { x: -6; y: -78; width: 58; height: 26
                    topLeftRadius: 26; topRightRadius: 26
                    color: root.css(root.mixc([54, 40, 66], [186, 122, 128], root.light)) }
                Rectangle { x: 21; y: -58; width: 3; height: 34
                    color: root.css(root.mixc([30, 30, 40], [120, 118, 130], root.light)) }
                // Body, head, legs.
                Rectangle { x: 8; y: -46; width: 17; height: 32; radius: 5
                    color: root.css(root.mixc([12, 15, 26], [46, 44, 58], root.light)) }
                Rectangle { x: 10; y: -58; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([12, 15, 26], [46, 44, 58], root.light)) }
                Rectangle { id: legA; x: 9; y: -16; width: 6; height: 18; radius: 3
                    color: root.css(root.mixc([10, 12, 22], [40, 38, 50], root.light))
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: visible && !root.reduceMotion
                        NumberAnimation { to: 24; duration: 380
                                           easing.type: Easing.InOutQuad }
                        NumberAnimation { to: -24; duration: 380
                                           easing.type: Easing.InOutQuad }
                    }
                }
                Rectangle { id: legB; x: 18; y: -16; width: 6; height: 18; radius: 3
                    color: root.css(root.mixc([10, 12, 22], [40, 38, 50], root.light))
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: visible && !root.reduceMotion
                        NumberAnimation { to: -24; duration: 380
                                           easing.type: Easing.InOutQuad }
                        NumberAnimation { to: 24; duration: 380
                                           easing.type: Easing.InOutQuad }
                    }
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: visible && !root.reduceMotion
                    NumberAnimation { to: -110; duration: 24000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: walker.x = root.width + 80 }
                }
            }

            // ---- scenario A (drizzle): the cafe window --------------------
            Item {
                readonly property bool here: street.variant === "cafe"
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                x: root.width * 0.56; y: root.groundY - 4
                Rectangle { x: 0; y: -150; width: root.width * 0.30; height: 150
                    color: root.css(root.mixc([16, 18, 28], [70, 66, 70], root.light)) }
                Rectangle { id: cafeWin; x: 16; y: -132; width: root.width * 0.30 - 44
                            height: 96; radius: 6
                    color: root.css(root.mixc([50, 42, 34], [255, 214, 150],
                                         0.35 + (1 - root.light) * 0.6)) }
                // Seated customer, shoulders and head against the warm glass.
                Rectangle { x: 40; y: -66; width: 34; height: 30; radius: 14
                    color: root.css(root.mixc([30, 26, 30], [120, 92, 70], 0.6)) }
                Rectangle { x: 50; y: -84; width: 16; height: 16; radius: 8
                    color: root.css(root.mixc([30, 26, 30], [120, 92, 70], 0.6)) }
                // Cup on the sill with rising steam.
                Rectangle { x: 88; y: -46; width: 14; height: 12; radius: 2
                    color: root.css(root.mixc([40, 34, 36], [210, 200, 194], 0.7)) }
                Repeater {
                    model: root.reduceMotion ? 0 : 3
                    delegate: Rectangle {
                        required property int index
                        x: 92 + index * 4; y: -52; width: 5; height: 5; radius: 2.5
                        color: "#ffffff"; opacity: 0
                        SequentialAnimation on y {
                            loops: Animation.Infinite
                            NumberAnimation { to: -96; duration: 2600 + index * 500
                                easing.type: Easing.OutQuad }
                            ScriptAction { script: { y = -52 } }
                        }
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 700 }
                            NumberAnimation { to: 0.5; duration: 700 }
                            NumberAnimation { to: 0; duration: 1600 + index * 400 }
                        }
                    }
                }
            }

            // ---- scenario A (freezing): careful steps on glazed ground ----
            Item {
                readonly property bool here: street.variant === "careful"
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                x: root.width + 60; y: root.groundY
                Rectangle { x: 6; y: -46; width: 17; height: 32; radius: 5
                    color: root.css(root.mixc([12, 15, 26], [52, 50, 66], root.light)) }
                Rectangle { x: 8; y: -58; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([12, 15, 26], [52, 50, 66], root.light)) }
                // Arms held out for balance.
                Rectangle { x: -8; y: -42; width: 16; height: 5; radius: 2.5; rotation: -18
                    color: root.css(root.mixc([12, 15, 26], [52, 50, 66], root.light)) }
                Rectangle { x: 22; y: -42; width: 16; height: 5; radius: 2.5; rotation: 18
                    color: root.css(root.mixc([12, 15, 26], [52, 50, 66], root.light)) }
                Rectangle { x: 7; y: -16; width: 6; height: 17; radius: 3; rotation: 6
                    color: root.css(root.mixc([10, 12, 22], [42, 40, 54], root.light)) }
                Rectangle { x: 17; y: -16; width: 6; height: 17; radius: 3; rotation: -7
                    color: root.css(root.mixc([10, 12, 22], [42, 40, 54], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: visible && !root.reduceMotion
                    NumberAnimation { to: 3; duration: 1200; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -3; duration: 1200; easing.type: Easing.InOutSine }
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: visible && !root.reduceMotion
                    NumberAnimation { to: -110; duration: 36000
                                       easing.type: Easing.InOutSine }
                    ScriptAction { script: { x = root.width + 60 } }
                }
            }
            Item {   // icicles under the left awning — grow in with the cold
                opacity: street.variant === "careful" ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 900 } }
                Repeater {
                    model: 7
                    delegate: Rectangle {
                        required property int index
                        x: root.width * 0.03 + index * 14
                        y: root.height * 0.30
                        width: 4; height: 14 + (index % 3) * 9; radius: 2
                        color: "#cfe4f4"; opacity: 0.75
                    }
                }
            }
            Item {   // glints on the glazed pavement
                opacity: street.variant === "careful" ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 900 } }
                Repeater {
                    model: root.reduceMotion ? 0 : 6
                    delegate: Rectangle {
                        required property int index
                        x: root.width * (0.2 + index * 0.12)
                        y: root.groundY + root.height * (0.05 + (index % 3) * 0.04)
                        width: 10; height: 3; radius: 1.5
                        color: "#d8ecff"; opacity: 0.3
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            NumberAnimation { to: 0.05; duration: 1400 + index * 260 }
                            NumberAnimation { to: 0.4; duration: 1400 + index * 260 }
                        }
                    }
                }
            }

            // ---- scenario B (rain): the night bus pulls in -----------------
            Item {
                readonly property bool here: street.variant === "walk"
                                             && root.scenario === 1
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                Item {
                    id: cityBus
                    x: root.width + 240; y: root.groundY - 4
                    Rectangle { x: -150; y: -84; width: 300; height: 76; radius: 12
                        color: root.css(root.mixc([30, 36, 52], [120, 140, 180], root.light)) }
                    Rectangle { x: -150; y: -84; width: 300; height: 16; radius: 8
                        color: root.css(root.mixc([40, 46, 64], [160, 176, 206], root.light)) }
                    // Window row — lit from inside after dark.
                    Repeater {
                        model: 6
                        delegate: Rectangle {
                            required property int index
                            x: -138 + index * 46; y: -72; width: 38; height: 26; radius: 4
                            color: "#ffe0a0"
                            opacity: 0.35 + (1 - root.light) * 0.6
                        }
                    }
                    Rectangle { x: -144; y: -40; width: 34; height: 32; radius: 4
                        color: root.css(root.mixc([22, 26, 40], [88, 98, 124], root.light)) }
                    Rectangle { x: -100; y: -100; width: 60; height: 14; radius: 3
                        color: "#0d1220"
                        Rectangle { anchors.centerIn: parent; width: 44; height: 8; radius: 2
                            color: "#8ef0c0"; opacity: 0.9 }
                    }
                    // Wheels.
                    Repeater {
                        model: 2
                        delegate: Rectangle {
                            required property int index
                            x: index ? 76 : -116; y: -16; width: 30; height: 30; radius: 15
                            color: "#14161f"
                            Rectangle { anchors.centerIn: parent; width: 10; height: 10
                                radius: 5; color: "#3a3f52" }
                        }
                    }
                    Rectangle { x: 148; y: -56; width: 8; height: 12; radius: 3
                        color: "#fff2c8"; opacity: 0.95 }
                    SequentialAnimation on x {
                        loops: Animation.Infinite
                        running: cityBus.parent ? cityBus.parent.opacity > 0.05
                                                 && !root.reduceMotion : false
                        NumberAnimation { to: root.width * 0.30; duration: 7000
                                           easing.type: Easing.OutCubic }
                        PauseAnimation { duration: 4200 }   // doors open
                        NumberAnimation { to: -360; duration: 7000
                                           easing.type: Easing.InCubic }
                        ScriptAction { script: cityBus.x = root.width + 240 }
                    }
                }
                // Waiting passenger who boards while the bus is stopped.
                Item {
                    x: root.width * 0.24; y: root.groundY - 4
                    Rectangle { x: 0; y: -34; width: 15; height: 36; radius: 5
                        color: root.css(root.mixc([18, 22, 36], [64, 58, 74], root.light)) }
                    Rectangle { x: 2; y: -47; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([18, 22, 36], [64, 58, 74], root.light)) }
                    Rectangle { x: 14; y: -28; width: 12; height: 15; radius: 3
                        color: root.css(root.mixc([48, 40, 32], [176, 152, 118], root.light)) }
                    SequentialAnimation on x {
                        loops: Animation.Infinite
                        running: !root.reduceMotion
                        PauseAnimation { duration: 7600 }
                        NumberAnimation { to: root.width * 0.30 - 40; duration: 1500
                                           easing.type: Easing.InOutQuad }
                        PauseAnimation { duration: 3600 }
                        ScriptAction { script: x = root.width * 0.24 }
                    }
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 12400 }
                        NumberAnimation { to: 0; duration: 400 }
                        PauseAnimation { duration: 2400 }
                        NumberAnimation { to: 1; duration: 400 }
                    }
                }
            }

            // ---- scenario C (rain): the late cyclist -----------------------
            Item {
                readonly property bool here: street.variant === "walk"
                                             && root.scenario === 2
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                Item {
                    id: cyclist
                    x: root.width + 90; y: root.groundY - 2
                    // Frame.
                    Rectangle { x: -34; y: -30; width: 52; height: 4; radius: 2
                        rotation: -8
                        color: root.css(root.mixc([50, 30, 40], [206, 108, 96], root.light)) }
                    Rectangle { x: -6; y: -46; width: 4; height: 24; radius: 2; rotation: 24
                        color: root.css(root.mixc([50, 30, 40], [206, 108, 96], root.light)) }
                    // Rider, leaning into the weather.
                    Rectangle { x: -14; y: -56; width: 26; height: 14; radius: 6; rotation: -18
                        color: root.css(root.mixc([16, 20, 34], [56, 52, 68], root.light)) }
                    Rectangle { x: 6; y: -66; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([16, 20, 34], [56, 52, 68], root.light)) }
                    Rectangle { x: -12; y: -34; width: 5; height: 16; radius: 2.5; rotation: 34
                        color: root.css(root.mixc([16, 20, 34], [56, 52, 68], root.light)) }
                    // Wheels with spokes so the spin reads.
                    Repeater {
                        model: 2
                        delegate: Item {
                            required property int index
                            x: index ? 12 : -44; y: -34
                            Rectangle { width: 34; height: 34; radius: 17
                                color: "transparent"
                                border.width: 3; border.color: "#191c26" }
                            Rectangle { x: 16; y: 0; width: 2; height: 34
                                color: "#59607a"
                                transform: Rotation { origin.x: 1; origin.y: 17
                                    angle: cyclist.spinAngle } }
                        }
                    }
                    Rectangle { x: 24; y: -44; width: 7; height: 7; radius: 3.5
                        color: "#fff2c8"; opacity: 0.95 }
                    Rectangle { x: 30; y: -46; width: 90; height: 16; radius: 8
                        transformOrigin: Item.Left
                        opacity: (1 - root.light) * 0.4 + 0.2
                        gradient: Gradient {
                            GradientStop { position: 0; color: "#80fff2c8" }
                            GradientStop { position: 1; color: "#00fff2c8" }
                        }
                    }
                    property real spinAngle: 0
                    NumberAnimation on spinAngle {
                        from: 0; to: 360; duration: 700
                        loops: Animation.Infinite
                        running: !root.reduceMotion
                    }
                    SequentialAnimation on x {
                        loops: Animation.Infinite
                        running: !root.reduceMotion
                        NumberAnimation { to: -140; duration: 8000
                                           easing.type: Easing.Linear }
                        ScriptAction { script: cyclist.x = root.width + 90 }
                    }
                }
                // Puddle splash as the wheel crosses.
                Rectangle {
                    x: root.width * 0.45; y: root.groundY + root.height * 0.045
                    width: 46; height: 10; radius: 5
                    transformOrigin: Item.Center
                    color: "transparent"; border.width: 1.6
                    border.color: root.css([206, 226, 246], 0.6)
                    opacity: 0
                    visible: !root.reduceMotion
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 4400 }
                        NumberAnimation { to: 0.8; duration: 300 }
                        NumberAnimation { to: 0; duration: 700 }
                    }
                    SequentialAnimation on scale {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 4400 }
                        NumberAnimation { to: 2.2; duration: 1000; easing.type: Easing.OutQuad }
                        ScriptAction { script: scale = 1 }
                    }
                }
            }
        }
    }

    // ======================= SCENE: snowyard (snow) ========================
    Component {
        id: cSnowyard
        Item {
            anchors.fill: parent

            Rectangle {   // snowy ground
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([176, 190, 214], [240, 246, 252], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([146, 162, 190], [222, 232, 244], root.light)) }
                }
            }

            // Bare tree wearing its snow load — thicker as the cover grows.
            Item {
                x: root.width * 0.14; y: root.groundY + 6
                Rectangle { x: 20; y: -120; width: 14; height: 122; radius: 4
                    color: root.css(root.mixc([24, 20, 20], [92, 74, 56], root.light)) }
                Rectangle { x: 4; y: -96; width: 30; height: 7; radius: 3.5; rotation: -26
                    color: root.css(root.mixc([24, 20, 20], [92, 74, 56], root.light)) }
                Rectangle { x: 24; y: -108; width: 32; height: 7; radius: 3.5; rotation: 22
                    color: root.css(root.mixc([24, 20, 20], [92, 74, 56], root.light)) }
                Repeater {
                    model: 3
                    delegate: Rectangle {
                        required property int index
                        x: [2, 24, 40][index]; y: [-102, -114, -98][index]
                        width: [26, 30, 20][index]; height: 8; radius: 4
                        rotation: [-26, 22, 0][index]
                        color: "#eef4fb"
                        opacity: 0.3 + root.cover * 0.7
                        Behavior on opacity { NumberAnimation { duration: 2500 } }
                    }
                }
            }

            // Fence line.
            Row {
                x: root.width * 0.34; y: root.groundY - 6
                spacing: 46
                Repeater {
                    model: 5
                    delegate: Rectangle {
                        required property int index
                        width: 8; height: 44; radius: 3
                        color: root.css(root.mixc([30, 26, 26], [120, 104, 88], root.light))
                        Rectangle { anchors.horizontalCenter: parent.horizontalCenter
                            anchors.bottom: parent.top; width: 10; height: 7; radius: 3
                            color: "#eef4fb"; opacity: 0.4 + root.cover * 0.6 }
                    }
                }
            }

            // Snowman — literally grows with the accumulated cover.
            Item {
                x: root.width * 0.66; y: root.groundY + 4
                transformOrigin: Item.Bottom
                scale: 0.55 + root.cover * 0.45
                Behavior on scale { NumberAnimation { duration: 3000
                    easing.type: Easing.InOutSine } }
                Rectangle { x: -26; y: -44; width: 56; height: 46; radius: 23
                    color: root.css(root.mixc([206, 216, 232], [250, 252, 255], root.light)) }
                Rectangle { x: -19; y: -78; width: 42; height: 38; radius: 19
                    color: root.css(root.mixc([210, 220, 236], [252, 253, 255], root.light)) }
                Rectangle { x: -13; y: -104; width: 30; height: 30; radius: 15
                    color: root.css(root.mixc([214, 224, 238], [253, 254, 255], root.light)) }
                // Face.
                Rectangle { x: -5; y: -94; width: 5; height: 5; radius: 2.5; color: "#20242e" }
                Rectangle { x: 7; y: -94; width: 5; height: 5; radius: 2.5; color: "#20242e" }
                Rectangle { x: 1; y: -86; width: 14; height: 4; radius: 2; rotation: 8
                    color: "#e8853a" }
                // Scarf + stick arms.
                Rectangle { x: -17; y: -74; width: 38; height: 7; radius: 3
                    color: root.family === "snow" ? "#c85050" : "#a86060" }
                Rectangle { x: -34; y: -70; width: 6; height: 24; radius: 3; rotation: 34
                    color: root.css(root.mixc([40, 32, 28], [110, 88, 66], root.light)) }
                Rectangle { x: 26; y: -70; width: 6; height: 24; radius: 3; rotation: -34
                    color: root.css(root.mixc([40, 32, 28], [110, 88, 66], root.light)) }
            }

            // Kid pulling a sled across the yard.
            Item {
                id: sledger
                x: -90; y: root.groundY + root.height * 0.06
                Rectangle { x: 0; y: -30; width: 15; height: 32; radius: 5
                    color: root.css(root.mixc([40, 30, 50], [166, 108, 122], root.light)) }
                Rectangle { x: 1; y: -43; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([40, 30, 50], [166, 108, 122], root.light)) }
                Rectangle { x: 3; y: -47; width: 15; height: 7; radius: 3.5
                    color: root.css(root.mixc([26, 32, 52], [96, 122, 186], root.light)) }
                Rectangle { x: -7; y: -20; width: 14; height: 5; radius: 2.5; rotation: -22
                    color: root.css(root.mixc([40, 30, 50], [166, 108, 122], root.light)) }
                Rectangle { x: 34; y: -4; width: 44; height: 7; radius: 3
                    color: root.css(root.mixc([50, 36, 30], [150, 96, 66], root.light)) }
                Rectangle { x: 36; y: -11; width: 5; height: 8; radius: 2
                    color: root.css(root.mixc([50, 36, 30], [150, 96, 66], root.light)) }
                Rectangle { x: 70; y: -11; width: 5; height: 8; radius: 2
                    color: root.css(root.mixc([50, 36, 30], [150, 96, 66], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width + 100; duration: 32000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: sledger.x = -90 }
                }
            }

            // Footprints trailing behind the sled.
            Repeater {
                model: 8
                delegate: Rectangle {
                    required property int index
                    x: root.width * (0.06 + index * 0.09)
                    y: root.groundY + root.height * (0.09 + (index % 2) * 0.02)
                    width: 9; height: 5; radius: 2.5
                    color: root.css(root.mixc([140, 156, 184], [206, 218, 232], root.light), 0.7)
                }
            }
        }
    }

    // ======================= SCENE: interior (storm / hail) ================
    // The watcher stays dry: the storm plays OUTSIDE the window, and the
    // global precipitation layer stands down while this scene is on stage.
    Component {
        id: cInterior
        Item {
            id: room
            anchors.fill: parent

            // Room wall and floor.
            Rectangle {
                anchors.fill: parent
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([16, 18, 28], [66, 62, 62], root.light * 0.5)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([10, 11, 18], [46, 42, 44], root.light * 0.5)) }
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.18
                color: root.css(root.mixc([12, 12, 18], [72, 62, 54], root.light * 0.5))
            }

            // The window: outside view, clipped.
            Item {
                id: win
                x: root.width * 0.30; y: root.height * 0.10
                width: root.width * 0.42; height: root.height * 0.52

                Rectangle {   // sky outside
                    anchors.fill: parent
                    gradient: Gradient {
                        GradientStop { position: 0; color: root.css(root.zenithCol) }
                        GradientStop { position: 1; color: root.css(root.horizonCol) }
                    }
                }
                Item {
                    anchors.fill: parent
                    clip: true
                    // Distant roofs.
                    Rectangle { x: 0; y: parent.height * 0.62
                        width: parent.width * 0.4; height: parent.height * 0.38
                        color: root.css(root.mixc([8, 10, 18], [70, 74, 88], root.light)) }
                    Rectangle { x: parent.width * 0.52; y: parent.height * 0.54
                        width: parent.width * 0.48; height: parent.height * 0.46
                        color: root.css(root.mixc([10, 12, 20], [82, 86, 100], root.light)) }
                    Rectangle { x: parent.width * 0.58; y: parent.height * 0.60
                        width: 16; height: 12; color: "#ffd88a"
                        opacity: (1 - root.light) * 0.9 }

                    // Rain / hail OUTSIDE the glass.
                    Repeater {
                        model: root.reduceMotion ? 12 : 30
                        delegate: Rectangle {
                            required property int index
                            x: (index * 37) % Math.max(1, Math.floor(win.width))
                            y: 0
                            width: root.family === "hail" ? 3 : 1.6
                            height: root.family === "hail" ? 7 : 16
                            radius: 1.5
                            color: root.family === "hail" ? "#eaf2fa"
                                 : "rgba(188,212,240,0.8)"
                            SequentialAnimation on y {
                                loops: Animation.Infinite
                                running: !root.reduceMotion
                                NumberAnimation {
                                    to: win.height
                                    duration: 480 + (index % 7) * 90
                                    easing.type: Easing.Linear }
                                ScriptAction { script: y = -20 }
                            }
                        }
                    }
                    // Lightning flare behind the roofs.
                    Rectangle {
                        id: flashRect
                        anchors.fill: parent
                        color: "#eef2ff"; opacity: 0
                    }
                }
                // Glass: mullions + frame.
                Rectangle { anchors.fill: parent; color: "transparent"
                    border.width: 8
                    border.color: root.css(root.mixc([24, 22, 28], [104, 96, 92], root.light * 0.5)) }
                Rectangle { x: parent.width / 2 - 3; y: 0; width: 6; height: parent.height
                    color: root.css(root.mixc([24, 22, 28], [104, 96, 92], root.light * 0.5)) }
                Rectangle { x: 0; y: parent.height / 2 - 3; width: parent.width; height: 6
                    color: root.css(root.mixc([24, 22, 28], [104, 96, 92], root.light * 0.5)) }

                // Hail punching little star marks on the pane.
                Repeater {
                    model: root.family === "hail" && !root.reduceMotion ? 7 : 0
                    delegate: Rectangle {
                        required property int index
                        x: 20 + ((index * 53) % Math.max(1, Math.floor(win.width - 44)))
                        y: 16 + ((index * 41) % Math.max(1, Math.floor(win.height - 48)))
                        width: 7; height: 7; radius: 3.5
                        color: "#ffffff"; opacity: 0
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: 700 + index * 640 }
                            NumberAnimation { to: 0.85; duration: 60 }
                            NumberAnimation { to: 0; duration: 520 }
                        }
                    }
                }
            }

            // Curtains at the sides.
            Rectangle { x: root.width * 0.30 - 26; y: root.height * 0.08
                width: 30; height: root.height * 0.58
                color: root.css(root.mixc([30, 26, 36], [110, 92, 88], root.light * 0.5)) }
            Rectangle { x: root.width * 0.30 + root.width * 0.42 - 4; y: root.height * 0.08
                width: 30; height: root.height * 0.58
                color: root.css(root.mixc([30, 26, 36], [110, 92, 88], root.light * 0.5)) }

            // ---- scenario A: the watcher at the window --------------------
            Item {
                readonly property bool here: root.scenario === 0
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }
                x: root.width * 0.44; y: root.height * 0.62
                Rectangle { x: -34; y: 0; width: 74; height: 60; radius: 26
                    color: root.css(root.mixc([8, 9, 14], [40, 36, 40], root.light * 0.5)) }
                Rectangle { x: -8; y: -34; width: 30; height: 30; radius: 15
                    color: root.css(root.mixc([8, 9, 14], [40, 36, 40], root.light * 0.5)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 2; duration: 2600; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -2; duration: 2600; easing.type: Easing.InOutSine }
                }
            }

            // ---- scenario B: the reading chair ---------------------------
            Item {
                readonly property bool here: root.scenario === 1
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }

                // Armchair with a knitted throw.
                Item {
                    x: root.width * 0.16; y: root.height * 0.82
                    Rectangle { x: -50; y: -66; width: 116; height: 74; radius: 16
                        color: root.css(root.mixc([28, 24, 34], [122, 96, 92], root.light * 0.6)) }
                    Rectangle { x: -44; y: -54; width: 40; height: 56; radius: 12
                        color: root.css(root.mixc([34, 28, 40], [142, 112, 106], root.light * 0.6)) }
                    Rectangle { x: 26; y: -54; width: 40; height: 56; radius: 12
                        color: root.css(root.mixc([34, 28, 40], [142, 112, 106], root.light * 0.6)) }
                    Rectangle { x: -36; y: -60; width: 76; height: 24; radius: 8
                        color: root.css(root.mixc([46, 40, 58], [176, 138, 120], root.light * 0.7)) }
                    Rectangle { x: -50; y: -8; width: 116; height: 12; radius: 4
                        color: root.css(root.mixc([22, 20, 28], [96, 78, 74], root.light * 0.6)) }
                    // Throw draped over one arm.
                    Rectangle { x: 40; y: -70; width: 30; height: 46; radius: 8; rotation: 8
                        color: root.css(root.mixc([44, 30, 40], [188, 124, 118], root.light * 0.7)) }
                }

                // The reader — book open, feet up, breathing softly.
                Item {
                    x: root.width * 0.16; y: root.height * 0.82
                    Rectangle { x: -10; y: -58; width: 44; height: 34; radius: 12
                        color: root.css(root.mixc([18, 20, 32], [70, 62, 78], root.light * 0.6)) }
                    Rectangle { x: 4; y: -76; width: 26; height: 26; radius: 13
                        color: root.css(root.mixc([18, 20, 32], [70, 62, 78], root.light * 0.6)) }
                    Rectangle { x: 26; y: -52; width: 30; height: 6; radius: 3; rotation: -14
                        color: root.css(root.mixc([54, 46, 40], [188, 176, 154], root.light * 0.8)) }
                    Rectangle { x: 24; y: -60; width: 30; height: 6; radius: 3; rotation: 12
                        color: root.css(root.mixc([54, 46, 40], [188, 176, 154], root.light * 0.8)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 1; duration: 3400; easing.type: Easing.InOutSine }
                        NumberAnimation { to: 0; duration: 3400; easing.type: Easing.InOutSine }
                    }
                }

                // Floor lamp with a warm pool of light.
                Item {
                    x: root.width * 0.07; y: root.height * 0.84
                    Rectangle { x: 0; y: -120; width: 5; height: 120
                        color: root.css(root.mixc([30, 28, 30], [116, 108, 100], root.light * 0.6)) }
                    Rectangle { x: -14; y: -4; width: 34; height: 8; radius: 4
                        color: root.css(root.mixc([30, 28, 30], [116, 108, 100], root.light * 0.6)) }
                    Rectangle { x: -18; y: -150; width: 42; height: 32; radius: 6
                        color: "#ffd88a"
                        opacity: 0.55 + (1 - root.light) * 0.4 }
                    Rectangle { x: -44; y: -160; width: 94; height: 90; radius: 45
                        color: "#ffb545"; opacity: 0.10 }
                    // Light pool on the floor.
                    Rectangle { x: -60; y: -6; width: 150; height: 26; radius: 13
                        color: "#ffd88a"; opacity: 0.14 }
                }

                // Mug on a side table, steam curling.
                Item {
                    x: root.width * 0.34; y: root.height * 0.84
                    Rectangle { x: -22; y: -34; width: 52; height: 6; radius: 3
                        color: root.css(root.mixc([32, 28, 26], [124, 104, 86], root.light * 0.6)) }
                    Rectangle { x: -4; y: -34; width: 6; height: 34
                        color: root.css(root.mixc([26, 24, 24], [100, 88, 78], root.light * 0.6)) }
                    Rectangle { x: -14; y: -48; width: 20; height: 15; radius: 3
                        color: root.css(root.mixc([50, 40, 44], [196, 138, 124], root.light * 0.8)) }
                    Repeater {
                        model: root.reduceMotion ? 0 : 2
                        delegate: Rectangle {
                            required property int index
                            x: -6 + index * 6; y: -54; width: 4; height: 5; radius: 2
                            color: "#ffffff"; opacity: 0
                            SequentialAnimation on y {
                                loops: Animation.Infinite
                                PauseAnimation { duration: index * 1100 }
                                NumberAnimation { to: -92; duration: 2600
                                    easing.type: Easing.OutQuad }
                                ScriptAction { script: y = -54 }
                            }
                            SequentialAnimation on opacity {
                                loops: Animation.Infinite
                                PauseAnimation { duration: index * 1100 }
                                NumberAnimation { to: 0.35; duration: 900 }
                                NumberAnimation { to: 0; duration: 1700 }
                            }
                        }
                    }
                }

                // The cat, curled on the rug — breathing, ear twitching.
                Item {
                    x: root.width * 0.62; y: root.height * 0.92
                    Rectangle { x: -30; y: -14; width: 64; height: 16; radius: 8
                        color: root.css(root.mixc([24, 22, 26], [92, 84, 80], root.light * 0.6)) }
                    Rectangle { x: -34; y: -18; width: 72; height: 22; radius: 11
                        color: root.css(root.mixc([16, 15, 20], [64, 58, 60], root.light * 0.6)) }
                    Rectangle { x: 20; y: -30; width: 22; height: 20; radius: 10
                        color: root.css(root.mixc([16, 15, 20], [64, 58, 60], root.light * 0.6)) }
                    Rectangle { x: 24; y: -42; width: 7; height: 8; radius: 2; rotation: -16
                        color: root.css(root.mixc([16, 15, 20], [64, 58, 60], root.light * 0.6)) }
                    Rectangle { x: 33; y: -42; width: 7; height: 8; radius: 2; rotation: 14
                        color: root.css(root.mixc([16, 15, 20], [64, 58, 60], root.light * 0.6)) }
                    SequentialAnimation on scale {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 1.05; duration: 3000
                                           easing.type: Easing.InOutSine }
                        NumberAnimation { to: 1; duration: 3000
                                           easing.type: Easing.InOutSine }
                    }
                }
            }

            // ---- scenario C: the kid at the glass ------------------------
            Item {
                readonly property bool here: root.scenario === 2
                opacity: here ? 1 : 0
                visible: opacity > 0.02
                Behavior on opacity { NumberAnimation { duration: 1100
                    easing.type: Easing.InOutQuad } }

                // Child standing on tiptoes, palm on the pane.
                Item {
                    x: root.width * 0.40; y: root.height * 0.66
                    Rectangle { x: 0; y: -46; width: 20; height: 48; radius: 7
                        color: root.css(root.mixc([46, 34, 30], [196, 148, 96], root.light * 0.7)) }
                    Rectangle { x: 2; y: -64; width: 17; height: 17; radius: 8.5
                        color: root.css(root.mixc([46, 34, 30], [196, 148, 96], root.light * 0.7)) }
                    Rectangle { x: 14; y: -60; width: 5; height: 26; radius: 2.5; rotation: -34
                        color: root.css(root.mixc([46, 34, 30], [196, 148, 96], root.light * 0.7)) }
                    Rectangle { x: 2; y: 0; width: 6; height: 12; radius: 3
                        color: root.css(root.mixc([30, 24, 24], [116, 92, 80], root.light * 0.7)) }
                    Rectangle { x: 11; y: 0; width: 6; height: 12; radius: 3
                        color: root.css(root.mixc([30, 24, 24], [116, 92, 80], root.light * 0.7)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: -6; duration: 1900
                                           easing.type: Easing.InOutSine }
                        NumberAnimation { to: 0; duration: 1900
                                           easing.type: Easing.InOutSine }
                    }
                }
                // A grown-up's hand on the child's shoulder.
                Item {
                    x: root.width * 0.36; y: root.height * 0.66
                    Rectangle { x: 0; y: -62; width: 22; height: 64; radius: 8
                        color: root.css(root.mixc([20, 22, 34], [82, 74, 88], root.light * 0.6)) }
                    Rectangle { x: 3; y: -80; width: 18; height: 18; radius: 9
                        color: root.css(root.mixc([20, 22, 34], [82, 74, 88], root.light * 0.6)) }
                    Rectangle { x: 20; y: -58; width: 24; height: 7; radius: 3.5; rotation: -18
                        color: root.css(root.mixc([34, 28, 28], [146, 118, 104], root.light * 0.7)) }
                }
                // Condensation handprints clearing on the pane — they fade
                // back in as the glass mists over again.
                Repeater {
                    model: 3
                    delegate: Rectangle {
                        required property int index
                        x: win.x + 24 + index * (win.width * 0.26)
                        y: win.y + win.height * (0.30 + (index % 2) * 0.24)
                        width: 26; height: 30; radius: 10
                        color: root.css([216, 232, 246], 0.55)
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 2400 }
                            NumberAnimation { to: 0.08; duration: 4200
                                easing.type: Easing.InOutQuad }
                            NumberAnimation { to: 0.55; duration: 5200 }
                        }
                    }
                }
            }

            // Lightning: a real irregular flicker, only while it storms.
            Timer {
                id: lightning
                interval: 4200 + Math.random() * 7000
                running: root.visible && root.stormy && !root.reduceMotion
                repeat: true
                onTriggered: flashSeq.restart()
            }
            SequentialAnimation { id: flashSeq
                NumberAnimation { target: flashRect; property: "opacity"
                                  to: 0.92; duration: 80 }
                NumberAnimation { target: flashRect; property: "opacity"
                                  to: 0.10; duration: 130 }
                NumberAnimation { target: flashRect; property: "opacity"
                                  to: 0.65; duration: 100 }
                NumberAnimation { target: flashRect; property: "opacity"
                                  to: 0; duration: 420 }
            }
        }
    }

    // ---- extra scenarios (each weather gets several little stories) ------
    // ================= SCENE: beach scenario B — shore fishing ============
    Component {
        id: cBeachB
        Item {
            anchors.fill: parent

            Rectangle {   // sea
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.52; height: root.height * 0.30
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([12, 30, 60], [52, 124, 178], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([8, 18, 40], [28, 88, 142], root.light)) }
                }
                Repeater {
                    model: 2
                    delegate: Rectangle {
                        required property int index
                        x: -50
                        y: parent.height - 14 - index * 26
                        width: parent.width + 100; height: 4; radius: 2
                        opacity: 0.32; color: "#e8f4ff"
                        SequentialAnimation on x {
                            loops: Animation.Infinite
                            running: !root.reduceMotion
                            NumberAnimation { to: -14; duration: 3600 + index * 700
                                               easing.type: Easing.InOutSine }
                            NumberAnimation { to: -50; duration: 3600 + index * 700
                                               easing.type: Easing.InOutSine }
                        }
                    }
                }
            }
            Rectangle {   // wet sand strip, then dry sand
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.80; height: root.height * 0.05
                color: root.css(root.mixc([34, 32, 36], [166, 146, 116], root.light), 0.9)
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.17
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([44, 40, 42], [208, 184, 146], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([30, 28, 32], [182, 158, 122], root.light)) }
                }
            }

            // The angler — rod out over the water, line to a patient bobber.
            Item {
                x: root.width * 0.30; y: root.height * 0.81
                Rectangle { x: 0; y: -44; width: 16; height: 30; radius: 5
                    color: root.css(root.mixc([14, 18, 32], [58, 52, 60], root.light)) }
                Rectangle { x: 2; y: -57; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([14, 18, 32], [58, 52, 60], root.light)) }
                Rectangle { x: -6; y: -16; width: 6; height: 17; radius: 3
                    color: root.css(root.mixc([12, 15, 26], [48, 44, 56], root.light)) }
                Rectangle { x: 9; y: -16; width: 6; height: 17; radius: 3
                    color: root.css(root.mixc([12, 15, 26], [48, 44, 56], root.light)) }
                Rectangle { x: 12; y: -50; width: 5; height: 20; radius: 2.5; rotation: -30
                    color: root.css(root.mixc([16, 20, 34], [60, 54, 62], root.light)) }
                Rectangle { x: 22; y: -84; width: 46; height: 3; radius: 1.5; rotation: -34
                    color: root.css(root.mixc([40, 34, 30], [120, 98, 74], root.light)) }
                // Line from the tip down to the water.
                Rectangle { x: 60; y: -64; width: 1.4; height: 64
                    opacity: 0.55; color: "#dfe8f4" }
            }
            Item {   // bobber — dips when something nibbles
                x: root.width * 0.30 + 60; y: root.height * 0.81
                Rectangle { x: -4; y: -6; width: 9; height: 9; radius: 4.5; color: "#e05252" }
                Rectangle { x: -4; y: -1; width: 9; height: 4; radius: 2; color: "#f2f4f8" }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.81 + 3; duration: 1700
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * 0.81 - 1; duration: 900
                                       easing.type: Easing.InOutSine }
                    PauseAnimation { duration: 2200 }
                    NumberAnimation { to: root.height * 0.81 + 7; duration: 260
                                       easing.type: Easing.InQuad }
                    NumberAnimation { to: root.height * 0.81; duration: 500
                                       easing.type: Easing.OutBack }
                }
            }

            // Companion on the cooler, and a gull supervising from a post.
            Item {
                x: root.width * 0.42; y: root.height * 0.86
                Rectangle { x: -14; y: -6; width: 34; height: 22; radius: 4
                    color: root.css(root.mixc([50, 46, 44], [190, 170, 140], root.light)) }
                Rectangle { x: -4; y: -30; width: 16; height: 26; radius: 6
                    color: root.css(root.mixc([16, 22, 36], [72, 64, 78], root.light)) }
                Rectangle { x: -2; y: -43; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([16, 22, 36], [72, 64, 78], root.light)) }
            }
            Item {
                x: root.width * 0.66; y: root.height * 0.80
                Rectangle { x: 0; y: -46; width: 8; height: 46
                    color: root.css(root.mixc([34, 30, 30], [110, 94, 76], root.light)) }
                Rectangle { x: -8; y: -54; width: 26; height: 9; radius: 4
                    color: root.css(root.mixc([34, 30, 30], [110, 94, 76], root.light)) }
                Rectangle { x: -1; y: -66; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([60, 64, 74], [198, 202, 210], root.light)) }
                Rectangle { x: 9; y: -62; width: 6; height: 3; radius: 1.5
                    color: "#e8a13c" }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 3; duration: 2400; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -3; duration: 2400; easing.type: Easing.InOutSine }
                }
            }

            // Two swimmers further out.
            Repeater {
                model: 2
                delegate: Item {
                    required property int index
                    x: root.width * (0.58 + index * 0.14); y: root.height * 0.62
                    Rectangle { width: 14; height: 14; radius: 7
                        color: root.css(root.mixc([22, 26, 42], [66, 54, 48], root.light)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.height * 0.62 + 5
                                          duration: 1500 + index * 400
                                          easing.type: Easing.InOutSine }
                        NumberAnimation { to: root.height * 0.62 - 2
                                          duration: 1500 + index * 400
                                          easing.type: Easing.InOutSine }
                    }
                }
            }
        }
    }

    // ================= SCENE: beach scenario C — volleyball ===============
    Component {
        id: cBeachC
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.54; height: root.height * 0.28
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([14, 34, 66], [58, 132, 186], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([8, 20, 42], [32, 96, 150], root.light)) }
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.20
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([46, 42, 44], [214, 190, 152], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([30, 28, 32], [188, 164, 126], root.light)) }
                }
            }

            // Net.
            Item {
                x: root.width * 0.50 - 70; y: root.groundY - 4
                Rectangle { x: 0; y: -92; width: 6; height: 92
                    color: root.css(root.mixc([30, 28, 30], [110, 100, 92], root.light)) }
                Rectangle { x: 128; y: -92; width: 6; height: 92
                    color: root.css(root.mixc([30, 28, 30], [110, 100, 92], root.light)) }
                Rectangle { x: 6; y: -92; width: 122; height: 46
                    color: root.css([236, 240, 248], 0.25) }
                Rectangle { x: 6; y: -94; width: 122; height: 5; radius: 2
                    color: root.css(root.mixc([50, 50, 58], [226, 228, 234], root.light)) }
            }

            // The ball — a real arc over the net, both sides.
            Item {
                id: volleyBall
                x: root.width * 0.34; y: root.height * 0.42
                Rectangle { width: 15; height: 15; radius: 7.5
                    color: root.css(root.mixc([120, 90, 40], [250, 244, 230], root.light)) }
                Rectangle { x: 2; y: 6; width: 11; height: 3; radius: 1.5
                    color: root.css(root.mixc([90, 60, 30], [220, 140, 90], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width * 0.68; duration: 2300
                                       easing.type: Easing.Linear }
                    NumberAnimation { to: root.width * 0.34; duration: 2300
                                       easing.type: Easing.Linear }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.30; duration: 1150
                                       easing.type: Easing.OutQuad }
                    NumberAnimation { to: root.height * 0.42; duration: 1150
                                       easing.type: Easing.InQuad }
                    NumberAnimation { to: root.height * 0.30; duration: 1150
                                       easing.type: Easing.OutQuad }
                    NumberAnimation { to: root.height * 0.42; duration: 1150
                                       easing.type: Easing.InQuad }
                }
            }

            // Two players reaching for it, one watcher with a towel.
            Item {
                x: root.width * 0.32; y: root.groundY + 2
                Rectangle { x: 0; y: -34; width: 16; height: 34; radius: 5
                    color: root.css(root.mixc([16, 20, 34], [62, 56, 70], root.light)) }
                Rectangle { x: 2; y: -47; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([16, 20, 34], [62, 56, 70], root.light)) }
                Rectangle { x: 12; y: -60; width: 5; height: 22; radius: 2.5; rotation: -38
                    color: root.css(root.mixc([16, 20, 34], [62, 56, 70], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -6; duration: 1100; easing.type: Easing.InOutSine }
                    NumberAnimation { to: 4; duration: 1100; easing.type: Easing.InOutSine }
                }
            }
            Item {
                x: root.width * 0.70; y: root.groundY + 2
                Rectangle { x: 0; y: -34; width: 16; height: 34; radius: 5
                    color: root.css(root.mixc([18, 24, 40], [74, 62, 66], root.light)) }
                Rectangle { x: 2; y: -47; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([18, 24, 40], [74, 62, 66], root.light)) }
                Rectangle { x: -8; y: -58; width: 5; height: 22; radius: 2.5; rotation: 34
                    color: root.css(root.mixc([18, 24, 40], [74, 62, 66], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 6; duration: 1100; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -4; duration: 1100; easing.type: Easing.InOutSine }
                }
            }
            Item {
                x: root.width * 0.14; y: root.groundY + 6
                Rectangle { x: 0; y: -26; width: 15; height: 28; radius: 6
                    color: root.css(root.mixc([14, 18, 32], [58, 52, 62], root.light)) }
                Rectangle { x: 1; y: -39; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([14, 18, 32], [58, 52, 62], root.light)) }
                Rectangle { x: -18; y: -30; width: 34; height: 8; radius: 4; rotation: 12
                    color: root.css(root.mixc([90, 60, 70], [226, 160, 150], root.light)) }
            }

            // Beach ball lazing on the sand.
            Rectangle {
                x: root.width * 0.80; y: root.groundY + root.height * 0.06
                width: 22; height: 22; radius: 11
                color: root.css(root.mixc([100, 80, 60], [250, 236, 214], root.light))
                Rectangle { x: 0; y: 8; width: 22; height: 6
                    color: root.css(root.mixc([80, 50, 40], [230, 120, 96], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 24; duration: 3200; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -18; duration: 3200; easing.type: Easing.InOutSine }
                }
            }
        }
    }

    // ================= SCENE: hill scenario B — tent camp =================
    Component {
        id: cHillB
        Item {
            anchors.fill: parent

            Rectangle {   // the hill dome
                x: -root.width * 0.2; y: root.groundY - root.height * 0.10
                width: root.width * 1.4; height: root.height * 0.6
                radius: width / 2
                color: root.css(root.mixc([10, 14, 26], [44, 62, 52], root.light))
            }

            // Tent with a warm glow inside.
            Item {
                x: root.width * 0.56; y: root.groundY + 2
                Rectangle { x: 0; y: -74; width: 96; height: 74
                    color: "transparent"
                    Rectangle { x: 4; y: 4; width: 88; height: 66
                        rotation: 0; color: root.css(root.mixc([26, 34, 40], [150, 130, 96], root.light)) }
                }
                // Triangular front made of two leaning slabs.
                Rectangle { x: 8; y: -72; width: 44; height: 72; rotation: 24
                    color: root.css(root.mixc([30, 40, 46], [170, 148, 106], root.light)) }
                Rectangle { x: 46; y: -72; width: 44; height: 72; rotation: -24
                    color: root.css(root.mixc([24, 32, 38], [146, 126, 90], root.light)) }
                Rectangle { x: 38; y: -40; width: 22; height: 40
                    color: root.css(root.mixc([70, 50, 30], [255, 206, 130], 0.85)) }
                // Guy lines.
                Rectangle { x: -16; y: -66; width: 26; height: 1.6; rotation: -34
                    opacity: 0.5; color: "#c8d2e4" }
                Rectangle { x: 86; y: -66; width: 26; height: 1.6; rotation: 34
                    opacity: 0.5; color: "#c8d2e4" }
            }

            // Lantern hung on a stick, swaying.
            Item {
                x: root.width * 0.46; y: root.groundY
                Rectangle { x: 0; y: -78; width: 5; height: 78
                    color: root.css(root.mixc([26, 22, 22], [96, 82, 66], root.light)) }
                Rectangle { x: 4; y: -78; width: 24; height: 4; rotation: 14
                    color: root.css(root.mixc([26, 22, 22], [96, 82, 66], root.light)) }
                Item {
                    id: lanternSwing
                    x: 24; y: -74
                    Rectangle { x: -6; y: 0; width: 13; height: 16; radius: 3
                        color: "#ffdd94"; opacity: 0.95 }
                    Rectangle { x: -8; y: -14; width: 30; height: 30; radius: 15
                        color: "#ffb545"; opacity: 0.14 }
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 9; duration: 1900; easing.type: Easing.InOutSine }
                        NumberAnimation { to: -9; duration: 1900; easing.type: Easing.InOutSine }
                    }
                }
            }

            // Camper zipped into the tent, only the head showing.
            Item {
                x: root.width * 0.56 + 34; y: root.groundY - 16
                Rectangle { x: -18; y: 0; width: 44; height: 14; radius: 7
                    color: root.css(root.mixc([40, 30, 44], [130, 96, 92], root.light)) }
                Rectangle { x: -4; y: -10; width: 14; height: 14; radius: 7
                    color: root.css(root.mixc([50, 38, 40], [166, 130, 110], root.light)) }
            }

            // Camp stove kettle + a stack of logs.
            Item {
                x: root.width * 0.30; y: root.groundY + 2
                Rectangle { x: 0; y: -8; width: 26; height: 9; radius: 3
                    color: root.css(root.mixc([40, 42, 50], [140, 142, 150], root.light)) }
                Rectangle { x: 6; y: -18; width: 14; height: 11; radius: 3
                    color: root.css(root.mixc([46, 48, 56], [156, 158, 166], root.light)) }
                Rectangle { x: 40; y: -14; width: 34; height: 7; radius: 3
                    color: root.css(root.mixc([34, 26, 22], [120, 92, 66], root.light)) }
                Rectangle { x: 44; y: -7; width: 34; height: 7; radius: 3; rotation: 6
                    color: root.css(root.mixc([30, 24, 20], [108, 84, 60], root.light)) }
                // Steam from the kettle.
                Repeater {
                    model: root.reduceMotion ? 0 : 2
                    delegate: Rectangle {
                        required property int index
                        x: 10 + index * 5; y: -22; width: 5; height: 5; radius: 2.5
                        color: "#ffffff"; opacity: 0
                        SequentialAnimation on y {
                            loops: Animation.Infinite
                            NumberAnimation { to: -58; duration: 2400 + index * 600
                                easing.type: Easing.OutQuad }
                            ScriptAction { script: y = -22 }
                        }
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 900 }
                            NumberAnimation { to: 0.4; duration: 800 }
                            NumberAnimation { to: 0; duration: 1600 }
                        }
                    }
                }
            }
        }
    }

    // ================= SCENE: hill scenario C — observatory ===============
    Component {
        id: cHillC
        Item {
            anchors.fill: parent

            Rectangle {
                x: -root.width * 0.2; y: root.groundY - root.height * 0.12
                width: root.width * 1.4; height: root.height * 0.6
                radius: width / 2
                color: root.css(root.mixc([9, 12, 24], [40, 56, 48], root.light))
            }

            // The dome: drum, sliding slit, and a scope peering out.
            Item {
                x: root.width * 0.58; y: root.groundY - 4
                Rectangle { x: -54; y: -70; width: 108; height: 72
                    color: root.css(root.mixc([34, 38, 50], [168, 172, 184], root.light)) }
                Rectangle { x: -54; y: -76; width: 108; height: 10; radius: 5
                    color: root.css(root.mixc([28, 32, 44], [140, 146, 158], root.light)) }
                Rectangle { x: -50; y: -118; width: 100; height: 46; radius: 50
                    color: root.css(root.mixc([40, 46, 60], [186, 192, 204], root.light)) }
                Rectangle { x: -12; y: -120; width: 26; height: 48; radius: 4
                    color: root.css(root.mixc([14, 16, 26], [70, 74, 88], root.light)) }
                Rectangle { id: scopeTube; x: -7; y: -132; width: 16; height: 58; radius: 8
                    rotation: -22
                    color: root.css(root.mixc([22, 26, 38], [110, 116, 130], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -34; duration: 5200; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -16; duration: 5200; easing.type: Easing.InOutSine }
                }
                // Door + warm entry light.
                Rectangle { x: -14; y: -34; width: 26; height: 34; radius: 4
                    color: root.css(root.mixc([26, 30, 42], [96, 100, 114], root.light)) }
                Rectangle { x: -8; y: -26; width: 14; height: 18; radius: 3
                    color: "#ffd88a"; opacity: 0.3 + (1 - root.light) * 0.6 }
            }

            // Path of stepping lights up to the dome.
            Repeater {
                model: 5
                delegate: Rectangle {
                    required property int index
                    x: root.width * (0.34 + index * 0.05)
                    y: root.groundY + root.height * (0.05 + index * 0.012)
                    width: 7; height: 7; radius: 3.5
                    color: "#ffd88a"
                    opacity: (1 - root.light) * (0.35 + index * 0.1)
                }
            }

            // Stargazer climbing the path with a flask.
            Item {
                id: domeWalker
                x: -70; y: root.groundY + root.height * 0.07
                Rectangle { x: 0; y: -30; width: 15; height: 32; radius: 5
                    color: root.css(root.mixc([14, 18, 32], [52, 48, 60], root.light)) }
                Rectangle { x: 2; y: -43; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([14, 18, 32], [52, 48, 60], root.light)) }
                Rectangle { x: 14; y: -34; width: 9; height: 12; radius: 2
                    color: root.css(root.mixc([60, 70, 90], [180, 196, 220], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width * 0.50; duration: 26000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: domeWalker.x = -70 }
                }
            }
        }
    }

    // ================= SCENE: park scenario B — walkies ===================
    Component {
        id: cParkB
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.24
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([16, 26, 24], [92, 138, 78], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([12, 18, 20], [70, 112, 62], root.light)) }
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                y: root.groundY + root.height * 0.07; height: root.height * 0.05
                opacity: 0.55
                color: root.css(root.mixc([28, 30, 34], [176, 164, 142], root.light))
            }

            // Two benches under a big tree.
            Item {
                x: root.width * 0.14; y: root.groundY + 4
                Rectangle { x: 18; y: -118; width: 16; height: 120; radius: 4
                    color: root.css(root.mixc([20, 16, 16], [86, 64, 44], root.light)) }
                Rectangle { x: -30; y: -196; width: 90; height: 66; radius: 33
                    color: root.css(root.mixc([14, 28, 22], [64, 122, 62], root.light)) }
                Rectangle { x: 24; y: -226; width: 76; height: 60; radius: 30
                    color: root.css(root.mixc([17, 33, 26], [78, 138, 70], root.light)) }
            }
            Item {
                x: root.width * 0.74; y: root.groundY + 6
                Rectangle { x: 0; y: -22; width: 74; height: 8; radius: 3
                    color: root.css(root.mixc([30, 26, 24], [122, 100, 78], root.light)) }
                Rectangle { x: 0; y: -34; width: 74; height: 12; radius: 4
                    color: root.css(root.mixc([30, 26, 24], [122, 100, 78], root.light)) }
                Rectangle { x: 6; y: -22; width: 5; height: 22
                    color: root.css(root.mixc([24, 22, 22], [90, 76, 62], root.light)) }
                Rectangle { x: 62; y: -22; width: 5; height: 22
                    color: root.css(root.mixc([24, 22, 22], [90, 76, 62], root.light)) }
            }

            // Dog walker: person crossing, trotting dog on a lead.
            Item {
                id: dogWalkPair
                x: -100; y: root.groundY + root.height * 0.06
                Item {   // person
                    Rectangle { x: 0; y: -32; width: 15; height: 34; radius: 5
                        color: root.css(root.mixc([16, 22, 36], [66, 58, 72], root.light)) }
                    Rectangle { x: 2; y: -45; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([16, 22, 36], [66, 58, 72], root.light)) }
                    Rectangle { id: dogLegA; x: 2; y: 0; width: 5; height: 17; radius: 2.5
                        color: root.css(root.mixc([12, 15, 26], [48, 44, 56], root.light)) }
                    Rectangle { id: dogLegB; x: 9; y: 0; width: 5; height: 17; radius: 2.5
                        color: root.css(root.mixc([12, 15, 26], [48, 44, 56], root.light)) }
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 4; duration: 400; easing.type: Easing.InOutQuad }
                        NumberAnimation { to: -4; duration: 400; easing.type: Easing.InOutQuad }
                    }
                }
                Rectangle { x: 46; y: -26; width: 42; height: 1.4; rotation: 8
                    opacity: 0.6; color: "#cdd6e6" }
                Item {   // dog — trotting, tail up
                    x: 84; y: -16
                    Rectangle { x: 0; y: -10; width: 26; height: 12; radius: 5
                        color: root.css(root.mixc([44, 34, 26], [166, 128, 84], root.light)) }
                    Rectangle { x: 22; y: -20; width: 11; height: 11; radius: 4
                        color: root.css(root.mixc([44, 34, 26], [166, 128, 84], root.light)) }
                    Rectangle { x: 32; y: -14; width: 8; height: 4; radius: 2
                        color: root.css(root.mixc([44, 34, 26], [166, 128, 84], root.light)) }
                    Rectangle { x: -6; y: -22; width: 4; height: 14; radius: 2; rotation: -30
                        color: root.css(root.mixc([44, 34, 26], [166, 128, 84], root.light)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: -21; duration: 320
                                           easing.type: Easing.OutQuad }
                        NumberAnimation { to: -16; duration: 320
                                           easing.type: Easing.InQuad }
                    }
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width + 120; duration: 30000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: dogWalkPair.x = -100 }
                }
            }

            // Jogger coming the other way, headphones and all.
            Item {
                id: jogger
                x: root.width + 80; y: root.groundY + root.height * 0.09
                Rectangle { x: 0; y: -34; width: 14; height: 34; radius: 5
                    color: root.css(root.mixc([30, 20, 40], [206, 108, 128], root.light)) }
                Rectangle { x: 2; y: -47; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([30, 20, 40], [206, 108, 128], root.light)) }
                Rectangle { x: 1; y: -49; width: 14; height: 4; radius: 2
                    color: root.css(root.mixc([40, 44, 60], [130, 140, 170], root.light)) }
                Rectangle { id: jogA; x: 1; y: 0; width: 5; height: 17; radius: 2.5; rotation: 18
                    color: root.css(root.mixc([20, 18, 32], [70, 60, 78], root.light)) }
                Rectangle { id: jogB; x: 9; y: 0; width: 5; height: 17; radius: 2.5; rotation: -18
                    color: root.css(root.mixc([20, 18, 32], [70, 60, 78], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -7; duration: 300; easing.type: Easing.InOutSine }
                    NumberAnimation { to: 7; duration: 300; easing.type: Easing.InOutSine }
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -120; duration: 21000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: jogger.x = root.width + 80 }
                }
            }
        }
    }

    // ================= SCENE: park scenario C — the pond ==================
    Component {
        id: cParkC
        Item {
            anchors.fill: parent

            Rectangle {   // grass with a dip for the water
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([16, 26, 24], [92, 138, 78], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([12, 18, 20], [70, 112, 62], root.light)) }
                }
            }
            Rectangle {   // pond
                x: root.width * 0.22; y: root.height * 0.66
                width: root.width * 0.56; height: root.height * 0.20
                radius: height / 2
                gradient: Gradient {
                    GradientStop { position: 0.0
                        color: root.css(root.mixc([16, 30, 44], [96, 152, 186], root.light)) }
                    GradientStop { position: 1.0
                        color: root.css(root.mixc([10, 22, 36], [66, 120, 158], root.light)) }
                }
                // Ripple rings.
                Repeater {
                    model: root.reduceMotion ? 0 : 3
                    delegate: Rectangle {
                        required property int index
                        x: 40 + index * 90; y: 22 + (index % 2) * 26
                        width: 30; height: 10; radius: 5
                        color: "transparent"; border.width: 1.6
                        border.color: root.css([230, 240, 250], 0.5)
                        opacity: 0
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 1300 }
                            NumberAnimation { to: 0.7; duration: 700 }
                            NumberAnimation { to: 0; duration: 1500 }
                        }
                        SequentialAnimation on width {
                            loops: Animation.Infinite
                            PauseAnimation { duration: index * 1300 }
                            NumberAnimation { to: 74; duration: 2200
                                easing.type: Easing.OutQuad }
                            ScriptAction { script: width = 30 }
                        }
                    }
                }
            }

            // Duck family paddling across in a line.
            Repeater {
                model: 4
                delegate: Item {
                    required property int index
                    id: ducky
                    x: -70 - index * 46; y: root.height * (0.70 + (index % 2) * 0.05)
                    Rectangle { width: 20; height: 10; radius: 5
                        color: root.css(root.mixc([40, 40, 44], [222, 214, 196], root.light)) }
                    Rectangle { x: 15; y: -9; width: 9; height: 9; radius: 4
                        color: root.css(root.mixc([36, 36, 40], [210, 202, 184], root.light)) }
                    Rectangle { x: 22; y: -6; width: 6; height: 3; radius: 1.5
                        color: "#e8a13c" }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.height * 0.70 + (index % 2) * 0.05 + 3
                                          duration: 1400 + index * 200
                                          easing.type: Easing.InOutSine }
                        NumberAnimation { to: root.height * 0.70 + (index % 2) * 0.05 - 2
                                          duration: 1400 + index * 200
                                          easing.type: Easing.InOutSine }
                    }
                    SequentialAnimation on x {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.width + 120
                                          duration: 42000 + index * 1500
                                          easing.type: Easing.Linear }
                        ScriptAction { script: ducky.x = -70 - index * 46 }
                    }
                }
            }

            // Reeds at the water's edge, leaning with the wind.
            Repeater {
                model: 7
                delegate: Rectangle {
                    required property int index
                    x: root.width * 0.24 + index * 16
                    y: root.height * 0.66
                    width: 3.4; height: 34 + (index % 3) * 12; radius: 1.7
                    color: root.css(root.mixc([22, 34, 26], [104, 128, 74], root.light))
                    rotation: root.gustW * 8 * root.bearingSign + (index % 2 ? 3 : -3)
                    Behavior on rotation { NumberAnimation { duration: 1100
                        easing.type: Easing.InOutSine } }
                    Rectangle { x: -1.6; y: -8; width: 6.6; height: 10; radius: 3.3
                        color: root.css(root.mixc([40, 34, 24], [130, 104, 62], root.light)) }
                }
            }

            // Frog on a lily pad (it inflates its throat now and then).
            Item {
                x: root.width * 0.62; y: root.height * 0.76
                Rectangle { x: -14; y: 2; width: 34; height: 11; radius: 5.5
                    color: root.css(root.mixc([18, 34, 26], [86, 138, 82], root.light)) }
                Rectangle { x: -4; y: -8; width: 15; height: 11; radius: 5
                    color: root.css(root.mixc([22, 40, 30], [104, 156, 92], root.light)) }
                Rectangle { x: 8; y: -6; width: 5; height: 5; radius: 2.5
                    color: root.css(root.mixc([22, 40, 30], [104, 156, 92], root.light)) }
                SequentialAnimation on scale {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 3400 }
                    NumberAnimation { to: 1.18; duration: 500; easing.type: Easing.OutBack }
                    NumberAnimation { to: 1; duration: 500 }
                }
            }
        }
    }

    // ================= SCENE: square scenario B — market ==================
    Component {
        id: cSquareB
        Item {
            anchors.fill: parent

            Row {
                anchors.bottom: parent.bottom
                anchors.bottomMargin: root.height * 0.2
                spacing: 6
                Repeater {
                    model: 5
                    delegate: Rectangle {
                        required property int index
                        width: [104, 86, 128, 92, 112][index]
                        height: [168, 224, 190, 250, 156][index]
                        color: root.css(root.mixc([12, 15, 26], [96, 106, 128], root.light * 0.8))
                        Column {
                            anchors.centerIn: parent
                            spacing: 9
                            Repeater {
                                model: 5
                                delegate: Rectangle {
                                    required property int index
                                    width: 13; height: 10
                                    color: "#ffd88a"
                                    opacity: (1 - root.light)
                                             * ((index * 7) % 3 !== 0 ? 0.9 : 0.15)
                                }
                            }
                        }
                    }
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.2
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([24, 26, 32], [138, 142, 152], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([16, 18, 24], [104, 108, 118], root.light)) }
                }
            }

            // Three market stalls with striped awnings and produce crates.
            Repeater {
                model: 3
                delegate: Item {
                    required property int index
                    x: root.width * (0.14 + index * 0.28); y: root.groundY + 4
                    Rectangle { x: -44; y: -66; width: 8; height: 66
                        color: root.css(root.mixc([26, 24, 26], [98, 88, 78], root.light)) }
                    Rectangle { x: 60; y: -66; width: 8; height: 66
                        color: root.css(root.mixc([26, 24, 26], [98, 88, 78], root.light)) }
                    Rectangle { x: -52; y: -86; width: 128; height: 24; radius: 4
                        color: index % 2
                             ? root.css(root.mixc([60, 34, 40], [208, 96, 96], root.light))
                             : root.css(root.mixc([34, 46, 66], [96, 140, 206], root.light)) }
                    Repeater {   // awning stripes
                        model: 5
                        delegate: Rectangle {
                            required property int index2
                            x: -52 + 6 + index2 * 26; y: -86; width: 12; height: 24
                            color: index % 2
                                 ? root.css([240, 236, 232], 0.85)
                                 : root.css([238, 242, 248], 0.85)
                        }
                    }
                    Rectangle { x: -48; y: -26; width: 116; height: 26; radius: 3
                        color: root.css(root.mixc([30, 28, 30], [128, 116, 104], root.light)) }
                    Repeater {   // crates of goods
                        model: 3
                        delegate: Rectangle {
                            required property int index3
                            x: -40 + index3 * 36; y: -36; width: 30; height: 12; radius: 2
                            color: index3 === 0
                                 ? root.css(root.mixc([50, 40, 20], [226, 176, 74], root.light))
                                 : index3 === 1
                                 ? root.css(root.mixc([40, 24, 28], [214, 108, 96], root.light))
                                 : root.css(root.mixc([26, 44, 28], [128, 186, 96], root.light))
                        }
                    }
                    // Stall lamp for the early/late hours.
                    Rectangle { x: -4; y: -104; width: 8; height: 20; radius: 4
                        color: "#ffd88a"
                        opacity: 0.35 + (1 - root.light) * 0.6 }
                }
            }

            // Shoppers drifting between the stalls.
            Repeater {
                model: 2
                delegate: Item {
                    required property int index
                    id: shopper
                    x: index ? root.width + 70 : -70
                    y: root.groundY + root.height * (0.07 + index * 0.03)
                    Rectangle { x: 0; y: -32; width: 15; height: 34; radius: 5
                        color: root.css(root.mixc([16, 20, 34], [74, 64, 86], root.light)) }
                    Rectangle { x: 2; y: -45; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([16, 20, 34], [74, 64, 86], root.light)) }
                    Rectangle { x: 14; y: -30; width: 14; height: 16; radius: 3
                        color: root.css(root.mixc([44, 36, 30], [168, 142, 108], root.light)) }
                    SequentialAnimation on x {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation {
                            to: index ? -110 : root.width + 110
                            duration: 27000 + index * 5000
                            easing.type: Easing.Linear }
                        ScriptAction { script: shopper.x = index ? root.width + 70 : -70 }
                    }
                }
            }
        }
    }

    // ================= SCENE: square scenario C — night bistro ============
    Component {
        id: cSquareC
        Item {
            anchors.fill: parent

            Row {
                anchors.bottom: parent.bottom
                anchors.bottomMargin: root.height * 0.2
                spacing: 6
                Repeater {
                    model: 6
                    delegate: Rectangle {
                        required property int index
                        width: [96, 120, 84, 132, 90, 108][index]
                        height: [206, 164, 236, 182, 250, 174][index]
                        color: root.css(root.mixc([10, 13, 24], [88, 96, 114], root.light * 0.75))
                    }
                }
            }
            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.2
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([24, 26, 32], [132, 136, 148], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([16, 18, 24], [100, 104, 114], root.light)) }
                }
            }

            // String lights sagging across the square — the square's night face.
            Repeater {
                model: 2
                delegate: Item {
                    required property int index
                    x: 0; y: root.height * (0.30 + index * 0.12)
                    width: root.width; height: 60
                    Canvas {
                        anchors.fill: parent
                        onPaint: {
                            var ctx = getContext("2d")
                            ctx.clearRect(0, 0, width, height)
                            ctx.strokeStyle = "rgba(40,44,56,0.8)"
                            ctx.lineWidth = 1.6
                            ctx.beginPath()
                            ctx.moveTo(0, 6)
                            ctx.quadraticCurveTo(width / 2, 58, width, 6)
                            ctx.stroke()
                        }
                        Component.onCompleted: requestPaint()
                        onWidthChanged: requestPaint()
                    }
                    Repeater {
                        model: 11
                        delegate: Rectangle {
                            required property int index2
                            x: (index2 + 0.5) * (root.width / 11) - 4
                            y: 6 + Math.sin((index2 + 0.5) / 11 * Math.PI) * 46
                            width: 8; height: 8; radius: 4
                            color: index2 % 3 === 0 ? "#ffd88a"
                                 : index2 % 3 === 1 ? "#a8d8ff" : "#ffc0a8"
                            opacity: 0.45 + (1 - root.light) * 0.55
                        }
                    }
                }
            }

            // Bistro tables: two seated guests, one waiter striding over.
            Repeater {
                model: 2
                delegate: Item {
                    required property int index
                    x: root.width * (0.30 + index * 0.32); y: root.groundY + 6
                    Rectangle { x: -30; y: -30; width: 64; height: 6; radius: 3
                        color: root.css(root.mixc([30, 28, 30], [128, 118, 110], root.light)) }
                    Rectangle { x: -3; y: -30; width: 6; height: 30
                        color: root.css(root.mixc([24, 22, 26], [96, 90, 88], root.light)) }
                    Rectangle { x: -14; y: 0; width: 28; height: 5; radius: 2.5
                        color: root.css(root.mixc([24, 22, 26], [96, 90, 88], root.light)) }
                    Rectangle { x: -44; y: -64; width: 84; height: 6; radius: 3
                        color: root.css(root.mixc([50, 40, 44], [190, 168, 158], root.light)) }
                    Rectangle { x: -40; y: -62; width: 76; height: 34; radius: 3
                        color: index ? root.css(root.mixc([50, 34, 44], [196, 124, 132], root.light))
                                     : root.css(root.mixc([34, 44, 60], [124, 158, 206], root.light)) }
                    // Two guests.
                    Rectangle { x: -26; y: -52; width: 15; height: 24; radius: 6
                        color: root.css(root.mixc([14, 18, 30], [58, 52, 66], root.light)) }
                    Rectangle { x: -25; y: -64; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([14, 18, 30], [58, 52, 66], root.light)) }
                    Rectangle { x: 14; y: -52; width: 15; height: 24; radius: 6
                        color: root.css(root.mixc([18, 22, 36], [70, 60, 74], root.light)) }
                    Rectangle { x: 15; y: -64; width: 12; height: 12; radius: 6
                        color: root.css(root.mixc([18, 22, 36], [70, 60, 74], root.light)) }
                    // Candle on the table.
                    Rectangle { x: -2; y: -38; width: 5; height: 9; radius: 2
                        color: "#ffe6b8"; opacity: 0.9 }
                    Rectangle { x: -8; y: -46; width: 17; height: 17; radius: 8.5
                        color: "#ffb545"; opacity: 0.16 }
                }
            }
            Item {
                id: waiter
                x: -80; y: root.groundY + root.height * 0.05
                Rectangle { x: 0; y: -34; width: 15; height: 36; radius: 5
                    color: root.css(root.mixc([20, 22, 34], [46, 46, 58], root.light)) }
                Rectangle { x: 2; y: -47; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([20, 22, 34], [46, 46, 58], root.light)) }
                Rectangle { x: 10; y: -40; width: 30; height: 4; radius: 2
                    color: root.css(root.mixc([40, 36, 34], [164, 152, 142], root.light)) }
                Rectangle { x: 32; y: -50; width: 12; height: 10; radius: 2
                    color: root.css(root.mixc([50, 46, 44], [212, 206, 198], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width + 120; duration: 24000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: waiter.x = -80 }
                }
            }
        }
    }

    // ================= SCENE: fog scenario B — forest road ================
    Component {
        id: cFogB
        Item {
            anchors.fill: parent

            Rectangle {   // wet road
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.24
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([24, 26, 32], [124, 128, 138], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([16, 18, 24], [94, 98, 108], root.light)) }
                }
            }
            Rectangle {   // centre line
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.90; height: 5
                color: root.css(root.mixc([60, 58, 50], [226, 214, 160], root.light), 0.8)
            }

            // Pine wall — two depths of silhouettes in the murk.
            Repeater {
                model: 14
                delegate: Item {
                    required property int index
                    x: (index * 97) % Math.max(1, Math.floor(root.width))
                    y: root.height * (index % 2 ? 0.58 : 0.62)
                    opacity: index % 2 ? 0.55 : 0.85
                    Rectangle { x: 12; y: -16; width: 5; height: 42
                        color: root.css(root.mixc([14, 18, 22], [58, 64, 62], root.light)) }
                    Rectangle { x: 0; y: -64; width: 29; height: 26; rotation: 45
                        color: root.css(root.mixc([16, 26, 22], [62, 82, 70], root.light)) }
                    Rectangle { x: -4; y: -46; width: 37; height: 26; rotation: 45
                        color: root.css(root.mixc([14, 23, 20], [56, 74, 64], root.light)) }
                    Rectangle { x: -8; y: -28; width: 45; height: 26; rotation: 45
                        color: root.css(root.mixc([12, 20, 18], [50, 66, 58], root.light)) }
                }
            }

            // The car — headlights sweep the fog, then it is gone again.
            Item {
                id: fogCar
                x: root.width + 140; y: root.height * 0.86
                Rectangle { x: -46; y: -34; width: 96; height: 30; radius: 10
                    color: root.css(root.mixc([16, 18, 26], [66, 70, 84], root.light)) }
                Rectangle { x: -22; y: -50; width: 52; height: 22; radius: 8
                    color: root.css(root.mixc([20, 22, 32], [78, 82, 96], root.light)) }
                Rectangle { x: -18; y: -46; width: 22; height: 15; radius: 4
                    color: root.css(root.mixc([40, 46, 58], [168, 176, 190], root.light), 0.7) }
                Rectangle { x: -48; y: -20; width: 12; height: 8; radius: 3
                    color: "#fff2c8"; opacity: 0.95 }
                Rectangle { x: -44; y: -18; width: 150; height: 26; radius: 13
                    transformOrigin: Item.Left
                    opacity: (1 - root.light) * 0.4 + 0.25
                    gradient: Gradient {
                        GradientStop { position: 0; color: "#80fff2c8" }
                        GradientStop { position: 1; color: "#00fff2c8" }
                    }
                }
                Rectangle { x: -40; y: -3; width: 7; height: 7; radius: 3.5
                    color: "#ff6a6a"; opacity: 0.9 }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -160; duration: 9000
                                       easing.type: Easing.InQuad }
                    PauseAnimation { duration: 4600 }
                    ScriptAction { script: fogCar.x = root.width + 140 }
                }
            }

            // Mile post with a reflective eye.
            Item {
                x: root.width * 0.22; y: root.height * 0.84
                Rectangle { x: 0; y: -58; width: 7; height: 58
                    color: root.css(root.mixc([34, 34, 38], [130, 128, 128], root.light)) }
                Rectangle { x: -8; y: -74; width: 24; height: 20; radius: 3
                    color: root.css(root.mixc([40, 44, 52], [180, 186, 196], root.light)) }
                Rectangle { x: -2; y: -68; width: 6; height: 6; radius: 3
                    color: "#ff5f5f"; opacity: 0.7 + (1 - root.light) * 0.3 }
            }

            // Low fog band crawling over the road.
            Rectangle {
                x: -120; y: root.height * 0.74
                width: root.width * 0.8; height: root.height * 0.10
                radius: height / 2
                color: root.css(root.mixc([150, 160, 176], [236, 240, 246], root.light), 0.45)
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width * 0.5; duration: 30000
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: -120; duration: 30000
                                       easing.type: Easing.InOutSine }
                }
            }
        }
    }

    // ================= SCENE: fog scenario C — the harbour ================
    Component {
        id: cFogC
        Item {
            anchors.fill: parent

            Rectangle {   // flat, cold water
                anchors.left: parent.left; anchors.right: parent.right
                y: root.height * 0.60; height: parent.height * 0.40
                color: root.css(root.mixc([16, 22, 32], [124, 142, 156], root.light * 0.75))
            }
            Rectangle {   // quay
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.16
                color: root.css(root.mixc([22, 24, 30], [116, 118, 126], root.light))
            }

            // Gantry crane.
            Item {
                x: root.width * 0.10; y: root.height * 0.62
                Rectangle { x: 0; y: -210; width: 14; height: 210
                    color: root.css(root.mixc([40, 34, 24], [196, 158, 74], root.light)) }
                Rectangle { x: 150; y: -210; width: 14; height: 210
                    color: root.css(root.mixc([40, 34, 24], [196, 158, 74], root.light)) }
                Rectangle { x: -10; y: -224; width: 210; height: 16
                    color: root.css(root.mixc([44, 38, 26], [206, 168, 80], root.light)) }
                Rectangle { x: -60; y: -218; width: 90; height: 12; radius: 4
                    color: root.css(root.mixc([44, 38, 26], [206, 168, 80], root.light)) }
                Rectangle { id: craneHook; x: 88; y: -208; width: 3; height: 64
                    color: root.css(root.mixc([30, 28, 26], [130, 126, 120], root.light)) }
                Rectangle { x: 76; y: -146; width: 28; height: 20; radius: 2
                    color: root.css(root.mixc([34, 40, 52], [150, 158, 172], root.light)) }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -160; duration: 4200; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -208; duration: 4200; easing.type: Easing.InOutSine }
                }
            }

            // Cargo ship waiting at anchor, lights on at night.
            Item {
                x: root.width * 0.48; y: root.height * 0.66
                Rectangle { x: 0; y: -34; width: root.width * 0.44; height: 34; radius: 6
                    color: root.css(root.mixc([18, 20, 28], [84, 88, 100], root.light)) }
                Rectangle { x: root.width * 0.30; y: -66; width: 54; height: 34; radius: 4
                    color: root.css(root.mixc([24, 26, 34], [130, 134, 146], root.light)) }
                Rectangle { x: root.width * 0.32; y: -60; width: 10; height: 8
                    color: "#ffd88a"; opacity: 0.4 + (1 - root.light) * 0.6 }
                Rectangle { x: root.width * 0.36; y: -60; width: 10; height: 8
                    color: "#ffd88a"; opacity: 0.4 + (1 - root.light) * 0.6 }
                Rectangle { x: root.width * 0.33; y: -96; width: 5; height: 32
                    color: root.css(root.mixc([30, 32, 40], [130, 134, 146], root.light)) }
                Rectangle { id: shipLamp; x: root.width * 0.33 - 3; y: -102; width: 11; height: 11
                    radius: 5.5; color: "#ffe9a8"; opacity: 0.9
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        NumberAnimation { to: 0.2; duration: 520 }
                        NumberAnimation { to: 0.9; duration: 520 }
                    }
                }
                // Containers stacked on deck.
                Repeater {
                    model: 4
                    delegate: Rectangle {
                        required property int index
                        x: 24 + index * 62; y: -56; width: 56; height: 22; radius: 2
                        color: index % 2
                             ? root.css(root.mixc([56, 30, 26], [186, 96, 84], root.light))
                             : root.css(root.mixc([28, 42, 58], [104, 146, 190], root.light))
                    }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.66 + 6; duration: 3800
                                       easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * 0.66 - 3; duration: 3800
                                       easing.type: Easing.InOutSine }
                }
            }

            // Dock bollards and a coil of rope.
            Repeater {
                model: 4
                delegate: Rectangle {
                    required property int index
                    x: root.width * (0.06 + index * 0.11)
                    y: root.height * 0.87
                    width: 16; height: 22; radius: 5
                    color: root.css(root.mixc([24, 24, 28], [96, 96, 104], root.light))
                }
            }
            Rectangle {
                x: root.width * 0.52; y: root.height * 0.90
                width: 34; height: 14; radius: 7
                color: root.css(root.mixc([46, 40, 30], [166, 148, 118], root.light))
            }

            // Fog horn pulse rippling out over the water.
            Rectangle {
                x: root.width * 0.76; y: root.height * 0.56
                width: 44; height: 44; radius: 22
                transformOrigin: Item.Center
                color: "transparent"
                border.width: 2
                border.color: root.css([226, 236, 248], 0.5)
                opacity: 0
                visible: !root.reduceMotion
                SequentialAnimation on scale {
                    loops: Animation.Infinite
                    PauseAnimation { duration: 5200 }
                    NumberAnimation { to: 3.6; duration: 2100; easing.type: Easing.OutQuad }
                    ScriptAction { script: scale = 1 }
                }
                SequentialAnimation on opacity {
                    loops: Animation.Infinite
                    PauseAnimation { duration: 5200 }
                    NumberAnimation { to: 0.8; duration: 400 }
                    NumberAnimation { to: 0; duration: 1700 }
                }
            }
        }
    }

    // ================= SCENE: snowyard scenario B — snowball practice =====
    Component {
        id: cSnowB
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([176, 190, 214], [240, 246, 252], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([146, 162, 190], [222, 232, 244], root.light)) }
                }
            }

            // Pines along the back fence.
            Repeater {
                model: 5
                delegate: Item {
                    required property int index
                    x: root.width * (0.06 + index * 0.21)
                    y: root.height * 0.76
                    opacity: 0.9
                    Rectangle { x: 11; y: -14; width: 7; height: 26
                        color: root.css(root.mixc([26, 20, 18], [96, 76, 58], root.light)) }
                    Rectangle { x: 0; y: -74; width: 30; height: 30; rotation: 45
                        color: root.css(root.mixc([18, 34, 30], [64, 96, 86], root.light)) }
                    Rectangle { x: -6; y: -54; width: 42; height: 30; rotation: 45
                        color: root.css(root.mixc([15, 30, 26], [56, 88, 78], root.light)) }
                    Rectangle { x: -11; y: -34; width: 52; height: 30; rotation: 45
                        color: root.css(root.mixc([13, 26, 23], [48, 78, 70], root.light)) }
                    // Snow caps.
                    Rectangle { x: -4; y: -70; width: 34; height: 12; radius: 6
                        color: "#eef4fb"; opacity: 0.85 }
                }
            }

            // The thrower — winds up and lets one fly.
            Item {
                x: root.width * 0.26; y: root.groundY + 4
                Rectangle { x: 0; y: -32; width: 16; height: 34; radius: 5
                    color: root.css(root.mixc([44, 30, 52], [176, 116, 132], root.light)) }
                Rectangle { x: 2; y: -45; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([44, 30, 52], [176, 116, 132], root.light)) }
                Rectangle { x: -2; y: -49; width: 20; height: 7; radius: 3.5
                    color: root.css(root.mixc([28, 36, 60], [106, 132, 196], root.light)) }
                Rectangle { id: throwArm; x: 12; y: -44; width: 5; height: 22; radius: 2.5
                    color: root.css(root.mixc([44, 30, 52], [176, 116, 132], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 1800 }
                    NumberAnimation { to: -120; duration: 500; easing.type: Easing.OutQuad }
                    NumberAnimation { to: 10; duration: 320; easing.type: Easing.InQuad }
                    PauseAnimation { duration: 2400 }
                }
            }

            // The snowball — a real arc, then a puff on the fence.
            Item {
                id: snowBall
                x: root.width * 0.30; y: root.height * 0.74
                opacity: 0
                Rectangle { width: 11; height: 11; radius: 5.5; color: "#f4f8fd" }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 2300 }
                    NumberAnimation { to: root.width * 0.66; duration: 1100
                                       easing.type: Easing.Linear }
                    ScriptAction { script: x = root.width * 0.30 }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 2300 }
                    NumberAnimation { to: root.height * 0.58; duration: 550
                                       easing.type: Easing.OutQuad }
                    NumberAnimation { to: root.height * 0.74; duration: 550
                                       easing.type: Easing.InQuad }
                }
                SequentialAnimation on opacity {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 2300 }
                    NumberAnimation { to: 1; duration: 1100 }
                    ScriptAction { script: opacity = 0 }
                }
            }
            Rectangle {   // impact puff against the fence post
                x: root.width * 0.66; y: root.height * 0.71
                width: 24; height: 24; radius: 12
                transformOrigin: Item.Center
                color: root.css([244, 248, 253], 0.9)
                opacity: 0
                SequentialAnimation on scale {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 3400 }
                    NumberAnimation { to: 2.6; duration: 420; easing.type: Easing.OutQuad }
                    ScriptAction { script: scale = 1 }
                }
                SequentialAnimation on opacity {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    PauseAnimation { duration: 3400 }
                    NumberAnimation { to: 0.9; duration: 100 }
                    NumberAnimation { to: 0; duration: 380 }
                }
            }

            // The target kid ducking behind a snow wall.
            Item {
                x: root.width * 0.62; y: root.groundY + 6
                Rectangle { x: -30; y: -26; width: 96; height: 30; radius: 12
                    color: root.css(root.mixc([196, 210, 230], [246, 250, 254], root.light)) }
                Item {
                    id: ducker
                    x: 16; y: -30
                    Rectangle { x: 0; y: -20; width: 16; height: 26; radius: 6
                        color: root.css(root.mixc([30, 44, 66], [110, 148, 206], root.light)) }
                    Rectangle { x: 2; y: -33; width: 13; height: 13; radius: 6.5
                        color: root.css(root.mixc([30, 44, 66], [110, 148, 206], root.light)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        PauseAnimation { duration: 3000 }
                        NumberAnimation { to: -16; duration: 400; easing.type: Easing.OutQuad }
                        PauseAnimation { duration: 1400 }
                        NumberAnimation { to: 0; duration: 500; easing.type: Easing.InQuad }
                    }
                }
            }

            // Paw prints crossing the yard.
            Repeater {
                model: 7
                delegate: Rectangle {
                    required property int index
                    x: root.width * (0.08 + index * 0.12)
                    y: root.height * (0.88 + (index % 2) * 0.02)
                    width: 7; height: 5; radius: 2.5
                    color: root.css(root.mixc([150, 166, 194], [214, 226, 240], root.light), 0.8)
                }
            }
        }
    }

    // ================= SCENE: snowyard scenario C — clearing the path =====
    Component {
        id: cSnowC
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([176, 190, 214], [240, 246, 252], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([146, 162, 190], [222, 232, 244], root.light)) }
                }
            }
            Rectangle {   // the cleared strip, still grey with slush
                anchors.left: parent.left; width: root.width * 0.66
                y: root.height * 0.86; height: root.height * 0.06
                color: root.css(root.mixc([88, 96, 112], [176, 184, 198], root.light), 0.85)
            }

            // Snow pile growing where it has all been thrown.
            Item {
                x: root.width * 0.68; y: root.height * 0.92
                Rectangle { x: -50; y: -46; width: 130; height: 50; radius: 25
                    color: root.css(root.mixc([198, 212, 232], [248, 251, 254], root.light)) }
                Rectangle { x: -20; y: -66; width: 74; height: 40; radius: 20
                    color: root.css(root.mixc([206, 218, 236], [251, 253, 255], root.light)) }
            }

            // The shoveller — push, lift, step back, push again.
            Item {
                id: shoveller
                x: -90; y: root.height * 0.89
                Rectangle { x: 0; y: -34; width: 16; height: 36; radius: 5
                    color: root.css(root.mixc([36, 40, 60], [130, 146, 190], root.light)) }
                Rectangle { x: 2; y: -47; width: 13; height: 13; radius: 6.5
                    color: root.css(root.mixc([36, 40, 60], [130, 146, 190], root.light)) }
                Rectangle { x: -4; y: -51; width: 22; height: 8; radius: 4
                    color: root.css(root.mixc([24, 30, 50], [96, 112, 156], root.light)) }
                Rectangle { x: 16; y: -30; width: 44; height: 4; radius: 2; rotation: -14
                    color: root.css(root.mixc([50, 38, 30], [150, 122, 92], root.light)) }
                Rectangle { x: 54; y: -26; width: 5; height: 24; radius: 2
                    color: root.css(root.mixc([50, 38, 30], [150, 122, 92], root.light)) }
                Rectangle { x: 54; y: -6; width: 22; height: 10; radius: 3
                    color: root.css(root.mixc([60, 66, 84], [176, 186, 208], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width * 0.58; duration: 9000
                                       easing.type: Easing.Linear }
                    PauseAnimation { duration: 1600 }
                    ScriptAction { script: x = -90 }
                }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 5; duration: 4500; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -3; duration: 4500; easing.type: Easing.InOutSine }
                }
            }

            // Snow spray off the blade.
            Repeater {
                model: root.reduceMotion ? 0 : 5
                delegate: Rectangle {
                    required property int index
                    x: root.width * 0.2 + index * 34
                    y: root.height * 0.86
                    width: 6; height: 6; radius: 3
                    color: root.css([246, 250, 254], 0.9)
                    opacity: 0
                    SequentialAnimation on y {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 1900 + index * 700 }
                        NumberAnimation { to: root.height * 0.78; duration: 620
                            easing.type: Easing.OutQuad }
                        ScriptAction { script: y = root.height * 0.86 }
                    }
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 1900 + index * 700 }
                        NumberAnimation { to: 1; duration: 160 }
                        NumberAnimation { to: 0; duration: 560 }
                    }
                }
            }

            // Kid building a fort wall on the right, popping up to peek.
            Item {
                x: root.width * 0.78; y: root.height * 0.90
                Rectangle { x: -60; y: -34; width: 150; height: 38; radius: 10
                    color: root.css(root.mixc([200, 214, 234], [249, 252, 255], root.light)) }
                Rectangle { x: -54; y: -44; width: 34; height: 14; radius: 6
                    color: root.css(root.mixc([206, 218, 238], [252, 254, 255], root.light)) }
                Rectangle { x: -10; y: -46; width: 34; height: 16; radius: 6
                    color: root.css(root.mixc([206, 218, 238], [252, 254, 255], root.light)) }
                Item {
                    id: fortPeek
                    x: 30; y: -34
                    Rectangle { x: 0; y: -22; width: 15; height: 24; radius: 6
                        color: root.css(root.mixc([52, 60, 40], [176, 156, 96], root.light)) }
                    Rectangle { x: 2; y: -35; width: 13; height: 13; radius: 6.5
                        color: root.css(root.mixc([52, 60, 40], [176, 156, 96], root.light)) }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        PauseAnimation { duration: 2600 }
                        NumberAnimation { to: -14; duration: 500; easing.type: Easing.OutBack }
                        PauseAnimation { duration: 1800 }
                        NumberAnimation { to: 0; duration: 600; easing.type: Easing.InQuad }
                    }
                }
            }
        }
    }

    // ================= SCENE: meadow A — bending trees in the wind =======
    Component {
        id: cMeadow
        Item {
            anchors.fill: parent

            Rectangle {   // open grass
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([18, 26, 20], [104, 148, 74], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([13, 19, 17], [78, 118, 58], root.light)) }
                }
            }
            Rectangle {   // a ridge line far behind
                x: -root.width * 0.1; y: root.groundY - root.height * 0.06
                width: root.width * 1.2; height: root.height * 0.3
                radius: width / 2
                opacity: 0.5
                color: root.css(root.mixc([14, 20, 24], [74, 104, 70], root.light))
            }

            // Two trees that actually lean with the real bearing.
            Repeater {
                model: 2
                delegate: Item {
                    required property int index
                    x: root.width * (index ? 0.74 : 0.20); y: root.groundY + 4
                    Item {   // trunk + crown sway as one body
                        SequentialAnimation on rotation {
                            loops: Animation.Infinite
                            running: !root.reduceMotion
                            NumberAnimation { to: root.bearingSign * (7 + index * 3)
                                duration: 2600 + index * 500
                                easing.type: Easing.InOutSine }
                            NumberAnimation { to: root.bearingSign * (2 + index)
                                duration: 2600 + index * 500
                                easing.type: Easing.InOutSine }
                        }
                        Rectangle { x: -6; y: -96; width: 13; height: 100; radius: 4
                            color: root.css(root.mixc([22, 18, 16], [96, 74, 52], root.light)) }
                        Rectangle { x: -46; y: -168; width: 96; height: 74; radius: 34
                            color: root.css(root.mixc([16, 30, 22], [76, 132, 66], root.light)) }
                        Rectangle { x: -12; y: -196; width: 82; height: 64; radius: 30
                            color: root.css(root.mixc([19, 35, 26], [90, 148, 74], root.light)) }
                        Rectangle { x: -40; y: -140; width: 66; height: 52; radius: 24
                            color: root.css(root.mixc([14, 27, 20], [66, 120, 60], root.light)) }
                    }
                }
            }

            // Grass waves — every blade bends then springs, travelling.
            Repeater {
                model: 26
                delegate: Rectangle {
                    required property int index
                    x: (index * 61) % Math.max(1, Math.floor(root.width))
                    y: root.groundY + root.height * (0.04 + (index % 5) * 0.035)
                    width: 3.6; height: 26 + (index % 4) * 11; radius: 1.8
                    color: index % 3 === 0
                         ? root.css(root.mixc([26, 40, 24], [130, 172, 84], root.light))
                         : root.css(root.mixc([20, 32, 20], [104, 146, 68], root.light))
                    transformOrigin: Item.Bottom
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite
                        running: !root.reduceMotion
                        PauseAnimation { duration: (index % 7) * 260 }
                        NumberAnimation { to: root.bearingSign * 26
                            duration: 640 + (index % 5) * 90
                            easing.type: Easing.OutQuad }
                        NumberAnimation { to: root.bearingSign * 6
                            duration: 640 + (index % 5) * 90
                            easing.type: Easing.InOutSine }
                    }
                }
            }

            // A farm flag snapping on its pole.
            Item {
                x: root.width * 0.52; y: root.groundY + 6
                Rectangle { x: 0; y: -132; width: 5; height: 132
                    color: root.css(root.mixc([36, 34, 34], [136, 130, 126], root.light)) }
                Rectangle {
                    id: meadowFlag
                    x: 5; y: -130; width: 54; height: 30
                    color: root.css(root.mixc([50, 26, 30], [208, 92, 84], root.light))
                    transformOrigin: Item.Left
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.bearingSign * 10
                            duration: 420; easing.type: Easing.OutQuad }
                        NumberAnimation { to: root.bearingSign * -6
                            duration: 380; easing.type: Easing.InOutSine }
                    }
                    SequentialAnimation on scale {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 0.86; duration: 400
                                           easing.type: Easing.InOutSine }
                        NumberAnimation { to: 1; duration: 400
                                           easing.type: Easing.InOutSine }
                    }
                }
            }

            // Old windmill, blades turning with the gusts.
            Item {
                x: root.width * 0.84; y: root.groundY + 2
                Rectangle { x: -22; y: -104; width: 46; height: 106
                    color: root.css(root.mixc([30, 26, 24], [128, 112, 96], root.light)) }
                Rectangle { x: -26; y: -116; width: 54; height: 16; radius: 4
                    color: root.css(root.mixc([38, 32, 28], [154, 130, 104], root.light)) }
                Rectangle { x: -7; y: -62; width: 16; height: 22; radius: 3
                    color: root.css(root.mixc([20, 18, 20], [80, 72, 70], root.light)) }
                Item {   // the sail cross
                    x: 0; y: -108
                    transformOrigin: Item.Center
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 360; duration: 7000 + (1 - root.gustW * 5) * 4000
                            easing.type: Easing.Linear }
                    }
                    Repeater {
                        model: 4
                        delegate: Rectangle {
                            required property int index
                            x: -3; y: -46; width: 6; height: 44; radius: 2
                            rotation: index * 90
                            transformOrigin: Item.Bottom
                            color: root.css(root.mixc([44, 40, 36], [186, 176, 158], root.light))
                            Rectangle { x: -6; y: -44; width: 18; height: 34; radius: 3
                                opacity: 0.7
                                color: root.css(root.mixc([54, 48, 42], [214, 206, 190], root.light)) }
                        }
                    }
                }
            }

            // Leaves streaking across with the gusts.
            Repeater {
                model: root.reduceMotion ? 0 : 9
                delegate: Rectangle {
                    required property int index
                    x: root.bearingSign > 0 ? -40 : root.width + 40
                    y: root.height * (0.30 + (index % 6) * 0.09)
                    width: 8; height: 5; radius: 2.5
                    color: index % 2
                         ? root.css(root.mixc([46, 34, 18], [196, 156, 66], root.light))
                         : root.css(root.mixc([44, 24, 20], [188, 108, 72], root.light))
                    SequentialAnimation on x {
                        loops: Animation.Infinite
                        PauseAnimation { duration: index * 900 }
                        NumberAnimation {
                            to: root.bearingSign > 0 ? root.width + 60 : -60
                            duration: 4600 + (index % 4) * 900
                            easing.type: Easing.Linear }
                        ScriptAction { script: x = root.bearingSign > 0
                            ? -40 : root.width + 40 }
                    }
                    SequentialAnimation on y {
                        loops: Animation.Infinite
                        NumberAnimation { to: root.height * (0.5 + (index % 5) * 0.08)
                            duration: 1400 + (index % 3) * 400
                            easing.type: Easing.InOutSine }
                        NumberAnimation { to: root.height * (0.3 + (index % 6) * 0.09)
                            duration: 1400 + (index % 3) * 400
                            easing.type: Easing.InOutSine }
                    }
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 340; duration: 3600
                                           easing.type: Easing.Linear }
                    }
                }
            }
        }
    }

    // ================= SCENE: meadow B — the washing day ================
    Component {
        id: cMeadowB
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.26
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([18, 26, 20], [104, 148, 74], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([13, 19, 17], [78, 118, 58], root.light)) }
                }
            }

            // Clothesline between two posts — everything flies sideways.
            Item {
                x: root.width * 0.16; y: root.groundY + 6
                Rectangle { x: 0; y: -150; width: 7; height: 150
                    color: root.css(root.mixc([30, 26, 24], [120, 102, 86], root.light)) }
                Rectangle { x: root.width * 0.60; y: -150; width: 7; height: 150
                    color: root.css(root.mixc([30, 26, 24], [120, 102, 86], root.light)) }
                Rectangle { x: 3; y: -144; width: root.width * 0.60; height: 2
                    opacity: 0.8; color: "#dfe6f0" }
                Repeater {
                    model: 4
                    delegate: Rectangle {
                        required property int index
                        x: 26 + index * (root.width * 0.60 / 4.4)
                        y: -142
                        width: [52, 40, 58, 46][index]
                        height: [74, 56, 64, 84][index]
                        radius: 5
                        transformOrigin: Item.Top
                        color: index === 0 ? root.css(root.mixc([46, 34, 46], [196, 140, 150], root.light))
                              : index === 1 ? root.css(root.mixc([34, 42, 58], [126, 158, 206], root.light))
                              : index === 2 ? root.css(root.mixc([50, 46, 36], [214, 204, 158], root.light))
                              : root.css(root.mixc([30, 46, 40], [116, 178, 148], root.light))
                        SequentialAnimation on rotation {
                            loops: Animation.Infinite; running: !root.reduceMotion
                            NumberAnimation { to: root.bearingSign * (30 + index * 6)
                                duration: 760 + index * 120
                                easing.type: Easing.OutQuad }
                            NumberAnimation { to: root.bearingSign * (10 + index * 3)
                                duration: 760 + index * 120
                                easing.type: Easing.InOutSine }
                        }
                        // The peg.
                        Rectangle { x: width / 2 - 3; y: -6; width: 6; height: 10; radius: 2
                            color: root.css(root.mixc([56, 50, 40], [210, 196, 160], root.light)) }
                    }
                }
            }

            // Figure leaning into the wind, hood up, bag clutched.
            Item {
                id: meadowWalker
                x: root.width + 70; y: root.groundY + root.height * 0.08
                Rectangle { x: 0; y: -40; width: 17; height: 42; radius: 6
                    rotation: root.bearingSign * -12
                    color: root.css(root.mixc([24, 26, 40], [96, 92, 116], root.light)) }
                Rectangle { x: 4; y: -55; width: 15; height: 15; radius: 7.5
                    color: root.css(root.mixc([24, 26, 40], [96, 92, 116], root.light)) }
                Rectangle { x: 2; y: -59; width: 19; height: 9; radius: 4.5; rotation: root.bearingSign * -14
                    color: root.css(root.mixc([40, 34, 48], [156, 134, 150], root.light)) }
                Rectangle { x: root.bearingSign > 0 ? -14 : 12; y: -34
                    width: 15; height: 18; radius: 3
                    color: root.css(root.mixc([48, 38, 30], [176, 148, 110], root.light)) }
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -130; duration: 26000
                                       easing.type: Easing.Linear }
                    ScriptAction { script: meadowWalker.x = root.width + 70 }
                }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -4; duration: 900; easing.type: Easing.InOutSine }
                    NumberAnimation { to: 3; duration: 900; easing.type: Easing.InOutSine }
                }
            }

            // Seed heads nodding along the fence.
            Repeater {
                model: 12
                delegate: Rectangle {
                    required property int index
                    x: root.width * 0.04 + index * (root.width * 0.08)
                    y: root.groundY + root.height * 0.16
                    width: 3; height: 30 + (index % 3) * 10; radius: 1.5
                    transformOrigin: Item.Bottom
                    color: root.css(root.mixc([30, 40, 26], [148, 166, 96], root.light))
                    Rectangle { x: -2.5; y: -10; width: 8; height: 12; radius: 4
                        color: root.css(root.mixc([46, 44, 30], [196, 186, 130], root.light)) }
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.bearingSign * 34
                            duration: 1200 + (index % 4) * 160
                            easing.type: Easing.OutQuad }
                        NumberAnimation { to: root.bearingSign * 8
                            duration: 1200 + (index % 4) * 160
                            easing.type: Easing.InOutSine }
                    }
                }
            }
        }
    }

    // ================= SCENE: slope A — the chairlift ====================
    Component {
        id: cSlope
        Item {
            anchors.fill: parent

            Rectangle {   // groomed run
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.34
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([168, 184, 210], [238, 244, 251], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([142, 160, 190], [220, 230, 243], root.light)) }
                }
            }
            Rectangle {   // the ridge the lift climbs
                x: -root.width * 0.15; y: root.groundY - root.height * 0.30
                width: root.width * 1.3; height: root.height * 0.7
                radius: width / 2
                color: root.css(root.mixc([156, 172, 200], [234, 240, 249], root.light))
            }
            // Corduroy grooming lines on the run.
            Repeater {
                model: 8
                delegate: Rectangle {
                    required property int index
                    x: root.width * (index * 0.14)
                    y: root.height * (0.76 + index * 0.02)
                    width: root.width * 0.12; height: 3; radius: 1.5
                    opacity: 0.4
                    color: root.css(root.mixc([130, 148, 178], [206, 218, 234], root.light))
                }
            }

            // Pines buried in white.
            Repeater {
                model: 6
                delegate: Item {
                    required property int index
                    x: root.width * (0.03 + index * 0.18)
                    y: root.height * (index % 2 ? 0.72 : 0.66)
                    opacity: index % 2 ? 0.85 : 1
                    Rectangle { x: 12; y: -16; width: 7; height: 30
                        color: root.css(root.mixc([28, 22, 20], [104, 82, 62], root.light)) }
                    Rectangle { x: 0; y: -84; width: 34; height: 34; rotation: 45
                        color: root.css(root.mixc([17, 32, 28], [60, 92, 82], root.light)) }
                    Rectangle { x: -7; y: -62; width: 48; height: 34; rotation: 45
                        color: root.css(root.mixc([14, 28, 25], [52, 84, 74], root.light)) }
                    Rectangle { x: -13; y: -40; width: 60; height: 34; rotation: 45
                        color: root.css(root.mixc([12, 24, 22], [45, 74, 66], root.light)) }
                    Rectangle { x: -6; y: -80; width: 38; height: 13; radius: 6.5
                        color: "#f0f5fc"; opacity: 0.9 }
                    // Snow load sliding off now and then.
                    Rectangle {
                        x: 8; y: -74; width: 12; height: 6; radius: 3
                        color: "#f6f9fd"; opacity: 0
                        SequentialAnimation on opacity {
                            loops: Animation.Infinite
                            PauseAnimation { duration: 4000 + index * 1300 }
                            NumberAnimation { to: 0.9; duration: 200 }
                            NumberAnimation { to: 0; duration: 600 }
                        }
                        SequentialAnimation on y {
                            loops: Animation.Infinite
                            PauseAnimation { duration: 4000 + index * 1300 }
                            NumberAnimation { to: -40; duration: 900
                                easing.type: Easing.InQuad }
                            ScriptAction { script: y = -74 }
                        }
                    }
                }
            }

            // The lift: two towers and chairs cycling up the hill.
            Item {
                x: root.width * 0.08; y: root.groundY - 4
                Rectangle { x: 0; y: -186; width: 9; height: 190
                    color: root.css(root.mixc([36, 34, 34], [140, 134, 130], root.light)) }
                Rectangle { x: -22; y: -190; width: 54; height: 8; radius: 3
                    color: root.css(root.mixc([40, 38, 38], [156, 150, 146], root.light)) }
                Rectangle { x: root.width * 0.62; y: -140; width: 9; height: 144
                    color: root.css(root.mixc([36, 34, 34], [140, 134, 130], root.light)) }
                Rectangle { x: root.width * 0.62 - 22; y: -144; width: 54; height: 8; radius: 3
                    color: root.css(root.mixc([40, 38, 38], [116, 110, 106], root.light)) }
                // The cable itself.
                Rectangle { x: -40; y: -188; width: root.width * 0.80; height: 2.4
                    rotation: 7
                    color: root.css(root.mixc([30, 30, 34], [110, 108, 112], root.light)) }
            }
            Repeater {
                model: 3
                delegate: Item {
                    required property int index
                    x: root.width * (0.10 + index * 0.30); y: root.height * (0.44 - index * 0.05)
                    Rectangle { x: 0; y: 0; width: 3; height: 26
                        color: root.css(root.mixc([30, 30, 34], [110, 108, 112], root.light)) }
                    Rectangle { x: -20; y: 24; width: 44; height: 7; radius: 3
                        color: root.css(root.mixc([44, 40, 40], [166, 158, 152], root.light)) }
                    Rectangle { x: -20; y: 31; width: 7; height: 26; radius: 3
                        color: root.css(root.mixc([44, 40, 40], [166, 158, 152], root.light)) }
                    Rectangle { x: 16; y: 31; width: 7; height: 26; radius: 3
                        color: root.css(root.mixc([44, 40, 40], [166, 158, 152], root.light)) }
                    // One passenger in a bright jacket.
                    Rectangle { x: -10; y: 14; width: 26; height: 14; radius: 5
                        color: index % 2
                             ? root.css(root.mixc([50, 26, 30], [214, 96, 88], root.light))
                             : root.css(root.mixc([26, 36, 58], [104, 148, 206], root.light)) }
                    Rectangle { x: -4; y: 4; width: 14; height: 14; radius: 7
                        color: root.css(root.mixc([26, 28, 40], [96, 104, 130], root.light)) }
                    SequentialAnimation on x {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.width * 0.72
                            duration: 34000 - index * 4000
                            easing.type: Easing.Linear }
                        ScriptAction { script: x = root.width * (0.10 + index * 0.30)
                                              - root.width * 0.90 }
                    }
                    SequentialAnimation on y {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: root.height * (0.58 - index * 0.05)
                            duration: 34000 - index * 4000
                            easing.type: Easing.Linear }
                        ScriptAction { script: y = root.height * (0.44 - index * 0.05) }
                    }
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite; running: !root.reduceMotion
                        NumberAnimation { to: 6; duration: 2400; easing.type: Easing.InOutSine }
                        NumberAnimation { to: -6; duration: 2400; easing.type: Easing.InOutSine }
                    }
                }
            }

            // Marker poles at the run edge.
            Repeater {
                model: 5
                delegate: Item {
                    required property int index
                    x: root.width * (0.86 + (index % 2) * 0.05)
                    y: root.height * (0.74 + index * 0.045)
                    Rectangle { x: 0; y: -40; width: 5; height: 42
                        color: "#e05252" }
                    Rectangle { x: -2; y: -44; width: 9; height: 8; radius: 2
                        color: "#f6f9fd" }
                }
            }
        }
    }

    // ================= SCENE: slope B — the slalom run ===================
    Component {
        id: cSlopeB
        Item {
            anchors.fill: parent

            Rectangle {
                anchors.left: parent.left; anchors.right: parent.right
                anchors.bottom: parent.bottom; height: root.height * 0.36
                gradient: Gradient {
                    GradientStop { position: 0
                        color: root.css(root.mixc([170, 186, 212], [239, 245, 252], root.light)) }
                    GradientStop { position: 1
                        color: root.css(root.mixc([140, 158, 188], [218, 229, 242], root.light)) }
                }
            }
            Rectangle {
                x: -root.width * 0.2; y: root.groundY - root.height * 0.34
                width: root.width * 1.4; height: root.height * 0.8
                radius: width / 2
                color: root.css(root.mixc([158, 174, 202], [235, 241, 250], root.light))
            }

            // Slalom gates down the hill.
            Repeater {
                model: 5
                delegate: Item {
                    required property int index
                    x: root.width * (0.72 - index * 0.13)
                    y: root.height * (0.72 + index * 0.035)
                    Rectangle { x: 0; y: -44; width: 5; height: 46; radius: 2
                        color: index % 2 ? "#e05252" : "#3f7fd6" }
                    Rectangle { x: 34; y: -44; width: 5; height: 46; radius: 2
                        color: index % 2 ? "#e05252" : "#3f7fd6" }
                    Rectangle { x: 0; y: -46; width: 39; height: 4; radius: 2
                        color: index % 2 ? "#f2f5fa" : "#f2f5fa"; opacity: 0.9 }
                }
            }

            // The skier — carving S-curves down through the gates.
            Item {
                id: slalomSkier
                x: root.width * 0.78; y: root.height * 0.56
                Rectangle { x: -16; y: -34; width: 34; height: 34; radius: 9; rotation: -14
                    color: root.css(root.mixc([46, 26, 40], [196, 96, 132], root.light)) }
                Rectangle { x: 4; y: -50; width: 15; height: 15; radius: 7.5
                    color: root.css(root.mixc([30, 32, 44], [110, 118, 146], root.light)) }
                Rectangle { x: 2; y: -54; width: 19; height: 9; radius: 4.5
                    color: root.css(root.mixc([50, 44, 30], [214, 190, 110], root.light)) }
                // Arms with poles.
                Rectangle { x: -26; y: -38; width: 22; height: 5; radius: 2.5; rotation: 24
                    color: root.css(root.mixc([46, 26, 40], [196, 96, 132], root.light)) }
                Rectangle { x: -34; y: -30; width: 3; height: 34; rotation: 14
                    color: root.css(root.mixc([30, 30, 34], [120, 118, 122], root.light)) }
                Rectangle { x: 22; y: -36; width: 22; height: 5; radius: 2.5; rotation: -20
                    color: root.css(root.mixc([46, 26, 40], [196, 96, 132], root.light)) }
                // Skis.
                Rectangle { x: -22; y: -4; width: 62; height: 5; radius: 2.5; rotation: -8
                    color: root.css(root.mixc([40, 24, 30], [180, 86, 96], root.light)) }
                Rectangle { x: -16; y: 2; width: 62; height: 5; radius: 2.5; rotation: -8
                    color: root.css(root.mixc([40, 24, 30], [180, 86, 96], root.light)) }
                // Carve through the snow behind.
                SequentialAnimation on x {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.width * 0.24; duration: 6400
                        easing.type: Easing.InOutQuad }
                    ScriptAction { script: x = root.width * 0.78 }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: root.height * 0.80; duration: 6400
                        easing.type: Easing.Linear }
                    ScriptAction { script: y = root.height * 0.56 }
                }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 16; duration: 800; easing.type: Easing.InOutQuad }
                    NumberAnimation { to: -16; duration: 800; easing.type: Easing.InOutQuad }
                }
            }

            // Snow spray kicked up behind the skier.
            Repeater {
                model: root.reduceMotion ? 0 : 7
                delegate: Rectangle {
                    required property int index
                    x: root.width * 0.60 - index * 22
                    y: root.height * 0.84
                    width: 7; height: 7; radius: 3.5
                    color: "#f8fbff"; opacity: 0
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 1500 + index * 700 }
                        NumberAnimation { to: 0.9; duration: 240 }
                        NumberAnimation { to: 0; duration: 700 }
                    }
                    SequentialAnimation on y {
                        loops: Animation.Infinite
                        PauseAnimation { duration: 1500 + index * 700 }
                        NumberAnimation { to: root.height * 0.76; duration: 900
                            easing.type: Easing.OutQuad }
                        ScriptAction { script: y = root.height * 0.84 }
                    }
                }
            }

            // Two learners by the rope tow, one wobbling.
            Item {
                x: root.width * 0.14; y: root.height * 0.90
                Rectangle { x: 0; y: -30; width: 15; height: 32; radius: 5
                    color: root.css(root.mixc([30, 40, 60], [110, 146, 200], root.light)) }
                Rectangle { x: 2; y: -43; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([30, 40, 60], [110, 146, 200], root.light)) }
                Rectangle { x: -14; y: -4; width: 44; height: 4; radius: 2; rotation: 4
                    color: root.css(root.mixc([44, 30, 36], [188, 110, 104], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: 7; duration: 1600; easing.type: Easing.InOutSine }
                    NumberAnimation { to: -7; duration: 1600; easing.type: Easing.InOutSine }
                }
            }
            Item {
                x: root.width * 0.24; y: root.height * 0.92
                Rectangle { x: 0; y: -28; width: 15; height: 30; radius: 5
                    color: root.css(root.mixc([48, 40, 28], [206, 176, 96], root.light)) }
                Rectangle { x: 2; y: -41; width: 12; height: 12; radius: 6
                    color: root.css(root.mixc([48, 40, 28], [206, 176, 96], root.light)) }
                Rectangle { x: -14; y: -2; width: 44; height: 4; radius: 2; rotation: -3
                    color: root.css(root.mixc([34, 40, 56], [124, 150, 200], root.light)) }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite; running: !root.reduceMotion
                    NumberAnimation { to: -5; duration: 2000; easing.type: Easing.InOutSine }
                    NumberAnimation { to: 5; duration: 2000; easing.type: Easing.InOutSine }
                }
            }
        }
    }

    // ---- life layer: things that cross every sky ------------------------
    // Sits above the stage (z 1.5) but under the ground cover and the
    // precipitation; never shown indoors.
    Item {
        anchors.fill: parent
        z: 1.5
        visible: root.location !== "interior"

        // Day birds — a loose V trading leads, plus two gulls circling.
        Item {
            id: flock
            x: -140; y: root.height * 0.20
            opacity: (root.light > 0.35 && root.location !== "interior") ? 0.9 : 0
            visible: opacity > 0.02
            Behavior on opacity { NumberAnimation { duration: 800 } }
            Repeater {
                model: 5
                delegate: Item {
                    required property int index
                    x: index * 34 - Math.abs(index - 2) * 14
                    y: Math.abs(index - 2) * 16
                    Rectangle {   // body
                        x: -7; y: -3; width: 14; height: 5; radius: 2.5
                        color: root.css(root.mixc([16, 18, 26], [72, 76, 88], root.light)) }
                    Rectangle {   // left wing
                        x: -6; y: -4; width: 7; height: 3; radius: 1.5; rotation: -30
                        transformOrigin: Item.Right
                        color: root.css(root.mixc([16, 18, 26], [72, 76, 88], root.light))
                        SequentialAnimation on rotation {
                            loops: Animation.Infinite; running: !root.reduceMotion
                            NumberAnimation { to: -58; duration: 340 + index * 30
                                easing.type: Easing.InOutSine }
                            NumberAnimation { to: -6; duration: 340 + index * 30
                                easing.type: Easing.InOutSine }
                        }
                    }
                    Rectangle {   // right wing
                        x: 0; y: -4; width: 7; height: 3; radius: 1.5; rotation: 30
                        transformOrigin: Item.Left
                        color: root.css(root.mixc([16, 18, 26], [72, 76, 88], root.light))
                        SequentialAnimation on rotation {
                            loops: Animation.Infinite; running: !root.reduceMotion
                            NumberAnimation { to: 58; duration: 340 + index * 30
                                easing.type: Easing.InOutSine }
                            NumberAnimation { to: 6; duration: 340 + index * 30
                                easing.type: Easing.InOutSine }
                        }
                    }
                }
            }
            SequentialAnimation on x {
                loops: Animation.Infinite; running: !root.reduceMotion
                NumberAnimation { to: root.width + 180; duration: 52000
                    easing.type: Easing.Linear }
                ScriptAction { script: flock.x = -140 }
            }
            SequentialAnimation on y {
                loops: Animation.Infinite; running: !root.reduceMotion
                NumberAnimation { to: root.height * 0.30; duration: 13000
                    easing.type: Easing.InOutSine }
                NumberAnimation { to: root.height * 0.20; duration: 13000
                    easing.type: Easing.InOutSine }
            }
        }
        Repeater {   // two gulls lazily wheeling in place
            model: root.light > 0.35 && !root.reduceMotion ? 2 : 0
            delegate: Item {
                required property int index
                x: root.width * (0.66 + index * 0.14); y: root.height * (0.24 + index * 0.08)
                scale: 0.8 - index * 0.25
                Rectangle { x: -8; y: -2; width: 16; height: 4; radius: 2
                    color: root.css(root.mixc([20, 22, 30], [236, 240, 246], root.light)) }
                Rectangle { x: -7; y: -4; width: 8; height: 3; radius: 1.5; rotation: -26
                    transformOrigin: Item.Right
                    color: root.css(root.mixc([20, 22, 30], [236, 240, 246], root.light))
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite
                        NumberAnimation { to: -50; duration: 620 + index * 140
                            easing.type: Easing.InOutSine }
                        NumberAnimation { to: -4; duration: 620 + index * 140
                            easing.type: Easing.InOutSine }
                    }
                }
                Rectangle { x: -1; y: -4; width: 8; height: 3; radius: 1.5; rotation: 26
                    transformOrigin: Item.Left
                    color: root.css(root.mixc([20, 22, 30], [236, 240, 246], root.light))
                    SequentialAnimation on rotation {
                        loops: Animation.Infinite
                        NumberAnimation { to: 50; duration: 620 + index * 140
                            easing.type: Easing.InOutSine }
                        NumberAnimation { to: 4; duration: 620 + index * 140
                            easing.type: Easing.InOutSine }
                    }
                }
                SequentialAnimation on x {
                    loops: Animation.Infinite
                    NumberAnimation { to: root.width * (0.40 + index * 0.1)
                        duration: 30000 + index * 9000
                        easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.width * (0.66 + index * 0.14)
                        duration: 30000 + index * 9000
                        easing.type: Easing.InOutSine }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite
                    NumberAnimation { to: root.height * (0.34 + index * 0.05)
                        duration: 11000 + index * 3000
                        easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * (0.24 + index * 0.08)
                        duration: 11000 + index * 3000
                        easing.type: Easing.InOutSine }
                }
            }
        }

        // Night plane — a slow crossing with a strobe and a lit cabin.
        Item {
            id: nightPlane
            x: root.width + 120; y: root.height * 0.16
            opacity: (root.light < 0.32 && root.location !== "interior") ? 1 : 0
            visible: opacity > 0.02
            Behavior on opacity { NumberAnimation { duration: 900 } }
            Rectangle { x: -34; y: -4; width: 68; height: 8; radius: 4
                color: root.css(root.mixc([18, 20, 30], [96, 100, 116], root.light)) }
            Rectangle { x: 6; y: -20; width: 26; height: 6; radius: 3; rotation: -34
                color: root.css(root.mixc([18, 20, 30], [96, 100, 116], root.light)) }
            Rectangle { x: 6; y: 14; width: 26; height: 6; radius: 3; rotation: 34
                color: root.css(root.mixc([18, 20, 30], [96, 100, 116], root.light)) }
            Rectangle { x: -34; y: -12; width: 16; height: 24; radius: 4
                color: root.css(root.mixc([18, 20, 30], [96, 100, 116], root.light)) }
            Repeater {   // cabin windows
                model: 6
                delegate: Rectangle {
                    required property int index
                    x: -26 + index * 9; y: -1; width: 4; height: 3; radius: 1
                    color: "#ffe0a0"; opacity: 0.85
                }
            }
            Rectangle {   // the strobe
                x: -40; y: -2; width: 6; height: 6; radius: 3
                color: "#ffffff"; opacity: 0
                SequentialAnimation on opacity {
                    loops: Animation.Infinite
                    NumberAnimation { to: 1; duration: 90 }
                    NumberAnimation { to: 0; duration: 160 }
                    PauseAnimation { duration: 900 }
                    NumberAnimation { to: 1; duration: 90 }
                    NumberAnimation { to: 0; duration: 160 }
                    PauseAnimation { duration: 2400 }
                }
            }
            SequentialAnimation on x {
                loops: Animation.Infinite; running: !root.reduceMotion
                NumberAnimation { to: -180; duration: 64000
                    easing.type: Easing.Linear }
                ScriptAction { script: nightPlane.x = root.width + 120 }
            }
        }

        // Warm clear day: a balloon drifting over the far scenery.
        Item {
            id: balloon
            x: root.width * 0.72; y: root.height * 0.14
            opacity: (root.family === "clear" && root.light > 0.6
                      && root.tempC >= 17 && root.location !== "interior") ? 0.95 : 0
            visible: opacity > 0.02
            Behavior on opacity { NumberAnimation { duration: 1200 } }
            Rectangle { x: -26; y: -60; width: 52; height: 62; radius: 26
                color: root.css(root.mixc([60, 30, 34], [226, 116, 96], root.light)) }
            Rectangle { x: -26; y: -60; width: 18; height: 62; radius: 9
                color: root.css(root.mixc([50, 46, 30], [244, 208, 122], root.light)) }
            Rectangle { x: 8; y: -60; width: 14; height: 62; radius: 7
                color: root.css(root.mixc([30, 44, 60], [116, 160, 214], root.light)) }
            Rectangle { x: -16; y: 2; width: 32; height: 4; radius: 2; opacity: 0.7
                color: root.css(root.mixc([30, 26, 26], [120, 108, 100], root.light)) }
            Rectangle { x: -12; y: 6; width: 24; height: 4; radius: 2; opacity: 0.7
                color: root.css(root.mixc([30, 26, 26], [120, 108, 100], root.light)) }
            Rectangle { x: -9; y: 6; width: 18; height: 14; radius: 3
                color: root.css(root.mixc([50, 38, 26], [176, 138, 92], root.light)) }
            SequentialAnimation on x {
                loops: Animation.Infinite; running: !root.reduceMotion
                NumberAnimation { to: root.width * 0.18; duration: 90000
                    easing.type: Easing.Linear }
                ScriptAction { script: balloon.x = root.width * 0.72 }
            }
            SequentialAnimation on y {
                loops: Animation.Infinite; running: !root.reduceMotion
                NumberAnimation { to: root.height * 0.24; duration: 14000
                    easing.type: Easing.InOutSine }
                NumberAnimation { to: root.height * 0.14; duration: 14000
                    easing.type: Easing.InOutSine }
            }
        }

        // Wind-blown leaves anywhere dry and gusty (the meadow grows its
        // own, so skip it there; nothing loose in snow country or indoors).
        Repeater {
            model: (root.windy && !root.reduceMotion
                    && root.location !== "interior" && root.location !== "meadow"
                    && root.location !== "slope" && root.location !== "snowyard"
                    && root.family !== "snow") ? 7 : 0
            delegate: Rectangle {
                required property int index
                x: root.bearingSign > 0 ? -30 : root.width + 30
                y: root.height * (0.25 + (index % 5) * 0.11)
                width: 7; height: 4.5; radius: 2
                opacity: 0.85
                color: index % 2
                     ? root.css(root.mixc([48, 34, 16], [198, 156, 62], root.light))
                     : root.css(root.mixc([44, 26, 20], [186, 112, 74], root.light))
                SequentialAnimation on x {
                    loops: Animation.Infinite
                    PauseAnimation { duration: index * 1100 }
                    NumberAnimation {
                        to: root.bearingSign > 0 ? root.width + 50 : -50
                        duration: 5200 + (index % 4) * 800
                        easing.type: Easing.Linear }
                    ScriptAction { script: x = root.bearingSign > 0
                        ? -30 : root.width + 30 }
                }
                SequentialAnimation on y {
                    loops: Animation.Infinite
                    NumberAnimation { to: root.height * (0.45 + (index % 4) * 0.1)
                        duration: 1300 + (index % 3) * 500
                        easing.type: Easing.InOutSine }
                    NumberAnimation { to: root.height * (0.25 + (index % 5) * 0.11)
                        duration: 1300 + (index % 3) * 500
                        easing.type: Easing.InOutSine }
                }
                SequentialAnimation on rotation {
                    loops: Animation.Infinite
                    NumberAnimation { to: 400; duration: 4200
                        easing.type: Easing.Linear }
                }
            }
        }
    }

    // ---- precipitation: three pools that lerp, never reset (B-style) -----
    Canvas {
        id: precip
        anchors.fill: parent
        z: 3
        // The interior scene looks OUT through its own window — the global
        // layer steps aside so rain never falls inside the room.
        visible: root.location !== "interior"

        property real ri: 0        // rain intensity 0..1 (lerped)
        property real si: 0        // snow intensity
        property real hi: 0        // hail intensity
        property var rain: []
        property var flakes: []
        property var pellets: []
        property var splashes: []
        readonly property real slant: Math.min(1, root.windKmh / 55) * 70
                                      * (root.bearing > 90 && root.bearing < 270 ? 1 : -1)

        function target() {
            switch (root.family) {
            case "rain":     return [1, 0, 0]
            case "drizzle":  return [0.45, 0, 0]
            case "freezing": return [0.8, 0, 0]
            case "storm":    return [1, 0, 0]
            case "hail":     return [0.3, 0, 1]
            case "snow":     return [0, 1, 0]
            default:         return [0, 0, 0]
            }
        }
        function seed() {
            var r = [], f = [], p = []
            for (var i = 0; i < 160; ++i)
                r.push({ x: Math.random(), y: Math.random(), v: 0.9 + Math.random() * 0.7,
                         l: 14 + Math.random() * 16 })
            for (var j = 0; j < 110; ++j)
                f.push({ x: Math.random(), y: Math.random(), v: 0.1 + Math.random() * 0.12,
                         ph: Math.random() * 6.3, sw: 8 + Math.random() * 14 })
            for (var k = 0; k < 70; ++k)
                p.push({ x: Math.random(), y: Math.random(), v: 1.5 + Math.random() * 0.8 })
            rain = r; flakes = f; pellets = p
        }
        Component.onCompleted: seed()

        onPaint: {
            var ctx = getContext("2d")
            var w = width, h = height
            ctx.clearRect(0, 0, w, h)
            if (w < 2 || h < 2) return
            var t = Date.now() / 1000
            var nRain = Math.floor(ri * rain.length)
            var nFlake = Math.floor(si * flakes.length)
            var nPellet = Math.floor(hi * pellets.length)

            if (nRain > 0) {
                ctx.strokeStyle = "rgba(190,214,242," + (0.28 + 0.3 * ri) + ")"
                ctx.lineWidth = 1.4
                ctx.beginPath()
                for (var i = 0; i < nRain; ++i) {
                    var d = rain[i]
                    var dx = d.x * w + slant * 0.06
                    var dy = d.y * h
                    ctx.moveTo(dx, dy)
                    ctx.lineTo(dx - slant * 0.09, dy - d.l * d.v)
                }
                ctx.stroke()
            }
            if (nPellet > 0) {
                ctx.fillStyle = "rgba(232,240,250,0.9)"
                for (var k = 0; k < nPellet; ++k) {
                    var q = pellets[k]
                    ctx.beginPath()
                    ctx.arc(q.x * w + slant * 0.05, q.y * h, 2.4, 0, Math.PI * 2)
                    ctx.fill()
                }
            }
            if (nFlake > 0) {
                ctx.fillStyle = "rgba(244,248,255,0.88)"
                for (var j = 0; j < nFlake; ++j) {
                    var s = flakes[j]
                    var sway = root.reduceMotion ? 0 : Math.sin(t * 1.4 + s.ph) * s.sw
                    ctx.beginPath()
                    ctx.arc(s.x * w + sway + slant * 0.03, s.y * h, 2.1, 0, Math.PI * 2)
                    ctx.fill()
                }
            }
            // Splash rings where the rain meets the wet ground.
            for (var m = 0; m < splashes.length; ++m) {
                var sp = splashes[m]
                var age = (Date.now() - sp.t) / 420
                if (age >= 1) continue
                ctx.strokeStyle = "rgba(200,220,244," + (0.5 * (1 - age)).toFixed(3) + ")"
                ctx.lineWidth = 1.2
                ctx.beginPath()
                ctx.ellipse(sp.x, root.groundY, 4 + age * 20, 1.5 + age * 5, 0, 0, Math.PI * 2)
                ctx.stroke()
            }
        }

        Timer {
            interval: 32; running: root.visible; repeat: true
            onTriggered: {
                var t = precip.target()
                var scale = root.reduceMotion ? 0.4 : 1
                // Interpolate — a shower fading in, snow turning to hail.
                precip.ri += (t[0] * scale - precip.ri) * 0.06
                precip.si += (t[1] * scale - precip.si) * 0.06
                precip.hi += (t[2] * scale - precip.hi) * 0.06
                var w = precip.width, h = precip.height
                if (w < 2 || h < 2) { precip.requestPaint(); return }
                var dt = 0.032
                var nR = Math.floor(precip.ri * precip.rain.length)
                for (var i = 0; i < nR; ++i) {
                    var d = precip.rain[i]
                    d.y += d.v * dt * 3.2
                    d.x += (precip.slant / w) * dt * 2.4
                    if (d.y > 1.02) {
                        if (root.wet > 0.25 && precip.splashes.length < 14
                            && Math.random() < 0.5) {
                            precip.splashes.push({ x: d.x * w, t: Date.now() })
                        }
                        d.y = -0.05
                        d.x = Math.random()
                    }
                    if (d.x > 1.05) d.x = -0.05
                    if (d.x < -0.05) d.x = 1.05
                }
                var nF = Math.floor(precip.si * precip.flakes.length)
                for (var j = 0; j < nF; ++j) {
                    var f = precip.flakes[j]
                    f.y += f.v * dt * 3.2
                    f.x += (precip.slant * 0.4 / w) * dt
                    if (f.y > 1.02) { f.y = -0.04; f.x = Math.random() }
                    if (f.x > 1.05) f.x = -0.05
                    if (f.x < -0.05) f.x = 1.05
                }
                var nP = Math.floor(precip.hi * precip.pellets.length)
                for (var k = 0; k < nP; ++k) {
                    var q = precip.pellets[k]
                    q.y += q.v * dt * 3.2
                    q.x += (precip.slant * 0.7 / w) * dt
                    if (q.y > 1.02) { q.y = -0.05; q.x = Math.random() }
                }
                for (var m = precip.splashes.length - 1; m >= 0; --m) {
                    if (Date.now() - precip.splashes[m].t > 430)
                        precip.splashes.splice(m, 1)
                }
                precip.requestPaint()
            }
        }
    }
}
