#include "McpEngine.h"
#include <QJsonDocument>
#include <QJsonArray>
#include <QDebug>
#include <QFile>
#include <QDir>
#include <QDateTime>
#include <QStandardPaths>
#include <QUrl>
#include <QProcessEnvironment>

namespace Xakcode {
namespace Mcp {

McpEngine::McpEngine(QObject *parent)
    : QObject(parent)
    , m_running(false)
    , m_seq(0)
{
    loadConfig();
}

McpEngine::~McpEngine()
{
    disconnectAll();
}

QVariantList McpEngine::servers() const
{
    QVariantList list;
    for (auto it = m_servers.begin(); it != m_servers.end(); ++it) {
        QVariantMap m;
        m.insert("id", it->id);
        m.insert("name", it->name);
        m.insert("transport", static_cast<int>(it->transport));
        m.insert("command", it->command);
        m.insert("args", QVariant(it->args));
        m.insert("url", it->url);
        m.insert("enabled", it->enabled);
        m.insert("connected", it->connected);
        list.append(m);
    }
    return list;
}

int McpEngine::connectedCount() const
{
    int count = 0;
    for (auto it = m_servers.begin(); it != m_servers.end(); ++it) {
        if (it->connected) {
            ++count;
        }
    }
    return count;
}

bool McpEngine::running() const
{
    return m_running;
}

void McpEngine::addServer(const QVariantMap &config)
{
    ServerConfig sc;
    sc.id = config.value("id").toString();
    if (sc.id.isEmpty()) {
        sc.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    }
    sc.name = config.value("name", sc.id).toString();
    sc.transport = static_cast<TransportType>(config.value("transport", 0).toInt());
    sc.command = config.value("command").toString();
    sc.args = config.value("args").toStringList();
    sc.env = config.value("env").toMap();
    sc.url = config.value("url").toString();
    sc.enabled = config.value("enabled", true).toBool();
    sc.connected = false;
    m_servers[sc.id] = sc;
    saveConfig();
    emit serversChanged();
    emit connectedCountChanged();
}

void McpEngine::removeServer(const QString &id)
{
    if (!m_servers.contains(id)) {
        return;
    }
    disconnectServer(id);
    m_servers.remove(id);
    saveConfig();
    emit serversChanged();
    emit connectedCountChanged();
}

void McpEngine::updateServer(const QString &id, const QVariantMap &patch)
{
    if (!m_servers.contains(id)) {
        return;
    }
    ServerConfig &sc = m_servers[id];
    if (patch.contains("name")) sc.name = patch.value("name").toString();
    if (patch.contains("transport")) sc.transport = static_cast<TransportType>(patch.value("transport").toInt());
    if (patch.contains("command")) sc.command = patch.value("command").toString();
    if (patch.contains("args")) sc.args = patch.value("args").toStringList();
    if (patch.contains("url")) sc.url = patch.value("url").toString();
    if (patch.contains("enabled")) sc.enabled = patch.value("enabled").toBool();
    saveConfig();
    emit serversChanged();
}

bool McpEngine::connectServer(const QString &id)
{
    if (!m_servers.contains(id)) {
        emit serverError(id, "Unknown server");
        return false;
    }
    ServerConfig &sc = m_servers[id];
    if (sc.connected) {
        return true;
    }
    if (sc.transport == Stdio) {
        if (sc.command.isEmpty()) {
            emit serverError(id, "No command configured for stdio server");
            return false;
        }
        QProcess *proc = new QProcess(this);
        proc->setProcessChannelMode(QProcess::SeparateChannels);
        if (!sc.env.isEmpty()) {
            QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
            for (auto it = sc.env.begin(); it != sc.env.end(); ++it) {
                env.insert(it.key(), it.value().toString());
            }
            proc->setProcessEnvironment(env);
        }
        proc->setProgram(sc.command);
        proc->setArguments(sc.args);
        connect(proc, &QProcess::readyReadStandardOutput, this, &McpEngine::onProcessReadyRead);
        connect(proc, &QProcess::readyReadStandardError, this, &McpEngine::onProcessReadyRead);
        connect(proc, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished),
                this, &McpEngine::onProcessFinished);
        connect(proc, &QProcess::errorOccurred, this, [this, id](QProcess::ProcessError e) {
            if (e == QProcess::FailedToStart) {
                emit serverError(id, "Failed to start MCP server process");
            }
        });
        proc->start();
        QByteArray init;
        QByteArray payload = QJsonDocument(QJsonObject{
            {"jsonrpc", "2.0"},
            {"id", nextId().toUtf8()},
            {"method", "initialize"},
            {"params", QJsonObject{{"protocolVersion", "2024-11-05"},
                                   {"capabilities", QJsonObject()},
                                   {"clientInfo", QJsonObject{{"name", "Xakcode IDE"}, {"version", "1.0.0"}}}}
            }
        }).toJson(QJsonDocument::Compact);
        m_processes.insert(id, proc);
        m_buffers.insert(id, QByteArray());
        sc.connected = true;
        emit connectedCountChanged();
        // Wait for process start before writing
        QTimer::singleShot(250, this, [this, id, payload]() {
            QProcess *p = m_processes.value(id);
            if (p && p->state() == QProcess::Running) {
                p->write(payload + "\n");
            }
        });
        emit serverConnected(id);
        return true;
    }
    if (sc.transport == Http || sc.transport == Sse) {
        if (sc.url.isEmpty()) {
            emit serverError(id, "No URL configured for HTTP/SSE server");
            return false;
        }
        sc.connected = true;
        emit connectedCountChanged();
        emit serverConnected(id);
        discoverTools(id);
        return true;
    }
    emit serverError(id, "Unsupported transport");
    return false;
}

void McpEngine::disconnectServer(const QString &id)
{
    if (!m_servers.contains(id)) {
        return;
    }
    if (m_servers[id].connected) {
        m_servers[id].connected = false;
        emit connectedCountChanged();
    }
    if (m_processes.contains(id)) {
        QProcess *proc = m_processes.take(id);
        if (proc->state() != QProcess::NotRunning) {
            proc->terminate();
            if (!proc->waitForFinished(1500)) {
                proc->kill();
            }
        }
        proc->deleteLater();
    }
    m_buffers.remove(id);
    failPending(id, "Server disconnected");
    emit serverDisconnected(id);
}

void McpEngine::connectAll()
{
    bool any = false;
    for (auto it = m_servers.begin(); it != m_servers.end(); ++it) {
        if (it->enabled && connectServer(it->id)) {
            any = true;
        }
    }
    if (any) {
        m_running = true;
        emit runningChanged();
    }
}

void McpEngine::disconnectAll()
{
    QStringList ids = m_servers.keys();
    for (const auto &id : ids) {
        disconnectServer(id);
    }
    m_running = false;
    emit runningChanged();
}

QVariantMap McpEngine::serverStatus(const QString &id) const
{
    QVariantMap m;
    if (m_servers.contains(id)) {
        m.insert("connected", m_servers[id].connected);
        m.insert("enabled", m_servers[id].enabled);
        m.insert("transport", static_cast<int>(m_servers[id].transport));
        m.insert("name", m_servers[id].name);
    }
    return m;
}

QVariantList McpEngine::discoverTools(const QString &id)
{
    if (m_toolCache.contains(id)) {
        return m_toolCache.value(id);
    }
    if (!m_servers.contains(id) || !m_servers[id].connected) {
        return QVariantList();
    }
    sendJsonRpc(id, "tools/list", QJsonObject());
    return QVariantList();
}

QVariantList McpEngine::listResources(const QString &id)
{
    if (m_resourceCache.contains(id)) {
        return m_resourceCache.value(id);
    }
    if (!m_servers.contains(id) || !m_servers[id].connected) {
        return QVariantList();
    }
    sendJsonRpc(id, "resources/list", QJsonObject());
    return QVariantList();
}

QVariantList McpEngine::listPrompts(const QString &id)
{
    if (m_promptCache.contains(id)) {
        return m_promptCache.value(id);
    }
    if (!m_servers.contains(id) || !m_servers[id].connected) {
        return QVariantList();
    }
    sendJsonRpc(id, "prompts/list", QJsonObject());
    return QVariantList();
}

QString McpEngine::callTool(const QString &id, const QString &tool, const QVariantMap &args)
{
    QString requestId = nextId();
    if (!m_servers.contains(id) || !m_servers[id].connected) {
        emit toolResult(id, requestId, false, QVariantMap{{"error", "Server not connected"}});
        return requestId;
    }
    QJsonObject params;
    params.insert("name", tool);
    QJsonObject arguments;
    for (auto it = args.begin(); it != args.end(); ++it) {
        arguments.insert(it.key(), QJsonValue::fromVariant(it.value()));
    }
    params.insert("arguments", arguments);
    sendJsonRpc(id, "tools/call", params, requestId);
    return requestId;
}

QString McpEngine::readResource(const QString &id, const QString &uri)
{
    QString requestId = nextId();
    if (!m_servers.contains(id) || !m_servers[id].connected) {
        emit resourceResult(id, requestId, QVariantMap{{"error", "Server not connected"}});
        return requestId;
    }
    QJsonObject params;
    params.insert("uri", uri);
    sendJsonRpc(id, "resources/read", params, requestId);
    return requestId;
}

void McpEngine::loadConfig()
{
    QString path = QStandardPaths::writableLocation(QStandardPaths::AppConfigLocation);
    QDir().mkpath(path);
    QFile file(QDir(path).filePath("mcp-servers.json"));
    if (!file.open(QIODevice::ReadOnly)) {
        return;
    }
    QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
    file.close();
    if (!doc.isArray()) {
        return;
    }
    QJsonArray array = doc.array();
    m_servers.clear();
    for (const auto &val : array) {
        QJsonObject obj = val.toObject();
        ServerConfig sc;
        sc.id = obj.value("id").toString();
        sc.name = obj.value("name").toString();
        sc.transport = static_cast<TransportType>(obj.value("transport").toInt(0));
        sc.command = obj.value("command").toString();
        QJsonArray argsArr = obj.value("args").toArray();
        for (const auto &arg : argsArr) {
            sc.args.append(arg.toString());
        }
        sc.url = obj.value("url").toString();
        sc.enabled = obj.value("enabled", true).toBool();
        sc.connected = false;
        m_servers[sc.id] = sc;
    }
    emit serversChanged();
    emit connectedCountChanged();
}

void McpEngine::saveConfig()
{
    QString path = QStandardPaths::writableLocation(QStandardPaths::AppConfigLocation);
    QDir().mkpath(path);
    QJsonArray array;
    for (auto it = m_servers.begin(); it != m_servers.end(); ++it) {
        QJsonObject obj;
        obj.insert("id", it->id);
        obj.insert("name", it->name);
        obj.insert("transport", static_cast<int>(it->transport));
        obj.insert("command", it->command);
        obj.insert("url", it->url);
        obj.insert("enabled", it->enabled);
        QJsonArray argsArr;
        for (const auto &arg : it->args) {
            argsArr.append(arg);
        }
        obj.insert("args", argsArr);
        array.append(obj);
    }
    QFile file(QDir(path).filePath("mcp-servers.json"));
    if (file.open(QIODevice::WriteOnly)) {
        file.write(QJsonDocument(array).toJson(QJsonDocument::Indented));
        file.close();
    }
}

void McpEngine::onProcessReadyRead()
{
    QProcess *proc = qobject_cast<QProcess *>(sender());
    if (!proc) {
        return;
    }
    QString serverId;
    for (auto it = m_processes.begin(); it != m_processes.end(); ++it) {
        if (it.value() == proc) {
            serverId = it.key();
            break;
        }
    }
    if (serverId.isEmpty()) {
        return;
    }
    QByteArray data = proc->readAllStandardOutput();
    if (!data.isEmpty()) {
        m_buffers[serverId].append(data);
        QByteArray buffer = m_buffers[serverId];
        processBuffer(serverId, buffer);
        m_buffers[serverId] = buffer;
    }
    QByteArray err = proc->readAllStandardError();
    if (!err.isEmpty()) {
        qDebug() << "[Xakcode MCP]" << serverId << "stderr:" << QString::fromUtf8(err).trimmed();
    }
}

void McpEngine::processBuffer(const QString &serverId, QByteArray &buffer)
{
    while (true) {
        int headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) {
            QString text = QString::fromUtf8(buffer);
            int nl = text.indexOf("\n\n");
            if (nl >= 0) {
                QString headers = text.left(nl);
                if (headers.startsWith("{")) {
                    // Plain newline-delimited JSON (no content-length framing)
                    QByteArray line = text.left(nl).toUtf8();
                    buffer.remove(0, nl + 2);
                    handleIncoming(serverId, line);
                    continue;
                }
            }
            return;
        }
        QString headerBlock = QString::fromUtf8(buffer.left(headerEnd));
        int contentLength = -1;
        const QStringList headerLines = headerBlock.split("\r\n");
        for (const QString &h : headerLines) {
            if (h.startsWith("Content-Length:")) {
                contentLength = h.section(':', 1).trimmed().toInt();
            }
        }
        if (contentLength < 0) {
            return;
        }
        int payloadStart = headerEnd + 4;
        if (buffer.size() < payloadStart + contentLength) {
            return;
        }
        QByteArray payload = buffer.mid(payloadStart, contentLength);
        buffer.remove(0, payloadStart + contentLength);
        handleIncoming(serverId, payload);
    }
}

