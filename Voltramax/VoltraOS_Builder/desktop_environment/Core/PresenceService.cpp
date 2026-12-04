#include "PresenceService.h"

#include <windows.h>
#include <powrprof.h>

#include <QCamera>
#include <QMediaCaptureSession>
#include <QVideoSink>
#include <QVideoFrame>
#include <QImage>
#include <QMediaDevices>
#include <QCameraDevice>
#include <QTimer>
#include <QDebug>
#include <QElapsedTimer>

namespace {

// Real tuning constants, documented here once:
//   * every kSampleEvery-th frame is analyzed (camera delivers 15-30 fps;
//     a 6th-frame floor keeps CPU cost negligible),
//   * the analysis plane is 96x64 (6144 points of comparison),
//   * a pixel counts as "changed" when its grayscale value moves >= 12/255,
//   * presence is a moving-body question: >= 1.0% of the plane moving.
constexpr int kSampleEvery = 6;
constexpr int kSampleWidth = 96;
constexpr int kSampleHeight = 64;
constexpr int kPixelDelta = 12;
constexpr double kMotionPresenceRatio = 0.01;

// Holding window: after motion stops, the shell keeps "present" for this
// long so passing-during-a-pause does not flicker.
constexpr int kPresenceHoldSeconds = 10;

// Enable SE_SHUTDOWN_NAME so SetSuspendState is actually permitted.
bool enableShutdownPrivilege()
{
    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &token))
        return false;

    TOKEN_PRIVILEGES tp = {};
    if (!LookupPrivilegeValueW(nullptr, SE_SHUTDOWN_NAME, &tp.Privileges[0].Luid)) {
        CloseHandle(token);
        return false;
    }
    tp.PrivilegeCount = 1;
    tp.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;

    TOKEN_PRIVILEGES previous = {};
    DWORD previousSize = sizeof(previous);
    const BOOL adjusted = AdjustTokenPrivileges(token, FALSE, &tp, sizeof(tp),
                                                &previous, &previousSize);
    const bool ok = adjusted != FALSE && GetLastError() == ERROR_SUCCESS;
    CloseHandle(token);
    return ok;
}

bool queryOnBattery()
{
    SYSTEM_POWER_STATUS sp = {};
    if (GetSystemPowerStatus(&sp))
        return sp.ACLineStatus == 0;
    return false;
}

} // namespace

// ----------------------------------------------------------------------------
// Construction / destruction
// ----------------------------------------------------------------------------

PresenceService::PresenceService(QObject *parent)
    : QObject(parent)
{
    m_onBattery = queryOnBattery();

    m_idleClock.start();
    m_idleTimer = new QTimer(this);
    m_idleTimer->setInterval(1000);
    connect(m_idleTimer, &QTimer::timeout, this, &PresenceService::idleTick);
    m_idleTimer->start();

    m_status = QStringLiteral("Smart Sleep idle - enable capture to arm presence detection");
}

PresenceService::~PresenceService()
{
    closeCapture();
}

// ----------------------------------------------------------------------------
// Capture lifecycle - one real QCamera handle, opened only while enabled
// ----------------------------------------------------------------------------

void PresenceService::openCapture()
{
    closeCapture();

    // Qt 6.12: the default camera handle is defaultVideoInputDevice() and the
    // video frames route through a QMediaCaptureSession (sinks are session
    // property, not a QCamera one).
    const QCameraDevice device = QMediaDevices::defaultVideoInput();
    if (device.isNull()) {
        m_cameraAvailable = false;
        m_status = QStringLiteral("No camera hardware detected by this machine");
        emit statusChanged();
        return;
    }

    m_camera = new QCamera(device, this);
    m_sink = new QVideoSink(this);
    m_session = new QMediaCaptureSession(this);
    m_session->setCamera(m_camera);
    m_session->setVideoSink(m_sink);

    connect(m_camera, &QCamera::errorOccurred, this,
            [this](QCamera::Error, const QString &message) { cameraErrorHappened(message); });
    connect(m_sink, &QVideoSink::videoFrameChanged, this, &PresenceService::onVideoFrameChanged);

    m_camera->start();
    m_cameraAvailable = true;
    m_status = QStringLiteral("Camera capture running (" ) + device.description() + QStringLiteral(") - presence detection armed");
    emit statusChanged();
}

void PresenceService::closeCapture()
{
    if (m_camera) {
        // Session holds no reference into our slots after camera stops; both
        // connections die with the objects themselves.
        m_camera->stop();
    }
    delete m_session;
    m_session = nullptr;
    delete m_camera;
    m_camera = nullptr;
    delete m_sink;
    m_sink = nullptr;
    m_cameraAvailable = false;
    m_previousImage = QImage();
}

void PresenceService::cameraErrorHappened(const QString &message)
{
    m_cameraAvailable = false;
    m_status = QStringLiteral("Camera error: %1").arg(message);
    emit statusChanged();
}

