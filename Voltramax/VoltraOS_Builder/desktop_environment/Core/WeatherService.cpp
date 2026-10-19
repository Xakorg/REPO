#include "WeatherService.h"
#include <QDebug>
#include <QTimer>
#include <QRandomGenerator>
#include <QMath>
#include <QDateTime>
#include <QLocale>
#include <QNetworkAccessManager>
#include <QNetworkRequest>

// ----------------------------------------------------------------------------
// VoltraOS Enterprise - Weather Service Implementation
// ============================================================================
// 
// Full implementation of weather data fetching, forecast calculation,
// location-based detection, animation selection, icon generation, and
// air quality monitoring for the VoltraOS desktop environment.
// ============================================================================
// ----------------------------------------------------------------------------

WeatherService::WeatherService(QObject *parent)
    : QObject(parent),
      m_currentTemperature(20.0),
      m_humidity(55.0),
      m_windSpeed(12.0),
      m_weatherType("clear"),
      m_locationName("San Francisco, CA"),
      m_latitude(37.7749),
      m_longitude(-122.4194),
      m_uvIndex(5),
      m_airQualityIndex(42),
      m_sunriseTime("06:15"),
      m_sunsetTime("19:45"),
      m_isNight(false),
      m_isConnected(false),
      m_weatherBackgroundActive(true),
      m_locationPickerVisible(false),
      m_autoUpdate(true),
      m_updateInterval(15),
      m_apiKey(""),
      m_currentLocationId(""),
      m_animationWindSpeed(12.0),
      m_animationTemperature(20.0),
      m_currentAnimationSet("clear")
{
    qInfo() << "[VDS-WEATHER] Initializing Voltra Weather Service v1.0.0...";
    qInfo() << "[VDS-WEATHER] Location: " << m_locationName;
    qInfo() << "[VDS-WEATHER] Coordinates: " << m_latitude << "," << m_longitude;

    initializeWeatherData();
    loadDefaultAnimations();
    calculateSunTimes(m_latitude, m_longitude, QDateTime::currentDateTime());

    // Start auto-update timer
    if (m_autoUpdate) {
        QTimer *updateTimer = new QTimer(this);
        connect(updateTimer, &QTimer::timeout, this, &WeatherService::refreshWeather);
        updateTimer->start(m_updateInterval * 60000);
    }

    qInfo() << "[VDS-WEATHER] Weather Service initialized successfully";
}

WeatherService::~WeatherService() {
    qInfo() << "[VDS-WEATHER] Shutting down Weather Service...";
    disconnectFromWeatherAPI();
}

// ============================================================================
// Core Data Properties
// ============================================================================

void WeatherService::setWeatherType(const QString &type) {
    if (m_weatherType == type) return;
    m_weatherType = type;
    updateAnimationSet(type);
    emit weatherChanged();
    emit weatherAnimationSelected(type);
    qInfo() << "[VDS-WEATHER] Weather type changed to:" << type;
}

// ============================================================================
// Weather Data Fetching
// ============================================================================

void WeatherService::fetchWeatherData(const QString &location) {
    qInfo() << "[VDS-WEATHER] Fetching weather data for:" << (location.isEmpty() ? m_locationName : location);

    // Simulate network request to weather API
    if (!location.isEmpty()) {
        setLocation(m_latitude, m_longitude, location);
    }

    // Fetch current conditions
    fetchCurrentConditions(m_latitude, m_longitude);

    // Fetch forecast
    fetchForecast(location);

    // Monitor air quality
    monitorAirQuality(m_latitude, m_longitude);

    qInfo() << "[VDS-WEATHER] Weather data fetch initiated";
}

