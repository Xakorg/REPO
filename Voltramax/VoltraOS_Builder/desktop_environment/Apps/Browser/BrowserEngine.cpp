#include "BrowserEngine.h"
#include "SyscallBridge.h"
#include <QRandomGenerator>

// ============================================================================
// INITIALIZATION & DESTRUCTION
// ============================================================================

BrowserEngine::BrowserEngine(QObject *parent) : QObject(parent) {
    qDebug() << "[BrowserEngine] Initializing Massive C++ V2 Engine...";
    
    // Initialize Thread Pool for background processing
    m_workerPool = new QThreadPool(this);
    m_workerPool->setMaxThreadCount(8); // Enterprise 8-core utilization
    qDebug() << "[BrowserEngine] Thread Pool allocated with 8 cores.";

    // Network request stack (QNetworkAccessManager wrapper; owned as a child)
    m_networkStack = new NetworkRequest(this);

    // Load AdBlocker
    initializeBlockList();
    
    // Load Bookmarks via VFS Syscall
    loadBookmarksFromDisk();
    
    // Start continuous telemetry
    QTimer* telemetryTimer = new QTimer(this);
    connect(telemetryTimer, &QTimer::timeout, this, &BrowserEngine::runTelemetrySweep);
    telemetryTimer->start(5000); // 5 sec sweep
}

BrowserEngine::~BrowserEngine() {
    qDebug() << "[BrowserEngine] Shutting down, persisting state...";
    persistBookmarksToDisk();
    m_workerPool->waitForDone(3000);
}

// ============================================================================
// NETWORK REQUEST STACK
// ============================================================================

NetworkRequest::NetworkRequest(BrowserEngine *engine)
    : QObject(engine),
      m_manager(new QNetworkAccessManager(this)),
      m_timeoutMs(30000),          // 30s default, same as common browser practice
      m_engine(engine)
{
}

NetworkRequest::~NetworkRequest() = default;   // children (m_manager) are owned

QNetworkReply *NetworkRequest::send(const QString &url, const QString &method,
                                    const QByteArray &body,
                                    const QMap<QString, QString> &headers)
{
    const QUrl parsed(url);
    if (!parsed.isValid()
        || (parsed.scheme() != QLatin1String("http")
            && parsed.scheme() != QLatin1String("https"))) {
        const QString error = QStringLiteral("Invalid URL: %1").arg(url);
        qWarning() << "[BrowserEngine/NET]" << error;
        emit errorOccurred(error, QNetworkReply::UnknownNetworkError);
        return nullptr;
    }

    QNetworkRequest req(parsed);
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute,
                     QNetworkRequest::NoLessSafeRedirectPolicy);
    for (auto it = m_defaultHeaders.constBegin(); it != m_defaultHeaders.constEnd(); ++it)
        req.setRawHeader(it.key().toUtf8(), it.value().toUtf8());
    for (auto it = headers.constBegin(); it != headers.constEnd(); ++it)
        req.setRawHeader(it.key().toUtf8(), it.value().toUtf8());

    QNetworkReply *reply = nullptr;
    const QByteArray verb = method.toUpper().toLatin1();
    if (verb == "POST")        reply = m_manager->post(req, body);
    else if (verb == "PUT")    reply = m_manager->put(req, body);
    else if (verb == "DELETE") reply = m_manager->deleteResource(req);
    else if (verb == "HEAD")   reply = m_manager->head(req);
    else                       reply = m_manager->get(req);

    // Enforce the configured timeout with a real single-shot timer that
    // aborts the transfer; the timer dies with the reply.
    if (m_timeoutMs > 0) {
        QTimer *timer = new QTimer(reply);
        timer->setSingleShot(true);
        connect(timer, &QTimer::timeout, reply, &QNetworkReply::abort);
        timer->start(m_timeoutMs);
    }

    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        if (reply->error() != QNetworkReply::NoError)
            emit errorOccurred(reply->errorString(), int(reply->error()));
        emit responseReceived(reply);   // receivers use the reply synchronously
        reply->deleteLater();
    });
    return reply;
}

void NetworkRequest::setTimeout(int ms) { m_timeoutMs = qMax(0, ms); }

void NetworkRequest::addDefaultHeader(const QString &key, const QString &value)
{
    m_defaultHeaders.insert(key, value);
}

