#include "SoundService.h"

#include <QDebug>
#include <QFileInfo>

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Sound Service implementation.
// Real QMediaPlayer -> QAudioOutput -> default Windows output device.
// ----------------------------------------------------------------------------

SoundService::SoundService(QObject *parent)
    : QObject(parent)
{
    m_audio = new QAudioOutput(this);
    m_audio->setVolume(m_volume / 100.0);
    m_audio->setMuted(m_muted);

    m_player = new QMediaPlayer(this);
    m_player->setAudioOutput(m_audio);

    connect(m_player, &QMediaPlayer::playbackStateChanged,
            this, &SoundService::playingChanged);
    connect(m_player, &QMediaPlayer::positionChanged,
            this, &SoundService::positionChanged);
    connect(m_player, &QMediaPlayer::durationChanged,
            this, &SoundService::durationChanged);
    connect(m_player, &QMediaPlayer::mediaStatusChanged,
            this, [this](QMediaPlayer::MediaStatus st) {
        if (st == QMediaPlayer::EndOfMedia || st == QMediaPlayer::InvalidMedia) {
            if (st == QMediaPlayer::InvalidMedia) {
                m_currentTitle.clear();
                m_currentSource.clear();
                emit mediaInfoChanged();
            }
            emit playingChanged();
        }
    });
    connect(m_player, &QMediaPlayer::errorOccurred,
            this, [this](QMediaPlayer::Error error, const QString &detail) {
                if (error != QMediaPlayer::NoError)
                    qWarning() << "[VDS-AUDIO] playback error:" << detail;
            });

    qInfo() << "[VDS-AUDIO] Sound service up | default output, volume"
            << m_volume << "%";
}

QUrl SoundService::resolveUrl(const QString &soundFile) const
{
    if (soundFile.isEmpty())
        return {};

    // Absolute or relative path on disk.
    const QFileInfo onDisk(soundFile);
    if (onDisk.exists() && onDisk.isFile())
        return QUrl::fromLocalFile(onDisk.absoluteFilePath());

    // Explicit Qt resource forms: ":/x/y.wav" and "qrc:/x/y.wav".
    if (soundFile.startsWith(QLatin1Char(':'))) {
        if (QFile::exists(soundFile))
            return QUrl(QStringLiteral("qrc") + soundFile);
        return {};
    }
    if (soundFile.startsWith(QStringLiteral("qrc:/"))) {
        const QString res = QLatin1Char(':') + soundFile.mid(4);
        return QFile::exists(res) ? QUrl(soundFile) : QUrl();
    }

    // Bare name - the convention is a packaged asset under :/assets/.
    const QString resource = QStringLiteral(":/assets/") + soundFile;
    if (QFile::exists(resource))
        return QUrl(QStringLiteral("qrc:/assets/") + soundFile);

    return {};
}

void SoundService::play(const QString &soundFile)
{
    const QUrl url = resolveUrl(soundFile);
    if (!url.isValid() || url.isEmpty()) {
        // Honest failure: no such file or resource, so nothing plays.
        qWarning() << "[VDS-AUDIO] no playable resource for" << soundFile;
        return;
    }
    m_player->setSource(url);
    m_player->play();
    qInfo() << "[VDS-AUDIO] playing" << url.toString();
}

void SoundService::stop()
{
    m_player->stop();
}

// ----------------------------------------------------------------------------
// Now Playing: real long-form playback state
// ----------------------------------------------------------------------------
void SoundService::playMedia(const QString &filePath, const QString &title)
{
    const QUrl url = resolveUrl(filePath);
    if (!url.isValid() || url.isEmpty()) {
        // Honest failure - never fake a "now playing" state for a bad path.
        qWarning() << "[VDS-AUDIO] no playable media for" << filePath;
        stop();
        m_currentTitle.clear();
        m_currentSource.clear();
        emit mediaInfoChanged();
        return;
    }

    m_player->setSource(url);

    if (!title.isEmpty()) {
        m_currentTitle = title;
    } else {
        const QFileInfo fi(url.toLocalFile().isEmpty() ? filePath : url.toLocalFile());
        m_currentTitle = (fi.exists() && fi.fileName().isEmpty())
                             ? url.fileName() : fi.fileName();
    }
    m_currentSource = url.toString();
    emit mediaInfoChanged();
    emit durationChanged();

    m_player->play();
    qInfo() << "[VDS-AUDIO] media ->" << m_currentTitle;
}

void SoundService::togglePlayPause()
{
    if (m_player->source().isEmpty())
        return;
    if (m_player->playbackState() == QMediaPlayer::PlayingState)
        m_player->pause();
    else
        m_player->play();
}

void SoundService::pause()
{
    m_player->pause();
}

void SoundService::resume()
{
    m_player->play();
}

void SoundService::seek(qint64 ms)
{
    if (m_player->source().isEmpty())
        return;
    const qint64 dur = m_player->duration();
    m_player->setPosition(qBound<qint64>(0, ms, dur > 0 ? dur : ms));
}

void SoundService::setVolume(int level)
{
    const int clamped = qBound(0, level, 100);
    if (clamped == m_volume)
        return;
    m_volume = clamped;
    m_audio->setVolume(m_volume / 100.0);
    emit volumeChanged();
    qInfo() << "[VDS-AUDIO] volume ->" << m_volume << "%";
}

void SoundService::setMuted(bool muted)
{
    if (muted == m_muted)
        return;
    m_muted = muted;
    m_audio->setMuted(m_muted);
    emit mutedChanged();
    qInfo() << "[VDS-AUDIO]" << (m_muted ? "muted" : "unmuted");
}

bool SoundService::isPlaying() const
{
    return m_player->playbackState() == QMediaPlayer::PlayingState;
}
