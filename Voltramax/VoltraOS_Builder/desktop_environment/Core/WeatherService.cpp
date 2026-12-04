#include "WeatherService.h"

#include <QDebug>
#include <QUrlQuery>
#include <QJsonDocument>
#include <QLocale>
#include <QTimer>
#include <cmath>

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Weather Service implementation.
// ============================================================================
// Real HTTP, real parsing, honest failure states. The URL set, the WMO label
// table and the status vocabulary are the lock screen's LockWeather.qml
// contract ported to C++ so both stages speak with one voice.
// ============================================================================

namespace {
constexpr int kRefreshSeconds = 900;    // healthy auto-refresh cadence
constexpr int kTimeoutMs = 15000;       // no reply may hang the pipeline
}

WeatherService::WeatherService(QObject *parent)
    : QObject(parent)
{
    qInfo() << "[VDS-WEATHER] Starting weather service (open-meteo, keyless)...";

    // Neutral, unclaimed starting state: status=loading, numbers are NaN/-1
    // until the first real response lands. The UI renders "--" for those.
    m_refreshTimer = new QTimer(this);
    m_refreshTimer->setInterval(m_updateInterval * 60000);
    connect(m_refreshTimer, &QTimer::timeout, this, &WeatherService::refreshWeather);
    if (m_autoUpdate)
        m_refreshTimer->start();

    // Default policy (locate me) begins fetching immediately; QML refines the
    // policy via setLocationPreferences() when the platform prefs differ.
    resolveLocation();
}

WeatherService::~WeatherService()
{
    ++m_requestGen;   // orphan any in-flight replies
}

// ============================================================================
// Location policy
// ============================================================================

void WeatherService::setLocationPreferences(bool locationEnabled, const QString &pinnedCity)
{
    const QString pinned = pinnedCity.trimmed();
    const bool changed = (locationEnabled != m_locationEnabled) || (pinned != m_pinnedCity);
    m_locationEnabled = locationEnabled;
    m_pinnedCity = pinned;
    if (changed)
        resolveLocation();
    // Unchanged -> the in-flight default fetch already matches the policy.
}

void WeatherService::fetchWeatherData(const QString &location)
{
    m_locationEnabled = true;
    m_pinnedCity = location.trimmed();
    resolveLocation();
}

void WeatherService::refreshWeather()
{
    // Re-resolve the location (same as LockWeather.refresh) so an IP move or
    // a cleared pinned city is picked up, not just new numbers at old coords.
    resolveLocation();
}

void WeatherService::setLocation(double latitude, double longitude, const QString &name)
{
    m_latitude = latitude;
    m_longitude = longitude;
    m_locationName = name.isEmpty()
        ? QStringLiteral("Lat %1, Lon %2").arg(latitude).arg(longitude)
        : name;
    calculateSunTimes(latitude, longitude, QDateTime::currentDateTime());
    emit locationChanged(m_locationName, latitude, longitude);
    loadForecast(latitude, longitude);
}

// ============================================================================
// Pipeline: resolve -> forecast -> (separately) air quality
// ============================================================================

QNetworkRequest WeatherService::makeRequest(const QString &url) const
{
    QNetworkRequest request{QUrl(url)};
    request.setTransferTimeout(kTimeoutMs);
    return request;
}

void WeatherService::resolveLocation()
{
    const int gen = ++m_requestGen;      // previous in-flight replies go stale
    m_status = QStringLiteral("loading");
    m_statusDetail.clear();
    emit weatherChanged();

    // 1) A pinned city wins: real geocoding, no coordinates guessed.
    if (!m_pinnedCity.isEmpty()) {
        m_sourceLabel = QStringLiteral("pinned city");
        const QString url =
            QStringLiteral("https://geocoding-api.open-meteo.com/v1/search"
                           "?count=1&language=en&name=")
            + QString::fromLatin1(QUrl::toPercentEncoding(m_pinnedCity));
        QNetworkReply *reply = m_nam.get(makeRequest(url));
        connect(reply, &QNetworkReply::finished, this, [this, reply, gen]() {
            reply->deleteLater();
            if (gen != m_requestGen)
                return;
            handleGeocodeReply(reply);
        });
        return;
    }

    // 2) No pin: locate me - but only while the platform allows it.
    if (!m_locationEnabled) {
        m_status = QStringLiteral("nocity");
        m_statusDetail = QStringLiteral("Location services are off - set a city in Settings.");
        emit weatherChanged();
        qInfo() << "[VDS-WEATHER] no city pinned and location services off";
        return;
    }

    m_sourceLabel = QStringLiteral("located by IP");
    QNetworkReply *reply = m_nam.get(makeRequest(QStringLiteral("https://ipwho.is/")));
    connect(reply, &QNetworkReply::finished, this, [this, reply, gen]() {
        reply->deleteLater();
        if (gen != m_requestGen)
            return;
        handleIpWhoReply(reply);
    });
}

