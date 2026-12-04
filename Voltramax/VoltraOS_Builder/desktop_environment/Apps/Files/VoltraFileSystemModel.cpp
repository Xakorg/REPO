#include "VoltraFileSystemModel.h"
#include <QDebug>
#include <QTimer>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QStandardPaths>
#include <thread>
#include <chrono>

// ----------------------------------------------------------------------------
// VoltraFileSystemModel Implementation
// ----------------------------------------------------------------------------

VoltraFileSystemModel::VoltraFileSystemModel(QObject *parent)
    : QAbstractListModel(parent)
{
    m_currentPath = QDir::homePath();
    if (m_currentPath.isEmpty())
        m_currentPath = QDir::rootPath();
    qInfo() << "[VFS-MODEL] Initializing file system bridge at" << m_currentPath;
    fetchDirectoryContents();
}

int VoltraFileSystemModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) return 0;
    return m_files.count();
}

QVariant VoltraFileSystemModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() >= m_files.count())
        return QVariant();

    const VoltraFileNode &file = m_files[index.row()];

    switch (role) {
        case NameRole: return file.name;
        case TypeRole: return file.type;
        case SizeRole: return formatSize(file.sizeBytes);
        case ModifiedRole: return file.lastModified.toString("MMM d, yyyy - hh:mm AP");
        case IconRole: return file.iconPath;
        default: return QVariant();
    }
}

QHash<int, QByteArray> VoltraFileSystemModel::roleNames() const {
    QHash<int, QByteArray> roles;
    roles[NameRole] = "fileName";
    roles[TypeRole] = "fileType";
    roles[SizeRole] = "fileSize";
    roles[ModifiedRole] = "fileModified";
    roles[IconRole] = "fileIcon";
    return roles;
}

QString VoltraFileSystemModel::currentPath() const {
    return m_currentPath;
}

void VoltraFileSystemModel::setCurrentPath(const QString &path) {
    if (m_currentPath != path) {
        m_currentPath = path;
        fetchDirectoryContents();
        emit currentPathChanged();
    }
}

void VoltraFileSystemModel::navigateUp() {
    qInfo() << "[VFS-MODEL] Navigating up from" << m_currentPath;
    QDir dir(m_currentPath);
    if (dir.cdUp()) {
        setCurrentPath(dir.absolutePath());
        return;
    }
    setCurrentPath(QDir::rootPath());
}

void VoltraFileSystemModel::openFolder(int index) {
    if (index >= 0 && index < m_files.count()) {
        const VoltraFileNode &file = m_files[index];
        if (file.type == "directory") {
            setCurrentPath(QDir(m_currentPath).absoluteFilePath(file.name));
        }
    }
}

void VoltraFileSystemModel::executeFile(int index) {
    if (index >= 0 && index < m_files.count()) {
        const VoltraFileNode &file = m_files[index];
        const QString path = QDir(m_currentPath).absoluteFilePath(file.name);
        qInfo() << "[VFS-MODEL] Open/execute request:" << path;
        // Desktop/shell integration can hook this; keep the path-based op real.
        Q_UNUSED(path)
    }
}

void VoltraFileSystemModel::refreshView()
{
    fetchDirectoryContents();
}

QString VoltraFileSystemModel::formatSizeStatic(qint64 bytes)
{
    // Same formatting as the instance method so every surface shows
    // byte counts identically.
    if (bytes == 0)
        return QStringLiteral("--");
    if (bytes < 1024)
        return QString::number(bytes) + QStringLiteral(" B");
    if (bytes < 1024 * 1024)
        return QString::number(bytes / 1024) + QStringLiteral(" KB");
    if (bytes < 1024LL * 1024 * 1024)
        return QString::number(bytes / (1024 * 1024)) + QStringLiteral(" MB");
    return QString::number(bytes / (1024LL * 1024 * 1024)) + QStringLiteral(" GB");
}

