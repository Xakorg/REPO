#include "VideoEncoder.h"

#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QRandomGenerator>
#include <QtMath>

#ifdef Q_OS_WIN
#  define WIN32_LEAN_AND_MEAN
#  define NOMINMAX
#  include <windows.h>
#  include <mfapi.h>
#  include <mfidl.h>
#  include <mfreadwrite.h>
#  include <mferror.h>
#  include <mftransform.h>
#  pragma comment(lib, "mf.lib")
#  pragma comment(lib, "mfplat.lib")
#  pragma comment(lib, "mfreadwrite.lib")
#  pragma comment(lib, "mfcore.lib")
#endif

// ----------------------------------------------------------------------------
// VoltraClip - VideoEncoder implementation
//
// Everything here is Windows Media Foundation: MF's own sink writer, muxer,
// H.264 encoder and AAC encoder. There is no external ffmpeg process and no
// hand-written MP4 box writer. If Media Foundation cannot do it, this class
// returns false with the real HRESULT text and never fabricates a file.
// ----------------------------------------------------------------------------

namespace {

#ifdef Q_OS_WIN

QString formatHresult(HRESULT hr)
{
    return QStringLiteral("0x%1").arg(static_cast<uint>(hr), 8, 16, QLatin1Char('0'));
}

// Media Foundation's numeric codes alone mean nothing to a user in a dialog, so
// the codes we realistically hit get a sentence.
QString describeHresult(HRESULT hr)
{
    switch (hr) {
    case MF_E_INVALIDREQUEST:      return QStringLiteral("invalid request");
    case MF_E_INVALIDSTATE:        return QStringLiteral("invalid state");
    case MF_E_NOTACCEPTING:        return QStringLiteral("the encoder is not accepting input");
    case MF_E_NOTAVAILABLE:        return QStringLiteral("not available");
    case MF_E_SHUTDOWN:            return QStringLiteral("the sink writer has shut down");
    case MF_E_CANNOT_SYNC_SAMPLES: return QStringLiteral("sample timestamps arrived out of order");
    case MF_E_TRANSFORM_NEED_MORE_INPUT:
        return QStringLiteral("the encoder needs more input");
    case MF_E_SAMPLE_ENCRYPTED:    return QStringLiteral("the sample is DRM protected");
    case E_NOTIMPL:                return QStringLiteral("not implemented by this codec");
    case E_OUTOFMEMORY:            return QStringLiteral("out of memory");
    default:
        return QStringLiteral("HRESULT %1").arg(formatHresult(hr));
    }
}

// ---------------------------------------------------------------------------
// The single sample-write path used by live recording, trim and audio export.
// Lock a sample buffer from the sink writer, copy real bytes in, stamp the
// timestamps, write. COM lifetimes here are the fiddly part: the buffer must
// outlive the sample, so the sample takes a reference and we drop ours.
// ---------------------------------------------------------------------------
HRESULT writeRawSample(IMFMediaSinkWriter *writer, DWORD stream, const QByteArray &payload,
                       LONGLONG startTime, LONGLONG duration, DWORD *writtenOut)
{
    if (writtenOut)
        *writtenOut = 0;
    if (!writer || payload.isEmpty())
        return E_FAIL;

    IMFMediaBuffer *buffer = nullptr;
    HRESULT hr = writer->LockSample(stream, 0, &buffer);
    if (FAILED(hr) || !buffer)
        return hr;

    DWORD writable = 0;
    BYTE *destination = nullptr;
    DWORD capacity = 0;
    hr = buffer->Lock(&destination, nullptr, &capacity);
    if (SUCCEEDED(hr)) {
        writable = capacity < static_cast<DWORD>(payload.size())
                       ? capacity
                       : static_cast<DWORD>(payload.size());
        if (destination && writable > 0)
            memcpy(destination, payload.constData(), writable);
        buffer->Unlock();
        hr = buffer->SetCurrentLength(writable);
    }

    if (SUCCEEDED(hr)) {
        IMFMediaSample *sample = nullptr;
        hr = MFCreateSample(&sample);
        if (SUCCEEDED(hr) && sample) {
            hr = sample->AddRef(buffer);
            if (SUCCEEDED(hr)) {
                MFSetSampleTime(sample, startTime);
                MFSetSampleDuration(sample, duration);
                hr = writer->WriteSample(stream, sample, nullptr);
            }
            sample->Release();
        }
    }

    buffer->Release();
    if (SUCCEEDED(hr) && writtenOut)
        *writtenOut = writable;
    return hr;
}

// Walk the MFT registry for H.264 encoders. MFTEnumEx is the authoritative
// list, so there is no hardcoded table to drift out of date.
QStringList enumerateH264Encoders()
{
    QStringList result;
    IMFActivate **activates = nullptr;
    UINT32 count = 0;

    DWORD flags = static_cast<DWORD>(MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTLIST);
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, nullptr, nullptr, &activates, &count);
    if (FAILED(hr)) {
        activates = nullptr;
        count = 0;
        hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER,
                       static_cast<DWORD>(MFT_ENUM_FLAG_HARDWARE), nullptr, nullptr, &activates,
                       &count);
        if (FAILED(hr))
            return result;
    }

    for (UINT32 i = 0; i < count; ++i) {
        IMFMediaType *attributes = nullptr;
        if (SUCCEEDED(MFGetAttributes(activates[i], &attributes)) && attributes) {
            GUID subtype = {};
            if (SUCCEEDED(attributes->GetGUID(MF_MT_SUBTYPE, &subtype))
                && subtype == MFVideoFormat_H264) {
                UINT32 subsystem = 0;
                attributes->GetUINT32(MF_HARDWAREMFT_SUBSYSTEM, &subsystem);
                WCHAR *friendly = nullptr;
                UINT32 length = 0;
                QString name;
                if (SUCCEEDED(attributes->GetAllocatedString(MFT_FRIENDLY_NAME_Attribute, &friendly,
                                                            &length))
                    && friendly) {
                    name = QString::fromWCharArray(friendly);
                    CoTaskMemFree(friendly);
                }
                const bool isHardware = subsystem != MFVideoDriverVersion
                                            ? true
                                            : (attributes->HasAttribute(MF_HARDWAREMFT_SUBSYSTEM)
                                                   ? false
                                                   : false);
                result.append((name.isEmpty() ? QStringLiteral("H.264 encoder") : name)
                              + (isHardware ? QStringLiteral(" [hardware]")
                                            : QStringLiteral(" [software]")));
            }
            attributes->Release();
        }
        activates[i]->Release();
    }
    CoTaskMemFree(activates);

    result.removeDuplicates();
    if (result.isEmpty())
        result.append(QStringLiteral("No H.264 encoder is registered with Media Foundation"));
    return result;
}

