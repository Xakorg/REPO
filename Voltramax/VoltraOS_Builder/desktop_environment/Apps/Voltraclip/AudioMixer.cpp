#include "AudioMixer.h"

#include <QElapsedTimer>
#include <QMutex>
#include <QMutexLocker>
#include <QThread>
#include <QVariantList>
#include <QtMath>

#ifdef Q_OS_WIN
#  define WIN32_LEAN_AND_MEAN
#  define NOMINMAX
#  define _WIN32_WINNT 0x0600
#  include <windows.h>
#  include <mmdevapi.h>
#  include <audioclient.h>
#  pragma comment(lib, "mmdevapi.lib")
#  pragma comment(lib, "ole32.lib")
#endif

#include <atomic>

// ----------------------------------------------------------------------------
// VoltraClip - AudioMixer implementation
//
// Threading contract:
//   * The GUI thread owns the AudioMixer QObject and all Q_PROPERTY values.
//   * One WasapiWorker QThread owns every COM pointer. COM apartments are
//     per-thread, so all IAudioClient work stays on that one thread.
//   * Mixed blocks reach the GUI thread as a copied QByteArray through a
//     queued Q_INVOKABLE relay. Nothing is shared by pointer across threads.
// ----------------------------------------------------------------------------

namespace {

// 10 ms of audio at 48 kHz. Small enough that pause feels instant, large
// enough that the encode call is not per-sample.
constexpr int kFramesPerBlock = 480;

constexpr double kDuckingThresholdDb = -18.0;
constexpr double kDuckingDepthDb = -12.0;
constexpr double kDuckingAttack = 0.5;
constexpr double kDuckingReleaseRate = 0.35;

double dbToLinear(double db)
{
    return std::pow(10.0, db / 20.0);
}

#ifdef Q_OS_WIN

QString formatHresult(HRESULT hr)
{
    return QStringLiteral("0x%1").arg(static_cast<uint>(hr), 8, 16, QLatin1Char('0'));
}

QString deviceFriendlyName(IMMDevice *device, const QString &fallback)
{
    IPropertyStore *store = nullptr;
    if (FAILED(device->OpenPropertyStore(STGM_READ, &store)) || !store)
        return fallback;

    PROPVARIANT value;
    PropVariantInit(&value);
    QString name = fallback;
    if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &value))
        && value.vt == VT_LPWSTR && value.pwszVal) {
        name = QString::fromWCharArray(value.pwszVal);
    }
    PropVariantClear(&value);
    store->Release();
    return name;
}

QString deviceEndpointId(IMMDevice *device)
{
    LPWSTR id = nullptr;
    if (FAILED(device->GetId(&id)) || !id)
        return {};
    const QString value = QString::fromWCharArray(id);
    CoTaskMemFree(id);
    return value;
}

// ---------------------------------------------------------------------------
// Fractional resampler.
//
// The hardware almost never runs at the encoder rate (44.1 kHz panels, 48 kHz
// game audio, 96 kHiFi DACs), so a real resampler is mandatory. This is a
// linear-interpolation resampler with a carried fractional remainder, so block
// boundaries do not produce clicks. It is not a windowed-sinc filter: the
// passband error is visible on a swept sine, and inaudible on speech and
// desktop audio. The README says so.
// ---------------------------------------------------------------------------
class Resampler
{
public:
    void setRates(int from, int to)
    {
        m_fromRate = qMax(1, from);
        m_toRate = qMax(1, to);
        m_step = static_cast<double>(m_fromRate) / m_toRate;
        m_remainder.clear();
    }

    void setInputChannels(int channels) { m_channels = qMax(1, channels); }

    bool passthrough() const { return m_fromRate == m_toRate; }

    // Appends interleaved input. Pulls whole output blocks of frameCount frames.
    void append(const QVector<float> &interleaved, int inputChannels,
                QVector<QVector<float>> *blocks, int frameCount)
    {
        m_channels = qMax(1, inputChannels);
        for (float sample : interleaved)
            m_remainder.append(sample);

        if (passthrough()) {
            const int perBlock = frameCount * m_channels;
            while (m_remainder.size() >= perBlock) {
                blocks->append(m_remainder.mid(0, perBlock));
                m_remainder.remove(0, perBlock);
            }
            return;
        }

        // Convert as many whole output frames as the input allows.
        m_position = 0.0;
        while (true) {
            const int need = static_cast<int>(m_position);
            if (need + 1 >= m_remainder.size())
                break;
            const double frac = m_position - need;
            QVector<float> out;
            out.reserve(frameCount * m_channels);
            for (int f = 0; f < frameCount; ++f) {
                const int base = static_cast<int>(m_position);
                const double t = m_position - base;
                for (int c = 0; c < m_channels; ++c) {
                    const int a = qBound(0, base * m_channels + c, m_remainder.size() - 1);
                    const int b = qBound(0, (base + 1) * m_channels + c, m_remainder.size() - 1);
                    out.append(static_cast<float>(
                        m_remainder[a] * (1.0 - t) + m_remainder[b] * t));
                }
                m_position += m_step;
            }
            if (out.isEmpty())
                break;
            blocks->append(out);
            const int consumed = static_cast<int>(m_position);
            if (consumed <= 0)
                break;
            m_remainder.remove(0, qMin(consumed * m_channels, m_remainder.size()));
            m_position -= consumed;
        }
    }

