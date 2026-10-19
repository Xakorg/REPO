#ifndef XAKCODE_GIT_ENGINE_H
#define XAKCODE_GIT_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <QProcess>
#include <QMap>
#include <QSet>

namespace Xakcode {
namespace SourceControl {

struct GitStatusEntry {
    QString path;
    QString indexState;
    QString worktreeState;
    bool staged;
    bool untracked;
    bool modified;
    bool deleted;
    bool added;
};

struct GitCommit {
    QString hash;
    QString author;
    QString email;
    QString message;
    qint64 commitDate;
    QStringList parents;
    int filesChanged;
    int insertions;
    int deletions;
};

class GitEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString repoPath READ repoPath WRITE setRepoPath NOTIFY repoPathChanged)
    Q_PROPERTY(bool initialized READ initialized NOTIFY initializedChanged)
    Q_PROPERTY(QString branch READ branch NOTIFY branchChanged)
    Q_PROPERTY(QString head READ head NOTIFY headChanged)
    Q_PROPERTY(bool hasChanges READ hasChanges NOTIFY hasChangesChanged)
    Q_PROPERTY(bool preferRealGit READ preferRealGit WRITE setPreferRealGit NOTIFY preferRealGitChanged)
    Q_PROPERTY(QString gitBinaryPath READ gitBinaryPath NOTIFY gitBinaryPathChanged)

public:
    explicit GitEngine(QObject *parent = nullptr);
    ~GitEngine() override;

    QString repoPath() const;
    void setRepoPath(const QString &path);
    bool initialized() const;
    QString branch() const;
    QString head() const;
    bool hasChanges() const;
    bool preferRealGit() const;
    void setPreferRealGit(bool prefer);
    QString gitBinaryPath() const;

    Q_INVOKABLE bool init();
    Q_INVOKABLE bool isRepo() const;
    Q_INVOKABLE bool clone(const QString &url, const QString &path);
    Q_INVOKABLE QString status() const;
    Q_INVOKABLE QVariantList statusEntries() const;
    Q_INVOKABLE QVariantMap statusMap() const;
    Q_INVOKABLE bool add(const QStringList &paths);
    Q_INVOKABLE bool addAll();
    Q_INVOKABLE bool reset(const QStringList &paths = QStringList());
    Q_INVOKABLE bool remove(const QStringList &paths);
    Q_INVOKABLE bool commit(const QString &message);
    Q_INVOKABLE QVariantList log(int limit = 20);
    Q_INVOKABLE QString diff(const QString &path = QString()) const;
    Q_INVOKABLE QString diffStaged(const QString &path = QString()) const;
    Q_INVOKABLE QString show(const QString &ref) const;
    Q_INVOKABLE QStringList branches() const;
    Q_INVOKABLE bool createBranch(const QString &name);
    Q_INVOKABLE bool deleteBranch(const QString &name, bool force = false);
    Q_INVOKABLE bool checkout(const QString &ref);
    Q_INVOKABLE QString currentBranch() const;
    Q_INVOKABLE bool push(const QString &remote = "origin", const QString &branch = QString());
    Q_INVOKABLE bool pull(const QString &remote = "origin", const QString &branch = QString());
    Q_INVOKABLE QString revParse(const QString &ref) const;
    Q_INVOKABLE bool hasStagedChanges() const;
    Q_INVOKABLE bool hasUnstagedChanges() const;
    Q_INVOKABLE int changedCount() const;
    Q_INVOKABLE void refresh();
    Q_INVOKABLE QString findGitBinary() const;
    Q_INVOKABLE bool validateGit() const;

signals:
    void repoPathChanged();
    void initializedChanged();
    void branchChanged();
    void headChanged();
    void hasChangesChanged();
    void preferRealGitChanged();
    void gitBinaryPathChanged();
    void statusChanged();
    void committed(const QString &hash, const QString &message);
    void error(const QString &message);
    void output(const QString &text, const QString &channel);
    void branchCreated(const QString &name);
    void branchDeleted(const QString &name);
    void checkedOut(const QString &ref);

private slots:
    void onProcessFinished(int exitCode, QProcess::ExitStatus status);

private:
    GitStatusEntry parseStatusLine(const QString &line) const;
    GitCommit parseCommitLine(const QString &line) const;
    QString runGit(const QStringList &args, int timeoutMs = 30000) const;
    bool runGitBool(const QStringList &args, int timeoutMs = 30000) const;
    QString m_repoPath;
    bool m_initialized;
    bool m_preferRealGit;
    QString m_gitBinaryPath;
    mutable QMap<QString, QString> m_cache;
};

} // namespace SourceControl
} // namespace Xakcode

#endif // XAKCODE_GIT_ENGINE_H