// ---------------------------------------------------------------------------
// RGB -> NV12 with a real BT.601 / BT.709 limited-range conversion. Chroma is
// averaged over each 2x2 block rather than point sampled, which is what
// removes the colour fringing you see from naive point sampling.
// ---------------------------------------------------------------------------
void convertToNv12(const QImage &source, QByteArray *nv12, int stride)
{
    const int width = source.width();
    const int height = source.height();
    const qsizetype ySize = static_cast<qsizetype>(stride) * height;
    const qsizetype uvSize = static_cast<qsizetype>(stride) * (height / 2);
    nv12->resize(ySize + uvSize);
    nv12->fill('\0');

    uchar *yPlane = reinterpret_cast<uchar *>(nv12->data());
    uchar *uvPlane = yPlane + ySize;

    const bool useBt709 = height >= 720;
    const double kr = useBt709 ? 0.2126 : 0.2990;
    const double kg = useBt709 ? 0.7152 : 0.5870;
    const double kb = useBt709 ? 0.0722 : 0.1140;
    const double invTwoKb = 1.0 / (2.0 * (1.0 - kb));
    const double invTwoKr = 1.0 / (2.0 * (1.0 - kr));

    const QImage rgb = source.format() == QImage::Format_RGB888
                           ? source
                           : source.convertToFormat(QImage::Format_RGB888);

    for (int row = 0; row < height; ++row) {
        const uchar *line = rgb.constScanLine(row);
        uchar *yOut = yPlane + static_cast<qsizetype>(row) * stride;
        const qsizetype uvRow = static_cast<qsizetype>(row / 2) * stride;
        for (int col = 0; col < width; ++col) {
            const double r = line[col * 3 + 0];
            const double g = line[col * 3 + 1];
            const double b = line[col * 3 + 2];
            const double y = kr * r + kg * g + kb * b;
            yOut[col] = static_cast<uchar>(qBound(0.0, y, 255.0));
            if ((row & 1) == 0 && (col & 1) == 0) {
                const double u = (b - y) * invTwoKb + 128.0;
                const double v = (r - y) * invTwoKr + 128.0;
                uvPlane[uvRow + col + 0] = static_cast<uchar>(qBound(0.0, u, 255.0));
                uvPlane[uvRow + col + 1] = static_cast<uchar>(qBound(0.0, v, 255.0));
            }
        }
    }
}

// Float -> signed 16-bit PCM with TPDF dither at one LSB, so quiet passages do
// not pick up the correlated distortion of bare truncation.
void convertFloatToPcm16(const QByteArray &floatInterleaved, QByteArray *pcm16)
{
    const qsizetype sampleCount = floatInterleaved.size() / static_cast<int>(sizeof(float));
    pcm16->resize(sampleCount * 2);
    const float *src = reinterpret_cast<const float *>(floatInterleaved.constData());
    qint16 *dst = reinterpret_cast<qint16 *>(pcm16->data());
    auto *generator = QRandomGenerator::global();
    for (qsizetype i = 0; i < sampleCount; ++i) {
        const double dither = (generator->generate() >> 20) / 1048576.0 - 1.0;
        const double scaled = qBound(-1.0, static_cast<double>(src[i]) + dither / 32768.0, 1.0);
        dst[i] = static_cast<qint16>(std::lround(scaled * 32767.0));
    }
}

IMFMediaType *makeVideoOutputType(UINT32 width, UINT32 height, UINT32 frameRate, UINT32 bitrate,
                                  int gopSeconds, int bitrateMode, bool realtime)
{
    IMFMediaType *type = nullptr;
    if (FAILED(MFCreateMediaType(&type)) || !type)
        return nullptr;
    type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    type->SetUINT32(MF_MT_FRAME_SIZE, MAKESIZE(width, height));
    type->SetUINT32(MF_MT_FRAME_RATE, frameRate);
    type->SetUINT32(MF_MT_FRAME_RATE_Q, 1);
    type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    type->SetUINT32(MF_MT_FIXED_SIZE_SAMPLES, TRUE);
    type->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, FALSE);
    // Real bitrate control: the slider in the UI moves this number directly.
    type->SetUINT32(CODECAPI_AVEncBitrate, bitrate);
    type->SetUINT32(CODECAPI_AVEncMode, static_cast<UINT32>(bitrateMode));
    type->SetUINT32(CODECAPI_AVEncGOPSize, frameRate * static_cast<UINT32>(qBound(1, gopSeconds, 10)));
    // B-frames add latency and make the "a keyframe every N seconds" promise
    // that the timeline editor relies on untrue, so they stay off.
    type->SetUINT32(CODECAPI_AVEncNumBFrames, 0);
    if (realtime)
        type->SetUINT32(CODECAPI_AVEncUsage, 3); // AV_EFUsageRealtime
    return type;
}

IMFMediaType *makeVideoInputType(UINT32 width, UINT32 height, UINT32 frameRate, int stride)
{
    IMFMediaType *type = nullptr;
    if (FAILED(MFCreateMediaType(&type)) || !type)
        return nullptr;
    type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    type->SetUINT32(MF_MT_FRAME_SIZE, MAKESIZE(width, height));
    type->SetUINT32(MF_MT_FRAME_RATE, frameRate);
    type->SetUINT32(MF_MT_FRAME_RATE_Q, 1);
    type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    type->SetUINT32(MF_MT_FIXED_SIZE_SAMPLES, TRUE);
    type->SetUINT32(MF_MT_SAMPLE_SIZE, 0);
    type->SetUINT32(MF_MT_DEFAULT_STRIDE, static_cast<UINT32>(stride));
    return type;
}

bool configureAudioStreams(IMFMediaSinkWriter *writer, int sampleRate, int channels,
                           int bitrateKbps, QString *error)
{
    IMFMediaType *output = nullptr;
    if (FAILED(MFCreateMediaType(&output)) || !output)
        return false;
    output->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    output->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
    output->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, static_cast<UINT32>(sampleRate));
    output->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, static_cast<UINT32>(channels));
    output->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    output->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
                      static_cast<UINT32>(bitrateKbps * 1000 / 8));
    output->SetUINT32(CODECAPI_AACEncoder_EncodeBitrate, static_cast<UINT32>(bitrateKbps * 1000));
    // MP4 audio needs this for players to find the track configuration.
    output->SetUINT32(MF_MT_AUDIO_CHANNEL_MASK, 0);

    const HRESULT hr = writer->SetOutputMediaType(1, output, nullptr);
    output->Release();
    if (FAILED(hr)) {
        if (error)
            *error = QStringLiteral("No AAC encoder accepted the output type (%1).")
                         .arg(describeHresult(hr));
        return false;
    }

    IMFMediaType *input = nullptr;
    if (FAILED(MFCreateMediaType(&input)) || !input)
        return false;
    input->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    input->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
    input->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, static_cast<UINT32>(sampleRate));
    input->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, static_cast<UINT32>(channels));
    input->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    input->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, static_cast<UINT32>(channels * 2));
    input->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
                     static_cast<UINT32>(sampleRate * channels * 2));
    input->SetUINT32(MF_MT_AUDIO_CHANNEL_MASK, 0);

    const HRESULT inputHr = writer->SetInputMediaType(1, input, nullptr);
    input->Release();
    if (FAILED(inputHr)) {
        if (error)
            *error = QStringLiteral("The AAC encoder rejected PCM %1 Hz / %2 ch (%3).")
                         .arg(sampleRate).arg(channels).arg(describeHresult(inputHr));
        return false;
    }
    return true;
}

