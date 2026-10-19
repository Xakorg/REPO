#include "FileSystemEngine.h"
#include <QDirIterator>
#include <QFile>
#include <QTextStream>
#include <QFileInfo>
#include <QMimeDatabase>
#include <QMimeType>
#include <QDateTime>
#include <QRegularExpression>
#include <functional>
#include <QDebug>
#include <QJsonObject>

namespace Xakcode {
namespace FileSystem {

FileSystemEngine::FileSystemEngine(QObject *parent)
    : QObject(parent)
    , m_watcher(new QFileSystemWatcher(this))
    , m_rootPath(QDir::currentPath())
    , m_watching(false)
    , m_maxDepth(10)
{
    connect(m_watcher, &QFileSystemWatcher::fileChanged, this, &FileSystemEngine::onFileChanged);
    connect(m_watcher, &QFileSystemWatcher::directoryChanged, this, &FileSystemEngine::onDirectoryChanged);
}

FileSystemEngine::~FileSystemEngine()
{
    stopWatching();
    delete m_watcher;
}

QString FileSystemEngine::rootPath() const
{
    return m_rootPath;
}

void FileSystemEngine::setRootPath(const QString &root)
{
    if (m_rootPath == root) {
        return;
    }
    m_rootPath = QDir::cleanPath(root);
    if (m_watching) {
        stopWatching();
        startWatching();
    }
    emit rootPathChanged();
}

bool FileSystemEngine::watching() const
{
    return m_watching;
}

int FileSystemEngine::maxDepth() const
{
    return m_maxDepth;
}

void FileSystemEngine::setMaxDepth(int depth)
{
    if (depth < 0) {
        depth = 0;
    }
    if (m_maxDepth == depth) {
        return;
    }
    m_maxDepth = depth;
    emit maxDepthChanged();
}

bool FileSystemEngine::exists(const QString &path) const
{
    QString p = resolvePath(path);
    return QFileInfo::exists(p);
}

bool FileSystemEngine::isDir(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    return info.exists() && info.isDir();
}

bool FileSystemEngine::isFile(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    return info.exists() && info.isFile();
}

bool FileSystemEngine::readOnly(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    return !info.isWritable();
}

qint64 FileSystemEngine::fileSize(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    return info.size();
}

qint64 FileSystemEngine::lastModified(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    return info.lastModified().toMSecsSinceEpoch();
}

QString FileSystemEngine::readFile(const QString &path)
{
    QString p = resolvePath(path);
    QFile file(p);
    if (!file.open(QIODevice::ReadOnly | QIODevice::Text)) {
        emit error(QString("Cannot read file: %1").arg(path));
        return QString();
    }
    QTextStream in(&file);
    in.setCodec("UTF-8");
    return in.readAll();
}

bool FileSystemEngine::writeFile(const QString &path, const QString &content)
{
    QString p = resolvePath(path);
    QDir dir = QFileInfo(p).dir();
    if (!dir.exists()) {
        dir.mkpath(".");
    }
    QFile file(p);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Text)) {
        emit error(QString("Cannot write file: %1").arg(path));
        return false;
    }
    QTextStream out(&file);
    out.setCodec("UTF-8");
    out << content;
    return true;
}

bool FileSystemEngine::appendFile(const QString &path, const QString &content)
{
    QString p = resolvePath(path);
    QFile file(p);
    if (!file.open(QIODevice::Append | QIODevice::Text)) {
        emit error(QString("Cannot append file: %1").arg(path));
        return false;
    }
    QTextStream out(&file);
    out.setCodec("UTF-8");
    out << content;
    return true;
}

bool FileSystemEngine::createFile(const QString &path)
{
    QString p = resolvePath(path);
    QDir dir = QFileInfo(p).dir();
    if (!dir.exists()) {
        dir.mkpath(".");
    }
    QFile file(p);
    if (!file.open(QIODevice::WriteOnly)) {
        emit error(QString("Cannot create file: %1").arg(path));
        return false;
    }
    file.close();
    return true;
}

bool FileSystemEngine::createDir(const QString &path) const
{
    QString p = resolvePath(path);
    QDir dir(p);
    return dir.mkpath(".");
}

bool FileSystemEngine::remove(const QString &path) const
{
    QString p = resolvePath(path);
    QFileInfo info(p);
    if (!info.exists()) {
        return false;
    }
    if (info.isDir()) {
        QDir dir(p);
        return dir.removeRecursively();
    }
    return QFile::remove(p);
}

bool FileSystemEngine::rename(const QString &oldPath, const QString &newPath) const
{
    QString oldP = resolvePath(oldPath);
    QString newP = resolvePath(newPath);
    return QFile::rename(oldP, newP);
}

bool FileSystemEngine::copy(const QString &src, const QString &dst) const
{
    QString s = resolvePath(src);
    QString d = resolvePath(dst);
    QFileInfo info(s);
    if (info.isDir()) {
        return false;
    }
    return QFile::copy(s, d);
}

bool FileSystemEngine::move(const QString &src, const QString &dst) const
{
    return rename(src, dst);
}

QVariantList FileSystemEngine::listDir(const QString &path, bool recursive) const
{
    QVariantList list;
    QString p = path.isEmpty() ? m_rootPath : resolvePath(path);
    QDir dir(p);
    if (!dir.exists()) {
        return list;
    }
    if (recursive) {
        QDirIterator it(p, QDir::AllEntries | QDir::NoDotAndDotDot, QDirIterator::Subdirectories);
        while (it.hasNext()) {
            it.next();
            list.append(QVariant::fromValue(makeEntry(it.fileInfo())));
        }
    } else {
        QDirIterator it(p, QDir::AllEntries | QDir::NoDotAndDotDot);
        while (it.hasNext()) {
            it.next();
            list.append(QVariant::fromValue(makeEntry(it.fileInfo())));
        }
    }
    return list;
}

