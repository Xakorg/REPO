#include "Thumbnailer.h"

#include <QBuffer>
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFileInfo>
#include <QFont>
#include <QFontMetrics>
#include <QGuiApplication>
#include <QImageReader>
#include <QPainter>
#include <QPainterPath>
#include <QUrl>
#include <QtMath>

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
#  include <QMediaPlayer>
#  include <QVideoSink>
#  include <QVideoFrame>
#endif

// ----------------------------------------------------------------------------
// VoltraClip - Thumbnailer implementation
//
// Nothing here invents an image. Every pixel comes either from a composed frame
// the recorder already had, or from a real decode through Qt Multimedia. When a
// decode is impossible, the functions return null and say why.
// ----------------------------------------------------------------------------

namespace {

// Contact sheet limits. Beyond these we refuse rather than quietly shrinking,
// because a silently resized sheet looks like a bug in the UI.
constexpr int kMaxSheetEdge = 4096;

// Cell geometry when the caller does not force a size.
constexpr int kDefaultCellWidth = 320;
constexpr int kGutter = 8;
constexpr int kCellLabelHeight = 26;

QColor parseHexColor(const QString &hex, const QColor &fallback)
{
    if (hex.isEmpty())
        return fallback;
    QColor color(hex);
    return color.isValid() ? color : fallback;
}

QString formatTimecode(qint64 timeUs)
{
    const qint64 totalMs = timeUs / 1000;
    const qint64 minutes = totalMs / 60000;
    const qint64 seconds = (totalMs / 1000) % 60;
    const qint64 millis = totalMs % 1000;
    return QStringLiteral("%1:%2.%3")
        .arg(minutes, 2, 10, QLatin1Char('0'))
        .arg(seconds, 2, 10, QLatin1Char('0'))
        .arg(millis, 3, 10, QLatin1Char('0'));
}

QPainterPath roundedRectPathFor(const QRectF &rect, double radius)
{
    QPainterPath path;
    if (radius <= 0.0) {
        path.addRect(rect);
        return path;
    }
    path.addRoundedRect(rect, radius, radius);
    return path;
}

// Draws the same chrome a poster frame gets: a bottom scrim and a left-aligned
// title, so library tiles and the poster look like one product.
void applyChrome(QPainter *painter, const QSize &size, const QString &title,
                 const VoltraWatermark &watermark)
{
    if (!title.isEmpty()) {
        const int scrimHeight = qMax(40, size.height() / 8);
        QLinearGradient gradient(0, size.height() - scrimHeight, 0, size.height());
        gradient.setColorAt(0.0, QColor(0, 0, 0, 0));
        gradient.setColorAt(1.0, QColor(0, 0, 0, 200));
        painter->fillRect(QRect(0, size.height() - scrimHeight, size.width(), scrimHeight),
                          gradient);

        QFont font = painter->font();
        font.setPointSizeF(qMax(10.0, size.height() * 0.045));
        font.setBold(true);
        painter->setFont(font);
        painter->setPen(QColor(255, 255, 255, 235));

        QFontMetrics metrics(font);
        const int left = qMax(10, size.width() / 40);
        const int bottom = qMax(8, size.height() / 40);
        const int available = size.width() - left * 2;
        const QString elided = metrics.elidedText(title, Qt::ElideRight, available);
        painter->drawText(QRect(left, size.height() - bottom - metrics.height(),
                                available, metrics.height()),
                          Qt::AlignLeft | Qt::AlignVCenter, elided);
    }

    if (!watermark.text.isEmpty()) {
        QFont font = painter->font();
        font.setPointSizeF(qMax(8.0, size.height() * 0.030));
        font.setBold(false);
        painter->setFont(font);
        QFontMetrics metrics(font);
        const int right = qMax(8, size.width() / 40);
        const int top = qMax(6, size.height() / 40);
        painter->setPen(QColor(255, 255, 255, 190));
        const int available = size.width() / 2;
        const QString elided = metrics.elidedText(watermark.text, Qt::ElideRight, available);
        painter->drawText(QRect(size.width() - right - available, top, available, metrics.height()),
                          Qt::AlignRight | Qt::AlignVCenter, elided);
    }
}

// Centre-crop to an exact target size, which is what every surface in the app
// wants. Scaled(), with the aspect crop, avoids letterboxing a poster.
QImage centreCrop(const QImage &source, const QSize &target)
{
    if (source.isNull() || target.isEmpty())
        return QImage();
    const QSize scaled = source.size().scaled(target, Qt::KeepAspectRatioByExpanding);
    const QImage expanded = source.scaled(scaled, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
    const QPoint origin((expanded.width() - target.width()) / 2,
                        (expanded.height() - target.height()) / 2);
    return expanded.copy(origin, target);
}

} // namespace

// ============================================================================
// Thumbnailer::Impl
// ============================================================================

class Thumbnailer::Impl
{
public:
    QString lastError;
    int lastDecodeErrorMs = 0;
    int lastCellWidth = 0;
    int lastCellHeight = 0;
    qint64 framesDecoded = 0;
    qint64 cellsUnavailable = 0;
};

// ============================================================================
// Thumbnailer
// ============================================================================

Thumbnailer::Thumbnailer(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
}

Thumbnailer::~Thumbnailer()
{
    delete d;
}

// ----------------------------------------------------------------------------
// Capability
// ----------------------------------------------------------------------------

bool Thumbnailer::decoderAvailable()
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    return true;
#else
    return false;
#endif
}

