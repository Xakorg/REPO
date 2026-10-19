#ifndef VOLTRACLIP_SCREENCAPTURE_H
#define VOLTRACLIP_SCREENCAPTURE_H

#include <QObject>
#include <QImage>
#include <QRect>
#include <QSize>
#include <QTimer>
#include <QVector>
#include "VoltraClipTypes.h"

class ScreenCapturePrivate;

/**
 * ============================================================================
 * VoltraClip - ScreenCapture
 * ============================================================================
 *
 * Real screen capture for VoltraMax. Two backends, chosen at runtime:
 *
 *  1. DxgiDesktopDuplication - IDXGIOutputDuplication on a real D3D11 device.
 *     This is the same path OBS Studio uses on Windows. It gives GPU-side
 *     copies of the framebuffer, honours the native refresh rate, and does
 *     not flicker. Requires Windows 8 / DXGI 1.2 or newer.
 *
 *  2. BitBltWindow - GDI. Used for window capture via PrintWindow with
 *     PW_RENDERFULLCONTENT (needed for DirectComposition windows), and as the
 *     last-resort full-desktop path if D3D11 device creation fails.
 *     Honest about being CPU bound and slow at 4K.
 *
 * Anything else reports VoltraCaptureBackend::Unsupported. We never fabricate
 * a frame: if the platform cannot give us pixels, frameReady() never fires and
 * the UI shows the reason.
 *
 * Known real limitations, surfaced in the UI and README:
 *  - DXGI duplication returns black frames for DRM / protected content
 *    (Netflix-style protected playback, some CAD tools).
 *  - Duplication requires exclusive fullscreen to be suspended; a real
 *    exclusive fullscreen game yields ACCESS_LOST and we surface that.
 *  - Region capture is a real crop of the captured display, so the region may
 *    not extend outside a single monitor. Cross-monitor regions fall back to
 *    capturing the display that owns the largest part of the region.
 * ============================================================================
 */
class ScreenCapture : public QObject
{
    Q_OBJECT

    Q_PROPERTY(VoltraCaptureBackend backend READ backend NOTIFY backendChanged)
    Q_PROPERTY(bool running READ running NOTIFY runningChanged)
    Q_PROPERTY(bool regionSelectionActive READ regionSelectionActive NOTIFY selectionChanged)
    Q_PROPERTY(QSize sourceSize READ sourceSize NOTIFY sourceSizeChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(bool windowTracking READ windowTracking NOTIFY runningChanged)

public:
    explicit ScreenCapture(QObject *parent = nullptr);
    ~ScreenCapture() override;

    // ---- capability discovery ------------------------------------------------
    static bool isPlatformSupported();
    static VoltraCaptureBackend preferredBackend();
    static QVector<VoltraDisplayInfo> enumerateDisplays();
    static QVector<VoltraWindowInfo> enumerateWindows();
    // Verifies we can actually create a D3D11 device + duplication object.
    // Returns false and fills error when the driver refuses.
    static bool probeHardwarePath(QString *error);

    // ---- session control -----------------------------------------------------
    bool startWholeDisplay(int displayIndex);
    bool startRegion(const QRect &regionInVirtualDesktop, int preferredDisplayIndex = -1);
    bool startWindow(quintptr windowHandle, bool trackChanges);
    void stop();
    void pause();
    void resume();

    bool running() const;
    VoltraCaptureBackend backend() const;
    QString lastError() const;
    QSize sourceSize() const;
    bool regionSelectionActive() const;
    bool windowTracking() const;

    // Virtual-desktop rectangle the capture is currently limited to.
    QRect captureRegion() const;
    int activeDisplayIndex() const;
    QVariantMap capabilityReport() const;

signals:
    // Emitted on the capture thread for every real frame the platform hands us.
    void frameReady(const QImage &frame, qint64 captureTimeUs);
    void backendChanged();
    void runningChanged();
    void sourceSizeChanged();
    void selectionChanged();
    void errorOccurred(const QString &message);
    // Fired when the platform revokes access (monitor unplugged, secure
    // desktop, exclusive fullscreen entered). The engine decides what to do.
    void accessLost(const QString &reason);
    // Real geometry change of a tracked window.
    void trackedWindowMoved(const QRect &geometry);
    void displaysChanged();

public slots:
    void setFrameIntervalMs(int intervalMs);
    void refreshWindowList();

private:
    ScreenCapturePrivate *d;

    friend class ScreenCapturePrivate;
};

#endif // VOLTRACLIP_SCREENCAPTURE_H
