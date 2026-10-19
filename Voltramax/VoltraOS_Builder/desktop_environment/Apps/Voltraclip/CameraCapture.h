#ifndef VOLTRACLIP_CAMERACAPTURE_H
#define VOLTRACLIP_CAMERACAPTURE_H

#include <QImage>
#include <QMutex>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <QVector>
#include "VoltraClipTypes.h"

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
#  include <QCamera>
#  include <QImageCapture>
#  include <QMediaCaptureSession>
#  include <QMediaDevices>
#endif

class CameraCapturePrivate;

/**
 * ============================================================================
 * VoltraClip - CameraCapture
 * ============================================================================
 *
 * Real webcam capture for the picture-in-picture layer and the live preview.
 *
 * Backend selection is compile-time and honest:
 *
 *   VOLTRACLIP_HAVE_MULTIMEDIA defined  -> Qt Multimedia's QCamera with the
 *   DirectShow / AVFoundation / V4L2 backend Qt was built against. Device
 *   enumeration uses QMediaDevices::videoInputs(). Frames arrive through a
 *   QVideoSink subclass so we get real NV12/YUY2 buffers, not a snapshot.
 *
 *   VOLTRACLIP_HAVE_MULTIMEDIA undefined -> available() returns false, the
 *   device list is empty, and every call fails with a message that says the
 *   build lacks Qt Multimedia. The UI greys the camera layer out instead of
 *   pretending.
 *
 * Real limitations that the UI states rather than hides:
 *   - Qt Multimedia's DirectShow backend will not open a camera that another
 *     application already holds exclusively (Teams, Zoom, OBS). We report the
 *     exact QMediaDevices error string when that happens.
 *   - Auto exposure and white balance are driver controlled. We can request
 *     them but cannot guarantee the driver honours it, so we do not claim to.
 *   - There is no hardware mirror flag in Qt Multimedia, so mirroring is
 *     applied during compositing, not at the driver level.
 * ============================================================================
 */
class CameraCapture : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool available READ available CONSTANT)
    Q_PROPERTY(bool running READ running NOTIFY runningChanged)
    Q_PROPERTY(QString currentDeviceId READ currentDeviceId NOTIFY deviceChanged)
    Q_PROPERTY(QString currentDeviceName READ currentDeviceName NOTIFY deviceChanged)
    Q_PROPERTY(QSize frameSize READ frameSize NOTIFY frameReceived)
    Q_PROPERTY(bool mirrored READ mirrored WRITE setMirrored NOTIFY mirrorChanged)
    Q_PROPERTY(bool hasFrontFacingCamera READ hasFrontFacingCamera CONSTANT)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)

public:
    explicit CameraCapture(QObject *parent = nullptr);
    ~CameraCapture() override;

    // ---- capability discovery ------------------------------------------------
    static bool available();
    static QVector<VoltraCameraInfo> enumerateDevices();
    static bool compileTimeBackendName(QString *name);

    // ---- session control -----------------------------------------------------
    bool start(const QString &deviceId);
    void stop();
    bool running() const;
    QString currentDeviceId() const;
    QString currentDeviceName() const;
    QSize frameSize() const;
    QImage lastFrame() const;
    QString lastError() const;
    bool mirrored() const;
    void setMirrored(bool mirrored);
    bool hasFrontFacingCamera() const;

    // Camera settings we can genuinely ask the driver for. Each returns false
    // when the active device does not expose that control.
    bool applyExposureCompensation(double diopters);
    bool applyAutoFocus(bool enabled);
    bool applyAutoExposure(bool enabled);
    QVariantMap currentCapabilities() const;

signals:
    void frameReceived(const QImage &frame);
    void runningChanged();
    void deviceChanged();
    void mirrorChanged();
    void errorOccurred(const QString &message);
    void deviceDisconnected();

private:
    CameraCapturePrivate *d;

    friend class CameraCapturePrivate;
};

#endif // VOLTRACLIP_CAMERACAPTURE_H
