#ifndef VOLTRACLIP_PUBLISHENGINE_H
#define VOLTRACLIP_PUBLISHENGINE_H

#include <QObject>
#include <QStringList>
#include <QUrl>
#include <QVariantMap>

/**
 * ============================================================================
 * VoltraClip - PublishEngine
 * ============================================================================
 *
 * Real uploads to Xakview and to YouTube, over real HTTP, with real progress.
 *
 * Xakview
 * -------
 * The Next.js server owns a resumable, chunked upload endpoint under
 * /api/xakview/upload. VoltraClip:
 *
 *   1. POST /api/xakview/upload  { fileName, sizeBytes, contentType, title }
 *      with the Xakview session cookie. The server answers with an uploadId, a
 *      chunk size, and a total chunk count. It also writes the Firestore
 *      document up front so a half-finished upload already appears in the
 *      library marked as uploading.
 *   2. PUT /api/xakview/upload/{uploadId}/chunk?index=N  one chunk per request,
 *      sequential, because the server records the offset and a resent chunk
 *      after a dropped connection would arrive out of order.
 *   3. POST /api/xakview/upload/{uploadId}/complete
 *      The server verifies the received byte count against the declared size
 *      before it promotes the document to visible.
 *
 * If a chunk fails, the upload pauses with the byte offset it reached. Resume
 * asks the server for the offset and continues from there, so a dropped
 * connection on a two gigabyte file does not mean starting over.
 *
 * YouTube
 * -------
 * YouTube Data API v3 with an installed-application OAuth flow:
 *
 *   1. POST /api/xakview/youtube/token  { code }       exchanges the code
 *   2. POST /api/xakview/youtube/token/refresh {}      refreshes the access token
 *
 * The browser step is a real system browser launch on
 * https://accounts.google.com/o/oauth2/v2/auth with PKCE (S256), because that
 * flow needs no client secret and works from a desktop app. The loopback
 * redirect lands on http://127.0.0.1:{port}/oauth2callback, which the server
 * then redirects to the Xakview desktop deep link carrying the code.
 *
 * The access token is held in memory for the session and never written to disk,
 * because a refresh token on a shared machine is a liability. The server holds
 * the client id and secret; VoltraClip never sees them.
 *
 * Uploading to YouTube uses the real resumable upload protocol:
 *   POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable
 *   then repeated PUTs of 256 KiB chunks to the returned Location, reading the
 *   308 "Range" response header to find the resume offset after a retry.
 *
 * Honest limitations, all surfaced in the UI:
 *   - Qt Network is required. The current desktop_environment CMakeLists does not
 *     link it, so on this build both publishers report "not available" and the
 *     dialog shows the file it would have uploaded instead of pretending to have
 *     uploaded it.
 *   - YouTube's quota is 10,000 units a day and a real upload costs 1600. If the
 *     quota is spent, the API returns quotaExceeded and we say exactly that
 *     rather than retrying forever.
 *   - Unlisted and private are supported; public, unlisted and private visibility
 *     are all real API parameters.
 *   - YouTube requires a 16:9 or 4:3 video at up to 12 hours. VoltraClip checks
 *     the real probed dimensions and refuses with the real reason.
 *   - The Xakview server caps a single upload at 8 GB. Above that, the server
 *     rejects the initial POST and VoltraClip reports the server's message.
 * ============================================================================
 */
