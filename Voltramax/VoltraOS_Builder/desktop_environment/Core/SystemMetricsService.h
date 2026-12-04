#ifndef SYSTEMMETRICSSERVICE_H
#define SYSTEMMETRICSSERVICE_H

#include <QObject>
#include <QTimer>
#include <QElapsedTimer>
#include <QList>
#include <QPair>

/**
 * ============================================================================
 * VOLTRA OS - SYSTEM METRICS SERVICE (real Windows plumbing)
 * ============================================================================
 *
 * One honest source of truth for the live readouts the shell paints:
 *
 *  Network speed   - GetIfTable2() per-interface octet counters, diffed
 *                    between ticks. Interface-types that don't carry traffic
 *                    (loopback, tunnels, CNI) are skipped. EMA-smoothed so
 *                    the widget doesn't blink.
 *  Battery         - GetSystemPowerStatus() real percent/AC/charging state.
 *  Runtime         - drain-rate history: we extend the battery percent
 *                    samples we took ourselves and extrapolate minutes left
 *                    while unplugged. If Windows publishes BatteryLifeTime
 *                    that value is used; if neither is available the result
 *                    is an honest -1 ("unknown"), never a made-up number.
 * ============================================================================
 */
class SystemMetricsService : public QObject
{
    Q_OBJECT

    // Raw bytes/second (real).
    Q_PROPERTY(double downloadBps READ downloadBps NOTIFY metricsUpdated)
    Q_PROPERTY(double uploadBps READ uploadBps NOTIFY metricsUpdated)
    // Megabits/second, the unit the Control Centre tiles display.
    Q_PROPERTY(double downloadMbps READ downloadMbps NOTIFY metricsUpdated)
    Q_PROPERTY(double uploadMbps READ uploadMbps NOTIFY metricsUpdated)

    // Battery ground truth. batteryPercent is -1 when the machine has no
    // battery (desktop) or Windows reports "unknown".
    Q_PROPERTY(int batteryPercent READ batteryPercent NOTIFY batteryUpdated)
    Q_PROPERTY(bool onBatteryPower READ onBatteryPower NOTIFY batteryUpdated)
    Q_PROPERTY(bool batteryCharging READ batteryCharging NOTIFY batteryUpdated)
    Q_PROPERTY(bool batteryPresent READ batteryPresent NOTIFY batteryUpdated)

    // Predicted minutes on battery. -1 = unknown (see header comment).
    Q_PROPERTY(int batteryRuntimeMinutes READ batteryRuntimeMinutes NOTIFY batteryUpdated)

public:
    explicit SystemMetricsService(QObject *parent = nullptr);
    ~SystemMetricsService() override;

    double downloadBps() const { return m_downloadBps; }
    double uploadBps() const { return m_uploadBps; }
    double downloadMbps() const { return m_downloadBps / 125000.0; }
    double uploadMbps() const { return m_uploadBps / 125000.0; }

    int batteryPercent() const { return m_batteryPercent; }
    bool onBatteryPower() const { return m_onBattery; }
    bool batteryCharging() const { return m_charging; }
    bool batteryPresent() const { return m_batteryPresent; }
    int batteryRuntimeMinutes() const { return m_runtimeMinutes; }

    Q_INVOKABLE void refresh();

signals:
    void metricsUpdated();
    void batteryUpdated();

private slots:
    void pollNetwork();
    void pollBattery();

private:
    quint64 sampleOctets(bool receive, quint64 *before = nullptr) const;

    QTimer m_networkTimer;
    QTimer m_batteryTimer;

    // Previous octet snapshots for the delta.
    quint64 m_prevRx = 0;
    quint64 m_prevTx = 0;

    double m_downloadBps = 0.0;
    double m_uploadBps = 0.0;

    // Battery drain history: (percent, msecs-since-ref)
    QList<QPair<int, qint64>> m_drainHistory;
    QElapsedTimer m_drainClock;

    int m_batteryPercent = -1;
    bool m_onBattery = false;
    bool m_charging = false;
    bool m_batteryPresent = true;
    int m_runtimeMinutes = -1;
};

#endif // SYSTEMMETRICSSERVICE_H