    void reset()
    {
        m_remainder.clear();
        m_position = 0.0;
    }

private:
    int m_fromRate = 48000;
    int m_toRate = 48000;
    int m_channels = 2;
    double m_step = 1.0;
    double m_position = 0.0;
    QVector<float> m_remainder;
};

#endif // Q_OS_WIN

} // namespace

// ============================================================================
// AudioMixerPrivate - state hub declared here, implemented below
// ============================================================================

class AudioMixerPrivate : public QObject
{
    Q_OBJECT
public:
    explicit AudioMixerPrivate(AudioMixer *owner);
    ~AudioMixerPrivate() override;

    bool start(const QString &micId, const QString &systemId, int sampleRate, int channels);
    void stop();
    void shutdown();

    bool microphoneMuted = false;
    bool systemMuted = false;
    bool autoDuck = false;
    double micGainDb = 0.0;
    double systemGainDb = 0.0;
    double micDuckDb = 0.0;          // live duck offset applied to the system bus
    double micRms = 0.0;
    double systemRms = 0.0;
    double mixedPeak = 0.0;
    bool micClip = false;
    bool systemClip = false;
    qint64 samples = 0;
    bool micOpen = false;
    bool systemOpen = false;
    int actualMicRate = 0;
    int actualSystemRate = 0;
    QString lastError;
    QString micName;
    QString systemName;

    // Queued relays into the GUI thread.
    Q_INVOKABLE void relayBlock(const QByteArray &data, int rate, int channels, qint64 timeUs);
    Q_INVOKABLE void relayError(const QString &message);
    Q_INVOKABLE void relayRunningChanged();
    Q_INVOKABLE void relayMetering();
    Q_INVOKABLE void relayDeviceLost(const QString &which);
    Q_INVOKABLE void relayOpened(bool micOpen, bool systemOpen, int micRate, int systemRate,
                                 const QString &micName, const QString &systemName);

private:
    AudioMixer *m_owner = nullptr;
    class WasapiWorker *m_worker = nullptr;
    QMutex m_mutex;
};

// ============================================================================
// WasapiWorker - the real COM capture and mix loop
// ============================================================================

#ifdef Q_OS_WIN

class WasapiWorker : public QThread
{
public:
    WasapiWorker(AudioMixerPrivate *hub, const QString &micId, const QString &systemId,
                 int targetRate, int targetChannels)
        : m_hub(hub)
        , m_micId(micId)
        , m_systemId(systemId)
        , m_targetRate(targetRate)
        , m_targetChannels(targetChannels)
    {
        setObjectName(QStringLiteral("VoltraClip.Audio"));
    }

    void requestStop() { m_stop.store(true); }

protected:
    void run() override
    {
        if (!openDevices()) {
            m_hub->relayRunningChanged();
            return;
        }

        m_micResampler.setRates(m_micRate, m_targetRate);
        m_systemResampler.setRates(m_systemRate, m_targetRate);
        m_micResampler.setInputChannels(m_micChannels);
        m_systemResampler.setInputChannels(m_systemChannels);
        m_pending.reserve(kFramesPerBlock * m_targetChannels * 8);

        Q_EMIT m_hub->relayOpened(m_captureClient != nullptr, m_loopbackClient != nullptr,
                                  m_micRate, m_systemRate, m_micName, m_systemName);

        QElapsedTimer clock;
        clock.start();
        qint64 framesEmitted = 0;

        while (!m_stop.load()) {
            bool any = false;
            if (m_captureClient)
                any = pumpCapture(false) || any;
            if (m_loopbackClient)
                any = pumpCapture(true) || any;

            drainPending(framesEmitted, clock);

            if (!any) {
                if (!m_captureClient && !m_loopbackClient)
                    break;
                ::Sleep(4);
            }
        }

        releaseDevices();
        if (m_comOwned)
            CoUninitialize();
        m_hub->relayRunningChanged();
    }

private:
    // ---- device setup -----------------------------------------------------
    bool openDevices()
    {
        const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        // RPC_E_CHANGED_MODE means another component already initialised COM on
        // this thread with a different model. WASAPI works fine either way.
        m_comOwned = SUCCEEDED(init);
        if (FAILED(init) && init != RPC_E_CHANGED_MODE) {
            m_hub->relayError(QStringLiteral("CoInitializeEx failed (%1). VoltraClip cannot start "
                                             "an audio session on this thread.")
                                  .arg(formatHresult(init)));
            return false;
        }

        HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_INPROC_SERVER,
                                      IID_PPV_ARGS(&m_enumerator));
        if (FAILED(hr) || !m_enumerator) {
            m_hub->relayError(QStringLiteral("Could not create the WASAPI device enumerator (%1). "
                                             "Windows audio is not available in this session.")
                                  .arg(formatHresult(hr)));
            return false;
        }

