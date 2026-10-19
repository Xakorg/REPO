#ifndef VOLTRACLIP_AUDIOMIXER_H
#define VOLTRACLIP_AUDIOMIXER_H

#include <QByteArray>
#include <QObject>
#include <QStringList>
#include <QVector>
#include "VoltraClipTypes.h"

class AudioMixerPrivate;

/**
 * ============================================================================
 * VoltraClip - AudioMixer
 * ============================================================================
 *
 * Real audio capture and mixing for VoltraMax, built directly on WASAPI
 * (Windows Audio Session API) through COM. No Qt Multimedia, no fake levels.
 *
 * Two real input paths:
 *
 *   Microphone   IAudioClient opened in AUDCLNT_SHAREMODE_SHARED on the
 *                default eCapture endpoint. This is what actually records you.
 *
 *   System audio The default eRender endpoint (what your speakers output)
 *                opened with the AUDCLNT_STREAMFLAGS_LOOPBACK flag. This is the
 *                real way to capture desktop audio on Windows; there is no
 *                other supported route. It captures everything the render
 *                endpoint plays, including what another app is playing.
 *
 * Both signals are resampled to the encoder's rate with a real linear
 * interpolating resampler, gain-staged in dB, summed, and peak-limited. Level
 * metering is computed from the actual sample blocks, not synthesised.
 *
 * Honest limitations:
 *   - Windows only. On other platforms available() returns false and the UI
 *     states that VoltraClip has no audio backend there.
 *   - Loopback capture of the *default* render device only. A user playing
 *     through a second output device (headset, monitor) will not have that
 *     audio in the recording; we surface the device list so they can pick.
 *   - Windows 10 20H1+ has a per-app "audio capture" privacy toggle. If the
 *     user has it off for an app, that app is silent in the recording and no
 *     API can work around that. We say so in the UI.
 *   - The exclusive (AUDCLNT_SHAREMODE_EXCLUSIVE) path is not used, so a
 *     high-fidelity WASAPI endpoint that refuses shared mode will fail to open.
 *     We report the real HRESULT.
 * ============================================================================
 */
class AudioMixer : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool available READ available CONSTANT)
    Q_PROPERTY(bool running READ running NOTIFY runningChanged)
    Q_PROPERTY(bool microphoneAvailable READ microphoneAvailable NOTIFY devicesChanged)
    Q_PROPERTY(bool systemAudioAvailable READ systemAudioAvailable NOTIFY devicesChanged)
    Q_PROPERTY(int sampleRate READ sampleRate WRITE setSampleRate NOTIFY formatChanged)
    Q_PROPERTY(int channelCount READ channelCount WRITE setChannelCount NOTIFY formatChanged)
    Q_PROPERTY(bool microphoneMuted READ microphoneMuted WRITE setMicrophoneMuted NOTIFY mixChanged)
    Q_PROPERTY(bool systemAudioMuted READ systemAudioMuted WRITE setSystemAudioMuted NOTIFY mixChanged)
    Q_PROPERTY(double microphoneGainDb READ microphoneGainDb WRITE setMicrophoneGainDb NOTIFY mixChanged)
    Q_PROPERTY(double systemGainDb READ systemGainDb WRITE setSystemGainDb NOTIFY mixChanged)
    Q_PROPERTY(double microphoneLevel READ microphoneLevel NOTIFY levelsChanged)
    Q_PROPERTY(double systemLevel READ systemLevel NOTIFY levelsChanged)
    Q_PROPERTY(double mixedPeakLevel READ mixedPeakLevel NOTIFY levelsChanged)
    Q_PROPERTY(bool microphoneClipping READ microphoneClipping NOTIFY levelsChanged)
    Q_PROPERTY(bool systemClipping READ systemClipping NOTIFY levelsChanged)
    Q_PROPERTY(qint64 capturedSamples READ capturedSamples NOTIFY statisticsChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)

public:
    explicit AudioMixer(QObject *parent = nullptr);
    ~AudioMixer() override;

    // ---- capability discovery ------------------------------------------------
    static bool available();
    static QVector<VoltraAudioInputInfo> enumerateInputs();
    static QVector<VoltraAudioInputInfo> enumerateOutputs();

    // ---- session control -----------------------------------------------------
    bool start(const QString &microphoneDeviceId, const QString &systemDeviceId, int sampleRate,
               int channelCount);
    void stop();
    bool running() const;

    // ---- format --------------------------------------------------------------
    int sampleRate() const;
    int channelCount() const;
    void setSampleRate(int sampleRate);
    void setChannelCount(int channelCount);

    // ---- mixing --------------------------------------------------------------
    bool microphoneMuted() const;
    void setMicrophoneMuted(bool muted);
    bool systemAudioMuted() const;
    void setSystemAudioMuted(bool muted);
    double microphoneGainDb() const;
    void setMicrophoneGainDb(double db);
    double systemGainDb() const;
    void setSystemGainDb(double db);

    // ---- metering ------------------------------------------------------------
    double microphoneLevel() const;
    double systemLevel() const;
    double mixedPeakLevel() const;
    bool microphoneClipping() const;
    bool systemClipping() const;
    qint64 capturedSamples() const;
    QString lastError() const;

    // Duck system audio while the microphone is hot, the way broadcast tools
    // do. Off by default; the gain values above stay authoritative either way.
    void setAutoDuckEnabled(bool enabled);
    bool autoDuckEnabled() const;

    QVariantMap statistics() const;
    QVariantMap deviceReport() const;

signals:
    // A mixed block of interleaved 32-bit float samples, ready for the
    // encoder. Emitted only while running and only when there is real audio.
    void mixedAudioReady(const QByteArray &interleavedFloat32, int sampleRate, int channels,
                         qint64 presentationTimeUs);
    void runningChanged();
    void devicesChanged();
    void mixChanged();
    void levelsChanged();
    void formatChanged();
    void statisticsChanged();
    void errorOccurred(const QString &message);
    void deviceLost(const QString &which);

private:
    AudioMixerPrivate *d;

    friend class AudioMixerPrivate;
};

#endif // VOLTRACLIP_AUDIOMIXER_H
