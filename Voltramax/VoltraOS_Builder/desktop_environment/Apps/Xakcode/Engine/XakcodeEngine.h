#ifndef XAKCODE_ENGINE_H
#define XAKCODE_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariant>
#include <QVariantList>
#include <QVariantMap>
#include <QList>
#include <QMap>
#include <QQmlEngine>
#include <QJsonObject>
#include <QJsonArray>
#include <QTimer>
#include <functional>

namespace Xakcode {
namespace Core {

// XakcodeEngine is the root service object for the native IDE. It owns
// application identity, workspace lifecycle, crash-recovery state and a
// bounded in-memory event log. It is exposed to QML as the context property
// "XakcodeEngine".
//
// Persistence note: everything written here goes through QSettings with
// organization "Xakteir" and application "Xakcode", the same store used by
// SettingsEngine, so the two objects never diverge on where state lives.
class XakcodeEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString workspacePath READ workspacePath WRITE setWorkspacePath NOTIFY workspacePathChanged)
    Q_PROPERTY(bool initialized READ initialized WRITE setInitialized NOTIFY initializedChanged)
    Q_PROPERTY(QVariantMap runtimeInfo READ runtimeInfo NOTIFY runtimeInfoChanged)
    Q_PROPERTY(QVariantList recentWorkspaces READ recentWorkspaces NOTIFY recentWorkspacesChanged)
    Q_PROPERTY(QVariantList eventLog READ eventLog NOTIFY eventLogChanged)
    Q_PROPERTY(qint64 uptimeMs READ uptimeMs NOTIFY uptimeChanged)
    Q_PROPERTY(int versionMajor READ versionMajor CONSTANT)
    Q_PROPERTY(int versionMinor READ versionMinor CONSTANT)
    Q_PROPERTY(int versionPatch READ versionPatch CONSTANT)

public:
    explicit XakcodeEngine(QObject *parent = nullptr);
    ~XakcodeEngine() override;

    QString workspacePath() const;
    void setWorkspacePath(const QString &path);

    bool initialized() const;
    void setInitialized(bool initialized);

    QVariantMap runtimeInfo() const;

    // Most-recently-used workspace list and the bounded event log, both
    // exposed as properties so QML can bind directly.
    QVariantList recentWorkspaces() const;
    QVariantList eventLog() const;
    qint64 uptimeMs() const;

    Q_INVOKABLE int versionMajor() const;
    Q_INVOKABLE int versionMinor() const;
    Q_INVOKABLE int versionPatch() const;
    Q_INVOKABLE QString versionString() const;

    // Lifecycle.
    Q_INVOKABLE void initialize(const QString &workspacePath);
    Q_INVOKABLE void shutdown();
    Q_INVOKABLE bool validateWorkspace(const QString &workspacePath) const;

    // Diagnostics.
    Q_INVOKABLE QVariantMap getSystemInfo() const;
    Q_INVOKABLE void logEvent(const QString &category, const QString &message, const QVariantMap &details = QVariantMap());
    Q_INVOKABLE void clearEventLog();
    Q_INVOKABLE QString exportEventLog() const;
    Q_INVOKABLE QVariantMap healthReport() const;

    // Workspace bookkeeping.
    Q_INVOKABLE void rememberWorkspace(const QString &path);
    Q_INVOKABLE void forgetWorkspace(const QString &path);
    Q_INVOKABLE void clearRecentWorkspaces();
    Q_INVOKABLE bool isWorkspaceValid(const QString &path) const;
    Q_INVOKABLE QString workspaceBasename() const;

    // Crash recovery: the IDE writes the open-tab set on every change and
    // reads it back on launch so an abrupt termination does not lose work.
    Q_INVOKABLE void saveSessionState(const QVariantList &tabs,
                                      const QString &activeTab,
                                      const QString &bottom,
                                      const QString &view);
    Q_INVOKABLE QVariantMap restoreSessionState() const;
    Q_INVOKABLE void clearSessionState();
    Q_INVOKABLE bool hasRecoverableSession() const;

signals:
    void workspacePathChanged();
    void initializedChanged();
    void runtimeInfoChanged();
    void recentWorkspacesChanged();
    void eventLogChanged();
    void uptimeChanged();
    void eventLogged(const QString &category, const QString &message);
    void workspaceValidated(const QString &workspacePath, bool valid);
    void initializedWithPath(const QString &workspacePath);
    void shutdownRequested();

private:
    void updateRuntimeInfo();
    void loadPersistedState();
    void persistRecentWorkspaces() const;
    void appendEvent(const QString &category,
                     const QString &message,
                     const QVariantMap &details);

    QString m_workspacePath;
    bool m_initialized;
    QVariantMap m_runtimeInfo;
    qint64 m_startTime;
    QStringList m_recentWorkspaces;
    QVariantList m_eventLog;
    QTimer *m_heartbeat;
};

} // namespace Core
} // namespace Xakcode

#endif // XAKCODE_ENGINE_H
