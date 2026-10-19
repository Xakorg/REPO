#ifndef XAKCODE_FILESYSTEM_ENGINE_H
#define XAKCODE_FILESYSTEM_ENGINE_H

#include <QObject>
#include <QString>
#include <QList>
#include <QVariantMap>
#include <QFileSystemWatcher>
#include <QDir>
#include <QSet>
#include <QJsonArray>

namespace Xakcode {
namespace FileSystem {

struct FileEntry {
    QString path;
    QString name;
    bool isDir;
    qint64 size;
    qint64 modified;
    QString mimeType;
    QString extension;
};

class FileSystemEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString rootPath READ rootPath WRITE setRootPath NOTIFY rootPathChanged)
    Q_PROPERTY(bool watching READ watching NOTIFY watchingChanged)
    Q_PROPERTY(int maxDepth READ maxDepth WRITE setMaxDepth NOTIFY maxDepthChanged)

public:
    explicit FileSystemEngine(QObject *parent = nullptr);
    ~FileSystemEngine() override;

    QString rootPath() const;
    void setRootPath(const QString &root);
    bool watching() const;
    int maxDepth() const;
    void setMaxDepth(int depth);

    Q_INVOKABLE bool exists(const QString &path) const;
    Q_INVOKABLE bool isDir(const QString &path) const;
    Q_INVOKABLE bool isFile(const QString &path) const;
    Q_INVOKABLE bool readOnly(const QString &path) const;
    Q_INVOKABLE qint64 fileSize(const QString &path) const;
    Q_INVOKABLE qint64 lastModified(const QString &path) const;
    Q_INVOKABLE QString readFile(const QString &path);
    Q_INVOKABLE bool writeFile(const QString &path, const QString &content);
    Q_INVOKABLE bool appendFile(const QString &path, const QString &content);
    Q_INVOKABLE bool createFile(const QString &path);
    Q_INVOKABLE bool createDir(const QString &path) const;
    Q_INVOKABLE bool remove(const QString &path) const;
    Q_INVOKABLE bool rename(const QString &oldPath, const QString &newPath) const;
    Q_INVOKABLE bool copy(const QString &src, const QString &dst) const;
    Q_INVOKABLE bool move(const QString &src, const QString &dst) const;
    Q_INVOKABLE QVariantList listDir(const QString &path, bool recursive = false) const;
    Q_INVOKABLE QStringList findFiles(const QString &pattern, const QString &root = QString()) const;
    Q_INVOKABLE QString absolutePath(const QString &path) const;
    Q_INVOKABLE QString relativePath(const QString &path) const;
    Q_INVOKABLE QString fileName(const QString &path) const;
    Q_INVOKABLE QString dirName(const QString &path) const;
    Q_INVOKABLE QString extension(const QString &path) const;
    Q_INVOKABLE QString normalizePath(const QString &path) const;
    Q_INVOKABLE QString parentDir(const QString &path) const;
    Q_INVOKABLE bool isWithinRoot(const QString &path) const;
    Q_INVOKABLE void startWatching();
    Q_INVOKABLE void stopWatching();
    Q_INVOKABLE void refresh();
    Q_INVOKABLE QVariantMap stat(const QString &path) const;
    Q_INVOKABLE QJsonArray tree(const QString &path = QString(), int depth = -1) const;

signals:
    void rootPathChanged();
    void watchingChanged();
    void maxDepthChanged();
    void fileChanged(const QString &path);
    void directoryChanged(const QString &path);
    void fileAdded(const QString &path);
    void fileRemoved(const QString &path);
    void fileRenamed(const QString &oldPath, const QString &newPath);
    void refreshComplete(const QVariantList &entries);
    void error(const QString &message);

private slots:
    void onFileChanged(const QString &path);
    void onDirectoryChanged(const QString &path);

private:
    QVariantMap makeEntry(const QFileInfo &info) const;
    QString resolvePath(const QString &path) const;
    QFileSystemWatcher *m_watcher;
    QString m_rootPath;
    bool m_watching;
    int m_maxDepth;
    QSet<QString> m_watchPaths;
};

} // namespace FileSystem
} // namespace Xakcode

#endif // XAKCODE_FILESYSTEM_ENGINE_H