void PresenceService::setEnabled(bool on)
{
    if (m_enabled == on)
        return;
    m_enabled = on;
    emit enabledChanged();

    if (on) {
        openCapture(); // real handle turned on only here
    } else {
        closeCapture(); // real handle turned off - no idle work keeps running
        m_presenceCool = false;
        m_idleSeconds = 0;
        m_idleClock.restart();
        emit presenceChanged();
        m_status = QStringLiteral("Smart Sleep off - capture closed");
        emit statusChanged();
    }
}

QString PresenceService::captureSourceName() const
{
    const QCameraDevice device = QMediaDevices::defaultVideoInput();
    if (device.isNull())
        return QStringLiteral("none: this machine has no camera the OS reports");
    return device.description();
}

// ----------------------------------------------------------------------------
// Frame analysis (real pixel differencing, nothing stored)
// ----------------------------------------------------------------------------

void PresenceService::onVideoFrameChanged(const QVideoFrame &frame)
{
    if (!m_enabled)
        return;
    if (m_frameCount++ % kSampleEvery != 0)
        return;
    if (!frame.isValid())
        return;

    const QImage image = frame.toImage()
        .convertToFormat(QImage::Format_Grayscale8)
        .scaled(kSampleWidth, kSampleHeight, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
    if (image.isNull())
        return;

    double motionRatio = 0.0;
    if (!m_previousImage.isNull() && m_previousImage.size() == image.size()) {
        qint64 changed = 0;
        const int area = kSampleWidth * kSampleHeight;
        for (int y = 0; y < kSampleHeight; ++y) {
            const uchar *a = image.constScanLine(y);
            const uchar *b = m_previousImage.constScanLine(y);
            for (int x = 0; x < kSampleWidth; ++x) {
                if (qAbs(int(a[x]) - int(b[x])) >= kPixelDelta)
                    ++changed;
            }
        }
        motionRatio = double(changed) / double(area);
    }
    m_lastMotionScore = motionRatio;
    m_previousImage = image;

    if (motionRatio >= kMotionPresenceRatio) {
        m_presenceCool = true;
        m_idleSeconds = 0;
        m_idleClock.restart();
        emit presenceChanged();
    }
}

// ----------------------------------------------------------------------------
// Idle clock + the real suspend decision
// ----------------------------------------------------------------------------

void PresenceService::idleTick()
{
    if (m_enabled && m_cameraAvailable) {
        const int hold = kPresenceHoldSeconds;
        if (m_presenceCool && m_idleClock.elapsed() / 1000 > hold) {
            m_presenceCool = false;
            emit presenceChanged();
        }
        m_idleSeconds = int(m_idleClock.elapsed() / 1000);
        emit idleTicked();

        const bool onBattery = queryOnBattery();
        if (onBattery != m_onBattery) {
            m_onBattery = onBattery;
            emit powerSignalChanged();
        }

        // The actual smart sleep arm:
        if (m_smartSleepArmed && !m_suspending
            && m_idleSeconds >= m_sleepAfterMinutes * 60) {
            const QString result = suspendSystem();
            m_status = result.isEmpty()
                ? QStringLiteral("Smart Sleep: system suspended after %1 minute(s) without presence").arg(m_sleepAfterMinutes)
                : QStringLiteral("Smart Sleep could not suspend the system: %1").arg(result);
            emit statusChanged();
        }
    }
}

void PresenceService::resetIdle()
{
    m_idleSeconds = 0;
    m_idleClock.restart();
    if (!m_presenceCool) {
        // No forced presence - only the idle window is reset.
        emit idleTicked();
    }
}

QString PresenceService::suspendSystem()
{
    if (!enableShutdownPrivilege())
        return QStringLiteral("could not obtain the shutdown privilege (AdjustTokenPrivileges failed)");

    const BOOL ok = SetSuspendState(FALSE, FALSE, FALSE);
    if (!ok)
        return QStringLiteral("SetSuspendState returned FALSE (Windows refused the suspend; check policy or hardware support)");

    m_suspending = true;
    // When the machine resumes, Qt revives the process and the idle clock
    // restarts so a returning user does not trigger an immediate second
    // suspend.
    m_idleClock.restart();
    m_idleSeconds = 0;
    m_suspending = false;
    return QString();
}

void PresenceService::setSmartSleepArmed(bool on)
{
    if (m_smartSleepArmed == on)
        return;
    m_smartSleepArmed = on;
    emit smartSleepToggled();
    if (!on) {
        m_status = QStringLiteral("Smart Sleep un-armed - capture continues only while enabled");
    } else if (m_enabled) {
        m_status = QStringLiteral("Smart Sleep armed - suspend after %1 min of no presence").arg(m_sleepAfterMinutes);
    } else {
        m_status = QStringLiteral("Smart Sleep armed, but capture is not enabled");
    }
    emit statusChanged();
}

void PresenceService::setSleepAfterMinutes(int minutes)
{
    if (m_sleepAfterMinutes == minutes)
        return;
    m_sleepAfterMinutes = qMax(1, minutes);
    emit configChanged();
    m_status = QStringLiteral("Smart Sleep threshold: %1 minute(s) of no presence").arg(m_sleepAfterMinutes);
    emit statusChanged();
}