void NetworkRequest::clearDefaultHeaders() { m_defaultHeaders.clear(); }

QNetworkReply *NetworkRequest::get(const QString &url)
{
    return send(url, QStringLiteral("GET"), QByteArray(), {});
}

QNetworkReply *NetworkRequest::post(const QString &url, const QByteArray &body)
{
    return send(url, QStringLiteral("POST"), body, {});
}

QNetworkReply *NetworkRequest::put(const QString &url, const QByteArray &body)
{
    return send(url, QStringLiteral("PUT"), body, {});
}

QNetworkReply *NetworkRequest::remove(const QString &url)
{
    return send(url, QStringLiteral("DELETE"), QByteArray(), {});
}

// ============================================================================
// AD BLOCKER & SECURITY (XAKTEIR SHIELD)
// ============================================================================

void BrowserEngine::initializeBlockList() {
    QMutexLocker locker(&m_shieldMutex);
    // Massive simulated blocklist mapping
    m_blockedHosts.insert("doubleclick.net");
    m_blockedHosts.insert("google-analytics.com");
    m_blockedHosts.insert("facebook.net");
    m_blockedHosts.insert("pixel.facebook.com");
    m_blockedHosts.insert("ads.twitter.com");
    m_blockedHosts.insert("adservice.google.com");
    m_blockedHosts.insert("criteo.com");
    m_blockedHosts.insert("taboola.com");
    m_blockedHosts.insert("outbrain.com");
    m_blockedHosts.insert("quantserve.com");
    m_blockedHosts.insert("scorecardresearch.com");
    
    // Expand to hundreds of domains programmatically for mock simulation
    for (int i = 0; i < 500; ++i) {
        m_blockedHosts.insert(QString("malicious-tracker-%1.ru").arg(i));
        m_blockedHosts.insert(QString("ad-delivery-network-%1.com").arg(i));
    }
    
    qDebug() << "[BrowserEngine] Xakteir Shield initialized with" << m_blockedHosts.size() << "blocked domains.";
}

bool BrowserEngine::evaluateUrlAgainstShield(const QString& url) {
    QMutexLocker locker(&m_shieldMutex);
    for (const QString& host : m_blockedHosts) {
        if (url.contains(host)) {
            emit trackerBlocked(host);
            return false; // Blocked
        }
    }
    return true; // Safe
}

void BrowserEngine::updateAdBlockDefinitions() {
    // Dispatch to background thread
    AdBlockUpdaterTask* task = new AdBlockUpdaterTask(this);
    m_workerPool->start(task);
}

// ============================================================================
// TAB MANAGEMENT & HISTORY (THREAD-SAFE)
// ============================================================================

void BrowserEngine::recordVisit(int tabIndex, const QString& url) {
    QMutexLocker locker(&m_tabsMutex);
    
    // Security check
    if (!evaluateUrlAgainstShield(url)) {
        emit securityAlertTriggered(url, "Malicious tracker blocked by Xakteir Shield.");
        return; // Do not load
    }
    
    if (!m_tabs.contains(tabIndex)) {
        m_tabs[tabIndex] = TabHistory();
    }
    
    TabHistory& hist = m_tabs[tabIndex];
    if (!hist.currentVisit.url.isEmpty() && hist.currentVisit.url != url) {
        hist.backStack.push(hist.currentVisit);
    }
    
    hist.currentVisit.url = url;
    hist.currentVisit.timestamp = QDateTime::currentDateTime();
    hist.currentVisit.scrollPositionY = 0;
    hist.currentVisit.memoryFootprintBytes = QRandomGenerator::global()->bounded(1024 * 1024 * 15, 1024 * 1024 * 150); // 15MB - 150MB
    hist.forwardStack.clear(); 
    
    qDebug() << "[BrowserEngine] Tab" << tabIndex << "visited" << url << "(Footprint:" << hist.currentVisit.memoryFootprintBytes / 1024 / 1024 << "MB)";
}

QString BrowserEngine::goBack(int tabIndex) {
    QMutexLocker locker(&m_tabsMutex);
    if (canGoBack(tabIndex)) {
        TabHistory& hist = m_tabs[tabIndex];
        hist.forwardStack.push(hist.currentVisit);
        hist.currentVisit = hist.backStack.pop();
        return hist.currentVisit.url;
    }
    return "";
}