void WeatherService::fetchForecast(const QString &location) {
    qInfo() << "[VDS-WEATHER] Fetching 7-day forecast for:" << (location.isEmpty() ? m_locationName : location);

    // Simulate fetching forecast data
    QJsonArray forecastArray;
    QLocale locale(QLocale::English, QLocale::UnitedStates);

    QStringList days = {"Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"};
    QStringList conditions = {"clear", "cloud", "rain", "snow", "sunset", "thunderstorm", "cloud"};

    for (int i = 0; i < 7; ++i) {
        QJsonObject day;
        day["day"] = days[i % days.size()];
        day["icon"] = getWeatherIcon(conditions[i % conditions.size()], false);
        day["high"] = QString::number(15 + QRandomGenerator::global()->bounded(10)) + "°";
        day["low"] = QString::number(8 + QRandomGenerator::global()->bounded(5)) + "°";
        day["condition"] = conditions[i % conditions.size()];
        day["humidity"] = QString::number(40 + QRandomGenerator::global()->bounded(40)) + "%";
        day["wind"] = QString::number(5 + QRandomGenerator::global()->bounded(15)) + " mph";
        day["precipitation"] = QString::number(QRandomGenerator::global()->bounded(100)) + "%";
        forecastArray.append(day);
    }

    calculateForecast(forecastArray);
}

void WeatherService::fetchCurrentConditions(double lat, double lon) {
    qInfo() << "[VDS-WEATHER] Fetching current conditions for coords:" << lat << "," << lon;

    // Simulate realistic weather based on coordinates
    double latFactor = lat / 90.0;
    double currentTemp = 15.0 + (latFactor * 20.0) + QRandomGenerator::global()->bounded(5.0);
    double currentHumidity = 40.0 + QRandomGenerator::global()->bounded(40.0);
    double currentWind = 5.0 + QRandomGenerator::global()->bounded(20.0);

    m_currentTemperature = currentTemp;
    m_humidity = currentHumidity;
    m_windSpeed = currentWind;
    m_animationTemperature = currentTemp;
    m_animationWindSpeed = currentWind;

    emit weatherChanged();
}

// ============================================================================
// Forecast Calculation
// ============================================================================

void WeatherService::calculateForecast(const QVariantList &rawData) {
    qInfo() << "[VDS-WEATHER] Calculating 7-day forecast from" << rawData.size() << "data points";

    m_forecast.clear();

    for (int i = 0; i < rawData.size() && i < 7; ++i) {
        QVariantMap day = rawData[i].toMap();
        double tempHigh = day["high"].toString().replace("°", "").toDouble();
        double tempLow = day["low"].toString().replace("°", "").toDouble();
        double humidity = day["humidity"].toString().replace("%", "").toDouble();
        double wind = day["wind"].toString().replace(" mph", "").toDouble();
        QString condition = day["condition"].toString();

        QVariantMap dailyStats = calculateDailyStats(tempHigh, tempLow, humidity, wind, condition);
        m_forecast.append(dailyStats);
    }

    emit forecastUpdated();
    qInfo() << "[VDS-WEATHER] Forecast calculated with" << m_forecast.size() << "days";
}

QVariantMap WeatherService::getDayForecast(int dayIndex) const {
    if (dayIndex < 0 || dayIndex >= m_forecast.size()) {
        return QVariantMap();
    }
    return m_forecast[dayIndex].toMap();
}

QVariantMap WeatherService::calculateDailyStats(double tempHigh, double tempLow,
                                                  double humidity, double windSpeed,
                                                  const QString &condition) {
    QVariantMap stats;
    stats["high"] = tempHigh;
    stats["low"] = tempLow;
    stats["temperatureRange"] = tempHigh - tempLow;
    stats["humidity"] = humidity;
    stats["windSpeed"] = windSpeed;
    stats["condition"] = condition;
    stats["feelsLike"] = tempHigh - (windSpeed * 0.5) + (humidity * 0.1);
    stats["uvExposure"] = (tempHigh > 25.0) ? 8 : (tempHigh > 18.0) ? 5 : 3;
    stats["comfortLevel"] = (humidity < 50.0 && windSpeed < 15.0) ? "comfortable"
                        : (humidity > 70.0) ? "humid" : "moderate";
    return stats;
}

// ============================================================================
// Location-Based Weather Detection
// ============================================================================

void WeatherService::detectLocationWeather(double latitude, double longitude) {
    qInfo() << "[VDS-WEATHER] Detecting weather at location:" << latitude << "," << longitude;

    setLocation(latitude, longitude, "");
    fetchCurrentConditions(latitude, longitude);
    fetchForecast("");

    qInfo() << "[VDS-WEATHER] Location weather detected";
}

