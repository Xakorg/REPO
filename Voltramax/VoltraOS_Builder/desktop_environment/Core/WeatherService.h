#ifndef WEATHERSERVICE_H
#define WEATHERSERVICE_H

#include <QObject>
#include <QString>
#include <QVariantMap>
#include <QVariantList>
#include <QTimer>
#include <QDateTime>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QJsonObject>
#include <QJsonArray>
#include <cmath>            // std::nan for the honest "not loaded yet" state

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Weather Service
// ============================================================================
//
// The desktop's weather source. Every number it publishes comes from a real
// HTTP response - there is no simulated path, no seeded fallback and no API
// key:
//
//   geolocation  https://ipwho.is/                            (locate me)
//   city lookup  https://geocoding-api.open-meteo.com/v1/search
//   forecast     https://api.open-meteo.com/v1/forecast
//                current block: temp, feels-like, humidity, wind speed and
//                direction, precipitation, pressure, UV, is_day, WMO code;
//                the hourly strip and today's sunrise/sunset and min/max.
//   air quality  https://air-quality-api.open-meteo.com/v1/air-quality
//                (real US AQI + PM2.5; on failure the index reads -1 =
//                "unknown", never a made-up number)
//
// Location policy mirrors LockWeather.qml exactly: the pinned city
// (VoltraSystem::weatherCity, passed in by QML through
// setLocationPreferences) wins; empty means "locate me", which is refused
// honestly with status "nocity" while location services are off. The same
// WMO code table and label strings are used on both stages so the lock
// screen and the desktop never disagree about the weather.
//
// status: loading | ok | nocity | error   (statusDetail carries the reason)
// ============================================================================
// ----------------------------------------------------------------------------

class WeatherService : public QObject
{
    Q_OBJECT

    // ---- honest pipeline state --------------------------------------------
    Q_PROPERTY(QString status READ status NOTIFY weatherChanged)
    Q_PROPERTY(QString statusDetail READ statusDetail NOTIFY weatherChanged)
    Q_PROPERTY(bool fetched READ fetched NOTIFY weatherChanged)
    Q_PROPERTY(int refreshIn READ refreshIn NOTIFY weatherChanged)

    // ---- current conditions (open-meteo `current` block) -------------------
    Q_PROPERTY(double currentTemperature READ currentTemperature NOTIFY weatherChanged)
    Q_PROPERTY(double feelsLike READ feelsLike NOTIFY weatherChanged)
    Q_PROPERTY(int humidity READ humidity NOTIFY weatherChanged)
    Q_PROPERTY(double windSpeed READ windSpeed NOTIFY weatherChanged)
    Q_PROPERTY(int windDirection READ windDirection NOTIFY weatherChanged)
    Q_PROPERTY(double precipitation READ precipitation NOTIFY weatherChanged)
    Q_PROPERTY(int uvIndex READ uvIndex NOTIFY weatherChanged)
    Q_PROPERTY(int weatherCode READ weatherCode NOTIFY weatherChanged)
    Q_PROPERTY(QString label READ label NOTIFY weatherChanged)          // "Partly cloudy"
    Q_PROPERTY(bool isDay READ isDay NOTIFY weatherChanged)

    // ---- wallpaper families ------------------------------------------------
    // weatherType: WMO family (clear | cloud | fog | rain | snow |
    // thunderstorm). wallpaperType adds the stage tints the wallpaper wants:
    // "night" for a clear night, "sunset" inside the golden window around the
    // real sunset time.
    Q_PROPERTY(QString weatherType READ weatherType NOTIFY weatherChanged)
    Q_PROPERTY(QString wallpaperType READ wallpaperType NOTIFY weatherChanged)

    // ---- place -------------------------------------------------------------
    Q_PROPERTY(QString locationName READ locationName NOTIFY weatherChanged)
    Q_PROPERTY(QString countryName READ countryName NOTIFY weatherChanged)
    Q_PROPERTY(QString sourceLabel READ sourceLabel NOTIFY weatherChanged)  // "pinned city" | "located by IP"
    Q_PROPERTY(double latitude READ latitude NOTIFY weatherChanged)
    Q_PROPERTY(double longitude READ longitude NOTIFY weatherChanged)

