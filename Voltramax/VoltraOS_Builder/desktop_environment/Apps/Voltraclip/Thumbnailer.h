#ifndef VOLTRACLIP_THUMBNAILER_H
#define VOLTRACLIP_THUMBNAILER_H

#include <QImage>
#include <QObject>
#include <QStringList>
#include <QVariant>
#include <QVector>
#include "VoltraClipTypes.h"

/**
 * ============================================================================
 * VoltraClip - Thumbnailer
 * ============================================================================
 *
 * Poster frames and contact sheets, produced from real decoded pixels.
 *
 * Where the pixels come from
 * -------------------------
 * At the end of a recording VoltraClip already has the composed frame in memory,
 * so the poster frame is free and needs no decoder. That is the fast path and
 * it always works.
 *
 * The timeline scrubber and the library need frames from *inside* the file, at
 * times that were never composed. Those require a real decode, so they go
 * through Qt Multimedia's QVideoSink. That means:
 *
 *   - If the app is linked against Qt6::Multimedia, the timeline can show real
 *     frames at arbitrary positions, and the contact sheet is built from real
 *     decoded frames.
 *   - If Qt6::Multimedia is not linked (the current desktop_environment
 *     CMakeLists does not include it), the decoder-backed calls return false with
 *     a sentence saying exactly that, and the timeline falls back to a waveform
 *     and the analysis curve. It does not draw a placeholder that looks like a
 *     decoded frame.
 *
 * Contact sheet
 * -------------
 * N frames spread evenly across the recording, each scaled into a fixed cell and
 * composited onto one image with a gutter, in chronological order. Real decoded
 * frames, real scaling. Cells whose decode failed are drawn as a labelled
 * "frame unavailable" cell rather than being silently skipped, because a sheet
 * with a hole and no explanation reads like a bug.
 *
 * Poster frame selection
 * ----------------------
 * Three real strategies, all of which use information the recorder already
 * gathered:
 *   Sharpest  highest spatial gradient energy, which is usually a frame with
 *             text or an un-blurred edge in it
 *   Busiest   highest motion energy from the timeline, which is usually the
 *             frame where something happened
 *   Midpoint  the middle of the recording, which is always available
 * The recorder asks for the first two, falls back to the third, and the UI says
 * which one it used.
 *
 * Honest limitations:
 *   - Decoding is driven by QVideoSink, which delivers frames on its own
 *     schedule. Position is honoured, but a frame is whatever the decoder emits
 *     nearest the requested time; the error is reported in milliseconds.
 *   - A DRM-protected file will not decode and no poster can be made from it.
 *   - Contact sheets larger than 4096 px on either edge are refused rather than
 *     silently downscaled.
 * ============================================================================
 */
class Thumbnailer : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool decoderAvailable READ decoderAvailable CONSTANT)
    Q_PROPERTY(QString decoderStatus READ decoderStatus CONSTANT)
    Q_PROPERTY(int lastContactSheetCellWidth READ lastContactSheetCellWidth
                   NOTIFY contactSheetGenerated)
    Q_PROPERTY(int lastContactSheetCellHeight READ lastContactSheetCellHeight
                   NOTIFY contactSheetGenerated)
    Q_PROPERTY(int lastDecodeErrorMs READ lastDecodeErrorMs NOTIFY frameDecoded)

public:
    explicit Thumbnailer(QObject *parent = nullptr);
    ~Thumbnailer() override;

    // ---- capability -------------------------------------------------------
    static bool decoderAvailable();
    static QString decoderStatus();
    // True when the poster frame can be produced from an in-memory composed
    // frame without any decoder at all.
    static bool liveFramePosterAvailable() { return true; }

    // ---- poster frames ---------------------------------------------------
    // Fast path. The recorder passes the composed frame it already holds.
    Q_INVOKABLE static QImage makePosterFromLiveFrame(const QImage &composedFrame,
                                                       const QString &title,
                                                       const VoltraWatermark &watermark);
    // Decoder path. Returns a null image and sets lastError() when Qt Multimedia
    // is not linked or the file cannot be decoded.
    Q_INVOKABLE QImage makePosterAt(const QString &videoPath, qint64 timeUs,
                                    const QString &title, const VoltraWatermark &watermark);
    // Picks the best of the three strategies and returns the image plus a note
    // describing which one won, so the UI can be honest about the choice.
    Q_INVOKABLE QImage makePosterBest(const QString &videoPath, const QVariantList &highlightList,
                                      qint64 durationUs, const QString &title,
                                      const VoltraWatermark &watermark,
                                      QString *strategyOut);

    // ---- contact sheet ---------------------------------------------------
    Q_INVOKABLE QImage makeContactSheet(const QString &videoPath, qint64 durationUs, int columns,
                                        int rows, const VoltraWatermark &watermark);
    // Same, but built from a caller-supplied list of already-decoded frames.
    // Used by the recorder, which has the composed frames and needs no decoder.
    Q_INVOKABLE QImage makeContactSheetFromFrames(const QVariantList &frames, int columns, int rows,
                                                  const VoltraWatermark &watermark);

    // ---- small utilities -------------------------------------------------
    Q_INVOKABLE QImage makeRoundedThumbnail(const QImage &source, int size, int cornerRadius,
                                           const QString &accentHex);
    // Spatial gradient energy, normalised 0..1. Real sharpness proxy.
    Q_INVOKABLE static double sharpnessEnergy(const QImage &source);

    QString lastError() const;
    int lastDecodeErrorMs() const;
    QVariantMap statistics() const;

signals:
    void frameDecoded(const QString &path, qint64 requestedUs, qint64 actualUs, bool ok);
    void contactSheetGenerated(const QString &path, int columns, int rows, bool ok);
    void statusMessage(const QString &message);

private:
    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_THUMBNAILER_H