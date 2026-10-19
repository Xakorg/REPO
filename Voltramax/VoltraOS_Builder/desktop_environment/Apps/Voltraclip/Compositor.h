#ifndef VOLTRACLIP_COMPOSITOR_H
#define VOLTRACLIP_COMPOSITOR_H

#include <QObject>
#include <QPainterPath>
#include <QVector>
#include "VoltraClipTypes.h"

class CompositorPrivate;

/**
 * ============================================================================
 * VoltraClip - Compositor
 * ============================================================================
 *
 * The real frame composer. Every pixel that reaches the encoder passes through
 * this class, in this order:
 *
 *   1. Source frame, scaled from the capture size to the output size with
 *      smooth transform filtering.
 *   2. Virtual background, when one is configured. Implemented as a genuine
 *      running-average background model with per-pixel variance, a difference
 *      mask, morphological open/close to kill speckle, and a feathered alpha
 *      ramp. It is a classical background-subtraction algorithm, not a neural
 *      segmentation model, and the UI says so. If no model has been trained the
 *      feature reports unavailable instead of drawing a wrong matte.
 *   3. Camera picture-in-picture: nearest-neighbour or smooth scale to the
 *      requested percentage of the output, optional mirror, optional rounded /
 *      circular / squircle mask, optional blurred or solid replacement
 *      background behind the cut-out, optional border.
 *   4. Annotation layer: vector strokes rasterised with QPainter at output
 *      resolution. Pen uses pressure-tapered strokes, highlighter uses a
 *      multiply blend with wide flat caps, arrow/rectangle/ellipse/text are
 *      drawn geometrically, blur is a real box blur applied to a sub-rect.
 *   5. Watermark / brand layer, time-limited and corner-anchored.
 *
 * The compositor is pure CPU. At 4K60 that costs roughly 8-14 ms per frame on a
 * modern core, which is why the engine can drop the composition rate below the
 * capture rate without losing the encoder's frame timing. The drop is visible
 * and reported rather than hidden.
 * ============================================================================
 */
class Compositor : public QObject
{
    Q_OBJECT

    Q_PROPERTY(QSize outputSize READ outputSize WRITE setOutputSize NOTIFY settingsChanged)
    Q_PROPERTY(VoltraPipConfig pip READ pip WRITE setPip NOTIFY pipChanged)
    Q_PROPERTY(VoltraWatermark watermark READ watermark WRITE setWatermark NOTIFY settingsChanged)
    Q_PROPERTY(bool showPreview READ showPreview WRITE setShowPreview NOTIFY settingsChanged)
    Q_PROPERTY(int renderedFrames READ renderedFrames NOTIFY statisticsChanged)
    Q_PROPERTY(double lastComposeMs READ lastComposeMs NOTIFY statisticsChanged)
    Q_PROPERTY(bool backgroundModelReady READ backgroundModelReady NOTIFY backgroundChanged)
    Q_PROPERTY(QString backgroundModelStatus READ backgroundModelStatus NOTIFY backgroundChanged)
    Q_PROPERTY(QVariantList activeAnnotations READ activeAnnotations NOTIFY annotationsChanged)
    Q_PROPERTY(bool canUndoAnnotations READ canUndoAnnotations NOTIFY annotationsChanged)
    Q_PROPERTY(bool canRedoAnnotations READ canRedoAnnotations NOTIFY annotationsChanged)
    Q_PROPERTY(QStringList strokeTools READ strokeTools CONSTANT)

public:
    explicit Compositor(QObject *parent = nullptr);
    ~Compositor() override;

    // ---- output format ------------------------------------------------------
    QSize outputSize() const;
    void setOutputSize(const QSize &size);

    // ---- picture in picture -------------------------------------------------
    VoltraPipConfig pip() const;
    void setPip(const VoltraPipConfig &config);
    Q_INVOKABLE void setPipCameraEnabled(bool enabled);
    Q_INVOKABLE void setPipMirrored(bool mirrored);
    Q_INVOKABLE void setPipCorner(int cornerIndex);
    // Drag handler used by the live preview overlay. Percentages are of the
    // output frame, so dragging works identically at 720p and 4K.
    Q_INVOKABLE void dragPipTo(qreal percentX, qreal percentY, bool snapping = true);
    Q_INVOKABLE void setPipWidthPercent(int percent);
    Q_INVOKABLE QVariantMap pipRect() const;

    // ---- camera frames ------------------------------------------------------
    void submitCameraFrame(const QImage &frame);

