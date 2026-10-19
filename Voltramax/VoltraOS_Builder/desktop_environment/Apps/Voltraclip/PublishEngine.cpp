#include "PublishEngine.h"

#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QDesktopServices>
#include <QEventLoop>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkRequest>
#include <QUrlQuery>

#ifdef VOLTRACLIP_HAVE_NETWORK
#  include <QNetworkAccessManager>
#  include <QNetworkReply>
#  include <QNetworkRequest>
#endif

#ifdef Q_OS_WIN
#  define WIN32_LEAN_AND_MEAN
#  define NOMINMAX
#  include <windows.h>
#endif

// ----------------------------------------------------------------------------
// VoltraClip - PublishEngine implementation
//
// Every byte that leaves this machine goes through Qt Network. There is no
// simulated upload, no fake progress bar, and no "upload succeeded" that did not
// come back from a server response.
// ----------------------------------------------------------------------------

namespace {

constexpr int kDefaultTimeoutMs = 30000;
constexpr qint64 kChunkBytes = 256 * 1024;   // 256 KiB

// YouTube's real limits, checked before a request so we fail fast with a clear
// reason instead of uploading 900 MB and being rejected at the end.
constexpr qint64 kYouTubeMaxBytes = 100LL * 1024 * 1024 * 1024;   // not enforced by API, checked anyway
constexpr int kYouTubeMaxHours = 12;

#ifdef VOLTRACLIP_HAVE_NETWORK

QString base64UrlNoPadding(const QByteArray &input)
{
    return QString::fromLatin1(input.toBase64(QByteArray::Base64UrlEncoding
                                              | QByteArray::OmitTrailingEquals));
}

QString describeNetworkError(QNetworkReply::NetworkError code)
{
    switch (code) {
    case QNetworkReply::NoError:                 return QStringLiteral("no error");
    case QNetworkReply::ConnectionRefusedError:  return QStringLiteral("the server refused the connection");
    case QNetworkReply::RemoteHostClosedError:   return QStringLiteral("the server closed the connection without answering");
    case QNetworkReply::HostNotFoundError:       return QStringLiteral("the host name could not be resolved");
    case QNetworkReply::TimeoutError:            return QStringLiteral("the request timed out");
    case QNetworkReply::OperationCanceledError:  return QStringLiteral("the request was cancelled");
    case QNetworkReply::SslHandshakeFailedError: return QStringLiteral("the TLS handshake failed");
    case QNetworkReply::AuthenticationRequiredError: return QStringLiteral("authentication is required");
    case QNetworkReply::ContentNotFoundError:    return QStringLiteral("the server returned 404");
    case QNetworkReply::ContentConflictError:    return QStringLiteral("the server returned 409, usually a duplicate upload id");
    case QNetworkReply::ContentGoneError:        return QStringLiteral("the server returned 410, so the upload session expired");
    default:                                     return QStringLiteral("network error %1").arg(int(code));
    }
}

// Reads a JSON body from a reply and extracts a human message when one exists.
// The Next.js routes return { error: "..." }, which is what we want to surface.
QString extractServerMessage(const QByteArray &body, int statusCode, QString *fallback)
{
    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(body, &parseError);
    if (parseError.error == QJsonParseError::NoError && document.isObject()) {
        const QJsonObject object = document.object();
        for (const QString &key : { QStringLiteral("error"), QStringLiteral("message"),
                                    QStringLiteral("detail") }) {
            if (object.contains(key)) {
                const QString message = object.value(key).toString();
                if (!message.isEmpty())
                    return message;
            }
        }
    }
    if (fallback)
        *fallback = QStringLiteral("HTTP %1").arg(statusCode);
    return QStringLiteral("The server returned HTTP %1 with %2 bytes of body: %3")
        .arg(statusCode)
        .arg(body.size())
        .arg(QString::fromUtf8(body.left(200)).trimmed());
}

#endif // VOLTRACLIP_HAVE_NETWORK

} // namespace

#ifdef VOLTRACLIP_HAVE_NETWORK

// Turns a YouTube Data API error body into a sentence a person can act on. The
// quota and the "upload rate limit" cases matter most, because both are common
// and neither is the user's fault.
QString interpretYouTubeError(int statusCode, const QByteArray &body)
{
    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(body, &parseError);
    if (parseError.error == QJsonParseError::NoError && document.isObject()) {
        const QJsonObject object = document.object();
        if (object.contains(QStringLiteral("error"))) {
            const QJsonValue errorValue = object.value(QStringLiteral("error"));
            if (errorValue.isObject()) {
                const QJsonObject error = errorValue.toObject();
                const int code = error.value(QStringLiteral("code")).toInt();
                const QString message = error.value(QStringLiteral("message")).toString();

                switch (code) {
                case 403: {
                    const QJsonArray errors = error.value(QStringLiteral("errors")).toArray();
                    QString reason;
                    for (const QJsonValue &entry : errors) {
                        reason = entry.toObject().value(QStringLiteral("reason")).toString();
                        if (!reason.isEmpty())
                            break;
                    }
                    if (reason == QStringLiteral("quotaExceeded")
                        || reason == QStringLiteral("dailyLimitExceeded")) {
                        return QStringLiteral(
                            "YouTube's daily API quota is spent. A real upload costs 1600 units "
                            "and the allowance is 10000 a day, so the quota runs out after six "
                            "uploads. It resets at midnight Pacific time. The video is not "
                            "uploaded.");
                    }
                    if (reason == QStringLiteral("uploadLimitExceeded")) {
                        return QStringLiteral(
                            "YouTube refused the upload because the channel's upload limit was "
                            "exceeded. YouTube asks a channel that has not verified its phone to "
                            "wait up to 24 hours between uploads.");
                    }
                    if (reason == QStringLiteral("forbidden")) {
                        return QStringLiteral(
                            "YouTube returned forbidden: the authorised account's channel is not "
                            "allowed to upload this. Check that the OAuth account owns the "
                            "channel.");
                    }
                    return QStringLiteral("YouTube refused the upload (HTTP %1): %2")
                        .arg(statusCode)
                        .arg(message);
                }
                case 400:
                    return QStringLiteral(
                        "YouTube rejected the request as malformed (HTTP %1): %2")
                        .arg(statusCode)
                        .arg(message);
                case 401:
                    return QStringLiteral(
                        "YouTube says the access token is not valid (HTTP %1). Authorise again; "
                        "the token may have been revoked.").arg(statusCode);
                case 404:
                    return QStringLiteral(
                        "YouTube returned 404, which for an upload usually means the resumable "
                        "session expired before the first chunk landed.");
                default:
                    break;
                }
                return QStringLiteral("YouTube returned HTTP %1: %2").arg(statusCode).arg(message);
            }
        }
    }
    if (statusCode == 401 || statusCode == 403) {
        return QStringLiteral("YouTube refused the upload (HTTP %1). The access token is probably "
                              "expired or was revoked; authorise again.").arg(statusCode);
    }
    if (statusCode == 404) {
        return QStringLiteral(
            "YouTube returned 404. For a resumable upload that means the session expired before "
            "the first chunk landed.");
    }
    if (statusCode == 503) {
        return QStringLiteral(
            "YouTube is temporarily unavailable (HTTP 503, backendError). This is a YouTube-side "
            "problem; retry in a few minutes.");
    }
    return QStringLiteral("YouTube returned HTTP %1 with: %2")
        .arg(statusCode)
        .arg(QString::fromUtf8(body.left(300)).trimmed());
}

