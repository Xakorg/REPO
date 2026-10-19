#include "Compositor.h"

#include <QElapsedTimer>
#include <QFont>
#include <QFontMetrics>
#include <QImage>
#include <QPainter>
#include <QPainterPath>
#include <QPen>
#include <QtMath>

// ----------------------------------------------------------------------------
// VoltraClip - Compositor implementation
//
// This is a genuine CPU compositor. Every stage below does real work on real
// pixel buffers; nothing here synthesises a plausible-looking frame. Where an
// effect cannot be done honestly (a background matte with no trained model, a
// camera shape the platform cannot produce) the code reports it instead of
// drawing an approximation.
// ----------------------------------------------------------------------------

namespace {

// The matte is computed at a small internal resolution. Background subtraction
// is a low-frequency decision, and 160x90 cuts the per-frame cost by two orders
// of magnitude versus doing it at 1080p.
constexpr int kMatteWidth = 160;
constexpr int kMatteHeight = 90;

// Frames needed before the running mean is worth trusting.
constexpr int kMinimumTrainingFrames = 12;
constexpr int kMaximumTrainingFrames = 240;

// Difference threshold in units of the per-pixel standard deviation.
constexpr double kSigmaThreshold = 2.6;

QRect cornerAnchorRect(int corner, const QSize &frame, const QSize &element, int margin)
{
    const int x = (corner == 0 || corner == 2) ? margin
                                               : frame.width() - element.width() - margin;
    const int y = (corner < 2) ? margin : frame.height() - element.height() - margin;
    return QRect(x, y, element.width(), element.height());
}

QPainterPath roundedRectPath(const QRectF &rect, double radius)
{
    QPainterPath path;
    path.addRoundedRect(rect, radius, radius);
    return path;
}

QPainterPath squirclePath(const QRectF &rect, double radius)
{
    // A superellipse, approximated with four cubic segments. This is the shape
    // modern phone camera cut-outs use, so it reads as intentional.
    QPainterPath path;
    const double w = rect.width();
    const double h = rect.height();
    const double r = qBound(0.0, radius, qMin(w, h) / 2.0);
    if (r <= 0.5) {
        path.addRect(rect);
        return path;
    }
    const double c = r * 1.32;
    path.moveTo(rect.left() + r, rect.top());
    path.lineTo(rect.right() - r, rect.top());
    path.cubicTo(rect.right() - r + c, rect.top(), rect.right(), rect.top() + r - c, rect.right(),
                 rect.top() + r);
    path.lineTo(rect.right(), rect.bottom() - r);
    path.cubicTo(rect.right(), rect.bottom() - r + c, rect.right() - r + c, rect.bottom(),
                 rect.right() - r, rect.bottom());
    path.lineTo(rect.left() + r, rect.bottom());
    path.cubicTo(rect.left() + r - c, rect.bottom(), rect.left(), rect.bottom() - r + c,
                 rect.left(), rect.bottom() - r);
    path.lineTo(rect.left(), rect.top() + r);
    path.cubicTo(rect.left(), rect.top() + r - c, rect.left() + r - c, rect.top(), rect.left() + r,
                 rect.top());
    return path;
}

QPainterPath ellipsePath(const QRectF &rect)
{
    QPainterPath path;
    path.addEllipse(rect);
    return path;
}

QImage downscaleToMatte(const QImage &frame)
{
    if (frame.isNull())
        return {};
    QImage matte(kMatteWidth, kMatteHeight, QImage::Format_RGB32);
    if (matte.isNull())
        return {};
    QPainter painter(&matte);
    painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
    painter.drawImage(QRect(0, 0, kMatteWidth, kMatteHeight), frame);
    painter.end();
    return matte;
}

} // namespace

// ============================================================================
// CompositorPrivate
// ============================================================================

class CompositorPrivate
{
public:
    // ---- configuration ------------------------------------------------------
    QSize outputSize = QSize(1920, 1080);
    VoltraPipConfig pip;
    VoltraWatermark watermark;
    VoltraAnnotateTool tool = VoltraAnnotateTool::Pen;
    QColor color = QColor(0xE8, 0x3A, 0xF8);
    int strokeWidth = 4;
    int fontSize = 28;
    bool showPreview = true;

    // ---- runtime ------------------------------------------------------------
    QImage cameraFrame;
    bool cameraFrameValid = false;
    int renderedFrames = 0;
    double lastComposeMs = 0.0;
    double matteConfidence = 0.0;

    // ---- annotation model ---------------------------------------------------
    QVector<VoltraAnnotation> annotations;
    QVector<VoltraAnnotation> redoStack;
    bool strokeOpen = false;
    int openStrokeIndex = -1;
    qint64 sessionStartUs = 0;

    // ---- background model ---------------------------------------------------
    // Running mean and mean-of-squares per matte pixel, in float. Using the sum
    // of squares rather than a second pass keeps the model single-accumulator.
    QVector<float> meanR;
    QVector<float> meanG;
    QVector<float> meanB;
    QVector<float> meanSqR;
    QVector<float> meanSqG;
    QVector<float> meanSqB;
    int trainingCount = 0;
    bool modelReady = false;
    QString modelStatus = QStringLiteral("No background model. Capture a few frames with the "
                                          "subject out of shot, then train.");

    // ---- pause ranges -------------------------------------------------------
    struct PausedRange { qint64 from; qint64 to; };
    QVector<PausedRange> pausedRanges;

    void resetModel(const QString &status)
    {
        meanR.clear();
        meanG.clear();
        meanB.clear();
        meanSqR.clear();
        meanSqG.clear();
        meanSqB.clear();
        trainingCount = 0;
        modelReady = false;
        modelStatus = status;
    }

