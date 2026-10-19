#ifndef VOLTRACLIP_PREVIEWPROVIDER_H
#define VOLTRACLIP_PREVIEWPROVIDER_H

#include <QImage>
#include <QMutex>
#include <QMutexLocker>
#include <QQuickImageProvider>
#include <QSize>

/**
 * ============================================================================
 * VoltraClip - VoltraclipPreviewProvider
 * ============================================================================
 *
 * Serves VoltraClipEngine's live preview frame to QML through the
 * `voltraclip-preview://frame` URL that Voltraclip.qml binds to while a
 * recording is running.
 *
 * Why an image provider instead of binding `voltraclip.previewFrame` directly
 * ----------------------------------------------------------------------------
 * `previewFrame` is a Q_PROPERTY(QImage). Assigning a full-resolution QImage to
 * a QML property on every captured frame makes the QML engine treat the frame
 * as a data change: it re-evaluates every binding that touches the property and
 * converts the image for the Image element each time. At 1080p60 that is a
 * needless copy and a layout invalidation per frame on the GUI thread that is
 * also driving the capture pump.
 *
 * An image provider is how Qt expects moving pixels to reach QML. The Image
 * element keeps a stable URL, the provider is asked for the current frame on
 * the render thread, and the QML `cache: false` tells the element to re-request
 * rather than hold a stale texture.
 *
 * Threading
 * ---------
 * QQuickImageProvider::requestImage() runs on the scene-graph render thread.
 * VoltraClipEngine emits previewFrameReady() on the GUI thread after it has
 * stored a new frame. main.cpp connects that signal to setFrame(), which copies
 * the frame under a mutex; requestImage() copies it back under the same mutex.
 * QImage is implicitly shared, so both copies are cheap refcount bumps and the
 * pixels are never written by two threads at once.
 *
 * An empty frame is returned honestly as a null image. The QML side shows a
 * "waiting for the first frame" state rather than a black rectangle, so a
 * stalled capture reads as stalled instead of as a black screen.
 *
 * This class is header-only on purpose: it is small, it lives next to the app
 * it serves, and main.cpp only needs to construct it and connect one signal.
 * See README.md for the exact registration block.
 * ============================================================================
 */
class VoltraclipPreviewProvider : public QQuickImageProvider
{
public:
    explicit VoltraclipPreviewProvider(QObject *parent = nullptr)
        : QQuickImageProvider(QQuickImageProvider::Image, QQuickImageProvider::ForceAsynchronousImageLoading)
    {
        setParent(parent);
    }

    ~VoltraclipPreviewProvider() override = default;

    /**
     * Stores the newest composed frame. Called from main.cpp in response to
     * VoltraclipEngine::previewFrameReady(). A null frame is legal and means
     * "the recorder has no pixels right now"; the provider will report that to
     * QML instead of holding the previous frame forever.
     */
    void setFrame(const QImage &frame)
    {
        QMutexLocker locker(&m_mutex);
        m_frame = frame;
    }

    /**
     * Returns a copy of the frame currently held, or a null QImage. Exposed for
     * diagnostics and for tests; QML goes through requestImage().
     */
    QImage frame() const
    {
        QMutexLocker locker(&m_mutex);
        return m_frame;
    }

    /**
     * QQuickImageProvider entry point. `id` is the part of the URL after the
     * scheme, so "voltraclip-preview://frame" arrives here as "frame"; any id
     * is accepted because there is exactly one stream.
     *
     * requestedSize carries the Image element's size when it supplied one. The
     * frame is scaled down to fit only when the request is genuinely smaller,
     * so a 1080p recording is never upscaled into a blurry preview.
     */
    QImage requestImage(const QString &id, QSize *size, const QSize &requestedSize) override
    {
        Q_UNUSED(id);

        QImage current;
        {
            QMutexLocker locker(&m_mutex);
            current = m_frame;
        }

        if (current.isNull()) {
            if (size)
                *size = QSize();
            return QImage();
        }

        if (size)
            *size = current.size();

        if (requestedSize.isValid() && !requestedSize.isEmpty()
            && (requestedSize.width() < current.width() || requestedSize.height() < current.height())) {
            current = current.scaled(requestedSize, Qt::KeepAspectRatio, Qt::SmoothTransformation);
        }

        return current;
    }

    /**
     * QQuickImageProvider's pixmap entry point. VoltraClip only ever serves
     * QImage, so this returns an empty pixmap with the real size filled in
     * rather than fabricating a texture.
     */
    QPixmap requestPixmap(const QString &id, QSize *size, const QSize &requestedSize) override
    {
        const QImage image = requestImage(id, size, requestedSize);
        return image.isNull() ? QPixmap() : QPixmap::fromImage(image);
    }

private:
    mutable QMutex m_mutex;
    QImage m_frame;
};

#endif // VOLTRACLIP_PREVIEWPROVIDER_H