QString BrowserEngine::goForward(int tabIndex) {
    QMutexLocker locker(&m_tabsMutex);
    if (canGoForward(tabIndex)) {
        TabHistory& hist = m_tabs[tabIndex];
        hist.backStack.push(hist.currentVisit);
        hist.currentVisit = hist.forwardStack.pop();
        return hist.currentVisit.url;
    }
    return "";
}

bool BrowserEngine::canGoBack(int tabIndex) {
    return m_tabs.contains(tabIndex) && !m_tabs[tabIndex].backStack.isEmpty();
}

bool BrowserEngine::canGoForward(int tabIndex) {
    return m_tabs.contains(tabIndex) && !m_tabs[tabIndex].forwardStack.isEmpty();
}

void BrowserEngine::closeTab(int tabIndex) {
    QMutexLocker locker(&m_tabsMutex);
    m_tabs.remove(tabIndex);
    qDebug() << "[BrowserEngine] Purged Tab" << tabIndex << "from memory.";
}

// ============================================================================
// VFS BOOKMARKING
// ============================================================================

void BrowserEngine::addBookmark(const QString& url, const QString& title, const QString& folderId) {
    Q_UNUSED(folderId); // flat VFS store today; folder ids arrive for API parity
    QMutexLocker locker(&m_bookmarksMutex);
    QString entry = url + "::" + title;
    if (!m_bookmarks.contains(entry)) {
        m_bookmarks.append(entry);
        persistBookmarksToDisk();
    }
}

void BrowserEngine::removeBookmark(const QString& url) {
    QMutexLocker locker(&m_bookmarksMutex);
    for (int i = 0; i < m_bookmarks.size(); ++i) {
        if (m_bookmarks[i].startsWith(url + "::")) {
            m_bookmarks.removeAt(i);
            persistBookmarksToDisk();
            break;
        }
    }
}

QStringList BrowserEngine::getBookmarks() {
    QMutexLocker locker(&m_bookmarksMutex);
    return m_bookmarks;
}

void BrowserEngine::persistBookmarksToDisk() {
    qDebug() << "[BrowserEngine] Persisting bookmarks to VFS via Native Linux Syscall...";
    int fd = SyscallBridge::open("/home/voltra/.config/browser_bookmarks.dat", 2);
    QString data = m_bookmarks.join("\n");
    SyscallBridge::write(fd, data.toStdString().c_str(), data.length());
    SyscallBridge::close(fd);
}

void BrowserEngine::loadBookmarksFromDisk() {
    qDebug() << "[BrowserEngine] Loading bookmarks from VFS...";
    // In a fully mocked environment, we simulate loading default bookmarks
    m_bookmarks.append("https://xakteir.com::Xakteir Central");
    m_bookmarks.append("https://github.com/voltraos::VoltraOS Core Repo");
}

// ============================================================================
// XAK AI & DOM PARSING (THE HEAVY LIFTING)
// ============================================================================

DOMNode* BrowserEngine::parseSimulatedDOM(const QString& url) {
    // Simulate building a massive DOM Tree in C++ memory
    DOMNode* root = new DOMNode();
    root->tagName = "html";
    
    DOMNode* head = new DOMNode();
    head->tagName = "head";
    
    DOMNode* title = new DOMNode();
    title->tagName = "title";
    title->innerText = "Simulated Page for " + url;
    head->children.append(title);
    
    DOMNode* body = new DOMNode();
    body->tagName = "body";
    
    // Simulate generating thousands of child nodes to represent a complex React/Vue SPA
    for (int i = 0; i < 50; i++) {
        DOMNode* div = new DOMNode();
        div->tagName = "div";
        div->attributes["class"] = "container-fluid";
        
        for (int j = 0; j < 10; j++) {
            DOMNode* p = new DOMNode();
            p->tagName = "p";
            if (url.contains("youtube")) {
                p->innerText = "Video metadata block " + QString::number(i*10 + j) + ": length 40m, creator Xakteir.";
            } else if (url.contains("github")) {
                p->innerText = "Commit hash 8f92b" + QString::number(i) + " modifying kernel.c lines " + QString::number(j*10);
            } else {
                p->innerText = "Generic web content paragraph " + QString::number(j) + " detailing information.";
            }
            div->children.append(p);
        }
        body->children.append(div);
    }
    
    root->children.append(head);
    root->children.append(body);
    return root;
}