void McpEngine::handleIncoming(const QString &serverId, const QByteArray &json)
{
    QJsonDocument doc = QJsonDocument::fromJson(json);
    if (!doc.isObject()) {
        return;
    }
    onMessage(serverId, doc.object());
}

void McpEngine::onMessage(const QString &serverId, const QJsonObject &msg)
{
    emit messageReceived(serverId, msg);
    if (msg.contains("id")) {
        QString requestId = msg.value("id").toVariant().toString();
        if (msg.contains("error")) {
            QJsonObject err = msg.value("error").toObject();
            failPending(serverId, err.value("message").toString("MCP error"));
            return;
        }
        QJsonValue resultVal = msg.value("result");
        if (resultVal.isObject()) {
            QJsonObject result = resultVal.toObject();
            if (m_pending.contains(requestId)) {
                auto pair = m_pending.value(requestId);
                QString method = pair.second;
                if (method == "tools/list") {
                    QVariantList tools;
                    for (const auto &t : result.value("tools").toArray()) {
                        QJsonObject tool = t.toObject();
                        QVariantMap m;
                        m.insert("name", tool.value("name").toString());
                        m.insert("description", tool.value("description").toString());
                        m.insert("schema", tool.value("inputSchema").toObject().toVariantMap());
                        tools.append(m);
                    }
                    m_toolCache[serverId] = tools;
                    emit toolsDiscovered(serverId, tools);
                } else if (method == "resources/list") {
                    QVariantList resources;
                    for (const auto &r : result.value("resources").toArray()) {
                        QJsonObject res = r.toObject();
                        QVariantMap m;
                        m.insert("uri", res.value("uri").toString());
                        m.insert("name", res.value("name").toString());
                        m.insert("description", res.value("description").toString());
                        resources.append(m);
                    }
                    m_resourceCache[serverId] = resources;
                    emit resourcesDiscovered(serverId, resources);
                } else if (method == "prompts/list") {
                    QVariantList prompts;
                    for (const auto &p : result.value("prompts").toArray()) {
                        QJsonObject pr = p.toObject();
                        QVariantMap m;
                        m.insert("name", pr.value("name").toString());
                        m.insert("description", pr.value("description").toString());
                        prompts.append(m);
                    }
                    m_promptCache[serverId] = prompts;
                    emit promptsDiscovered(serverId, prompts);
                } else if (method == "tools/call") {
                    emit toolResult(serverId, requestId, true, result.toVariantMap());
                } else if (method == "resources/read") {
                    emit resourceResult(serverId, requestId, result.toVariantMap());
                }
                m_pending.remove(requestId);
                m_pendingTimeout.remove(requestId);
            }
        }
    } else if (msg.contains("method")) {
        // Server-initiated notification
        if (msg.value("method") == "notifications/message") {
            QJsonObject params = msg.value("params").toObject();
            emit serverError(serverId, params.value("message").toString("notification"));
        }
    }
}