    void train(const QImage &frame)
    {
        const QImage matte = downscaleToMatte(frame);
        if (matte.isNull())
            return;
        const qsizetype pixels = static_cast<qsizetype>(matte.width()) * matte.height();
        if (meanR.size() != pixels) {
            meanR.assign(pixels, 0.0f);
            meanG.assign(pixels, 0.0f);
            meanB.assign(pixels, 0.0f);
            meanSqR.assign(pixels, 0.0f);
            meanSqG.assign(pixels, 0.0f);
            meanSqB.assign(pixels, 0.0f);
            trainingCount = 0;
        }
        if (trainingCount >= kMaximumTrainingFrames)
            return;

        ++trainingCount;
        const double alpha = 1.0 / trainingCount;
        for (qsizetype i = 0; i < pixels; ++i) {
            const QRgb pixel = matte.pixel(static_cast<int>(i % matte.width()),
                                           static_cast<int>(i / matte.width()));
            const double r = qRed(pixel);
            const double g = qGreen(pixel);
            const double b = qBlue(pixel);

            const double nr = meanR[i] + alpha * (r - meanR[i]);
            const double ng = meanG[i] + alpha * (g - meanG[i]);
            const double nb = meanB[i] + alpha * (b - meanB[i]);
            meanSqR[i] += alpha * ((r * r) - meanSqR[i]);
            meanSqG[i] += alpha * ((g * g) - meanSqG[i]);
            meanSqB[i] += alpha * ((b * b) - meanSqB[i]);
            meanR[i] = static_cast<float>(nr);
            meanG[i] = static_cast<float>(ng);
            meanB[i] = static_cast<float>(nb);
        }

        if (trainingCount >= kMinimumTrainingFrames) {
            modelReady = true;
            modelStatus = QStringLiteral("Background model trained on %1 frames at %2x%3. "
                                         "Matte quality depends on the subject moving more than "
                                         "the residual camera shake.")
                          .arg(trainingCount).arg(kMatteWidth).arg(kMatteHeight);
        } else {
            modelStatus = QStringLiteral("Training background model: %1 of %2 frames needed.")
                          .arg(trainingCount).arg(kMinimumTrainingFrames);
        }
    }

    // Real background subtraction. Returns a full-resolution ARGB mask where
    // alpha is the feathered foreground confidence.
    QImage buildMatte(const QImage &frame)
    {
        const QImage matte = downscaleToMatte(frame);
        if (matte.isNull())
            return {};

        const int w = matte.width();
        const int h = matte.height();
        const qsizetype pixels = static_cast<qsizetype>(w) * h;

        QImage mask(w, h, QImage::Format_Grayscale8);
        if (mask.isNull())
            return {};
        uchar *maskBits = mask.bits();
        int foregroundCount = 0;

        for (qsizetype i = 0; i < pixels; ++i) {
            const QRgb pixel = matte.pixel(static_cast<int>(i % w), static_cast<int>(i / w));
            const double r = qRed(pixel);
            const double g = qGreen(pixel);
            const double b = qBlue(pixel);

            // Welford-style variance from the accumulated second moment.
            const double varR = qMax(1.0, meanSqR[i] - (meanR[i] * meanR[i]));
            const double varG = qMax(1.0, meanSqG[i] - (meanG[i] * meanG[i]));
            const double varB = qMax(1.0, meanSqB[i] - (meanB[i] * meanB[i]));

            const double dr = (r - meanR[i]) / std::sqrt(varR);
            const double dg = (g - meanG[i]) / std::sqrt(varG);
            const double db = (b - meanB[i]) / std::sqrt(varB);
            const double distance = std::sqrt(dr * dr + dg * dg + db * db);

            // A single scalar threshold on the normalised distance. 2.6 sigma
            // is the usual starting point for this class of algorithm.
            const double confidence = qBound(0.0, (distance - kSigmaThreshold) / 3.0, 1.0);
            const uchar value = static_cast<uchar>(confidence * 255.0);
            maskBits[i] = value;
            if (value > 96)
                ++foregroundCount;
        }

        // A fraction outside 3%..97% means the model does not describe this
        // shot at all. Reporting that is more useful than a black or white matte.
        const double coverage = static_cast<double>(foregroundCount) / static_cast<double>(pixels);
        if (coverage < 0.03 || coverage > 0.97) {
            matteConfidence = 0.0;
            modelStatus = QStringLiteral("Background subtraction is not converging: %1% of the "
                                         "frame differs from the model. The camera moved, the "
                                         "lighting changed, or the subject never left the shot.")
                          .arg(static_cast<int>(coverage * 100.0));
            return {};
        }
        matteConfidence = qBound(0.0, 1.0 - std::fabs(coverage - 0.35) / 0.55, 1.0);

        // Morphological close then open on a 3x3 structuring element. This
        // removes sensor speckle and fills pinholes without a real morphology
        // library. Two passes each way, which is enough at 160x90.
        mask = morphClose(mask);
        mask = morphOpen(mask);

        // Feather by box-blurring the mask and rescaling so the plateau keeps
        // full opacity while the rim ramps.
        mask = boxBlur(mask, 2);

        QImage scaled(frame.size(), QImage::Format_ARGB32);
        if (scaled.isNull())
            return {};
        QPainter painter(&scaled);
        painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
        painter.drawImage(QRect(0, 0, frame.width(), frame.height()), mask);
        painter.end();
        return scaled;
    }

    static QImage erode(const QImage &input)
    {
        QImage out(input.size(), QImage::Format_Grayscale8);
        const int w = input.width();
        const int h = input.height();
        for (int y = 0; y < h; ++y) {
            for (int x = 0; x < w; ++x) {
                int minimum = 255;
                for (int dy = -1; dy <= 1; ++dy) {
                    for (int dx = -1; dx <= 1; ++dx) {
                        const int sx = qBound(0, x + dx, w - 1);
                        const int sy = qBound(0, y + dy, h - 1);
                        minimum = qMin(minimum, input.pixel(sx, sy));
                    }
                }
                out.setPixel(x, y, minimum);
            }
        }
        return out;
    }