void WeatherService::handleGeocodeReply(QNetworkReply *reply)
{
    if (reply->error() != QNetworkReply::NoError) {
        const int http = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        fail(http > 0 ? QStringLiteral("service answered %1").arg(http)
                      : reply->errorString());
        return;
    }
    const QJsonObject root = QJsonDocument::fromJson(reply->readAll()).object();
    const QJsonArray results = root.value(QStringLiteral("results")).toArray();
    if (results.isEmpty()) {
        fail(QStringLiteral("no place called \"%1\"").arg(m_pinnedCity));
        return;
    }
    const QJsonObject place = results.at(0).toObject();
    m_locationName = m_pinnedCity;
    m_countryName = place.value(QStringLiteral("country")).toString();
    loadForecast(place.value(QStringLiteral("latitude")).toDouble(),
                 place.value(QStringLiteral("longitude")).toDouble());
}

void WeatherService::handleIpWhoReply(QNetworkReply *reply)
{
    if (reply->error() != QNetworkReply::NoError) {
        const int http = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        fail(http > 0 ? QStringLiteral("service answered %1").arg(http)
                      : reply->errorString());
        return;
    }
    const QJsonObject json = QJsonDocument::fromJson(reply->readAll()).object();
    if (json.value(QStringLiteral("success")).toBool(false) == false) {
        fail(QStringLiteral("could not locate this network"));
        return;
    }
    m_locationName = json.value(QStringLiteral("city")).toString().isEmpty()
        ? QStringLiteral("Current location")
        : json.value(QStringLiteral("city")).toString();
    m_countryName = json.value(QStringLiteral("country")).toString();
    loadForecast(json.value(QStringLiteral("latitude")).toDouble(),
                 json.value(QStringLiteral("longitude")).toDouble());
}

void WeatherService::loadForecast(double latitude, double longitude)
{
    m_latitude = latitude;
    m_longitude = longitude;
    const int gen = m_requestGen;

    // Same request as LockWeather: one call yields current + hourly + daily.
    const QString url =
        QStringLiteral("https://api.open-meteo.com/v1/forecast?latitude=%1&longitude=%2"
                       "&current=temperature_2m,relative_humidity_2m,apparent_temperature,"
                       "is_day,weather_code,surface_pressure,wind_speed_10m,"
                       "wind_direction_10m,precipitation,uv_index"
                       "&hourly=temperature_2m,weather_code,is_day,precipitation_probability"
                       "&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,weather_code"
                       "&forecast_days=7&timezone=auto")
            .arg(latitude)
            .arg(longitude);

    QNetworkReply *reply = m_nam.get(makeRequest(url));
    connect(reply, &QNetworkReply::finished, this, [this, reply, gen]() {
        reply->deleteLater();
        if (gen != m_requestGen)
            return;
        handleForecastReply(reply);
    });
}

