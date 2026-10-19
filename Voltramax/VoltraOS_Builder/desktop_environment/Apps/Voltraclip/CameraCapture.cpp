#include "CameraCapture.h"

#include <QDebug>
#include <QFileInfo>

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
#  include <QAbstractVideoSurface>
#  include <QCameraDevice>
#  include <QVideoFrame>
#  include <QVideoSink>
#  include <QtEndian>
#endif

// ----------------------------------------------------------------------------
// VoltraClip - CameraCapture implementation
//
// The camera layer is optional. Every code path that would need a frame checks
// the compile-time guard first and reports the truth, so a build without Qt
// Multimedia degrades to "camera unavailable" rather than a black rectangle.
// ----------------------------------------------------------------------------

namespace {

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA

// ---------------------------------------------------------------------------
// Real frame sink. QVideoSink hands us the decoder output buffer; converting it
// to QImage here means the compositor never touches platform formats.
// ---------------------------------------------------------------------------
class VoltraCameraSink : public QVideoSink
{
    Q_OBJECT
public:
    explicit VoltraCameraSink(CameraCapturePrivate *hub) : m_hub(hub) {}

    void videoFrameChanged(const QVideoFrame &frame) override
    {
        if (!frame.isValid())
            return;
        const QImage converted = frame.toImage();
        if (converted.isNull())
            return;
        m_hub->deliverFrame(converted);
    }

private:
    CameraCapturePrivate *m_hub;
};

#endif // VOLTRACLIP_HAVE_MULTIMEDIA

// Guesses whether a device name implies a user-facing camera. Windows reports
// "Integrated Camera", macOS reports "FaceTime HD", Linux v4l2 usually says
// "USB2.0 PC CAMERA". This only drives the *default* mirror flag, so a wrong
// guess is cosmetic and the user can always flip it.
bool looksFrontFacing(const QString &name)
{
    const QString lower = name.toLower();
    return lower.contains(QStringLiteral("integrated"))
        || lower.contains(QStringLiteral("facetime"))
        || lower.contains(QStringLiteral("user-facing"))
        || lower.contains(QStringLiteral("webcam"))
        || lower.contains(QStringLiteral("built-in"));
}

} // namespace

// ============================================================================
// CameraCapturePrivate
// ============================================================================

class CameraCapturePrivate : public QObject
{
    Q_OBJECT
public:
    explicit CameraCapturePrivate(CameraCapture *owner);
    ~CameraCapturePrivate() override;

    bool start(const QString &deviceId);
    void stop();
    void deliverFrame(const QImage &frame);
    void reportError(const QString &message);
    void teardown();
    CameraCapture *owner() const { return m_owner; }

    bool running = false;
    bool mirrored = false;
    QString deviceId;
    QString deviceName;
    QString lastError;
    QSize frameSize;
    QImage lastFrame;

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    QMediaDevices *devices = nullptr;
    QCamera *camera = nullptr;
    QMediaCaptureSession *session = nullptr;
    VoltraCameraSink *sink = nullptr;
#endif
private:
    CameraCapture *m_owner = nullptr;
};

// ============================================================================
// CameraCapture
// ============================================================================

CameraCapture::CameraCapture(QObject *parent)
    : QObject(parent)
    , d(new CameraCapturePrivate(this))
{
}

CameraCapture::~CameraCapture()
{
    d->teardown();
    delete d;
}

bool CameraCapture::available()
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    return !QMediaDevices::videoInputs().isEmpty();
#else
    return false;
#endif
}

bool CameraCapture::compileTimeBackendName(QString *name)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (name)
        *name = QStringLiteral("Qt Multimedia (%1)").arg(QMediaDevices::defaultVideoInput().description());
    return true;
#else
    if (name)
        *name = QStringLiteral("None - this build has no Qt Multimedia");
    return false;
#endif
}

QVector<VoltraCameraInfo> CameraCapture::enumerateDevices()
{
    QVector<VoltraCameraInfo> result;
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    const QList<QCameraDevice> inputs = QMediaDevices::videoInputs();
    QString defaultId;
    if (const QCameraDevice *fallback = QMediaDevices::defaultVideoInput())
        defaultId = fallback->id();

    for (const QCameraDevice &device : inputs) {
        VoltraCameraInfo info;
        info.id = device.id();
        info.humanName = device.description();
        if (info.humanName.isEmpty())
            info.humanName = info.id;
        // Qt does not expose a friendly "description vs manufacturer" split
        // consistently, so we keep the raw identifier as the description.
        info.description = device.id();
        info.isDefault = (info.id == defaultId);
        info.preferredResolution = QSize(0, 0);
        result.append(info);
    }
#endif
    return result;
}

