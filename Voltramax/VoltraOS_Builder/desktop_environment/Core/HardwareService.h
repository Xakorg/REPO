#ifndef HARDWARESERVICE_H
#define HARDWARESERVICE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Hardware Service
// ============================================================================
//
// The one place the desktop asks the MACHINE a question. Every value this
// class hands out is read from a real OS source on Windows:
//
//   CPU load     GetSystemTimes()            - kernel/user/idle deltas between
//                                              two samples (real busy time, not
//                                              a random walk)
//   Memory       GlobalMemoryStatusEx()       - ullTotalPhys / ullAvailPhys
//   Storage      GetDiskFreeSpaceExW()        - the system drive's real capacity
//   Uptime       GetTickCount64()             - ms since the machine booted
//   Display      QScreen                      - real resolution + refresh rate
//   Wi-Fi        `netsh wlan show ...`        - real SSID and real scan results
//
// What Windows simply does not expose without vendor toolkit or elevated WMI
// access is die temperature (CPU/GPU). Those accessors return an honest
// "n/a" instead of an invented number - the UI is expected to render that
// as-is. Nothing in this class ever fabricates a measurement.
// ============================================================================
// ----------------------------------------------------------------------------

class HardwareService : public QObject
{
    Q_OBJECT

    // Live, refreshed by every sample() call. QML may bind directly.
    Q_PROPERTY(double cpuUsage READ cpuUsage NOTIFY sampleChanged)
    Q_PROPERTY(double ramUsage READ ramUsage NOTIFY sampleChanged)
    Q_PROPERTY(double storageUsedGB READ storageUsedGB NOTIFY sampleChanged)
    Q_PROPERTY(double storageTotalGB READ storageTotalGB NOTIFY sampleChanged)
    Q_PROPERTY(QString wifiSsid READ wifiSsid NOTIFY sampleChanged)

public:
    explicit HardwareService(QObject *parent = nullptr);

    // ---- one real snapshot, called by the daemon's 2 s stats timer ---------
    // Returns a map with: cpuUsage, ramUsage, storageUsed, storageTotal,
    // uptimeSeconds. Also refreshes the cached properties above and emits
    // sampleChanged when a value moved.
    Q_INVOKABLE QVariantMap sample();

    // ---- individual readers ------------------------------------------------
    double cpuUsage() const { return m_cpuUsage; }
    double ramUsage() const { return m_ramUsage; }
    double storageUsedGB() const { return m_storageUsedGB; }
    double storageTotalGB() const { return m_storageTotalGB; }

    // Die temperature: Windows has no supported public API for it, so this
    // stays "n/a" - honest, never a plausible-looking guess.
    Q_INVOKABLE QString cpuTemperature() const { return QStringLiteral("n/a"); }
    Q_INVOKABLE QString gpuTemperature() const { return QStringLiteral("n/a"); }

    // Real refresh rate / resolution / name of the primary screen.
    Q_INVOKABLE QVariantMap displayInfo() const;

    // Seconds since boot (GetTickCount64).
    Q_INVOKABLE quint64 uptimeSeconds() const;

    // Real Wi-Fi: SSID of the connected network ("" when not connected or the
    // machine has no WLAN interface). Cached for 30 s because it shells out
    // to netsh; forcing it early is allowed via refreshWifiSsid().
    Q_INVOKABLE QString wifiSsid() const { return m_wifiSsid; }
    Q_INVOKABLE void refreshWifiSsid() { readWifiSsid(); }

    // Real scan: `netsh wlan show networks mode=bssid`. Returns entries like
    // "MyNetwork (84%)" or an empty list when no interface/networks exist -
    // never a canned list.
    Q_INVOKABLE QStringList scanWifiNetworks();

signals:
    void sampleChanged();

private:
    // CPU counters need two readings to produce a percentage; the first call
    // only primes them, so the constructor primes immediately and the first
    // daemon poll 2 s later already reports a real delta.
    void primeCpuCounters();
    bool readCpuTimes(quint64 &idleTicks, quint64 &totalTicks) const;
    void readStorage();
    void readWifiSsid();

    double m_cpuUsage = 0.0;
    double m_ramUsage = 0.0;
    double m_storageUsedGB = 0.0;
    double m_storageTotalGB = 0.0;
    QString m_wifiSsid;
    qint64 m_wifiSsidReadAt = 0;      // epoch ms of the last netsh SSID read

    bool m_cpuPrimed = false;
    quint64 m_prevIdle = 0;
    quint64 m_prevTotal = 0;
};

#endif // HARDWARESERVICE_H