    // ---- sun + day envelope ------------------------------------------------
    Q_PROPERTY(QString sunriseTime READ sunriseTime NOTIFY weatherChanged)
    Q_PROPERTY(QString sunsetTime READ sunsetTime NOTIFY weatherChanged)
    Q_PROPERTY(double todayMax READ todayMax NOTIFY weatherChanged)
    Q_PROPERTY(double todayMin READ todayMin NOTIFY weatherChanged)

    // ---- air quality (real US AQI, -1 when unknown) ------------------------
    Q_PROPERTY(int airQualityIndex READ airQualityIndex NOTIFY weatherChanged)

    // ---- strips ------------------------------------------------------------
    Q_PROPERTY(QVariantList forecast READ forecast NOTIFY weatherChanged)        // 7 days
    Q_PROPERTY(QVariantList hourlyStrip READ hourlyStrip NOTIFY weatherChanged)  // next 12 h
    Q_PROPERTY(QVariantList weatherAnimations READ weatherAnimations NOTIFY weatherChanged)

public:
    explicit WeatherService(QObject *parent = nullptr);
    ~WeatherService() override;

    // ---- accessors ---------------------------------------------------------
    QString status() const { return m_status; }
    QString statusDetail() const { return m_statusDetail; }
    bool fetched() const { return m_fetched; }
    int refreshIn() const { return m_refreshIn; }

    double currentTemperature() const { return m_currentTemperature; }
    double feelsLike() const { return m_feelsLike; }
    int humidity() const { return m_humidity; }
    double windSpeed() const { return m_windSpeed; }
    int windDirection() const { return m_windDirection; }
    double precipitation() const { return m_precipitation; }
    int uvIndex() const { return m_uvIndex; }
    int weatherCode() const { return m_weatherCode; }
    QString label() const { return m_label; }
    bool isDay() const { return m_isDay; }

    QString weatherType() const { return m_weatherType; }
    QString wallpaperType() const;

    QString locationName() const { return m_locationName; }
    QString countryName() const { return m_countryName; }
    QString sourceLabel() const { return m_sourceLabel; }
    double latitude() const { return m_latitude; }
    double longitude() const { return m_longitude; }

    QString sunriseTime() const { return m_sunriseTime; }
    QString sunsetTime() const { return m_sunsetTime; }
    double todayMax() const { return m_todayMax; }
    double todayMin() const { return m_todayMin; }

    int airQualityIndex() const { return m_airQualityIndex; }

    QVariantList forecast() const { return m_forecast; }
    QVariantList hourlyStrip() const { return m_hourlyStrip; }
    QVariantList weatherAnimations() const { return m_weatherAnimations; }

    // ---- location policy (called from QML with the platform's real values) --
    // locationEnabled = VoltraSystem::locationServices,
    // pinnedCity      = VoltraSystem::weatherCity ("" = locate me).
    // Refetches only when the preference actually changed.
    Q_INVOKABLE void setLocationPreferences(bool locationEnabled, const QString &pinnedCity);

    // ---- fetch entry points -------------------------------------------------
    // "" refreshes the current policy; a name pins that city and refetches.
    Q_INVOKABLE void fetchWeatherData(const QString &location = QString());
    Q_INVOKABLE void refreshWeather();
    Q_INVOKABLE void setLocation(double latitude, double longitude, const QString &name);

    // ---- data access ---------------------------------------------------------
    Q_INVOKABLE QString getCurrentWeather();
    Q_INVOKABLE QVariantMap getFullWeatherReport() const;
    Q_INVOKABLE QVariantMap getDayForecast(int dayIndex) const;

    // ---- WMO table (shared with the lock screen's wording) -------------------
    // Returns {label, type} - "Unknown"/"cloud" outside the published table
    // rather than a guess.
    Q_INVOKABLE QVariantMap describeCode(int weatherCode, bool isDay) const;

    // ---- wallpaper art sets (art configuration derived from the real type) ----
    Q_INVOKABLE QVariantList selectWeatherAnimations(const QString &weatherType);

