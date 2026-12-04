#ifndef SOUNDSERVICE_H
#define SOUNDSERVICE_H

#include <QObject>
#include <QString>
#include <QUrl>
#include <QMediaPlayer>
#include <QAudioOutput>

class SoundService;

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Sound Service
// ============================================================================
//
// Real audio playback for the desktop session, built on Qt Multimedia:
// QMediaPlayer decodes the file, QAudioOutput feeds the default Windows
// output device. Volume and mute are the actual audio-output values, not a
// stored number the UI paints over.
//
// play() is strict about its input: an absolute/relative file path that
// exists on disk, a Qt resource (":/..." or "qrc:/..."), or a bare name that
// resolves to ":/assets/<name>". If nothing resolves, it logs and does
// nothing - silence reported honestly beats a fake playback state.
// ============================================================================
// ----------------------------------------------------------------------------

class SoundService : public QObject
{
    Q_OBJECT

    Q_PROPERTY(int volume READ volume WRITE setVolume NOTIFY volumeChanged)
    Q_PROPERTY(bool muted READ isMuted WRITE setMuted NOTIFY mutedChanged)
    Q_PROPERTY(bool playing READ isPlaying NOTIFY playingChanged)

    // ---- Now Playing: real player state (no fake titles, no fake progress) ----
    Q_PROPERTY(QString currentTitle READ currentTitle NOTIFY mediaInfoChanged)
    Q_PROPERTY(QString currentSource READ currentSource NOTIFY mediaInfoChanged)
    Q_PROPERTY(qint64 positionMs READ positionMs NOTIFY positionChanged)
    Q_PROPERTY(qint64 durationMs READ durationMs NOTIFY durationChanged)

public:
    explicit SoundService(QObject *parent = nullptr);

    // Play a sound once (restarts anything currently playing).
    Q_INVOKABLE void play(const QString &soundFile);
    Q_INVOKABLE void stop();

    // ---- Now Playing plumbing ----
    // Long-form playback with a proper title + seek/pause controls.
    Q_INVOKABLE void playMedia(const QString &filePath, const QString &title = QString());
    Q_INVOKABLE void togglePlayPause();
    Q_INVOKABLE void pause();
    Q_INVOKABLE void resume();
    Q_INVOKABLE void seek(qint64 ms);

    Q_INVOKABLE qint64 positionMs() const { return m_player ? m_player->position() : 0; }
    Q_INVOKABLE qint64 durationMs() const { return m_player ? m_player->duration() : 0; }
    Q_INVOKABLE QString currentTitle() const { return m_currentTitle; }
    Q_INVOKABLE QString currentSource() const { return m_currentSource; }

    // 0..100, clamped; maps to QAudioOutput's real 0.0..1.0 gain.
    Q_INVOKABLE void setVolume(int level);
    Q_INVOKABLE int volume() const { return m_volume; }

    Q_INVOKABLE void setMuted(bool muted);
    Q_INVOKABLE bool isMuted() const { return m_muted; }

    bool isPlaying() const;

signals:
    void volumeChanged();
    void mutedChanged();
    void playingChanged();
    void mediaInfoChanged();
    void positionChanged();
    void durationChanged();

private:
    QUrl resolveUrl(const QString &soundFile) const;

    QMediaPlayer *m_player = nullptr;
    QAudioOutput *m_audio = nullptr;
    int m_volume = 80;
    bool m_muted = false;
    QString m_currentTitle;
    QString m_currentSource;
};

#endif // SOUNDSERVICE_H
