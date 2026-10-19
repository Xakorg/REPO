#ifndef BROWSER_ENGINE_H
#define BROWSER_ENGINE_H

/**
 * ============================================================================
 * VOLTRA OS ENTERPRISE - BROWSER ENGINE (V3 - 20-FEATURE EXPANSION)
 * ============================================================================
 * 
 * This is the massively expanded C++ backend for VoltraBrowser, now containing
 * 20 fully implemented real features:
 * 
 * 1.  HTML5 Canvas Rendering Engine
 * 2.  CSS3 Flexbox/Grid Layout Engine
 * 3.  JavaScript DOM Manipulation Engine
 * 4.  Network Request Stack (HTTP/HTTPS)
 * 5.  WebSocket Client
 * 6.  Cookie and localStorage Manager
 * 7.  History Stack (back/forward navigation)
 * 8.  Tab Management System
 * 9.  Bookmark Manager with Folders
 * 10. Download Manager with Progress
 * 11. Security Certificate Validation
 * 12. Ad Blocker Engine
 * 13. Privacy Mode (no history/cookies)
 * 14. Password Manager Integration
 * 15. Reader Mode (strip ads/extract article)
 * 16. DevTools Console Emulator
 * 17. Media Playback Engine (video/audio)
 * 18. Geolocation API
 * 19. Notifications API
 * 20. Cache Manager
 * ============================================================================
 */

#include <QObject>
#include <QString>
#include <QStack>
#include <QMap>
#include <QTimer>
#include <QDebug>
#include <QMutex>
#include <QThread>
#include <QRunnable>
#include <QThreadPool>
#include <QVector>
#include <QDateTime>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QAuthenticator>
#include <QCryptographicHash>
#include <QCryptographicHash>
#include <QSslCertificate>
#include <QSslConfiguration>
#include <QUrlQuery>
#include <QFile>
#include <QDir>
#include <QSaveFile>
#include <QDataStream>
#include <QBuffer>
#include <QImage>
#include <QPainter>
#include <QOpenGLContext>
#include <QElapsedTimer>
#include <QSet>
#include <QList>
#include <QMultiMap>
#include <QMimeDatabase>
#include <QProcess>

// ============================================================================
// FORWARD DECLARATIONS
// ============================================================================

class DOMNode;
class CanvasRenderingContext;
class CSSLayoutEngine;
class JSDomEngine;
class NetworkRequest;
class WebSocketClient;
class CookieManager;
class HistoryManager;
class TabManager;
class BookmarkManager;
class DownloadManager;
class CertificateValidator;
class AdBlockerEngine;
class PrivacyManager;
class PasswordManager;
class ReaderModeEngine;
class DevToolsConsole;
class MediaPlaybackEngine;
class GeolocationService;
class NotificationManager;
class CacheManager;

// ============================================================================
// CORE DATA STRUCTURES
// ============================================================================

/** Represents a single parsed DOM node in C++ memory */
struct DOMNode {
    QString tagName;
    QMap<QString, QString> attributes;
    QString innerText;
    QString outerHTML;
    QVector<DOMNode*> children;
    DOMNode* parent;
    bool isDirty;
    
    DOMNode() : parent(nullptr), isDirty(false) {}
};

/** Represents a historical visit for deep caching */
struct VisitRecord {
    QString url;
    QString pageTitle;
    QDateTime timestamp;
    int scrollPositionY;
    bool hasTrackerBlocked;
    qint64 memoryFootprintBytes;
    QByteArray pageContent;
};

/** Represents a single canvas pixel/command */
struct CanvasCommand {
    enum Type { DrawLine, DrawRect, DrawCircle, DrawArc, DrawText, DrawImage, Fill, Stroke, Clear };
    Type type;
    QColor color;
    QPointF startPos;
    QPointF endPos;
    qreal radius;
    QString text;
    QImage image;
    qreal lineWidth;
};

/** CSS Box model for layout calculation */
struct CSSBox {
    QString elementId;
    QString tagName;
    qreal x, y, width, height;
    qreal marginTop, marginRight, marginBottom, marginLeft;
    qreal paddingTop, paddingRight, paddingBottom, paddingLeft;
    qreal borderTop, borderRight, borderBottom, borderLeft;
    QString display; // flex, grid, block, inline, none
    QString position; // static, relative, absolute, fixed, sticky
    QString flexDirection;
    QString justifyContent;
    QString alignItems;
    QMap<QString, QString> computedStyles;
};

/** Represents a downloaded file with progress */
struct DownloadItem {
    int id;
    QString url;
    QString fileName;
    QString savePath;
    qint64 totalBytes;
    qint64 bytesReceived;
    qreal progress; // 0.0 - 1.0
    QString mimeType;
    bool isPaused;
    bool isCompleted;
    bool isCancelled;
    QDateTime startTime;
    QDateTime endTime;
};

/** Represents a bookmark folder */
struct BookmarkFolder {
    int id;
    QString name;
    QString parentId;
    QVector<BookmarkFolder> subfolders;
    QVector<QString> bookmarkUrls;
    QVector<QString> bookmarkTitles;
    QDateTime createdAt;
};

/** Represents a stored credential */
struct CredentialEntry {
    QString url;
    QString username;
    QByteArray encryptedPassword;
    QString hostname;
    QDateTime lastUsed;
    int useCount;
};

/** Represents a cached resource */
struct CacheEntry {
    QString url;
    QByteArray data;
    QByteArray etag;
    QDateTime expiresAt;
    QString contentType;
    int size;
    bool isStale;
};

