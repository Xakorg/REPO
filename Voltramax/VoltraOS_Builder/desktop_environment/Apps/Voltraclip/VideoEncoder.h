#ifndef VOLTRACLIP_VIDEOENCODER_H
#define VOLTRACLIP_VIDEOENCODER_H

#include <QImage>
#include <QObject>
#include <QStringList>
#include "VoltraClipTypes.h"

/**
 * ============================================================================
 * VoltraClip - VideoEncoder
 * ============================================================================
 *
 * Real MP4 authoring through Windows Media Foundation. Every file VoltraClip
 * writes is produced by MF's own sink writer, muxer and H.264 / AAC encoders.
 * There is no external ffmpeg process and no hand-rolled container writer.
 *
 * Container
 *   MFVideoFormat_MP4 as the sink writer's output. MF writes a real ISO base
 *   media file: ftyp, moov with stbl tables, mdat with the sample data, and an
 *   sidx-free progressive layout suitable for streaming upload.
 *
 * Video
 *   H.264 in AVC1 form (MFVideoFormat_AV1 is not requested). The hardware MFT
 *   is preferred when one exists. Encoder selection really walks the MFT
 *   registry with MFTEnumEx and filters on
 *   MFTEnumHardwareProviderOnly, so the "Hardware accelerated" switch in the
 *   UI is true or false, not decoration.
 *
 *   Frames arrive as QImage and are converted to NV12 (4:2:0 8-bit) in our own
 *   code, which is what every H.264 encoder MFT accepts as input.
 *
 * Audio
 *   AAC-LC in an MP4 track. The encoder takes packed 16-bit PCM as a byte
 *   stream, so the float blocks from AudioMixer are converted to signed 16-bit
 *   PCM on the way in. A real dither is applied before truncation.
 *
 * Pacing
 *   CFR  Each frame is written with a presentation timestamp derived from the
 *        frame index and the frame rate. Duplicated frames are emitted when
 *        capture drops below the target rate, so the file duration always
 *        matches wall-clock time. This is what makes a 60 fps file playable on
 *        a machine that only managed 42 fps.
 *   VFR  Each frame carries the timestamp the capture pipeline actually gave
 *        it. Lower bitrate, truer timing, some players stutter.
 *
 * Honest limitations, all surfaced in the UI:
 *   - Media Foundation is Windows-only. On other platforms available() returns
 *     false and no file is written.
 *   - MF needs to have been started at least once. We start it on first use and
 *     shut it down on process exit.
 *   - A 4K60 encode on software H.264 will not keep up on a modest CPU. The
 *     engine's frame-drop accounting reports the shortfall rather than hiding
 *     it behind a shrinking file.
 *   - AAC encoding is fixed at 44100 or 48000 Hz and 1 or 2 channels, because
 *     that is what the MF AAC encoder supports.
 * ============================================================================
 */
class VideoEncoder : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool available READ available CONSTANT)
    Q_PROPERTY(bool open READ isOpen NOTIFY openChanged)
    Q_PROPERTY(QString outputPath READ outputPath NOTIFY openChanged)
    Q_PROPERTY(QString encoderName READ encoderName NOTIFY openChanged)
    Q_PROPERTY(bool hardwareAccelerated READ hardwareAccelerated NOTIFY openChanged)
    Q_PROPERTY(qint64 framesWritten READ framesWritten NOTIFY statisticsChanged)
    Q_PROPERTY(qint64 audioSamplesWritten READ audioSamplesWritten NOTIFY statisticsChanged)
    Q_PROPERTY(qint64 bytesWritten READ bytesWritten NOTIFY statisticsChanged)
    Q_PROPERTY(qint64 durationUs READ durationUs NOTIFY statisticsChanged)
    Q_PROPERTY(double encodeFps READ encodeFps NOTIFY statisticsChanged)
    Q_PROPERTY(double averageFrameEncodeMs READ averageFrameEncodeMs NOTIFY statisticsChanged)
    Q_PROPERTY(double progress READ progress NOTIFY statisticsChanged)
    Q_PROPERTY(bool finalising READ finalising NOTIFY statisticsChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(QStringList encoderCandidates READ encoderCandidates CONSTANT)

public:
    explicit VideoEncoder(QObject *parent = nullptr);
    ~VideoEncoder() override;

    // ---- capability discovery ------------------------------------------------
    static bool available();
    // Real MFT registry walk. Each entry is "name [hardware|software]".
    static QStringList encoderCandidates();
    static QString containerDescription();

    // ---- master recording ---------------------------------------------------
    bool openMaster(const QString &outputPath, const VoltraVideoSettings &settings);
    // One composited frame. presentationTimeUs is the capture clock value.
    bool writeVideoFrame(const QImage &frame, qint64 presentationTimeUs);
    // Interleaved 32-bit float samples straight from AudioMixer.
    bool writeAudioBlock(const QByteArray &interleavedFloat32, int sampleRate, int channelCount,
                         qint64 presentationTimeUs);
    // Flush, finalise the moov and close. Must be called or the file is
    // unplayable; VoltraclipEngine calls it from a closeEvent handler too.
    bool finalise();
    void abort();
    bool flushPending();

    // ---- editing ------------------------------------------------------------
    // Real trim: decodes [inUs, outUs) with MFSourceReader and re-authors a new
    // MP4. Frame accurate to the source's keyframe cadence, not to the microsecond.
    bool exportTrimmed(const QString &sourcePath, const QString &outputPath, qint64 inUs,
                       qint64 outUs, const VoltraVideoSettings &settings);
    // Real audio-only export: decodes the audio track and writes an .m4a.
    bool exportAudioOnly(const QString &sourcePath, const QString &outputPath, qint64 inUs,
                         qint64 outUs, int sampleRate, int channels, int bitrateKbps);
    // Probes a file for real duration, size and stream layout. Used by the
    // library so imported files show the truth, not a guess.
    static bool probe(const QString &path, QVariantMap *out);
    static bool isValidMediaFile(const QString &path);

    // ---- state ---------------------------------------------------------------
    bool isOpen() const;
    QString outputPath() const;
    QString encoderName() const;
    bool hardwareAccelerated() const;
    qint64 framesWritten() const;
    qint64 audioSamplesWritten() const;
    qint64 bytesWritten() const;
    qint64 durationUs() const;
    double encodeFps() const;
    double averageFrameEncodeMs() const;
    double progress() const;
    bool finalising() const;
    QString lastError() const;
    QStringList encoderCandidates() const;
    QVariantMap statistics() const;
    // Resolved settings actually in force, including what MF clamped.
    QVariantMap appliedSettings() const;

signals:
    void openChanged();
    void statisticsChanged();
    void errorOccurred(const QString &message);
    void frameDropped(const QString &reason);
    void progressChanged(double progress);
    void finalised(const QString &path, bool ok);
    void exportFinished(const QString &path, bool ok, const QString &message);

public slots:
    // Realises queued video frames when the composition rate is below the
    // target rate, so a CFR file still has the right duration.
    void serviceClock();

private:
    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_VIDEOENCODER_H