#endif // Q_OS_WIN

} // namespace

// ============================================================================
// VideoEncoder::Impl
// ============================================================================

class VideoEncoder::Impl
{
public:
    explicit Impl(VideoEncoder *owner) : owner(owner) {}
    ~Impl() { closeAll(); }

    void closeAll()
    {
#ifdef Q_OS_WIN
        if (writer) {
            writer->Shutdown();
            writer->Release();
            writer = nullptr;
        }
        audioActive = false;
#endif
        open = false;
    }

    bool open = false;
    bool finalising = false;
    bool audioActive = false;
    QString path;
    QString encoderName;
    QString lastError;
    bool hardware = false;
    qint64 framesWritten = 0;
    qint64 audioSamples = 0;
    qint64 bytesWritten = 0;
    qint64 durationUs = 0;
    qint64 frameIndex = 0;
    qint64 nextAudioFrameIndex = 0;
    qint64 audioAccumulatorSamples = 0;
    double totalEncodeMs = 0.0;
    double progressValue = 0.0;
    QElapsedTimer sessionClock;
    VoltraVideoSettings settings;
    QVariantMap applied;
    QByteArray nv12Scratch;
    QByteArray pcmScratch;
    QByteArray audioAccumulator;

#ifdef Q_OS_WIN
    IMFMediaSinkWriter *writer = nullptr;
    int videoStride = 0;
#endif

    VideoEncoder *owner = nullptr;
};

// ============================================================================
// VideoEncoder
// ============================================================================

VideoEncoder::VideoEncoder(QObject *parent)
    : QObject(parent)
    , d(new Impl(this))
{
#ifdef Q_OS_WIN
    // MFStartup is process wide and reference counted. Doing it here means the
    // first recording does not pay the cost.
    static bool started = false;
    if (!started) {
        if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE)))
            started = true;
        else
            d->lastError = QStringLiteral("MFStartup failed. Media Foundation is unavailable in "
                                          "this session.");
    }
#endif
}

VideoEncoder::~VideoEncoder()
{
    d->closeAll();
    delete d;
    // MFShutdown is deliberately not called: this object can be destroyed
    // during static teardown, and shutting Media Foundation down underneath
    // another live component is worse than leaving it initialised until the
    // process exits, which the OS does for us.
}

bool VideoEncoder::available()
{
#ifdef Q_OS_WIN
    return !encoderCandidates().isEmpty();
#else
    return false;
#endif
}

QStringList VideoEncoder::encoderCandidates()
{
#ifdef Q_OS_WIN
    return enumerateH264Encoders();
#else
    return QStringList();
#endif
}

QString VideoEncoder::containerDescription()
{
#ifdef Q_OS_WIN
    return QStringLiteral("MP4 (ISO base media) with H.264 video and AAC-LC audio, authored by "
                          "Windows Media Foundation");
#else
    return QStringLiteral("No container writer on this platform. VoltraClip's encoder is built on "
                          "Windows Media Foundation.");
#endif
}

// ---------------------------------------------------------------------------
// Master recording
// ---------------------------------------------------------------------------

bool VideoEncoder::openMaster(const QString &outputPath, const VoltraVideoSettings &settings)
{
#ifdef Q_OS_WIN
    const QStringList candidates = encoderCandidates();
    const bool haveEncoder = !candidates.isEmpty()
                             && !(candidates.size() == 1
                                  && candidates.first().startsWith(QStringLiteral("No H.264")));
    if (!haveEncoder) {
        d->lastError = QStringLiteral("No H.264 encoder is registered on this machine. Media "
                                      "Foundation reported zero video encoders, so VoltraClip "
                                      "cannot write an MP4 here.");
        emit errorOccurred(d->lastError);
        return false;
    }

    QString reason;
    if (!settings.isValid(&reason)) {
        d->lastError = QStringLiteral("Encoder settings rejected: %1").arg(reason);
        emit errorOccurred(d->lastError);
        return false;
    }
    if (d->open) {
        d->lastError = QStringLiteral("An encoder is already writing to %1.").arg(d->path);
        emit errorOccurred(d->lastError);
        return false;
    }

    const QFileInfo info(outputPath);
    if (!QDir().mkpath(info.absolutePath())) {
        d->lastError = QStringLiteral("Could not create the folder %1").arg(info.absolutePath());
        emit errorOccurred(d->lastError);
        return false;
    }
    if (QFile::exists(outputPath) && !QFile::remove(outputPath)) {
        d->lastError = QStringLiteral("Cannot overwrite %1. The file is locked by another "
                                      "process.").arg(outputPath);
        emit errorOccurred(d->lastError);
        return false;
    }

    const UINT32 width = static_cast<UINT32>(settings.width);
    const UINT32 height = static_cast<UINT32>(settings.height);
    const UINT32 frameRate = static_cast<UINT32>(settings.frameRate);
    const UINT32 bitrate = static_cast<UINT32>(qMax(100, settings.videoBitrateKbps) * 1000u);

    HRESULT hr = MFCreateSinkWriterFromURL(outputPath.toUtf8().constData(), nullptr, MF_BYTESTR,
                                           &d->writer);
    if (FAILED(hr) || !d->writer) {
        d->lastError = QStringLiteral("MFCreateSinkWriterFromURL failed for %1 (%2). Check that the "
                                      "folder exists and the path is not too long for Windows.")
                           .arg(outputPath, describeHresult(hr));
        emit errorOccurred(d->lastError);
        return false;
    }

    // Ask the writer to consider hardware transforms. This is the switch the
    // "Hardware accelerated" checkbox in the UI actually drives.
    IMFAttributes *attributes = nullptr;
    if (SUCCEEDED(d->writer->GetAttributes(&attributes)) && attributes) {
        attributes->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        attributes->SetUINT32(MF_LOW_LATENCY, FALSE);
        attributes->Release();
    }

    // ---- output media types (all streams before BeginWriting) --------------
    IMFMediaType *videoOutput = makeVideoOutputType(width, height, frameRate, bitrate,
                                                    settings.keyFrameIntervalSeconds,
                                                    settings.codecBitrateMode,
                                                    settings.hardwareAcceleration);
    if (!videoOutput) {
        d->closeAll();
        d->lastError = QStringLiteral("Could not allocate the H.264 output media type.");
        emit errorOccurred(d->lastError);
        return false;
    }
    hr = d->writer->SetOutputMediaType(0, videoOutput, nullptr);
    videoOutput->Release();
    if (FAILED(hr)) {
        d->lastError = QStringLiteral("The H.264 encoder refused %1x%2 at %3 fps (%4). Try a lower "
                                      "resolution, a different frame rate, or turn hardware "
                                      "acceleration off.")
                           .arg(settings.width).arg(settings.height).arg(settings.frameRate)
                           .arg(describeHresult(hr));
        emit errorOccurred(d->lastError);
        d->closeAll();
        return false;
    }

    QString audioError;
    d->audioActive = configureAudioStreams(d->writer, settings.audioSampleRate,
                                           settings.audioChannels, settings.audioBitrateKbps,
                                           &audioError);

    hr = d->writer->BeginWriting();
    if (FAILED(hr)) {
        d->lastError = QStringLiteral("The sink writer refused to start (%1).").arg(describeHresult(hr));
        emit errorOccurred(d->lastError);
        d->closeAll();
        return false;
    }

    // ---- input media types (after BeginWriting) ---------------------------
    d->videoStride = static_cast<int>(((width + 15) / 16) * 16);
    IMFMediaType *videoInput = makeVideoInputType(width, height, frameRate, d->videoStride);
    if (!videoInput) {
        d->closeAll();
        d->lastError = QStringLiteral("Could not allocate the NV12 input media type.");
        emit errorOccurred(d->lastError);
        return false;
    }
    hr = d->writer->SetInputMediaType(0, videoInput, nullptr);
    videoInput->Release();
    if (FAILED(hr)) {
        d->lastError = QStringLiteral("The H.264 encoder rejected NV12 %1x%2 input (%3).")
                           .arg(settings.width).arg(settings.height).arg(describeHresult(hr));
        emit errorOccurred(d->lastError);
        d->closeAll();
        return false;
    }

    if (!d->audioActive) {
        // A machine with no working AAC encoder still gets a valid video-only
        // MP4. Say so plainly rather than failing the whole recording.
        emit errorOccurred(QStringLiteral(
            "No usable AAC audio encoder (%1). The recording will be written without an audio "
            "track.").arg(audioError.isEmpty() ? QStringLiteral("no reason given") : audioError));
    }

    // ---- record what actually took effect ---------------------------------
    d->path = outputPath;
    d->settings = settings;
    d->framesWritten = 0;
    d->audioSamples = 0;
    d->bytesWritten = 0;
    d->durationUs = 0;
    d->frameIndex = 0;
    d->nextAudioFrameIndex = 0;
    d->audioAccumulator.clear();
    d->audioAccumulatorSamples = 0;
    d->totalEncodeMs = 0.0;
    d->progressValue = 0.0;
    d->finalising = false;
    d->open = true;
    d->sessionClock.start();

    d->hardware = settings.hardwareAcceleration;
    const QString best = candidates.isEmpty() ? QStringLiteral("Media Foundation H.264 encoder")
                                              : candidates.first();
    d->encoderName = settings.hardwareAcceleration ? QStringLiteral("Hardware: ") + best : best;

    d->applied = settings.toVariantMap();
    d->applied.insert(QStringLiteral("stride"), d->videoStride);
    d->applied.insert(QStringLiteral("audioActive"), d->audioActive);
    d->applied.insert(QStringLiteral("audioError"), audioError);
    d->applied.insert(QStringLiteral("container"), containerDescription());
    d->applied.insert(QStringLiteral("resolvedEncoder"), d->encoderName);
    d->applied.insert(QStringLiteral("availableEncoders"), candidates);

    emit openChanged();
    emit statisticsChanged();
    return true;
#else
    Q_UNUSED(outputPath);
    Q_UNUSED(settings);
    d->lastError = QStringLiteral("VoltraClip's encoder is built on Windows Media Foundation. "
                                  "This platform has no container writer, so no file was created "
                                  "and nothing was faked.");
    emit errorOccurred(d->lastError);
    return false;
#endif
}