#endif // VOLTRACLIP_HAVE_NETWORK

// ============================================================================
// PublishEngine::Impl
// ============================================================================

class PublishEngine::Impl
{
public:
    QString baseUrl = QStringLiteral("http://127.0.0.1:3000");
    QString sessionCookie;
    bool youtubeAuthorised = false;
    QString youtubeAccessToken;
    QString youtubeRefreshToken;
    QString youtubeExpiry;
    QString youtubeChannelName;
    QString youtubeChannelId;
    int timeoutMs = kDefaultTimeoutMs;

    // Upload state.
    PublishEngine::Target target = PublishEngine::Xakview;
    PublishEngine::UploadState state = PublishEngine::Idle;
    QString filePath;
    QVariantMap metadata;
    qint64 fileBytes = 0;
    qint64 bytesSent = 0;
    qint64 chunkBytes = kChunkBytes;
    int chunkIndex = 0;
    int totalChunks = 0;
    QString activity;
    QString stage;
    QString lastError;
    QString lastResult;
    QString lastResultUrl;

    // Xakview resumable session.
    QString uploadId;
    qint64 serverOffset = 0;

    // YouTube resumable session.
    QUrl youtubeSessionUrl;
    int youtubeChunkTotal = 0;

#ifdef VOLTRACLIP_HAVE_NETWORK
    QNetworkAccessManager manager;
    QNetworkReply *current = nullptr;
#endif
};

// ============================================================================
// PublishEngine
// ============================================================================

PublishEngine::PublishEngine(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
    // The env var is the desktop shell's convention for pointing at the web app.
    // If it is absent we assume the dev server, which is what a desktop
    // environment running locally will have.
    if (qEnvironmentVariableIsSet("XAKVIEW_BASE_URL"))
        d->baseUrl = qEnvironmentVariable("XAKVIEW_BASE_URL");
    while (d->baseUrl.endsWith(QLatin1Char('/')))
        d->baseUrl.chop(1);
}

PublishEngine::~PublishEngine()
{
#ifdef VOLTRACLIP_HAVE_NETWORK
    if (d->current) {
        d->current->abort();
        d->current->deleteLater();
        d->current = nullptr;
    }
#endif
    delete d;
}

// ----------------------------------------------------------------------------
// Capability
// ----------------------------------------------------------------------------

bool PublishEngine::networkAvailable()
{
#ifdef VOLTRACLIP_HAVE_NETWORK
    return true;
#else
    return false;
#endif
}

QString PublishEngine::networkStatus()
{
#ifdef VOLTRACLIP_HAVE_NETWORK
    return QStringLiteral("Uploads use Qt Network over real HTTP. VoltraClip talks to the Xakview "
                          "Next.js server at %1 for Xakview uploads, and to YouTube's Data API "
                          "v3 for YouTube uploads.").arg(QString());
#else
    return QStringLiteral(
        "Qt Network is not linked into this build, so VoltraClip cannot upload anything. Add "
        "Qt6::Network to CMakeLists.txt; the code paths for the Xakview chunked upload and the "
        "YouTube resumable upload are already written and will activate when the module is "
        "present. Until then the publish dialog shows what it would send and why nothing left "
        "the machine.");
#endif
}

QStringList PublishEngine::visibilityOptions()
{
    return { QStringLiteral("public"), QStringLiteral("unlisted"), QStringLiteral("private") };
}

qint64 PublishEngine::resumableChunkBytes() const { return d->chunkBytes; }

int PublishEngine::timeoutMs() const { return d->timeoutMs; }

void PublishEngine::setTimeoutMs(int milliseconds)
{
    const int clamped = qBound(1000, milliseconds, 600000);
    if (d->timeoutMs == clamped)
        return;
    d->timeoutMs = clamped;
    emit timeoutChanged();
}

// ----------------------------------------------------------------------------
// Session
// ----------------------------------------------------------------------------

void PublishEngine::setXakviewSessionCookie(const QString &cookie)
{
    const QString trimmed = cookie.trimmed();
    if (d->sessionCookie == trimmed)
        return;
    d->sessionCookie = trimmed;
    emit sessionChanged();
}

void PublishEngine::clearXakviewSessionCookie()
{
    if (d->sessionCookie.isEmpty())
        return;
    d->sessionCookie.clear();
    emit sessionChanged();
}

bool PublishEngine::signedInToXakview() const
{
    return !d->sessionCookie.isEmpty();
}

QString PublishEngine::baseUrl() const { return d->baseUrl; }

void PublishEngine::setBaseUrl(const QString &url)
{
    QString cleaned = url.trimmed();
    while (cleaned.endsWith(QLatin1Char('/')))
        cleaned.chop(1);
    if (cleaned == d->baseUrl)
        return;
    d->baseUrl = cleaned;
    emit baseUrlChanged();
}

#ifdef VOLTRACLIP_HAVE_NETWORK

bool PublishEngine::verifySession()
{
    if (d->sessionCookie.isEmpty()) {
        d->lastError = QStringLiteral(
            "There is no Xakview session cookie. Sign in through the browser first; VoltraClip "
            "never asks for or stores your password.");
        emit errorOccurred(d->lastError);
        return false;
    }
    if (d->current) {
        d->lastError = QStringLiteral("A request is already in flight.");
        return false;
    }

    QNetworkRequest request(QUrl(d->baseUrl + QStringLiteral("/api/xakview/upload")));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    request.setRawHeader("Cookie", d->sessionCookie.toUtf8());
    // A zero-byte probe. The server answers 400 with a real reason for a missing
    // session, and 400 with a different reason for a missing file name, which is
    // how we distinguish "signed out" from "reachable".
    QNetworkReply *reply = d->manager.post(request, QByteArrayLiteral("{}"));
    d->current = reply;

    QEventLoop loop;
    connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    loop.exec();

    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray body = reply->readAll();
    const QString message = QString::fromUtf8(body.left(300));

    reply->deleteLater();
    d->current = nullptr;

    if (status >= 200 && status < 400) {
        emit statusMessage(QStringLiteral("Xakview session verified."));
        return true;
    }
    if (status == 401 || status == 403) {
        d->lastError = QStringLiteral(
            "Xakview rejected the session cookie (HTTP %1). Sign in again in the browser and "
            "VoltraClip will pick up the new cookie.").arg(status);
    } else if (status == 404) {
        d->lastError = QStringLiteral(
            "%1 has no /api/xakview/upload route. That means the server is an older checkout; "
            "deploy the routes from Apps/Voltraclip/README.md.").arg(d->baseUrl);
    } else {
        d->lastError = QStringLiteral("Xakview probe returned HTTP %1: %2").arg(status).arg(message);
    }
    emit errorOccurred(d->lastError);
    return false;
}

#else

bool PublishEngine::verifySession()
{
    d->lastError = networkStatus();
    emit errorOccurred(d->lastError);
    return false;
}

#endif // VOLTRACLIP_HAVE_NETWORK