QStringList FileSystemEngine::findFiles(const QString &pattern, const QString &root) const
{
    QStringList results;
    QString r = root.isEmpty() ? m_rootPath : resolvePath(root);
    QDirIterator it(r, QStringList() << pattern, QDir::Files, QDirIterator::Subdirectories);
    while (it.hasNext()) {
        it.next();
        results.append(it.filePath());
    }
    return results;
}

QString FileSystemEngine::absolutePath(const QString &path) const
{
    return resolvePath(path);
}

QString FileSystemEngine::relativePath(const QString &path) const
{
    QString p = resolvePath(path);
    QDir root(m_rootPath);
    return root.relativeFilePath(p);
}

QString FileSystemEngine::fileName(const QString &path) const
{
    return QFileInfo(path).fileName();
}

QString FileSystemEngine::dirName(const QString &path) const
{
    return QFileInfo(path).dir().dirName();
}

QString FileSystemEngine::extension(const QString &path) const
{
    return QFileInfo(path).suffix();
}

QString FileSystemEngine::normalizePath(const QString &path) const
{
    return QDir::cleanPath(resolvePath(path));
}

QString FileSystemEngine::parentDir(const QString &path) const
{
    return QFileInfo(resolvePath(path)).dir().absolutePath();
}

bool FileSystemEngine::isWithinRoot(const QString &path) const
{
    QString p = QDir::cleanPath(resolvePath(path));
    QString r = QDir::cleanPath(m_rootPath);
    return p.startsWith(r + "/") || p == r;
}

void FileSystemEngine::startWatching()
{
    if (m_watching) {
        return;
    }
    m_watchPaths.clear();
    m_watchPaths.insert(m_rootPath);
    QDirIterator it(m_rootPath, QDir::Dirs | QDir::NoDotAndDotDot, QDirIterator::Subdirectories);
    int depth = 0;
    while (it.hasNext() && depth < m_maxDepth) {
        it.next();
        m_watchPaths.insert(it.filePath());
        depth++;
    }
    m_watcher->addPaths(QList<QString>(m_watchPaths.begin(), m_watchPaths.end()));
    m_watching = true;
    emit watchingChanged();
}

void FileSystemEngine::stopWatching()
{
    if (!m_watching) {
        return;
    }
    if (!m_watchPaths.isEmpty()) {
        m_watcher->removePaths(QList<QString>(m_watchPaths.begin(), m_watchPaths.end()));
    }
    m_watchPaths.clear();
    m_watching = false;
    emit watchingChanged();
}

void FileSystemEngine::refresh()
{
    QVariantList list = listDir(QString(), true);
    emit refreshComplete(list);
}

QVariantMap FileSystemEngine::stat(const QString &path) const
{
    QVariantMap map;
    QString p = resolvePath(path);
    QFileInfo info(p);
    map.insert("exists", info.exists());
    map.insert("isDir", info.isDir());
    map.insert("isFile", info.isFile());
    map.insert("size", info.size());
    map.insert("modified", info.lastModified().toMSecsSinceEpoch());
    map.insert("readOnly", !info.isWritable());
    map.insert("absolutePath", info.absoluteFilePath());
    return map;
}

QJsonArray FileSystemEngine::tree(const QString &path, int depth) const
{
    QJsonArray array;
    QString root = path.isEmpty() ? m_rootPath : resolvePath(path);
    int maxDepth = depth < 0 ? m_maxDepth : depth;
    std::function<QJsonArray(const QString &, int)> walk = [&](const QString &dirPath, int remaining) -> QJsonArray {
        QJsonArray nodes;
        if (remaining < 0) {
            return nodes;
        }
        QDir dir(dirPath);
        if (!dir.exists()) {
            return nodes;
        }
        const QFileInfoList infos = dir.entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::DirsFirst);
        for (const QFileInfo &info : infos) {
            QJsonObject node;
            node.insert("path", info.absoluteFilePath());
            node.insert("name", info.fileName());
            node.insert("isDir", info.isDir());
            node.insert("size", static_cast<double>(info.size()));
            node.insert("modified", static_cast<double>(info.lastModified().toMSecsSinceEpoch()));
            node.insert("extension", info.suffix());
            if (info.isDir() && remaining > 0 && info.fileName() != ".git") {
                node.insert("children", walk(info.absoluteFilePath(), remaining - 1));
            }
            nodes.append(node);
        }
        return nodes;
    };
    return walk(root, maxDepth);
}

void FileSystemEngine::onFileChanged(const QString &path)
{
    emit fileChanged(path);
}

void FileSystemEngine::onDirectoryChanged(const QString &path)
{
    emit directoryChanged(path);
}

QVariantMap FileSystemEngine::makeEntry(const QFileInfo &info) const
{
    QVariantMap entry;
    entry.insert("path", info.absoluteFilePath());
    entry.insert("name", info.fileName());
    entry.insert("isDir", info.isDir());
    entry.insert("size", info.size());
    entry.insert("modified", info.lastModified().toMSecsSinceEpoch());
    QMimeDatabase db;
    QMimeType mime = db.mimeTypeForFile(info);
    entry.insert("mimeType", mime.name());
    entry.insert("extension", info.suffix());
    return entry;
}

QString FileSystemEngine::resolvePath(const QString &path) const
{
    if (path.isEmpty()) {
        return m_rootPath;
    }
    QDir root(m_rootPath);
    if (QDir::isAbsolutePath(path)) {
        return QDir::cleanPath(path);
    }
    return root.absoluteFilePath(path);
}
}
}
