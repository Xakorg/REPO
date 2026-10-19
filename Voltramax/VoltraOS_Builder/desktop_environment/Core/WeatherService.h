#ifndef WEATHERSERVICE_H
#define WEATHERSERVICE_H

#include <QObject>
#include <QString>
#include <QVariantMap>
#include <QVariantList>
#include <QTimer>
#include <QDateTime>
#include <QNetworkReply>
#include <QJsonObject>
#include <QJsonArray>

// ----------------------------------------------------------------------------
// VoltraOS Enterprise - Weather Service
// ============================================================================
// 
// Provides comprehensive weather data management, forecast calculation,
// location-based weather detection, and weather animation selection
// for the VoltraOS desktop environment. Bridges the QML UI layer with
// real-time weather data fetching and air quality monitoring.
// ============================================================================
// ----------------------------------------------------------------------------

class WeatherService : public QObject {
    Q_OBJECT

    // Core weather properties
    Q_PROPERTY(double currentTemperature READ currentTemperature NOTIFY weatherChanged)
    Q_PROPERTY(double humidity READ humidity NOTIFY weatherChanged)
    Q_PROPERTY(double windSpeed READ windSpeed NOTIFY weatherChanged)
    Q_PROPERTY(QString weatherType READ weatherType WRITE setWeatherType NOTIFY weatherChanged)
    Q_PROPERTY(QString locationName READ locationName NOTIFY weatherChanged)
    Q_PROPERTY(int uvIndex READ uvIndex NOTIFY weatherChanged)
    Q_PROPERTY(int airQualityIndex READ airQualityIndex NOTIFY weatherChanged)
    Q_PROPERTY(QString sunriseTime READ sunriseTime NOTIFY weatherChanged)
    Q_PROPERTY(QString sunsetTime READ sunsetTime NOTIFY weatherChanged)

    // Arrays
    Q_PROPERTY(QVariantList forecast READ forecast NOTIFY weatherChanged)
    Q_PROPERTY(QVariantList weatherAnimations READ weatherAnimations NOTIFY weatherChanged)

public:
    explicit WeatherService(QObject *parent = nullptr);
    ~WeatherService();

    // =========================================================================
    // Core Data Properties
    // =========================================================================

    double currentTemperature() const { return m_currentTemperature; }
    double humidity() const { return m_humidity; }
    double windSpeed() const { return m_windSpeed; }
    QString weatherType() const { return m_weatherType; }
    void setWeatherType(const QString &type);
    QString locationName() const { return m_locationName; }
    int uvIndex() const { return m_uvIndex; }
    int airQualityIndex() const { return m_airQualityIndex; }
    QString sunriseTime() const { return m_sunriseTime; }
    QString sunsetTime() const { return m_sunsetTime; }

    QVariantList forecast() const { return m_forecast; }
    QVariantList weatherAnimations() const { return m_weatherAnimations; }

    // =========================================================================
    // Weather Data Fetching
    // =========================================================================

    // Fetch weather data from API or simulated source
    Q_INVOKABLE void fetchWeatherData(const QString &location = "");
    Q_INVOKABLE void fetchForecast(const QString &location = "");
    Q_INVOKABLE void fetchCurrentConditions(double lat, double lon);

    // =========================================================================
    // Forecast Calculation
    // =========================================================================

    // Calculate 7-day forecast from raw data
    Q_INVOKABLE void calculateForecast(const QVariantList &rawData);
    Q_INVOKABLE QVariantMap getDayForecast(int dayIndex) const;
    Q_INVOKABLE QVariantMap calculateDailyStats(double tempHigh, double tempLow,
                                                  double humidity, double windSpeed,
                                                  const QString &condition);

    // =========================================================================
    // Location-Based Weather Detection
    // =========================================================================

    // Detect weather based on geographic coordinates
    Q_INVOKABLE void detectLocationWeather(double latitude, double longitude);
    Q_INVOKABLE QString detectSeason(double latitude, double QDateTime date);
    Q_INVOKABLE QVariantMap getLocationInfo(double latitude, double longitude);
    Q_INVOKABLE void setLocation(double latitude, double longitude, const QString &name);