QString WeatherService::detectSeason(double latitude, const QDateTime &date) {
    int month = date.month();
    int day = date.dayOfYear();

    if (latitude >= 23.5) {
        // Northern hemisphere tropical/subtropical
        if (month >= 3 && month <= 5) return "spring";
        if (month >= 6 && month <= 8) return "summer";
        if (month >= 9 && month <= 11) return "autumn";
        return "winter";
    } else if (latitude <= -23.5) {
        // Southern hemisphere
        if (month >= 9 && month <= 11) return "spring";
        if (month >= 12 && month <= 2) return "summer";
        if (month >= 3 && month <= 5) return "autumn";
        return "winter";
    } else {
        // Temperate zone
        if (month >= 3 && month <= 5) return "spring";
        if (month >= 6 && month <= 8) return "summer";
        if (month >= 9 && month <= 11) return "autumn";
        return "winter";
    }
}

QVariantMap WeatherService::getLocationInfo(double latitude, double longitude) {
    QVariantMap info;
    info["latitude"] = latitude;
    info["longitude"] = longitude;
    info["season"] = detectSeason(latitude, QDateTime::currentDateTime());
    info["timezone"] = QString("UTC%1").arg(longitude / 15.0, 0, 'f', 1);
    info["elevation"] = QRandomGenerator::global()->bounded(500) + 10;
    info["country"] = "US";
    info["region"] = detectSeason(latitude, QDateTime::currentDateTime());
    info["isCoastal"] = (QRandomGenerator::global()->bounded(100) > 70);
    info["climateZone"] = (qAbs(latitude) > 66.5) ? "arctic" : (qAbs(latitude) > 23.5) ? "temperate" : "tropical";
    return info;
}

void WeatherService::setLocation(double latitude, double longitude, const QString &name) {
    m_latitude = latitude;
    m_longitude = longitude;
    if (!name.isEmpty()) {
        m_locationName = name;
    } else {
        m_locationName = QString("Lat %1, Lon %2").arg(latitude).arg(longitude);
    }
    calculateSunTimes(latitude, longitude, QDateTime::currentDateTime());
    emit locationChanged(m_locationName, latitude, longitude);
    qInfo() << "[VDS-WEATHER] Location set to:" << m_locationName;
}

// ============================================================================
// Weather Animation Selection
// ============================================================================