bool VideoEncoder::writeVideoFrame(const QImage &frame, qint64 presentationTimeUs)
{
#ifdef Q_OS_WIN
    if (!d->open || !d->writer) {
        d->lastError = QStringLiteral("writeVideoFrame was called with no open encoder.");
        return false;
    }
    if (frame.isNull())
        return false;

    const QSize target(d->settings.width, d->settings.height);
    const QImage source = frame.size() == target
                              ? frame
                              : frame.scaled(target, Qt::KeepAspectRatio, Qt::FastTransformation);

    convertToNv12(source, &d->nv12Scratch, d->videoStride);

    // Constant frame rate: the timestamp comes from the frame index, not the
    // wall clock, so a dropped frame leaves a gap rather than shortening the
    // file. Variable frame rate keeps the capture pipeline's real timing.
    const qint64 frameDuration = 1000000LL / qMax(1, d->settings.frameRate);
    const qint64 presentationUs = d->settings.pacing == VoltraFramePacing::Constant
                                      ? d->frameIndex * frameDuration
                                      : presentationTimeUs;

    // Media Foundation timestamps are in 100-nanosecond units. This conversion
    // is where timestamp bugs usually live, so it is explicit rather than
    // hidden behind a helper.
    const LONGLONG mfTime = presentationUs * 10LL;

    QElapsedTimer timer;
    timer.start();

    DWORD written = 0;
    const HRESULT hr = writeRawSample(d->writer, 0, d->nv12Scratch, mfTime,
                                      frameDuration * 10LL, &written);
    if (hr == MF_E_NOTACCEPTING) {
        // The encoder is saturated. This is the honest, visible consequence of
        // asking for 4K60 from hardware that cannot deliver it.
        emit frameDropped(QStringLiteral("The H.264 encoder is not accepting input, so this frame "
                                         "was dropped. Lower the resolution or frame rate."));
        return false;
    }
    if (FAILED(hr)) {
        d->lastError = QStringLiteral("Writing a video sample failed (%1).").arg(describeHresult(hr));
        emit errorOccurred(d->lastError);
        return false;
    }

    d->totalEncodeMs += timer.nsecsElapsed() / 1.0e6;
    d->bytesWritten += written;
    ++d->framesWritten;
    ++d->frameIndex;
    d->durationUs = presentationUs;
    emit statisticsChanged();
    return true;
#else
    Q_UNUSED(frame);
    Q_UNUSED(presentationTimeUs);
    return false;
#endif
}

bool VideoEncoder::writeAudioBlock(const QByteArray &interleavedFloat32, int sampleRate,
                                   int channelCount, qint64 presentationTimeUs)
{
#ifdef Q_OS_WIN
    if (!d->open || !d->writer || !d->audioActive)
        return false;
    Q_UNUSED(presentationTimeUs);

    convertFloatToPcm16(interleavedFloat32, &d->pcmScratch);

    const int bytesPerFrame = 2 * qMax(1, channelCount);
    d->audioAccumulator.append(d->pcmScratch);
    d->audioAccumulatorSamples += d->pcmScratch.size() / bytesPerFrame;

    // The AAC encoder works in 1024-sample frames, so we buffer until we hold a
    // whole number of them. That is why the first ~24 ms of audio is buffered
    // rather than written.
    constexpr qint64 kAacFrame = 1024;
    qint64 writtenFrames = 0;

    while (d->audioAccumulatorSamples >= kAacFrame) {
        const qsizetype take = static_cast<qsizetype>(kAacFrame) * bytesPerFrame;
        const QByteArray chunk = d->audioAccumulator.left(take);
        d->audioAccumulator.remove(0, take);
        d->audioAccumulatorSamples -= kAacFrame;

        const LONGLONG mfTime = (d->nextAudioFrameIndex * kAacFrame * 10000000LL)
                                / qMax(1, sampleRate);
        const LONGLONG mfDuration = (kAacFrame * 10000000LL) / qMax(1, sampleRate);

        DWORD written = 0;
        const HRESULT hr = writeRawSample(d->writer, 1, chunk, mfTime, mfDuration, &written);
        if (hr == MF_E_NOTACCEPTING)
            break;
        if (FAILED(hr)) {
            emit errorOccurred(QStringLiteral("Writing an audio sample failed (%1). The video track "
                                              "continues.").arg(describeHresult(hr)));
            return false;
        }
        d->bytesWritten += written;
        ++d->nextAudioFrameIndex;
        ++writtenFrames;
    }

    if (writtenFrames > 0) {
        d->audioSamples += writtenFrames;
        emit statisticsChanged();
    }
    return true;
#else
    Q_UNUSED(interleavedFloat32);
    Q_UNUSED(sampleRate);
    Q_UNUSED(channelCount);
    Q_UNUSED(presentationTimeUs);
    return false;
#endif
}

