#include "XakcodeEngine.h"

#include <QDir>
#include <QFileInfo>
#include <QFile>
#include <QSettings>
#include <QStandardPaths>
#include <QDateTime>
#include <QSysInfo>
#include <QProcessEnvironment>
#include <QCoreApplication>
#include <QQmlEngine>
#include <QDebug>
#include <QThread>
#include <QTimer>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>

namespace Xakcode {
namespace Core {

namespace {

// QSettings keys. Kept together so the persistence surface is auditable in
// one place and cannot drift between methods.
const char *kOrg = "Xakteir";
const char *kApp = "Xakcode";

const char *kKeyRecent = "core/recentWorkspaces";
const char *kKeySessionTabs = "core/session/tabs";
const char *kKeySessionActive = "core/session/active";
const char *kKeySessionBottom = "core/session/bottom";
const char *kKeySessionView = "core/session/view";
const char *kKeySessionStamp = "core/session/stamp";
const char *kKeySessionDirty = "core/session/dirty";

// The event log is bounded so a long-running session cannot grow memory
// without limit. Oldest entries fall off the front.
const int kMaxEventLog = 500;

// The MRU workspace list is small by design; more than this is noise.
const int kMaxRecentWorkspaces = 12;

QSettings makeSettings()
{
    return QSettings(QString::fromLatin1(kOrg), QString::fromLatin1(kApp));
}

} // namespace

XakcodeEngine::XakcodeEngine(QObject *parent)
    : QObject(parent)
    , m_workspacePath(QString())
    , m_initialized(false)
    , m_startTime(QDateTime::currentMSecsSinceEpoch())
    , m_heartbeat(new QTimer(this))
{
    loadPersistedState();

    // The heartbeat keeps uptimeMs live for the status bar and the About
    // panel. It only emits uptimeChanged, so nothing else is re-evaluated.
    m_heartbeat->setInterval(1000);
    connect(m_heartbeat, &QTimer::timeout, this, [this]() {
        emit uptimeChanged();
    });
    m_heartbeat->start();

    updateRuntimeInfo();
}

XakcodeEngine::~XakcodeEngine()
{
    if (m_heartbeat) {
        m_heartbeat->stop();
    }
    if (m_initialized) {
        shutdown();
    }
}

QString XakcodeEngine::workspacePath() const
{
    return m_workspacePath;
}

void XakcodeEngine::setWorkspacePath(const QString &path)
{
    if (m_workspacePath == path) {
        return;
    }
    m_workspacePath = path;
    emit workspacePathChanged();
    updateRuntimeInfo();
}

bool XakcodeEngine::initialized() const
{
    return m_initialized;
}

void XakcodeEngine::setInitialized(bool initialized)
{
    if (m_initialized == initialized) {
        return;
    }
    m_initialized = initialized;
    emit initializedChanged();
    updateRuntimeInfo();
}

QVariantMap XakcodeEngine::runtimeInfo() const
{
    return m_runtimeInfo;
}

QVariantList XakcodeEngine::recentWorkspaces() const
{
    QVariantList list;
    for (const QString &path : m_recentWorkspaces) {
        QVariantMap entry;
        entry.insert("path", path);
        entry.insert("name", QFileInfo(path).fileName());
        entry.insert("valid", QFileInfo(path).isDir());
        list.append(entry);
    }
    return list;
}

QVariantList XakcodeEngine::eventLog() const
{
    return m_eventLog;
}

qint64 XakcodeEngine::uptimeMs() const
{
    return QDateTime::currentMSecsSinceEpoch() - m_startTime;
}

int XakcodeEngine::versionMajor() const
{
    return 1;
}

int XakcodeEngine::versionMinor() const
{
    return 0;
}

int XakcodeEngine::versionPatch() const
{
    return 0;
}

QString XakcodeEngine::versionString() const
{
    return QStringLiteral("%1.%2.%3")
        .arg(versionMajor())
        .arg(versionMinor())
        .arg(versionPatch());
}

void XakcodeEngine::initialize(const QString &workspacePath)
{
    if (m_initialized) {
        appendEvent("core",
                    QStringLiteral("Reinitializing Xakcode IDE with workspace: %1").arg(workspacePath),
                    QVariantMap());
    } else {
        appendEvent("core",
                    QStringLiteral("Initializing Xakcode IDE v%1").arg(versionString()),
                    QVariantMap());
    }

    const bool valid = validateWorkspace(workspacePath);
    emit workspaceValidated(workspacePath, valid);
    if (!valid) {
        QVariantMap details;
        details.insert("valid", false);
        appendEvent("core",
                    QStringLiteral("Workspace validation failed for: %1").arg(workspacePath),
                    details);
        return;
    }

    const bool pathChanged = (m_workspacePath != workspacePath);
    m_workspacePath = workspacePath;
    if (pathChanged) {
        emit workspacePathChanged();
    }

    rememberWorkspace(workspacePath);

    const bool wasInitialized = m_initialized;
    m_initialized = true;
    if (!wasInitialized) {
        emit initializedChanged();
    }

    emit initializedWithPath(m_workspacePath);
    appendEvent("core",
                QStringLiteral("Xakcode IDE initialized successfully in workspace: %1").arg(m_workspacePath),
                QVariantMap());
    updateRuntimeInfo();
}

void XakcodeEngine::shutdown()
{
    if (!m_initialized) {
        return;
    }
    appendEvent("core", QStringLiteral("Shutting down Xakcode IDE"), QVariantMap());
    m_initialized = false;
    emit initializedChanged();
    emit shutdownRequested();
    updateRuntimeInfo();
}

bool XakcodeEngine::validateWorkspace(const QString &workspacePath) const
{
    if (workspacePath.isEmpty()) {
        return false;
    }
    QDir dir(workspacePath);
    if (!dir.exists()) {
        const bool created = dir.mkpath(QStringLiteral("."));
        if (!created) {
            return false;
        }
    }
    return dir.exists() && dir.isReadable();
}

bool XakcodeEngine::isWorkspaceValid(const QString &path) const
{
    if (path.isEmpty()) {
        return false;
    }
    QFileInfo info(path);
    return info.exists() && info.isDir() && info.isReadable();
}

QString XakcodeEngine::workspaceBasename() const
{
    if (m_workspacePath.isEmpty()) {
        return QString();
    }
    return QFileInfo(m_workspacePath).fileName();
}

QVariantMap XakcodeEngine::getSystemInfo() const
{
    QVariantMap info;
    info.insert("os", QSysInfo::productType());
    info.insert("kernel", QSysInfo::kernelVersion());
    info.insert("cpuArchitecture", QSysInfo::currentCpuArchitecture());
    info.insert("buildAbi", QSysInfo::buildAbi());
    info.insert("machineUniqueId", QSysInfo::machineUniqueId());
    info.insert("prettyProductName", QSysInfo::prettyProductName());
    info.insert("qVersion", qVersion());
    info.insert("appDir", QCoreApplication::applicationDirPath());
    const QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    info.insert("pathEntries", env.value(QStringLiteral("PATH")).split(
        QDir::listSeparator(), Qt::SkipEmptyParts).size());
    info.insert("homePath", QStandardPaths::writableLocation(QStandardPaths::HomeLocation));
    info.insert("tempPath", QStandardPaths::writableLocation(QStandardPaths::TempLocation));
    info.insert("configPath", QStandardPaths::writableLocation(QStandardPaths::ConfigLocation));
    info.insert("appDataPath", QStandardPaths::writableLocation(QStandardPaths::AppDataLocation));
    info.insert("uptimeMs", uptimeMs());
    info.insert("version", versionString());
    return info;
}

void XakcodeEngine::logEvent(const QString &category,
                             const QString &message,
                             const QVariantMap &details)
{
    appendEvent(category, message, details);
}

void XakcodeEngine::appendEvent(const QString &category,
                                const QString &message,
                                const QVariantMap &details)
{
    QVariantMap entry;
    entry.insert("category", category);
    entry.insert("message", message);
    entry.insert("timestamp", QDateTime::currentMSecsSinceEpoch());
    if (!details.isEmpty()) {
        entry.insert("details", details);
    }
    m_eventLog.append(entry);
    while (m_eventLog.size() > kMaxEventLog) {
        m_eventLog.removeFirst();
    }

    QJsonObject obj;
    obj.insert("category", category);
    obj.insert("message", message);
    obj.insert("timestamp", QDateTime::currentMSecsSinceEpoch());
    for (auto it = details.begin(); it != details.end(); ++it) {
        obj.insert(it.key(), QJsonValue::fromVariant(it.value()));
    }
    qDebug() << "[Xakcode]" << category << ":" << message;

    emit eventLogged(category, message);
    emit eventLogChanged();
}

void XakcodeEngine::clearEventLog()
{
    if (m_eventLog.isEmpty()) {
        return;
    }
    m_eventLog.clear();
    appendEvent("core", QStringLiteral("Event log cleared"), QVariantMap());
    emit eventLogChanged();
}

QString XakcodeEngine::exportEventLog() const
{
    QJsonArray array;
    for (const QVariant &entry : m_eventLog) {
        array.append(QJsonValue::fromVariant(entry));
    }
    QJsonObject wrapper;
    wrapper.insert("version", versionString());
    wrapper.insert("exportedAt", QDateTime::currentMSecsSinceEpoch());
    wrapper.insert("events", array);
    return QString::fromUtf8(QJsonDocument(wrapper).toJson(QJsonDocument::Indented));
}

QVariantMap XakcodeEngine::healthReport() const
{
    QVariantList checks;

    auto addCheck = [&checks](const QString &name, bool ok, const QString &detail) {
        QVariantMap check;
        check.insert("name", name);
        check.insert("ok", ok);
        check.insert("detail", detail);
        checks.append(check);
    };

    const QString configDir = QStandardPaths::writableLocation(QStandardPaths::ConfigLocation);
    addCheck(QStringLiteral("config-path"),
             !configDir.isEmpty() && QFileInfo(configDir).isWritable(),
             configDir.isEmpty() ? QStringLiteral("no config path") : configDir);

    QSettings settings = makeSettings();
    addCheck(QStringLiteral("settings"),
             settings.status() == QSettings::NoError,
             settings.fileName());

    addCheck(QStringLiteral("workspace"),
             isWorkspaceValid(m_workspacePath),
             m_workspacePath.isEmpty() ? QStringLiteral("no workspace open") : m_workspacePath);

    addCheck(QStringLiteral("initialized"),
             m_initialized,
             m_initialized ? QStringLiteral("running") : QStringLiteral("not initialized"));

    bool allOk = true;
    for (const QVariant &check : checks) {
        if (!check.toMap().value("ok").toBool()) {
            allOk = false;
            break;
        }
    }

    QVariantMap report;
    report.insert("ok", allOk);
    report.insert("checks", checks);
    report.insert("uptimeMs", uptimeMs());
    report.insert("eventCount", m_eventLog.size());
    report.insert("recentCount", m_recentWorkspaces.size());
    report.insert("generatedAt", QDateTime::currentMSecsSinceEpoch());
    return report;
}

void XakcodeEngine::rememberWorkspace(const QString &path)
{
    if (path.isEmpty()) {
        return;
    }
    const QString clean = QDir::cleanPath(path);
    m_recentWorkspaces.removeAll(clean);
    m_recentWorkspaces.prepend(clean);
    while (m_recentWorkspaces.size() > kMaxRecentWorkspaces) {
        m_recentWorkspaces.removeLast();
    }
    persistRecentWorkspaces();
    emit recentWorkspacesChanged();
}

void XakcodeEngine::forgetWorkspace(const QString &path)
{
    const QString clean = QDir::cleanPath(path);
    if (!m_recentWorkspaces.removeAll(clean)) {
        return;
    }
    persistRecentWorkspaces();
    emit recentWorkspacesChanged();
}

void XakcodeEngine::clearRecentWorkspaces()
{
    if (m_recentWorkspaces.isEmpty()) {
        return;
    }
    m_recentWorkspaces.clear();
    persistRecentWorkspaces();
    emit recentWorkspacesChanged();
}

void XakcodeEngine::saveSessionState(const QVariantList &tabs,
                                     const QString &activeTab,
                                     const QString &bottom,
                                     const QString &view)
{
    QSettings settings = makeSettings();
    settings.setValue(QString::fromLatin1(kKeySessionTabs), tabs);
    settings.setValue(QString::fromLatin1(kKeySessionActive), activeTab);
    settings.setValue(QString::fromLatin1(kKeySessionBottom), bottom);
    settings.setValue(QString::fromLatin1(kKeySessionView), view);
    settings.setValue(QString::fromLatin1(kKeySessionStamp),
                      QDateTime::currentMSecsSinceEpoch());
    settings.setValue(QString::fromLatin1(kKeySessionDirty), true);
    settings.sync();
}

QVariantMap XakcodeEngine::restoreSessionState() const
{
    QSettings settings = makeSettings();
    QVariantMap state;
    state.insert("tabs", settings.value(QString::fromLatin1(kKeySessionTabs)).toList());
    state.insert("activeTab", settings.value(QString::fromLatin1(kKeySessionActive)).toString());
    state.insert("bottom", settings.value(QString::fromLatin1(kKeySessionBottom)).toString());
    state.insert("view", settings.value(QString::fromLatin1(kKeySessionView)).toString());
    state.insert("stamp", settings.value(QString::fromLatin1(kKeySessionStamp)).toLongLong());
    state.insert("dirty", settings.value(QString::fromLatin1(kKeySessionDirty), false).toBool());
    return state;
}

void XakcodeEngine::clearSessionState()
{
    QSettings settings = makeSettings();
    settings.remove(QString::fromLatin1(kKeySessionTabs));
    settings.remove(QString::fromLatin1(kKeySessionActive));
    settings.remove(QString::fromLatin1(kKeySessionBottom));
    settings.remove(QString::fromLatin1(kKeySessionView));
    settings.remove(QString::fromLatin1(kKeySessionStamp));
    settings.remove(QString::fromLatin1(kKeySessionDirty));
    settings.sync();
}

bool XakcodeEngine::hasRecoverableSession() const
{
    QSettings settings = makeSettings();
    if (!settings.value(QString::fromLatin1(kKeySessionDirty), false).toBool()) {
        return false;
    }
    const QVariantList tabs = settings.value(QString::fromLatin1(kKeySessionTabs)).toList();
    return !tabs.isEmpty();
}

void XakcodeEngine::loadPersistedState()
{
    QSettings settings = makeSettings();
    const QStringList recent =
        settings.value(QString::fromLatin1(kKeyRecent)).toStringList();
    for (const QString &path : recent) {
        if (!path.isEmpty() && !m_recentWorkspaces.contains(path)) {
            m_recentWorkspaces.append(path);
        }
    }
    while (m_recentWorkspaces.size() > kMaxRecentWorkspaces) {
        m_recentWorkspaces.removeLast();
    }
}

void XakcodeEngine::persistRecentWorkspaces() const
{
    QSettings settings = makeSettings();
    settings.setValue(QString::fromLatin1(kKeyRecent), m_recentWorkspaces);
}

void XakcodeEngine::updateRuntimeInfo()
{
    m_runtimeInfo.clear();
    m_runtimeInfo.insert("uptimeMs", uptimeMs());
    m_runtimeInfo.insert("threadCount", QThread::idealThreadCount());
    m_runtimeInfo.insert("initialized", m_initialized);
    m_runtimeInfo.insert("workspacePath", m_workspacePath);
    m_runtimeInfo.insert("workspaceName", workspaceBasename());
    m_runtimeInfo.insert("eventCount", m_eventLog.size());
    m_runtimeInfo.insert("recentCount", m_recentWorkspaces.size());
    m_runtimeInfo.insert("version", versionString());
    emit runtimeInfoChanged();
}

} // namespace Core
} // namespace Xakcode