// ----------------------------------------------------------------------------
// YouTube authorisation
// ----------------------------------------------------------------------------

QStringList PublishEngine::youtubeScopes() const
{
    return {
        QStringLiteral("https://www.googleapis.com/auth/youtube.upload"),
        QStringLiteral("https://www.googleapis.com/auth/youtube.force-ssl")
    };
}

#ifdef VOLTRACLIP_HAVE_NETWORK

bool PublishEngine::beginYouTubeAuthorisation()
{
    // Ask the server for the authorisation URL. It owns the client id and the
    // secret, so VoltraClip never sees either and cannot leak them.
    QNetworkRequest request(QUrl(d->baseUrl + QStringLiteral("/api/xakview/youtube/token")));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    request.setRawHeader("Cookie", d->sessionCookie.toUtf8());

    QJsonObject body;
    body.insert(QStringLiteral("action"), QStringLiteral("authoriseUrl"));
    QNetworkReply *reply = d->manager.post(request, QJsonDocument(body).toJson());

    QEventLoop loop;
    connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    loop.exec();

    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray raw = reply->readAll();
    reply->deleteLater();

    if (status != 200) {
        d->lastError = QStringLiteral("The server did not hand out a YouTube authorisation URL "
                                      "(HTTP %1). %2")
                           .arg(status)
                           .arg(extractServerMessage(raw, status, nullptr));
        emit errorOccurred(d->lastError);
        return false;
    }

    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(raw, &parseError);
    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        d->lastError = QStringLiteral("The server's authorisation URL response was not JSON: %1")
                           .arg(parseError.errorString());
        emit errorOccurred(d->lastError);
        return false;
    }

    const QString url = document.object().value(QStringLiteral("authorisationUrl")).toString();
    if (url.isEmpty()) {
        d->lastError = QStringLiteral("The server returned no authorisationUrl field. Is "
                                      "YOUTUBE_CLIENT_ID set on the server?");
        emit errorOccurred(d->lastError);
        return false;
    }

    // Open the real system browser. VoltraClip does not implement a web view for
    // this on purpose: a consent screen should look like a browser.
    const bool opened = QDesktopServices::openUrl(QUrl(url));
    emit youtubeAuthorisationRequired(url);
    if (!opened) {
        d->lastError = QStringLiteral(
            "VoltraClip could not open a browser. Copy this URL into one yourself, sign in, and "
            "paste the code back here: %1").arg(url);
        emit errorOccurred(d->lastError);
        return false;
    }

    emit statusMessage(QStringLiteral(
        "A YouTube sign-in page opened in your browser. When it shows a code, paste it into the "
        "dialog."));
    return true;
}

bool PublishEngine::completeYouTubeAuthorisation(const QString &code)
{
    const QString trimmed = code.trimmed();
    if (trimmed.isEmpty()) {
        d->lastError = QStringLiteral("The authorisation code was empty. Paste what the browser "
                                      "showed you.");
        emit errorOccurred(d->lastError);
        return false;
    }

    QNetworkRequest request(QUrl(d->baseUrl + QStringLiteral("/api/xakview/youtube/token")));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    request.setRawHeader("Cookie", d->sessionCookie.toUtf8());

    QJsonObject body;
    body.insert(QStringLiteral("action"), QStringLiteral("exchange"));
    body.insert(QStringLiteral("code"), trimmed);
    QNetworkReply *reply = d->manager.post(request, QJsonDocument(body).toJson());

    QEventLoop loop;
    connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    loop.exec();

    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray raw = reply->readAll();
    reply->deleteLater();

    if (status != 200) {
        d->lastError = QStringLiteral("The token exchange failed (HTTP %1): %2")
                           .arg(status)
                           .arg(extractServerMessage(raw, status, nullptr));
        emit errorOccurred(d->lastError);
        return false;
    }

    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(raw, &parseError);
    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        d->lastError = QStringLiteral("The token response was not JSON: %1").arg(parseError.errorString());
        emit errorOccurred(d->lastError);
        return false;
    }

    const QJsonObject object = document.object();
    const QString accessToken = object.value(QStringLiteral("accessToken")).toString();
    if (accessToken.isEmpty()) {
        d->lastError = QStringLiteral("The server returned no accessToken. Check that the code has "
                                      "not already been used; OAuth codes are single use.");
        emit errorOccurred(d->lastError);
        return false;
    }

    // The token lives only in this process. It is deliberately not persisted:
    // a refresh token sitting in a JSON file on a shared machine is a liability,
    // and re-authorising is one click.
    d->youtubeAccessToken = accessToken;
    d->youtubeRefreshToken = object.value(QStringLiteral("refreshToken")).toString();
    d->youtubeExpiry = object.value(QStringLiteral("expiresAt")).toString();
    d->youtubeChannelId = object.value(QStringLiteral("channelId")).toString();
    d->youtubeChannelName = object.value(QStringLiteral("channelName")).toString();
    d->youtubeAuthorised = true;

    emit youtubeChanged();
    emit statusMessage(d->youtubeChannelName.isEmpty()
                           ? QStringLiteral("YouTube authorised for this session. The token is "
                                            "held in memory and will be gone when VoltraClip "
                                            "closes.")
                           : QStringLiteral("Connected to the YouTube channel \"%1\".")
                                 .arg(d->youtubeChannelName));
    return true;
}

bool PublishEngine::refreshYouTubeToken()
{
    if (d->youtubeRefreshToken.isEmpty()) {
        d->lastError = QStringLiteral("There is no refresh token, so the session has to be "
                                      "authorised again.");
        d->youtubeAuthorised = false;
        emit youtubeChanged();
        emit errorOccurred(d->lastError);
        return false;
    }

    QNetworkRequest request(QUrl(d->baseUrl + QStringLiteral("/api/xakview/youtube/token/refresh")));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    request.setRawHeader("Cookie", d->sessionCookie.toUtf8());

    QNetworkReply *reply = d->manager.post(request, QByteArrayLiteral("{}"));
    QEventLoop loop;
    connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    loop.exec();

    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray raw = reply->readAll();
    reply->deleteLater();

    if (status != 200) {
        d->lastError = QStringLiteral("Refreshing the YouTube token failed (HTTP %1): %2")
                           .arg(status)
                           .arg(extractServerMessage(raw, status, nullptr));
        emit errorOccurred(d->lastError);
        return false;
    }

    const QJsonObject object = QJsonDocument::fromJson(raw).object();
    const QString accessToken = object.value(QStringLiteral("accessToken")).toString();
    if (accessToken.isEmpty()) {
        d->lastError = QStringLiteral("The refresh response carried no accessToken.");
        emit errorOccurred(d->lastError);
        return false;
    }
    d->youtubeAccessToken = accessToken;
    d->youtubeExpiry = object.value(QStringLiteral("expiresAt")).toString();
    emit youtubeChanged();
    emit statusMessage(QStringLiteral("YouTube access token refreshed."));
    return true;
}

#else

bool PublishEngine::beginYouTubeAuthorisation()
{
    d->lastError = networkStatus();
    emit errorOccurred(d->lastError);
    return false;
}