    // ---- sun maths (fallback when the API's daily block is missing, and for
    //      getLocationInfo) - real astronomy, no look-up table ------------------
    Q_INVOKABLE void calculateSunTimes(double latitude, double longitude, const QDateTime &date);
    Q_INVOKABLE QString detectSeason(double latitude, const QDateTime &date) const;
    Q_INVOKABLE QVariantMap getLocationInfo() const;
    Q_INVOKABLE bool isNightTime() const;

    // ---- air quality text (meaningful only while airQualityIndex >= 0) -------
    Q_INVOKABLE QString airQualityDescription(int aqi) const;
    Q_INVOKABLE QString airQualityCategory(int aqi) const;

    // ---- refresh control ------------------------------------------------------
    Q_INVOKABLE void autoUpdateWeather(bool enable);
    Q_INVOKABLE int updateInterval() const { return m_updateInterval; }
    Q_INVOKABLE void setUpdateInterval(int minutes);

signals:
    void weatherChanged();
    void forecastUpdated();
    void locationChanged(const QString &name, double lat, double lon);
    void weatherAnimationSelected(const QString &animation);
    void airQualityChanged(int aqi);
    void sunTimesChanged(const QString &sunrise, const QString &sunset);
    void weatherDataFetched(const QVariantMap &data);
    void errorOccurred(const QString &error);

private:
    // ---- pipeline ------------------------------------------------------------
    void resolveLocation();
    void loadForecast(double latitude, double longitude);
    void handleGeocodeReply(QNetworkReply *reply);
    void handleIpWhoReply(QNetworkReply *reply);
    void handleForecastReply(QNetworkReply *reply);
    void fetchAirQuality(double latitude, double longitude);
    void fail(const QString &reason);
    QNetworkRequest makeRequest(const QString &url) const;

    // ---- parsing helpers -------------------------------------------------------
    void buildHourlyStrip(const QJsonObject &hourly);
    void buildDailyStrip(const QJsonObject &daily);
    void updateAnimationSet(const QString &weatherType);
    void validateWeatherData();
    static QString formatTime(double hour, double minute);
    static double calculateSolarDeclination(double dayOfYear);

    // ---- network ---------------------------------------------------------------
    QNetworkAccessManager m_nam;
    int m_requestGen = 0;      // stale replies (older generation) are dropped

    // ---- place & policy ----------------------------------------------------------
    bool m_locationEnabled = true;
    QString m_pinnedCity;
    QString m_locationName;
    QString m_countryName;
    QString m_sourceLabel;         // "pinned city" | "located by IP"
    QString m_timezone;
    double m_latitude = 0.0;
    double m_longitude = 0.0;

    // ---- pipeline state ------------------------------------------------------------
    QString m_status = QStringLiteral("loading");
    QString m_statusDetail;
    bool m_fetched = false;
    int m_refreshIn = 900;         // seconds between healthy auto refreshes

    // ---- current conditions (neutral until the first real response) --------------
    double m_currentTemperature = std::nan("");
    double m_feelsLike = std::nan("");
    int m_humidity = -1;
    double m_windSpeed = -1.0;
    int m_windDirection = -1;
    double m_precipitation = -1.0;
    int m_uvIndex = -1;
    int m_weatherCode = -1;
    QString m_label;
    QString m_weatherType = QStringLiteral("cloud");
    bool m_isDay = true;
    QString m_localTime;           // "HH:mm" at the location, from the response

    // ---- sun + envelope ------------------------------------------------------------
    QString m_sunriseTime;
    QString m_sunsetTime;
    double m_todayMax = std::nan("");
    double m_todayMin = std::nan("");

    // ---- air quality (-1 = unknown, never invented) ----------------------------------
    int m_airQualityIndex = -1;

    // ---- strips + art -----------------------------------------------------------------
    QVariantList m_forecast;
    QVariantList m_hourlyStrip;
    QVariantList m_weatherAnimations;
    QString m_currentAnimationSet;

    // ---- refresh ----------------------------------------------------------------------
    QTimer *m_refreshTimer = nullptr;
    bool m_autoUpdate = true;
    int m_updateInterval = 15;     // minutes
};

#endif // WEATHERSERVICE_H