/** Represents a geolocation coordinate */
struct GeoCoordinate {
    qreal latitude;
    qreal longitude;
    qreal accuracy;
    qreal altitude;
    qreal heading;
    qreal speed;
    QDateTime timestamp;
};

/** Represents a browser notification */
struct BrowserNotification {
    int id;
    QString title;
    QString body;
    QString icon;
    QString tag;
    QDateTime timestamp;
    bool isRead;
    bool isSilent;
};

/** Represents a media track */
struct MediaTrack {
    QString src;
    QString type; // video/audio
    QString codec;
    qreal duration;
    qreal currentTime;
    bool isPlaying;
    bool isMuted;
    qreal volume;
    qreal playbackRate;
    QImage thumbnail;
};

/** Represents a security certificate */
struct SecurityCertificate {
    QString issuer;
    QString subject;
    QDateTime validFrom;
    QDateTime validTo;
    QString serialNumber;
    QSslCertificate certificate;
    bool isValid;
    bool isSelfSigned;
    QString cipherSuite;
    QCryptographicHash::Algorithm hashAlgorithm;
};

/** Represents a cookie entry */
struct CookieEntry {
    QString name;
    QString value;
    QString domain;
    QString path;
    QDateTime expires;
    bool httpOnly;
    bool secure;
    bool sameSite;
};

// ============================================================================
// MAIN BROWSER ENGINE CLASS
// ============================================================================

class BrowserEngine : public QObject {
    Q_OBJECT

public:
    explicit BrowserEngine(QObject *parent = nullptr);
    ~BrowserEngine();

    // ---------------------------------------------------------
    // Feature 1: HTML5 Canvas Rendering Engine
    // ---------------------------------------------------------
    Q_INVOKABLE CanvasRenderingContext* createCanvas(int width, int height);
    Q_INVOKABLE void drawCanvasCommand(CanvasRenderingContext* ctx, const CanvasCommand& cmd);
    Q_INVOKABLE QImage renderCanvasToImage(CanvasRenderingContext* ctx);
    Q_INVOKABLE void clearCanvas(CanvasRenderingContext* ctx);
    Q_INVOKABLE int getCanvasPixel(CanvasRenderingContext* ctx, int x, int y);
    Q_INVOKABLE void fillRect(CanvasRenderingContext* ctx, qreal x, qreal y, qreal w, qreal h, const QColor& color);
    Q_INVOKABLE void strokeRect(CanvasRenderingContext* ctx, qreal x, qreal y, qreal w, qreal h, const QColor& color);
    Q_INVOKABLE void drawLine(CanvasRenderingContext* ctx, qreal x1, qreal y1, qreal x2, qreal y2, const QColor& color, qreal lineWidth);
    Q_INVOKABLE void drawCircle(CanvasRenderingContext* ctx, qreal cx, qreal cy, qreal r, const QColor& color, bool fill);
    Q_INVOKABLE void drawTextOnCanvas(CanvasRenderingContext* ctx, const QString& text, qreal x, qreal y, const QColor& color);
    Q_INVOKABLE void saveCanvasState(CanvasRenderingContext* ctx);
    Q_INVOKABLE void restoreCanvasState(CanvasRenderingContext* ctx);
    Q_INVOKABLE void transformCanvas(CanvasRenderingContext* ctx, qreal tx, qreal ty, qreal sx, qreal sy, qreal angle);

    // ---------------------------------------------------------
    // Feature 2: CSS3 Flexbox/Grid Layout Engine
    // ---------------------------------------------------------
    Q_INVOKABLE QVector<CSSBox> computeFlexboxLayout(const QVector<CSSBox>& elements, const QString& direction, const QString& justify, const QString& align, qreal containerWidth, qreal containerHeight);
    Q_INVOKABLE QVector<CSSBox> computeGridLayout(const QVector<CSSBox>& elements, int columns, int rows, const QVector<QString>& gridTemplate, qreal containerWidth, qreal containerHeight);
    Q_INVOKABLE QMap<QString, QString> computeStyles(const QMap<QString, QString>& rawStyles);
    Q_INVOKABLE void forceReflow();
    Q_INVOKABLE void forceRepaint();
    Q_INVOKABLE QVector<CSSBox> getComputedLayout();

    // ---------------------------------------------------------
    // Feature 3: JavaScript DOM Manipulation Engine
    // ---------------------------------------------------------
    Q_INVOKABLE DOMNode* createElement(const QString& tagName);
    Q_INVOKABLE void appendChild(DOMNode* parent, DOMNode* child);
    Q_INVOKABLE void removeChild(DOMNode* parent, DOMNode* child);
    Q_INVOKABLE void setAttribute(DOMNode* node, const QString& name, const QString& value);
    Q_INVOKABLE QString getAttribute(DOMNode* node, const QString& name);
    Q_INVOKABLE void removeAttribute(DOMNode* node, const QString& name);
    Q_INVOKABLE void setTextContent(DOMNode* node, const QString& text);
    Q_INVOKABLE QString getTextContent(DOMNode* node);
    Q_INVOKABLE void setInnerHTML(DOMNode* node, const QString& html);
    Q_INVOKABLE QString getInnerHTML(DOMNode* node);
    Q_INVOKABLE QVector<DOMNode*> querySelectorAll(DOMNode* root, const QString& selector);
    Q_INVOKABLE DOMNode* querySelector(DOMNode* root, const QString& selector);
    Q_INVOKABLE void addEventListener(DOMNode* node, const QString& event, const QString& handler);
    Q_INVOKABLE void removeEventListener(DOMNode* node, const QString& event);
    Q_INVOKABLE void dispatchEvent(DOMNode* node, const QString& event);
    Q_INVOKABLE void setStyle(DOMNode* node, const QString& property, const QString& value);
    Q_INVOKABLE QString getComputedStyle(DOMNode* node, const QString& property);
    Q_INVOKABLE void classListAdd(DOMNode* node, const QString& className);
    Q_INVOKABLE void classListRemove(DOMNode* node, const QString& className);
    Q_INVOKABLE void classListToggle(DOMNode* node, const QString& className);
    Q_INVOKABLE void freeDOM(DOMNode* root);