void WeatherService::handleForecastReply(QNetworkReply *reply)
{
    if (reply->error() != QNetworkReply::NoError) {
        const int http = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        fail(http > 0 ? QStringLiteral("service answered %1").arg(http)
                      : reply->errorString());
        return;
    }

    const QJsonObject root = QJsonDocument::fromJson(reply->readAll()).object();
    const QJsonObject cur = root.value(QStringLiteral("current")).toObject();
    if (cur.isEmpty()) {
        fail(QStringLiteral("forecast data missing"));
        return;
    }

    // ---- current block: every field is straight from the response ----------
    m_currentTemperature = cur.value(QStringLiteral("temperature_2m")).toDouble(std::nan(""));
    m_feelsLike = cur.value(QStringLiteral("apparent_temperature")).toDouble(std::nan(""));
    m_humidity = cur.value(QStringLiteral("relative_humidity_2m")).toInt(-1);
    m_windSpeed = cur.value(QStringLiteral("wind_speed_10m")).toDouble(-1.0);
    m_windDirection = cur.value(QStringLiteral("wind_direction_10m")).toInt(-1);
    m_precipitation = cur.value(QStringLiteral("precipitation")).toDouble(-1.0);
    m_uvIndex = cur.value(QStringLiteral("uv_index")).toInt(-1);
    m_weatherCode = cur.value(QStringLiteral("weather_code")).toInt(-1);
    m_isDay = cur.value(QStringLiteral("is_day")).toInt(1) == 1;
    m_localTime = cur.value(QStringLiteral("time")).toString().mid(11, 5);
    m_timezone = root.value(QStringLiteral("timezone")).toString();

    const QVariantMap described = describeCode(m_weatherCode, m_isDay);
    m_label = described.value(QStringLiteral("label")).toString();
    m_weatherType = described.value(QStringLiteral("type")).toString();

    // ---- day envelope + sun times come from the same response ---------------
    const QJsonObject daily = root.value(QStringLiteral("daily")).toObject();
    m_todayMax = daily.value(QStringLiteral("temperature_2m_max")).toArray()
                     .takeAt(0).toDouble(std::nan(""));
    m_todayMin = daily.value(QStringLiteral("temperature_2m_min")).toArray()
                     .takeAt(0).toDouble(std::nan(""));
    m_sunriseTime = daily.value(QStringLiteral("sunrise")).toArray()
                        .takeAt(0).toString().mid(11, 5);
    m_sunsetTime = daily.value(QStringLiteral("sunset")).toArray()
                       .takeAt(0).toString().mid(11, 5);
    if (m_sunriseTime.isEmpty() || m_sunsetTime.isEmpty()) {
        // Fallback: real solar astronomy for these coordinates (Cooper's
        // equation) - still a calculation, never a placeholder.
        calculateSunTimes(m_latitude, m_longitude, QDateTime::currentDateTime());
    }

    buildHourlyStrip(root.value(QStringLiteral("hourly")).toObject());
    buildDailyStrip(daily);

    m_fetched = true;
    m_refreshIn = kRefreshSeconds;
    m_status = QStringLiteral("ok");
    m_statusDetail.clear();
    validateWeatherData();
    updateAnimationSet(m_weatherType);

    emit weatherChanged();
    emit forecastUpdated();
    emit sunTimesChanged(m_sunriseTime, m_sunsetTime);
    emit locationChanged(m_locationName, m_latitude, m_longitude);
    emit weatherDataFetched(getFullWeatherReport());
    qInfo() << "[VDS-WEATHER] ok |" << m_locationName << "|" << m_currentTemperature
            << "C, feels" << m_feelsLike << "C |" << m_label << "| code" << m_weatherCode;

    // Air quality is a second, independent endpoint: it may fail without
    // invalidating the weather above.
    fetchAirQuality(m_latitude, m_longitude);
}

void WeatherService::fetchAirQuality(double latitude, double longitude)
{
    const int gen = m_requestGen;
    const QString url =
        QStringLiteral("https://air-quality-api.open-meteo.com/v1/air-quality"
                       "?latitude=%1&longitude=%2&current=us_aqi,pm2_5&timezone=auto")
            .arg(latitude)
            .arg(longitude);
    QNetworkReply *reply = m_nam.get(makeRequest(url));
    connect(reply, &QNetworkReply::finished, this, [this, reply, gen]() {
        reply->deleteLater();
        if (gen != m_requestGen)
            return;
        if (reply->error() != QNetworkReply::NoError) {
            m_airQualityIndex = -1;   // unknown, explicitly not invented
            emit airQualityChanged(-1);
            emit weatherChanged();
            qWarning() << "[VDS-WEATHER] air quality unavailable:"
                       << reply->errorString();
            return;
        }
        const QJsonObject cur =
            QJsonDocument::fromJson(reply->readAll()).object()
                .value(QStringLiteral("current")).toObject();
        if (cur.isEmpty() || !cur.contains(QStringLiteral("us_aqi"))) {
            m_airQualityIndex = -1;
            emit airQualityChanged(-1);
            emit weatherChanged();
            return;
        }
        m_airQualityIndex = cur.value(QStringLiteral("us_aqi")).toInt(-1);
        emit airQualityChanged(m_airQualityIndex);
        emit weatherChanged();
        qInfo() << "[VDS-WEATHER] US AQI:" << m_airQualityIndex;
    });
}