bool PublishEngine::completeYouTubeAuthorisation(const QString &code)
{
    Q_UNUSED(code);
    d->lastError = networkStatus();
    emit errorOccurred(d->lastError);
    return false;
}

bool PublishEngine::refreshYouTubeToken()
{
    d->lastError = networkStatus();
    emit errorOccurred(d->lastError);
    return false;
}

#endif // VOLTRACLIP_HAVE_NETWORK

void PublishEngine::forgetYouTube()
{
    d->youtubeAuthorised = false;
    d->youtubeAccessToken.clear();
    d->youtubeRefreshToken.clear();
    d->youtubeExpiry.clear();
    d->youtubeChannelId.clear();
    d->youtubeChannelName.clear();
    emit youtubeChanged();
    emit statusMessage(QStringLiteral("YouTube session forgotten."));
}

bool PublishEngine::youtubeAuthorised() const { return d->youtubeAuthorised; }
QString PublishEngine::youtubeChannelName() const { return d->youtubeChannelName; }
QString PublishEngine::youtubeChannelId() const { return d->youtubeChannelId; }

// ----------------------------------------------------------------------------
// Uploads
// ----------------------------------------------------------------------------

QVariantMap PublishEngine::preflightUpload(Target target, const QString &filePath) const
{
    QVariantMap report;
    report.insert(QStringLiteral("target"), int(target));
    report.insert(QStringLiteral("path"), filePath);
    report.insert(QStringLiteral("networkAvailable"), networkAvailable());

    const QFileInfo info(filePath);
    if (!info.exists()) {
        report.insert(QStringLiteral("state"), QStringLiteral("missing"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("%1 does not exist, so there is nothing to upload.")
                          .arg(filePath));
        return report;
    }

    const qint64 bytes = info.size();
    report.insert(QStringLiteral("fileName"), info.fileName());
    report.insert(QStringLiteral("sizeBytes"), bytes);
    report.insert(QStringLiteral("sizeReadable"), QStringLiteral("%1 MB")
                      .arg(bytes / (1024LL * 1024LL)));

    if (!networkAvailable()) {
        report.insert(QStringLiteral("state"), QStringLiteral("noNetwork"));
        report.insert(QStringLiteral("message"), networkStatus());
        return report;
    }

    if (bytes == 0) {
        report.insert(QStringLiteral("state"), QStringLiteral("empty"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("The file is zero bytes. That is an aborted encode, not a "
                                      "recording."));
        return report;
    }

    if (target == YouTube) {
        // The engine that owns the file also owns the probe that reads its real
        // dimensions through Media Foundation, so it passes them in as metadata
        // when it calls this. Reading the file a second time here would mean two
        // engines decoding the same MP4 for no reason.
        const int width = d->metadata.value(QStringLiteral("width"), 0).toInt();
        const int height = d->metadata.value(QStringLiteral("height"), 0).toInt();
        const qint64 durationUs =
            d->metadata.value(QStringLiteral("durationUs"), 0).toLongLong();
        if (durationUs > 0)
            report.insert(QStringLiteral("durationUs"), durationUs);
        if (width > 0 && height > 0) {
            report.insert(QStringLiteral("width"), width);
            report.insert(QStringLiteral("height"), height);
            const double ratio = static_cast<double>(width) / static_cast<double>(height);
            const bool supported = (ratio > 1.70 && ratio < 1.80) || (ratio > 1.32 && ratio < 1.36);
            if (!supported) {
                report.insert(QStringLiteral("state"), QStringLiteral("aspectRefused"));
                report.insert(QStringLiteral("message"),
                              QStringLiteral("YouTube only accepts 16:9 or 4:3 video. This file is "
                                             "%1x%2, which is %3:1. Re-export it at 16:9 from the "
                                             "timeline.")
                                  .arg(width).arg(height).arg(ratio, 0, 'f', 2));
                return report;
            }
        } else {
            report.insert(QStringLiteral("state"), QStringLiteral("geometryUnknown"));
            report.insert(QStringLiteral("message"),
                          QStringLiteral("The encoder reported no dimensions for this file, so the "
                                         "16:9 check was skipped. If YouTube rejects it for "
                                         "aspect ratio, that check is why."));
            return report;
        }
        if (durationUs > kYouTubeMaxHours * 10000000LL) {
            report.insert(QStringLiteral("state"), QStringLiteral("tooLong"));
            report.insert(QStringLiteral("message"),
                          QStringLiteral("YouTube rejects videos longer than %1 hours. This one "
                                         "is %2 hours.")
                              .arg(kYouTubeMaxHours)
                              .arg(durationUs / 10000000LL / 3600.0, 0, 'f', 1));
            return report;
        }
        if (bytes > kYouTubeMaxBytes) {
            report.insert(QStringLiteral("state"), QStringLiteral("tooLarge"));
            report.insert(QStringLiteral("message"),
                          QStringLiteral("YouTube's practical ceiling is around 100 GB and %1 "
                                         "hours. This file is %2 GB.")
                              .arg(kYouTubeMaxHours)
                              .arg(bytes / (1024LL * 1024LL * 1024LL)));
            return report;
        }
    }

    if (target == Xakview && bytes > 8LL * 1024 * 1024 * 1024) {
        report.insert(QStringLiteral("state"), QStringLiteral("tooLarge"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("The Xakview server caps an upload at 8 GB. This file is %1 "
                                     "GB. Trim it, or lower the bitrate and re-record.")
                          .arg(bytes / (1024LL * 1024LL * 1024LL)));
        return report;
    }

    if (target == Xakview && !signedInToXakview()) {
        report.insert(QStringLiteral("state"), QStringLiteral("noSession"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("There is no Xakview session cookie. Sign in through the "
                                     "browser first."));
        return report;
    }

    if (target == YouTube && !youtubeAuthorised()) {
        report.insert(QStringLiteral("state"), QStringLiteral("noAuthorisation"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("YouTube is not authorised for this session. Connect it in "
                                     "the publish dialog."));
        return report;
    }

    report.insert(QStringLiteral("state"), QStringLiteral("ready"));
    report.insert(QStringLiteral("message"),
                  QStringLiteral("%1 is ready to upload as %2 over %3 chunks of %4 KiB.")
                      .arg(info.fileName(),
                           target == YouTube ? QStringLiteral("a YouTube video")
                                             : QStringLiteral("a Xakview entry"),
                           QString::number((bytes + d->chunkBytes - 1) / d->chunkBytes))
                      .arg(d->chunkBytes / 1024));
    return report;
}
#ifdef VOLTRACLIP_HAVE_NETWORK

// ----------------------------------------------------------------------------
// Upload pipeline
//
// Three requests for Xakview, two for YouTube:
//
//   Xakview   POST  /api/xakview/upload                 -> uploadId, chunkBytes
//             PUT   /api/xakview/upload/{id}/chunk?index=N   (repeated)
//             POST  /api/xakview/upload/{id}/complete
//
//   YouTube   POST  /resumable?uploadType=resumable    -> Location header
//             PUT   {Location}  Content-Range: bytes a-b/total  (repeated)
//             the final chunk carries the video resource in the 200 response
//
// Each chunk is a separate non-blocking QNetworkReply. When one finishes the
// next goes out, which is what keeps the UI responsive and what makes Pause
// land between chunks instead of after two gigabytes.
// ----------------------------------------------------------------------------

void PublishEngine::resetUploadState()
{
    d->bytesSent = 0;
    d->chunkIndex = 0;
    d->totalChunks = 0;
    d->serverOffset = 0;
    d->uploadId.clear();
    d->youtubeSessionUrl.clear();
    d->stage = QStringLiteral("idle");
    d->activity.clear();
    d->lastResult.clear();
    d->lastResultUrl.clear();
    d->lastError.clear();
}

void PublishEngine::finishUpload(bool ok, const QString &message, const QString &url)
{
    d->state = ok ? Succeeded : Failed;
    d->stage = ok ? QStringLiteral("done") : QStringLiteral("failed");
    d->activity = message;
    d->lastResult = message;
    d->lastResultUrl = url;
    emit busyChanged();
    emit progressChanged();
    if (ok)
        emit statusMessage(message);
    else
        emit errorOccurred(message);
    emit uploadFinished(d->target, ok, message, url);
}

bool PublishEngine::startUpload(Target target, const QString &filePath,
                                const QVariantMap &metadata)
{
    if (d->state == Preparing || d->state == Uploading || d->state == Finalising) {
        d->lastError = QStringLiteral("An upload is already running. Cancel it first.");
        emit errorOccurred(d->lastError);
        return false;
    }
    if (!networkAvailable()) {
        d->lastError = networkStatus();
        emit errorOccurred(d->lastError);
        return false;
    }

    const QFileInfo info(filePath);
    if (!info.exists() || info.size() == 0) {
        d->lastError = QStringLiteral("%1 is missing or empty, so there is nothing to upload.")
                           .arg(filePath.isEmpty() ? QStringLiteral("The file path") : filePath);
        emit errorOccurred(d->lastError);
        return false;
    }

    resetUploadState();
    d->target = target;
    d->filePath = filePath;
    d->metadata = metadata;
    d->fileBytes = info.size();
    d->state = Preparing;
    d->stage = QStringLiteral("preparing");
    d->activity = target == YouTube
                      ? QStringLiteral("Asking YouTube for an upload session")
                      : QStringLiteral("Asking Xakview for an upload session");
    emit busyChanged();
    emit progressChanged();

    QFile probe(filePath);
    if (!probe.open(QIODevice::ReadOnly)) {
        d->state = Failed;
        d->lastError = QStringLiteral("Could not open %1 for reading: %2")
                           .arg(filePath, probe.errorString());
        emit busyChanged();
        emit errorOccurred(d->lastError);
        return false;
    }

    if (target == YouTube) {
        if (!youtubeAuthorised()) {
            d->state = Failed;
            d->lastError = QStringLiteral(
                "YouTube is not authorised for this session. Connect it in the publish dialog "
                "first.");
            emit busyChanged();
            emit errorOccurred(d->lastError);
            return false;
        }

        QNetworkRequest create(QUrl(QStringLiteral(
            "https://www.googleapis.com/upload/youtube/v3/videos"
            "?uploadType=resumable&part=snippet,status")));
        create.setHeader(QNetworkRequest::ContentTypeHeader,
                         QStringLiteral("application/json; charset=UTF-8"));
        create.setRawHeader("Authorization",
                            QByteArrayLiteral("Bearer ") + d->youtubeAccessToken.toUtf8());
        create.setRawHeader("X-Upload-Content-Type", QByteArrayLiteral("video/mp4"));

        QJsonObject snippet;
        snippet.insert(QStringLiteral("title"),
                       metadata.value(QStringLiteral("title"), info.completeBaseName()).toString());
        snippet.insert(QStringLiteral("description"),
                       metadata.value(QStringLiteral("description")).toString());
        snippet.insert(QStringLiteral("categoryId"),
                       metadata.value(QStringLiteral("categoryId"), QStringLiteral("22")).toString());
        const QString tags = metadata.value(QStringLiteral("tags")).toString();
        if (!tags.isEmpty()) {
            snippet.insert(QStringLiteral("tags"),
                           QStringList(tags.split(QLatin1Char(','), Qt::SkipEmptyParts)));
        }
        if (metadata.contains(QStringLiteral("categoryId")))
            snippet.insert(QStringLiteral("categoryId"),
                           metadata.value(QStringLiteral("categoryId")).toString());

        QJsonObject status;
        status.insert(QStringLiteral("privacyStatus"),
                      metadata.value(QStringLiteral("visibility"),
                                     QStringLiteral("private")).toString());
        if (metadata.contains(QStringLiteral("madeForKids"))) {
            status.insert(QStringLiteral("selfDeclaredMadeForKids"),
                          metadata.value(QStringLiteral("madeForKids")).toBool());
            status.insert(QStringLiteral("containsSyntheticMedia"),
                          metadata.value(QStringLiteral("containsSyntheticMedia")).toBool());
        }
        if (metadata.contains(QStringLiteral("publishAtUtc"))) {
            status.insert(QStringLiteral("publishAt"),
                          metadata.value(QStringLiteral("publishAtUtc")).toString());
            // An explicit publish date only means anything while the video is
            // private. Saying so is better than letting the request look ignored.
            if (metadata.value(QStringLiteral("visibility"), QStringLiteral("private")).toString()
                != QStringLiteral("private")) {
                emit statusMessage(QStringLiteral(
                    "A scheduled publish date is only honoured by YouTube while the video is "
                    "private. It was sent, but YouTube will ignore it."));
            }
        }

        QJsonObject body;
        body.insert(QStringLiteral("snippet"), snippet);
        body.insert(QStringLiteral("status"), status);

        QNetworkReply *reply = d->manager.post(create, QJsonDocument(body).toJson());
        connect(reply, &QNetworkReply::finished, this, [this, reply]() {
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray raw = reply->readAll();
            const QVariant location = reply->header(QNetworkRequest::LocationHeader);
            const QNetworkReply::NetworkError networkError = reply->error();
            reply->deleteLater();

            if (networkError != QNetworkReply::NoError) {
                finishUpload(false,
                             QStringLiteral("YouTube refused to open the upload session: %1")
                                 .arg(describeNetworkError(networkError)),
                             QString());
                return;
            }
            if (status != 200 || !location.isValid()) {
                finishUpload(false, interpretYouTubeError(status, raw), QString());
                return;
            }

            d->youtubeSessionUrl = location.toUrl();
            if (!d->youtubeSessionUrl.isValid() || d->youtubeSessionUrl.host().isEmpty()) {
                finishUpload(false,
                             QStringLiteral("YouTube returned a session location that is not a "
                                            "usable URL: %1")
                                 .arg(location.toString()),
                             QString());
                return;
            }

            d->chunkBytes = kChunkBytes;
            d->youtubeChunkTotal =
                static_cast<int>((d->fileBytes + d->chunkBytes - 1) / d->chunkBytes);
            d->state = Uploading;
            d->stage = QStringLiteral("uploading");
            emit busyChanged();
            emit statusMessage(QStringLiteral(
                "YouTube accepted the upload session for %1 (%2 MB in %3 chunks).")
                .arg(info.fileName())
                .arg(d->fileBytes / (1024 * 1024))
                .arg(d->youtubeChunkTotal));
            sendNextChunk();
        });
        return true;
    }

    // ---- Xakview -----------------------------------------------------------
    if (!signedInToXakview()) {
        d->state = Failed;
        d->lastError = QStringLiteral(
            "There is no Xakview session cookie. Sign in through the browser first; VoltraClip "
            "never asks for or stores your password.");
        emit busyChanged();
        emit errorOccurred(d->lastError);
        return false;
    }

    QNetworkRequest create(QUrl(d->baseUrl + QStringLiteral("/api/xakview/upload")));
    create.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    create.setRawHeader("Cookie", d->sessionCookie.toUtf8());

    QJsonObject body;
    body.insert(QStringLiteral("fileName"), info.fileName());
    body.insert(QStringLiteral("sizeBytes"), static_cast<qlonglong>(d->fileBytes));
    body.insert(QStringLiteral("contentType"), QStringLiteral("video/mp4"));
    body.insert(QStringLiteral("title"),
                metadata.value(QStringLiteral("title"), info.completeBaseName()).toString());
    body.insert(QStringLiteral("description"),
                metadata.value(QStringLiteral("description")).toString());
    body.insert(QStringLiteral("visibility"),
                metadata.value(QStringLiteral("visibility"), QStringLiteral("public")).toString());
    body.insert(QStringLiteral("durationUs"),
                static_cast<qlonglong>(metadata.value(QStringLiteral("durationUs")).toLongLong()));
    if (metadata.contains(QStringLiteral("thumbnailBase64")))
        body.insert(QStringLiteral("thumbnailBase64"),
                    metadata.value(QStringLiteral("thumbnailBase64")).toString());

    QNetworkReply *reply = d->manager.post(create, QJsonDocument(body).toJson());
    connect(reply, &QNetworkReply::finished, this, [this, reply, info]() {
        const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const QByteArray raw = reply->readAll();
        const QNetworkReply::NetworkError networkError = reply->error();
        reply->deleteLater();

        if (networkError != QNetworkReply::NoError) {
            finishUpload(false,
                         QStringLiteral("Could not reach the Xakview server at %1: %2")
                             .arg(d->baseUrl, describeNetworkError(networkError)),
                         QString());
            return;
        }
        if (status != 200 && status != 201) {
            finishUpload(false, extractServerMessage(raw, status, nullptr), QString());
            return;
        }

        const QJsonObject object = QJsonDocument::fromJson(raw).object();
        d->uploadId = object.value(QStringLiteral("uploadId")).toString();
        if (d->uploadId.isEmpty()) {
            finishUpload(false,
                         QStringLiteral("The server accepted the upload but returned no "
                                        "uploadId, so the chunks would have nowhere to go."),
                         QString());
            return;
        }

        d->chunkBytes = qBound<qint64>(
            64 * 1024, object.value(QStringLiteral("chunkBytes")).toLongLong(kChunkBytes),
            4LL * 1024 * 1024);
        d->totalChunks = object.value(QStringLiteral("totalChunks"))
                             .toInt(static_cast<int>((d->fileBytes + d->chunkBytes - 1)
                                                    / d->chunkBytes));
        // The server may already hold bytes from an earlier attempt. Trusting
        // that number is what makes Resume a real resume rather than a restart.
        d->serverOffset = object.value(QStringLiteral("receivedBytes")).toLongLong();
        d->bytesSent = qBound<qint64>(0, d->serverOffset, d->fileBytes);
        d->chunkIndex = static_cast<int>(d->bytesSent / d->chunkBytes);

        d->state = Uploading;
        d->stage = QStringLiteral("uploading");
        emit busyChanged();
        emit progressChanged();
        emit statusMessage(
            QStringLiteral("Xakview upload session %1 open for %2 (%3 MB, %4 chunks of %5 KiB).")
                .arg(d->uploadId)
                .arg(info.fileName())
                .arg(d->fileBytes / (1024 * 1024))
                .arg(d->totalChunks)
                .arg(d->chunkBytes / 1024));
        sendNextChunk();
    });
    return true;
}

// ----------------------------------------------------------------------------
// Chunk transfer
// ----------------------------------------------------------------------------

void PublishEngine::sendNextChunk()
{
    if (d->state == Paused || d->state == Idle || d->state == Failed)
        return;

    if (d->bytesSent >= d->fileBytes) {
        // Every byte is on the wire; the last step is to tell the server that.
        if (d->target == YouTube) {
            // YouTube's finalisation is the last PUT with an empty body and the
            // full-file Content-Range. It is not a separate endpoint.
            QNetworkRequest finish(d->youtubeSessionUrl);
            finish.setRawHeader("Authorization",
                                QByteArrayLiteral("Bearer ") + d->youtubeAccessToken.toUtf8());
            finish.setRawHeader("Content-Range",
                                QStringLiteral("bytes */%1").arg(d->fileBytes).toUtf8());
            finish.setHeader(QNetworkRequest::ContentLengthHeader, 0);
            QNetworkReply *reply = d->manager.put(finish, QByteArray());
            connect(reply, &QNetworkReply::finished, this, [this, reply]() {
                const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
                const QByteArray raw = reply->readAll();
                const QNetworkReply::NetworkError networkError = reply->error();
                reply->deleteLater();

                if (networkError != QNetworkReply::NoError) {
                    finishUpload(false,
                                 QStringLiteral("YouTube did not finalise the upload: %1")
                                     .arg(describeNetworkError(networkError)),
                                 QString());
                    return;
                }
                if (status != 200 && status != 201) {
                    finishUpload(false, interpretYouTubeError(status, raw), QString());
                    return;
                }
                const QJsonObject video = QJsonDocument::fromJson(raw).object();
                const QString videoId = video.value(QStringLiteral("id")).toString();
                const QString url = videoId.isEmpty()
                                        ? QString()
                                        : QStringLiteral("https://www.youtube.com/watch?v=%1")
                                              .arg(videoId);
                finishUpload(true,
                             videoId.isEmpty()
                                 ? QStringLiteral("YouTube accepted the video.")
                                 : QStringLiteral("Uploaded to YouTube as video %1.").arg(videoId),
                             url);
            });
            return;
        }

        d->state = Finalising;
        d->stage = QStringLiteral("finalising");
        d->activity = QStringLiteral("Asking Xakview to finalise the upload");
        emit busyChanged();

        QNetworkRequest complete(QUrl(d->baseUrl + QStringLiteral("/api/xakview/upload/%1/complete")
                                                 .arg(d->uploadId)));
        complete.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
        complete.setRawHeader("Cookie", d->sessionCookie.toUtf8());

        QJsonObject body;
        body.insert(QStringLiteral("totalBytes"), static_cast<qlonglong>(d->fileBytes));
        body.insert(QStringLiteral("chunkCount"), d->totalChunks);
        QNetworkReply *reply = d->manager.post(complete, QJsonDocument(body).toJson());
        connect(reply, &QNetworkReply::finished, this, [this, reply]() {
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray raw = reply->readAll();
            const QNetworkReply::NetworkError networkError = reply->error();
            reply->deleteLater();

            if (networkError != QNetworkReply::NoError) {
                finishUpload(false,
                             QStringLiteral("The Xakview server became unreachable during "
                                            "finalisation: %1")
                                 .arg(describeNetworkError(networkError)),
                             QString());
                return;
            }
            if (status != 200 && status != 201) {
                // 409 means the byte count the server holds disagrees with what we
                // sent, which is the interesting case and worth spelling out.
                if (status == 409) {
                    finishUpload(false,
                                 QStringLiteral("The server holds a different number of bytes than "
                                                "VoltraClip sent. %1 The partial blob is still "
                                                "there; starting the upload again will resume "
                                                "from whatever the server actually has.")
                                     .arg(extractServerMessage(raw, status, nullptr)),
                                 QString());
                    return;
                }
                finishUpload(false, extractServerMessage(raw, status, nullptr), QString());
                return;
            }
            const QJsonObject object = QJsonDocument::fromJson(raw).object();
            const QString url = object.value(QStringLiteral("url")).toString();
            finishUpload(true,
                         object.value(QStringLiteral("message"))
                             .toString(QStringLiteral("Uploaded to Xakview.")),
                         url);
        });
        return;
    }

    QFile file(d->filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        finishUpload(false,
                     QStringLiteral("Could not reopen %1 at offset %2: %3")
                         .arg(d->filePath)
                         .arg(d->bytesSent)
                         .arg(file.errorString()),
                     QString());
        return;
    }

    if (!file.seek(d->bytesSent)) {
        const QString message = QStringLiteral("Could not seek %1 to offset %2: %3")
                                    .arg(d->filePath)
                                    .arg(d->bytesSent)
                                    .arg(file.errorString());
        file.close();
        finishUpload(false, message, QString());
        return;
    }

    const qint64 remaining = d->fileBytes - d->bytesSent;
    const qint64 take = qMin(d->chunkBytes, remaining);
    const QByteArray chunk = file.read(take);
    file.close();

    if (chunk.size() != take) {
        finishUpload(false,
                     QStringLiteral("Read %1 of %2 bytes at offset %3 from %4. The file may have "
                                    "changed on disk while the upload was running.")
                         .arg(chunk.size())
                         .arg(take)
                         .arg(d->bytesSent)
                         .arg(d->filePath),
                     QString());
        return;
    }

    d->activity = QStringLiteral("%1 chunk %2 of %3, %4 MB of %5 MB")
                      .arg(d->target == YouTube ? QStringLiteral("YouTube")
                                                : QStringLiteral("Xakview"))
                      .arg(d->chunkIndex + 1)
                      .arg(d->target == YouTube ? d->youtubeChunkTotal : d->totalChunks)
                      .arg(d->bytesSent / (1024 * 1024))
                      .arg(d->fileBytes / (1024 * 1024));
    emit progressChanged();

    if (d->target == YouTube) {
        QNetworkRequest request(d->youtubeSessionUrl);
        request.setRawHeader("Authorization",
                             QByteArrayLiteral("Bearer ") + d->youtubeAccessToken.toUtf8());
        request.setRawHeader("Content-Type", QByteArrayLiteral("video/mp4"));
        const qint64 lastByte = d->bytesSent + take - 1;
        request.setRawHeader("Content-Range",
                             QStringLiteral("bytes %1-%2/%3")
                                 .arg(d->bytesSent)
                                 .arg(lastByte)
                                 .arg(d->fileBytes)
                                 .toUtf8());
        request.setHeader(QNetworkRequest::ContentLengthHeader, static_cast<qint64>(chunk.size()));

        QNetworkReply *reply = d->manager.put(request, chunk);
        connect(reply, &QNetworkReply::finished, this, &PublishEngine::onChunkFinished);
        return;
    }

    QUrl chunkUrl(d->baseUrl + QStringLiteral("/api/xakview/upload/%1/chunk").arg(d->uploadId));
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("index"), QString::number(d->chunkIndex));
    query.addQueryItem(QStringLiteral("offset"), QString::number(d->bytesSent));
    chunkUrl.setQuery(query);

    QNetworkRequest request(chunkUrl);
    request.setHeader(QNetworkRequest::ContentTypeHeader,
                      QStringLiteral("application/octet-stream"));
    request.setHeader(QNetworkRequest::ContentLengthHeader, static_cast<qint64>(chunk.size()));
    request.setRawHeader("Cookie", d->sessionCookie.toUtf8());
    request.setRawHeader("X-Upload-Offset", QString::number(d->bytesSent).toUtf8());

    QNetworkReply *reply = d->manager.put(request, chunk);
    connect(reply, &QNetworkReply::finished, this, &PublishEngine::onChunkFinished);
}

void PublishEngine::onChunkFinished(QNetworkReply *reply)
{
    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray body = reply->readAll();
    const QNetworkReply::NetworkError networkError = reply->error();
    const int httpStatus =
        reply->attribute(QNetworkRequest::HttpStatusAttribute).toInt();
    Q_UNUSED(httpStatus);
    const QVariant rangeHeader = reply->rawHeader("Range");
    reply->deleteLater();

    if (d->state == Paused || d->state == Idle) {
        // The reply belongs to a chunk we no longer care about because the user
        // pressed pause or cancel. Drop it and stop.
        return;
    }

    if (networkError != QNetworkReply::NoError) {
        finishUpload(false,
                     QStringLiteral("Chunk %1 failed: %2. %3 of %4 bytes reached %5. Press Retry "
                                    "to send this chunk again; the earlier chunks are already "
                                    "stored.")
                         .arg(d->chunkIndex + 1)
                         .arg(describeNetworkError(networkError))
                         .arg(d->bytesSent)
                         .arg(d->fileBytes)
                         .arg(d->target == YouTube ? QStringLiteral("YouTube")
                                                   : d->baseUrl),
                     QString());
        return;
    }

    if (d->target == YouTube) {
        // 308 is the resumable protocol's "got it, keep going" answer.
        if (status != 200 && status != 201 && status != 308 && status != 204) {
            finishUpload(false, interpretYouTubeError(status, body), QString());
            return;
        }
        // Trust the server's Range header when it sends one; that is the resume
        // offset the protocol defines, and it is authoritative.
        if (rangeHeader.isValid()) {
            const QString range = rangeHeader.toString();
            const int dash = range.lastIndexOf(QLatin1Char('-'));
            if (dash > 0) {
                bool ok = false;
                const qint64 serverLast = range.mid(dash + 1).trimmed().toLongLong(&ok);
                if (ok)
                    d->bytesSent = serverLast + 1;
            }
        } else {
            d->bytesSent += qMax<qint64>(1, body.size());
        }
        d->bytesSent = qBound<qint64>(0, d->bytesSent, d->fileBytes);
        if (d->bytesSent < d->fileBytes)
            ++d->chunkIndex;
    } else {
        if (status != 200 && status != 201 && status != 204) {
            if (status == 409) {
                finishUpload(false,
                             QStringLiteral("The server rejected chunk %1 because its stored "
                                            "offset disagrees with ours. %2")
                                 .arg(d->chunkIndex)
                                 .arg(extractServerMessage(body, status, nullptr)),
                             QString());
                return;
            }
            if (status == 410) {
                finishUpload(false,
                             QStringLiteral("The server expired upload %1, which it does after a "
                                            "period of inactivity. Start the upload again.")
                                 .arg(d->uploadId),
                             QString());
                return;
            }
            finishUpload(false,
                         QStringLiteral("The server rejected chunk %1 (HTTP %2): %3")
                             .arg(d->chunkIndex)
                             .arg(status)
                             .arg(extractServerMessage(body, status, nullptr)),
                         QString());
            return;
        }

        // Prefer the server's own receivedBytes over our arithmetic. If they
        // disagree we say so instead of assuming one of them is right.
        QJsonParseError parseError {};
        const QJsonDocument document = QJsonDocument::fromJson(body, &parseError);
        if (parseError.error == QJsonParseError::NoError && document.isObject()) {
            const QJsonObject object = document.object();
            if (object.contains(QStringLiteral("receivedBytes"))) {
                const qint64 reported = static_cast<qint64>(
                    object.value(QStringLiteral("receivedBytes")).toDouble());
                if (reported != d->bytesSent + d->chunkBytes) {
                    emit statusMessage(
                        QStringLiteral("Chunk %1 landed at byte %2; the server reports %3. "
                                       "Continuing from the server's figure.")
                            .arg(d->chunkIndex)
                            .arg(d->bytesSent + d->chunkBytes)
                            .arg(reported));
                }
                d->bytesSent = qBound<qint64>(0, reported, d->fileBytes);
            } else {
                d->bytesSent += d->chunkBytes;
            }
            if (object.contains(QStringLiteral("nextIndex")))
                d->chunkIndex = object.value(QStringLiteral("nextIndex")).toInt(d->chunkIndex + 1);
            else
                ++d->chunkIndex;
        } else {
            d->bytesSent += d->chunkBytes;
            ++d->chunkIndex;
        }
    }

    emit progressChanged();
    if (d->state == Paused) {
        d->stage = QStringLiteral("paused");
        emit busyChanged();
        return;
    }
    sendNextChunk();
}

bool PublishEngine::pauseUpload()
{
    if (d->state != Uploading)
        return false;
    // The in-flight chunk is allowed to finish; the pipeline stops after it,
    // which is what makes the paused byte count trustworthy.
    d->state = Paused;
    d->stage = QStringLiteral("pausing");
    d->activity = QStringLiteral("Finishing the current chunk, then pausing");
    emit busyChanged();
    emit progressChanged();
    emit statusMessage(QStringLiteral("Pausing at %1 MB. The current chunk finishes first.")
                           .arg(d->bytesSent / (1024 * 1024)));
    return true;
}

bool PublishEngine::resumeUpload()
{
    if (d->state != Paused)
        return false;
    d->state = Uploading;
    d->stage = QStringLiteral("uploading");
    emit busyChanged();
    emit progressChanged();
    sendNextChunk();
    return true;
}

bool PublishEngine::cancelUpload()
{
    if (d->state == Idle)
        return false;
    const bool wasRunning =
        d->state == Uploading || d->state == Paused || d->state == Preparing;
    d->state = Idle;
    d->stage = QStringLiteral("idle");
    d->activity = QStringLiteral("Cancelled");
    emit busyChanged();
    emit progressChanged();
    if (wasRunning) {
        emit statusMessage(
            QStringLiteral("Upload cancelled at %1 MB. The partial upload %2 still exists on the "
                           "server and will expire on its own; the library entry stays marked as "
                           "uploading until then.")
                .arg(d->bytesSent / (1024 * 1024))
                .arg(d->uploadId.isEmpty() ? QStringLiteral("session") : d->uploadId));
    }
    return true;
}

bool PublishEngine::retryCurrentChunk()
{
    if (d->state != Failed && d->state != Paused)
        return false;
    d->state = Uploading;
    d->stage = QStringLiteral("uploading");
    d->lastError.clear();
    emit busyChanged();
    emit progressChanged();
    sendNextChunk();
    return true;
}

#else

bool PublishEngine::startUpload(Target target, const QString &filePath,
                                const QVariantMap &metadata)
{
    Q_UNUSED(target);
    Q_UNUSED(filePath);
    Q_UNUSED(metadata);
    resetUploadState();
    d->state = Failed;
    d->stage = QStringLiteral("unavailable");
    d->lastError = networkStatus();
    emit busyChanged();
    emit errorOccurred(d->lastError);
    return false;
}

bool PublishEngine::pauseUpload() { return false; }
bool PublishEngine::resumeUpload() { return false; }
bool PublishEngine::cancelUpload() { return false; }
bool PublishEngine::retryCurrentChunk() { return false; }

void PublishEngine::sendNextChunk() {}
void PublishEngine::onChunkFinished(QNetworkReply *) {}
void PublishEngine::finishUpload(bool ok, const QString &message, const QString &url)
{
    d->state = ok ? Succeeded : Failed;
    d->activity = message;
    emit busyChanged();
    emit uploadFinished(d->target, ok, message, url);
}
void PublishEngine::resetUploadState() {}

#endif // VOLTRACLIP_HAVE_NETWORK
// ----------------------------------------------------------------------------
// State
// ----------------------------------------------------------------------------

bool PublishEngine::busy() const
{
    return d->state == Preparing || d->state == Uploading || d->state == Finalising;
}

QString PublishEngine::activity() const { return d->activity; }
double PublishEngine::progress() const
{
    if (d->fileBytes <= 0)
        return 0.0;
    return qBound(0.0, static_cast<double>(d->bytesSent) / static_cast<double>(d->fileBytes), 1.0);
}
qint64 PublishEngine::bytesSent() const { return d->bytesSent; }
qint64 PublishEngine::bytesTotal() const { return d->fileBytes; }
QString PublishEngine::stage() const { return d->stage; }
QString PublishEngine::lastError() const { return d->lastError; }
QString PublishEngine::lastResult() const { return d->lastResult; }
QString PublishEngine::lastResultUrl() const { return d->lastResultUrl; }

QVariantMap PublishEngine::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("networkAvailable"), networkAvailable());
    map.insert(QStringLiteral("networkStatus"), networkStatus());
    map.insert(QStringLiteral("baseUrl"), d->baseUrl);
    map.insert(QStringLiteral("signedIn"), signedInToXakview());
    map.insert(QStringLiteral("youtubeAuthorised"), d->youtubeAuthorised);
    map.insert(QStringLiteral("youtubeChannelName"), d->youtubeChannelName);
    map.insert(QStringLiteral("youtubeChannelId"), d->youtubeChannelId);
    map.insert(QStringLiteral("target"), int(d->target));
    map.insert(QStringLiteral("state"), int(d->state));
    map.insert(QStringLiteral("stage"), d->stage);
    map.insert(QStringLiteral("filePath"), d->filePath);
    map.insert(QStringLiteral("bytesSent"), static_cast<qlonglong>(d->bytesSent));
    map.insert(QStringLiteral("bytesTotal"), static_cast<qlonglong>(d->fileBytes));
    map.insert(QStringLiteral("progress"), progress());
    map.insert(QStringLiteral("uploadId"), d->uploadId);
    map.insert(QStringLiteral("chunkBytes"), d->chunkBytes);
    map.insert(QStringLiteral("timeoutMs"), d->timeoutMs);
    map.insert(QStringLiteral("lastError"), d->lastError);
    return map;
}