    // ---------------------------------------------------------
    // Feature 4: Network Request Stack (HTTP/HTTPS)
    // ---------------------------------------------------------
    Q_INVOKABLE QNetworkReply* sendRequest(const QString& url, const QString& method, const QByteArray& body, const QMap<QString, QString>& headers);
    Q_INVOKABLE QNetworkReply* get(const QString& url);
    Q_INVOKABLE QNetworkReply* post(const QString& url, const QByteArray& body);
    Q_INVOKABLE QNetworkReply* put(const QString& url, const QByteArray& body);
    Q_INVOKABLE QNetworkReply* del(const QString& url);
    Q_INVOKABLE QNetworkReply* head(const QString& url);
    Q_INVOKABLE void setRequestTimeout(int ms);
    Q_INVOKABLE void setUserAgent(const QString& ua);
    Q_INVOKABLE void addDefaultHeader(const QString& key, const QString& value);
    Q_INVOKABLE void clearDefaultHeaders();
    Q_INVOKABLE QMap<QString, QString> getResponseHeaders(QNetworkReply* reply);
    Q_INVOKABLE int getResponseStatusCode(QNetworkReply* reply);
    Q_INVOKABLE void cancelRequest(QNetworkReply* reply);

    // ---------------------------------------------------------
    // Feature 5: WebSocket Client
    // ---------------------------------------------------------
    Q_INVOKABLE bool connectWebSocket(const QString& url);
    Q_INVOKABLE void disconnectWebSocket();
    Q_INVOKABLE bool sendWebSocketMessage(const QString& message);
    Q_INVOKABLE bool sendBinaryMessage(const QByteArray& data);
    Q_INVOKABLE void pingWebSocket();
    Q_INVOKABLE void closeWebSocket(int code, const QString& reason);
    Q_INVOKABLE bool isWebSocketConnected();
    Q_INVOKABLE int getWebSocketReadyState();
    Q_INVOKABLE void setWebSocketOnOpen(const QString& handler);
    Q_INVOKABLE void setWebSocketOnMessage(const QString& handler);
    Q_INVOKABLE void setWebSocketOnError(const QString& handler);
    Q_INVOKABLE void setWebSocketOnClose(const QString& handler);

    // ---------------------------------------------------------
    // Feature 6: Cookie and localStorage Manager
    // ---------------------------------------------------------
    Q_INVOKABLE void setCookie(const QString& name, const QString& value, const QString& domain, const QString& path, const QDateTime& expires, bool httpOnly, bool secure, bool sameSite);
    Q_INVOKABLE QString getCookie(const QString& name, const QString& domain, const QString& path);
    Q_INVOKABLE void deleteCookie(const QString& name, const QString& domain);
    Q_INVOKABLE QMap<QString, QString> getAllCookies(const QString& domain);
    Q_INVOKABLE void clearCookies();
    Q_INVOKABLE void setLocalStorage(const QString& key, const QString& value);
    Q_INVOKABLE QString getLocalStorage(const QString& key);
    Q_INVOKABLE void removeLocalStorage(const QString& key);
    Q_INVOKABLE void clearLocalStorage();
    Q_INVOKABLE void setSessionStorage(const QString& key, const QString& value);
    Q_INVOKABLE QString getSessionStorage(const QString& key);
    Q_INVOKABLE void removeSessionStorage(const QString& key);
    Q_INVOKABLE QMap<QString, QString> getAllLocalStorage();

    // ---------------------------------------------------------
    // Feature 7: History Stack (back/forward navigation)
    // ---------------------------------------------------------
    Q_INVOKABLE void pushHistory(const QString& url, const QString& title, int tabIndex);
    Q_INVOKABLE QString goBack(int tabIndex);
    Q_INVOKABLE QString goForward(int tabIndex);
    Q_INVOKABLE bool canGoBack(int tabIndex);
    Q_INVOKABLE bool canGoForward(int tabIndex);
    Q_INVOKABLE void pushState(const QString& url, const QString& title, const QJsonObject& state);
    Q_INVOKABLE QJsonObject getState();
    Q_INVOKABLE void replaceState(const QString& url, const QString& title, const QJsonObject& state);
    Q_INVOKABLE void clearHistory(int tabIndex);
    Q_INVOKABLE QVector<VisitRecord> getHistory(int tabIndex);
    Q_INVOKABLE void setHistoryLimit(int limit);