void McpEngine::onProcessFinished()
{
    QProcess *proc = qobject_cast<QProcess *>(sender());
    if (!proc) {
        return;
    }
    for (auto it = m_processes.begin(); it != m_processes.end(); ++it) {
        if (it.value() == proc) {
            QString id = it.key();
            m_processes.remove(id);
            m_buffers.remove(id);
            m_servers[id].connected = false;
            failPending(id, "Server process exited");
            emit connectedCountChanged();
            emit serverDisconnected(id);
            break;
        }
    }
    proc->deleteLater();
}

void McpEngine::onNetworkFinished(QNetworkReply *reply)
{
    reply->deleteLater();
    QString serverId = reply->property("serverId").toString();
    QString requestId = reply->property("requestId").toString();
    QString method = reply->property("method").toString();
    if (reply->error() != QNetworkReply::NoError) {
        emit serverError(serverId, reply->errorString());
        return;
    }
    QByteArray body = reply->readAll();
    QString text = QString::fromUtf8(body);
    if (method == "tools/list" && serverId.contains("sse")) {
        // SSE stream: parse each data line
        const QStringList lines = text.split("\n");
        for (const QString &line : lines) {
            if (line.startsWith("data: ")) {
                QJsonDocument doc = QJsonDocument::fromJson(line.mid(6).toUtf8());
                if (doc.isObject()) {
                    onMessage(serverId, doc.object());
                }
            }
        }
        return;
    }
    QJsonDocument doc = QJsonDocument::fromJson(body);
    if (doc.isObject()) {
        QJsonObject obj = doc.object();
        if (obj.contains("result") || obj.contains("error")) {
            obj.insert("id", requestId);
            onMessage(serverId, obj);
        }
    }
}

