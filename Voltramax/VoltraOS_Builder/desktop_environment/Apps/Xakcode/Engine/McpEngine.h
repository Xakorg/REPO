#ifndef XAKCODE_MCP_ENGINE_H
#define XAKCODE_MCP_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QVariantList>
#include <QJsonObject>
#include <QJsonArray>
#include <QProcess>
#include <QTimer>
#include <QMap>
#include <QHash>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QUuid>

namespace Xakcode {
namespace Mcp {

enum TransportType {
    Stdio = 0,
    Http = 1,
    Sse = 2
};

struct ServerConfig {
    QString id;
    QString name;
    TransportType transport;
    QString command;
    QStringList args;
    QVariantMap env;
    QString url;
    bool enabled;
    bool connected;
};

class McpEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QVariantList servers READ servers NOTIFY serversChanged)
    Q_PROPERTY(int connectedCount READ connectedCount NOTIFY connectedCountChanged)
    Q_PROPERTY(bool running READ running NOTIFY runningChanged)

public:
    explicit McpEngine(QObject *parent = nullptr);
    ~McpEngine() override;

    QVariantList servers() const;
    int connectedCount() const;
    bool running() const;

    Q_INVOKABLE void addServer(const QVariantMap &config);
    Q_INVOKABLE void removeServer(const QString &id);
    Q_INVOKABLE void updateServer(const QString &id, const QVariantMap &patch);
    Q_INVOKABLE bool connectServer(const QString &id);
    Q_INVOKABLE void disconnectServer(const QString &id);
    Q_INVOKABLE void connectAll();
    Q_INVOKABLE void disconnectAll();
    Q_INVOKABLE QVariantMap serverStatus(const QString &id) const;
    Q_INVOKABLE QVariantList discoverTools(const QString &id);
    Q_INVOKABLE QVariantList listResources(const QString &id);
    Q_INVOKABLE QVariantList listPrompts(const QString &id);
    Q_INVOKABLE QString callTool(const QString &id, const QString &tool, const QVariantMap &args);
    Q_INVOKABLE QString readResource(const QString &id, const QString &uri);
    Q_INVOKABLE void loadConfig();
    Q_INVOKABLE void saveConfig();

signals:
    void serversChanged();
    void connectedCountChanged();
    void runningChanged();
    void serverConnected(const QString &id);
    void serverDisconnected(const QString &id);
    void serverError(const QString &id, const QString &message);
    void messageReceived(const QString &id, const QJsonObject &msg);
    void toolsDiscovered(const QString &id, const QVariantList &tools);
    void resourcesDiscovered(const QString &id, const QVariantList &resources);
    void promptsDiscovered(const QString &id, const QVariantList &prompts);
    void toolResult(const QString &serverId, const QString &requestId, bool ok, const QVariantMap &result);
    void resourceResult(const QString &serverId, const QString &requestId, const QVariantMap &result);

private slots:
    void onProcessReadyRead();
    void onProcessFinished();
    void onNetworkFinished(QNetworkReply *reply);

private:
    QString nextId();
    void sendJsonRpc(const QString &serverId, const QString &method, const QJsonObject &params, const QString &requestId = QString());
    void sendRaw(const QString &serverId, const QByteArray &payload);
    void handleIncoming(const QString &serverId, const QByteArray &json);
    void onMessage(const QString &serverId, const QJsonObject &msg);
    void processBuffer(const QString &serverId, QByteArray &buffer);
    void registerPending(const QString &serverId, const QString &requestId, const QString &method);
    void failPending(const QString &serverId, const QString &message);
    QMap<QString, ServerConfig> m_servers;
    QMap<QString, QProcess *> m_processes;
    QMap<QString, QByteArray> m_buffers;
    QMap<QString, qint64> m_pendingTimeout;
    QHash<QString, QPair<QString, QString>> m_pending;  // requestId -> (serverId, method)
    QHash<QString, QVariantList> m_toolCache;
    QHash<QString, QVariantList> m_resourceCache;
    QHash<QString, QVariantList> m_promptCache;
    bool m_running;
    QNetworkAccessManager m_network;
    int m_seq;
};

} // namespace Mcp
} // namespace Xakcode

#endif // XAKCODE_MCP_ENGINE_H