void WeatherService::fail(const QString &reason)
{
    m_status = QStringLiteral("error");
    m_statusDetail = reason;
    emit weatherChanged();
    emit errorOccurred(reason);
    qWarning() << "[VDS-WEATHER] fetch failed:" << reason;
}

// ============================================================================
// WMO table - identical wording to LockWeather.describeCode
// ============================================================================

QVariantMap WeatherService::describeCode(int weatherCode, bool isDay) const
{
    QVariantMap out;
    auto put = [&out](const QString &label, const QString &type) {
        out.insert(QStringLiteral("label"), label);
        out.insert(QStringLiteral("type"), type);
    };

    switch (weatherCode) {
    case 0:  put(isDay ? QStringLiteral("Clear") : QStringLiteral("Clear night"),
                 QStringLiteral("clear")); break;
    case 1:  put(QStringLiteral("Mainly clear"),    QStringLiteral("clear")); break;
    case 2:  put(QStringLiteral("Partly cloudy"),   QStringLiteral("cloud")); break;
    case 3:  put(QStringLiteral("Overcast"),        QStringLiteral("cloud")); break;
    case 45: put(QStringLiteral("Fog"),             QStringLiteral("fog")); break;
    case 48: put(QStringLiteral("Depositing rime fog"), QStringLiteral("fog")); break;
    case 51: put(QStringLiteral("Light drizzle"),   QStringLiteral("rain")); break;
    case 53: put(QStringLiteral("Moderate drizzle"), QStringLiteral("rain")); break;
    case 55: put(QStringLiteral("Dense drizzle"),   QStringLiteral("rain")); break;
    case 56: put(QStringLiteral("Freezing drizzle"), QStringLiteral("rain")); break;
    case 57: put(QStringLiteral("Dense freezing drizzle"), QStringLiteral("rain")); break;
    case 61: put(QStringLiteral("Slight rain"),     QStringLiteral("rain")); break;
    case 63: put(QStringLiteral("Moderate rain"),   QStringLiteral("rain")); break;
    case 65: put(QStringLiteral("Heavy rain"),      QStringLiteral("rain")); break;
    case 66: put(QStringLiteral("Freezing rain"),   QStringLiteral("rain")); break;
    case 67: put(QStringLiteral("Heavy freezing rain"), QStringLiteral("rain")); break;
    case 71: put(QStringLiteral("Slight snow"),     QStringLiteral("snow")); break;
    case 73: put(QStringLiteral("Moderate snow"),   QStringLiteral("snow")); break;
    case 75: put(QStringLiteral("Heavy snow"),      QStringLiteral("snow")); break;
    case 77: put(QStringLiteral("Snow grains"),     QStringLiteral("snow")); break;
    case 80: put(QStringLiteral("Slight rain showers"),  QStringLiteral("rain")); break;
    case 81: put(QStringLiteral("Moderate rain showers"), QStringLiteral("rain")); break;
    case 82: put(QStringLiteral("Violent rain showers"),  QStringLiteral("rain")); break;
    case 85: put(QStringLiteral("Slight snow showers"),   QStringLiteral("snow")); break;
    case 86: put(QStringLiteral("Heavy snow showers"),    QStringLiteral("snow")); break;
    case 95: put(QStringLiteral("Thunderstorm"),     QStringLiteral("thunderstorm")); break;
    case 96: put(QStringLiteral("Thunderstorm with hail"), QStringLiteral("thunderstorm")); break;
    case 99: put(QStringLiteral("Thunderstorm with heavy hail"), QStringLiteral("thunderstorm")); break;
    default:
        // Outside the published table: say Unknown, pick the least
        // assumptive wallpaper family rather than guessing a condition.
        put(QStringLiteral("Unknown"), QStringLiteral("cloud"));
        break;
    }
    return out;
}

// ============================================================================
// Wallpaper family: WMO type + the stage tints (night / golden hour)
// ============================================================================

