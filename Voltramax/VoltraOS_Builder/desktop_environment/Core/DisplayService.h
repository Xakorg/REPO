#ifndef DISPLAYSERVICE_H
#define DISPLAYSERVICE_H

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Display / Power Service
// ============================================================================
//
// One real power + display policy surface for the desktop shell. Every value
// it reports is read from Windows itself, and every mode change it makes is
// a real OS call:
//
//   Current mode / refresh  EnumDisplaySettingsW(ENUM_CURRENT_SETTINGS)
//   Available mode list     EnumDisplaySettingsW over the full mode table
//   Refresh switching       ChangeDisplaySettingsW (DM_DISPLAYFREQUENCY)
//   Battery status          GetSystemPowerStatus (ACLineStatus)
//   Power schemes           powrprof: PowerGetActiveScheme / PowerSetActiveScheme
//   Processor limits        powrprof: PowerReadACValueIndex / PowerWriteACValueIndex
//
// Three shell-facing policies live here:
//
//   * Adaptive refresh - when enabled, the primary display runs the highest
//     refresh rate the mode table allows while plugged in, and drops to 60 Hz
//     on battery. If "60" is not a supported mode the closest supported rate
//     at or below 60 is used and the status says which rate was actually set.
//   * Volt Turbo - activates the High Performance power scheme and sets the
//     processor boost policy to aggressive (this is the real boost knob the
//     OS exposes; the service does not invent clock numbers). The shell LED
//     mirrors turboActive. If the machine exposes no LED API, the status line
//     says so verbatim - the indicator stays a shell-side mirror.
//   * Travel Mode - activates the Power Saver scheme, drops boost to balanced
//     and forces adaptive refresh to engage on battery.
//
// Turbo and Travel are exclusive by design: they are opposing power policies,
// so enabling one deactivates the other for real (the scheme actually
// switches back).
// ============================================================================

#include <QObject>
#include <QString>
#include <QVariantList>
#include <QByteArray>

class QTimer;

class DisplayService : public QObject
{
    Q_OBJECT

    // Current state the shell binds to
    Q_PROPERTY(bool turboActive READ turboActive NOTIFY turboChanged)
    Q_PROPERTY(bool travelModeActive READ travelModeActive NOTIFY travelModeChanged)
    Q_PROPERTY(bool adaptiveRefreshActive READ adaptiveRefreshActive NOTIFY adaptiveRefreshChanged)
    Q_PROPERTY(bool onBattery READ onBattery NOTIFY powerChanged)
    Q_PROPERTY(int currentRefreshHz READ currentRefreshHz NOTIFY displayChanged)
    Q_PROPERTY(int maxRefreshHz READ maxRefreshHz NOTIFY displayChanged)
    Q_PROPERTY(QString currentResolution READ currentResolution NOTIFY displayChanged)
    Q_PROPERTY(bool turboLedOn READ turboLedOn NOTIFY turboChanged)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusChanged)

public:
    explicit DisplayService(QObject *parent = nullptr);

    // Property getters
    bool turboActive() const { return m_turboActive; }
    bool travelModeActive() const { return m_travelModeActive; }
    bool adaptiveRefreshActive() const { return m_adaptiveActive; }
    bool onBattery() const { return m_onBattery; }
    int currentRefreshHz() const { return m_currentHz; }
    int maxRefreshHz() const { return m_maxHz; }
    QString currentResolution() const { return m_resolution; }
    bool turboLedOn() const { return m_turboActive; }
    QString statusLine() const { return m_status; }

public slots:
    // Adaptive refresh toggle. Immediately samples power state and applies
    // the matching refresh rate (shouldRefreshSample on enable even without
    // waiting for the poller).
    void setAdaptiveRefreshActive(bool enabled);

    // QML buttons
    Q_INVOKABLE void toggleTurbo();
    Q_INVOKABLE void toggleTravelMode();

    // Force a fresh power sample + policy pass right now.
    Q_INVOKABLE void refreshNow();

    // Every (width, height, frequency) triplet the display driver really
    // offers, deduplicated, capped at 1000 raw entries.
    Q_INVOKABLE QVariantList describeModes() const;

    // Direct one-off rate change ("ok" or an honest error line).
    Q_INVOKABLE QString setRefreshHz(int hz);

signals:
    void turboChanged();
    void travelModeChanged();
    void adaptiveRefreshChanged();
    void powerChanged();
    void displayChanged();
    void statusChanged();

private slots:
    void samplePowerAndApply();

private:
    // Builds a DEVMODEW query + applies a request. Returns empty on success,
    // an honest message otherwise. Updates m_current* on success.
    QString applyRefreshHz(int hz);

    // Re-reads the current mode from the display driver.
    void sampleCurrentMode();

    // Enumerates every frequency the driver offers at the current resolution.
    // Returns the true maximum (falls back to the current rate).
    int computeMaxRefreshRate() const;

    // The adaptive policy in one place: AC -> max real rate, battery -> 60.
    void applyAdaptivePolicy(bool force);

    bool activateSchemeAndBoost(bool turbo);
    bool restoreSavedScheme();

    QTimer *m_powerTimer = nullptr;

    bool m_turboActive = false;
    bool m_travelModeActive = false;
    bool m_adaptiveActive = false;
    bool m_onBattery = false;
    int m_currentHz = 0;
    int m_maxHz = 0;
    QString m_resolution;
    QString m_status;

    // Raw 16-byte GUID of the scheme that was active before Turbo/Travel
    // flipped it, plus the boost value that was set before Turbo raised it.
    // Storing raw bytes keeps windows.h out of this header.
    QByteArray m_savedSchemeRaw;
    int m_savedBoostValue = -1;
    int m_savedAcStatus = -1;   // boost AC value read before Travel lowered it
    int m_savedDcStatus = -1;   // boost DC value read before Travel lowered it
    bool m_savedValid = false;
};

#endif // DISPLAYSERVICE_H