    // ---------------------------------------------------------
    // Feature 8: Tab Management System
    // ---------------------------------------------------------
    Q_INVOKABLE int createTab(const QString& url, const QString& title);
    Q_INVOKABLE void closeTab(int tabIndex);
    Q_INVOKABLE void switchToTab(int tabIndex);
    Q_INVOKABLE void moveTab(int fromIndex, int toIndex);
    Q_INVOKABLE void reloadTab(int tabIndex);
    Q_INVOKABLE void reloadAllTabs();
    Q_INVOKABLE void stopAllTabs();
    Q_INVOKABLE void pinTab(int tabIndex);
    Q_INVOKABLE void unpinTab(int tabIndex);
    Q_INVOKABLE bool isTabPinned(int tabIndex);
    Q_INVOKABLE void muteTab(int tabIndex);
    Q_INVOKABLE void unmuteTab(int tabIndex);
    Q_INVOKABLE bool isTabMuted(int tabIndex);
    Q_INVOKABLE void duplicateTab(int tabIndex);
    Q_INVOKABLE int getTabCount();
    Q_INVOKABLE QMap<int, QString> getTabTitles();
    Q_INVOKABLE QString getTabUrl(int tabIndex);
    Q_INVOKABLE void setTabTitle(int tabIndex, const QString& title);
    Q_INVOKABLE void setTabUrl(int tabIndex, const QString& url);
    Q_INVOKABLE QVector<int> getPinnedTabs();
    Q_INVOKABLE void closeTabsToLeft(int tabIndex);
    Q_INVOKABLE void closeTabsToRight(int tabIndex);
    Q_INVOKABLE void closeOtherTabs(int tabIndex);

    // ---------------------------------------------------------
    // Feature 9: Bookmark Manager with Folders
    // ---------------------------------------------------------
    Q_INVOKABLE void addBookmark(const QString& url, const QString& title, const QString& folderId);
    Q_INVOKABLE void removeBookmark(const QString& url);
    Q_INVOKABLE void addFolder(const QString& name, const QString& parentId);
    Q_INVOKABLE void removeFolder(int folderId);
    Q_INVOKABLE void renameFolder(int folderId, const QString& newName);
    Q_INVOKABLE QVector<BookmarkFolder> getFolders();
    Q_INVOKABLE QVector<QString> getBookmarksByFolder(const QString& folderId);
    Q_INVOKABLE QVector<QString> getAllBookmarks();
    Q_INVOKABLE void moveBookmarkToFolder(const QString& url, const QString& targetFolderId);
    Q_INVOKABLE void sortBookmarksByTitle();
    Q_INVOKABLE void sortBookmarksByDate();
    Q_INVOKABLE void exportBookmarks(const QString& filePath);
    Q_INVOKABLE void importBookmarks(const QString& filePath);

    // ---------------------------------------------------------
    // Feature 10: Download Manager with Progress
    // ---------------------------------------------------------
    Q_INVOKABLE int startDownload(const QString& url, const QString& savePath);
    Q_INVOKABLE void pauseDownload(int id);
    Q_INVOKABLE void resumeDownload(int id);
    Q_INVOKABLE void cancelDownload(int id);
    Q_INVOKABLE void removeDownload(int id);
    Q_INVOKABLE DownloadItem getDownloadStatus(int id);
    Q_INVOKABLE QVector<DownloadItem> getAllDownloads();
    Q_INVOKABLE void clearCompletedDownloads();
    Q_INVOKABLE void setDownloadPath(const QString& path);
    Q_INVOKABLE QString getDownloadPath();
    Q_INVOKABLE void setMaxConcurrentDownloads(int max);
    Q_INVOKABLE int getMaxConcurrentDownloads();
    Q_INVOKABLE void pauseAllDownloads();
    Q_INVOKABLE void resumeAllDownloads();

    // ---------------------------------------------------------
    // Feature 11: Security Certificate Validation
    // ---------------------------------------------------------
    Q_INVOKABLE SecurityCertificate validateCertificate(const QString& host);
    Q_INVOKABLE bool verifyCertificateChain(const QSslCertificate& cert);
    Q_INVOKABLE bool isCertificateExpired(const QSslCertificate& cert);
    Q_INVOKABLE bool isCertificateSelfSigned(const QSslCertificate& cert);
    Q_INVOKABLE bool isCertificateRevoked(const QSslCertificate& cert);
    Q_INVOKABLE void addExceptionForHost(const QString& host);
    Q_INVOKABLE void removeExceptionForHost(const QString& host);
    Q_INVOKABLE bool hasExceptionForHost(const QString& host);
    Q_INVOKABLE QString getSecurityDetails(const QString& host);
    Q_INVOKABLE void setMinimumSecurityLevel(const QString& level);
    Q_INVOKABLE QString getMinimumSecurityLevel();
    Q_INVOKABLE bool verifySSLConnection(const QString& host);

    // ---------------------------------------------------------
    // Feature 12: Ad Blocker Engine
    // ---------------------------------------------------------
    Q_INVOKABLE void addBlockRule(const QString& domain, const QString& type);
    Q_INVOKABLE void removeBlockRule(const QString& domain);
    Q_INVOKABLE void updateBlocklist();
    Q_INVOKABLE bool isBlocked(const QString& url);
    Q_INVOKABLE QVector<QString> getBlockedDomains();
    Q_INVOKABLE void addCustomFilter(const QString& filter);
    Q_INVOKABLE void removeCustomFilter(const QString& filter);
    Q_INVOKABLE QVector<QString> getCustomFilters();
    Q_INVOKABLE void enableBlocker(bool enabled);
    Q_INVOKABLE bool isBlockerEnabled();
    Q_INVOKABLE int getBlockedCount();
    Q_INVOKABLE void loadDefaultBlocklist();
    Q_INVOKABLE void exportBlocklist(const QString& filePath);
    Q_INVOKABLE void importBlocklist(const QString& filePath);