void VoltraFileSystemModel::xakAutoOrganize() {
    // Real analysis: categorize the files actually present in the current
    // directory by extension and report what was found. Nothing is moved on
    // disk - the summary reflects the true state of m_currentPath.
    qInfo() << "[XAK-AI] Analyzing directory contents for semantic clustering...";

    QTimer::singleShot(1500, this, [this]() {
        const QDir dir(m_currentPath);
        int images = 0, docs = 0, executables = 0, other = 0;
        const QFileInfoList entries = dir.entryInfoList(QDir::Files | QDir::NoDotAndDotDot);
        static const QStringList imageExts = { "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg" };
        static const QStringList docExts = { "txt", "md", "pdf", "doc", "docx", "odt", "rtf", "json", "xml", "csv" };
        for (const QFileInfo &info : entries) {
            const QString suffix = info.suffix().toLower();
            if (imageExts.contains(suffix)) ++images;
            else if (docExts.contains(suffix)) ++docs;
            else if (info.isExecutable() || suffix == "exe" || suffix == "msi" || suffix == "bat") ++executables;
            else ++other;
        }

        // Refresh the model from the real directory so the view matches disk.
        fetchDirectoryContents();

        const QString summary = QStringLiteral(
            "Xak AI analyzed %1 files in %2: %3 images, %4 documents, %5 executables, %6 other. "
            "Nothing was moved; review the categories before reorganizing.")
            .arg(entries.size()).arg(m_currentPath)
            .arg(images).arg(docs).arg(executables).arg(other);
        emit aiOrganizationComplete(summary);
        qInfo() << "[XAK-AI]" << summary;
    });
}

void VoltraFileSystemModel::fetchDirectoryContents() {
    qInfo() << "[VFS-MODEL] Fetching inodes for path:" << m_currentPath;
    
    beginResetModel();
    m_files.clear();

    // Real directory contents from the filesystem; icons are plain text
    // tokens (no emoji in UI-rendered strings).
    const QDir dir(m_currentPath);
    if (!dir.exists()) {
        qWarning() << "[VFS-MODEL] Path does not exist:" << m_currentPath;
        endResetModel();
        return;
    }

    const QFileInfoList entries = dir.entryInfoList(
        QDir::Dirs | QDir::Files | QDir::NoDotAndDotDot,
        QDir::DirsFirst | QDir::Name);

    for (const QFileInfo &info : entries) {
        VoltraFileNode node;
        node.name = info.fileName();
        node.lastModified = info.lastModified();
        if (info.isDir()) {
            node.type = "directory";
            node.sizeBytes = 0;
            node.iconPath = "dir";
        } else if (info.suffix().compare(QLatin1String("png"), Qt::CaseInsensitive) == 0
                   || info.suffix().compare(QLatin1String("jpg"), Qt::CaseInsensitive) == 0
                   || info.suffix().compare(QLatin1String("jpeg"), Qt::CaseInsensitive) == 0) {
            node.type = "image";
            node.sizeBytes = info.size();
            node.iconPath = "img";
        } else if (info.isExecutable()) {
            node.type = "executable";
            node.sizeBytes = info.size();
            node.iconPath = "exe";
        } else {
            node.type = "file";
            node.sizeBytes = info.size();
            node.iconPath = "file";
        }
        m_files.append(node);
    }

    endResetModel();
}

QString VoltraFileSystemModel::formatSize(qint64 bytes) const {
    if (bytes == 0) return "--";
    if (bytes < 1024) return QString::number(bytes) + " B";
    if (bytes < 1024 * 1024) return QString::number(bytes / 1024) + " KB";
    if (bytes < 1024 * 1024 * 1024) return QString::number(bytes / (1024 * 1024)) + " MB";
    return QString::number(bytes / (1024 * 1024 * 1024)) + " GB";
}

// ----------------------------------------------------------------------------
// Path-based file operations (backing DesktopDaemon's file invokables)
// ----------------------------------------------------------------------------

QStringList VoltraFileSystemModel::listFiles(const QString &path)
{
    const QDir dir(path);
    if (!dir.exists()) {
        qWarning() << "[VFS-MODEL] listFiles: no such directory:" << path;
        return {};
    }
    return dir.entryList(QDir::Files | QDir::NoDotAndDotDot, QDir::Name);
}

bool VoltraFileSystemModel::createDirectory(const QString &path)
{
    // mkpath creates every missing parent, like mkdir -p.
    const bool ok = QDir().mkpath(path);
    if (!ok)
        qWarning() << "[VFS-MODEL] createDirectory failed:" << path;
    return ok;
}