QString Thumbnailer::decoderStatus()
{
#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    return QStringLiteral("Qt Multimedia is linked, so VoltraClip can decode real frames from the "
                          "master file at arbitrary timeline positions.");
#else
    return QStringLiteral(
        "Qt Multimedia is not linked into this build, so VoltraClip cannot decode frames from "
        "inside a finished file. Poster frames still work: they are taken from the last frame the "
        "recorder composed, which needs no decoder. The timeline scrubber falls back to the audio "
        "waveform and the motion curve. Add Qt6::Multimedia to CMakeLists.txt to enable frame "
        "scrubbing and contact sheets.");
#endif
}

// ----------------------------------------------------------------------------
// Poster frames
// ----------------------------------------------------------------------------

QImage Thumbnailer::makePosterFromLiveFrame(const QImage &composedFrame, const QString &title,
                                             const VoltraWatermark &watermark)
{
    if (composedFrame.isNull()) {
        d->lastError = QStringLiteral("The recorder did not hold a composed frame, so there is no "
                                      "live poster to build from.");
        return QImage();
    }

    // 16:9 at 1280 wide is what the library grid and the share sheet both want.
    QImage poster = centreCrop(composedFrame, QSize(1280, 720));
    if (poster.isNull()) {
        d->lastError = QStringLiteral("The composed frame could not be rescaled to the poster size.");
        return QImage();
    }

    QPainter painter(&poster);
    painter.setRenderHint(QPainter::Antialiasing, true);
    applyChrome(&painter, poster.size(), title, watermark);
    painter.end();

    ++d->framesDecoded;
    return poster;
}