QString WeatherService::wallpaperType() const
{
    if (m_status != QLatin1String("ok"))
        return m_weatherType;      // loading/error -> last known family (neutral)

    const auto toMinutes = [](const QString &hhmm) -> int {
        if (hhmm.size() < 5)
            return -1;
        return hhmm.left(2).toInt() * 60 + hhmm.mid(3, 2).toInt();
    };

    // A clear night gets the night palette; rain stays rain after dark.
    if (!m_isDay && m_weatherType == QLatin1String("clear"))
        return QStringLiteral("night");

    // Golden hour, computed from the real sunrise/sunset of this location
    // against the location's own local time (both come from the response).
    if (m_weatherType == QLatin1String("clear") ||
        m_weatherType == QLatin1String("cloud")) {
        const int now = toMinutes(m_localTime);
        const int rise = toMinutes(m_sunriseTime);
        const int set = toMinutes(m_sunsetTime);
        if (now >= 0 && ((rise >= 0 && now >= rise - 20 && now <= rise + 40) ||
                         (set >= 0 && now >= set - 30 && now <= set + 45)))
            return QStringLiteral("sunset");
    }
    return m_weatherType;
}

// ============================================================================
// Strips
// ============================================================================

void WeatherService::buildHourlyStrip(const QJsonObject &hourly)
{
    QVariantList out;
    const QJsonArray times = hourly.value(QStringLiteral("time")).toArray();
    if (times.isEmpty()) {
        m_hourlyStrip = out;
        return;
    }
    const QJsonArray temps = hourly.value(QStringLiteral("temperature_2m")).toArray();
    const QJsonArray codes = hourly.value(QStringLiteral("weather_code")).toArray();
    const QJsonArray days = hourly.value(QStringLiteral("is_day")).toArray();
    const QJsonArray pops = hourly.value(QStringLiteral("precipitation_probability")).toArray();

    // Start at the location's current local hour (the response is
    // timezone=auto, so index 0 is local midnight).
    int idx = 0;
    if (m_localTime.size() >= 2)
        idx = m_localTime.left(2).toInt();
    if (idx < 0 || idx >= times.size())
        idx = 0;

    for (int i = idx; i < times.size() && out.size() < 12; ++i) {
        QVariantMap slot;
        slot.insert(QStringLiteral("t"), times.at(i).toString().mid(11, 5));
        slot.insert(QStringLiteral("temp"), temps.at(i).toDouble(std::nan("")));
        const int code = codes.at(i).toInt(-1);
        const bool day = days.at(i).toInt(1) == 1;
        slot.insert(QStringLiteral("code"), code);
        slot.insert(QStringLiteral("isDay"), day);
        slot.insert(QStringLiteral("label"), describeCode(code, day)
                                                 .value(QStringLiteral("label")));
        slot.insert(QStringLiteral("pop"),
                    pops.at(i).toInt(-1));   // -1: not reported, shown as such
        out.append(slot);
    }
    m_hourlyStrip = out;
}

void WeatherService::buildDailyStrip(const QJsonObject &daily)
{
    QVariantList out;
    const QJsonArray times = daily.value(QStringLiteral("time")).toArray();
    if (times.isEmpty()) {
        m_forecast = out;
        return;
    }
    const QJsonArray his = daily.value(QStringLiteral("temperature_2m_max")).toArray();
    const QJsonArray los = daily.value(QStringLiteral("temperature_2m_min")).toArray();
    const QJsonArray codes = daily.value(QStringLiteral("weather_code")).toArray();

    for (int i = 0; i < times.size() && out.size() < 7; ++i) {
        const QString iso = times.at(i).toString();
        // Real Date from the ISO day, so weekday names are never hardcoded.
        const QDate date(QDate::fromString(iso.left(10), Qt::ISODate));
        QVariantMap day;
        day.insert(QStringLiteral("day"),
                   i == 0 ? QStringLiteral("Today") : date.toString(QStringLiteral("ddd")));
        day.insert(QStringLiteral("date"), iso);
        day.insert(QStringLiteral("hi"), his.at(i).toDouble(std::nan("")));
        day.insert(QStringLiteral("lo"), los.at(i).toDouble(std::nan("")));
        const int code = codes.at(i).toInt(-1);
        day.insert(QStringLiteral("code"), code);
        day.insert(QStringLiteral("label"),
                   describeCode(code, true).value(QStringLiteral("label")));
        out.append(day);
    }
    m_forecast = out;
}