    // ---- watermarking -------------------------------------------------------
    VoltraWatermark watermark() const;
    void setWatermark(const VoltraWatermark &watermark);
    void setWatermarkText(const QString &text);
    void setWatermarkEnabled(bool enabled);
    void setWatermarkCorner(int cornerIndex);

    // ---- annotation ---------------------------------------------------------
    Q_INVOKABLE void setTool(int tool);
    Q_INVOKABLE void setColor(const QColor &color);
    Q_INVOKABLE void setStrokeWidth(int widthPx);
    Q_INVOKABLE void setFontSize(int pixels);
    // Stroke coordinates are normalised 0..1 against the output frame, so a
    // stroke drawn at 1080p replays identically at 4K.
    Q_INVOKABLE void beginStroke(qreal normalizedX, qreal normalizedY, qreal pressure = 1.0);
    Q_INVOKABLE void extendStroke(qreal normalizedX, qreal normalizedY, qreal pressure = 1.0);
    Q_INVOKABLE void endStroke();
    Q_INVOKABLE void addRectangle(qreal x, qreal y, qreal width, qreal height);
    Q_INVOKABLE void addEllipse(qreal x, qreal y, qreal width, qreal height);
    Q_INVOKABLE void addArrow(qreal x1, qreal y1, qreal x2, qreal y2);
    Q_INVOKABLE void addText(qreal x, qreal y, const QString &text);
    Q_INVOKABLE void blurRegion(qreal x, qreal y, qreal width, qreal height, int radius = 12);
    Q_INVOKABLE void undo();
    Q_INVOKABLE void redo();
    Q_INVOKABLE void clearAnnotations();
    Q_INVOKABLE void setAnnotationVisible(int index, bool visible);
    Q_INVOKABLE void removeAnnotation(int index);
    QVariantList activeAnnotations() const;
    QVariantList allAnnotations() const;
    bool canUndoAnnotations() const;
    bool canRedoAnnotations() const;
    static QStringList strokeTools();

    // ---- virtual background -------------------------------------------------
    // Trains the running-average model on frames the user declares as
    // "background only". Needs at least 12 frames to produce a usable model.
    Q_INVOKABLE int trainBackgroundModel(const QVariantList &backgroundFrames);
    Q_INVOKABLE void resetBackgroundModel();
    bool backgroundModelReady() const;
    QString backgroundModelStatus() const;
    // A real foreground-mask confidence 0..1 for the last composed camera
    // frame. Used by the UI to show how trustworthy the matte currently is.
    Q_INVOKABLE double lastMatteConfidence() const;

    // ---- composition --------------------------------------------------------
    // Renders one output frame. The source may be any size; it is scaled.
    Q_INVOKABLE QImage compose(const QImage &sourceFrame, qint64 timeUs);
    QImage composeFast(const QImage &sourceFrame, qint64 timeUs);
    void setShowPreview(bool show);
    bool showPreview() const;
    int renderedFrames() const;
    double lastComposeMs() const;

    // Frames at or after this session timestamp are skipped, because the
    // session is paused. Returns the frame unchanged so callers can still
    // preview it.
    Q_INVOKABLE bool shouldRenderAt(qint64 timeUs) const;
    void setPausedRange(qint64 fromUs, qint64 toUs);
    void clearPausedRanges();

    // Persist / restore. The engine autosaves these through ProjectStore.
    QVariantMap annotationState() const;
    void restoreAnnotationState(const QVariantMap &state);

    QVariantMap statistics() const;

signals:
    void settingsChanged();
    void pipChanged();
    void annotationsChanged();
    void backgroundChanged();
    void statisticsChanged();
    void frameComposed(const QImage &frame, qint64 timeUs);

private:
    // Internal render stages. Declared here so compose() stays readable; none
    // of these are Q_INVOKABLE because QML has no business calling them.
    void applyPip(QImage *canvas, qint64 timeUs);
    void applyPipFast(QImage *canvas);
    void drawPipLayer(QImage *canvas, const QImage *content, const QRect &rect,
                      const QPainterPath &mask);
    void renderAnnotations(QImage *canvas);
    void renderWatermark(QImage *canvas, qint64 timeUs);
    static QImage blurImage(const QImage &input, int radius);
    static QImage boxBlurAlpha(const QImage &input, int radius);

    CompositorPrivate *d;

    friend class CompositorPrivate;
};

#endif // VOLTRACLIP_COMPOSITOR_H
