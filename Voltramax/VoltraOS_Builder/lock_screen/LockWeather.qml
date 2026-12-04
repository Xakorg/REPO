import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// ==========================================================================
// LockWeather — live conditions on the lock stage.
//
// Real data, no keys, no fakes:
//   geolocation  — https://ipwho.is/ (only while os.locationServices is on)
//   city lookup  — https://geocoding-api.open-meteo.com/v1/search
//   forecast     — https://api.open-meteo.com/v1/forecast
//                  current block (temp, feels-like, humidity, wind speed and
//                  direction, pressure, UV, is_day, WMO code), the hourly
//                  strip (next twelve hours) and today's sunrise/sunset and
//                  min/max.
// The stored preference os.weatherCity pins the location; empty means
// "locate me", and with location services off the card says so instead of
// inventing a city. Every failure surfaces as an honest status line with a
// retry, and the card re-fetches every fifteen minutes while it is healthy.
//
// Units: the backend stores no unit preference, so the toggle here is a
// view concern — Celsius is what the service returns; Fahrenheit is a real
// conversion of the same numbers, never a different fetch.
// ==========================================================================
Item {
    id: weatherCard

    // Snapshot handed to the parent (voice replies use it): {city, temp, label, isDay}
    signal fetched(var snapshot)

    readonly property var os: (typeof System !== "undefined") ? System
                             : ((typeof OOBE !== "undefined") ? OOBE : null)

    readonly property color tokAccent: "#5b8cff"
    readonly property color tokText:   "#eef1f8"
    readonly property color tokText2:  "#a7b0c6"
    readonly property color tokMuted:  "#6d7690"

    property string status: "loading"   // loading | ok | nocity | error
    property string statusDetail: ""
    property string cityLabel: ""
    property string countryLabel: ""
    property string sourceLabel: ""     // "pinned city" | "located by IP"
    property real temperature: NaN
    property real feelsLike: NaN
    property int humidity: -1
    property real wind: -1
    property int windDir: -1
    property real pressure: -1
    property real uvIndex: -1
    property int weatherCode: -1
    property bool isDay: true
    property real todayMax: NaN
    property real todayMin: NaN
    property string sunrise: ""
    property string sunset: ""
    property var hourlyStrip: []        // [{t, temp, code, isDay}]
    property var dailyStrip: []         // [{day, hi, lo, code}] — seven days
    property real daylightPct: -1       // 0..1 of today's daylight elapsed
    property string label: ""
    property date updated: new Date()
    property bool showCityBar: false
    property string unit: "C"           // view-only; same numbers either way
    property int refreshIn: 900         // seconds until the next auto fetch
    property int retryCount: 0

    // ---- Unit helpers -----------------------------------------------------
    function tempText(c) {
        if (isNaN(c))
            return "--"
        return unit === "C" ? Math.round(c) + "\u00b0"
                            : Math.round(c * 9 / 5 + 32) + "\u00b0"
    }

    function toggleUnit() {
        unit = unit === "C" ? "F" : "C"
    }

    // 16-point compass from a degree bearing.
    function dirText(deg) {
        if (deg < 0)
            return ""
        var pts = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                   "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
        return pts[Math.round(deg / 22.5) % 16]
    }

    function uvBand(v) {
        if (v < 0)
            return ""
        if (v <= 2) return "low"
        if (v <= 5) return "moderate"
        if (v <= 7) return "high"
        if (v <= 10) return "very high"
        return "extreme"
    }

    // ---- WMO weather code → honest label + glyph --------------------------
    // Glyphs are typographic (Segoe UI Symbol) or drawn (Icon.qml) — never
    // emoji. The mapping follows the WMO code table the service documents;
    // anything outside it stays "Unknown" rather than being guessed at.
    function describeCode(code, day) {
        if (code === 0)
            return day ? { label: "Clear", glyph: "icon:sun" }
                       : { label: "Clear night", glyph: "icon:moon" }
        if (code === 1) return { label: "Mainly clear", glyph: "icon:sun" }
        if (code === 2) return { label: "Partly cloudy", glyph: "txt:\u2601" }
        if (code === 3) return { label: "Overcast", glyph: "txt:\u2601" }
        if (code === 45) return { label: "Fog", glyph: "icon:eye" }
        if (code === 48) return { label: "Depositing rime fog", glyph: "icon:eye" }
        if (code === 51) return { label: "Light drizzle", glyph: "txt:\u2602" }
        if (code === 53) return { label: "Moderate drizzle", glyph: "txt:\u2602" }
        if (code === 55) return { label: "Dense drizzle", glyph: "txt:\u2602" }
        if (code === 56) return { label: "Freezing drizzle", glyph: "txt:\u2602" }
        if (code === 57) return { label: "Dense freezing drizzle", glyph: "txt:\u2602" }
        if (code === 61) return { label: "Slight rain", glyph: "txt:\u2602" }
        if (code === 63) return { label: "Moderate rain", glyph: "txt:\u2602" }
        if (code === 65) return { label: "Heavy rain", glyph: "txt:\u2602" }
        if (code === 66) return { label: "Freezing rain", glyph: "txt:\u2602" }
        if (code === 67) return { label: "Heavy freezing rain", glyph: "txt:\u2602" }
        if (code === 71) return { label: "Slight snow", glyph: "txt:\u2744" }
        if (code === 73) return { label: "Moderate snow", glyph: "txt:\u2744" }
        if (code === 75) return { label: "Heavy snow", glyph: "txt:\u2744" }
        if (code === 77) return { label: "Snow grains", glyph: "txt:\u2744" }
        if (code === 80) return { label: "Slight rain showers", glyph: "txt:\u2602" }
        if (code === 81) return { label: "Moderate rain showers", glyph: "txt:\u2602" }
        if (code === 82) return { label: "Violent rain showers", glyph: "txt:\u2602" }
        if (code === 85) return { label: "Slight snow showers", glyph: "txt:\u2744" }
        if (code === 86) return { label: "Heavy snow showers", glyph: "txt:\u2744" }
        if (code === 95) return { label: "Thunderstorm", glyph: "icon:bolt" }
        if (code === 96) return { label: "Thunderstorm with hail", glyph: "icon:bolt" }
        if (code === 99) return { label: "Thunderstorm with heavy hail", glyph: "icon:bolt" }
        return { label: "Unknown", glyph: "icon:gauge" }
    }

    // ---- HTTP -------------------------------------------------------------
    function fetchJSON(url, cb) {
        var xhr = new XMLHttpRequest()
        xhr.open("GET", url)
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== XMLHttpRequest.DONE)
                return
            if (xhr.status === 200) {
                try { cb(JSON.parse(xhr.responseText), null) }
                catch (e) { cb(null, "malformed response") }
            } else {
                cb(null, "service answered " + xhr.status)
            }
        }
        xhr.send()
    }

    // Step 1 — coordinates: pinned city first, else IP geolocation.
    function resolveLocation() {
        status = "loading"
        statusDetail = ""
        var pinned = os ? os.weatherCity.trim() : ""
        if (pinned.length > 0) {
            sourceLabel = "pinned city"
            fetchJSON("https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name="
                      + encodeURIComponent(pinned), function (json, err) {
                if (err) { fail(err); return }
                var results = json && json.results
                if (!results || results.length === 0) {
                    fail("no place called \u201c" + pinned + "\u201d")
                    return
                }
                cityLabel = pinned
                countryLabel = results[0].country ? String(results[0].country) : ""
                loadForecast(results[0].latitude, results[0].longitude)
            })
            return
        }
        if (os && !os.locationServices) {
            status = "nocity"
            statusDetail = "Location services are off \u2014 set a city below."
            return
        }
        sourceLabel = "located by IP"
        fetchJSON("https://ipwho.is/", function (json, err) {
            if (err) { fail(err); return }
            if (!json || json.success === false) {
                fail("could not locate this network")
                return
            }
            cityLabel = json.city ? String(json.city) : "Current location"
            countryLabel = json.country ? String(json.country) : ""
            loadForecast(json.latitude, json.longitude)
        })
    }

    function loadForecast(lat, lon) {
        var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon
                + "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,"
                + "weather_code,surface_pressure,wind_speed_10m,wind_direction_10m,uv_index"
                + "&hourly=temperature_2m,weather_code,is_day,precipitation_probability"
                + "&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,weather_code"
                + "&forecast_days=7&timezone=auto"
        fetchJSON(url, function (json, err) {
            if (err) { fail(err); return }
            var cur = json && json.current
            if (!cur) { fail("forecast data missing"); return }

            temperature = cur.temperature_2m
            feelsLike = cur.apparent_temperature
            humidity = cur.relative_humidity_2m
            isDay = cur.is_day === 1
            weatherCode = cur.weather_code
            wind = cur.wind_speed_10m !== undefined ? cur.wind_speed_10m : -1
            windDir = cur.wind_direction_10m !== undefined ? cur.wind_direction_10m : -1
            pressure = cur.surface_pressure !== undefined ? cur.surface_pressure : -1
            uvIndex = cur.uv_index !== undefined ? cur.uv_index : -1

            var d = describeCode(weatherCode, isDay)
            label = d.label

            // Today's envelope + sun times.
            var daily = json.daily
            if (daily) {
                todayMax = daily.temperature_2m_max ? daily.temperature_2m_max[0] : NaN
                todayMin = daily.temperature_2m_min ? daily.temperature_2m_min[0] : NaN
                sunrise = daily.sunrise && daily.sunrise[0] ? String(daily.sunrise[0]).slice(11, 16) : ""
                sunset = daily.sunset && daily.sunset[0] ? String(daily.sunset[0]).slice(11, 16) : ""
            }

            // The next twelve hours from the local hour of the location.
            buildHourlyStrip(json.hourly)

            // Seven days from the same response — one fetch, no extras.
            buildDailyStrip(daily)

            // Real daylight fraction between today's sunrise and sunset.
            computeDaylight()

            updated = new Date()
            refreshIn = 900
            retryCount = 0
            status = "ok"
            statusDetail = ""
            fetched({ city: cityLabel, temp: temperature, label: label, isDay: isDay })
        })
    }

    function buildHourlyStrip(hourly) {
        var out = []
        if (!hourly || !hourly.time)
            return hourlyStrip = out
        var idx = new Date().getHours()
        if (idx < 0 || idx >= hourly.time.length)
            idx = 0
        for (var i = idx; i < hourly.time.length && out.length < 12; ++i) {
            out.push({
                t: String(hourly.time[i]).slice(11, 16),
                temp: hourly.temperature_2m ? hourly.temperature_2m[i] : NaN,
                code: hourly.weather_code ? hourly.weather_code[i] : -1,
                isDay: hourly.is_day ? hourly.is_day[i] === 1 : true
            })
        }
        hourlyStrip = out
    }

    // Seven-day outlook: weekday names come from real Dates built off the
    // ISO strings, so "Today" is index 0 (the location's local date, which
    // the timezone=auto parameter guarantees matches the service's day).
    function buildDailyStrip(daily) {
        var out = []
        if (!daily || !daily.time)
            return dailyStrip = out
        for (var i = 0; i < daily.time.length && out.length < 7; ++i) {
            var iso = String(daily.time[i])
            var d = new Date(Number(iso.slice(0, 4)),
                             Number(iso.slice(5, 7)) - 1,
                             Number(iso.slice(8, 10)), 12, 0, 0)
            out.push({
                day: i === 0 ? "Today" : Qt.formatDate(d, "ddd"),
                hi: daily.temperature_2m_max ? daily.temperature_2m_max[i] : NaN,
                lo: daily.temperature_2m_min ? daily.temperature_2m_min[i] : NaN,
                code: daily.weather_code ? daily.weather_code[i] : -1
            })
        }
        dailyStrip = out
    }

    // Daylight progress: how much of today's sun arc has already passed.
    // Both edges come from the service; before sunrise the value clamps to
    // 0 and after sunset to 1 — never a fake moving bar at night.
    function computeDaylight() {
        daylightPct = -1
        if (!sunrise || !sunset)
            return
        var start = Number(sunrise.slice(0, 2)) * 60 + Number(sunrise.slice(3, 5))
        var end = Number(sunset.slice(0, 2)) * 60 + Number(sunset.slice(3, 5))
        if (end <= start || (start === 0 && end === 0))
            return
        var now = new Date()
        var mins = now.getHours() * 60 + now.getMinutes() - start
        daylightPct = Math.max(0, Math.min(1, mins / (end - start)))
    }

    function daylightLength() {
        if (!sunrise || !sunset)
            return ""
        var start = Number(sunrise.slice(0, 2)) * 60 + Number(sunrise.slice(3, 5))
        var end = Number(sunset.slice(0, 2)) * 60 + Number(sunset.slice(3, 5))
        var mins = end - start
        if (mins <= 0)
            return ""
        return Math.floor(mins / 60) + " h " + (mins % 60) + " m"
    }

    // Minutes of daylight left until today's sunset (0 after it sets).
    function sunRemaining() {
        if (!sunrise || !sunset || daylightPct < 0)
            return ""
        if (daylightPct >= 1)
            return "Sun has set"
        var start = Number(sunrise.slice(0, 2)) * 60 + Number(sunrise.slice(3, 5))
        var end = Number(sunset.slice(0, 2)) * 60 + Number(sunset.slice(3, 5))
        var left = Math.max(0, Math.round((end - start) * (1 - daylightPct)))
        return left + " min of daylight left"
    }

    // UV band colour for the scale bar — the WHO bands the index uses.
    function uvColor(i) {
        if (i <= 2) return "#3ecf8e"
        if (i <= 5) return "#f0d33c"
        if (i <= 7) return "#f0a53c"
        if (i <= 10) return "#e5484d"
        return "#a06cf0"
    }

    function fail(reason) {
        status = "error"
        statusDetail = reason
        retryCount += 1
    }

    function refresh() {
        retryCount = 0
        resolveLocation()
    }

    function useMyLocation() {
        if (os)
            os.setWeatherCity("")
        showCityBar = false
        resolveLocation()
    }

    Component.onCompleted: resolveLocation()

    // The wind rose only repaints on a real bearing change (Canvas does not
    // observe property bindings inside its paint function itself).
    onWindDirChanged: windRose.requestPaint()

    // Countdown to the next auto fetch — shown honestly in the footer.
    Timer {
        interval: 1000
        running: weatherCard.status === "ok"
        repeat: true
        onTriggered: {
            weatherCard.refreshIn -= 1
            if (weatherCard.refreshIn <= 0)
                weatherCard.resolveLocation()
        }
    }

    // ======================================================================
    //  Card
    // ======================================================================
    Rectangle {
        id: card
        anchors.fill: parent
        radius: 20
        color: "#b3101420"
        border.color: Qt.rgba(1, 1, 1, 0.08)
        border.width: 1

        // Refresh + city controls
        Row {
            anchors.top: parent.top
            anchors.topMargin: 12
            anchors.right: parent.right
            anchors.rightMargin: 12
            spacing: 6

            Item {
                width: weatherCard.showCityBar ? cityRow.width : 0
                height: 30
                clip: true
                Behavior on width { NumberAnimation { duration: weatherCard.durSafe(160) } }
                Row {
                    id: cityRow
                    spacing: 4
                    TextField {
                        id: cityField
                        width: 150
                        height: 30
                        placeholderText: "Pin a city"
                        font.pixelSize: 13
                        color: weatherCard.tokText
                        placeholderTextColor: weatherCard.tokMuted
                        background: Rectangle {
                            radius: 8
                            color: "#2a3145"
                            border.color: "#3a4260"
                            border.width: 1
                        }
                        onAccepted: {
                            if (os) os.setWeatherCity(text)
                            weatherCard.showCityBar = false
                            weatherCard.resolveLocation()
                        }
                    }
                    Rectangle {
                        width: 62; height: 30; radius: 8
                        color: "#1a2030"
                        border.color: "#3a4260"; border.width: 1
                        Text {
                            anchors.centerIn: parent
                            text: "Locate"
                            color: weatherCard.tokText2
                            font.pixelSize: 11
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: weatherCard.useMyLocation()
                        }
                    }
                }
            }
            Rectangle {
                width: 30; height: 30
                radius: 8
                color: mouseRefresh.containsMouse ? "#2a3145" : "#1a2030"
                border.color: "#3a4260"; border.width: 1
                Icon { anchors.centerIn: parent; name: "refresh"; pixelSize: 15; color: weatherCard.tokText2 }
                MouseArea {
                    id: mouseRefresh
                    anchors.fill: parent
                    hoverEnabled: true
                    onClicked: {
                        weatherCard.showCityBar = !weatherCard.showCityBar
                        if (!weatherCard.showCityBar) weatherCard.refresh()
                        else cityField.forceActiveFocus()
                    }
                }
            }
            Rectangle {
                width: 40; height: 30; radius: 8
                color: "#1a2030"
                border.color: "#3a4260"; border.width: 1
                Text {
                    anchors.centerIn: parent
                    text: "\u00b0" + weatherCard.unit
                    color: weatherCard.tokText2
                    font.pixelSize: 12
                    font.bold: true
                }
                MouseArea {
                    anchors.fill: parent
                    onClicked: weatherCard.toggleUnit()
                }
            }
        }

        Column {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.margins: 16
            spacing: 6

            // ---- Main readout ---------------------------------------------
            Row {
                spacing: 12
                anchors.left: parent.left

                Item {
                    width: 52; height: 52
                    anchors.verticalCenter: parent.verticalCenter
                    Icon {
                        visible: weatherCard.status === "ok"
                                 && weatherCard.describeCode(weatherCard.weatherCode, weatherCard.isDay).glyph.indexOf("icon:") === 0
                        anchors.centerIn: parent
                        name: weatherCard.describeCode(weatherCard.weatherCode, weatherCard.isDay).glyph.slice(5)
                        pixelSize: 44
                        color: weatherCard.isDay ? "#ffd479" : "#b9c3e6"
                    }
                    Text {
                        visible: weatherCard.status === "ok"
                                 && weatherCard.describeCode(weatherCard.weatherCode, weatherCard.isDay).glyph.indexOf("txt:") === 0
                        anchors.centerIn: parent
                        text: weatherCard.describeCode(weatherCard.weatherCode, weatherCard.isDay).glyph.slice(4)
                        color: "#cfd8f2"
                        font.family: "Segoe UI Symbol"
                        font.pixelSize: 40
                    }
                    // Loading skeleton in place of the glyph.
                    Rectangle {
                        visible: weatherCard.status === "loading"
                        anchors.centerIn: parent
                        width: 40; height: 40; radius: 20
                        color: "#1c2334"
                        SequentialAnimation on opacity {
                            running: weatherCard.status === "loading"
                            loops: Animation.Infinite
                            NumberAnimation { to: 0.4; duration: 700 }
                            NumberAnimation { to: 1.0; duration: 700 }
                        }
                    }
                }

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: weatherCard.status === "ok" ? weatherCard.tempText(weatherCard.temperature) : "--"
                    color: weatherCard.tokText
                    font.family: "DM Sans"
                    font.pixelSize: 50
                    font.bold: true
                }
                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text {
                        text: weatherCard.status === "ok" ? weatherCard.label : ""
                        color: weatherCard.tokText2
                        font.pixelSize: 16
                    }
                    Text {
                        text: weatherCard.cityLabel
                              + (weatherCard.countryLabel ? (", " + weatherCard.countryLabel) : "")
                        color: weatherCard.tokMuted
                        font.pixelSize: 13
                        elide: Text.ElideRight
                        width: 200
                    }
                }
                Item { width: 6; height: 1 }
                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    visible: weatherCard.status === "ok"
                    Text {
                        text: "H " + weatherCard.tempText(weatherCard.todayMax)
                              + "   L " + weatherCard.tempText(weatherCard.todayMin)
                        color: weatherCard.tokText2
                        font.pixelSize: 13
                    }
                    Text {
                        text: "Feels " + weatherCard.tempText(weatherCard.feelsLike)
                        color: weatherCard.tokMuted
                        font.pixelSize: 12
                    }
                }
            }

            // ---- Detail chips ---------------------------------------------
            Flow {
                width: parent.width
                spacing: 6
                visible: weatherCard.status === "ok"

                Repeater {
                    model: [
                        { label: "Humidity", value: weatherCard.humidity >= 0 ? weatherCard.humidity + "%" : "--" },
                        { label: "Wind", value: weatherCard.wind >= 0
                              ? (Math.round(weatherCard.wind) + " km/h " + weatherCard.dirText(weatherCard.windDir)) : "--" },
                        { label: "Pressure", value: weatherCard.pressure >= 0
                              ? (Math.round(weatherCard.pressure) + " hPa") : "--" },
                        { label: "UV", value: weatherCard.uvIndex >= 0
                              ? (Math.round(weatherCard.uvIndex) + " " + weatherCard.uvBand(weatherCard.uvIndex)) : "--" },
                        { label: "Sun", value: weatherCard.sunrise
                              ? (weatherCard.sunrise + " \u2192 " + weatherCard.sunset) : "--" }
                    ]
                    delegate: Rectangle {
                        required property var modelData
                        height: 22
                        width: chipText.width + 14
                        radius: 11
                        color: "#18202f"
                        border.color: "#28324a"
                        border.width: 1
                        Text {
                            id: chipText
                            anchors.centerIn: parent
                            text: modelData.label + " " + modelData.value
                            color: weatherCard.tokText2
                            font.pixelSize: 11
                        }
                    }
                }
            }

            // ---- Hourly strip ---------------------------------------------
            Row {
                spacing: 4
                visible: weatherCard.status === "ok" && weatherCard.hourlyStrip.length > 0
                Repeater {
                    model: weatherCard.hourlyStrip
                    delegate: Column {
                        required property var modelData
                        spacing: 2
                        width: (parent.width - 44) / 12
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: modelData.t
                            color: weatherCard.tokMuted
                            font.pixelSize: 10
                        }
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: {
                                var g = weatherCard.describeCode(modelData.code, modelData.isDay).glyph
                                return g.indexOf("txt:") === 0 ? g.slice(4) : ""
                            }
                            visible: text.length > 0
                            color: "#cfd8f2"
                            font.family: "Segoe UI Symbol"
                            font.pixelSize: 13
                        }
                        Icon {
                            anchors.horizontalCenter: parent.horizontalCenter
                            visible: {
                                var g = weatherCard.describeCode(modelData.code, modelData.isDay).glyph
                                return g.indexOf("icon:") === 0
                            }
                            name: weatherCard.describeCode(modelData.code, modelData.isDay).glyph.slice(5)
                            pixelSize: 13
                            color: modelData.isDay ? "#ffd479" : "#b9c3e6"
                        }
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: weatherCard.tempText(modelData.temp)
                            color: weatherCard.tokText2
                            font.pixelSize: 11
                        }
                    }
                }
            }

            // ---- Wind rose + UV scale --------------------------------------
            // The rose is a real Canvas reading the measured bearing: the
            // tail sits where the wind comes FROM and the arrow head points
            // downwind (meteorological convention), with N drawn at the top.
            Row {
                spacing: 14
                visible: weatherCard.status === "ok"
                height: 56

                Canvas {
                    id: windRose
                    width: 56
                    height: 56
                    anchors.verticalCenter: parent.verticalCenter
                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.reset()
                        ctx.clearRect(0, 0, width, height)
                        var cx = width / 2
                        var cy = height / 2
                        var r = width / 2 - 4

                        ctx.strokeStyle = "#28324a"
                        ctx.lineWidth = 1
                        ctx.beginPath()
                        ctx.arc(cx, cy, r, 0, Math.PI * 2)
                        ctx.stroke()

                        ctx.fillStyle = "#6d7690"
                        ctx.font = "9px sans-serif"
                        ctx.textAlign = "center"
                        ctx.fillText("N", cx, 10)

                        if (weatherCard.windDir < 0)
                            return

                        // Bearing → canvas angle: north is up = -90 degrees.
                        var ang = (weatherCard.windDir - 90) * Math.PI / 180
                        var edge = r - 5
                        var tx = cx + Math.cos(ang) * edge
                        var ty = cy + Math.sin(ang) * edge
                        var hx = cx - Math.cos(ang) * edge
                        var hy = cy - Math.sin(ang) * edge

                        ctx.strokeStyle = "#5b8cff"
                        ctx.lineWidth = 2
                        ctx.beginPath()
                        ctx.moveTo(tx, ty)
                        ctx.lineTo(cx, cy)
                        ctx.stroke()

                        // Arrow head at the downwind edge.
                        var ha = ang + Math.PI
                        ctx.beginPath()
                        ctx.moveTo(hx, hy)
                        ctx.lineTo(hx - Math.cos(ha - 0.5) * 7,
                                   hy - Math.sin(ha - 0.5) * 7)
                        ctx.moveTo(hx, hy)
                        ctx.lineTo(hx - Math.cos(ha + 0.5) * 7,
                                   hy - Math.sin(ha + 0.5) * 7)
                        ctx.stroke()
                    }
                }

                Column {
                    width: 104
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text {
                        text: "Wind"
                        color: weatherCard.tokMuted
                        font.pixelSize: 10
                        font.letterSpacing: 1
                    }
                    Text {
                        text: weatherCard.wind >= 0
                              ? (Math.round(weatherCard.wind) + " km/h") : "--"
                        color: weatherCard.tokText
                        font.pixelSize: 15
                        font.bold: true
                    }
                    Text {
                        text: weatherCard.windDir >= 0
                              ? ("from " + weatherCard.dirText(weatherCard.windDir)) : ""
                        color: weatherCard.tokText2
                        font.pixelSize: 11
                    }
                }

                // UV index as a segmented WHO band scale — the lit segment
                // count is the rounded index itself, coloured by its band.
                Column {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 3
                    Row {
                        spacing: 6
                        Text {
                            text: "UV index"
                            color: weatherCard.tokMuted
                            font.pixelSize: 10
                            font.letterSpacing: 1
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            visible: weatherCard.uvIndex >= 0
                            text: Math.round(weatherCard.uvIndex) + " " + weatherCard.uvBand(weatherCard.uvIndex)
                            color: weatherCard.uvColor(Math.round(weatherCard.uvIndex))
                            font.pixelSize: 11
                            font.bold: true
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        Text {
                            visible: weatherCard.uvIndex < 0
                            text: "--"
                            color: weatherCard.tokMuted
                            font.pixelSize: 11
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                    Row {
                        spacing: 2
                        Repeater {
                            model: 11
                            delegate: Rectangle {
                                required property int index
                                width: 9
                                height: 7
                                radius: 1.5
                                color: weatherCard.uvIndex >= 0
                                       && index <= Math.round(weatherCard.uvIndex)
                                       ? weatherCard.uvColor(index) : "#20273a"
                            }
                        }
                    }
                    Text {
                        text: weatherCard.pressure >= 0
                              ? (Math.round(weatherCard.pressure) + " hPa surface") : ""
                        color: weatherCard.tokMuted
                        font.pixelSize: 10
                    }
                }
            }

            // ---- Daylight progress ----------------------------------------
            // A fraction computed from the real sunrise/sunset pair — it
            // only moves because the clock moves, never on a fake timer.
            Column {
                width: parent.width
                spacing: 3
                visible: weatherCard.status === "ok" && weatherCard.daylightPct >= 0
                Rectangle {
                    width: parent.width
                    height: 5
                    radius: 2.5
                    color: "#20273a"
                    Rectangle {
                        width: parent.width * weatherCard.daylightPct
                        height: parent.height
                        radius: 2.5
                        color: weatherCard.daylightPct >= 1 ? "#5a6480" : "#ffd479"
                        Behavior on width {
                            NumberAnimation { duration: weatherCard.durSafe(300) }
                        }
                    }
                }
                Row {
                    width: parent.width
                    spacing: 8
                    Text {
                        text: weatherCard.sunrise + " \u2192 " + weatherCard.sunset
                              + "  \u00b7  " + weatherCard.daylightLength() + " of daylight"
                        color: weatherCard.tokMuted
                        font.pixelSize: 10
                    }
                    Text {
                        anchors.right: parent.right
                        text: weatherCard.sunRemaining()
                        color: weatherCard.tokMuted
                        font.pixelSize: 10
                    }
                }
            }

            // ---- Seven-day outlook -----------------------------------------
            Row {
                spacing: 4
                visible: weatherCard.status === "ok" && weatherCard.dailyStrip.length > 1
                Repeater {
                    model: weatherCard.dailyStrip
                    delegate: Column {
                        required property var modelData
                        width: (parent.width - 24) / 7
                        spacing: 1
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: modelData.day
                            color: weatherCard.tokMuted
                            font.pixelSize: 10
                        }
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: {
                                var g = weatherCard.describeCode(modelData.code, true).glyph
                                return g.indexOf("txt:") === 0 ? g.slice(4) : ""
                            }
                            visible: text.length > 0
                            color: "#cfd8f2"
                            font.family: "Segoe UI Symbol"
                            font.pixelSize: 13
                        }
                        Icon {
                            anchors.horizontalCenter: parent.horizontalCenter
                            visible: {
                                var g = weatherCard.describeCode(modelData.code, true).glyph
                                return g.indexOf("icon:") === 0
                            }
                            name: weatherCard.describeCode(modelData.code, true).glyph.slice(5)
                            pixelSize: 13
                            color: "#ffd479"
                        }
                        Text {
                            anchors.horizontalCenter: parent.horizontalCenter
                            text: weatherCard.tempText(modelData.hi) + " " + weatherCard.tempText(modelData.lo)
                            color: weatherCard.tokText2
                            font.pixelSize: 11
                        }
                    }
                }
            }

            // ---- Honest status strip --------------------------------------
            Row {
                spacing: 8
                visible: weatherCard.status !== "ok"
                opacity: 0.9
                Icon {
                    name: weatherCard.status === "loading" ? "spinner" : "info"
                    pixelSize: 14
                    color: weatherCard.status === "error" ? "#e5484d" : weatherCard.tokMuted
                    anchors.verticalCenter: parent.verticalCenter
                    RotationAnimation on rotation {
                        running: weatherCard.status === "loading"
                        loops: Animation.Infinite
                        from: 0; to: 360; duration: 1100
                    }
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: weatherCard.status === "loading" ? "Fetching conditions\u2026"
                         : weatherCard.status === "nocity" ? weatherCard.statusDetail
                         : weatherCard.status === "error"
                           ? ("Weather unavailable: " + weatherCard.statusDetail)
                         : ""
                    color: weatherCard.status === "error" ? "#f1a3a6" : weatherCard.tokMuted
                    font.pixelSize: 13
                }
                Rectangle {
                    visible: weatherCard.status === "error"
                    width: 54; height: 22; radius: 10
                    color: "#241a1c"
                    border.color: "#5c2a2e"; border.width: 1
                    Text { anchors.centerIn: parent; text: "Retry"; color: "#f1a3a6"; font.pixelSize: 11 }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: weatherCard.refresh()
                    }
                }
            }

            // ---- Footer ---------------------------------------------------
            Text {
                visible: weatherCard.status === "ok"
                text: "Updated " + Qt.formatTime(weatherCard.updated, "hh:mm")
                      + "  \u00b7  " + weatherCard.sourceLabel
                      + "  \u00b7  next refresh in "
                      + Math.floor(weatherCard.refreshIn / 60) + ":"
                      + ("0" + (weatherCard.refreshIn % 60)).slice(-2)
                color: weatherCard.tokMuted
                font.pixelSize: 11
            }
        }
    }

    // Small duration helper (the stage's reduce-motion knob lives on the
    // backend; this card keeps its own micro-transitions motion-safe).
    function durSafe(ms) {
        return os && os.animationSpeed === 0 ? 0 : ms
    }
}
