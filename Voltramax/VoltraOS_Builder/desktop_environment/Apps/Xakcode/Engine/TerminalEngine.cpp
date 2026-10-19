#include "TerminalEngine.h"
#include <QDebug>
#include <QDateTime>
#include <QFileInfo>
#include <QRegularExpression>
#include <QProcessEnvironment>
#include <QStandardPaths>
#include <QSettings>

namespace Xakcode {
namespace Terminal {

TerminalEngine::TerminalEngine(QObject *parent)
    : QObject(parent)
    , m_process(new QProcess(this))
    , m_running(false)
    , m_cwd(QDir::currentPath())
    , m_bufferSize(4000)
    , m_exitCode(0)
    , m_unix(false)
{
#ifdef Q_OS_WIN
    m_unix = false;
#else
    m_unix = true;
#endif
    detectShell();

    connect(m_process, &QProcess::started, this, &TerminalEngine::onProcessStarted);
    connect(m_process, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished),
            this, &TerminalEngine::onProcessFinished);
    connect(m_process, &QProcess::errorOccurred, this, &TerminalEngine::onProcessError);
    connect(m_process, &QProcess::readyReadStandardOutput, this, &TerminalEngine::onReadyReadStdout);
    connect(m_process, &QProcess::readyReadStandardError, this, &TerminalEngine::onReadyReadStderr);

    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    m_commandHistory = settings.value("terminal/history").toStringList();
}

TerminalEngine::~TerminalEngine()
{
    stop();
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    settings.setValue("terminal/history", m_commandHistory);
    delete m_process;
}

bool TerminalEngine::running() const
{
    return m_running;
}

QString TerminalEngine::cwd() const
{
    return m_cwd;
}

QString TerminalEngine::shellPath() const
{
    return m_shellPath;
}

QString TerminalEngine::lastCommand() const
{
    return m_lastCommand;
}

int TerminalEngine::bufferSize() const
{
    return m_bufferSize;
}

void TerminalEngine::setBufferSize(int size)
{
    if (size <= 0) {
        size = 1;
    }
    if (m_bufferSize == size) {
        return;
    }
    m_bufferSize = size;
    trimBuffer();
    emit bufferSizeChanged();
}

int TerminalEngine::exitCode() const
{
    return m_exitCode;
}

QVariantList TerminalEngine::history() const
{
    QVariantList list;
    for (const auto &cmd : m_commandHistory) {
        list.append(cmd);
    }
    return list;
}

QString TerminalEngine::resolveShell() const
{
    QString shell;
#ifdef Q_OS_WIN
    QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    QFileInfo pwsh(QStandardPaths::findExecutable("pwsh"));
    if (pwsh.exists()) {
        shell = pwsh.absoluteFilePath();
    } else {
        QString comspec = env.value("ComSpec");
        if (comspec.isEmpty()) {
            comspec = "cmd.exe";
        }
        shell = comspec;
    }
#else
    shell = QStandardPaths::findExecutable("bash");
    if (shell.isEmpty()) {
        shell = QStandardPaths::findExecutable("sh");
    }
    if (shell.isEmpty()) {
        shell = "/bin/sh";
    }
#endif
    return shell;
}

void TerminalEngine::detectShell()
{
    m_shellPath = resolveShell();
    emit shellPathChanged();
}

void TerminalEngine::start(const QString &workDir)
{
    if (m_running) {
        emit error("Terminal is already running");
        return;
    }
    QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    m_process->setProcessEnvironment(env);
    if (!workDir.isEmpty()) {
        if (QDir(workDir).exists()) {
            m_process->setWorkingDirectory(workDir);
            m_cwd = QDir(workDir).absolutePath();
            emit cwdChanged();
            emit cwdUpdated(m_cwd);
        } else {
            emit error(QString("Working directory does not exist: %1").arg(workDir));
        }
    } else {
        m_process->setWorkingDirectory(m_cwd);
    }
    appendLine(QString("Starting %1 in %2").arg(m_shellPath).arg(m_process->workingDirectory()), 2);
    m_process->start(m_shellPath, QStringList());
    if (!m_process->waitForStarted(5000)) {
        emit error(QString("Failed to start shell: %1").arg(m_process->errorString()));
        return;
    }
    m_running = true;
    emit runningChanged();
    emit started();
}

void TerminalEngine::stop()
{
    if (!m_running) {
        return;
    }
    if (m_process && m_process->state() != QProcess::NotRunning) {
        m_process->terminate();
        if (!m_process->waitForFinished(2000)) {
            m_process->kill();
        }
    }
    m_running = false;
    emit runningChanged();
    emit stopped();
}

void TerminalEngine::sendText(const QString &text)
{
    if (!m_running) {
        emit error("Terminal is not running");
        return;
    }
    m_process->write(text.toUtf8());
}

void TerminalEngine::sendCtrlC()
{
    if (!m_running) {
        return;
    }
    m_process->write(QByteArray(1, 0x03));
}

void TerminalEngine::sendCtrlD()
{
    if (!m_running) {
        return;
    }
    m_process->write(QByteArray(1, 0x04));
}

void TerminalEngine::interrupt()
{
    sendCtrlC();
}

void TerminalEngine::execute(const QString &command)
{
    if (command.isEmpty()) {
        return;
    }
    if (!m_running) {
        start(m_cwd);
        if (!m_running) {
            return;
        }
    }
    if (command.trimmed().isEmpty()) {
        m_process->write(QByteArray(1, '\r'));
        return;
    }
    m_lastCommand = command;
    m_commandHistory.append(command);
    if (m_commandHistory.size() > 500) {
        m_commandHistory.removeFirst();
    }
    QSettings settings(QSettings::UserScope, "Xakteir", "Xakcode");
    settings.setValue("terminal/history", m_commandHistory);
    emit lastCommandChanged();
    emit historyChanged();
    if (!m_unix && command.startsWith("cd ", Qt::CaseInsensitive)) {
        QString target = command.mid(3).trimmed();
        if (!target.isEmpty()) {
            QDir dir(m_cwd);
            QString resolved = target;
            if (QDir::isAbsolutePath(target)) {
                resolved = target;
            } else {
                resolved = dir.filePath(target);
            }
            QDir nd(resolved);
            if (nd.exists()) {
                m_cwd = nd.absolutePath();
                emit cwdChanged();
                emit cwdUpdated(m_cwd);
                m_process->write(QByteArray(1, '\r'));
                m_process->write(QString("cd /d \"%1\"").arg(m_cwd).toUtf8() + "\r\n");
                return;
            }
            appendLine(QString("The system cannot find the path specified."), 1);
            return;
        }
    }
    m_process->write(command.toUtf8() + "\r\n");
}

void TerminalEngine::changeDirectory(const QString &path)
{
    if (QDir(path).exists()) {
        m_cwd = QDir(path).absolutePath();
        emit cwdChanged();
        emit cwdUpdated(m_cwd);
        if (m_running) {
            if (m_unix) {
                m_process->write(QString("cd %1\n").arg(m_cwd).toUtf8());
            } else {
                m_process->write(QString("cd /d \"%1\"\r\n").arg(m_cwd).toUtf8());
            }
        }
    } else {
        emit error(QString("Directory does not exist: %1").arg(path));
    }
}

void TerminalEngine::clear()
{
    m_buffer.clear();
    appendLine("", 2);
}

QString TerminalEngine::getCwd() const
{
    return m_cwd;
}

QVariantList TerminalEngine::getBuffer() const
{
    QVariantList list;
    for (const auto &line : m_buffer) {
        QVariantMap m;
        m.insert("text", line.text);
        m.insert("level", line.level);
        m.insert("timestamp", line.timestamp);
        list.append(m);
    }
    return list;
}

QString TerminalEngine::readOutput() const
{
    QString out;
    for (const auto &line : m_buffer) {
        out += line.text + "\n";
    }
    return out;
}

void TerminalEngine::print(const QString &text, int level)
{
    appendLine(text, level);
    QByteArray bytes = text.toUtf8();
    if (m_running) {
        m_process->write(bytes);
    }
}

bool TerminalEngine::isRunning() const
{
    return m_running;
}

void TerminalEngine::onReadyReadStdout()
{
    QByteArray data = m_process->readAllStandardOutput();
    handleOutput(data, 0);
}

void TerminalEngine::onReadyReadStderr()
{
    QByteArray data = m_process->readAllStandardError();
    handleOutput(data, 1);
}

void TerminalEngine::onProcessStarted()
{
    m_running = true;
    emit runningChanged();
    emit started();
}

void TerminalEngine::onProcessFinished(int code, QProcess::ExitStatus status)
{
    Q_UNUSED(status);
    m_exitCode = code;
    emit exitCodeChanged();
    if (m_running) {
        m_running = false;
        emit runningChanged();
    }
    appendLine(QString("[process exited with code %1]").arg(code), 2);
    emit processExit(code);
    emit stopped();
}

void TerminalEngine::onProcessError(QProcess::ProcessError error)
{
    switch (error) {
    case QProcess::FailedToStart:
        emit error(QString("Failed to start process: %1").arg(m_process->errorString()));
        break;
    case QProcess::Crashed:
        emit error("Process crashed");
        break;
    default:
        emit error(m_process->errorString());
        break;
    }
}

void TerminalEngine::handleOutput(const QByteArray &data, int channel)
{
    QString text = QString::fromUtf8(data);
    emit outputReceived(text, channel);
    QStringList lines = text.split(QRegularExpression("[\r\n]+"), Qt::SkipEmptyParts);
    for (const auto &line : lines) {
        appendLine(line, channel);
        emit lineReceived(line, channel);
    }
}

void TerminalEngine::appendLine(const QString &text, int level)
{
    if (m_buffer.isEmpty() && text.isEmpty()) {
        return;
    }
    TerminalLine line;
    line.text = text;
    line.level = level;
    line.timestamp = QDateTime::currentMSecsSinceEpoch();
    m_buffer.append(line);
    trimBuffer();
}

void TerminalEngine::trimBuffer()
{
    while (m_buffer.size() > m_bufferSize) {
        m_buffer.removeFirst();
    }
}

} // namespace Terminal
} // namespace Xakcode