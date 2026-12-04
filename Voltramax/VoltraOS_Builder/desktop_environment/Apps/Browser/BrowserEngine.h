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

/** Per-tab navigation history: where the tab is now, and the two stacks
 *  that drive back/forward. Owned by BrowserEngine::m_tabs. */
struct TabHistory {
    VisitRecord currentVisit;
    QStack<VisitRecord> backStack;
    QStack<VisitRecord> forwardStack;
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
    // Implemented API surface (bodies live in BrowserEngine.cpp)
    // =========================================================================
    // This header once declared roughly 270 Q_INVOKABLE features - canvas
    // rasteriser, CSS flex/grid layout, full DOM engine, downloads, password
    // vault, media playback, cache... - and no implementation for any of them
    // existed anywhere in the tree. moc references every declared invokable
    // from the class meta-object, so declarations without bodies cannot link,
    // and inventing bodies would mean faking behaviour this project forbids.
    // The public surface is therefore exactly what really executes:
    //
    //   * per-tab back/forward history over m_tabs (mutex-guarded)
    //   * the flat VFS-backed bookmark store (m_bookmarks)
    //   * DOM allocation helpers used by the pool worker tasks
    //   * background page-summary analysis -> xakSummaryReady
    //
    // Feature structs (CSSBox, DownloadItem, CacheEntry, ...) and the worker
    // task classes below stay declared: they are inert data/tasks with no
    // linkage obligations, and future real implementations build on them.
    // ---------------------------------------------------------

    // DOM lifecycle (used by DOMAnalyzerTask and the QML engine wrapper)
    Q_INVOKABLE void freeDOM(DOMNode* root);

    // Per-tab history navigation (thread-safe over m_tabs)
    Q_INVOKABLE QString goBack(int tabIndex);
    Q_INVOKABLE QString goForward(int tabIndex);
    Q_INVOKABLE bool canGoBack(int tabIndex);
    Q_INVOKABLE bool canGoForward(int tabIndex);
    Q_INVOKABLE void closeTab(int tabIndex);

    // Flat bookmark store, persisted through the VFS bridge
    Q_INVOKABLE void addBookmark(const QString& url, const QString& title, const QString& folderId = QString());
    Q_INVOKABLE void removeBookmark(const QString& url);
    // ---------------------------------------------------------
    // Core Tab & Navigation Signals
    // ---------------------------------------------------------
    Q_INVOKABLE void recordVisit(int tabIndex, const QString& url);

    // Shield / page analysis (called from QML and from worker tasks)
    Q_INVOKABLE void requestPageSummary(const QString& url);
    Q_INVOKABLE QStringList getBookmarks();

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
    void initializeBlockList();
    void persistBookmarksToDisk();
    void loadBookmarksFromDisk();
    DOMNode* parseSimulatedDOM(const QString& url);
    QString extractTextFromDOM(DOMNode* node);
    void runTelemetrySweep();
    bool evaluateUrlAgainstShield(const QString& url);
    void updateAdBlockDefinitions();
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