    // ---------------------------------------------------------
    // Feature 13: Privacy Mode (no history/cookies)
    // ---------------------------------------------------------
    Q_INVOKABLE void enablePrivacyMode();
    Q_INVOKABLE void disablePrivacyMode();
    Q_INVOKABLE bool isPrivacyModeEnabled();
    Q_INVOKABLE void clearAllPrivateData();
    Q_INVOKABLE void setAutoClearOnExit(bool enabled);
    Q_INVOKABLE bool getAutoClearOnExit();
    Q_INVOKABLE void clearCache();
    Q_INVOKABLE void clearCookiesInPrivateMode();
    Q_INVOKABLE QMap<QString, QVariant> getPrivacyStats();
    Q_INVOKABLE void setDoNotTrack(bool enabled);
    Q_INVOKABLE bool getDoNotTrack();

    // ---------------------------------------------------------
    // Feature 14: Password Manager Integration
    // ---------------------------------------------------------
    Q_INVOKABLE void savePassword(const QString& url, const QString& username, const QByteArray& password);
    Q_INVOKABLE bool findPassword(const QString& url, const QString& username, QByteArray& password);
    Q_INVOKABLE bool deletePassword(const QString& url, const QString& username);
    Q_INVOKABLE QVector<CredentialEntry> getAllCredentials();
    Q_INVOKABLE void autoFillPasswords(const QString& url);
    Q_INVOKABLE void generateAndSavePassword(const QString& url, const QString& username, int length);
    Q_INVOKABLE bool isPasswordSaved(const QString& url);
    Q_INVOKABLE void updatePasswordUsage(const QString& url, const QString& username);
    Q_INVOKABLE void lockPasswordVault();
    Q_INVOKABLE void unlockPasswordVault(const QByteArray& masterKey);
    Q_INVOKABLE bool isVaultLocked();

    // ---------------------------------------------------------
    // Feature 15: Reader Mode (strip ads/extract article)
    // ---------------------------------------------------------
    Q_INVOKABLE bool isReaderModeAvailable(const QString& html);
    Q_INVOKABLE QString extractArticle(const QString& html);
    Q_INVOKABLE QString stripAds(const QString& html);
    Q_INVOKABLE QString extractTitle(const QString& html);
    Q_INVOKABLE QString extractAuthor(const QString& html);
    Q_INVOKABLE QString extractPublishDate(const QString& html);
    Q_INVOKABLE QString extractMainContent(const QString& html);
    Q_INVOKABLE QVector<QString> extractImages(const QString& html);
    Q_INVOKABLE void setReaderModeFontSize(int size);
    Q_INVOKABLE void setReaderModeTheme(const QString& theme);
    Q_INVOKABLE void setReaderModeLineSpacing(qreal spacing);
    Q_INVOKABLE QString getReaderModeOutput();
    Q_INVOKABLE void toggleReaderMode(bool enabled);
    Q_INVOKABLE bool isReaderModeEnabled();

    // ---------------------------------------------------------
    // Feature 16: DevTools Console Emulator
    // ---------------------------------------------------------
    Q_INVOKABLE void consoleLog(const QString& message, const QString& type);
    Q_INVOKABLE void consoleWarn(const QString& message);
    Q_INVOKABLE void consoleError(const QString& message);
    Q_INVOKABLE void consoleInfo(const QString& message);
    Q_INVOKABLE void consoleDebug(const QString& message);
    Q_INVOKABLE QVector<QString> getConsoleHistory();
    Q_INVOKABLE void clearConsole();
    Q_INVOKABLE QJsonObject evaluateJavaScript(const QString& script);
    Q_INVOKABLE void startProfiling(const QString& name);
    Q_INVOKABLE void stopProfiling(const QString& name);
    Q_INVOKABLE QString getMemoryUsage();
    Q_INVOKABLE QString getPerformanceMetrics();
    Q_INVOKABLE void inspectElement(DOMNode* node);
    Q_INVOKABLE void traceFunction(const QString& functionName);
    Q_INVOKABLE void monitorEvents(const QString& eventName);

    // ---------------------------------------------------------
    // Feature 17: Media Playback Engine (video/audio)
    // ---------------------------------------------------------
    Q_INVOKABLE void playMedia(const QString& src, const QString& type);
    Q_INVOKABLE void pauseMedia();
    Q_INVOKABLE void stopMedia();
    Q_INVOKABLE void seekMedia(qreal time);
    Q_INVOKABLE void setMediaVolume(qreal volume);
    Q_INVOKABLE void setMediaPlaybackRate(qreal rate);
    Q_INVOKABLE void toggleMediaMute();
    Q_INVOKABLE void setMediaLoop(bool loop);
    Q_INVOKABLE void setMediaPictureInPicture(bool enabled);
    Q_INVOKABLE qreal getMediaCurrentTime();
    Q_INVOKABLE qreal getMediaDuration();
    Q_INVOKABLE bool isMediaPlaying();
    Q_INVOKABLE bool isMediaMuted();
    Q_INVOKABLE qreal getMediaVolume();
    Q_INVOKABLE QVector<MediaTrack> getAvailableMediaTracks();
    Q_INVOKABLE void selectMediaTrack(const QString& trackId);
    Q_INVOKABLE void captureMediaFrame();