QString McpEngine::nextId()
{
    return QString::number(++m_seq * 7 + 1);
}

void McpEngine::sendJsonRpc(const QString &serverId, const QString &method, const QJsonObject &params, const QString &requestId)
{
    QString rid = requestId.isEmpty() ? nextId() : requestId;
    ServerConfig &sc = m_servers[serverId];
    QJsonObject msg;
    msg.insert("jsonrpc", "2.0");
    msg.insert("id", rid);
    msg.insert("method", method);
    if (!params.isEmpty()) {
        msg.insert("params", params);
    }
    QByteArray payload = QJsonDocument(msg).toJson(QJsonDocument::Compact);
    if (sc.transport == Stdio) {
        QProcess *proc = m_processes.value(serverId);
        if (!proc || proc->state() != QProcess::Running) {
            emit serverError(serverId, "Server not running");
            return;
        }
        sendRaw(serverId, payload);
    } else if (sc.transport == Http) {
        QNetworkRequest request(QUrl(sc.url));
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        QNetworkReply *reply = m_network.post(request, payload);
        reply->setProperty("serverId", serverId);
        reply->setProperty("requestId", rid);
        reply->setProperty("method", method);
        connect(reply, &QNetworkReply::finished, this, &McpEngine::onNetworkFinished);
    } else if (sc.transport == Sse) {
        QNetworkRequest request(QUrl(sc.url));
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        request.setRawHeader("Accept", "text/event-stream");
        QNetworkReply *reply = m_network.post(request, payload);
        reply->setProperty("serverId", serverId + "-sse");
        reply->setProperty("requestId", rid);
        reply->setProperty("method", method);
        connect(reply, &QNetworkReply::finished, this, &McpEngine::onNetworkFinished);
    }
    registerPending(serverId, rid, method);
}