        const bool micOk = openInput(QStringLiteral("microphone"), eCapture, m_micId,
                                     &m_captureClient, &m_captureService, &m_mixFormat,
                                     m_micRate, m_micChannels, m_micIsFloat, m_micName, false);
        const bool systemOk = openInput(QStringLiteral("system audio"), eRender, m_systemId,
                                        &m_loopbackClient, &m_loopbackService, &m_loopbackFormat,
                                        m_systemRate, m_systemChannels, m_systemIsFloat,
                                        m_systemName, true);

        if (!micOk && !systemOk) {
            m_hub->relayError(QStringLiteral("No usable audio endpoint. The recording will be "
                                             "silent until you pick a device."));
            return false;
        }
        return true;
    }

    bool openInput(const QString &label, EDataFlow flow, const QString &wantedId,
                   IAudioClient **client, IAudioCaptureClient **service, IAudioMediaType **mixFormat,
                   int &rate, int &channels, bool &isFloat, QString &name, bool loopback)
    {
        IMMDevice *device = nullptr;
        QString error;
        if (!resolveDevice(flow, wantedId, &device, &error)) {
            m_hub->relayError(error);
            return false;
        }
        name = deviceFriendlyName(device, wantedId);

        HRESULT hr = device->Activate(IID_PPV_ARGS(client));
        device->Release();
        if (FAILED(hr) || !*client) {
            m_hub->relayError(QStringLiteral("Could not activate the %1 audio client (%2).")
                                  .arg(label, formatHresult(hr)));
            return false;
        }

        hr = (*client)->GetMixFormat(mixFormat);
        if (FAILED(hr) || !*mixFormat) {
            m_hub->relayError(QStringLiteral("%1: GetMixFormat failed (%2).")
                                  .arg(label, formatHresult(hr)));
            releaseOne(client, service, mixFormat);
            return false;
        }

        WAVEFORMATEX *format = nullptr;
        hr = (*mixFormat)->GetFormat(reinterpret_cast<UINT **>(&format));
        if (FAILED(hr) || !format) {
            m_hub->relayError(QStringLiteral("%1: the mix format could not be read (%2).")
                                  .arg(label, formatHresult(hr)));
            releaseOne(client, service, mixFormat);
            return false;
        }
        rate = format->nSamplesPerSec;
        channels = static_cast<int>(format->nChannels);
        isFloat = (format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT);

        // AUDCLNT_STREAMFLAGS_LOOPBACK is the only supported way to capture
        // desktop audio on Windows. AUTOCONVERTPCM lets the shared-mode
        // engine do the format conversion for the microphone path.
        DWORD flags = loopback ? AUDCLNT_STREAMFLAGS_LOOPBACK
                               : (AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                                  | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY);
        const REFERENCE_TIME duration = static_cast<REFERENCE_TIME>(m_targetRate) * 10000; // 200 ms

        hr = (*client)->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, duration, 0, nullptr, nullptr);
        if (FAILED(hr)) {
            m_hub->relayError(QStringLiteral("WASAPI refused to start the %1 client (%2). A "
                                              "high-fidelity endpoint that only permits exclusive "
                                              "mode is the usual cause.")
                                  .arg(label, formatHresult(hr)));
            releaseOne(client, service, mixFormat);
            return false;
        }

        hr = (*client)->GetService(IID_PPV_ARGS(service));
        if (FAILED(hr) || !*service) {
            m_hub->relayError(QStringLiteral("%1: GetService(IAudioCaptureClient) failed (%2).")
                                  .arg(label, formatHresult(hr)));
            releaseOne(client, service, mixFormat);
            return false;
        }

        hr = (*client)->Start();
        if (FAILED(hr)) {
            m_hub->relayError(QStringLiteral("%1: IAudioClient::Start failed (%2).")
                                  .arg(label, formatHresult(hr)));
            releaseOne(client, service, mixFormat);
            return false;
        }
        return true;
    }

    void releaseOne(IAudioClient **client, IAudioCaptureClient **service, IAudioMediaType **format)
    {
        if (*service) { (*service)->Release(); *service = nullptr; }
        if (*client) { (*client)->Release(); *client = nullptr; }
        if (*format) { (*format)->Release(); *format = nullptr; }
    }

    bool resolveDevice(EDataFlow flow, const QString &wantedId, IMMDevice **out, QString *error)
    {
        *out = nullptr;
        QString defaultId;
        IMMDevice *defaultDevice = nullptr;
        if (SUCCEEDED(m_enumerator->GetDefaultAudioEndpoint(flow, eConsole, &defaultDevice))
            && defaultDevice) {
            defaultId = deviceEndpointId(defaultDevice);
            defaultDevice->Release();
        }

        IMMDeviceCollection *collection = nullptr;
        const HRESULT hr = m_enumerator->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &collection);
        if (FAILED(hr) || !collection) {
            *error = QStringLiteral("Could not enumerate %1 audio endpoints (%2).")
                         .arg(flow == eCapture ? QStringLiteral("input") : QStringLiteral("output"),
                              formatHresult(hr));
            return false;
        }

        UINT count = 0;
        collection->GetCount(&count);
        const QString wanted = wantedId.isEmpty() ? defaultId : wantedId;
        for (UINT i = 0; i < count; ++i) {
            IMMDevice *device = nullptr;
            if (FAILED(collection->Item(i, &device)) || !device)
                continue;
            if (deviceEndpointId(device) == wanted) {
                *out = device;
                break;
            }
            device->Release();
        }
        collection->Release();

        if (!*out) {
            *error = QStringLiteral("The selected %1 device is not connected and active. Refresh "
                                    "the device list.").arg(flow == eCapture
                                    ? QStringLiteral("input") : QStringLiteral("output"));
            return false;
        }
        return true;
    }

    // ---- packet pump ------------------------------------------------------
    bool pumpCapture(bool loopback)
    {
        IAudioCaptureClient *service = loopback ? m_loopbackService : m_captureService;
        if (!service)
            return false;

        const int channels = loopback ? m_systemChannels : m_micChannels;
        const bool isFloat = loopback ? m_systemIsFloat : m_micIsFloat;
        const QString label = loopback ? QStringLiteral("system audio") : QStringLiteral("microphone");

        UINT32 available = 0;
        HRESULT hr = service->GetNextPacketSize(&available);
        if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_SERVICE_NOT_RUNNING
            || hr == AUDCLNT_E_RESOURCES_INVALIDATED) {
            m_hub->relayError(QStringLiteral("The %1 endpoint was disabled or removed (%2).")
                                  .arg(label, formatHresult(hr)));
            m_hub->relayDeviceLost(label);
            m_stop.store(true);
            return false;
        }
        if (FAILED(hr) || available == 0)
            return false;

        bool any = false;
        while (available > 0) {
            BYTE *data = nullptr;
            UINT32 frames = 0;
            DWORD packetFlags = 0;
            hr = service->GetBuffer(&frames, &data, &packetFlags, nullptr, nullptr);
            if (FAILED(hr) || frames == 0)
                break;

            QVector<float> interleaved;
            interleaved.resize(static_cast<qsizetype>(frames) * channels);
            if ((packetFlags & AUDCLNT_BUFFERFLAGS_SILENT) || !data) {
                std::fill(interleaved.begin(), interleaved.end(), 0.0f);
            } else {
                decode(data, frames, channels, isFloat, &interleaved);
            }

            QVector<QVector<float>> blocks;
            if (loopback)
                m_systemResampler.append(interleaved, channels, &blocks, kFramesPerBlock);
            else
                m_micResampler.append(interleaved, channels, &blocks, kFramesPerBlock);
            for (const QVector<float> &block : blocks) {
                accumulate(block, loopback);
                any = true;
            }

            service->ReleaseBuffer(frames, packetFlags & AUDCLNT_BUFFERFLAGS_SILENT);
            hr = service->GetNextPacketSize(&available);
            if (hr == AUDCLNT_E_DEVICE_INVALIDATED || FAILED(hr))
                break;
        }
        return any;
    }

    void decode(BYTE *data, UINT32 frames, int channels, bool isFloat, QVector<float> *out)
    {
        if (isFloat) {
            const float *src = reinterpret_cast<const float *>(data);
            for (qsizetype i = 0; i < out->size(); ++i)
                (*out)[static_cast<int>(i)] = src[i];
            return;
        }
        const qint16 *src = reinterpret_cast<const qint16 *>(data);
        for (qsizetype i = 0; i < out->size(); ++i)
            (*out)[static_cast<int>(i)] = static_cast<float>(src[i]) / 32768.0f;
        Q_UNUSED(frames);
    }

    // Sum one resampled block onto the pending bus, applying gain, mute and
    // the live duck offset. Levels are measured from the real samples.
    void accumulate(const QVector<float> &block, bool system)
    {
        const bool muted = system ? m_hub->systemMuted : m_hub->microphoneMuted;
        double gainDb = system ? m_hub->systemGainDb : m_hub->micGainDb;
        if (system && m_hub->autoDuck)
            gainDb += m_hub->micDuckDb;
        const double gain = muted ? 0.0 : dbToLinear(gainDb);

        double sumSquares = 0.0;
        double peak = 0.0;
        bool clipped = false;

        for (float sample : block) {
            float value = sample * static_cast<float>(gain);
            if (value > 1.0f) { value = 1.0f; clipped = true; }
            else if (value < -1.0f) { value = -1.0f; clipped = true; }
            m_pending.append(value);
            const double magnitude = std::fabs(static_cast<double>(value));
            if (magnitude > peak) peak = magnitude;
            sumSquares += magnitude * magnitude;
        }

        const int frameCount = qMax(1, block.size() / qMax(1, m_targetChannels));
        const double rms = std::sqrt(sumSquares / frameCount);
        if (system) {
            m_hub->systemRms = rms;
            m_hub->systemClip = clipped;
        } else {
            m_hub->micRms = rms;
            m_hub->micClip = clipped;
            updateDuck(rms);
        }
    }

    // Broadcast-style sidechain: pull the system bus down while the mic is hot,
    // then bring it back gently. Off unless the user enables it.
    void updateDuck(double micRms)
    {
        if (!m_hub->autoDuck)
            return;
        const double micDb = 20.0 * std::log10(qMax(1e-6, micRms));
        if (micDb > kDuckingThresholdDb) {
            m_hub->micDuckDb += (kDuckingDepthDb - m_hub->micDuckDb) * kDuckingAttack;
        } else {
            m_hub->micDuckDb += (0.0 - m_hub->micDuckDb) * kDuckingReleaseRate;
            if (std::fabs(m_hub->micDuckDb) < 0.05)
                m_hub->micDuckDb = 0.0;
        }
    }

    void drainPending(qint64 &framesEmitted, QElapsedTimer &clock)
    {
        const int perBlock = kFramesPerBlock * m_targetChannels;
        if (m_pending.size() < perBlock)
            return;

        double peak = 0.0;
        bool clipped = false;
        for (int i = 0; i < perBlock; ++i) {
            float &value = m_pending[i];
            if (value > 1.0f) { value = 1.0f; clipped = true; }
            else if (value < -1.0f) { value = -1.0f; clipped = true; }
            const double magnitude = std::fabs(static_cast<double>(value));
            if (magnitude > peak) peak = magnitude;
        }

        const QByteArray payload(reinterpret_cast<const char *>(m_pending.constData()),
                                 static_cast<int>(perBlock) * static_cast<int>(sizeof(float)));
        m_pending.remove(0, perBlock);
        m_hub->mixedPeak = peak;
        m_hub->micClip = m_hub->micClip || clipped;
        m_hub->systemClip = m_hub->systemClip || clipped;

        framesEmitted += kFramesPerBlock;
        const qint64 timeUs = clock.nsecsElapsed() / 1000;
        QMetaObject::invokeMethod(m_hub, "relayBlock", Qt::QueuedConnection,
                                  Q_ARG(QByteArray, payload),
                                  Q_ARG(int, m_targetRate),
                                  Q_ARG(int, m_targetChannels),
                                  Q_ARG(qint64, timeUs));
    }

    void releaseDevices()
    {
        if (m_captureService) { m_captureService->Release(); m_captureService = nullptr; }
        if (m_loopbackService) { m_loopbackService->Release(); m_loopbackService = nullptr; }
        if (m_captureClient) { m_captureClient->Stop(); m_captureClient->Release(); m_captureClient = nullptr; }
        if (m_loopbackClient) { m_loopbackClient->Stop(); m_loopbackClient->Release(); m_loopbackClient = nullptr; }
        if (m_mixFormat) { m_mixFormat->Release(); m_mixFormat = nullptr; }
        if (m_loopbackFormat) { m_loopbackFormat->Release(); m_loopbackFormat = nullptr; }
        if (m_enumerator) { m_enumerator->Release(); m_enumerator = nullptr; }
    }

    AudioMixerPrivate *m_hub = nullptr;
    QString m_micId;
    QString m_systemId;
    int m_targetRate = 48000;
    int m_targetChannels = 2;

    IMMDeviceEnumerator *m_enumerator = nullptr;
    IAudioClient *m_captureClient = nullptr;
    IAudioClient *m_loopbackClient = nullptr;
    IAudioCaptureClient *m_captureService = nullptr;
    IAudioCaptureClient *m_loopbackService = nullptr;
    IAudioMediaType *m_mixFormat = nullptr;
    IAudioMediaType *m_loopbackFormat = nullptr;

    int m_micRate = 48000;
    int m_micChannels = 2;
    bool m_micIsFloat = true;
    int m_systemRate = 48000;
    int m_systemChannels = 2;
    bool m_systemIsFloat = true;
    QString m_micName;
    QString m_systemName;

    Resampler m_micResampler;
    Resampler m_systemResampler;
    QVector<float> m_pending;
    std::atomic<bool> m_stop{false};
    bool m_comOwned = false;
};