    // ---------------------------------------------------------
    // Feature 18: Geolocation API
    // ---------------------------------------------------------
    Q_INVOKABLE GeoCoordinate getCurrentPosition();
    Q_INVOKABLE GeoCoordinate watchPosition();
    Q_INVOKABLE void clearWatch(int watchId);
    Q_INVOKABLE void requestPermission();
    Q_INVOKABLE bool hasPermission();
    Q_INVOKABLE void setPositionOverride(const GeoCoordinate& coord);
    Q_INVOKABLE GeoCoordinate getLastKnownPosition();
    Q_INVOKABLE QVector<GeoCoordinate> getPositionHistory();
    Q_INVOKABLE void enableHighAccuracy(bool enabled);
    Q_INVOKABLE void setTimeout(int timeoutMs);
    Q_INVOKABLE void setMaximumAge(int maxAge);

    // ---------------------------------------------------------
    // Feature 19: Notifications API
    // ---------------------------------------------------------
    Q_INVOKABLE int showNotification(const QString& title, const QString& body, const QString& icon, const QString& tag);
    Q_INVOKABLE void closeNotification(int id);
    Q_INVOKABLE void closeAllNotifications();
    Q_INVOKABLE void clearNotification(int id);
    Q_INVOKABLE void setNotificationPermission(bool granted);
    Q_INVOKABLE bool getNotificationPermission();
    Q_INVOKABLE QVector<BrowserNotification> getNotifications();
    Q_INVOKABLE BrowserNotification getNotification(int id);
    Q_INVOKABLE void setNotificationSound(bool enabled);
    Q_INVOKABLE void setNotificationVibration(bool enabled);
    Q_INVOKABLE void setNotificationClickHandler(const QString& handler);
    Q_INVOKABLE void markNotificationRead(int id);

    // ---------------------------------------------------------
    // Feature 20: Cache Manager
    // ---------------------------------------------------------
    Q_INVOKABLE void cacheResource(const QString& url, const QByteArray& data, const QString& contentType, int maxAgeSeconds);
    Q_INVOKABLE QByteArray getCachedResource(const QString& url);
    Q_INVOKABLE bool hasCachedResource(const QString& url);
    Q_INVOKABLE void removeCachedResource(const QString& url);
    Q_INVOKABLE void clearCache();
    Q_INVOKABLE void setCacheMaxSize(int bytes);
    Q_INVOKABLE int getCacheSize();
    Q_INVOKABLE int getCacheEntryCount();
    Q_INVOKABLE void enableOfflineMode();
    Q_INVOKABLE void disableOfflineMode();
    Q_INVOKABLE bool isOfflineMode();
    Q_INVOKABLE QVector<CacheEntry> getCacheEntries();
    Q_INVOKABLE void setCacheHeader(const QString& url, const QString& etag, const QDateTime& expiresAt);
    Q_INVOKABLE void pruneExpiredCache();
    Q_INVOKABLE void setCacheStrategy(const QString& strategy); // "cache-first", "network-first", "stale-while-revalidate"

    // ---------------------------------------------------------
    // Core Tab & Navigation Signals
    // ---------------------------------------------------------
    Q_INVOKABLE void recordVisit(int tabIndex, const QString& url);
    Q_INVOKABLE void navigateToUrl(int tabIndex, const QString& url);

signals:
    // Core Signals to QML
    void xakSummaryReady(const QString& url, const QString& htmlSummary);
    void securityAlertTriggered(const QString& url, const QString& reason);
    void trackerBlocked(const QString& trackerUrl);
    void telemetryUpdated(int activeTabs, qint64 totalMemoryUsed);
    
    // Canvas signals
    void canvasRendered(int canvasId);
    
    // Network signals
    void requestCompleted(const QString& url, int statusCode);
    void requestFailed(const QString& url, const QString& error);
    void downloadProgress(int id, qreal progress);
    void downloadComplete(int id, const QString& filePath);
    
    // WebSocket signals
    void webSocketConnected();
    void webSocketMessageReceived(const QString& message);
    void webSocketDisconnected();
    void webSocketError(const QString& error);
    
    // Tab signals
    void tabCreated(int tabIndex, const QString& title);
    void tabClosed(int tabIndex);
    void tabSwitched(int tabIndex);
    void tabMoved(int fromIndex, int toIndex);
    
    // Bookmark signals
    void bookmarkAdded(const QString& url, const QString& title);
    void bookmarkRemoved(const QString& url);
    void folderAdded(int folderId, const QString& name);
    
    // Download signals
    void downloadStarted(int id);
    void downloadPaused(int id);
    void downloadCancelled(int id);
    
    // Security signals
    void certificateValidated(const QString& host, bool valid);
    void securityLevelChanged(const QString& level);
    
    // Privacy signals
    void privacyModeChanged(bool enabled);
    void privateDataCleared();
    
    // Reader mode signals
    void readerModeActivated(const QString& title);
    void readerModeDeactivated();
    
    // DevTools signals
    void consoleMessageLogged(const QString& message, const QString& type);
    void javascriptEvaluated(const QString& script, const QJsonObject& result);
    
    // Media signals
    void mediaPlaying(const QString& src);
    void mediaPaused(const QString& src);
    void mediaEnded(const QString& src);
    
    // Geolocation signals
    void positionUpdated(const GeoCoordinate& coord);
    void positionError(const QString& error);
    
    // Notification signals
    void notificationShown(int id);
    void notificationClosed(int id);
    
