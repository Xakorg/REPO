#ifndef XAKCODE_TERMINAL_ENGINE_H
#define XAKCODE_TERMINAL_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QByteArray>
#include <QList>
#include <QVariantList>
#include <QVariantMap>
#include <QProcess>
#include <QTimer>
#include <QDir>

namespace Xakcode {
namespace Terminal {

struct TerminalLine {
    QString text;
    int level;          // 0 = stdout, 1 = stderr, 2 = system message
    qint64 timestamp;
};

class TerminalEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool running READ running NOTIFY runningChanged)
    Q_PROPERTY(QString cwd READ cwd NOTIFY cwdChanged)
    Q_PROPERTY(QString shellPath READ shellPath NOTIFY shellPathChanged)
    Q_PROPERTY(QString lastCommand READ lastCommand NOTIFY lastCommandChanged)
    Q_PROPERTY(int bufferSize READ bufferSize WRITE setBufferSize NOTIFY bufferSizeChanged)
    Q_PROPERTY(int exitCode READ exitCode NOTIFY exitCodeChanged)
    Q_PROPERTY(QVariantList history READ history NOTIFY historyChanged)

public:
    explicit TerminalEngine(QObject *parent = nullptr);
    ~TerminalEngine() override;

    bool running() const;
    QString cwd() const;
    QString shellPath() const;
    QString lastCommand() const;
    int bufferSize() const;
    void setBufferSize(int size);
    int exitCode() const;
    QVariantList history() const;

    Q_INVOKABLE void start(const QString &workDir = QString());
    Q_INVOKABLE void stop();
    Q_INVOKABLE void sendText(const QString &text);
    Q_INVOKABLE void sendCtrlC();
    Q_INVOKABLE void sendCtrlD();
    Q_INVOKABLE void execute(const QString &command);
    Q_INVOKABLE void interrupt();
    Q_INVOKABLE void clear();
    Q_INVOKABLE QString getCwd() const;
    Q_INVOKABLE QVariantList getBuffer() const;
    Q_INVOKABLE QString readOutput() const;
    Q_INVOKABLE void print(const QString &text, int level = 0);
    Q_INVOKABLE QString resolveShell() const;
    Q_INVOKABLE bool isRunning() const;
    Q_INVOKABLE void changeDirectory(const QString &path);

signals:
    void runningChanged();
    void cwdChanged();
    void shellPathChanged();
    void lastCommandChanged();
    void bufferSizeChanged();
    void historyChanged();
    void exitCodeChanged();
    void outputReceived(const QString &data, int channel);
    void lineReceived(const QString &line, int level);
    void started();
    void stopped();
    void error(const QString &message);
    void cwdUpdated(const QString &cwd);
    void processExit(int code);

private slots:
    void onReadyReadStdout();
    void onReadyReadStderr();
    void onProcessStarted();
    void onProcessFinished(int code, QProcess::ExitStatus status);
    void onProcessError(QProcess::ProcessError error);

private:
    void appendLine(const QString &text, int level);
    void trimBuffer();
    void handleOutput(const QByteArray &data, int channel);
    void detectShell();
    QString m_shellPath;
    QProcess *m_process;
    bool m_running;
    QString m_cwd;
    QString m_lastCommand;
    int m_bufferSize;
    int m_exitCode;
    QList<TerminalLine> m_buffer;
    QStringList m_commandHistory;
    bool m_unix;
};

} // namespace Terminal
} // namespace Xakcode

#endif // XAKCODE_TERMINAL_ENGINE_H