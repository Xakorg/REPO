#ifndef VOLTRACLIP_SCREENCAPTURE_P_H
#define VOLTRACLIP_SCREENCAPTURE_P_H

// ----------------------------------------------------------------------------
// VoltraClip - ScreenCapture private implementation
// ----------------------------------------------------------------------------
// This header exists only so AUTOMOC has a real translation unit to scan for
// the QObject relay inside ScreenCapturePrivate. It is not part of the app's
// public surface and VoltraclipEngine never includes it.
//
// Threading contract:
//   * The GUI thread owns ScreenCapture (a QML-facing QObject).
//   * The GUI thread also owns ScreenCapturePrivate, which is the state hub.
//   * Exactly one CaptureWorker QThread performs all COM / D3D11 work.
//   * Frames travel worker -> GUI through a queued relayFrame() invocation.
//     Nothing is shared by pointer between the threads; the only shared
//     mutable state is the QImage payload, which is implicitly shared and
//     therefore safe to copy across the queue.
// ----------------------------------------------------------------------------

#include <QMutex>
#include <QObject>
#include <QWaitCondition>

#include "ScreenCapture.h"

class CaptureWorker;

// ---------------------------------------------------------------------------
// ScreenCapturePrivate
// ---------------------------------------------------------------------------
class ScreenCapturePrivate : public QObject
{
    Q_OBJECT

public:
    explicit ScreenCapturePrivate(ScreenCapture *owner);
    ~ScreenCapturePrivate() override;

    // ---- commands from the GUI thread -------------------------------------
    bool start(VoltraSourceKind kind, int displayIndex, const QRect &region,
               quintptr windowHandle, bool trackChanges);
    void requestStop();
    void setPaused(bool paused);
    bool isPaused() const { return m_paused; }
    void setFrameIntervalMs(int ms);
    int frameIntervalMs() const { return m_frameIntervalMs; }

    // ---- queries -----------------------------------------------------------
    bool isRunning() const { return m_running; }
    bool regionSelectionActive() const;
    void reportError(const QString &message);
    void shutdown();

    // ---- worker -> GUI relay (invoked queued) ------------------------------
    Q_INVOKABLE void relayFrame(const QImage &frame, qint64 captureTimeUs);
    Q_INVOKABLE void relayBackend(int backend, const QSize &size, const QString &warning);
    Q_INVOKABLE void relayAccessLost(const QString &reason);
    Q_INVOKABLE void relayWindowMoved(const QRect &geometry);
    Q_INVOKABLE void relayError(const QString &message);

    // ---- state consumed by the worker --------------------------------------
    QMutex mutex;
    QWaitCondition wakeCondition;
    bool m_startRequested = false;
    bool m_stopRequested = false;
    bool m_paused = false;
    bool m_running = false;
    int m_frameIntervalMs = 16;

    // Active job description, written by start() before the worker wakes.
    VoltraSourceKind m_sourceKind = VoltraSourceKind::Unknown;
    int m_displayIndex = -1;
    QRect m_region;
    quintptr m_windowHandle = 0;
    bool m_trackingWindow = false;

    // Last known good state, read by the public accessors.
    VoltraCaptureBackend backend = VoltraCaptureBackend::None;
    QString lastError;
    QSize sourceSize;

private:
    ScreenCapture *m_owner;
    CaptureWorker *m_worker = nullptr;
    QRect m_selectionRect;
    bool m_selectionActive = false;
};

#endif // VOLTRACLIP_SCREENCAPTURE_P_H