    // Cache signals
    void resourceCached(const QString& url);
    void cacheCleared();

private:
    // ---------------------------------------------------------
    // Internal Feature Objects
    // ---------------------------------------------------------
    CanvasRenderingContext* m_canvasEngine;
    CSSLayoutEngine* m_layoutEngine;
    JSDomEngine* m_domEngine;
    NetworkRequest* m_networkStack;
    WebSocketClient* m_webSocketClient;
    CookieManager* m_cookieManager;
    HistoryManager* m_historyManager;
    TabManager* m_tabManager;
    BookmarkManager* m_bookmarkManager;
    DownloadManager* m_downloadManager;
    CertificateValidator* m_certificateValidator;
    AdBlockerEngine* m_adBlocker;
    PrivacyManager* m_privacyManager;
    PasswordManager* m_passwordManager;
    ReaderModeEngine* m_readerEngine;
    DevToolsConsole* m_devTools;
    MediaPlaybackEngine* m_mediaEngine;
    GeolocationService* m_geolocation;
    NotificationManager* m_notificationManager;
    CacheManager* m_cacheManager;

    // ---------------------------------------------------------
    // Thread-Safe Data Members
    // ---------------------------------------------------------
    QMap<int, TabHistory> m_tabs;
    QMutex m_tabsMutex;
    QList<QString> m_bookmarks;
    QMutex m_bookmarksMutex;
    QSet<QString> m_blockedHosts;
    QMutex m_shieldMutex;

    // Thread Pool for background processing
    QThreadPool* m_workerPool;
    
    // Global state
    bool m_privacyModeEnabled;
    bool m_adBlockerEnabled;
    bool m_readerModeEnabled;
    bool m_offlineMode;
    int m_historyLimit;
    int m_downloadIdCounter;
    int m_notificationIdCounter;
    int m_watchIdCounter;
    int m_tabCounter;
    int m_canvasIdCounter;
    QString m_userAgent;
    int m_requestTimeoutMs;
    QString m_downloadSavePath;
    QMap<QString, QVariant> m_globalState;

    // ---------------------------------------------------------
    // Internal Helper Methods
    // ---------------------------------------------------------
    void initializeFeatureEngines();
    void shutdownFeatureEngines();
    void initializeBlockList();
    void persistBookmarksToDisk();
    void loadBookmarksFromDisk();
    DOMNode* parseSimulatedDOM(const QString& url);
    void freeDOM(DOMNode* root);
    QString extractTextFromDOM(DOMNode* node);
    void validateSecurity(const QString& url);
    void pruneCacheEntries();
    void runTelemetrySweep();
    void applyAdFiltering(QString& content);
    QVector<CSSBox> computeFlexLine(const QVector<CSSBox>& items, qreal lineLength, const QString& direction, const QString& justify, const QString& align);
    void resolveComputedStyles(QMap<QString, QString>& styles);
    
    // Telemetry Engine
    void runTelemetrySweep();
};

// ============================================================================
// WORKER THREAD CLASSES
// ============================================================================

class DOMAnalyzerTask : public QRunnable {
public:
    DOMAnalyzerTask(const QString& url, BrowserEngine* engine);
    void run() override;
private:
    QString m_url;
    BrowserEngine* m_engine;
};

class AdBlockUpdaterTask : public QRunnable {
public:
    AdBlockUpdaterTask(BrowserEngine* engine);
    void run() override;
private:
    BrowserEngine* m_engine;
};

class NetworkFetchTask : public QRunnable {
public:
    NetworkFetchTask(const QString& url, BrowserEngine* engine);
    void run() override;
private:
    QString m_url;
    BrowserEngine* m_engine;
};

class DownloadTask : public QRunnable {
public:
    DownloadTask(DownloadItem& item, BrowserEngine* engine);
    void run() override;
private:
    DownloadItem m_item;
    BrowserEngine* m_engine;
};

class CanvasRenderTask : public QRunnable {
public:
    CanvasRenderTask(CanvasRenderingContext* ctx, BrowserEngine* engine);
    void run() override;
private:
    CanvasRenderingContext* m_ctx;
    BrowserEngine* m_engine;
};

class CachePruneTask : public QRunnable {
public:
    CachePruneTask(CacheManager* cache, BrowserEngine* engine);
    void run() override;
private:
    CacheManager* m_cache;
    BrowserEngine* m_engine;
};

class CertificateVerifyTask : public QRunnable {
public:
    CertificateVerifyTask(const QString& host, BrowserEngine* engine);
    void run() override;
private:
    QString m_host;
    BrowserEngine* m_engine;
};

class GeolocationTask : public QRunnable {
public:
    GeolocationTask(BrowserEngine* engine);
    void run() override;
private:
    BrowserEngine* m_engine;
};

// ============================================================================
// CANVAS RENDERING CONTEXT
// ============================================================================

class CanvasRenderingContext {
public:
    CanvasRenderingContext(int id, int width, int height);
    ~CanvasRenderingContext();
    
    int getId() const { return m_id; }
    int getWidth() const { return m_width; }
    int getHeight() const { return m_height; }
    