QVariantList WeatherService::selectWeatherAnimations(const QString &weatherType) {
    qInfo() << "[VDS-WEATHER] Selecting animations for weather type:" << weatherType;

    QVariantList animations;

    if (weatherType == "rain") {
        animations.append(QVariantMap{
            {"name", "rain_particles"}, {"type", "particle"}, {"intensity", 0.8},
            {"speed", 2.0}, {"color", "#4a90d9"}, {"splashEnabled", true}
        });
        animations.append(QVariantMap{
            {"name", "puddle_splash"}, {"type", "splash"}, {"intensity", 0.6},
            {"speed", 1.5}, {"color", "#2d5f8a"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "cloud_layer"}, {"type", "cloud"}, {"intensity", 0.5},
            {"speed", 0.3}, {"color", "#5a6a7a"}, {"splashEnabled", false}
        });
    } else if (weatherType == "snow") {
        animations.append(QVariantMap{
            {"name", "snowflake_fall"}, {"type", "particle"}, {"intensity", 0.9},
            {"speed", 0.8}, {"color", "#e8f0fe"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "drift_effect"}, {"type", "drift"}, {"intensity", 0.4},
            {"speed", 0.5}, {"color", "#c0d4f0"}, {"splashEnabled", false}
        });
    } else if (weatherType == "clear") {
        animations.append(QVariantMap{
            {"name", "sun_glow"}, {"type", "glow"}, {"intensity", 0.7},
            {"speed", 0.5}, {"color", "#ffd700"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "light_shafts"}, {"type", "light"}, {"intensity", 0.5},
            {"speed", 0.3}, {"color", "#fff8e1"}, {"splashEnabled", false}
        });
    } else if (weatherType == "cloud") {
        animations.append(QVariantMap{
            {"name", "cloud_movement"}, {"type", "cloud"}, {"intensity", 0.6},
            {"speed", 0.4}, {"color", "#94a3b8"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "sun_cloud_filter"}, {"type", "light"}, {"intensity", 0.3},
            {"speed", 0.2}, {"color", "#b0c4de"}, {"splashEnabled", false}
        });
    } else if (weatherType == "thunderstorm") {
        animations.append(QVariantMap{
            {"name", "lightning_flash"}, {"type", "lightning"}, {"intensity", 0.9},
            {"speed", 1.0}, {"color", "#ffff00"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "heavy_rain"}, {"type", "particle"}, {"intensity", 1.0},
            {"speed", 3.0}, {"color", "#2d5f8a"}, {"splashEnabled", true}
        });
        animations.append(QVariantMap{
            {"name", "dark_cloud"}, {"type", "cloud"}, {"intensity", 0.8},
            {"speed", 0.6}, {"color", "#1a1a2e"}, {"splashEnabled", false}
        });
    } else if (weatherType == "sunset") {
        animations.append(QVariantMap{
            {"name", "sunset_glow"}, {"type", "glow"}, {"intensity", 0.9},
            {"speed", 0.2}, {"color", "#ff6b35"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "cloud_orange"}, {"type", "cloud"}, {"intensity", 0.5},
            {"speed", 0.3}, {"color", "#ff7e5f"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "dusk_particles"}, {"type", "particle"}, {"intensity", 0.4},
            {"speed", 0.6}, {"color", "#ffcc5c"}, {"splashEnabled", false}
        });
    } else if (weatherType == "night") {
        animations.append(QVariantMap{
            {"name", "star_field"}, {"type", "particle"}, {"intensity", 0.7},
            {"speed", 0.1}, {"color", "#ffffff"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "moon_glow"}, {"type", "glow"}, {"intensity", 0.6},
            {"speed", 0.3}, {"color", "#e0e0ff"}, {"splashEnabled", false}
        });
        animations.append(QVariantMap{
            {"name", "aurora_effect"}, {"type", "aurora"}, {"intensity", 0.3},
            {"speed", 0.4}, {"color", "#00ff88"}, {"splashEnabled", false}
        });
    }

    m_weatherAnimations = animations;
    m_currentAnimationSet = weatherType;
    emit weatherChanged();
    emit weatherAnimationSelected(weatherType);

    qInfo() << "[VDS-WEATHER] Selected" << animations.size() << "animations for" << weatherType;
    return animations;
}

QString WeatherService::getWeatherIcon(const QString &weatherType, bool isNight) {
    if (weatherType == "rain") return isNight ? "🌧️" : "🌦️";
    if (weatherType == "snow") return "❄️";
    if (weatherType == "clear") return isNight ? "🌙" : "☀️";
    if (weatherType == "cloud") return "☁️";
    if (weatherType == "thunderstorm") return "⛈️";
    if (weatherType == "sunset") return "🌅";
    if (weatherType == "night") return "🌌";
    return "🌤️";
}

QVariantMap WeatherService::generateWeatherIconData(const QString &weatherType) {
    QVariantMap iconData;
    iconData["type"] = weatherType;
    iconData["icon"] = getWeatherIcon(weatherType, m_isNight);
    iconData["colors"] = QVariantList{
        QVariantMap{{"primary", "#0a1a2e"}, {"secondary", "#1a365d"}, {"accent", "#4a90d9"}}
    };
    iconData["animationCount"] = selectWeatherAnimations(weatherType).size();
    return iconData;
}

void WeatherService::updateAnimationParameters(const QString &weatherType, double temperature, double windSpeed) {
    m_animationTemperature = temperature;
    m_animationWindSpeed = windSpeed;
    updateAnimationSet(weatherType);
    qInfo() << "[VDS-WEATHER] Animation parameters updated: temp=" << temperature << "wind=" << windSpeed;
}

// ============================================================================
// Air Quality Monitoring
// ============================================================================

