#include "GitEngine.h"
#include <QDir>
#include <QFileInfo>
#include <QProcess>
#include <QRegularExpression>
#include <QDebug>
#include <QDateTime>
#include <QStandardPaths>
#include <QCoreApplication>

namespace Xakcode {
namespace SourceControl {

GitEngine::GitEngine(QObject *parent)
    : QObject(parent)
    , m_repoPath(QDir::currentPath())
    , m_initialized(false)
    , m_preferRealGit(true)
    , m_gitBinaryPath(findGitBinary())
{
    if (isRepo()) {
        m_initialized = true;
        emit initializedChanged();
    }
}

GitEngine::~GitEngine()
{
}

QString GitEngine::repoPath() const
{
    return m_repoPath;
}

void GitEngine::setRepoPath(const QString &path)
{
    if (m_repoPath == path) {
        return;
    }
    m_repoPath = path;
    m_initialized = isRepo();
    emit repoPathChanged();
    emit initializedChanged();
    refresh();
}

bool GitEngine::initialized() const
{
    return m_initialized;
}

QString GitEngine::branch() const
{
    return currentBranch();
}

QString GitEngine::head() const
{
    return revParse("HEAD");
}

bool GitEngine::hasChanges() const
{
    return hasStagedChanges() || hasUnstagedChanges();
}

bool GitEngine::preferRealGit() const
{
    return m_preferRealGit;
}

void GitEngine::setPreferRealGit(bool prefer)
{
    if (m_preferRealGit == prefer) {
        return;
    }
    m_preferRealGit = prefer;
    emit preferRealGitChanged();
}

QString GitEngine::gitBinaryPath() const
{
    return m_gitBinaryPath;
}

bool GitEngine::init()
{
    QDir dir(m_repoPath);
    if (!dir.exists()) {
        dir.mkpath(".");
    }
    bool result = runGitBool(QStringList() << "init");
    if (result) {
        m_initialized = true;
        emit initializedChanged();
        emit output("Repository initialized", "git");
    }
    return result;
}

bool GitEngine::isRepo() const
{
    QDir dir(m_repoPath);
    return dir.exists() && QFileInfo(dir.filePath(".git")).exists();
}

bool GitEngine::clone(const QString &url, const QString &path)
{
    Q_UNUSED(url);
    Q_UNUSED(path);
    emit error("Clone operation requires network configuration");
    return false;
}

QString GitEngine::status() const
{
    return runGit(QStringList() << "status" << "--short" << "--branch");
}

QVariantList GitEngine::statusEntries() const
{
    QVariantList list;
    QString out = runGit(QStringList() << "status" << "--porcelain=v1");
    QStringList lines = out.split('\n', Qt::SkipEmptyParts);
    for (const auto &line : lines) {
        if (line.length() < 3) {
            continue;
        }
        GitStatusEntry entry = parseStatusLine(line);
        QVariantMap m;
        m.insert("path", entry.path);
        m.insert("indexState", QString(entry.indexState));
        m.insert("worktreeState", QString(entry.worktreeState));
        m.insert("staged", entry.staged);
        m.insert("untracked", entry.untracked);
        m.insert("modified", entry.modified);
        m.insert("deleted", entry.deleted);
        m.insert("added", entry.added);
        list.append(m);
    }
    return list;
}

QVariantMap GitEngine::statusMap() const
{
    QVariantMap map;
    auto entries = statusEntries();
    for (const auto &v : entries) {
        QVariantMap m = v.toMap();
        map.insert(m.value("path").toString(), m.value("indexState").toString() + m.value("worktreeState").toString());
    }
    return map;
}

bool GitEngine::add(const QStringList &paths)
{
    if (paths.isEmpty()) {
        return addAll();
    }
    QStringList args;
    args << "add";
    for (const auto &p : paths) {
        args << p;
    }
    return runGitBool(args);
}

bool GitEngine::addAll()
{
    return runGitBool(QStringList() << "add" << "-A");
}

bool GitEngine::reset(const QStringList &paths)
{
    QStringList args;
    args << "reset";
    if (paths.isEmpty()) {
        return runGitBool(args);
    }
    for (const auto &p : paths) {
        args << p;
    }
    return runGitBool(args);
}

bool GitEngine::remove(const QStringList &paths)
{
    QStringList args;
    args << "rm" << "-f";
    for (const auto &p : paths) {
        args << p;
    }
    return runGitBool(args);
}

bool GitEngine::commit(const QString &message)
{
    if (message.isEmpty()) {
        emit error("Commit message required");
        return false;
    }
    bool result = runGitBool(QStringList() << "commit" << "-m" << message);
    if (result) {
        QString h = revParse("HEAD");
        emit committed(h, message);
        emit output(QString("Committed %1").arg(h.left(8)), "git");
    }
    return result;
}

QVariantList GitEngine::log(int limit)
{
    QVariantList list;
    QString out = runGit(QStringList() << "log" << "--oneline" << QString("-n%1").arg(limit));
    QStringList lines = out.split('\n', Qt::SkipEmptyParts);
    for (const auto &line : lines) {
        QVariantMap m;
        m.insert("hash", line.section(' ', 0, 0));
        m.insert("message", line.section(' ', 1));
        list.append(m);
    }
    return list;
}

QString GitEngine::diff(const QString &path) const
{
    QStringList args;
    args << "diff";
    if (!path.isEmpty()) {
        args << path;
    }
    return runGit(args);
}

QString GitEngine::diffStaged(const QString &path) const
{
    QStringList args;
    args << "diff" << "--cached";
    if (!path.isEmpty()) {
        args << path;
    }
    return runGit(args);
}

QString GitEngine::show(const QString &ref) const
{
    return runGit(QStringList() << "show" << "--no-patch" << ref);
}

QStringList GitEngine::branches() const
{
    QStringList list;
    QString out = runGit(QStringList() << "branch" << "-a");
    QStringList lines = out.split('\n', Qt::SkipEmptyParts);
    for (const auto &line : lines) {
        QString name = line.trimmed();
        if (name.startsWith('*')) {
            name = name.mid(1).trimmed();
        }
        if (!name.isEmpty()) {
            list.append(name);
        }
    }
    return list;
}

bool GitEngine::createBranch(const QString &name)
{
    bool result = runGitBool(QStringList() << "branch" << name);
    if (result) {
        emit branchCreated(name);
    }
    return result;
}

bool GitEngine::deleteBranch(const QString &name, bool force)
{
    QStringList args;
    args << "branch";
    args << (force ? "-D" : "-d") << name;
    bool result = runGitBool(args);
    if (result) {
        emit branchDeleted(name);
    }
    return result;
}

bool GitEngine::checkout(const QString &ref)
{
    bool result = runGitBool(QStringList() << "checkout" << ref);
    if (result) {
        emit checkedOut(ref);
        emit branchChanged();
    }
    return result;
}

QString GitEngine::currentBranch() const
{
    QString out = runGit(QStringList() << "branch" << "--show-current");
    return out.trimmed();
}

bool GitEngine::push(const QString &remote, const QString &branch)
{
    QStringList args;
    args << "push" << remote;
    if (!branch.isEmpty()) {
        args << branch;
    }
    return runGitBool(args);
}

bool GitEngine::pull(const QString &remote, const QString &branch)
{
    QStringList args;
    args << "pull" << remote;
    if (!branch.isEmpty()) {
        args << branch;
    }
    return runGitBool(args);
}

QString GitEngine::revParse(const QString &ref) const
{
    QString out = runGit(QStringList() << "rev-parse" << ref);
    return out.trimmed();
}

bool GitEngine::hasStagedChanges() const
{
    auto entries = statusEntries();
    for (const auto &v : entries) {
        QVariantMap m = v.toMap();
        if (m.value("staged").toBool()) {
            return true;
        }
    }
    return false;
}

bool GitEngine::hasUnstagedChanges() const
{
    auto entries = statusEntries();
    for (const auto &v : entries) {
        QVariantMap m = v.toMap();
        if (m.value("modified").toBool() || m.value("deleted").toBool() || m.value("untracked").toBool()) {
            return true;
        }
    }
    return false;
}

int GitEngine::changedCount() const
{
    return statusEntries().size();
}

void GitEngine::refresh()
{
    m_initialized = isRepo();
    emit initializedChanged();
    emit branchChanged();
    emit headChanged();
    emit hasChangesChanged();
    emit statusChanged();
}

QString GitEngine::findGitBinary() const
{
    QStringList candidates;
#ifdef Q_OS_WIN
    candidates << "git.exe" << "C:/Program Files/Git/bin/git.exe" << "C:/Program Files (x86)/Git/bin/git.exe";
#else
    candidates << "git" << "/usr/bin/git" << "/usr/local/bin/git";
#endif
    for (const auto &c : candidates) {
        QFileInfo info(c);
        if (info.exists() && info.isExecutable()) {
            return info.absoluteFilePath();
        }
    }
    return "git";
}

bool GitEngine::validateGit() const
{
    if (!m_preferRealGit) {
        return false;
    }
    QString out = runGit(QStringList() << "--version");
    return !out.isEmpty();
}

void GitEngine::onProcessFinished(int exitCode, QProcess::ExitStatus status)
{
    Q_UNUSED(exitCode);
    Q_UNUSED(status);
}

GitStatusEntry GitEngine::parseStatusLine(const QString &line) const
{
    GitStatusEntry entry;
    if (line.length() < 3) {
        return entry;
    }
    entry.indexState = line.at(0);
    entry.worktreeState = line.at(1);
    entry.path = line.mid(3).trimmed();
    entry.staged = entry.indexState != ' ' && entry.indexState != '?';
    entry.untracked = entry.indexState == '?' && entry.worktreeState == '?';
    entry.modified = entry.indexState == 'M' || entry.worktreeState == 'M';
    entry.deleted = entry.indexState == 'D' || entry.worktreeState == 'D';
    entry.added = entry.indexState == 'A';
    return entry;
}

GitCommit GitEngine::parseCommitLine(const QString &line) const
{
    GitCommit c;
    Q_UNUSED(line);
    return c;
}

QString GitEngine::runGit(const QStringList &args, int timeoutMs) const
{
    QProcess proc;
    proc.setWorkingDirectory(m_repoPath);
    proc.start(m_gitBinaryPath, args);
    proc.waitForFinished(timeoutMs);
    if (proc.exitStatus() != QProcess::NormalExit) {
        emit const_cast<GitEngine*>(this)->error("Git process terminated abnormally");
        return QString();
    }
    return proc.readAllStandardOutput();
}

bool GitEngine::runGitBool(const QStringList &args, int timeoutMs) const
{
    QProcess proc;
    proc.setWorkingDirectory(m_repoPath);
    proc.start(m_gitBinaryPath, args);
    proc.waitForFinished(timeoutMs);
    return proc.exitCode() == 0;
}
}
}