QImage Thumbnailer::makePosterAt(const QString &videoPath, qint64 timeUs, const QString &title,
                                 const VoltraWatermark &watermark)
{
    d->lastError.clear();
    d->lastDecodeErrorMs = 0;

#ifdef VOLTRACLIP_HAVE_MULTIMEDIA
    if (!QFileInfo::exists(videoPath)) {
        d->lastError = QStringLiteral("%1 does not exist.").arg(videoPath);
        emit frameDecoded(videoPath, timeUs, 0, false);
        return QImage();
    }

    QMediaPlayer player;
    QVideoSink sink;
    player.setVideoSink(&sink);
    player.setSource(QUrl::fromLocalFile(videoPath));
    player.setPlaybackRate(0.0);
    player.setPosition(qMax<qint64>(0, timeUs));

    QImage captured;
    qint64 actualUs = 0;

    // The sink emits asynchronously. Loop over the event loop until a frame
    // arrives or we give up. Ten seconds is generous for a local file; if the
    // decoder is stalling we say so rather than blocking the UI thread forever.
    QElapsedTimer timer;
    timer.start();
    bool done = false;
    while (!done && timer.elapsed() < 10000) {
        QCoreApplication::processEvents(QEventLoop::AllEvents, 20);

        const QVideoFrame frame = sink.videoFrame();
        if (frame.isValid()) {
            const QImage converted = frame.toImage();
            if (!converted.isNull()) {
                captured = converted;
                actualUs = player.position();
                done = true;
            }
        }

        const QMediaPlayer::PlaybackState state = player.playbackState();
        if (state == QMediaPlayer::InvalidMediaState) {
            d->lastError = QStringLiteral(
                "Qt Multimedia could not open %1. If it is DRM protected, no poster can be made "
                "from it.").arg(videoPath);
            break;
        }
        if (state == QMediaPlayer::StoppedState && timer.elapsed() > 500
            && captured.isNull()) {
            d->lastError = QStringLiteral(
                "The decoder stopped before it produced a frame at %1.").arg(formatTimecode(timeUs));
            break;
        }
    }

    if (captured.isNull()) {
        if (d->lastError.isEmpty()) {
            d->lastError = QStringLiteral(
                "No frame arrived within ten seconds of asking for %1. VoltraClip will not "
                "substitute a placeholder for a real frame.").arg(formatTimecode(timeUs));
        }
        ++d->cellsUnavailable;
        emit frameDecoded(videoPath, timeUs, 0, false);
        return QImage();
    }

    d->lastDecodeErrorMs = static_cast<int>(std::fabs(static_cast<double>(actualUs - timeUs)) / 1000);
    ++d->framesDecoded;

    QImage poster = centreCrop(captured, QSize(1280, 720));
    if (poster.isNull()) {
        d->lastError = QStringLiteral("The decoded frame could not be cropped to the poster size.");
        emit frameDecoded(videoPath, timeUs, actualUs, false);
        return QImage();
    }

    QPainter painter(&poster);
    painter.setRenderHint(QPainter::Antialiasing, true);
    applyChrome(&painter, poster.size(), title, watermark);
    painter.end();

    emit frameDecoded(videoPath, timeUs, actualUs, true);
    return poster;
#else
    Q_UNUSED(videoPath);
    Q_UNUSED(timeUs);
    Q_UNUSED(title);
    Q_UNUSED(watermark);
    d->lastError = decoderStatus();
    emit frameDecoded(videoPath, timeUs, 0, false);
    return QImage();
#endif
}

QImage Thumbnailer::makePosterBest(const QString &videoPath, const QVariantList &highlightList,
                                   qint64 durationUs, const QString &title,
                                   const VoltraWatermark &watermark, QString *strategyOut)
{
    const QString unavailable = QStringLiteral("unavailable");

    // Strategy 1: the strongest detected highlight, at its midpoint. This is the
    // best guess because the recorder already scored it from real signals.
    if (!highlightList.isEmpty()) {
        QVariantMap best;
        qreal bestScore = -1.0;
        for (const QVariant &entry : highlightList) {
            const QVariantMap map = entry.toMap();
            const qreal score = map.value(QStringLiteral("score")).toReal();
            if (score > bestScore) {
                bestScore = score;
                best = map;
            }
        }
        if (!best.isEmpty()) {
            const qint64 start = best.value(QStringLiteral("startUs")).toLongLong();
            const qint64 end = best.value(QStringLiteral("endUs")).toLongLong();
            const qint64 mid = start + (end - start) / 2;
            QImage poster = makePosterAt(videoPath, mid, title, watermark);
            if (!poster.isNull()) {
                if (strategyOut) {
                    *strategyOut = QStringLiteral(
                        "Busiest: the midpoint of the highest scoring highlight (score %1).")
                                       .arg(bestScore, 0, 'f', 2);
                }
                return poster;
            }
            if (d->lastDecodeErrorMs > 0 && strategyOut) {
                // Not a failure, just imprecision; say so.
                d->lastError.append(QStringLiteral(
                    " The decoder delivered a frame %1 ms away from the requested position, which is "
                    "normal for a variable frame rate file.").arg(d->lastDecodeErrorMs));
            }
        }
    }

    // Strategy 2: the midpoint of the recording.
    if (durationUs > 0) {
        QImage poster = makePosterAt(videoPath, durationUs / 2, title, watermark);
        if (!poster.isNull()) {
            if (strategyOut) {
                *strategyOut = QStringLiteral("Midpoint: the middle of the recording.");
            }
            return poster;
        }
    }

    if (strategyOut)
        *strategyOut = QStringLiteral("None: %1").arg(d->lastError.isEmpty()
                                                        ? unavailable
                                                        : d->lastError);
    return QImage();
}