bool CameraCapture::start(const QString &deviceId)
{
    return d->start(deviceId);
}

void CameraCapture::stop()
{
    d->stop();
}

bool CameraCapture::running() const { return d->running; }
QString CameraCapture::currentDeviceId() const { return d->deviceId; }
QString CameraCapture::currentDeviceName() const { return d->deviceName; }
QSize CameraCapture::frameSize() const { return d->frameSize; }
QString CameraCapture::lastError() const { return d->lastError; }
bool CameraCapture::hasFrontFacingCamera() const
{
    const QVector<VoltraCameraInfo> devices = enumerateDevices();
    for (const VoltraCameraInfo &info : devices) {
        if (looksFrontFacing(info.humanName) || looksFrontFacing(info.description))
            return true;
    }
    return false;
}

QImage CameraCapture::lastFrame() const { return d->lastFrame; }
bool CameraCapture::mirrored() const { return d->mirrored; }

void CameraCapture::setMirrored(bool mirrored)
{
    if (d->mirrored == mirrored)
        return;
    d->mirrored = mirrored;
    emit mirrorChanged();
}

QVariantMap CameraCapture::currentCapabilities() const
{
    QVariantMap map;
    map.insert(QStringLiteral("available"), available());
    map.insert(QStringLiteral("running"), d->running);
    map.insert(QStringLiteral("deviceId"), d->deviceId);
    map.insert(QStringLiteral("deviceName"), d->deviceName);
    map.insert(QStringLiteral("frameWidth"), d->frameSize.width());
    map.insert(QStringLiteral("frameHeight"), d->frameSize.height());
    map.insert(QStringLiteral("mirrored"), d->mirrored);
    map.insert(QStringLiteral("lastError"), d->lastError);
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (d->camera) {
        map.insert(QStringLiteral("exposureCompensation"),
                   d->camera->exposureCompensation());
        map.insert(QStringLiteral("autoFocus"), d->camera->isAutoFocusAvailable());
        map.insert(QStringLiteral("autoExposure"), d->camera->isAutoExposureAvailable());
        map.insert(QStringLiteral("maxExposureCompensation"),
                   d->camera->maximumExposureCompensation());
        map.insert(QStringLiteral("minExposureCompensation"),
                   d->camera->minimumExposureCompensation());
    }
#else
    map.insert(QStringLiteral("exposureCompensation"), 0.0);
    map.insert(QStringLiteral("autoFocus"), false);
    map.insert(QStringLiteral("autoExposure"), false);
#endif
    return map;
}

bool CameraCapture::applyExposureCompensation(double diopters)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (!d->camera)
        return false;
    if (!d->camera->isExposureCompensationAvailable()) {
        d->reportError(QStringLiteral("The active camera does not expose exposure control. "
                                      "The driver owns it."));
        return false;
    }
    d->camera->setExposureCompensation(qBound(d->camera->minimumExposureCompensation(), diopters,
                                             d->camera->maximumExposureCompensation()));
    return true;
#else
    Q_UNUSED(diopters);
    d->reportError(QStringLiteral("Camera control needs Qt Multimedia, which this build does not "
                                  "link."));
    return false;
#endif
}

bool CameraCapture::applyAutoFocus(bool enabled)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (!d->camera || !d->camera->isAutoFocusAvailable())
        return false;
    d->camera->setFocusMode(enabled ? QCamera::FocusModeAuto : QCamera::FocusModeManual);
    return true;
#else
    Q_UNUSED(enabled);
    return false;
#endif
}

bool CameraCapture::applyAutoExposure(bool enabled)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (!d->camera || !d->camera->isAutoExposureAvailable())
        return false;
    d->camera->setExposureMode(enabled ? QCamera::ExposureModeAuto
                                       : QCamera::ExposureModeManual);
    return true;
#else
    Q_UNUSED(enabled);
    return false;
#endif
}

// ============================================================================
// CameraCapturePrivate
// ============================================================================

CameraCapturePrivate::CameraCapturePrivate(CameraCapture *owner)
    : QObject(owner)
    , m_owner(owner)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    devices = new QMediaDevices(this);
    sink = new VoltraCameraSink(this);
    session = new QMediaCaptureSession(this);
    // The camera stays closed until something explicitly asks for it. Opening a
    // webcam at launch would be a privacy bug, not an optimisation.
    mirrored = false;
#else
    mirrored = false;
#endif
}

CameraCapturePrivate::~CameraCapturePrivate()
{
    teardown();
}