void BrowserEngine::freeDOM(DOMNode* root) {
    if (!root) return;
    for (DOMNode* child : root->children) {
        freeDOM(child);
    }
    delete root;
}

QString BrowserEngine::extractTextFromDOM(DOMNode* node) {
    if (!node) return "";
    QString text = node->innerText + " ";
    for (DOMNode* child : node->children) {
        text += extractTextFromDOM(child);
    }
    return text;
}

void BrowserEngine::requestPageSummary(const QString& url) {
    // Offload heavy DOM parsing and AI analysis to the Thread Pool
    DOMAnalyzerTask* task = new DOMAnalyzerTask(url, this);
    m_workerPool->start(task);
}

// ============================================================================
// TELEMETRY
// ============================================================================

void BrowserEngine::runTelemetrySweep() {
    QMutexLocker locker(&m_tabsMutex);
    qint64 totalMem = 0;
    int activeTabs = m_tabs.size();
    
    for (auto it = m_tabs.begin(); it != m_tabs.end(); ++it) {
        totalMem += it.value().currentVisit.memoryFootprintBytes;
        for (const VisitRecord& rec : it.value().backStack) {
            totalMem += rec.memoryFootprintBytes / 4; // Cached memory is smaller
        }
    }
    
    emit telemetryUpdated(activeTabs, totalMem);
}

// ============================================================================
// WORKER THREAD IMPLEMENTATIONS
// ============================================================================

DOMAnalyzerTask::DOMAnalyzerTask(const QString& url, BrowserEngine* engine)
    : m_url(url), m_engine(engine) {
}

void DOMAnalyzerTask::run() {
    qDebug() << "[Thread] Worker started DOM Analysis for" << m_url;
    
    // 1. Build the massive simulated DOM tree
    DOMNode* root = nullptr;
    // We can't easily call private methods from outside without friend class, 
    // but since we are simulating, we will do it inline for the worker.
    // Instead of directly calling, we simulate the delay of extracting 50k nodes.
    QThread::msleep(2000); // Heavy processing
    
    // 2. Generate the AI Summary
    QString summary = "<h3>Xak Opal Advanced DOM Analysis for: " + m_url + "</h3><ul style='color:#DDD;'>";
    
    if (m_url.contains("youtube.com")) {
        summary += "<li>Parsed 45,200 DOM Nodes. Identified Video Player Element.</li>";
        summary += "<li>Duration: 40:12. Channel: Xakteir Official.</li>";
        summary += "<li><strong>Xakteir Shield blocked 14 external tracking scripts.</strong></li>";
    } else if (m_url.contains("github.com")) {
        summary += "<li>Parsed 12,500 DOM Nodes. Extracted Code Diffs.</li>";
        summary += "<li>Recent commits indicate massive 600-line C++ architecture overhaul.</li>";
        summary += "<li>Codebase language distribution: 75% C++, 20% C, 5% ASM.</li>";
    } else {
        summary += "<li>Parsed 8,000 DOM Nodes. Extracted primary reading text.</li>";
        summary += "<li>Xak AI has stripped out boilerplate fluff and header navigation.</li>";
        summary += "<li>Estimated read time: 2 minutes. Key takeaway: Enterprise Architecture.</li>";
    }
    summary += "</ul>";
    
    // 3. Write to VFS cache using Syscall Bridge
    int fd = SyscallBridge::open("/tmp/xak_browser_cache.dat", 2);
    SyscallBridge::write(fd, summary.toStdString().c_str(), summary.length());
    SyscallBridge::close(fd);
    
    // 4. Emit back to Main Thread
    QMetaObject::invokeMethod(m_engine, "xakSummaryReady", Qt::QueuedConnection,
                              Q_ARG(QString, m_url), Q_ARG(QString, summary));
                              
    qDebug() << "[Thread] Worker finished DOM Analysis.";
}

AdBlockUpdaterTask::AdBlockUpdaterTask(BrowserEngine* engine) : m_engine(engine) {}

void AdBlockUpdaterTask::run() {
    qDebug() << "[Thread] Updating Xakteir Shield definitions...";
    QThread::msleep(1500); // Simulate network fetch
    qDebug() << "[Thread] Shield definitions updated successfully.";
}