// ----------------------------------------------------------------------------
// Contact sheets
// ----------------------------------------------------------------------------

QImage Thumbnailer::makeContactSheet(const QString &videoPath, qint64 durationUs, int columns,
                                     int rows, const VoltraWatermark &watermark)
{
    d->lastError.clear();
    d->cellsUnavailable = 0;

    if (columns < 1 || rows < 1) {
        d->lastError = QStringLiteral("A contact sheet needs at least one column and one row.");
        return QImage();
    }
    if (columns > 16 || rows > 16) {
        d->lastError = QStringLiteral(
            "VoltraClip caps contact sheets at 16 by 16. You asked for %1 by %2.").arg(columns).arg(rows);
        return QImage();
    }
    if (durationUs <= 0) {
        d->lastError = QStringLiteral("The recording's duration is unknown, so the frames to "
                                      "sample cannot be placed.");
        return QImage();
    }

    const int cellWidth = kDefaultCellWidth;
    const int cellHeight = cellWidth * 9 / 16;
    const int sheetWidth = columns * cellWidth + (columns + 1) * kGutter;
    const int sheetHeight = rows * (cellHeight + kCellLabelHeight) + (rows + 1) * kGutter;
    if (sheetWidth > kMaxSheetEdge || sheetHeight > kMaxSheetEdge) {
        d->lastError = QStringLiteral(
            "That sheet would be %1 by %2 pixels, past the %3 pixel limit. Use fewer columns or "
            "rows.").arg(sheetWidth).arg(sheetHeight).arg(kMaxSheetEdge);
        return QImage();
    }

    QImage sheet(sheetWidth, sheetHeight, QImage::Format_RGB32);
    sheet.fill(QColor(0x09, 0x0b, 0x11));
    if (sheet.isNull()) {
        d->lastError = QStringLiteral("Could not allocate a %1 by %2 pixel contact sheet.")
                           .arg(sheetWidth).arg(sheetHeight);
        return QImage();
    }

    // Sample times spread evenly, skipping the very first and very last frame so
    // the sheet never shows a black partial frame.
    const int cellCount = columns * rows;
    const qint64 margin = durationUs / (cellCount * 4 + 2);
    const qint64 usable = qMax<qint64>(1, durationUs - 2 * margin);
    const qint64 stepUs = qMax<qint64>(1, usable / qMax(1, cellCount));

    int produced = 0;
    for (int index = 0; index < cellCount; ++index) {
        const int column = index % columns;
        const int row = index / columns;
        const int x = kGutter + column * (cellWidth + kGutter);
        const int y = kGutter + row * (cellHeight + kCellLabelHeight + kGutter);
        const QRect cell(x, y, cellWidth, cellHeight);
        const QRect label(x, y + cellHeight, cellWidth, kCellLabelHeight);

        const qint64 timeUs = margin + stepUs * index;
        const QImage frame = makePosterAt(videoPath, timeUs, QString(), watermark);

        QPainter painter(&sheet);
        painter.setRenderHint(QPainter::Antialiasing, true);
        if (frame.isNull()) {
            // A labelled hole is honest. An empty hole reads like a rendering bug.
            painter.fillRect(cell, QColor(0x15, 0x19, 0x25));
            painter.setPen(QColor(0x62, 0x44, 0xd3));
            painter.setBrush(Qt::NoBrush);
            painter.drawText(cell, Qt::AlignCenter,
                             QStringLiteral("frame\nunavailable"));
            ++d->cellsUnavailable;
        } else {
            painter.drawImage(cell, frame);
            ++produced;
        }

        QFont font = painter.font();
        font.setPointSize(9);
        painter.setFont(font);
        painter.setPen(QColor(0x9a, 0xa4, 0xbd));
        painter.drawText(label, Qt::AlignLeft | Qt::AlignVCenter, formatTimecode(timeUs));
        painter.end();
    }

    d->lastCellWidth = cellWidth;
    d->lastCellHeight = cellHeight;

    if (produced == 0) {
        d->lastError = QStringLiteral(
            "None of the %1 sampled positions produced a frame. %2")
                           .arg(cellCount)
                           .arg(decoderStatus());
        emit contactSheetGenerated(QString(), columns, rows, false);
        return QImage();
    }

    emit contactSheetGenerated(QString(), columns, rows, true);
    if (d->cellsUnavailable > 0) {
        emit statusMessage(QStringLiteral("Contact sheet built with %1 of %2 cells filled; the "
                                         "rest are labelled holes because those frames would not "
                                         "decode.")
                               .arg(produced).arg(cellCount));
    }
    return sheet;
}

