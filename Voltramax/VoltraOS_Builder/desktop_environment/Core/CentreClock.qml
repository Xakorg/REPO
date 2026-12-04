// =============================================================================
// CentreClock - the desktop's centrepiece
// =============================================================================
// A large clock parked in the middle of the wallpaper with, from the outside
// in:
//
//   * a SECONDS ARC   - a 360-degree track with 60 ticks where a bright
//                       gradient arc sweeps from 12 o'clock as the second
//                       progresses (fraction includes milliseconds, so the
//                       sweep is continuous rather than stepping)
//   * the TIME        - HH:MM in Syne, with the seconds numeral kept small
//                       underneath the arc's centre
//   * the DATE        - weekday, day, month and year from the real system
//                       clock via Qt.formatDate - never assembled by hand
//   * WEATHER         - condition glyph (drawn, no emoji), the real
//                       temperature, the honest condition label and the
//                       FEELS-LIKE value, all bound to VoltraDaemon.weather,
//                       which is WeatherService talking to open-meteo.
//                       While status != ok the block renders the honest state
//                       (loading / no city / the actual error) instead of a
//                       plausible-looking placeholder.
//
// Data source contract (WeatherService): status, currentTemperature,
// feelsLike, label, locationName, weatherType, isDay, sunriseTime,
// sunsetTime - every one of them real or NaN/-1 when not yet known.
//
// Parallax: Desktop.qml feeds parallaxX/parallaxY (mouse position, -1..1)
// and the whole clock drifts with a Translate transform - anchors stay
// untouched (the project's stage rule: anchors + transforms, never manual
// x/y on anchored items).
// =============================================================================
import QtQuick

