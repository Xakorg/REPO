#ifndef VOLTRA_FILE_SYSTEM_MODEL_H
#define VOLTRA_FILE_SYSTEM_MODEL_H

#include <QAbstractListModel>
#include <QList>
#include <QString>
#include <QDateTime>

// ----------------------------------------------------------------------------
// VoltraOS - NVMe Virtual File System Model
// ----------------------------------------------------------------------------
// This C++ class acts as the bridge between the Voltra Kernel VFS (NVMe/FAT32)
// and the QML User Interface. It parses directory structures and provides
// high-speed hardware-accelerated data to the GUI.

struct VoltraFileNode {
    QString name;
    QString type;      // "directory", "file", "image", "executable"
    qint64 sizeBytes;
    QDateTime lastModified;
    QString iconPath;
};

class VoltraFileSystemModel : public QAbstractListModel {
    Q_OBJECT
    Q_PROPERTY(QString currentPath READ currentPath WRITE setCurrentPath NOTIFY currentPathChanged)
    Q_PROPERTY(int fileCount READ rowCount NOTIFY currentPathChanged)

public:
    enum FileRoles {
        NameRole = Qt::UserRole + 1,
        TypeRole,
        SizeRole,
        ModifiedRole,
        IconRole
    };

    explicit VoltraFileSystemModel(QObject *parent = nullptr);

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    QString currentPath() const;
    void setCurrentPath(const QString &path);

    // QML Invokables for File Operations
    Q_INVOKABLE void navigateUp();
    Q_INVOKABLE void openFolder(int index);
    Q_INVOKABLE void executeFile(int index);
    Q_INVOKABLE void xakAutoOrganize(); // AI Auto-organization
    Q_INVOKABLE QString homePath() const;
    Q_INVOKABLE QString documentsPath() const;
    Q_INVOKABLE QString downloadsPath() const;
    Q_INVOKABLE QString picturesPath() const;
    Q_INVOKABLE void refreshView();              // re-reads the current folder
    Q_INVOKABLE static QString formatSizeStatic(qint64 bytes); // shared with services

    // Path-based file operations used by the desktop daemon's QML invokables
    // (DesktopDaemon::listFiles/createDirectory/deleteFile/readFile/writeFile
    // delegate here). All operations are real filesystem I/O.
    Q_INVOKABLE QStringList listFiles(const QString &path);
    Q_INVOKABLE bool createDirectory(const QString &path);
    Q_INVOKABLE bool deleteFile(const QString &path);
    Q_INVOKABLE bool renamePath(const QString &oldPath, const QString &newPath);
    Q_INVOKABLE bool movePath(const QString &sourcePath, const QString &destinationPath);
    Q_INVOKABLE bool copyFilePath(const QString &sourcePath, const QString &destinationPath);
    Q_INVOKABLE QString readFile(const QString &path);
    Q_INVOKABLE bool writeFile(const QString &path, const QString &content);

    // Convenience ops on the currently viewed directory/selection.
    Q_INVOKABLE void newFolder(const QString &name);
    Q_INVOKABLE void deleteAt(int index);
    Q_INVOKABLE void renameAt(int index, const QString &newName);

signals:
    void currentPathChanged();
    void aiOrganizationComplete(const QString &summary);

private:
    void fetchDirectoryContents();
    QString formatSize(qint64 bytes) const;

    QString m_currentPath;
    QList<VoltraFileNode> m_files;
};

#endif // VOLTRA_FILE_SYSTEM_MODEL_H