void McpEngine::sendRaw(const QString &serverId, const QByteArray &payload)
{
    QProcess *proc = m_processes.value(serverId);
    if (!proc) {
        return;
    }
    QByteArray framing = "Content-Length: " + QByteArray::number(payload.size()) + "\r\n\r\n" + payload;
    proc->write(framing);
    proc->flush();
}

void McpEngine::registerPending(const QString &serverId, const QString &requestId, const QString &method)
{
    m_pending.insert(requestId, QPair<QString, QString>(serverId, method));
    m_pendingTimeout.insert(requestId, QDateTime::currentMSecsSinceEpoch());
    QTimer::singleShot(30000, this, [this, requestId]() {
        if (m_pending.contains(requestId)) {
            auto pair = m_pending.value(requestId);
            m_pending.remove(requestId);
            m_pendingTimeout.remove(requestId);
            emit serverError(pair.first, QString("Request timed out: %1").arg(pair.second));
        }
    });
}

void McpEngine::failPending(const QString &serverId, const QString &message)
{
    QStringList toRemove;
    for (auto it = m_pending.begin(); it != m_pending.end(); ++it) {
        if (it->first == serverId) {
            QString method = it->second;
            QString rid = it.key();
            toRemove.append(rid);
            if (method == "tools/call") {
                emit toolResult(serverId, rid, false, QVariantMap{{"error", message}});
            } else if (method == "resources/read") {
                emit resourceResult(serverId, rid, QVariantMap{{"error", message}});
            }
        }
    }
    for (const QString &rid : toRemove) {
        m_pending.remove(rid);
        m_pendingTimeout.remove(rid);
    }
}

} // namespace Mcp
} // namespace Xakcode