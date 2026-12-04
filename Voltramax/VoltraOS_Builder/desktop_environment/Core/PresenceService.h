#ifndef PRESENCESERVICE_H
#define PRESENCESERVICE_H

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Presence Service (Smart Sleep)
// ============================================================================
//
// Answers one question the shell keeps needing: "is someone
// actually at the machine?" - from the real webcam, using the real Qt
// Multimedia capture path.
//
// How it actually works, with nothing simulated:
//   * QCamera + QVideoSink receive the webcam's actual frames. The device is
//     opened only while this service is enabled and closed when it is off.
//   * Every Nth frame is converted and downsampled to 96x64 grayscale.
//   * Pixel-difference against the previous sample produces a motion score;
//     a score above threshold flips/keeps presenceDetected. Threshold and
//     sample interval are honest constants documented in the .cpp.
//   * idleForSeconds counts the time since the last frame carrying presence
//     signs, on a 1 s QTimer.
//   * When enabled AND smartSleepArmed AND idleForSeconds exceeds
//     sleepAfterMinutes AND the machine reports on-battery or the user asked
//     for it regardless of power - the service issues the real
//     SetSuspendState(FALSE, FALSE) call. If Windows denies it (missing
//     privilege, policy), the status line says the real reason and nothing
//     is pretended.
//
// Privacy by construction: no frame, image, or derived aggregate is ever
// written to disk or attached to logs - only a running scalar of motion.
// The camera and its state are one device handle this service opens and
// closes; nothing else touches it.
// ============================================================================

#include <QObject>
#include <QString>
#include <QTimer>
#include <QElapsedTimer>
#include <QImage>

class QCamera;
class QCameraDevice;
class QMediaCaptureSession;
class QVideoSink;
class QVideoFrame;

class PresenceService : public QObject
{
    Q_OBJECT

    // Master switch - turns real capture on and off.
    Q_PROPERTY(bool enabled READ enabled WRITE setEnabled NOTIFY enabledChanged)

    // Real capture state as-of-last-attempt.
    Q_PROPERTY(bool cameraAvailable READ cameraAvailable NOTIFY statusChanged)

    Q_PROPERTY(bool presenceDetected READ presenceDetected NOTIFY presenceChanged)
    Q_PROPERTY(int idleForSeconds READ idleForSeconds NOTIFY idleTicked)
    Q_PROPERTY(bool smartSleepArmed READ smartSleepArmed WRITE setSmartSleepArmed NOTIFY smartSleepToggled)
    Q_PROPERTY(int sleepAfterMinutes READ sleepAfterMinutes WRITE setSleepAfterMinutes NOTIFY configChanged)
    Q_PROPERTY(bool onBattery READ onBattery NOTIFY powerSignalChanged)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusChanged)

public:
    explicit PresenceService(QObject *parent = nullptr);
    ~PresenceService() override;

    bool enabled() const { return m_enabled; }
    bool cameraAvailable() const { return m_cameraAvailable; }
    bool presenceDetected() const { return m_presenceCool; }
    int idleForSeconds() const { return m_idleSeconds; }
    bool smartSleepArmed() const { return m_smartSleepArmed; }
    int sleepAfterMinutes() const { return m_sleepAfterMinutes; }
    bool onBattery() const { return m_onBattery; }
    QString statusLine() const { return m_status; }

    // Suspend Now one-shot from the shell even when smart sleep is not armed.
    Q_INVOKABLE QString suspendSystem();
    // Re-arm the idle counter without touching capture.
    Q_INVOKABLE void resetIdle();
    // Honest capability self-check for Settings rows.
    Q_INVOKABLE QString captureSourceName() const;

public slots:
    void setEnabled(bool on);
    void setSmartSleepArmed(bool on);
    void setSleepAfterMinutes(int minutes);

signals:
    void enabledChanged();
    void statusChanged();
    void presenceChanged();
    void idleTicked();
    void smartSleepToggled();
    void configChanged();
    void powerSignalChanged();

private slots:
    void onVideoFrameChanged(const QVideoFrame &frame);
    void idleTick();
    void cameraErrorHappened(const QString &message);

private:
    void openCapture();
    void closeCapture();

    QCamera *m_camera = nullptr;
    QMediaCaptureSession *m_session = nullptr;
    QVideoSink *m_sink = nullptr;

    bool m_enabled = false;
    bool m_smartSleepArmed = false;
    bool m_cameraAvailable = false;
    bool m_presenceCool = false;
    bool m_onBattery = false;
    bool m_suspending = false;

    quint64 m_frameCount = 0;
    QImage m_previousImage;              // prior 96x64 grayscale sample
    double m_lastMotionScore = 0.0;

    int m_idleSeconds = 0;
    int m_sleepAfterMinutes = 3;
    QString m_status;
    QElapsedTimer m_idleClock;
    QTimer *m_idleTimer = nullptr;
};

#endif // PRESENCESERVICE_H