    // =========================================================================
    // Weather Animation Selection
    // =========================================================================

    // Select appropriate animations based on weather type
    Q_INVOKABLE QVariantList selectWeatherAnimations(const QString &weatherType);
    Q_INVOKABLE QString getWeatherIcon(const QString &weatherType, bool isNight = false);
    Q_INVOKABLE QVariantMap generateWeatherIconData(const QString &weatherType);
    Q_INVOKABLE void updateAnimationParameters(const QString &weatherType, double temperature, double windSpeed);

    // =========================================================================
    // Air Quality Monitoring
    // =========================================================================

    // Monitor and report air quality
    Q_INVOKABLE void monitorAirQuality(double latitude, double longitude);
    Q_INVOKABLE QString airQualityDescription(int aqi) const;
    Q_INVOKABLE QString airQualityCategory(int aqi) const;
    Q_INVOKABLE double calculateAQI(double pm25, double pm10, double o3, double no2, double so2);

    // =========================================================================
    // Sunrise/Sunset Calculation
    // =========================================================================

    // Calculate sunrise and sunset times
    Q_INVOKABLE void calculateSunTimes(double latitude, double longitude, const QDateTime &date);
    Q_INVOKABLE double calculateSolarElevation(double latitude, double longitude, const QDateTime &time);
    Q_INVOKABLE bool isNightTime() const;

    // =========================================================================
    // Network Operations
    // =========================================================================

    Q_INVOKABLE QStringList scanNetworks();
    Q_INVOKABLE void connectToWeatherAPI(const QString &apiKey);
    Q_INVOKABLE void disconnectFromWeatherAPI();
    Q_INVOKABLE bool isConnected() const { return m_isConnected; }

    // =========================================================================
    // Weather Data Access
    // =========================================================================

    Q_INVOKABLE QString getCurrentWeather();
    Q_INVOKABLE QVariantMap getFullWeatherReport() const;
    Q_INVOKABLE void setWeatherBackgroundActive(bool active);
    Q_INVOKABLE bool isWeatherBackgroundActive() const { return m_weatherBackgroundActive; }
    Q_INVOKABLE void setLocationPickerVisible(bool visible);
    Q_INVOKABLE bool isLocationPickerVisible() const { return m_locationPickerVisible; }

    // =========================================================================
    // Data Sync and Update
    // =========================================================================

    Q_INVOKABLE void refreshWeather();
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
    void connectionStatusChanged(bool connected);
    void errorOccurred(const QString &error);

private:
    // Core weather data
    double m_currentTemperature;
    double m_humidity;
    double m_windSpeed;
    QString m_weatherType;
    QString m_locationName;
    double m_latitude;
    double m_longitude;
    int m_uvIndex;
    int m_airQualityIndex;
    QString m_sunriseTime;
    QString m_sunsetTime;
    bool m_isNight;

    // Arrays
    QVariantList m_forecast;
    QVariantList m_weatherAnimations;

    // Network and API
    bool m_isConnected;
    bool m_weatherBackgroundActive;
    bool m_locationPickerVisible;
    bool m_autoUpdate;
    int m_updateInterval;
    QString m_apiKey;
    QString m_currentLocationId;

    // Animation parameters
    double m_animationWindSpeed;
    double m_animationTemperature;
    QString m_currentAnimationSet;

    // Internal Systems
    void initializeWeatherData();
    void loadDefaultAnimations();
    void parseWeatherData(const QJsonObject &data);
    void updateWeatherTypeFromCode(int weatherCode, const QDateTime &time);
    void updateAnimationSet(const QString &weatherType);
    void calculateAirQuality(const QJsonObject &aqiData);
    void validateWeatherData();
    QVariantList buildForecastList(const QJsonArray &forecastArray);
    QString formatTime(double hour, double minute) const;
    double calculateSunAngle(double latitude, double declination, double hourAngle) const;
    double calculateSolarDeclination(double dayOfYear) const;
};

#endif // WEATHERSERVICE_H