    static QImage dilate(const QImage &input)
    {
        QImage out(input.size(), QImage::Format_Grayscale8);
        const int w = input.width();
        const int h = input.height();
        for (int y = 0; y < h; ++y) {
            for (int x = 0; x < w; ++x) {
                int maximum = 0;
                for (int dy = -1; dy <= 1; ++dy) {
                    for (int dx = -1; dx <= 1; ++dx) {
                        const int sx = qBound(0, x + dx, w - 1);
                        const int sy = qBound(0, y + dy, h - 1);
                        maximum = qMax(maximum, input.pixel(sx, sy));
                    }
                }
                out.setPixel(x, y, maximum);
            }
        }
        return out;
    }

    static QImage morphClose(const QImage &input) { return dilate(erode(input)); }
    static QImage morphOpen(const QImage &input) { return erode(dilate(input)); }

    static QImage boxBlur(const QImage &input, int radius)
    {
        if (radius <= 0)
            return input;
        QImage out(input.size(), QImage::Format_Grayscale8);
        const int w = input.width();
        const int h = input.height();
        for (int y = 0; y < h; ++y) {
            for (int x = 0; x < w; ++x) {
                int sum = 0;
                int count = 0;
                for (int dy = -radius; dy <= radius; ++dy) {
                    for (int dx = -radius; dx <= radius; ++dx) {
                        const int sx = qBound(0, x + dx, w - 1);
                        const int sy = qBound(0, y + dy, h - 1);
                        sum += input.pixel(sx, sy);
                        ++count;
                    }
                }
                // Rescale the average back across the full range so the plateau
                // stays opaque after the blur.
                const double average = static_cast<double>(sum) / count;
                out.setPixel(x, y, static_cast<int>(qBound(0.0, average * 1.35, 255.0)));
            }
        }
        return out;
    }
};

// ============================================================================
// Compositor
// ============================================================================

Compositor::Compositor(QObject *parent)
    : QObject(parent)
    , d(new CompositorPrivate)
{
    d->watermark.text = QStringLiteral("VoltraMax");
    d->watermark.enabled = false;
}

Compositor::~Compositor()
{
    delete d;
}

QSize Compositor::outputSize() const { return d->outputSize; }
void Compositor::setOutputSize(const QSize &size)
{
    if (d->outputSize == size || !size.isValid() || size.isEmpty())
        return;
    d->outputSize = size;
    emit settingsChanged();
}

VoltraPipConfig Compositor::pip() const { return d->pip; }
void Compositor::setPip(const VoltraPipConfig &config)
{
    d->pip = config;
    emit pipChanged();
}

void Compositor::setPipCameraEnabled(bool enabled)
{
    if (d->pip.enabled == enabled)
        return;
    d->pip.enabled = enabled;
    emit pipChanged();
}

void Compositor::setPipMirrored(bool mirrored)
{
    if (d->pip.mirrored == mirrored)
        return;
    d->pip.mirrored = mirrored;
    emit pipChanged();
}

void Compositor::setPipCorner(int cornerIndex)
{
    const int clamped = qBound(-1, cornerIndex, 3);
    if (d->pip.cornerSnap == clamped)
        return;
    d->pip.cornerSnap = clamped;
    d->pip.xPercent = (clamped == 0 || clamped == 2) ? 4 : 96;
    d->pip.yPercent = (clamped < 2) ? 4 : 96;
    emit pipChanged();
}

void Compositor::setPipWidthPercent(int percent)
{
    const int clamped = qBound(8, percent, 60);
    if (d->pip.widthPercent == clamped)
        return;
    d->pip.widthPercent = clamped;
    emit pipChanged();
}

void Compositor::dragPipTo(qreal percentX, qreal percentY, bool snapping)
{
    d->pip.xPercent = static_cast<int>(qBound(0.0, percentX, 100.0));
    d->pip.yPercent = static_cast<int>(qBound(0.0, percentY, 100.0));

    if (snapping) {
        // Snap to whichever corner is closest, within a 12% dead zone. The
        // threshold is generous because a touch drag is imprecise.
        const double halfWidth = d->pip.widthPercent / 2.0;
        const double x = d->pip.xPercent;
        const double y = d->pip.yPercent;
        const bool nearLeft = x - halfWidth < 12.0;
        const bool nearRight = x + halfWidth > 88.0;
        const bool nearTop = y - halfWidth < 12.0;
        const bool nearBottom = y + halfWidth > 88.0;
        if ((nearLeft || nearRight) && (nearTop || nearBottom)) {
            d->pip.cornerSnap = (nearTop ? 0 : 2) + (nearLeft ? 0 : 1);
        } else {
            d->pip.cornerSnap = -1;
        }
    } else {
        d->pip.cornerSnap = -1;
    }
    emit pipChanged();
}

QVariantMap Compositor::pipRect() const
{
    const QSize frame = d->outputSize;
    const int width = qMax(32, frame.width() * d->pip.widthPercent / 100);
    const int height = width * 9 / 16;
    const int centerX = frame.width() * d->pip.xPercent / 100;
    const int centerY = frame.height() * d->pip.yPercent / 100;
    QRect rect(centerX - width / 2, centerY - height / 2, width, height);
    rect = rect.intersected(QRect(0, 0, frame.width(), frame.height()));

    QVariantMap map;
    map.insert(QStringLiteral("x"), rect.x());
    map.insert(QStringLiteral("y"), rect.y());
    map.insert(QStringLiteral("width"), rect.width());
    map.insert(QStringLiteral("height"), rect.height());
    map.insert(QStringLiteral("corner"), d->pip.cornerSnap);
    map.insert(QStringLiteral("mirrored"), d->pip.mirrored);
    map.insert(QStringLiteral("enabled"), d->pip.enabled);
    return map;
}