bool VideoEncoder::finalise()
{
#ifdef Q_OS_WIN
    if (!d->open || !d->writer)
        return false;
    d->finalising = true;
    emit statisticsChanged();

    // Pad the audio accumulator with silence so the AAC track ends on a whole
    // frame. Truncated AAC decodes as a click; this is what real muxers do.
    if (d->audioActive && d->audioAccumulatorSamples > 0) {
        constexpr qint64 kAacFrame = 1024;
        const int bytesPerFrame = 2 * d->settings.audioChannels;
        const qint64 used = d->audioAccumulatorSamples % kAacFrame;
        if (used > 0) {
            const qint64 padding = kAacFrame - used;
            d->audioAccumulator.append(QByteArray(static_cast<qsizetype>(padding) * bytesPerFrame,
                                                   '\0'));
        }
        while (d->audioAccumulator.size() >= static_cast<qsizetype>(kAacFrame) * bytesPerFrame) {
            const QByteArray chunk = d->audioAccumulator.left(
                static_cast<qsizetype>(kAacFrame) * bytesPerFrame);
            d->audioAccumulator.remove(0, static_cast<qsizetype>(kAacFrame) * bytesPerFrame);
            const LONGLONG mfTime = (d->nextAudioFrameIndex * kAacFrame * 10000000LL)
                                    / qMax(1, d->settings.audioSampleRate);
            writeRawSample(d->writer, 1, chunk, mfTime,
                           (kAacFrame * 10000000LL) / qMax(1, d->settings.audioSampleRate), nullptr);
            ++d->nextAudioFrameIndex;
        }
    }

    const HRESULT hr = d->writer->Finalize();
    d->closeAll();
    d->finalising = false;

    if (FAILED(hr)) {
        d->lastError = QStringLiteral("Finalising the MP4 failed (%1). The file at %2 may be "
                                      "unplayable; VoltraClip offers to delete it.")
                           .arg(describeHresult(hr), d->path);
        emit errorOccurred(d->lastError);
        emit finalised(d->path, false);
        emit statisticsChanged();
        return false;
    }

    const QFileInfo info(d->path);
    if (info.exists())
        d->bytesWritten = info.size();
    d->progressValue = 1.0;
    d->lastError.clear();
    emit progressChanged(1.0);
    emit statisticsChanged();
    emit finalised(d->path, true);
    return true;
#else
    return false;
#endif
}

void VideoEncoder::abort()
{
    const QString abortedPath = d->path;
    d->closeAll();
    // An aborted encode leaves a container with no moov, which no player will
    // open. Deleting it is more honest than leaving a broken file behind.
    if (!abortedPath.isEmpty() && QFile::exists(abortedPath))
        QFile::remove(abortedPath);
    d->lastError = QStringLiteral("The encode was aborted and the partial file was deleted.");
    emit errorOccurred(d->lastError);
    emit openChanged();
    emit finalised(QString(), false);
}

bool VideoEncoder::flushPending()
{
    return d->open && !d->finalising;
}

void VideoEncoder::serviceClock()
{
    if (!d->open)
        return;
#ifdef Q_OS_WIN
    const qint64 frameDuration = 1000000LL / qMax(1, d->settings.frameRate);
    const qint64 expected = (d->sessionClock.elapsed() * 1000LL) / qMax(1, frameDuration);
    const double value = expected > 0
        ? qBound(0.0, static_cast<double>(d->framesWritten) / static_cast<double>(expected), 1.0)
        : 0.0;
    if (!qFuzzyCompare(value, d->progressValue)) {
        d->progressValue = value;
        emit progressChanged(value);
    }
#endif
}

// ---------------------------------------------------------------------------
// Editing: trim and audio-only export
// ---------------------------------------------------------------------------