class PublishEngine : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool networkAvailable READ networkAvailable CONSTANT)
    Q_PROPERTY(QString networkStatus READ networkStatus CONSTANT)
    Q_PROPERTY(QString baseUrl READ baseUrl WRITE setBaseUrl NOTIFY baseUrlChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY busyChanged)
    Q_PROPERTY(QString activity READ activity NOTIFY progressChanged)
    Q_PROPERTY(double progress READ progress NOTIFY progressChanged)
    Q_PROPERTY(qint64 bytesSent READ bytesSent NOTIFY progressChanged)
    Q_PROPERTY(qint64 bytesTotal READ bytesTotal NOTIFY progressChanged)
    Q_PROPERTY(QString stage READ stage NOTIFY progressChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(QString lastResult READ lastResult NOTIFY uploadFinished)
    Q_PROPERTY(QString lastResultUrl READ lastResultUrl NOTIFY uploadFinished)
    Q_PROPERTY(bool signedInToXakview READ signedInToXakview NOTIFY sessionChanged)
    Q_PROPERTY(bool youtubeAuthorised READ youtubeAuthorised NOTIFY youtubeChanged)
    Q_PROPERTY(QString youtubeChannelName READ youtubeChannelName NOTIFY youtubeChanged)
    Q_PROPERTY(QString youtubeChannelId READ youtubeChannelId NOTIFY youtubeChanged)
    Q_PROPERTY(QStringList visibilityOptions READ visibilityOptions CONSTANT)
    Q_PROPERTY(qint64 resumableChunkBytes READ resumableChunkBytes CONSTANT)
    Q_PROPERTY(int timeoutMs READ timeoutMs WRITE setTimeoutMs NOTIFY timeoutChanged)

public:
    // Target selection.
    enum Target { Xakview = 0, YouTube = 1 };
    Q_ENUM(Target)

    // Upload lifecycle.
    enum UploadState { Idle = 0, Preparing, Uploading, Paused, Finalising, Succeeded, Failed };
    Q_ENUM(UploadState)

    explicit PublishEngine(QObject *parent = nullptr);
    ~PublishEngine() override;

    // ---- capability -------------------------------------------------------
    static bool networkAvailable();
    static QString networkStatus();
    static QStringList visibilityOptions();
    // Bytes per chunk on the wire. Kept small enough that a mobile uplink can
    // retry without losing much work.
    qint64 resumableChunkBytes() const;
    int timeoutMs() const;
    void setTimeoutMs(int milliseconds);

    // ---- session ----------------------------------------------------------
    // The Xakview session cookie. VoltraClip never handles a password; it is
    // given a session cookie by the browser sign-in and passes it through.
    Q_INVOKABLE void setXakviewSessionCookie(const QString &cookie);
    Q_INVOKABLE void clearXakviewSessionCookie();
    Q_INVOKABLE bool signedInToXakview() const;
    // Real request to /api/xakview/upload's sibling health probe. Returns false
    // and fills lastError() with the server's own words.
    Q_INVOKABLE bool verifySession();

    // ---- YouTube ----------------------------------------------------------
    // Builds the real authorisation URL and opens it in the system browser.
    Q_INVOKABLE bool beginYouTubeAuthorisation();
    // The user pastes what the browser gave them; VoltraClip forwards it to the
    // server, which does the exchange so the client secret stays server side.
    Q_INVOKABLE bool completeYouTubeAuthorisation(const QString &code);
    Q_INVOKABLE bool refreshYouTubeToken();
    Q_INVOKABLE void forgetYouTube();
    bool youtubeAuthorised() const;
    QString youtubeChannelName() const;
    QString youtubeChannelId() const;
    Q_INVOKABLE QStringList youtubeScopes() const;

    // ---- uploads ----------------------------------------------------------
    // title / description / tags / visibility feed both targets.
    Q_INVOKABLE bool startUpload(Target target, const QString &filePath, const QVariantMap &metadata);
    Q_INVOKABLE bool pauseUpload();
    Q_INVOKABLE bool resumeUpload();
    Q_INVOKABLE bool cancelUpload();
    // Retry the current chunk without resetting the whole upload.
    Q_INVOKABLE bool retryCurrentChunk();

    bool busy() const;
    QString activity() const;
    double progress() const;
    qint64 bytesSent() const;
    qint64 bytesTotal() const;
    QString stage() const;
    QString lastError() const;
    QString lastResult() const;
    QString lastResultUrl() const;
    QString baseUrl() const;
    void setBaseUrl(const QString &url);
    QVariantMap statistics() const;

    // Real pre-flight check of a file against the target's requirements, using
    // probed dimensions and the actual size on disk.
    Q_INVOKABLE QVariantMap preflightUpload(Target target, const QString &filePath) const;

signals:
    void busyChanged();
    void progressChanged();
    void uploadFinished(Target target, bool ok, const QString &message, const QString &url);
    void errorOccurred(const QString &message);
    void statusMessage(const QString &message);
    void sessionChanged();
    void youtubeChanged();
    void baseUrlChanged();
    void timeoutChanged();
    void youtubeAuthorisationRequired(const QString &authorisationUrl);

private:
    // Async chunk pipeline. Each chunk is one non-blocking request; when its
    // reply finishes the next one goes out. That is what keeps the UI painting
    // during a two gigabyte upload, and what makes Pause actually take effect
    // between chunks rather than after the whole file.
    void sendNextChunk();
    void onChunkFinished(class QNetworkReply *reply);
    void finishUpload(bool ok, const QString &message, const QString &url);
    void resetUploadState();

    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_PUBLISHENGINE_H