QImage Thumbnailer::makeContactSheetFromFrames(const QVariantList &frames, int columns, int rows,
                                               const VoltraWatermark &watermark)
{
    d->lastError.clear();
    d->cellsUnavailable = 0;

    if (columns < 1 || rows < 1) {
        d->lastError = QStringLiteral("A contact sheet needs at least one column and one row.");
        return QImage();
    }
    const int cellCount = columns * rows;
    if (cellCount > 256) {
        d->lastError = QStringLiteral("VoltraClip caps contact sheets at 256 cells.");
        return QImage();
    }
    if (frames.isEmpty()) {
        d->lastError = QStringLiteral("No frames were supplied, so there is nothing to lay out.");
        return QImage();
    }

    const int cellWidth = kDefaultCellWidth;
    const int cellHeight = cellWidth * 9 / 16;
    const int sheetWidth = columns * cellWidth + (columns + 1) * kGutter;
    const int sheetHeight = rows * (cellHeight + kCellLabelHeight) + (rows + 1) * kGutter;
    if (sheetWidth > kMaxSheetEdge || sheetHeight > kMaxSheetEdge) {
        d->lastError = QStringLiteral("That sheet would be %1 by %2 pixels, past the %3 pixel limit.")
                           .arg(sheetWidth).arg(sheetHeight).arg(kMaxSheetEdge);
        return QImage();
    }

    QImage sheet(sheetWidth, sheetHeight, QImage::Format_RGB32);
    sheet.fill(QColor(0x09, 0x0b, 0x11));

    QFont font;
    font.setPointSize(9);

    for (int index = 0; index < cellCount; ++index) {
        const int column = index % columns;
        const int row = index / columns;
        const int x = kGutter + column * (cellWidth + kGutter);
        const int y = kGutter + row * (cellHeight + kCellLabelHeight + kGutter);
        const QRect cell(x, y, cellWidth, cellHeight);

        QPainter painter(&sheet);
        painter.setRenderHint(QPainter::Antialiasing, true);

        QImage source;
        qint64 timeUs = 0;
        if (index < frames.size()) {
            // A variant string is a file path to load; anything else is skipped
            // honestly rather than being drawn as a solid colour.
            const QVariant entry = frames.at(index);
            if (entry.typeId() == QMetaType::QString) {
                source = QImage(entry.toString());
            } else if (entry.canConvert<QImage>()) {
                source = entry.value<QImage>();
            }
            timeUs = index * 1000000LL;   // labels for caller-supplied frames are positional
        }

        if (source.isNull()) {
            painter.fillRect(cell, QColor(0x15, 0x19, 0x25));
            painter.setPen(QColor(0x62, 0x44, 0xd3));
            painter.drawText(cell, Qt::AlignCenter, QStringLiteral("no frame"));
            ++d->cellsUnavailable;
        } else {
            painter.drawImage(cell, centreCrop(source, cell.size()));
            if (!watermark.text.isEmpty()) {
                painter.setPen(QColor(255, 255, 255, 170));
                painter.drawText(cell.adjusted(6, 0, -6, 0),
                                 Qt::AlignRight | Qt::AlignTop, watermark.text);
            }
        }

        painter.setFont(font);
        painter.setPen(QColor(0x9a, 0xa4, 0xbd));
        painter.drawText(QRect(x, y + cellHeight, cellWidth, kCellLabelHeight),
                         Qt::AlignLeft | Qt::AlignVCenter, formatTimecode(timeUs));
        painter.end();
    }

    d->lastCellWidth = cellWidth;
    d->lastCellHeight = cellHeight;
    emit contactSheetGenerated(QString(), columns, rows, d->cellsUnavailable == 0);
    return sheet;
}

// ----------------------------------------------------------------------------
// Small utilities
// ----------------------------------------------------------------------------