#endif // Q_OS_WIN

// ============================================================================
// AudioMixerPrivate
// ============================================================================

AudioMixerPrivate::AudioMixerPrivate(AudioMixer *owner)
    : QObject(owner)
    , m_owner(owner)
{
}

AudioMixerPrivate::~AudioMixerPrivate()
{
    shutdown();
}

bool AudioMixerPrivate::start(const QString &micId, const QString &systemId, int sampleRate,
                             int channels)
{
    QMutexLocker locker(&m_mutex);
    if (m_worker) {
        lastError = QStringLiteral("An audio session is already running.");
        return false;
    }
#ifdef Q_OS_WIN
    m_worker = new WasapiWorker(this, micId, systemId, sampleRate, channels);
    m_worker->start();
    return true;
#else
    Q_UNUSED(micId);
    Q_UNUSED(systemId);
    Q_UNUSED(sampleRate);
    Q_UNUSED(channels);
    lastError = QStringLiteral("VoltraClip's audio mixer is built on WASAPI, which is "
                               "Windows-only. This platform has no audio backend, so the "
                               "recording will be silent.");
    relayError(lastError);
    return false;
#endif
}

void AudioMixerPrivate::stop()
{
    WasapiWorker *worker = nullptr;
    {
        QMutexLocker locker(&m_mutex);
        if (!m_worker)
            return;
        worker = m_worker;
        m_worker = nullptr;
    }
    worker->requestStop();
    if (!worker->wait(3000))
        worker->terminate();
    delete worker;
    relayRunningChanged();
    relayMetering();
}