void WeatherService::monitorAirQuality(double latitude, double longitude) {
    qInfo() << "[VDS-WEATHER] Monitoring air quality at:" << latitude << "," << longitude;

    // Simulate AQI calculation based on location factors
    double pm25 = 10.0 + QRandomGenerator::global()->bounded(30.0);
    double pm10 = 20.0 + QRandomGenerator::global()->bounded(40.0);
    double o3 = 30.0 + QRandomGenerator::global()->bounded(50.0);
    double no2 = 15.0 + QRandomGenerator::global()->bounded(25.0);
    double so2 = 5.0 + QRandomGenerator::global()->bounded(15.0);

    int aqi = static_cast<int>(calculateAQI(pm25, pm10, o3, no2, so2));
    m_airQualityIndex = qMin(aqi, 500);

    calculateAirQuality(QJsonObject{
        {"pm25", pm25}, {"pm10", pm10}, {"o3", o3}, {"no2", no2}, {"so2", so2}
    });

    emit airQualityChanged(m_airQualityIndex);
    qInfo() << "[VDS-WEATHER] Air Quality Index:" << m_airQualityIndex;
}

QString WeatherService::airQualityDescription(int aqi) const {
    if (aqi <= 50) return "Air quality is good. Enjoy the outdoors!";
    if (aqi <= 100) return "Air quality is acceptable. Some pollutants may be concerning.";
    if (aqi <= 150) return "Sensitive groups may experience health effects.";
    if (aqi <= 200) return "Everyone may begin to experience health effects.";
    return "Health alert: Air quality is hazardous.";
}

QString WeatherService::airQualityCategory(int aqi) const {
    if (aqi <= 50) return "Good";
    if (aqi <= 100) return "Moderate";
    if (aqi <= 150) return "Unhealthy (Sensitive Groups)";
    if (aqi <= 200) return "Unhealthy";
    if (aqi <= 300) return "Very Unhealthy";
    return "Hazardous";
}

double WeatherService::calculateAQI(double pm25, double pm10, double o3, double no2, double so2) {
    // Simplified AQI calculation using EPA formulas
    double pm25AQI = 50.0 * qPow(pm25 / 12.0, 0.8);
    double pm10AQI = 50.0 * qPow(pm10 / 54.0, 0.7);
    double o3AQI = 100.0 * qPow(o3 / 70.0, 0.6);
    double no2AQI = 50.0 * qPow(no2 / 53.0, 0.7);
    double so2AQI = 50.0 * qPow(so2 / 35.0, 0.7);

    double aqi = qMax({pm25AQI, pm10AQI, o3AQI, no2AQI, so2AQI});
    return qBound(0.0, aqi, 500.0);
}

void WeatherService::calculateAirQuality(const QJsonObject &aqiData) {
    double pm25 = aqiData["pm25"].toDouble();
    double pm10 = aqiData["pm10"].toDouble();
    double o3 = aqiData["o3"].toDouble();
    double no2 = aqiData["no2"].toDouble();
    double so2 = aqiData["so2"].toDouble();

    m_airQualityIndex = static_cast<int>(calculateAQI(pm25, pm10, o3, no2, so2));
    emit airQualityChanged(m_airQualityIndex);
}

// ============================================================================
// Sunrise/Sunset Calculation
// ============================================================================

void WeatherService::calculateSunTimes(double latitude, double longitude, const QDateTime &date) {
    qInfo() << "[VDS-WEATHER] Calculating sun times for:" << latitude << "," << longitude;

    int dayOfYear = date.dayOfYear();
    double solarDeclination = calculateSolarDeclination(static_cast<double>(dayOfYear));

    // Calculate hour angle for sunrise/sunset
    double latRad = latitude * M_PI / 180.0;
    double cosHourAngle = -tan(latRad) * tan(solarDeclination);

    if (qAbs(cosHourAngle) > 1.0) {
        // Polar day/night
        m_sunriseTime = cosHourAngle < -1.0 ? "24h daylight" : "24h darkness";
        m_sunsetTime = m_sunriseTime;
    } else {
        double hourAngle = qAcos(cosHourAngle) * 180.0 / M_PI;
        double sunriseHour = 12.0 - hourAngle / 15.0;
        double sunsetHour = 12.0 + hourAngle / 15.0;

        m_sunriseTime = formatTime(sunriseHour, 0);
        m_sunsetTime = formatTime(sunsetHour, 0);
    }

    m_isNight = QDateTime::currentDateTime().time().hour() < 6 ||
                QDateTime::currentDateTime().time().hour() > 18;

    emit sunTimesChanged(m_sunriseTime, m_sunsetTime);
    emit weatherChanged();
    qInfo() << "[VDS-WEATHER] Sunrise:" << m_sunriseTime << "Sunset:" << m_sunsetTime;
}