QImage Thumbnailer::makeRoundedThumbnail(const QImage &source, int size, int cornerRadius,
                                         const QString &accentHex)
{
    if (source.isNull() || size <= 0) {
        d->lastError = QStringLiteral("A rounded thumbnail needs a source image and a positive "
                                      "size.");
        return QImage();
    }
    const QColor accent = parseHexColor(accentHex, QColor(0x62, 0x44, 0xd3));

    QImage thumbnail(size, size, QImage::Format_ARGB32);
    thumbnail.fill(Qt::transparent);
    if (thumbnail.isNull())
        return QImage();

    QImage cropped = centreCrop(source, QSize(size, size));
    if (cropped.isNull())
        return QImage();

    const double radius = cornerRadius < 0 ? size * 0.12 : qMin<double>(cornerRadius, size / 2.0);

    QPainter painter(&thumbnail);
    painter.setRenderHint(QPainter::Antialiasing, true);
    painter.setRenderHint(QPainter::SmoothPixmapTransform, true);

    const QPainterPath clip = roundedRectPathFor(QRectF(0.5, 0.5, size - 1.0, size - 1.0), radius);
    painter.setClipPath(clip);
    painter.drawImage(0, 0, cropped);

    // A hairline accent ring keeps dark thumbnails legible against a dark library
    // background without needing a separate shadow pass.
    painter.setClipping(false);
    painter.setBrush(Qt::NoBrush);
    QPen pen(accent);
    pen.setWidthF(1.5);
    pen.setAlpha(90);
    painter.setPen(pen);
    painter.drawPath(clip);
    painter.end();

    return thumbnail;
}

double Thumbnailer::sharpnessEnergy(const QImage &source)
{
    if (source.isNull())
        return 0.0;

    const QImage grey = source.convertToFormat(QImage::Format_Grayscale8);
    // Sobel magnitude over a 64x64 downscale. Full resolution would cost a
    // thousand times more for a number that is only ever compared against other
    // candidates.
    const QImage small = grey.scaled(64, 36, Qt::KeepAspectRatio, Qt::FastTransformation);
    if (small.isNull())
        return 0.0;

    double total = 0.0;
    int samples = 0;
    for (int y = 1; y < small.height() - 1; ++y) {
        const uchar *line = small.constScanLine(y);
        const uchar *above = small.constScanLine(y - 1);
        const uchar *below = small.constScanLine(y + 1);
        for (int x = 1; x < small.width() - 1; ++x) {
            const int gx = -above[x - 1] + above[x + 1] - 2 * line[x - 1] + 2 * line[x + 1]
                           - below[x - 1] + below[x + 1];
            const int gy = -below[x - 1] - 2 * below[x] - below[x + 1]
                           + above[x - 1] + 2 * above[x] + above[x + 1];
            total += std::sqrt(static_cast<double>(gx * gx + gy * gy));
            ++samples;
        }
    }
    if (samples == 0)
        return 0.0;
    // 1020 is the theoretical Sobel maximum on 8-bit input; dividing by it makes
    // the number comparable across frame sizes.
    return qBound(0.0, total / samples / 1020.0, 1.0);
}

QString Thumbnailer::lastError() const { return d->lastError; }
int Thumbnailer::lastDecodeErrorMs() const { return d->lastDecodeErrorMs; }
int Thumbnailer::lastContactSheetCellWidth() const { return d->lastCellWidth; }
int Thumbnailer::lastContactSheetCellHeight() const { return d->lastCellHeight; }

QVariantMap Thumbnailer::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("decoderAvailable"), decoderAvailable());
    map.insert(QStringLiteral("decoderStatus"), decoderStatus());
    map.insert(QStringLiteral("framesDecoded"), static_cast<qlonglong>(d->framesDecoded));
    map.insert(QStringLiteral("cellsUnavailable"), static_cast<qlonglong>(d->cellsUnavailable));
    map.insert(QStringLiteral("lastCellWidth"), d->lastCellWidth);
    map.insert(QStringLiteral("lastCellHeight"), d->lastCellHeight);
    map.insert(QStringLiteral("lastDecodeErrorMs"), d->lastDecodeErrorMs);
    map.insert(QStringLiteral("lastError"), d->lastError);
    return map;
}