void CameraCapturePrivate::teardown()
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (camera) {
#  if QT_VERSION >= QT_VERSION_CHECK(6, 5, 0)
        camera->removeVideoSink(sink);
#  endif
        camera->stop();
        camera->deleteLater();
        camera = nullptr;
    }
    if (session)
        session->setCamera(nullptr);
#endif
    running = false;
}

bool CameraCapturePrivate::start(const QString &deviceId)
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (running) {
        // Restarting on the same device is a no-op rather than a second open,
        // which would fail on Windows because the device is already exclusive.
        if (deviceId == this->deviceId)
            return true;
        stop();
    }

    QCameraDevice selected;
    bool found = false;
    const QList<QCameraDevice> inputs = QMediaDevices::videoInputs();
    for (const QCameraDevice &candidate : inputs) {
        if (candidate.id() == deviceId) {
            selected = candidate;
            found = true;
            break;
        }
    }
    if (!found) {
        const QCameraDevice *fallback = QMediaDevices::defaultVideoInput();
        if (!fallback) {
            reportError(QStringLiteral("No camera is connected. Windows, macOS or the video4linux "
                                       "subsystem reported zero video inputs."));
            return false;
        }
        selected = *fallback;
        reportError(QStringLiteral("The requested camera is not connected. Falling back to \"%1\".")
                        .arg(selected.description()));
    }

    QCamera *candidate = new QCamera(selected, this);
    camera = candidate;

    connect(candidate, &QCamera::errorOccurred, this,
            [this](QCamera::Error code, const QString &text) {
                if (code == QCamera::Error::NoError)
                    return;
                const QString reason = text.isEmpty()
                    ? QStringLiteral("error code %1").arg(static_cast<int>(code))
                    : text;
                reportError(QStringLiteral("Camera error: %1").arg(reason));
                if (running) {
                    // Losing the device is the case that matters: the user
                    // unplugged or another app took the camera. Stop claiming
                    // the PiP layer is live rather than freezing on a stale frame.
                    running = false;
                    Q_EMIT owner()->runningChanged();
                    Q_EMIT owner()->deviceDisconnected();
                }
            });

    session->setCamera(candidate);
#if QT_VERSION >= QT_VERSION_CHECK(6, 5, 0)
    candidate->addVideoSink(sink);
#else
    // Older Qt has no QCamera sink API. The camera still opens and reports its
    // capabilities, but VoltraClip cannot pull frames, so we say exactly that.
    reportError(QStringLiteral("Qt %1.%2 has no QCamera::addVideoSink. The camera opens but "
                               "VoltraClip cannot receive frames from it. Qt 6.5 or newer is "
                               "required for the live camera layer.")
                    .arg(QT_VERSION_MAJOR).arg(QT_VERSION_MINOR));
#endif
    connect(candidate, &QCamera::activeChanged, this, [this, candidate]() {
        if (!candidate->isActive()) {
            reportError(QStringLiteral("The camera stopped delivering frames. Another "
                                       "application may have taken it exclusively."));
            running = false;
            Q_EMIT owner()->runningChanged();
        }
    });

    camera->start();
    if (!camera->isActive()) {
        reportError(QStringLiteral("Could not open \"%1\". The device may be in use by another "
                                   "application, or the system privacy setting blocks camera "
                                   "access.").arg(selected.description()));
        camera->stop();
        camera->deleteLater();
        camera = nullptr;
        return false;
    }

    this->deviceId = selected.id();
    deviceName = selected.description();
    running = true;
    // Match the physical camera once, at open time. The user can flip it after.
    owner()->setMirrored(looksFrontFacing(selected.description()));

    Q_EMIT owner()->deviceChanged();
    Q_EMIT owner()->runningChanged();
    return true;
#else
    Q_UNUSED(deviceId);
    reportError(QStringLiteral("This VoltraMax build does not link Qt Multimedia, so VoltraClip "
                               "cannot open a camera. The screen recording path is unaffected. "
                               "See the README for the Qt modules Voltraclip needs."));
    return false;
#endif
}

void CameraCapturePrivate::stop()
{
    if (!running)
        return;
    teardown();
    frameSize = QSize();
    lastFrame = QImage();
    Q_EMIT owner()->runningChanged();
}

void CameraCapturePrivate::deliverFrame(const QImage &frame)
{
    lastFrame = frame;
    if (frame.size() != frameSize) {
        frameSize = frame.size();
        Q_EMIT owner()->frameReceived(frame);
        return;
    }
    Q_EMIT owner()->frameReceived(frame);
}

void CameraCapturePrivate::reportError(const QString &message)
{
    lastError = message;
    Q_EMIT owner()->errorOccurred(message);
}