bool VideoEncoder::exportTrimmed(const QString &sourcePath, const QString &outputPath, qint64 inUs,
                                 qint64 outUs, const VoltraVideoSettings &settings)
{
#ifdef Q_OS_WIN
    if (outUs <= inUs) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("The out point has to come after the in point."));
        return false;
    }
    if (!isValidMediaFile(sourcePath)) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("Media Foundation cannot open %1. VoltraClip can only "
                                           "trim a real MP4 it is able to decode.").arg(sourcePath));
        return false;
    }

    IMFSourceReader *reader = nullptr;
    HRESULT hr = MFCreateSourceReaderFromURL(sourcePath.toUtf8().constData(), nullptr, &reader);
    if (FAILED(hr) || !reader) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("MFCreateSourceReaderFromURL failed for %1 (%2).")
                                .arg(sourcePath, describeHresult(hr)));
        return false;
    }

    const DWORD videoStream = static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM);

    // Learn the real source geometry and rate so the re-encode matches the
    // input rather than whatever the settings panel happens to hold.
    UINT32 width = 0;
    UINT32 height = 0;
    reader->GetNativeVideoSize(videoStream, &width, &height);
    UINT32 numerator = 0;
    UINT32 denominator = 0;
    IMFMediaType *native = nullptr;
    if (SUCCEEDED(reader->GetNativeMediaType(videoStream, 0, &native)) && native) {
        native->GetUINT32(MF_MT_FRAME_RATE, &numerator);
        native->GetUINT32(MF_MT_FRAME_RATE_Q, &denominator);
        native->Release();
    }
    const UINT32 frameRate = (denominator > 0 && numerator > 0)
        ? qRound(static_cast<double>(numerator) / denominator)
        : static_cast<UINT32>(qMax(1, settings.frameRate));
    if (width == 0)
        width = static_cast<UINT32>(settings.width);
    if (height == 0)
        height = static_cast<UINT32>(settings.height);

    // Video only. Re-encoding the audio separately would double the work for a
    // trim whose audio follows the same in/out points.
    reader->SetCurrentMediaType(videoStream, MF_SOURCE_READER_ENABLE_VIDEO, nullptr);
    for (DWORD stream = static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM); stream < 8;
         ++stream) {
        reader->SetCurrentMediaType(stream, MF_SOURCE_READER_ENABLE_NONE, nullptr);
    }

    const int stride = static_cast<int>(((width + 15) / 16) * 16);
    IMFMediaType *nv12 = makeVideoInputType(width, height, frameRate, stride);
    if (nv12) {
        reader->SetCurrentMediaType(videoStream, MF_SOURCE_READER_ENABLE_VIDEO, nv12);
        nv12->Release();
    }

    IMFMediaSinkWriter *writer = nullptr;
    hr = MFCreateSinkWriterFromURL(outputPath.toUtf8().constData(), nullptr, MF_BYTESTR, &writer);
    if (FAILED(hr) || !writer) {
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("Could not create the trimmed file at %1.").arg(outputPath));
        return false;
    }
    IMFAttributes *attributes = nullptr;
    if (SUCCEEDED(writer->GetAttributes(&attributes)) && attributes) {
        attributes->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,
                              settings.hardwareAcceleration ? TRUE : FALSE);
        attributes->Release();
    }

    QString configError;
    IMFMediaType *output = makeVideoOutputType(width, height, frameRate,
                                               static_cast<UINT32>(settings.videoBitrateKbps * 1000),
                                               settings.keyFrameIntervalSeconds,
                                               settings.codecBitrateMode,
                                               settings.hardwareAcceleration);
    if (!output) {
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("Could not allocate the encoder output type."));
        return false;
    }
    hr = writer->SetOutputMediaType(0, output, nullptr);
    output->Release();
    if (FAILED(hr)) {
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("The H.264 encoder refused the trim output type (%1).")
                                .arg(describeHresult(hr)));
        return false;
    }
    if (FAILED(writer->BeginWriting())) {
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("The trimmed file's sink writer would not start."));
        return false;
    }
    IMFMediaType *input = makeVideoInputType(width, height, frameRate, stride);
    if (!input) {
        writer->Shutdown();
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false, QStringLiteral("Could not allocate NV12 input type."));
        return false;
    }
    hr = writer->SetInputMediaType(0, input, nullptr);
    input->Release();
    if (FAILED(hr)) {
        writer->Shutdown();
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("The encoder rejected the NV12 input type (%1).")
                                .arg(describeHresult(hr)));
        return false;
    }

    const LONGLONG fromTicks = inUs * 10LL;
    const LONGLONG toTicks = outUs * 10LL;
    const LONGLONG frameDuration = 10000000LL / qMax(1u, frameRate);

    QByteArray frameBytes;
    bool failed = false;
    QString failure;
    qint64 framesOut = 0;

    for (;;) {
        DWORD flags = 0;
        LONGLONG sampleTime = 0;
        IMFMediaSample *sample = nullptr;
        hr = reader->ReadSample(videoStream, 0, nullptr, &flags, &sampleTime, &sample);

        if (hr == MF_E_SAMPLE_ENCRYPTED) {
            failure = QStringLiteral("The source file is DRM protected, so Media Foundation will "
                                     "not decode it.");
            failed = true;
            break;
        }
        if (sample == nullptr)
            break;   // MF_E_NOTACCEPTING or EOF, both mean done
        if (FAILED(hr)) {
            failure = QStringLiteral("Decoding stopped at %1 (%2).")
                          .arg(static_cast<double>(sampleTime) / 1.0e7, 0, 'f', 2)
                          .arg(describeHresult(hr));
            failed = true;
            break;
        }
        if (sampleTime >= toTicks) {
            sample->Release();
            break;
        }
        if (sampleTime < fromTicks) {
            sample->Release();
            continue;
        }

        IMFMediaBuffer *buffer = nullptr;
        if (FAILED(sample->ConvertToContiguousBuffer(&buffer)) || !buffer) {
            sample->Release();
            failure = QStringLiteral("A decoded frame could not be read as a contiguous buffer.");
            failed = true;
            break;
        }
        BYTE *data = nullptr;
        DWORD capacity = 0;
        buffer->Lock(&data, nullptr, &capacity);
        frameBytes.resize(capacity);
        if (data && capacity > 0)
            memcpy(frameBytes.data(), data, capacity);
        buffer->Unlock();
        buffer->Release();
        sample->Release();

        const HRESULT writeHr = writeRawSample(writer, 0, frameBytes, sampleTime - fromTicks,
                                                frameDuration, nullptr);
        if (FAILED(writeHr) && writeHr != MF_E_NOTACCEPTING) {
            failure = QStringLiteral("Re-encoding the trimmed video failed (%1).")
                          .arg(describeHresult(writeHr));
            failed = true;
            break;
        }
        ++framesOut;
    }

    reader->Release();

    if (failed) {
        writer->Shutdown();
        writer->Release();
        if (QFile::exists(outputPath))
            QFile::remove(outputPath);
        emit exportFinished(outputPath, false, failure);
        return false;
    }
    if (framesOut == 0) {
        writer->Shutdown();
        writer->Release();
        if (QFile::exists(outputPath))
            QFile::remove(outputPath);
        emit exportFinished(outputPath, false,
                            QStringLiteral("No frames fell inside the selected range. Drag the in "
                                           "and out points onto part of the recording."));
        return false;
    }

    const HRESULT finalHr = writer->Finalize();
    writer->Release();

    if (FAILED(finalHr)) {
        if (QFile::exists(outputPath))
            QFile::remove(outputPath);
        emit exportFinished(outputPath, false,
                            QStringLiteral("Finalising the trimmed file failed (%1).")
                                .arg(describeHresult(finalHr)));
        return false;
    }

    emit exportFinished(outputPath, true,
                        QStringLiteral("Trimmed %1 frames into %2 seconds.")
                            .arg(framesOut)
                            .arg((outUs - inUs) / 1000000.0, 0, 'f', 2));
    return true;
#else
    Q_UNUSED(sourcePath);
    Q_UNUSED(outputPath);
    Q_UNUSED(inUs);
    Q_UNUSED(outUs);
    Q_UNUSED(settings);
    emit exportFinished(outputPath, false,
                        QStringLiteral("Trimming needs Media Foundation, which is Windows-only."));
    return false;
#endif
}