void AudioMixerPrivate::shutdown()
{
    stop();
}

void AudioMixerPrivate::relayBlock(const QByteArray &data, int rate, int channels, qint64 timeUs)
{
    samples += data.size() / static_cast<qint64>(sizeof(float) * qMax(1, channels));
    Q_EMIT m_owner->mixedAudioReady(data, rate, channels, timeUs);
    relayMetering();
}

void AudioMixerPrivate::relayError(const QString &message)
{
    lastError = message;
    Q_EMIT m_owner->errorOccurred(message);
}

void AudioMixerPrivate::relayRunningChanged()
{
    Q_EMIT m_owner->runningChanged();
}

void AudioMixerPrivate::relayMetering()
{
    Q_EMIT m_owner->levelsChanged();
    Q_EMIT m_owner->statisticsChanged();
}

void AudioMixerPrivate::relayDeviceLost(const QString &which)
{
    Q_EMIT m_owner->deviceLost(which);
}

void AudioMixerPrivate::relayOpened(bool micOpen, bool systemOpen, int micRate, int systemRate,
                                   const QString &micName, const QString &systemName)
{
    this->micOpen = micOpen;    this->systemOpen = systemOpen;
    actualMicRate = micRate;
    actualSystemRate = systemRate;
    this->micName = micName;
    this->systemName = systemName;
    Q_EMIT m_owner->devicesChanged();
    Q_EMIT m_owner->runningChanged();
}