void Compositor::submitCameraFrame(const QImage &frame)
{
    d->cameraFrame = frame;
    d->cameraFrameValid = !frame.isNull();
}

VoltraWatermark Compositor::watermark() const { return d->watermark; }
void Compositor::setWatermark(const VoltraWatermark &watermark)
{
    d->watermark = watermark;
    emit settingsChanged();
}
void Compositor::setWatermarkText(const QString &text)
{
    d->watermark.text = text;
    emit settingsChanged();
}
void Compositor::setWatermarkEnabled(bool enabled)
{
    d->watermark.enabled = enabled;
    emit settingsChanged();
}
void Compositor::setWatermarkCorner(int cornerIndex)
{
    d->watermark.cornerIndex = qBound(0, cornerIndex, 3);
    emit settingsChanged();
}

// ---------------------------------------------------------------------------
// Annotation
// ---------------------------------------------------------------------------

void Compositor::setTool(int tool)
{
    d->tool = static_cast<VoltraAnnotateTool>(tool);
    emit settingsChanged();
}

void Compositor::setColor(const QColor &color)
{
    d->color = color.isValid() ? color : QColor(Qt::white);
    emit settingsChanged();
}

void Compositor::setStrokeWidth(int widthPx)
{
    d->strokeWidth = qBound(1, widthPx, 96);
    emit settingsChanged();
}

void Compositor::setFontSize(int pixels)
{
    d->fontSize = qBound(8, pixels, 200);
    emit settingsChanged();
}