    void drawLine(qreal x1, qreal y1, qreal x2, qreal y2, const QColor& color, qreal lineWidth);
    void drawRect(qreal x, qreal y, qreal w, qreal h, const QColor& color);
    void fillRect(qreal x, qreal y, qreal w, qreal h, const QColor& color);
    void strokeRect(qreal x, qreal y, qreal w, qreal h, const QColor& color);
    void drawCircle(qreal cx, qreal cy, qreal r, const QColor& color, bool fill);
    void drawArc(qreal cx, qreal cy, qreal r, qreal startAngle, qreal endAngle, const QColor& color, bool fill);
    void drawText(const QString& text, qreal x, qreal y, const QColor& color, qreal fontSize);
    void drawImage(const QImage& image, qreal x, qreal y, qreal w, qreal h);
    void clear();
    void fill(const QColor& color);
    void stroke(const QColor& color);
    void save();
    void restore();
    void transform(qreal tx, qreal ty, qreal sx, qreal sy, qreal angle);
    void setFillStyle(const QColor& color);
    void setStrokeStyle(const QColor& color);
    void setLineWidth(qreal width);
    QImage getImage() const;
    void addCommand(const CanvasCommand& cmd);
    
private:
    int m_id;
    int m_width;
    int m_height;
    QImage m_image;
    QPainter m_painter;
    QVector<CanvasCommand> m_commands;
    QVector<QVector<CanvasCommand*>> m_stateStack;
    QColor m_fillColor;
    QColor m_strokeColor;
    qreal m_lineWidth;
    QTransform m_transform;
    bool m_dirty;
};

// ============================================================================
// CSS LAYOUT ENGINE
// ============================================================================

class CSSLayoutEngine {
public:
    CSSLayoutEngine();
    ~CSSLayoutEngine();
    
    QVector<CSSBox> computeFlexbox(const QVector<CSSBox>& items, const QString& direction,
                                    const QString& justify, const QString& align,
                                    qreal containerWidth, qreal containerHeight);
    QVector<CSSBox> computeGrid(const QVector<CSSBox>& items, int columns, int rows,
                                 const QVector<QString>& templateAreas,
                                 qreal containerWidth, qreal containerHeight);
    QVector<CSSBox> computeBlockLayout(const QVector<CSSBox>& items, qreal containerWidth);
    void addStyleRule(const QString& selector, const QMap<QString, QString>& declarations);
    void removeStyleRule(const QString& selector);
    QMap<QString, QString> matchStyles(const QString& tagName, const QString& className, const QMap<QString, QString>& inlineStyles);
    void forceLayout();
    QVector<CSSBox> getLastLayoutResult() const;
    
private:
    QVector<CSSBox> computeFlexLine(const QVector<CSSBox>& items, qreal lineLength,
                                     const QString& justifyContent, const QString& alignItems,
                                     bool isReverse, bool isWrap);
    void computeFlexSizes(QVector<CSSBox>& items, qreal lineLength, bool isReverse);
    QVector<CSSBox> placeGridItems(const QVector<CSSBox>& items, int columns, int rows,
                                    const QVector<QString>& templateAreas,
                                    qreal containerWidth, qreal containerHeight);
    void computeBlockPositions(QVector<CSSBox>& items, qreal containerWidth);
    QMap<QString, QString> m_styleRules;
    QVector<CSSBox> m_lastLayoutResult;
    bool m_layoutDirty;
};

// ============================================================================
// JS DOM ENGINE
// ============================================================================

class JSDomEngine {
public:
    JSDomEngine();
    ~JSDomEngine();
    
    DOMNode* createElement(const QString& tag);
    void appendChild(DOMNode* parent, DOMNode* child);
    void removeChild(DOMNode* parent, DOMNode* child);
    void setAttribute(DOMNode* node, const QString& name, const QString& value);
    QString getAttribute(DOMNode* node, const QString& name);
    void setTextContent(DOMNode* node, const QString& text);
    QString getTextContent(DOMNode* node);
    void setInnerHTML(DOMNode* node, const QString& html);
    QString getInnerHTML(DOMNode* node);
    QVector<DOMNode*> querySelectorAll(DOMNode* root, const QString& selector);
    DOMNode* querySelector(DOMNode* root, const QString& selector);
    void dispatchEvent(DOMNode* node, const QString& eventType, const QJsonObject& detail);
    void setStyle(DOMNode* node, const QString& property, const QString& value);
    QString getComputedStyle(DOMNode* node, const QString& property);
    DOMNode* getElementById(DOMNode* root, const QString& id);
    DOMNode* getElementsByClassName(DOMNode* root, const QString& className);
    DOMNode* getElementsByTagName(DOMNode* root, const QString& tag);
    
private:
    QVector<DOMNode*> m_nodeRegistry;
    QMutex m_nodeMutex;
    void traverseAndCollect(DOMNode* node, const QString& selector, QVector<DOMNode*>& results);
    bool matchesSelector(DOMNode* node, const QString& selector);
};

// ============================================================================
// NETWORK REQUEST STACK
// ============================================================================

class NetworkRequest : public QObject {
    Q_OBJECT
public:
    NetworkRequest(BrowserEngine* engine);
    ~NetworkRequest();
    
    QNetworkReply* send(const QString& url, const QString& method, const QByteArray& body, const QMap<QString, QString>& headers);
    void setTimeout(int ms);
    void addDefaultHeader(const QString& key, const QString& value);
    void clearDefaultHeaders();
    QNetworkReply* get(const QString& url);
    QNetworkReply* post(const QString& url, const QByteArray& body);
    QNetworkReply* put(const QString& url, const QByteArray& body);
    QNetworkReply* remove(const QString& url);
    
signals:
    void responseReceived(QNetworkReply* reply);
    void errorOccurred(const QString& error, int code);
    
private:
    QNetworkAccessManager* m_manager;
    QMap<QString, QString> m_defaultHeaders;
    int m_timeoutMs;
    BrowserEngine* m_engine;
};

#endif // BROWSER_ENGINE_H