// ============================================================================
// Report / strings
// ============================================================================

QString WeatherService::getCurrentWeather()
{
    if (m_status == QLatin1String("nocity"))
        return QStringLiteral("no weather location set");
    if (m_status == QLatin1String("loading"))
        return QStringLiteral("weather is still loading");
    if (m_status == QLatin1String("error"))
        return QStringLiteral("weather unavailable: %1").arg(m_statusDetail);
    if (!m_fetched)
        return QStringLiteral("weather unavailable");

    const QString temp = QString::number(m_currentTemperature, 'f', 0);
    const QString feels = std::isnan(m_feelsLike)
        ? QStringLiteral("--")
        : QString::number(m_feelsLike, 'f', 0);
    return QStringLiteral("%1 C, %2, feels like %3 C, %4% humidity, %5 km/h wind")
        .arg(temp, m_label, feels)
        .arg(m_humidity)
        .arg(m_windSpeed, 0, 'f', 0);
}

QVariantMap WeatherService::getFullWeatherReport() const
{
    QVariantMap report;
    report.insert(QStringLiteral("status"), m_status);
    report.insert(QStringLiteral("statusDetail"), m_statusDetail);
    report.insert(QStringLiteral("temperature"), m_currentTemperature);
    report.insert(QStringLiteral("feelsLike"), m_feelsLike);
    report.insert(QStringLiteral("humidity"), m_humidity);
    report.insert(QStringLiteral("windSpeed"), m_windSpeed);
    report.insert(QStringLiteral("windDirection"), m_windDirection);
    report.insert(QStringLiteral("precipitation"), m_precipitation);
    report.insert(QStringLiteral("uvIndex"), m_uvIndex);
    report.insert(QStringLiteral("weatherCode"), m_weatherCode);
    report.insert(QStringLiteral("label"), m_label);
    report.insert(QStringLiteral("weatherType"), m_weatherType);
    report.insert(QStringLiteral("wallpaperType"), wallpaperType());
    report.insert(QStringLiteral("isDay"), m_isDay);
    report.insert(QStringLiteral("location"), m_locationName);
    report.insert(QStringLiteral("country"), m_countryName);
    report.insert(QStringLiteral("source"), m_sourceLabel);
    report.insert(QStringLiteral("latitude"), m_latitude);
    report.insert(QStringLiteral("longitude"), m_longitude);
    report.insert(QStringLiteral("timezone"), m_timezone);
    report.insert(QStringLiteral("sunrise"), m_sunriseTime);
    report.insert(QStringLiteral("sunset"), m_sunsetTime);
    report.insert(QStringLiteral("todayMax"), m_todayMax);
    report.insert(QStringLiteral("todayMin"), m_todayMin);
    report.insert(QStringLiteral("airQualityIndex"), m_airQualityIndex);
    report.insert(QStringLiteral("airQualityCategory"),
                  m_airQualityIndex >= 0 ? airQualityCategory(m_airQualityIndex)
                                         : QStringLiteral("unknown"));
    report.insert(QStringLiteral("forecast"), m_forecast);
    report.insert(QStringLiteral("hourly"), m_hourlyStrip);
    report.insert(QStringLiteral("animations"), m_weatherAnimations);
    report.insert(QStringLiteral("season"), detectSeason(m_latitude, QDateTime::currentDateTime()));
    return report;
}

QVariantMap WeatherService::getDayForecast(int dayIndex) const
{
    if (dayIndex < 0 || dayIndex >= m_forecast.size())
        return {};
    return m_forecast.at(dayIndex).toMap();
}

QVariantMap WeatherService::getLocationInfo() const
{
    QVariantMap info;
    info.insert(QStringLiteral("latitude"), m_latitude);
    info.insert(QStringLiteral("longitude"), m_longitude);
    info.insert(QStringLiteral("season"), detectSeason(m_latitude, QDateTime::currentDateTime()));
    info.insert(QStringLiteral("timezone"), m_timezone);
    info.insert(QStringLiteral("country"), m_countryName);
    info.insert(QStringLiteral("location"), m_locationName);
    info.insert(QStringLiteral("isNight"), !m_isDay);
    return info;
}

// ============================================================================
// Air quality text (only meaningful with a real index)
// ============================================================================