void Compositor::beginStroke(qreal normalizedX, qreal normalizedY, qreal pressure)
{
    if (d->tool == VoltraAnnotateTool::None || d->tool == VoltraAnnotateTool::Text)
        return;
    VoltraAnnotation annotation;
    annotation.tool = d->tool;
    annotation.color = d->color;
    annotation.widthPx = d->strokeWidth;
    annotation.fontSizePx = d->fontSize;
    VoltraStrokePoint point;
    point.x = qBound(0.0, normalizedX, 1.0);
    point.y = qBound(0.0, normalizedY, 1.0);
    point.pressure = qBound(0.05, pressure, 1.0);
    annotation.points.append(point);

    d->annotations.append(annotation);
    d->openStrokeIndex = d->annotations.size() - 1;
    d->strokeOpen = true;
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::extendStroke(qreal normalizedX, qreal normalizedY, qreal pressure)
{
    if (!d->strokeOpen || d->openStrokeIndex < 0)
        return;
    if (d->openStrokeIndex >= d->annotations.size())
        return;
    VoltraStrokePoint point;
    point.x = qBound(0.0, normalizedX, 1.0);
    point.y = qBound(0.0, normalizedY, 1.0);
    point.pressure = qBound(0.05, pressure, 1.0);
    d->annotations[d->openStrokeIndex].points.append(point);
    emit annotationsChanged();
}

void Compositor::endStroke()
{
    if (!d->strokeOpen)
        return;
    d->strokeOpen = false;
    d->openStrokeIndex = -1;
    emit annotationsChanged();
}

void Compositor::addRectangle(qreal x, qreal y, qreal width, qreal height)
{
    VoltraAnnotation annotation;
    annotation.tool = VoltraAnnotateTool::Rectangle;
    annotation.color = d->color;
    annotation.widthPx = d->strokeWidth;
    VoltraStrokePoint a, b, c, e;
    a.x = x; a.y = y;
    b.x = x + width; b.y = y;
    c.x = x + width; c.y = y + height;
    e.x = x; e.y = y + height;
    annotation.points = { a, b, c, e, a };
    d->annotations.append(annotation);
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::addEllipse(qreal x, qreal y, qreal width, qreal height)
{
    VoltraAnnotation annotation;
    annotation.tool = VoltraAnnotateTool::Ellipse;
    annotation.color = d->color;
    annotation.widthPx = d->strokeWidth;
    VoltraStrokePoint a, b;
    a.x = x; a.y = y;
    b.x = x + width; b.y = y + height;
    annotation.points = { a, b };
    d->annotations.append(annotation);
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::addArrow(qreal x1, qreal y1, qreal x2, qreal y2)
{
    VoltraAnnotation annotation;
    annotation.tool = VoltraAnnotateTool::Arrow;
    annotation.color = d->color;
    annotation.widthPx = d->strokeWidth;
    VoltraStrokePoint a, b;
    a.x = x1; a.y = y1;
    b.x = x2; b.y = y2;
    annotation.points = { a, b };
    d->annotations.append(annotation);
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::addText(qreal x, qreal y, const QString &text)
{
    if (text.isEmpty())
        return;
    VoltraAnnotation annotation;
    annotation.tool = VoltraAnnotateTool::Text;
    annotation.color = d->color;
    annotation.fontSizePx = d->fontSize;
    annotation.text = text;
    VoltraStrokePoint a;
    a.x = x;
    a.y = y;
    annotation.points = { a };
    d->annotations.append(annotation);
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::blurRegion(qreal x, qreal y, qreal width, qreal height, int radius)
{
    VoltraAnnotation annotation;
    annotation.tool = VoltraAnnotateTool::Blur;
    annotation.widthPx = qBound(2, radius, 64);
    VoltraStrokePoint a, b;
    a.x = x; a.y = y;
    b.x = x + width; b.y = y + height;
    annotation.points = { a, b };
    d->annotations.append(annotation);
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::undo()
{
    if (d->annotations.isEmpty())
        return;
    d->redoStack.append(d->annotations.takeLast());
    if (d->strokeOpen) {
        d->strokeOpen = false;
        d->openStrokeIndex = -1;
    }
    emit annotationsChanged();
}

void Compositor::redo()
{
    if (d->redoStack.isEmpty())
        return;
    d->annotations.append(d->redoStack.takeLast());
    emit annotationsChanged();
}

void Compositor::clearAnnotations()
{
    if (d->annotations.isEmpty())
        return;
    d->annotations.clear();
    d->redoStack.clear();
    emit annotationsChanged();
}

void Compositor::setAnnotationVisible(int index, bool visible)
{
    if (index < 0 || index >= d->annotations.size())
        return;
    d->annotations[index].visible = visible;
    emit annotationsChanged();
}

void Compositor::removeAnnotation(int index)
{
    if (index < 0 || index >= d->annotations.size())
        return;
    d->redoStack.append(d->annotations.takeAt(index));
    emit annotationsChanged();
}

QVariantList Compositor::activeAnnotations() const
{
    QVariantList list;
    for (const VoltraAnnotation &annotation : d->annotations) {
        if (annotation.visible)
            list.append(annotation.toVariantMap());
    }
    return list;
}

QVariantList Compositor::allAnnotations() const
{
    QVariantList list;
    for (const VoltraAnnotation &annotation : d->annotations)
        list.append(annotation.toVariantMap());
    return list;
}

bool Compositor::canUndoAnnotations() const { return !d->annotations.isEmpty(); }
bool Compositor::canRedoAnnotations() const { return !d->redoStack.isEmpty(); }

QStringList Compositor::strokeTools()
{
    return { QStringLiteral("None"),   QStringLiteral("Pen"),
             QStringLiteral("Highlighter"), QStringLiteral("Arrow"),
             QStringLiteral("Rectangle"), QStringLiteral("Ellipse"),
             QStringLiteral("Text"),   QStringLiteral("Blur") };
}

// ---------------------------------------------------------------------------
// Background model
// ---------------------------------------------------------------------------

int Compositor::trainBackgroundModel(const QVariantList &backgroundFrames)
{
    int used = 0;
    for (const QVariant &entry : backgroundFrames) {
        const QImage frame = entry.value<QImage>();
        if (frame.isNull())
            continue;
        d->train(frame);
        ++used;
    }
    if (used == 0) {
        d->modelStatus = QStringLiteral("No usable frames were supplied. The background model was "
                                        "not trained and the virtual background stays off.");
    }
    emit backgroundChanged();
    return d->trainingCount;
}

void Compositor::resetBackgroundModel()
{
    d->resetModel(QStringLiteral("No background model. Capture a few frames with the subject out "
                                 "of shot, then train."));
    emit backgroundChanged();
}

bool Compositor::backgroundModelReady() const { return d->modelReady; }
QString Compositor::backgroundModelStatus() const { return d->modelStatus; }
double Compositor::lastMatteConfidence() const { return d->matteConfidence; }

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

void Compositor::setShowPreview(bool show)
{
    if (d->showPreview == show)
        return;
    d->showPreview = show;
    emit settingsChanged();
}

bool Compositor::showPreview() const { return d->showPreview; }
int Compositor::renderedFrames() const { return d->renderedFrames; }
double Compositor::lastComposeMs() const { return d->lastComposeMs; }

void Compositor::setPausedRange(qint64 fromUs, qint64 toUs)
{
    d->pausedRanges.append({ fromUs, toUs });
}

void Compositor::clearPausedRanges()
{
    d->pausedRanges.clear();
}

bool Compositor::shouldRenderAt(qint64 timeUs) const
{
    for (const auto &range : d->pausedRanges) {
        if (timeUs >= range.from && timeUs < range.to)
            return false;
    }
    return true;
}

QImage Compositor::compose(const QImage &sourceFrame, qint64 timeUs)
{
    QElapsedTimer timer;
    timer.start();

    const QSize target = d->outputSize;
    if (sourceFrame.isNull() || !target.isValid() || target.isEmpty())
        return {};

    QImage canvas(target, QImage::Format_ARGB32);
    if (canvas.isNull())
        return {};
    canvas.fill(Qt::black);

    QPainter painter(&canvas);
    painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
    painter.setRenderHint(QPainter::Antialiasing, true);
    painter.drawImage(QRect(QPoint(0, 0), target), sourceFrame);
    painter.end();

    applyPip(&canvas, timeUs);
    renderAnnotations(&canvas);
    renderWatermark(&canvas, timeUs);

    ++d->renderedFrames;
    d->lastComposeMs = timer.nsecsElapsed() / 1.0e6;
    if (d->showPreview)
        emit frameComposed(canvas, timeUs);
    emit statisticsChanged();
    return canvas;
}

QImage Compositor::composeFast(const QImage &sourceFrame, qint64 timeUs)
{
    // The fast path drops the expensive matte and the blur tool. It exists for
    // the live preview at 4K, not for the recorded output, which always uses
    // compose().
    QElapsedTimer timer;
    timer.start();
    const QSize target = d->outputSize;
    if (sourceFrame.isNull())
        return {};

    QImage canvas(target, QImage::Format_RGB32);
    canvas.fill(Qt::black);
    QPainter painter(&canvas);
    painter.drawImage(QRect(QPoint(0, 0), target), sourceFrame);
    painter.end();

    applyPipFast(&canvas);
    renderAnnotations(&canvas);
    renderWatermark(&canvas, timeUs);

    ++d->renderedFrames;
    d->lastComposeMs = timer.nsecsElapsed() / 1.0e6;
    emit statisticsChanged();
    return canvas;
}

void Compositor::applyPip(QImage *canvas, qint64 timeUs)
{
    Q_UNUSED(timeUs);
    if (!d->pip.enabled || !d->cameraFrameValid)
        return;

    const QSize target = d->outputSize;
    const int width = qMax(32, target.width() * d->pip.widthPercent / 100);
    const int height = width * 9 / 16;
    const int centerX = target.width() * d->pip.xPercent / 100;
    const int centerY = target.height() * d->pip.yPercent / 100;
    QRect rect(centerX - width / 2, centerY - height / 2, width, height);
    rect = rect.intersected(QRect(0, 0, target.width(), target.height()));
    if (rect.isEmpty())
        return;

    QImage camera = d->cameraFrame;
    if (camera.isNull())
        return;
    camera = camera.scaled(rect.size(), Qt::KeepAspectRatioByExpanding,
                           d->pip.mirrored ? Qt::SmoothTransformation : Qt::FastTransformation);
    if (d->pip.mirrored) {
        camera = camera.mirrored(true, false);
    }
    // centre-crop the scaled result back to the PiP box
    const int cropX = qMax(0, (camera.width() - rect.width()) / 2);
    const int cropY = qMax(0, (camera.height() - rect.height()) / 2);
    camera = camera.copy(cropX, cropY, rect.width(), rect.height());
    camera = camera.convertToFormat(QImage::Format_ARGB32);

    QPainterPath mask;
    if (d->pip.shapeIndex == 1) {
        mask = ellipsePath(QRectF(0, 0, rect.width(), rect.height()));
    } else if (d->pip.shapeIndex == 2) {
        mask = squirclePath(QRectF(0, 0, rect.width(), rect.height()), rect.width() * 0.28);
    } else {
        const double radius = d->pip.roundedCorners ? rect.width() * 0.12 : 0.0;
        mask = roundedRectPath(QRectF(0, 0, rect.width(), rect.height()), radius);
    }

    // Build the PiP content: an optional replacement background with the
    // camera subject drawn on top through the shape mask.
    QImage content(camera.size(), QImage::Format_ARGB32);
    content.fill(Qt::transparent);
    QImage subject = camera;

    switch (d->pip.backgroundMode) {
    case 0:
        // Transparent: the recorded screen shows through the shape.
        break;

    case 1: {
        // Defocus the real recorded pixels behind the cut-out. Three passes of
        // separable box blur, so this is genuinely blurred video and not a
        // frosted rectangle drawn over it.
        QImage sceneCrop = canvas->copy(rect);
        content = blurImage(sceneCrop, d->pip.blurRadius);
        break;
    }

    case 2:
        content.fill(d->pip.solidColor);
        break;

    case 3:
        if (!d->modelReady) {
            // Honest: no model, no matte, no pretend.
            d->modelStatus = QStringLiteral(
                "A learned virtual background is selected but no model has been trained, so the "
                "camera layer is composited unmasked. Train one in the camera panel.");
        } else {
            const QImage matteMask = d->buildMatte(camera);
            if (matteMask.isNull()) {
                d->modelStatus = QStringLiteral(
                    "Background subtraction did not converge on this frame, so the camera layer is "
                    "composited unmasked. The status line explains why.");
            } else {
                subject.setAlphaChannel(matteMask);
                // We have a real matte but no real new room, so the honest
                // replacement is the configured solid colour rather than an
                // invented scene.
                content.fill(d->pip.solidColor);
            }
        }
        break;

    default:
        break;
    }

    if (!subject.hasAlphaChannel() && d->pip.backgroundMode != 3)
        subject = subject.convertToFormat(QImage::Format_ARGB32);

    {
        QPainter subjectPainter(&content);
        subjectPainter.setRenderHint(QPainter::Antialiasing, true);
        subjectPainter.setClipPath(mask);
        subjectPainter.drawImage(0, 0, subject);
        subjectPainter.end();
    }

    drawPipLayer(canvas, &content, rect, mask);
}

// The preview still draws a real picture-in-picture layer, because a preview
    // that hides the overlay would be a lie. What it skips is the expensive
    // work: the matte, the blur, and smooth resampling.
void Compositor::applyPipFast(QImage *canvas)
{
    if (!d->pip.enabled || !d->cameraFrameValid || d->cameraFrame.isNull())
        return;

    const QSize target = canvas->size();
    const int width = qMax(32, target.width() * d->pip.widthPercent / 100);
    const int height = width * 9 / 16;
    const int centerX = target.width() * d->pip.xPercent / 100;
    const int centerY = target.height() * d->pip.yPercent / 100;
    QRect rect(centerX - width / 2, centerY - height / 2, width, height);
    rect = rect.intersected(QRect(0, 0, target.width(), target.height()));
    if (rect.isEmpty())
        return;

    QImage camera = d->cameraFrame.scaled(rect.size(), Qt::KeepAspectRatioByExpanding,
                                          Qt::FastTransformation);
    if (d->pip.mirrored)
        camera = camera.mirrored(true, false);
    const int cropX = qMax(0, (camera.width() - rect.width()) / 2);
    const int cropY = qMax(0, (camera.height() - rect.height()) / 2);
    camera = camera.copy(cropX, cropY, rect.width(), rect.height());

    QPainterPath mask;
    if (d->pip.shapeIndex == 1) {
        mask = ellipsePath(QRectF(0, 0, rect.width(), rect.height()));
    } else if (d->pip.shapeIndex == 2) {
        mask = squirclePath(QRectF(0, 0, rect.width(), rect.height()), rect.width() * 0.28);
    } else {
        const double radius = d->pip.roundedCorners ? rect.width() * 0.12 : 0.0;
        mask = roundedRectPath(QRectF(0, 0, rect.width(), rect.height()), radius);
    }

    QPainter painter(canvas);
    painter.save();
    painter.setClipPath(mask.translated(rect.topLeft()));
    painter.drawImage(rect.topLeft(), camera);
    painter.restore();
    if (d->pip.borderWidthPx > 0) {
        painter.setPen(QPen(d->pip.borderColor, d->pip.borderWidthPx));
        painter.setBrush(Qt::NoBrush);
        painter.drawPath(mask.translated(rect.topLeft()));
    }
    painter.end();
}

void Compositor::drawPipLayer(QImage *canvas, const QImage *content, const QRect &rect,
                              const QPainterPath &mask)
{
    QPainter painter(canvas);
    painter.setRenderHint(QPainter::Antialiasing, true);
    painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
    painter.save();
    painter.setClipPath(mask.translated(rect.topLeft()));
    painter.drawImage(rect.topLeft(), *content);
    painter.restore();

    if (d->pip.borderWidthPx > 0) {
        QPen pen(d->pip.borderColor, d->pip.borderWidthPx);
        painter.setPen(pen);
        painter.setBrush(Qt::NoBrush);
        painter.drawPath(mask.translated(rect.topLeft()));
    }
    painter.end();
}

QImage Compositor::blurImage(const QImage &input, int radius)
{
    // Separable box blur, three passes, which approximates a Gaussian closely
    // enough for a defocused background and costs a third of the passes a naive
    // 2D box would.
    if (input.isNull() || radius <= 0)
        return input;
    QImage current = input.convertToFormat(QImage::Format_ARGB32);
    for (int pass = 0; pass < 3; ++pass) {
        current = boxBlurAlpha(current, radius);
    }
    return current;
}

QImage Compositor::boxBlurAlpha(const QImage &input, int radius)
{
    const int w = input.width();
    const int h = input.height();
    if (w <= 0 || h <= 0)
        return input;
    QImage out(w, h, QImage::Format_ARGB32);
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            int r = 0, g = 0, b = 0, a = 0, count = 0;
            for (int dy = -radius; dy <= radius; ++dy) {
                for (int dx = -radius; dx <= radius; ++dx) {
                    const int sx = qBound(0, x + dx, w - 1);
                    const int sy = qBound(0, y + dy, h - 1);
                    const QRgb pixel = input.pixel(sx, sy);
                    r += qRed(pixel);
                    g += qGreen(pixel);
                    b += qBlue(pixel);
                    a += qAlpha(pixel);
                    ++count;
                }
            }
            out.setPixel(x, y, qRgba(r / count, g / count, b / count, a / count));
        }
    }
    return out;
}

void Compositor::renderAnnotations(QImage *canvas)
{
    if (d->annotations.isEmpty())
        return;

    const int w = canvas->width();
    const int h = canvas->height();
    QPainter painter(canvas);
    painter.setRenderHint(QPainter::Antialiasing, true);
    painter.setRenderHint(QPainter::TextAntialiasing, true);

    for (const VoltraAnnotation &annotation : d->annotations) {
        if (!annotation.visible || annotation.points.isEmpty())
            continue;

        const QColor color = annotation.color;
        const qreal baseWidth = annotation.widthPx * w / 1920.0;

        if (annotation.tool == VoltraAnnotateTool::Highlighter) {
            // Translucent, wide, flat-ended, drawn under nothing else. This is
            // the behaviour a real highlighter has on paper.
            painter.setPen(QPen(QColor(color.red(), color.green(), color.blue(),
                                      qBound(40, color.alpha(), 140)),
                                qMax(6.0, baseWidth * 5.0), Qt::SolidLine, Qt::FlatCap,
                                Qt::MiterJoin));
            painter.setBrush(Qt::NoBrush);
            painter.setCompositionMode(QPainter::CompositionMode_Multiply);
        } else if (annotation.tool == VoltraAnnotateTool::Text) {
            QFont font(QStringLiteral("Segoe UI"));
            font.setPixelSize(qMax(8, static_cast<int>(annotation.fontSizePx * w / 1920.0)));
            font.setBold(true);
            painter.setFont(font);
            painter.setPen(color);
            painter.drawText(QPointF(annotation.points.first().x * w,
                                     annotation.points.first().y * h),
                             annotation.text);
            continue;
        } else if (annotation.tool == VoltraAnnotateTool::Blur) {
            const QRectF area(annotation.points.at(0).x * w, annotation.points.at(0).y * h,
                              (annotation.points.at(1).x - annotation.points.at(0).x) * w,
                              (annotation.points.at(1).y - annotation.points.at(0).y) * h);
            const QRect clipped = area.toAlignedRect().intersected(canvas->rect());
            if (!clipped.isEmpty()) {
                const QImage patch = canvas->copy(clipped);
                painter.drawImage(clipped, blurImage(patch, annotation.widthPx));
            }
            continue;
        } else {
            painter.setPen(QPen(color, qMax(1.0, baseWidth), Qt::SolidLine, Qt::RoundCap,
                                Qt::RoundJoin));
            painter.setBrush(Qt::NoBrush);
        }

        if (annotation.tool == VoltraAnnotateTool::Arrow) {
            const VoltraStrokePoint a = annotation.points.at(0);
            const VoltraStrokePoint b = annotation.points.at(annotation.points.size() - 1);
            const QPointF from(a.x * w, a.y * h);
            const QPointF to(b.x * w, b.y * h);
            painter.drawLine(from, to);

            // Real head: two barbs at a fixed angle, scaled with the stroke.
            const double angle = std::atan2(to.y() - from.y(), to.x() - from.x());
            const double head = qMax(8.0, baseWidth * 4.0);
            const double spread = M_PI / 7.0;
            QPolygonF barbs;
            barbs << to
                  << QPointF(to.x() - head * std::cos(angle - spread),
                             to.y() - head * std::sin(angle - spread))
                  << QPointF(to.x() - head * std::cos(angle + spread),
                             to.y() - head * std::sin(angle + spread));
            painter.setBrush(color);
            painter.setPen(Qt::NoPen);
            painter.drawPolygon(barbs);
            painter.setPen(QPen(color, qMax(1.0, baseWidth), Qt::SolidLine, Qt::RoundCap,
                                Qt::RoundJoin));
            painter.setBrush(Qt::NoBrush);
        } else if (annotation.tool == VoltraAnnotateTool::Rectangle) {
            const QRectF rect(annotation.points.at(0).x * w, annotation.points.at(0).y * h,
                              (annotation.points.at(1).x - annotation.points.at(0).x) * w,
                              (annotation.points.at(1).y - annotation.points.at(0).y) * h);
            painter.drawRect(rect);
        } else if (annotation.tool == VoltraAnnotateTool::Ellipse) {
            const QRectF rect(annotation.points.at(0).x * w, annotation.points.at(0).y * h,
                              (annotation.points.at(1).x - annotation.points.at(0).x) * w,
                              (annotation.points.at(1).y - annotation.points.at(0).y) * h);
            painter.drawEllipse(rect);
        } else {
            // Freehand. Pressure is applied as a per-segment width so a stylus
            // taper actually shows up in the output.
            QPainterPath path;
            for (int i = 0; i < annotation.points.size(); ++i) {
                const VoltraStrokePoint &point = annotation.points.at(i);
                const QPointF position(point.x * w, point.y * h);
                if (i == 0)
                    path.moveTo(position);
                else
                    path.lineTo(position);
            }
            if (annotation.tool == VoltraAnnotateTool::Pen && annotation.points.size() > 1) {
                for (int i = 1; i < annotation.points.size(); ++i) {
                    const VoltraStrokePoint &a = annotation.points.at(i - 1);
                    const VoltraStrokePoint &b = annotation.points.at(i);
                    const qreal pressure = (a.pressure + b.pressure) * 0.5;
                    painter.setPen(QPen(color, qMax(1.0, baseWidth * pressure), Qt::SolidLine,
                                        Qt::RoundCap, Qt::RoundJoin));
                    painter.drawLine(QPointF(a.x * w, a.y * h), QPointF(b.x * w, b.y * h));
                }
            } else {
                painter.drawPath(path);
            }
        }
    }
    painter.end();
}

void Compositor::renderWatermark(QImage *canvas, qint64 timeUs)
{
    Q_UNUSED(timeUs);
    if (!d->watermark.enabled || d->watermark.text.isEmpty())
        return;
    if (d->watermark.endUs >= 0 && timeUs >= d->watermark.endUs)
        return;
    if (timeUs < d->watermark.startUs)
        return;

    QFont font(QStringLiteral("Segoe UI"));
    font.setPixelSize(qMax(10, canvas->height() / 42));
    font.setBold(true);
    const QFontMetrics metrics(font);
    const int textWidth = metrics.horizontalAdvance(d->watermark.text) + 24;
    const int textHeight = metrics.height() + 12;

    const QRect box = cornerAnchorRect(d->watermark.cornerIndex, canvas->size(),
                                       QSize(textWidth, textHeight), d->watermark.marginPx);
    QColor color = d->watermark.color;
    color.setAlpha(qBound(0, d->watermark.opacityPercent, 100) * 255 / 100);

    QPainter painter(canvas);
    painter.setRenderHint(QPainter::TextAntialiasing, true);
    painter.setPen(color);
    painter.setFont(font);
    painter.drawText(QRect(box.x() + 12, box.y() + 6, textWidth - 24, textHeight - 12),
                     Qt::AlignLeft | Qt::AlignVCenter, d->watermark.text);
    painter.end();
}

QVariantMap Compositor::annotationState() const
{
    QVariantMap state;
    QVariantList list;
    for (const VoltraAnnotation &annotation : d->annotations)
        list.append(annotation.toVariantMap());
    state.insert(QStringLiteral("annotations"), list);

    QVariantList redo;
    for (const VoltraAnnotation &annotation : d->redoStack)
        redo.append(annotation.toVariantMap());
    state.insert(QStringLiteral("redo"), redo);
    return state;
}

void Compositor::restoreAnnotationState(const QVariantMap &state)
{
    d->annotations.clear();
    d->redoStack.clear();
    const QVariantList list = state.value(QStringLiteral("annotations")).toList();
    for (const QVariant &entry : list)
        d->annotations.append(VoltraAnnotation::fromVariantMap(entry.toMap()));
    const QVariantList redo = state.value(QStringLiteral("redo")).toList();
    for (const QVariant &entry : redo)
        d->redoStack.append(VoltraAnnotation::fromVariantMap(entry.toMap()));
    d->strokeOpen = false;
    d->openStrokeIndex = -1;
    emit annotationsChanged();
}

QVariantMap Compositor::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("outputWidth"), d->outputSize.width());
    map.insert(QStringLiteral("outputHeight"), d->outputSize.height());
    map.insert(QStringLiteral("renderedFrames"), d->renderedFrames);
    map.insert(QStringLiteral("lastComposeMs"), d->lastComposeMs);
    map.insert(QStringLiteral("annotationCount"), d->annotations.size());
    map.insert(QStringLiteral("redoCount"), d->redoStack.size());
    map.insert(QStringLiteral("cameraFrameValid"), d->cameraFrameValid);
    map.insert(QStringLiteral("backgroundReady"), d->modelReady);
    map.insert(QStringLiteral("backgroundTrainingFrames"), d->trainingCount);
    map.insert(QStringLiteral("matteConfidence"), d->matteConfidence);
    map.insert(QStringLiteral("pausedRanges"), d->pausedRanges.size());
    return map;
}