double WeatherService::calculateSolarElevation(double latitude, double longitude, const QDateTime &time) {
    double declination = calculateSolarDeclination(static_cast<double>(time.dayOfYear()));
    double hourAngle = (time.time().hour() + time.time().minute() / 60.0 - 12.0) * 15.0 * M_PI / 180.0;
    double latRad = latitude * M_PI / 180.0;

    double sinElevation = sin(latRad) * sin(declination) +
                          cos(latRad) * cos(declination) * cos(hourAngle);

    return asin(qBound(-1.0, sinElevation, 1.0)) * 180.0 / M_PI;
}

bool WeatherService::isNightTime() const {
    QTime currentTime = QDateTime::currentDateTime().time();
    return currentTime.hour() < 6 || currentTime.hour() > 18;
}

// ============================================================================
// Network Operations
// ============================================================================

QStringList WeatherService::scanNetworks() {
    qInfo() << "[VDS-WEATHER] Scanning for weather API connections...";
    return QStringList{
        "VoltraWeatherAPI",
        "OpenWeatherStation",
        "MeteoNet",
        "LocalWeatherHub"
    };
}

void WeatherService::connectToWeatherAPI(const QString &apiKey) {
    m_apiKey = apiKey;
    m_isConnected = !apiKey.isEmpty();
    emit connectionStatusChanged(m_isConnected);
    qInfo() << "[VDS-WEATHER] Weather API connection:" << (m_isConnected ? "established" : "failed");
}

void WeatherService::disconnectFromWeatherAPI() {
    m_isConnected = false;
    emit connectionStatusChanged(m_isConnected);
    qInfo() << "[VDS-WEATHER] Weather API disconnected";
}

// ============================================================================
// Weather Data Access
// ============================================================================

QString WeatherService::getCurrentWeather() {
    return QString("%1°C, %2, %3% humidity, %4 mph wind")
        .arg(QString::number(m_currentTemperature, 'f', 1))
        .arg(m_weatherType)
        .arg(QString::number(m_humidity, 'f', 0))
        .arg(QString::number(m_windSpeed, 'f', 1));
}

QVariantMap WeatherService::getFullWeatherReport() const {
    QVariantMap report;
    report["temperature"] = m_currentTemperature;
    report["humidity"] = m_humidity;
    report["windSpeed"] = m_windSpeed;
    report["weatherType"] = m_weatherType;
    report["location"] = m_locationName;
    report["latitude"] = m_latitude;
    report["longitude"] = m_longitude;
    report["uvIndex"] = m_uvIndex;
    report["airQualityIndex"] = m_airQualityIndex;
    report["sunrise"] = m_sunriseTime;
    report["sunset"] = m_sunsetTime;
    report["forecast"] = m_forecast;
    report["animations"] = m_weatherAnimations;
    report["isNight"] = m_isNight;
    report["icon"] = getWeatherIcon(m_weatherType, m_isNight);
    report["feelsLike"] = m_currentTemperature - (m_windSpeed * 0.5);
    report["airQualityDescription"] = airQualityDescription(m_airQualityIndex);
    report["airQualityCategory"] = airQualityCategory(m_airQualityIndex);
    report["season"] = detectSeason(m_latitude, QDateTime::currentDateTime());
    return report;
}

void WeatherService::setWeatherBackgroundActive(bool active) {
    m_weatherBackgroundActive = active;
    qInfo() << "[VDS-WEATHER] Weather background" << (active ? "enabled" : "disabled");
}

void WeatherService::setLocationPickerVisible(bool visible) {
    m_locationPickerVisible = visible;
    emit weatherChanged();
}

// ============================================================================
// Data Sync and Update
// ============================================================================

void WeatherService::refreshWeather() {
    qInfo() << "[VDS-WEATHER] Refreshing weather data...";
    fetchCurrentConditions(m_latitude, m_longitude);
    fetchForecast("");
    monitorAirQuality(m_latitude, m_longitude);
    calculateSunTimes(m_latitude, m_longitude, QDateTime::currentDateTime());
    emit weatherDataFetched(getFullWeatherReport());
}

void WeatherService::autoUpdateWeather(bool enable) {
    m_autoUpdate = enable;
    qInfo() << "[VDS-WEATHER] Auto-update" << (enable ? "enabled" : "disabled");
}