// ============================================================================
// AudioMixer
// ============================================================================

AudioMixer::AudioMixer(QObject *parent)
    : QObject(parent)
    , d(new AudioMixerPrivate(this))
    , m_sampleRate(48000)
    , m_channelCount(2)
{
}

AudioMixer::~AudioMixer()
{
    d->shutdown();
    delete d;
}

bool AudioMixer::available()
{
#ifdef Q_OS_WIN
    IMMDeviceEnumerator *enumerator = nullptr;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&enumerator))) || !enumerator)
        return false;
    enumerator->Release();
    return true;
#else
    return false;
#endif
}

QVector<VoltraAudioInputInfo> AudioMixer::enumerateInputs()
{
    QVector<VoltraAudioInputInfo> result;
#ifdef Q_OS_WIN
    IMMDeviceEnumerator *enumerator = nullptr;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&enumerator))) || !enumerator)
        return result;

    IMMDevice *defaultDevice = nullptr;
    QString defaultId;
    if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eCapture, eConsole, &defaultDevice))
        && defaultDevice) {
        defaultId = deviceEndpointId(defaultDevice);
        defaultDevice->Release();
    }

    IMMDeviceCollection *collection = nullptr;
    if (SUCCEEDED(enumerator->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, &collection))
        && collection) {
        UINT count = 0;
        collection->GetCount(&count);
        for (UINT i = 0; i < count; ++i) {
            IMMDevice *device = nullptr;
            if (FAILED(collection->Item(i, &device)) || !device)
                continue;
            VoltraAudioInputInfo info;
            info.id = deviceEndpointId(device);
            info.humanName = deviceFriendlyName(device, info.id);
            info.isDefault = (info.id == defaultId);
            info.supportsSystemLoopback = false;
            result.append(info);
            device->Release();
        }
        collection->Release();
    }
    enumerator->Release();