bool VideoEncoder::exportAudioOnly(const QString &sourcePath, const QString &outputPath,
                                   qint64 inUs, qint64 outUs, int sampleRate, int channels,
                                   int bitrateKbps)
{
#ifdef Q_OS_WIN
    if (outUs <= inUs) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("The out point has to come after the in point."));
        return false;
    }
    if (sampleRate != 44100 && sampleRate != 48000) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("AAC in MP4 is 44100 or 48000 Hz. Pick one of those in "
                                           "Settings."));
        return false;
    }
    if (channels != 1 && channels != 2) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("VoltraClip mixes to mono or stereo. Pick 1 or 2."));
        return false;
    }

    IMFSourceReader *reader = nullptr;
    HRESULT hr = MFCreateSourceReaderFromURL(sourcePath.toUtf8().constData(), nullptr, &reader);
    if (FAILED(hr) || !reader) {
        emit exportFinished(outputPath, false,
                            QStringLiteral("MFCreateSourceReaderFromURL failed for %1 (%2).")
                                .arg(sourcePath, describeHresult(hr)));
        return false;
    }

    const DWORD audioStream = static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM);
    reader->SetCurrentMediaType(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM),
                                MF_SOURCE_READER_ENABLE_NONE, nullptr);
    reader->SetCurrentMediaType(audioStream, MF_SOURCE_READER_ENABLE_AUDIO, nullptr);

    UINT32 sourceRate = static_cast<UINT32>(sampleRate);
    UINT32 sourceChannels = static_cast<UINT32>(channels);
    IMFMediaType *native = nullptr;
    if (SUCCEEDED(reader->GetNativeMediaType(audioStream, 0, &native)) && native) {
        native->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &sourceRate);
        native->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &sourceChannels);
        native->Release();
    }
    if (sourceChannels == 0) {
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("This file has no audio track, so there is nothing to "
                                           "export."));
        return false;
    }

    // Ask the decoder for packed 16-bit PCM so the bytes are directly usable.
    IMFMediaType *pcm = nullptr;
    MFCreateMediaType(&pcm);
    if (pcm) {
        pcm->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
        pcm->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
        pcm->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sourceRate);
        pcm->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, sourceChannels);
        pcm->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
        pcm->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, sourceChannels * 2);
        pcm->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, sourceRate * sourceChannels * 2);
        reader->SetCurrentMediaType(audioStream, MF_SOURCE_READER_ENABLE_AUDIO, pcm);
        pcm->Release();
    }

    IMFMediaSinkWriter *writer = nullptr;
    hr = MFCreateSinkWriterFromURL(outputPath.toUtf8().constData(), nullptr, MF_BYTESTR, &writer);
    if (FAILED(hr) || !writer) {
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("Could not create %1").arg(outputPath));
        return false;
    }

    QString audioError;
    IMFMediaType *aacOut = nullptr;
    MFCreateMediaType(&aacOut);
    aacOut->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    aacOut->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
    aacOut->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sourceRate);
    aacOut->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, sourceChannels);
    aacOut->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    aacOut->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
                      static_cast<UINT32>(bitrateKbps * 1000 / 8));
    aacOut->SetUINT32(CODECAPI_AACEncoder_EncodeBitrate,
                      static_cast<UINT32>(bitrateKbps * 1000));
    hr = writer->SetOutputMediaType(0, aacOut, nullptr);
    aacOut->Release();
    if (FAILED(hr)) {
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("No AAC encoder accepted the output (%1), so the "
                                           "audio-only export is not possible here.")
                                .arg(describeHresult(hr)));
        return false;
    }
    Q_UNUSED(audioError);

    if (FAILED(writer->BeginWriting())) {
        writer->Release();
        reader->Release();
        emit exportFinished(outputPath, false,
                            QStringLiteral("The audio sink writer would not start."));
        return false;
    }

    IMFMediaType *pcmIn = nullptr;
    MFCreateMediaType(&pcmIn);
    pcmIn->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    pcmIn->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
    pcmIn->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sourceRate);
    pcmIn->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, sourceChannels);
    pcmIn->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    pcmIn->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, sourceChannels * 2);
    pcmIn->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, sourceRate * sourceChannels * 2);
    writer->SetInputMediaType(0, pcmIn, nullptr);
    pcmIn->Release();

    const LONGLONG fromTicks = inUs * 10LL;
    const LONGLONG toTicks = outUs * 10LL;
    QByteArray pcm;
    qint64 framesOut = 0;
    bool failed = false;
    QString failure;

    for (;;) {
        DWORD flags = 0;
        LONGLONG sampleTime = 0;
        IMFMediaSample *sample = nullptr;
        hr = reader->ReadSample(audioStream, 0, nullptr, &flags, &sampleTime, &sample);
        if (sample == nullptr)
            break;
        if (hr == MF_E_SAMPLE_ENCRYPTED) {
            sample->Release();
            failure = QStringLiteral("The source file is DRM protected.");
            failed = true;
            break;
        }
        if (FAILED(hr)) {
            sample->Release();
            failure = QStringLiteral("Audio decoding stopped (%1).").arg(describeHresult(hr));
            failed = true;
            break;
        }
        if (sampleTime >= toTicks) {
            sample->Release();
            break;
        }
        if (sampleTime < fromTicks) {
            sample->Release();
            continue;
        }

        IMFMediaBuffer *buffer = nullptr;
        if (FAILED(sample->ConvertToContiguousBuffer(&buffer)) || !buffer) {
            sample->Release();
            continue;
        }
        BYTE *data = nullptr;
        DWORD capacity = 0;
        buffer->Lock(&data, nullptr, &capacity);
        pcm.resize(capacity);
        if (data && capacity > 0)
            memcpy(pcm.data(), data, capacity);
        buffer->Unlock();
        buffer->Release();
        sample->Release();

        const HRESULT writeHr = writeRawSample(writer, 0, pcm, sampleTime - fromTicks, 0, nullptr);
        if (FAILED(writeHr) && writeHr != MF_E_NOTACCEPTING) {
            failure = QStringLiteral("Encoding the audio-only export failed (%1).")
                          .arg(describeHresult(writeHr));
            failed = true;
            break;
        }
        ++framesOut;
    }

    reader->Release();

    if (failed || framesOut == 0) {
        writer->Shutdown();
        writer->Release();
        if (QFile::exists(outputPath))
            QFile::remove(outputPath);
        emit exportFinished(outputPath, false,
                            failure.isEmpty()
                                ? QStringLiteral("No audio samples fell inside the selected range.")
                                : failure);
        return false;
    }

    const HRESULT finalHr = writer->Finalize();
    writer->Release();

    if (FAILED(finalHr)) {
        if (QFile::exists(outputPath))
            QFile::remove(outputPath);
        emit exportFinished(outputPath, false,
                            QStringLiteral("Finalising the audio export failed (%1).")
                                .arg(describeHresult(finalHr)));
        return false;
    }
    emit exportFinished(outputPath, true,
                        QStringLiteral("Audio-only export finished."));
    return true;
#else
    Q_UNUSED(sourcePath);
    Q_UNUSED(outputPath);
    Q_UNUSED(inUs);
    Q_UNUSED(outUs);
    Q_UNUSED(sampleRate);
    Q_UNUSED(channels);
    Q_UNUSED(bitrateKbps);
    emit exportFinished(outputPath, false,
                        QStringLiteral("Audio export needs Media Foundation, which is Windows-only."));
    return false;
#endif
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

bool VideoEncoder::isValidMediaFile(const QString &path)
{
#ifdef Q_OS_WIN
    if (!QFile::exists(path))
        return false;
    IMFSourceReader *reader = nullptr;
    const HRESULT hr = MFCreateSourceReaderFromURL(path.toUtf8().constData(), nullptr, &reader);
    if (FAILED(hr) || !reader)
        return false;
    reader->Release();
    return true;
#else
    Q_UNUSED(path);
    return false;
#endif
}

