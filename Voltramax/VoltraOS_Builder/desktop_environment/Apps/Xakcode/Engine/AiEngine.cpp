#include "AiEngine.h"
#include <QUuid>
#include <QDateTime>
#include <QDebug>
#include <QJsonDocument>
#include <QSettings>
#include <QRegularExpression>
#include <QUrlQuery>
#include <algorithm>

namespace Xakcode {
namespace Ai {

AiEngine::AiEngine(QObject *parent)
    : QObject(parent)
    , m_activeSessionId(QString())
    , m_activeMode(Mode::Ask)
    , m_streaming(false)
    , m_maxSteps(10)
    , m_runningAgent(false)
    , m_model(QStringLiteral("gemini-2.5-flash"))
{
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    m_apiKey = settings.value("ai/apiKey").toString();
    QString storedModel = settings.value("ai/model").toString();
    if (!storedModel.isEmpty()) {
        m_model = storedModel;
    }
    m_maxSteps = settings.value("ai/maxSteps", 10).toInt();
    newSession(0);
}

AiEngine::~AiEngine()
{
    stopStreaming();
    stopAgent();
}

QVariantList AiEngine::sessions() const
{
    QVariantList list;
    QList<ChatSession> sorted = m_sessions.values();
    std::sort(sorted.begin(), sorted.end(), [](const ChatSession &a, const ChatSession &b) {
        if (a.pinned != b.pinned) {
            return a.pinned;
        }
        return a.updatedAt > b.updatedAt;
    });
    for (auto &s : sorted) {
        QVariantMap m;
        m.insert("id", s.id);
        m.insert("title", s.title);
        m.insert("mode", static_cast<int>(s.mode));
        m.insert("busy", s.busy);
        m.insert("pinned", s.pinned);
        m.insert("archived", s.archived);
        m.insert("createdAt", s.createdAt);
        m.insert("updatedAt", s.updatedAt);
        m.insert("messageCount", s.messages.size());
        list.append(m);
    }
    return list;
}

QString AiEngine::activeSessionId() const
{
    return m_activeSessionId;
}

void AiEngine::setActiveSessionId(const QString &id)
{
    if (m_activeSessionId == id) {
        return;
    }
    m_activeSessionId = id;
    emit activeSessionIdChanged();
}

int AiEngine::activeMode() const
{
    return static_cast<int>(m_activeMode);
}

void AiEngine::setActiveMode(int mode)
{
    if (static_cast<int>(m_activeMode) == mode) {
        return;
    }
    m_activeMode = static_cast<Mode>(mode);
    emit activeModeChanged();
}

bool AiEngine::streaming() const
{
    return m_streaming;
}

int AiEngine::maxSteps() const
{
    return m_maxSteps;
}

void AiEngine::setMaxSteps(int steps)
{
    if (steps < 1) {
        steps = 1;
    }
    if (m_maxSteps == steps) {
        return;
    }
    m_maxSteps = steps;
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    settings.setValue("ai/maxSteps", m_maxSteps);
    emit maxStepsChanged();
}

bool AiEngine::runningAgent() const
{
    return m_runningAgent;
}

QString AiEngine::model() const
{
    return m_model;
}

void AiEngine::setModel(const QString &model)
{
    if (m_model == model) {
        return;
    }
    m_model = model;
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    settings.setValue("ai/model", m_model);
    emit modelChanged();
}

QString AiEngine::newSession(int mode)
{
    ChatSession s;
    s.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    s.title = tr("Chat %1").arg(m_sessions.size() + 1);
    s.mode = static_cast<Mode>(mode);
    s.busy = false;
    s.pinned = false;
    s.archived = false;
    s.createdAt = QDateTime::currentMSecsSinceEpoch();
    s.updatedAt = s.createdAt;
    ChatMessage system;
    system.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    system.role = "system";
    system.content = systemPromptForMode(s.mode);
    system.timestamp = s.createdAt;
    s.messages.append(system);
    m_sessions[s.id] = s;
    m_activeSessionId = s.id;
    emit sessionsChanged();
    emit activeSessionIdChanged();
    return s.id;
}

void AiEngine::deleteSession(const QString &id)
{
    m_sessions.remove(id);
    if (m_activeSessionId == id && !m_sessions.isEmpty()) {
        m_activeSessionId = m_sessions.firstKey();
        emit activeSessionIdChanged();
    }
    emit sessionsChanged();
}

void AiEngine::renameSession(const QString &id, const QString &title)
{
    if (m_sessions.contains(id)) {
        m_sessions[id].title = title;
        m_sessions[id].updatedAt = QDateTime::currentMSecsSinceEpoch();
        emit sessionsChanged();
    }
}

void AiEngine::pinSession(const QString &id, bool pinned)
{
    if (m_sessions.contains(id)) {
        m_sessions[id].pinned = pinned;
        m_sessions[id].updatedAt = QDateTime::currentMSecsSinceEpoch();
        emit sessionsChanged();
    }
}

void AiEngine::archiveSession(const QString &id, bool archived)
{
    if (m_sessions.contains(id)) {
        m_sessions[id].archived = archived;
        m_sessions[id].updatedAt = QDateTime::currentMSecsSinceEpoch();
        emit sessionsChanged();
    }
}

void AiEngine::selectSession(const QString &id)
{
    if (m_sessions.contains(id) && m_activeSessionId != id) {
        m_activeSessionId = id;
        emit activeSessionIdChanged();
    }
}

void AiEngine::sendMessage(const QString &sessionId, const QString &text)
{
    if (text.trimmed().isEmpty()) {
        return;
    }
    if (!m_sessions.contains(sessionId)) {
        emit error("Unknown session");
        return;
    }
    appendUserMessage(sessionId, text);
    m_sessions[sessionId].busy = true;
    m_sessions[sessionId].updatedAt = QDateTime::currentMSecsSinceEpoch();
    emit sessionsChanged();
    startStream(sessionId, text, false);
}

void AiEngine::stopStreaming()
{
    m_streaming = false;
    emit streamingChanged();
    for (auto it = m_pendingSession.begin(); it != m_pendingSession.end(); ++it) {
        QNetworkReply *reply = it.key();
        reply->abort();
        reply->deleteLater();
    }
    m_pendingSession.clear();
    for (auto it = m_sessions.begin(); it != m_sessions.end(); ++it) {
        it->busy = false;
    }
    emit sessionsChanged();
}

void AiEngine::runAgent(const QString &sessionId, const QString &prompt)
{
    if (prompt.trimmed().isEmpty()) {
        return;
    }
    if (!m_sessions.contains(sessionId)) {
        emit error("Unknown session");
        return;
    }
    appendUserMessage(sessionId, prompt);
    m_runningAgent = true;
    m_agentActiveSessions.insert(sessionId);
    m_agentStepCount[sessionId] = 0;
    emit runningAgentChanged();
    m_sessions[sessionId].busy = true;
    emit sessionsChanged();
    startStream(sessionId, prompt, true);
}

void AiEngine::stopAgent()
{
    m_runningAgent = false;
    m_agentActiveSessions.clear();
    m_agentStepCount.clear();
    emit runningAgentChanged();
}

QVariantMap AiEngine::getSession(const QString &id) const
{
    QVariantMap m;
    if (m_sessions.contains(id)) {
        const auto &s = m_sessions[id];
        m.insert("id", s.id);
        m.insert("title", s.title);
        m.insert("mode", static_cast<int>(s.mode));
        m.insert("busy", s.busy);
        m.insert("pinned", s.pinned);
        m.insert("archived", s.archived);
        m.insert("messageCount", s.messages.size());
    }
    return m;
}

void AiEngine::clearSession(const QString &id)
{
    if (m_sessions.contains(id)) {
        m_sessions[id].messages.clear();
        m_sessions[id].updatedAt = QDateTime::currentMSecsSinceEpoch();
        emit sessionsChanged();
    }
}

QVariantList AiEngine::messages(const QString &sessionId) const
{
    QVariantList list;
    if (m_sessions.contains(sessionId)) {
        for (const auto &msg : m_sessions[sessionId].messages) {
            QVariantMap m;
            m.insert("id", msg.id);
            m.insert("role", msg.role);
            m.insert("content", msg.content);
            m.insert("timestamp", msg.timestamp);
            list.append(m);
        }
    }
    return list;
}

QStringList AiEngine::modeNames() const
{
    return { "Ask", "Edit", "Agent", "Review", "Refactor", "Test", "Explain", "Commit-message", "Doc" };
}

QString AiEngine::modeName(int mode) const
{
    auto names = modeNames();
    if (mode >= 0 && mode < names.size()) {
        return names.at(mode);
    }
    return "Ask";
}

void AiEngine::setApiKey(const QString &key)
{
    m_apiKey = key.trimmed();
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    if (m_apiKey.isEmpty()) {
        settings.remove("ai/apiKey");
    } else {
        settings.setValue("ai/apiKey", m_apiKey);
    }
}

bool AiEngine::hasApiKey() const
{
    return !m_apiKey.isEmpty();
}

QString AiEngine::systemPrompt(int mode) const
{
    if (mode < 0 || mode > static_cast<int>(Mode::Doc)) {
        mode = 0;
    }
    return systemPromptForMode(static_cast<Mode>(mode));
}

QString AiEngine::systemPromptForMode(Mode mode) const
{
    switch (mode) {
    case Mode::Edit:
        return "You are the Edit assistant in the Xakcode IDE. Produce precise edit instructions "
               "or apply edits to the open file. Be surgical, avoid unrelated changes.";
    case Mode::Agent:
        return "You are the Agent mode of the Xakcode IDE. Work toward the user goal step by step. "
               "Each step is one model call; state exactly what changed and what you verified. "
               "Stop when the goal is reached and summarize.";
    case Mode::Review:
        return "You are a code reviewer for the Xakcode IDE. Point out bugs, security issues, and "
               "style problems with severity levels and line references.";
    case Mode::Refactor:
        return "You are a refactoring assistant. Propose minimal, behavior-preserving refactors "
               "with before/after snippets.";
    case Mode::Test:
        return "You are a testing assistant. Generate real test cases with assertions covering "
               "edge cases and failure modes.";
    case Mode::Explain:
        return "You are an explanatory assistant. Explain code clearly with structure, invariants, "
               "and tradeoffs.";
    case Mode::CommitMessage:
        return "You are a commit message writer. Produce concise conventional commit messages "
               "from the given diff summary. Output only the message.";
    case Mode::Doc:
        return "You are a documentation assistant. Produce clear markdown docs with examples.";
    case Mode::Ask:
    default:
        return "You are the Ask assistant in the Xakcode IDE. Answer questions about the codebase "
               "and programming precisely and concisely.";
    }
}

QJsonArray AiEngine::buildContents(const QString &sessionId, const QString &userText) const
{
    QJsonArray contents;
    if (!m_sessions.contains(sessionId)) {
        return contents;
    }
    const auto &session = m_sessions[sessionId];
    for (const auto &msg : session.messages) {
        if (msg.role == "system") {
            continue;
        }
        if (msg.content.trimmed().isEmpty()) {
            continue;
        }
        QJsonObject part;
        part.insert("text", msg.content);
        QJsonObject content;
        content.insert("role", msg.role == "assistant" ? "model" : "user");
        content.insert("parts", QJsonArray() << part);
        contents.append(content);
    }
    if (!userText.isEmpty()) {
        QJsonObject part;
        part.insert("text", userText);
        QJsonObject content;
        content.insert("role", "user");
        content.insert("parts", QJsonArray() << part);
        contents.append(content);
    }
    return contents;
}

void AiEngine::startStream(const QString &sessionId, const QString &prompt, bool agentStep)
{
    if (m_apiKey.isEmpty()) {
        appendAssistantMessage(sessionId, "No Gemini API key configured. Set one in Settings (AI section) to enable responses.");
        m_sessions[sessionId].busy = false;
        emit sessionsChanged();
        if (agentStep) {
            m_agentActiveSessions.remove(sessionId);
            if (m_agentActiveSessions.isEmpty()) {
                m_runningAgent = false;
                emit runningAgentChanged();
            }
            emit agentComplete(sessionId);
        }
        emit streamingComplete(sessionId);
        return;
    }
    QUrl url(QString("https://generativelanguage.googleapis.com/v1beta/models/%1:streamGenerateContent?alt=sse")
             .arg(QUrl::toPercentEncoding(m_model)));
    QUrlQuery query;
    query.addQueryItem("key", m_apiKey);
    url.setQuery(query);
    QNetworkRequest request(url);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    request.setRawHeader("Accept", "text/event-stream");

    ChatMessage sys;
    sys.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    sys.role = "system";
    sys.content = systemPromptForMode(m_sessions[sessionId].mode);
    sys.timestamp = QDateTime::currentMSecsSinceEpoch();

    QJsonObject body;
    body.insert("systemInstruction", QJsonObject{
        {"parts", QJsonArray() << QJsonObject{{"text", sys.content}}}
    });
    body.insert("contents", buildContents(sessionId, prompt));
    QJsonObject genConfig;
    genConfig.insert("temperature", agentStep ? 0.7 : 0.4);
    genConfig.insert("maxOutputTokens", 4096);
    body.insert("generationConfig", genConfig);

    qDebug() << "[Xakcode AI] POST" << url.toString(QUrl::RemoveQuery);
    QNetworkReply *reply = m_network.post(request, QJsonDocument(body).toJson(QJsonDocument::Compact));
    m_pendingSession.insert(reply, sessionId);
    m_pendingAccumulator.insert(sessionId, QString());
    m_streaming = true;
    emit streamingChanged();
    connect(reply, &QNetworkReply::readyRead, this, [this, reply, sessionId, agentStep]() {
        QByteArray chunk = reply->readAll();
        m_pendingAccumulator[sessionId] += QString::fromUtf8(chunk);
        // Process complete SSE events
        QString buffer = m_pendingAccumulator[sessionId];
        int index = 0;
        while ((index = buffer.indexOf("\n", index)) != -1) {
            QString line = buffer.left(index).trimmed();
            buffer.remove(0, index + 1);
            if (line.startsWith("data: ")) {
                parseSseLine(sessionId, line.mid(6), agentStep, m_agentStepCount.value(sessionId, 0));
            }
        }
        m_pendingAccumulator[sessionId] = buffer;
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, sessionId, agentStep]() {
        handleReplyFinished(reply, sessionId, agentStep);
    });
}

void AiEngine::handleReplyFinished(QNetworkReply *reply, const QString &sessionId, bool agentStep)
{
    reply->deleteLater();
    QNetworkReply::NetworkError err = reply->error();
    QByteArray raw = reply->readAll();
    if (err != QNetworkReply::NoError) {
        QString detail = QString::fromUtf8(raw);
        QJsonDocument doc = QJsonDocument::fromJson(detail.toUtf8());
        QString msg = reply->errorString();
        if (doc.isObject()) {
            msg = doc.object().value("error").toObject().value("message").toString(msg);
        }
        m_pendingAccumulator.remove(sessionId);
        appendAssistantMessage(sessionId, QString("Error: %1").arg(msg));
        emit error(msg);
    } else {
        // Flush any trailing SSE events that did not end with a newline.
        QString buffer = m_pendingAccumulator.value(sessionId);
        if (buffer.startsWith("data: ")) {
            parseSseLine(sessionId, buffer.mid(6), agentStep, m_agentStepCount.value(sessionId, 0));
        }
        m_pendingAccumulator.remove(sessionId);
    }
    m_pendingSession.remove(reply);
    if (m_pendingSession.isEmpty()) {
        m_streaming = false;
        emit streamingChanged();
    }
    m_sessions[sessionId].busy = false;
    m_sessions[sessionId].updatedAt = QDateTime::currentMSecsSinceEpoch();
    emit sessionsChanged();
    emit streamingComplete(sessionId);

    if (agentStep) {
        int step = m_agentStepCount.value(sessionId, 0);
        m_agentStepCount[sessionId] = step + 1;
        emit agentStep(sessionId, QVariantMap{{"step", step + 1}, {"sessionId", sessionId}});
        if (step + 1 < m_maxSteps && m_agentActiveSessions.contains(sessionId)) {
            QTimer::singleShot(150, this, [this, sessionId]() {
                startStream(sessionId, QString(), true);
            });
        } else {
            m_agentActiveSessions.remove(sessionId);
            if (m_agentActiveSessions.isEmpty()) {
                m_runningAgent = false;
                emit runningAgentChanged();
            }
            emit agentComplete(sessionId);
        }
    }
}

void AiEngine::parseSseLine(const QString &sessionId, const QString &line, bool agentStep, int stepIndex)
{
    Q_UNUSED(agentStep);
    Q_UNUSED(stepIndex);
    QJsonDocument doc = QJsonDocument::fromJson(line.toUtf8());
    if (!doc.isObject()) {
        return;
    }
    QJsonObject obj = doc.object();
    if (obj.contains("error")) {
        QJsonObject err = obj.value("error").toObject();
        appendAssistantMessage(sessionId, QString("Error: %1").arg(err.value("message").toString("unknown")));
        return;
    }
    QJsonArray candidates = obj.value("candidates").toArray();
    if (candidates.isEmpty()) {
        return;
    }
    QJsonObject candidate = candidates.first().toObject();
    QJsonObject content = candidate.value("content").toObject();
    QJsonArray parts = content.value("parts").toArray();
    for (const auto &partVal : parts) {
        QJsonObject part = partVal.toObject();
        QString text = part.value("text").toString();
        if (!text.isEmpty()) {
            if (!m_pendingAccumulator.contains(sessionId)) {
                m_pendingAccumulator.insert(sessionId, text);
            }
            m_pendingAccumulator[sessionId] += text;
            emit streamingDelta(sessionId, text);
        }
    }
}

void AiEngine::appendAssistantMessage(const QString &sessionId, const QString &content)
{
    if (!m_sessions.contains(sessionId) || content.trimmed().isEmpty()) {
        return;
    }
    ChatMessage msg;
    msg.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    msg.role = "assistant";
    msg.content = content;
    msg.timestamp = QDateTime::currentMSecsSinceEpoch();
    m_sessions[sessionId].messages.append(msg);
    m_sessions[sessionId].updatedAt = msg.timestamp;
    emit messageReceived(sessionId, QVariantMap{
        {"id", msg.id}, {"role", msg.role}, {"content", msg.content}, {"timestamp", msg.timestamp}
    });
    emit sessionsChanged();
}

void AiEngine::appendUserMessage(const QString &sessionId, const QString &content)
{
    if (!m_sessions.contains(sessionId)) {
        return;
    }
    ChatMessage msg;
    msg.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    msg.role = "user";
    msg.content = content;
    msg.timestamp = QDateTime::currentMSecsSinceEpoch();
    m_sessions[sessionId].messages.append(msg);
    m_sessions[sessionId].updatedAt = msg.timestamp;
    QString title = m_sessions[sessionId].title;
    if (title.startsWith("Chat ")) {
        QString firstLine = content.section('\n', 0, 0);
        if (firstLine.length() > 40) {
            firstLine = firstLine.left(37) + "...";
        }
        m_sessions[sessionId].title = firstLine;
    }
    emit messageReceived(sessionId, QVariantMap{
        {"id", msg.id}, {"role", msg.role}, {"content", msg.content}, {"timestamp", msg.timestamp}
    });
    emit sessionsChanged();
}

} // namespace Ai
} // namespace Xakcode