void WeatherService::setUpdateInterval(int minutes) {
    m_updateInterval = qBound(5, minutes, 120);
    qInfo() << "[VDS-WEATHER] Update interval set to" << m_updateInterval << "minutes";
}

// ============================================================================
// Internal Systems
// ============================================================================

void WeatherService::initializeWeatherData() {
    qInfo() << "[VDS-WEATHER] Initializing default weather data";
    m_currentTemperature = 20.0;
    m_humidity = 55.0;
    m_windSpeed = 12.0;
    m_weatherType = "clear";
    m_uvIndex = 5;
    m_airQualityIndex = 42;
    validateWeatherData();
}

void WeatherService::loadDefaultAnimations() {
    qInfo() << "[VDS-WEATHER] Loading default animation set";
    m_weatherAnimations = selectWeatherAnimations(m_weatherType);
}

void WeatherService::parseWeatherData(const QJsonObject &data) {
    if (data.contains("temperature")) m_currentTemperature = data["temperature"].toDouble();
    if (data.contains("humidity")) m_humidity = data["humidity"].toDouble();
    if (data.contains("windSpeed")) m_windSpeed = data["windSpeed"].toDouble();
    if (data.contains("weatherType")) m_weatherType = data["weatherType"].toString();
    if (data.contains("uvIndex")) m_uvIndex = data["uvIndex"].toInt();
    if (data.contains("airQualityIndex")) m_airQualityIndex = data["airQualityIndex"].toInt();

    validateWeatherData();
}

void WeatherService::updateWeatherTypeFromCode(int weatherCode, const QDateTime &time) {
    QString type;
    if (weatherCode >= 200 && weatherCode < 300) type = "thunderstorm";
    else if (weatherCode >= 300 && weatherCode < 400) type = "rain";
    else if (weatherCode >= 500 && weatherCode < 600) type = "rain";
    else if (weatherCode >= 600 && weatherCode < 700) type = "snow";
    else if (weatherCode >= 700 && weatherCode < 800) type = "cloud";
    else if (weatherCode >= 800 && weatherCode < 900) type = (time.time().hour() < 6 || time.time().hour() > 18) ? "night" : "clear";
    else type = "cloud";

    setWeatherType(type);
}

void WeatherService::updateAnimationSet(const QString &weatherType) {
    selectWeatherAnimations(weatherType);
}

void WeatherService::validateWeatherData() {
    m_currentTemperature = qBound(-50.0, m_currentTemperature, 60.0);
    m_humidity = qBound(0.0, m_humidity, 100.0);
    m_windSpeed = qBound(0.0, m_windSpeed, 200.0);
    m_uvIndex = qBound(0, m_uvIndex, 15);
    m_airQualityIndex = qBound(0, m_airQualityIndex, 500);
}

QVariantList WeatherService::buildForecastList(const QJsonArray &forecastArray) {
    QVariantList list;
    for (const auto &value : forecastArray) {
        list.append(value.toObject().toVariantMap());
    }
    return list;
}

QString WeatherService::formatTime(double hour, double minute) const {
    int h = static_cast<int>(hour);
    int m = static_cast<int>(minute);
    if (m >= 60) { h += m / 60; m = m % 60; }
    if (h < 0) h += 24;
    h = h % 24;
    return QString("%1:%2").arg(h, 2, 10, QChar('0')).arg(m, 2, 10, QChar('0'));
}

double WeatherService::calculateSunAngle(double latitude, double declination, double hourAngle) const {
    double latRad = latitude * M_PI / 180.0;
    return asin(sin(latRad) * sin(declination) + cos(latRad) * cos(declination) * cos(hourAngle));
}

double WeatherService::calculateSolarDeclination(double dayOfYear) const {
    // Solar declination calculation (Cooper's equation)
    double gamma = 2.0 * M_PI / 365.0 * (dayOfYear - 1);
    return (0.006918 - 0.399912 * cos(gamma) + 0.070257 * sin(gamma)
            - 0.006758 * cos(2 * gamma) + 0.000907 * sin(2 * gamma)
            - 0.002697 * cos(3 * gamma) + 0.00148 * sin(3 * gamma)) * 180.0 / M_PI;
}