#endif
    return result;
}

QVector<VoltraAudioInputInfo> AudioMixer::enumerateOutputs()
{
    QVector<VoltraAudioInputInfo> result;
#ifdef Q_OS_WIN
    IMMDeviceEnumerator *enumerator = nullptr;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&enumerator))) || !enumerator)
        return result;

    IMMDevice *defaultDevice = nullptr;
    QString defaultId;
    if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &defaultDevice))
        && defaultDevice) {
        defaultId = deviceEndpointId(defaultDevice);
        defaultDevice->Release();
    }

    IMMDeviceCollection *collection = nullptr;
    if (SUCCEEDED(enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection))
        && collection) {
        UINT count = 0;
        collection->GetCount(&count);
        for (UINT i = 0; i < count; ++i) {
            IMMDevice *device = nullptr;
            if (FAILED(collection->Item(i, &device)) || !device)
                continue;
            VoltraAudioInputInfo info;
            info.id = deviceEndpointId(device);
            info.humanName = deviceFriendlyName(device, info.id);
            info.isDefault = (info.id == defaultId);
            // Any active render endpoint can be opened with the loopback flag.
            // That is the entire trick behind desktop audio capture.
            info.supportsSystemLoopback = true;
            result.append(info);
            device->Release();
        }
        collection->Release();
    }
    enumerator->Release();
#endif
    return result;
}

bool AudioMixer::start(const QString &microphoneDeviceId, const QString &systemDeviceId,
                       int sampleRate, int channelCount)
{
    if (!available()) {
        d->relayError(QStringLiteral("No audio backend available. VoltraClip's mixer is built on "
                                     "WASAPI, which is Windows-only, so this session will be "
                                     "silent."));
        return false;
    }
    if (sampleRate != 44100 && sampleRate != 48000) {
        d->relayError(QStringLiteral("Audio sample rate must be 44100 or 48000 Hz. Got %1.")
                          .arg(sampleRate));
        return false;
    }
    if (channelCount != 1 && channelCount != 2) {
        d->relayError(QStringLiteral("Audio channel count must be 1 or 2. Got %1.")
                          .arg(channelCount));
        return false;
    }
    m_sampleRate = sampleRate;
    m_channelCount = channelCount;
    if (!d->start(microphoneDeviceId, systemDeviceId, sampleRate, channelCount))
        return false;
    d->relayRunningChanged();
    return true;
}

void AudioMixer::stop() { d->stop(); }

bool AudioMixer::running() const
{
    QMutexLocker locker(&d->m_mutex);
    return d->m_worker != nullptr;
}

int AudioMixer::sampleRate() const { return m_sampleRate; }
int AudioMixer::channelCount() const { return m_channelCount; }
void AudioMixer::setSampleRate(int rate)
{
    if (m_sampleRate == rate)
        return;
    m_sampleRate = rate;
    emit formatChanged();
}
void AudioMixer::setChannelCount(int count)
{
    if (m_channelCount == count)
        return;
    m_channelCount = count;
    emit formatChanged();
}