QString WeatherService::airQualityDescription(int aqi) const
{
    if (aqi < 0)
        return QStringLiteral("Air quality: unknown (no reading).");
    if (aqi <= 50) return QStringLiteral("Air quality is good. Enjoy the outdoors!");
    if (aqi <= 100) return QStringLiteral("Air quality is acceptable. Some pollutants may be concerning.");
    if (aqi <= 150) return QStringLiteral("Sensitive groups may experience health effects.");
    if (aqi <= 200) return QStringLiteral("Everyone may begin to experience health effects.");
    return QStringLiteral("Health alert: Air quality is hazardous.");
}

QString WeatherService::airQualityCategory(int aqi) const
{
    if (aqi < 0) return QStringLiteral("unknown");
    if (aqi <= 50) return QStringLiteral("Good");
    if (aqi <= 100) return QStringLiteral("Moderate");
    if (aqi <= 150) return QStringLiteral("Unhealthy (Sensitive Groups)");
    if (aqi <= 200) return QStringLiteral("Unhealthy");
    if (aqi <= 300) return QStringLiteral("Very Unhealthy");
    return QStringLiteral("Hazardous");
}

// ============================================================================
// Wallpaper art sets - configuration for the QML particle engines, keyed off
// the real weather family (not a source of weather data itself).
// ============================================================================

QVariantList WeatherService::selectWeatherAnimations(const QString &weatherType)
{
    QVariantList animations;
    auto add = [&animations](const char *name, const char *type, double intensity,
                             double speed, const char *color) {
        animations.append(QVariantMap{
            {QStringLiteral("name"),  QString::fromLatin1(name)},
            {QStringLiteral("type"),  QString::fromLatin1(type)},
            {QStringLiteral("intensity"), intensity},
            {QStringLiteral("speed"), speed},
            {QStringLiteral("color"), QString::fromLatin1(color)},
        });
    };

    if (weatherType == QLatin1String("rain")) {
        add("rain_particles", "particle", 0.8, 2.0, "#4a90d9");
        add("cloud_layer", "cloud", 0.5, 0.3, "#5a6a7a");
    } else if (weatherType == QLatin1String("snow")) {
        add("snowflake_fall", "particle", 0.9, 0.8, "#e8f0fe");
        add("drift_effect", "drift", 0.4, 0.5, "#c0d4f0");
    } else if (weatherType == QLatin1String("clear")) {
        add("sun_glow", "glow", 0.7, 0.5, "#ffd700");
        add("light_shafts", "light", 0.5, 0.3, "#fff8e1");
    } else if (weatherType == QLatin1String("cloud")) {
        add("cloud_movement", "cloud", 0.6, 0.4, "#94a3b8");
        add("sun_cloud_filter", "light", 0.3, 0.2, "#b0c4de");
    } else if (weatherType == QLatin1String("fog")) {
        add("fog_bank", "fog", 0.7, 0.2, "#cbd5e1");
    } else if (weatherType == QLatin1String("thunderstorm")) {
        add("lightning_flash", "lightning", 0.9, 1.0, "#ffff00");
        add("heavy_rain", "particle", 1.0, 3.0, "#2d5f8a");
        add("dark_cloud", "cloud", 0.8, 0.6, "#1a1a2e");
    } else if (weatherType == QLatin1String("night")) {
        add("star_field", "particle", 0.7, 0.1, "#ffffff");
        add("moon_glow", "glow", 0.6, 0.3, "#e0e0ff");
    }

    m_weatherAnimations = animations;
    m_currentAnimationSet = weatherType;
    emit weatherAnimationSelected(weatherType);
    return animations;
}

void WeatherService::updateAnimationSet(const QString &weatherType)
{
    selectWeatherAnimations(weatherType);
}

// ============================================================================
// Sun maths - real astronomy, used when the API's daily block is absent
// ============================================================================