Item {
    id: clock

    // ---- parallax input (set by Desktop.qml) -------------------------------
    property real parallaxX: 0
    property real parallaxY: 0

    // ---- live weather (real service; may be status != "ok") ----------------
    readonly property var w: VoltraDaemon.weather

    // ---- time --------------------------------------------------------------
    property date now: new Date()
    // Position of the seconds arc sweep, 0..1 of the minute (millisecond
    // smooth). This is also the repaint driver for every Canvas inside.
    readonly property real secondFraction: (now.getSeconds() + now.getMilliseconds() / 1000) / 60

    width: 620
    height: 700

    // Drift with the mouse. The Behavior smooths the raw pointer input so
    // the clock glides instead of twitching; anchors stay untouched.
    transform: Translate {
        x: clock.parallaxX
        Behavior on x {
            NumberAnimation { duration: 450; easing.type: Easing.OutCubic }
        }
        y: clock.parallaxY
        Behavior on y {
            NumberAnimation { duration: 450; easing.type: Easing.OutCubic }
        }
    }

    // -------------------------------------------------------------------------
    // Time driver: 100 ms tick keeps the arc silky while the numerals only
    // visibly change once per second.
    // -------------------------------------------------------------------------
    Timer {
        interval: 100
        repeat: true
        running: clock.visible
        onTriggered: clock.now = new Date()
    }

    // -------------------------------------------------------------------------
    // Weather status vocabulary (mirrors WeatherService / LockWeather):
    // loading | ok | nocity | error
    // -------------------------------------------------------------------------
    readonly property bool weatherOk: w !== null && w !== undefined
                                      && w.status === "ok" && w.fetched

    function tempText(c) {
        if (c === undefined || c === null || isNaN(c))
            return "--"
        return Math.round(c) + "\u00b0"
    }
    // NB: element ids live in the same scope as root functions - the time
    // numeral's id below is tempValue, never tempText.

    function statusLine() {
        if (w === null || w === undefined)
            return "Weather service unavailable"
        if (w.status === "loading")
            return "Fetching weather..."
        if (w.status === "nocity")
            return "No weather location set"
        if (w.status === "error")
            return "Weather unavailable"
        return ""
    }

    // -------------------------------------------------------------------------
    // The ring: track + 60 ticks + the sweeping seconds arc
    // -------------------------------------------------------------------------
    Canvas {
        id: ring
        width: 420
        height: 420
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        antialiasing: true

        // Repaint driver: any change of the fraction repaints the arc.
        property real frac: clock.secondFraction
        onFracChanged: requestPaint()
        Component.onCompleted: requestPaint()

        onPaint: {
            var ctx = getContext("2d")
            ctx.clearRect(0, 0, width, height)
            var c = width / 2
            var r = c - 14
            var start = -Math.PI / 2

            // --- ticks: 60 of them, the quarter hours longer and brighter ---
            for (var i = 0; i < 60; i++) {
                var a = start + (i / 60) * Math.PI * 2
                var major = (i % 15 === 0)
                var mid = (i % 5 === 0)
                var inner = r - (major ? 18 : (mid ? 11 : 6))
                var outer = r
                ctx.beginPath()
                ctx.moveTo(c + Math.cos(a) * inner, c + Math.sin(a) * inner)
                ctx.lineTo(c + Math.cos(a) * outer, c + Math.sin(a) * outer)
                ctx.strokeStyle = major ? "rgba(255,255,255,0.55)"
                                        : (mid ? "rgba(255,255,255,0.28)"
                                               : "rgba(255,255,255,0.13)")
                ctx.lineWidth = major ? 3 : 1.5
                ctx.stroke()
            }

            // --- track: the full circle the arc rides on ---------------------
            ctx.beginPath()
            ctx.arc(c, c, r - 24, 0, Math.PI * 2)
            ctx.strokeStyle = "rgba(255,255,255,0.10)"
            ctx.lineWidth = 6
            ctx.stroke()

            // --- the seconds arc: glow pass then bright core -----------------
            var frac = clock.secondFraction
            if (frac > 0.0005) {
                var arcEnd = start + frac * Math.PI * 2

                ctx.beginPath()
                ctx.arc(c, c, r - 24, start, arcEnd)
                ctx.strokeStyle = "rgba(168,85,247,0.35)"
                ctx.lineWidth = 16
                ctx.lineCap = "round"
                ctx.stroke()

                var grad = ctx.createLinearGradient(0, 0, width, height)
                grad.addColorStop(0.00, "#22d3ee")   // cyan at the head
                grad.addColorStop(0.55, "#a855f7")   // desktop purple
                grad.addColorStop(1.00, "#f0abfc")
                ctx.beginPath()
                ctx.arc(c, c, r - 24, start, arcEnd)
                ctx.strokeStyle = grad
                ctx.lineWidth = 6
                ctx.stroke()

                // Head pip so the sweep direction is legible at a glance.
                var hx = c + Math.cos(arcEnd) * (r - 24)
                var hy = c + Math.sin(arcEnd) * (r - 24)
                ctx.beginPath()
                ctx.arc(hx, hy, 6, 0, Math.PI * 2)
                ctx.fillStyle = "#ffffff"
                ctx.fill()
            }
        }
    }

    // -------------------------------------------------------------------------
    // Ring content: HH:MM + seconds numeral, dead centre of the arc
    // -------------------------------------------------------------------------
    Column {
        anchors.centerIn: ring
        spacing: 2

        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: Qt.formatDate(clock.now, "HH:mm")
            color: "#ffffff"
            font.family: "Syne"
            font.pixelSize: 118
            font.bold: true
            font.letterSpacing: -2
            style: Text.Raised
            styleColor: "#66000000"
        }

        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: Qt.formatDate(clock.now, "ss")
            color: "#a855f7"
            font.family: "DM Sans"
            font.pixelSize: 26
            font.bold: true
            font.letterSpacing: 6
        }
    }

    // -------------------------------------------------------------------------
    // Date line - real system date, locale formatted
    // -------------------------------------------------------------------------
    Text {
        id: dateLine
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: ring.bottom
        anchors.topMargin: 18
        text: Qt.formatDate(clock.now, "dddd, d MMMM yyyy")
        color: "#dfe6f5"
        font.family: "DM Sans"
        font.pixelSize: 24
        font.letterSpacing: 1
        opacity: 0.92
    }

    // -------------------------------------------------------------------------
    // Weather block - real values from WeatherService, honest states otherwise
    // -------------------------------------------------------------------------
    Rectangle {
        id: weatherBlock
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: dateLine.bottom
        anchors.topMargin: 26
        width: 460
        height: 148
        radius: 24
        color: Qt.rgba(10 / 255, 12 / 255, 22 / 255, 0.55)
        border.color: Qt.rgba(1, 1, 1, 0.08)
        border.width: 1

        // Condition glyph, drawn (never an emoji): follows the real WMO family
        Canvas {
            id: glyph
            width: 72
            height: 72
            anchors.left: parent.left
            anchors.leftMargin: 24
            anchors.verticalCenter: parent.verticalCenter
            opacity: clock.weatherOk ? 1.0 : 0.35
            property string kind: clock.weatherOk ? clock.w.weatherType : "cloud"
            property bool day: clock.weatherOk ? clock.w.isDay : true
            onKindChanged: requestPaint()
            onDayChanged: requestPaint()
            Component.onCompleted: requestPaint()

            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                var cx = width / 2, cy = height / 2
                var k = kind

                function sun() {
                    ctx.beginPath(); ctx.arc(cx, cy, 14, 0, Math.PI * 2)
                    ctx.fillStyle = "#ffd166"; ctx.fill()
                    for (var i = 0; i < 8; i++) {
                        var a = i / 8 * Math.PI * 2
                        ctx.beginPath()
                        ctx.moveTo(cx + Math.cos(a) * 20, cy + Math.sin(a) * 20)
                        ctx.lineTo(cx + Math.cos(a) * 27, cy + Math.sin(a) * 27)
                        ctx.strokeStyle = "#ffd166"; ctx.lineWidth = 3
                        ctx.lineCap = "round"; ctx.stroke()
                    }
                }
                function moon() {
                    ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2)
                    ctx.fillStyle = "#e8ecff"; ctx.fill()
                    ctx.globalCompositeOperation = "destination-out"
                    ctx.beginPath(); ctx.arc(cx + 9, cy - 6, 14, 0, Math.PI * 2)
                    ctx.fill()
                    ctx.globalCompositeOperation = "source-over"
                }
                function cloudShape(fill) {
                    ctx.beginPath()
                    ctx.arc(cx - 12, cy + 4, 11, 0, Math.PI * 2)
                    ctx.arc(cx + 2, cy - 6, 14, 0, Math.PI * 2)
                    ctx.arc(cx + 15, cy + 5, 10, 0, Math.PI * 2)
                    ctx.rect(cx - 22, cy + 3, 37, 12)
                    ctx.fillStyle = fill; ctx.fill()
                }
                function drops(n) {
                    ctx.strokeStyle = "#7dd3fc"; ctx.lineWidth = 3
                    ctx.lineCap = "round"
                    for (var d = 0; d < n; d++) {
                        var dx = cx - 12 + d * 13
                        ctx.beginPath()
                        ctx.moveTo(dx, cy + 19)
                        ctx.lineTo(dx - 4, cy + 29)
                        ctx.stroke()
                    }
                }
                function flakes() {
                    ctx.strokeStyle = "#dbeafe"; ctx.lineWidth = 2.5
                    ctx.lineCap = "round"
                    for (var f = 0; f < 3; f++) {
                        var fx = cx - 12 + f * 13, fy = cy + 24
                        for (var s = 0; s < 3; s++) {
                            var a = s / 3 * Math.PI
                            ctx.beginPath()
                            ctx.moveTo(fx - Math.cos(a) * 5, fy - Math.sin(a) * 5)
                            ctx.lineTo(fx + Math.cos(a) * 5, fy + Math.sin(a) * 5)
                            ctx.stroke()
                        }
                    }
                }
                function bolt() {
                    ctx.beginPath()
                    ctx.moveTo(cx + 3, cy + 14)
                    ctx.lineTo(cx - 6, cy + 30)
                    ctx.lineTo(cx + 1, cy + 30)
                    ctx.lineTo(cx - 5, cy + 42)
                    ctx.strokeStyle = "#facc15"; ctx.lineWidth = 3.5
                    ctx.lineJoin = "round"; ctx.lineCap = "round"
                    ctx.stroke()
                }

                if (k === "clear") {
                    if (day) sun(); else moon()
                } else if (k === "cloud") {
                    cloudShape("#cbd5e1")
                } else if (k === "fog") {
                    ctx.strokeStyle = "#cbd5e1"; ctx.lineWidth = 4
                    ctx.lineCap = "round"
                    for (var i = 0; i < 3; i++) {
                        ctx.beginPath()
                        ctx.moveTo(cx - 24, cy - 8 + i * 11)
                        ctx.lineTo(cx + 24, cy - 8 + i * 11)
                        ctx.stroke()
                    }
                } else if (k === "rain") {
                    cloudShape("#94a3b8"); drops(3)
                } else if (k === "snow") {
                    cloudShape("#cbd5e1"); flakes()
                } else if (k === "thunderstorm") {
                    cloudShape("#64748b"); bolt()
                } else {
                    cloudShape("#cbd5e1")
                }
            }
        }

        // Text column: label + temp + feels-like + place
        Column {
            anchors.left: glyph.right
            anchors.leftMargin: 24
            anchors.right: parent.right
            anchors.rightMargin: 24
            anchors.verticalCenter: parent.verticalCenter
            spacing: 4

            Row {
                spacing: 12

                Text {
                    id: tempValue
                    text: clock.weatherOk ? clock.tempText(clock.w.currentTemperature)
                                          + "\u00b0" : "--"
                    color: "#ffffff"
                    font.family: "Syne"
                    font.pixelSize: 52
                    font.bold: true
                    verticalAlignment: Text.AlignVCenter
                }

                Column {
                    spacing: 1
                    anchors.verticalCenter: parent.verticalCenter

                    Text {
                        text: clock.weatherOk ? clock.w.label : clock.statusLine()
                        color: clock.weatherOk ? "#c7d2fe" : "#8b93ad"
                        font.family: "DM Sans"
                        font.pixelSize: 18
                        font.bold: true
                        elide: Text.ElideRight
                        width: 250
                    }
                    Text {
                        // The feels-like line: the whole reason this block
                        // exists. Honest "--" until the API provides it; the
                        // service's own detail text when a fetch failed.
                        text: {
                            if (clock.weatherOk)
                                return "Feels like " + clock.tempText(clock.w.feelsLike)
                            if (clock.w && clock.w.status === "error" && clock.w.statusDetail)
                                return clock.w.statusDetail
                            if (clock.w && clock.w.status === "nocity")
                                return "Set a city in Settings to see weather"
                            return "Waiting for the first reading..."
                        }
                        color: "#9aa3bd"
                        font.family: "DM Sans"
                        font.pixelSize: 14
                        elide: Text.ElideRight
                        width: 250
                    }
                }
            }

            Text {
                // Place + source, from the real response (city or IP locate)
                text: clock.weatherOk
                      ? clock.w.locationName
                        + (clock.w.countryName ? ", " + clock.w.countryName : "")
                        + "  |  " + clock.w.sourceLabel
                      : ""
                visible: clock.weatherOk
                color: "#6f7896"
                font.family: "DM Sans"
                font.pixelSize: 13
            }

            // Secondary real readings (wind + humidity) only when known.
            Text {
                text: {
                    if (!clock.weatherOk)
                        return ""
                    var parts = []
                    if (clock.w.windSpeed >= 0)
                        parts.push("Wind " + Math.round(clock.w.windSpeed) + " km/h")
                    if (clock.w.humidity >= 0)
                        parts.push("Humidity " + clock.w.humidity + "%")
                    return parts.join("   |   ")
                }
                visible: clock.weatherOk && text.length > 0
                color: "#6f7896"
                font.family: "DM Sans"
                font.pixelSize: 13
            }
        }

        // While not ok, a small "retry" affordance on the error/nocity states
        // (real action: re-runs the service's fetch).
        Rectangle {
            anchors.right: parent.right
            anchors.rightMargin: 18
            anchors.top: parent.top
            anchors.topMargin: 14
            width: 66
            height: 26
            radius: 13
            color: Qt.rgba(168 / 255, 85 / 255, 247 / 255, 0.18)
            border.color: Qt.rgba(168 / 255, 85 / 255, 247 / 255, 0.55)
            visible: clock.w !== null && clock.w !== undefined
                     && (clock.w.status === "error" || clock.w.status === "nocity")

            Text {
                anchors.centerIn: parent
                text: "Retry"
                color: "#c4b5fd"
                font.family: "DM Sans"
                font.pixelSize: 13
                font.bold: true
            }
            MouseArea {
                anchors.fill: parent
                onClicked: {
                    if (clock.w)
                        clock.w.refreshWeather()
                }
            }
        }
    }
}