bool VoltraFileSystemModel::deleteFile(const QString &path)
{
    const QFileInfo info(path);
    if (info.isDir()) {
        const bool ok = QDir(path).removeRecursively();
        if (!ok)
            qWarning() << "[VFS-MODEL] removeRecursively failed:" << path;
        return ok;
    }
    if (!info.exists())
        return false;
    const bool ok = QFile::remove(path);
    if (!ok)
        qWarning() << "[VFS-MODEL] deleteFile failed:" << path;
    return ok;
}

QString VoltraFileSystemModel::readFile(const QString &path)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly | QIODevice::Text)) {
        qWarning() << "[VFS-MODEL] readFile failed:" << path << file.errorString();
        return {};
    }
    return QString::fromUtf8(file.readAll());
}

bool VoltraFileSystemModel::writeFile(const QString &path, const QString &content)
{
    QFile file(path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Text)) {
        qWarning() << "[VFS-MODEL] writeFile failed:" << path << file.errorString();
        return false;
    }
    const QByteArray bytes = content.toUtf8();
    return file.write(bytes) == bytes.size();
}

bool VoltraFileSystemModel::renamePath(const QString &oldPath, const QString &newPath)
{
    if (oldPath.isEmpty() || newPath.isEmpty())
        return false;
    if (QFileInfo::exists(newPath)) {
        qWarning() << "[VFS-MODEL] renamePath target exists:" << newPath;
        return false;
    }
    if (!QFile::rename(oldPath, newPath)) {
        qWarning() << "[VFS-MODEL] renamePath failed:" << oldPath << "->" << newPath;
        return false;
    }
    if (QFileInfo(oldPath).path() == m_currentPath || QFileInfo(newPath).path() == m_currentPath)
        fetchDirectoryContents();
    return true;
}

bool VoltraFileSystemModel::movePath(const QString &sourcePath, const QString &destinationPath)
{
    return renamePath(sourcePath, destinationPath);
}

bool VoltraFileSystemModel::copyFilePath(const QString &sourcePath, const QString &destinationPath)
{
    QFileInfo src(sourcePath);
    if (!src.exists() || !src.isFile()) {
        qWarning() << "[VFS-MODEL] copyFilePath source missing/not a file:" << sourcePath;
        return false;
    }
    if (QFileInfo::exists(destinationPath))
        QFile::remove(destinationPath);
    if (!QFile::copy(sourcePath, destinationPath)) {
        qWarning() << "[VFS-MODEL] copyFilePath failed:" << sourcePath << "->" << destinationPath;
        return false;
    }
    if (QFileInfo(destinationPath).path() == m_currentPath)
        fetchDirectoryContents();
    return true;
}

void VoltraFileSystemModel::newFolder(const QString &name)
{
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty())
        return;
    const QString path = QDir(m_currentPath).absoluteFilePath(trimmed);
    if (createDirectory(path))
        fetchDirectoryContents();
}

void VoltraFileSystemModel::deleteAt(int index)
{
    if (index < 0 || index >= m_files.count())
        return;
    const QString path = QDir(m_currentPath).absoluteFilePath(m_files[index].name);
    if (deleteFile(path))
        fetchDirectoryContents();
}

void VoltraFileSystemModel::renameAt(int index, const QString &newName)
{
    if (index < 0 || index >= m_files.count())
        return;
    const QString trimmed = newName.trimmed();
    if (trimmed.isEmpty())
        return;
    const QString oldPath = QDir(m_currentPath).absoluteFilePath(m_files[index].name);
    const QString newPath = QDir(m_currentPath).absoluteFilePath(trimmed);
    renamePath(oldPath, newPath);
}

QString VoltraFileSystemModel::homePath() const
{
    return QDir::homePath();
}

QString VoltraFileSystemModel::documentsPath() const
{
    const QString p = QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation);
    return p.isEmpty() ? QDir::homePath() : p;
}

QString VoltraFileSystemModel::downloadsPath() const
{
    const QString p = QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
    return p.isEmpty() ? QDir::homePath() : p;
}

QString VoltraFileSystemModel::picturesPath() const
{
    const QString p = QStandardPaths::writableLocation(QStandardPaths::PicturesLocation);
    return p.isEmpty() ? QDir::homePath() : p;
}