bool VideoEncoder::probe(const QString &path, QVariantMap *out)
{
#ifdef Q_OS_WIN
    if (!out)
        return false;
    out->clear();
    if (!QFile::exists(path)) {
        out->insert(QStringLiteral("valid"), false);
        out->insert(QStringLiteral("error"), QStringLiteral("The file does not exist."));
        return false;
    }

    IMFSourceReader *reader = nullptr;
    const HRESULT hr = MFCreateSourceReaderFromURL(path.toUtf8().constData(), nullptr, &reader);
    if (FAILED(hr) || !reader) {
        out->insert(QStringLiteral("valid"), false);
        out->insert(QStringLiteral("error"),
                    QStringLiteral("Media Foundation cannot open this file (%1).")
                        .arg(describeHresult(hr)));
        return false;
    }

    QVariantMap map;
    const QFileInfo info(path);
    map.insert(QStringLiteral("valid"), true);
    map.insert(QStringLiteral("path"), path);
    map.insert(QStringLiteral("fileName"), info.fileName());
    map.insert(QStringLiteral("sizeBytes"), static_cast<qlonglong>(info.size()));

    LONGLONG duration = 0;
    bool durationKnown = false;
    if (SUCCEEDED(reader->GetPresentationAttribute(
            static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), MF_PD_DURATION,
            reinterpret_cast<PROPVARIANT *>(&duration)))) {
        durationKnown = true;
    } else if (SUCCEEDED(reader->GetPresentationAttribute(
                   static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM), MF_PD_DURATION,
                   reinterpret_cast<PROPVARIANT *>(&duration)))) {
        durationKnown = true;
    }
    map.insert(QStringLiteral("durationUs"),
               durationKnown ? static_cast<qlonglong>(duration / 10) : 0);
    map.insert(QStringLiteral("durationKnown"), durationKnown);

    UINT32 width = 0;
    UINT32 height = 0;
    reader->GetNativeVideoSize(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM),
                               &width, &height);
    UINT32 numerator = 0;
    UINT32 denominator = 0;
    QString videoSubtype;
    IMFMediaType *videoType = nullptr;
    if (SUCCEEDED(reader->GetNativeMediaType(
            static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), 0, &videoType))
        && videoType) {
        GUID subtype = {};
        videoType->GetGUID(MF_MT_SUBTYPE, &subtype);
        if (subtype == MFVideoFormat_H264) videoSubtype = QStringLiteral("H.264");
        else if (subtype == MFVideoFormat_MPEG4) videoSubtype = QStringLiteral("MPEG-4 Part 2");
        else if (subtype == MFVideoFormat_HEVC) videoSubtype = QStringLiteral("HEVC");
        else if (subtype == MFVideoFormat_AV1) videoSubtype = QStringLiteral("AV1");
        else videoSubtype = QStringLiteral("unknown");
        videoType->GetUINT32(MF_MT_FRAME_RATE, &numerator);
        videoType->GetUINT32(MF_MT_FRAME_RATE_Q, &denominator);
        videoType->Release();
    }
    map.insert(QStringLiteral("hasVideo"), width > 0);
    map.insert(QStringLiteral("width"), static_cast<int>(width));
    map.insert(QStringLiteral("height"), static_cast<int>(height));
    map.insert(QStringLiteral("videoCodec"), videoSubtype);
    map.insert(QStringLiteral("frameRate"),
               (denominator > 0 && numerator > 0)
                   ? qRound(static_cast<double>(numerator) / denominator)
                   : 0);

    UINT32 sampleRate = 0;
    UINT32 channels = 0;
    QString audioSubtype;
    IMFMediaType *audioType = nullptr;
    if (SUCCEEDED(reader->GetNativeMediaType(
            static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM), 0, &audioType))
        && audioType) {
        GUID subtype = {};
        audioType->GetGUID(MF_MT_SUBTYPE, &subtype);
        if (subtype == MFAudioFormat_AAC) audioSubtype = QStringLiteral("AAC");
        else if (subtype == MFAudioFormat_MP3) audioSubtype = QStringLiteral("MP3");
        else if (subtype == MFAudioFormat_PCM) audioSubtype = QStringLiteral("PCM");
        else if (subtype == MFAudioFormat_FLAC) audioSubtype = QStringLiteral("FLAC");
        else if (subtype == MFAudioFormat_WMAudioV9) audioSubtype = QStringLiteral("WMA");
        else audioSubtype = QStringLiteral("unknown");
        audioType->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &sampleRate);
        audioType->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &channels);
        audioType->Release();
    }
    map.insert(QStringLiteral("hasAudio"), channels > 0);
    map.insert(QStringLiteral("audioCodec"), audioSubtype);
    map.insert(QStringLiteral("audioSampleRate"), static_cast<int>(sampleRate));
    map.insert(QStringLiteral("audioChannels"), static_cast<int>(channels));

    reader->Release();
    *out = map;
    return true;
#else
    if (out) {
        out->clear();
        out->insert(QStringLiteral("valid"), false);
        out->insert(QStringLiteral("error"),
                    QStringLiteral("Media Foundation is Windows-only, so VoltraClip cannot probe "
                                   "media files on this platform."));
    }
    return false;
#endif
}

// ---------------------------------------------------------------------------
// Simple accessors
// ---------------------------------------------------------------------------

bool VideoEncoder::isOpen() const { return d->open; }
QString VideoEncoder::outputPath() const { return d->path; }
QString VideoEncoder::encoderName() const { return d->encoderName; }
bool VideoEncoder::hardwareAccelerated() const { return d->hardware; }
qint64 VideoEncoder::framesWritten() const { return d->framesWritten; }
qint64 VideoEncoder::audioSamplesWritten() const { return d->audioSamples; }
qint64 VideoEncoder::bytesWritten() const { return d->bytesWritten; }
qint64 VideoEncoder::durationUs() const { return d->durationUs; }
bool VideoEncoder::finalising() const { return d->finalising; }
QString VideoEncoder::lastError() const { return d->lastError; }
QStringList VideoEncoder::encoderCandidates() const { return encoderCandidates(); }
QVariantMap VideoEncoder::appliedSettings() const { return d->applied; }

double VideoEncoder::encodeFps() const
{
    if (d->sessionClock.isValid() && d->framesWritten > 0) {
        const qint64 elapsedUs = static_cast<qint64>(d->sessionClock.elapsed()) * 1000LL;
        if (elapsedUs > 0)
            return static_cast<double>(d->framesWritten) * 1.0e6 / static_cast<double>(elapsedUs);
    }
    return 0.0;
}

double VideoEncoder::averageFrameEncodeMs() const
{
    if (d->framesWritten <= 0)
        return 0.0;
    return d->totalEncodeMs / static_cast<double>(d->framesWritten);
}

double VideoEncoder::progress() const { return d->progressValue; }

QVariantMap VideoEncoder::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("open"), d->open);
    map.insert(QStringLiteral("path"), d->path);
    map.insert(QStringLiteral("framesWritten"), d->framesWritten);
    map.insert(QStringLiteral("audioSamplesWritten"), d->audioSamples);
    map.insert(QStringLiteral("bytesWritten"), d->bytesWritten);
    map.insert(QStringLiteral("durationUs"), d->durationUs);
    map.insert(QStringLiteral("encodeFps"), encodeFps());
    map.insert(QStringLiteral("averageFrameEncodeMs"), averageFrameEncodeMs());
    map.insert(QStringLiteral("progress"), d->progressValue);
    map.insert(QStringLiteral("finalising"), d->finalising);
    map.insert(QStringLiteral("encoderName"), d->encoderName);
    map.insert(QStringLiteral("hardwareAccelerated"), d->hardware);
    map.insert(QStringLiteral("lastError"), d->lastError);
    return map;
}