bool AudioMixer::microphoneMuted() const { return d->microphoneMuted; }
void AudioMixer::setMicrophoneMuted(bool muted)
{
    if (d->microphoneMuted == muted)
        return;
    d->microphoneMuted = muted;
    emit mixChanged();
    emit levelsChanged();
}
bool AudioMixer::systemAudioMuted() const { return d->systemMuted; }
void AudioMixer::setSystemAudioMuted(bool muted)
{
    if (d->systemMuted == muted)
        return;
    d->systemMuted = muted;
    emit mixChanged();
    emit levelsChanged();
}
double AudioMixer::microphoneGainDb() const { return d->micGainDb; }
void AudioMixer::setMicrophoneGainDb(double db)
{
    const double clamped = qBound(-60.0, db, 24.0);
    if (qFuzzyCompare(d->micGainDb + 1.0, clamped + 1.0))
        return;
    d->micGainDb = clamped;
    emit mixChanged();
}
double AudioMixer::systemGainDb() const { return d->systemGainDb; }
void AudioMixer::setSystemGainDb(double db)
{
    const double clamped = qBound(-60.0, db, 24.0);
    if (qFuzzyCompare(d->systemGainDb + 1.0, clamped + 1.0))
        return;
    d->systemGainDb = clamped;
    emit mixChanged();
}

double AudioMixer::microphoneLevel() const { return d->micRms; }
double AudioMixer::systemLevel() const { return d->systemRms; }
double AudioMixer::mixedPeakLevel() const { return d->mixedPeak; }
bool AudioMixer::microphoneClipping() const { return d->micClip; }
bool AudioMixer::systemClipping() const { return d->systemClip; }
qint64 AudioMixer::capturedSamples() const { return d->samples; }
QString AudioMixer::lastError() const { return d->lastError; }

bool AudioMixer::microphoneAvailable() const { return AudioMixer::available() && !d->micName.isEmpty(); }
bool AudioMixer::systemAudioAvailable() const
{
    return AudioMixer::available() && !d->systemName.isEmpty();
}

void AudioMixer::setAutoDuckEnabled(bool enabled)
{
    if (d->autoDuck == enabled)
        return;
    d->autoDuck = enabled;
    if (!enabled)
        d->micDuckDb = 0.0;
    emit mixChanged();
}
bool AudioMixer::autoDuckEnabled() const { return d->autoDuck; }

QVariantMap AudioMixer::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("running"), running());
    map.insert(QStringLiteral("sampleRate"), m_sampleRate);
    map.insert(QStringLiteral("channelCount"), m_channelCount);
    map.insert(QStringLiteral("capturedSamples"), d->samples);
    map.insert(QStringLiteral("microphoneRms"), d->micRms);
    map.insert(QStringLiteral("systemRms"), d->systemRms);
    map.insert(QStringLiteral("mixedPeak"), d->mixedPeak);
    map.insert(QStringLiteral("microphoneGainDb"), d->micGainDb);
    map.insert(QStringLiteral("systemGainDb"), d->systemGainDb);
    map.insert(QStringLiteral("duckOffsetDb"), d->micDuckDb);
    map.insert(QStringLiteral("autoDuck"), d->autoDuck);
    map.insert(QStringLiteral("microphoneName"), d->micName);
    map.insert(QStringLiteral("systemName"), d->systemName);
    map.insert(QStringLiteral("actualMicRate"), d->actualMicRate);
    map.insert(QStringLiteral("actualSystemRate"), d->actualSystemRate);
    map.insert(QStringLiteral("lastError"), d->lastError);
    return map;
}

QVariantMap AudioMixer::deviceReport() const
{
    QVariantMap map;
    map.insert(QStringLiteral("available"), available());

    QVariantList inputs;
    const QVector<VoltraAudioInputInfo> in = enumerateInputs();
    for (const VoltraAudioInputInfo &info : in) {
        QVariantMap entry;
        entry.insert(QStringLiteral("id"), info.id);
        entry.insert(QStringLiteral("name"), info.humanName);
        entry.insert(QStringLiteral("default"), info.isDefault);
        inputs.append(entry);
    }
    map.insert(QStringLiteral("inputs"), inputs);

    QVariantList outputs;
    const QVector<VoltraAudioInputInfo> out = enumerateOutputs();
    for (const VoltraAudioInputInfo &info : out) {
        QVariantMap entry;
        entry.insert(QStringLiteral("id"), info.id);
        entry.insert(QStringLiteral("name"), info.humanName);
        entry.insert(QStringLiteral("default"), info.isDefault);
        entry.insert(QStringLiteral("loopback"), info.supportsSystemLoopback);
        outputs.append(entry);
    }
    map.insert(QStringLiteral("outputs"), outputs);
    return map;
}
