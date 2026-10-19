#ifndef XAKCODE_WORKSPACE_MODEL_H
#define XAKCODE_WORKSPACE_MODEL_H

#include <QAbstractItemModel>
#include <QString>
#include <QList>
#include <QVariantMap>
#include <QCryptographicHash>

namespace Xakcode {
namespace Model {

struct Node {
    QString path;
    QString name;
    QString relativePath;
    bool isDir;
    bool expanded;
    bool loaded;
    qint64 size;
    qint64 modified;
    Node *parent;
    QList<Node *> children;
};

class WorkspaceModel : public QAbstractItemModel
{
    Q_OBJECT
    Q_PROPERTY(QString rootPath READ rootPath WRITE setRootPath NOTIFY rootPathChanged)
    Q_PROPERTY(int fileCount READ fileCount NOTIFY fileCountChanged)
    Q_PROPERTY(int dirCount READ dirCount NOTIFY dirCountChanged)

public:
    enum Roles {
        PathRole = Qt::UserRole + 1,
        NameRole,
        IsDirRole,
        ExpandedRole,
        SizeRole,
        ModifiedRole,
        RelativePathRole
    };
    Q_ENUM(Roles)

    explicit WorkspaceModel(QObject *parent = nullptr);
    ~WorkspaceModel() override;

    QString rootPath() const;
    void setRootPath(const QString &path);
    int fileCount() const;
    int dirCount() const;

    QModelIndex index(int row, int column, const QModelIndex &parent = QModelIndex()) const override;
    QModelIndex parent(const QModelIndex &child) const override;
    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    int columnCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    Q_INVOKABLE QModelIndex indexForPath(const QString &path) const;
    Q_INVOKABLE void expand(const QModelIndex &index);
    Q_INVOKABLE void collapse(const QModelIndex &index);
    Q_INVOKABLE void toggle(const QModelIndex &index);
    Q_INVOKABLE void refresh();
    Q_INVOKABLE bool createFile(const QString &parentPath, const QString &name);
    Q_INVOKABLE bool createDir(const QString &parentPath, const QString &name);
    Q_INVOKABLE bool removePath(const QString &path);
    Q_INVOKABLE bool renamePath(const QString &path, const QString &newName);
    Q_INVOKABLE QStringList selectedPaths(const QModelIndexList &selection) const;
    Q_INVOKABLE QVariantMap nodeInfo(const QModelIndex &index) const;
    Q_INVOKABLE QModelIndex findNode(const QString &path) const;

signals:
    void rootPathChanged();
    void fileCountChanged();
    void dirCountChanged();
    void refreshed();
    void nodeExpanded(const QString &path);
    void nodeCollapsed(const QString &path);
    void error(const QString &message);
    void fileCreated(const QString &path);
    void dirCreated(const QString &path);
    void pathRemoved(const QString &path);
    void pathRenamed(const QString &oldPath, const QString &newPath);

private:
    Node *findNodeInternal(const QString &path) const;
    Node *createNode(const QString &path, Node *parent);
    Node *nodeForIndex(const QModelIndex &index) const;
    void loadChildren(Node *node);
    void clearChildren(Node *node);
    void recount();
    void deleteSubtree(Node *node);
    Node *m_root;
    QString m_rootPath;
    int m_fileCount;
    int m_dirCount;
};

} // namespace Model
} // namespace Xakcode

#endif // XAKCODE_WORKSPACE_MODEL_H
