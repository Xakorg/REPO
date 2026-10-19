#ifndef XAKCODE_AI_ENGINE_H
#define XAKCODE_AI_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QList>
#include <QMap>
#include <QVariantList>
#include <QVariantMap>
#include <QJsonArray>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkRequest>
#include <QNetworkReply>
#include <QTimer>
#include <QElapsedTimer>
#include <QSet>

namespace Xakcode {
namespace Ai {

enum class Mode {
    Ask,
    Edit,
    Agent,
    Review,
    Refactor,
    Test,
    Explain,
    CommitMessage,
    Doc
};

struct ChatMessage {
    QString id;
    QString role;          // "user" | "assistant" | "system" | "tool"
    QString content;
    qint64 timestamp;
};

struct ChatSession {
    QString id;
    QString title;
    Mode mode;
    QList<ChatMessage> messages;
    bool busy;
    bool pinned;
    bool archived;
    qint64 createdAt;
    qint64 updatedAt;
};

class AiEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QVariantList sessions READ sessions NOTIFY sessionsChanged)
    Q_PROPERTY(QString activeSessionId READ activeSessionId WRITE setActiveSessionId NOTIFY activeSessionIdChanged)
    Q_PROPERTY(int activeMode READ activeMode WRITE setActiveMode NOTIFY activeModeChanged)
    Q_PROPERTY(bool streaming READ streaming NOTIFY streamingChanged)
    Q_PROPERTY(int maxSteps READ maxSteps WRITE setMaxSteps NOTIFY maxStepsChanged)
    Q_PROPERTY(bool runningAgent READ runningAgent NOTIFY runningAgentChanged)
    Q_PROPERTY(QString model READ model WRITE setModel NOTIFY modelChanged)

public:
    explicit AiEngine(QObject *parent = nullptr);
    ~AiEngine() override;

    QVariantList sessions() const;
    QString activeSessionId() const;
    void setActiveSessionId(const QString &id);
    int activeMode() const;
    void setActiveMode(int mode);
    bool streaming() const;
    int maxSteps() const;
    void setMaxSteps(int steps);
    bool runningAgent() const;
    QString model() const;
    void setModel(const QString &model);

    Q_INVOKABLE QString newSession(int mode = 0);
    Q_INVOKABLE void deleteSession(const QString &id);
    Q_INVOKABLE void renameSession(const QString &id, const QString &title);
    Q_INVOKABLE void pinSession(const QString &id, bool pinned);
    Q_INVOKABLE void archiveSession(const QString &id, bool archived);
    Q_INVOKABLE void selectSession(const QString &id);
    Q_INVOKABLE void sendMessage(const QString &sessionId, const QString &text);
    Q_INVOKABLE void stopStreaming();
    Q_INVOKABLE void runAgent(const QString &sessionId, const QString &prompt);
    Q_INVOKABLE void stopAgent();
    Q_INVOKABLE QVariantMap getSession(const QString &id) const;
    Q_INVOKABLE void clearSession(const QString &id);
    Q_INVOKABLE QStringList modeNames() const;
    Q_INVOKABLE QString modeName(int mode) const;
    Q_INVOKABLE void setApiKey(const QString &key);
    Q_INVOKABLE bool hasApiKey() const;
    Q_INVOKABLE QVariantList messages(const QString &sessionId) const;
    Q_INVOKABLE QString systemPrompt(int mode) const;

signals:
    void sessionsChanged();
    void activeSessionIdChanged();
    void activeModeChanged();
    void streamingChanged();
    void maxStepsChanged();
    void runningAgentChanged();
    void modelChanged();
    void messageReceived(const QString &sessionId, const QVariantMap &msg);
    void streamingDelta(const QString &sessionId, const QString &delta);
    void streamingComplete(const QString &sessionId);
    void agentStep(const QString &sessionId, const QVariantMap &step);
    void agentComplete(const QString &sessionId);
    void error(const QString &message);

private:
    QString systemPromptForMode(Mode mode) const;
    QJsonArray buildContents(const QString &sessionId, const QString &userText) const;
    void startStream(const QString &sessionId, const QString &prompt, bool agentStep);
    void handleReplyFinished(QNetworkReply *reply, const QString &sessionId, bool agentStep);
    void parseSseLine(const QString &sessionId, const QString &line, bool agentStep, int stepIndex);
    void appendAssistantMessage(const QString &sessionId, const QString &content);
    void appendUserMessage(const QString &sessionId, const QString &content);
    QMap<QString, ChatSession> m_sessions;
    QString m_activeSessionId;
    Mode m_activeMode;
    bool m_streaming;
    int m_maxSteps;
    bool m_runningAgent;
    QString m_model;
    QString m_apiKey;
    QNetworkAccessManager m_network;
    QMap<QNetworkReply*, QString> m_pendingSession;
    QMap<QString, QString> m_pendingAccumulator;
    QMap<QString, int> m_agentStepCount;
    QSet<QString> m_agentActiveSessions;
};

} // namespace Ai
} // namespace Xakcode

#endif // XAKCODE_AI_ENGINE_H