void WeatherService::calculateSunTimes(double latitude, double longitude, const QDateTime &date)
{
    Q_UNUSED(longitude);
    const int dayOfYear = date.date().dayOfYear();
    const double declination = calculateSolarDeclination(static_cast<double>(dayOfYear));
    const double latRad = latitude * M_PI / 180.0;
    const double cosHourAngle = -tan(latRad) * tan(declination * M_PI / 180.0);

    if (qAbs(cosHourAngle) > 1.0) {
        // Polar day / polar night: honest, no fabricated clock time.
        m_sunriseTime = cosHourAngle < -1.0 ? QStringLiteral("24h daylight")
                                            : QStringLiteral("24h darkness");
        m_sunsetTime = m_sunriseTime;
    } else {
        const double hourAngle = qAcos(cosHourAngle) * 180.0 / M_PI;
        m_sunriseTime = formatTime(12.0 - hourAngle / 15.0, 0);
        m_sunsetTime = formatTime(12.0 + hourAngle / 15.0, 0);
    }
    emit sunTimesChanged(m_sunriseTime, m_sunsetTime);
}

double WeatherService::calculateSolarDeclination(double dayOfYear)
{
    // Cooper's equation, in degrees.
    const double gamma = 2.0 * M_PI / 365.0 * (dayOfYear - 1);
    return (0.006918 - 0.399912 * cos(gamma) + 0.070257 * sin(gamma)
            - 0.006758 * cos(2 * gamma) + 0.000907 * sin(2 * gamma)
            - 0.002697 * cos(3 * gamma) + 0.00148 * sin(3 * gamma)) * 180.0 / M_PI;
}

QString WeatherService::formatTime(double hour, double minute)
{
    int h = static_cast<int>(hour);
    int m = static_cast<int>(minute);
    if (m >= 60) { h += m / 60; m = m % 60; }
    if (h < 0) h += 24;
    h = h % 24;
    return QStringLiteral("%1:%2").arg(h, 2, 10, QChar('0')).arg(m, 2, 10, QChar('0'));
}

QString WeatherService::detectSeason(double latitude, const QDateTime &date) const
{
    const int month = date.date().month();
    bool northernSpring, northernSummer, northernAutumn;
    if (latitude >= 23.5) {
        // Tropics: wet/dry rather than four seasons, expressed as the
        // calendar seasons the northern half of the globe uses.
        northernSpring = (month >= 3 && month <= 5);
        northernSummer = (month >= 6 && month <= 8);
        northernAutumn = (month >= 9 && month <= 11);
    } else if (latitude <= -23.5) {
        northernSpring = (month >= 9 && month <= 11);
        northernSummer = (month >= 12 || month <= 2);
        northernAutumn = (month >= 3 && month <= 5);
    } else {
        northernSpring = (month >= 3 && month <= 5);
        northernSummer = (month >= 6 && month <= 8);
        northernAutumn = (month >= 9 && month <= 11);
    }
    if (northernSpring) return QStringLiteral("spring");
    if (northernSummer) return QStringLiteral("summer");
    if (northernAutumn) return QStringLiteral("autumn");
    return QStringLiteral("winter");
}

bool WeatherService::isNightTime() const
{
    return !m_isDay;
}

// ============================================================================
// Settings + validation
// ============================================================================

void WeatherService::autoUpdateWeather(bool enable)
{
    m_autoUpdate = enable;
    if (m_autoUpdate)
        m_refreshTimer->start();
    else
        m_refreshTimer->stop();
    qInfo() << "[VDS-WEATHER] auto-update" << (enable ? "on" : "off");
}

void WeatherService::setUpdateInterval(int minutes)
{
    m_updateInterval = qBound(5, minutes, 120);
    m_refreshTimer->setInterval(m_updateInterval * 60000);
    if (m_autoUpdate)
        m_refreshTimer->start();
    qInfo() << "[VDS-WEATHER] refresh every" << m_updateInterval << "min";
}

void WeatherService::validateWeatherData()
{
    // Clamp what arrived; never manufacture what did not (NaN/-1 pass through
    // so the UI can render an honest "--").
    if (!std::isnan(m_currentTemperature))
        m_currentTemperature = qBound(-90.0, m_currentTemperature, 60.0);
    if (!std::isnan(m_feelsLike))
        m_feelsLike = qBound(-100.0, m_feelsLike, 70.0);
    if (m_humidity >= 0)
        m_humidity = qBound(0, m_humidity, 100);
    if (m_windSpeed >= 0.0)
        m_windSpeed = qBound(0.0, m_windSpeed, 400.0);
    if (m_uvIndex >= 0)
        m_uvIndex = qBound(0, m_uvIndex, 20);
    if (m_airQualityIndex >= 0)
        m_airQualityIndex = qBound(0, m_airQualityIndex, 500);
}
