#include "WorkspaceModel.h"
#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QDateTime>
#include <functional>
#include <QDebug>

namespace Xakcode {
namespace Model {

WorkspaceModel::WorkspaceModel(QObject *parent)
    : QAbstractItemModel(parent)
    , m_root(nullptr)
    , m_rootPath(QDir::currentPath())
    , m_fileCount(0)
    , m_dirCount(0)
{
    m_root = createNode(m_rootPath, nullptr);
    loadChildren(m_root);
    recount();
}

WorkspaceModel::~WorkspaceModel()
{
    deleteSubtree(m_root);
}

QString WorkspaceModel::rootPath() const
{
    return m_rootPath;
}

void WorkspaceModel::setRootPath(const QString &path)
{
    if (m_rootPath == path) {
        return;
    }
    beginResetModel();
    deleteSubtree(m_root);
    m_rootPath = path;
    m_root = createNode(m_rootPath, nullptr);
    loadChildren(m_root);
    recount();
    endResetModel();
    emit rootPathChanged();
}

int WorkspaceModel::fileCount() const
{
    return m_fileCount;
}

int WorkspaceModel::dirCount() const
{
    return m_dirCount;
}

QModelIndex WorkspaceModel::index(int row, int column, const QModelIndex &parent) const
{
    if (!hasIndex(row, column, parent)) {
        return QModelIndex();
    }
    Node *parentNode = parent.isValid() ? static_cast<Node *>(parent.internalPointer()) : m_root;
    if (row < 0 || row >= parentNode->children.size()) {
        return QModelIndex();
    }
    return createIndex(row, column, parentNode->children[row]);
}

QModelIndex WorkspaceModel::parent(const QModelIndex &child) const
{
    if (!child.isValid()) {
        return QModelIndex();
    }
    Node *node = static_cast<Node *>(child.internalPointer());
    Node *parentNode = node->parent;
    if (!parentNode || parentNode == m_root) {
        return QModelIndex();
    }
    int row = parentNode->parent ? parentNode->parent->children.indexOf(parentNode) : 0;
    return createIndex(row, 0, parentNode);
}

int WorkspaceModel::rowCount(const QModelIndex &parent) const
{
    if (!parent.isValid()) {
        return m_root ? m_root->children.size() : 0;
    }
    Node *node = static_cast<Node *>(parent.internalPointer());
    if (!node->isDir || !node->loaded) {
        return 0;
    }
    return node->children.size();
}

int WorkspaceModel::columnCount(const QModelIndex &) const
{
    return 1;
}

QVariant WorkspaceModel::data(const QModelIndex &index, int role) const
{
    if (!index.isValid()) {
        return QVariant();
    }
    Node *node = static_cast<Node *>(index.internalPointer());
    switch (role) {
    case Qt::DisplayRole:
    case NameRole:
        return node->name;
    case PathRole:
        return node->path;
    case RelativePathRole:
        return node->relativePath;
    case IsDirRole:
        return node->isDir;
    case ExpandedRole:
        return node->expanded;
    case SizeRole:
        return node->size;
    case ModifiedRole:
        return node->modified;
    default:
        return QVariant();
    }
}

QHash<int, QByteArray> WorkspaceModel::roleNames() const
{
    QHash<int, QByteArray> roles;
    roles[Qt::DisplayRole] = "display";
    roles[PathRole] = "path";
    roles[NameRole] = "name";
    roles[IsDirRole] = "isDir";
    roles[ExpandedRole] = "expanded";
    roles[SizeRole] = "size";
    roles[ModifiedRole] = "modified";
    roles[RelativePathRole] = "relativePath";
    return roles;
}

QModelIndex WorkspaceModel::indexForPath(const QString &path) const
{
    QModelIndex result;
    Node *node = findNodeInternal(path);
    if (node && node != m_root) {
        Node *p = node->parent ? node->parent : m_root;
        int row = p->children.indexOf(node);
        if (row >= 0) {
            result = createIndex(row, 0, node);
        }
    }
    return result;
}

void WorkspaceModel::expand(const QModelIndex &index)
{
    if (!index.isValid()) {
        return;
    }
    Node *node = static_cast<Node *>(index.internalPointer());
    if (!node->isDir || node->expanded) {
        return;
    }
    if (!node->loaded) {
        loadChildren(node);
    }
    node->expanded = true;
    emit dataChanged(index, index);
    emit nodeExpanded(node->path);
}

void WorkspaceModel::collapse(const QModelIndex &index)
{
    if (!index.isValid()) {
        return;
    }
    Node *node = static_cast<Node *>(index.internalPointer());
    if (!node->expanded) {
        return;
    }
    node->expanded = false;
    emit dataChanged(index, index);
    emit nodeCollapsed(node->path);
}

void WorkspaceModel::toggle(const QModelIndex &index)
{
    if (!index.isValid()) {
        return;
    }
    Node *node = static_cast<Node *>(index.internalPointer());
    if (node->expanded) {
        collapse(index);
    } else {
        expand(index);
    }
}

void WorkspaceModel::refresh()
{
    beginResetModel();
    deleteSubtree(m_root);
    m_root = createNode(m_rootPath, nullptr);
    loadChildren(m_root);
    recount();
    endResetModel();
    emit refreshed();
}

bool WorkspaceModel::createFile(const QString &parentPath, const QString &name)
{
    QString full = QDir(parentPath).filePath(name);
    QFile f(full);
    if (f.exists()) {
        emit error("File already exists");
        return false;
    }
    if (!f.open(QIODevice::WriteOnly)) {
        emit error("Cannot create file");
        return false;
    }
    f.close();
    refresh();
    emit fileCreated(full);
    return true;
}

bool WorkspaceModel::createDir(const QString &parentPath, const QString &name)
{
    QString full = QDir(parentPath).filePath(name);
    if (QDir().mkdir(full)) {
        refresh();
        emit dirCreated(full);
        return true;
    }
    return false;
}

bool WorkspaceModel::removePath(const QString &path)
{
    QFileInfo info(path);
    bool ok = false;
    if (info.isDir()) {
        ok = QDir(path).removeRecursively();
    } else if (info.isFile()) {
        ok = QFile::remove(path);
    }
    if (ok) {
        refresh();
        emit pathRemoved(path);
    }
    return ok;
}

bool WorkspaceModel::renamePath(const QString &path, const QString &newName)
{
    QFileInfo info(path);
    QString newPath = info.dir().filePath(newName);
    if (QFile::rename(path, newPath)) {
        refresh();
        emit pathRenamed(path, newPath);
        return true;
    }
    return false;
}

QStringList WorkspaceModel::selectedPaths(const QModelIndexList &selection) const
{
    QStringList paths;
    for (const auto &index : selection) {
        Node *node = static_cast<Node *>(index.internalPointer());
        if (node) {
            paths.append(node->path);
        }
    }
    return paths;
}

QVariantMap WorkspaceModel::nodeInfo(const QModelIndex &index) const
{
    QVariantMap m;
    if (!index.isValid()) {
        return m;
    }
    Node *node = static_cast<Node *>(index.internalPointer());
    m.insert("path", node->path);
    m.insert("name", node->name);
    m.insert("isDir", node->isDir);
    m.insert("size", node->size);
    m.insert("modified", node->modified);
    m.insert("relativePath", node->relativePath);
    return m;
}

QModelIndex WorkspaceModel::findNode(const QString &path) const
{
    return indexForPath(path);
}

Node *WorkspaceModel::createNode(const QString &path, Node *parent)
{
    Node *node = new Node;
    node->path = path;
    node->name = QFileInfo(path).fileName();
    node->relativePath = QDir(m_rootPath).relativeFilePath(path);
    QFileInfo info(path);
    node->isDir = info.isDir();
    node->expanded = false;
    node->loaded = false;
    node->size = info.size();
    node->modified = info.lastModified().toMSecsSinceEpoch();
    node->parent = parent;
    return node;
}

Node *WorkspaceModel::nodeForIndex(const QModelIndex &index) const
{
    if (!index.isValid()) {
        return m_root;
    }
    return static_cast<Node *>(index.internalPointer());
}

void WorkspaceModel::loadChildren(Node *node)
{
    if (node->loaded) {
        return;
    }
    clearChildren(node);
    QDir dir(node->path);
    QFileInfoList infos = dir.entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::DirsFirst);
    for (const auto &info : infos) {
        if (info.fileName() == ".git") {
            continue;
        }
        if (info.isSymLink()) {
            continue;
        }
        Node *child = createNode(info.absoluteFilePath(), node);
        child->isDir = info.isDir();
        child->size = info.size();
        child->modified = info.lastModified().toMSecsSinceEpoch();
        node->children.append(child);
    }
    node->loaded = true;
}

void WorkspaceModel::clearChildren(Node *node)
{
    for (auto *child : node->children) {
        deleteSubtree(child);
    }
    node->children.clear();
    node->loaded = false;
}

void WorkspaceModel::recount()
{
    m_fileCount = 0;
    m_dirCount = 0;
    std::function<void(Node*)> visit = [&](Node *n) {
        if (n->isDir) {
            ++m_dirCount;
        } else {
            ++m_fileCount;
        }
        for (auto *c : n->children) {
            visit(c);
        }
    };
    if (m_root) {
        visit(m_root);
    }
    emit fileCountChanged();
    emit dirCountChanged();
}

void WorkspaceModel::deleteSubtree(Node *node)
{
    if (!node) {
        return;
    }
    for (auto *child : node->children) {
        deleteSubtree(child);
    }
    node->children.clear();
    delete node;
}

Node *WorkspaceModel::findNodeInternal(const QString &path) const
{
    std::function<Node*(Node*)> search = [&](Node *n) -> Node * {
        if (n->path == path) {
            return n;
        }
        for (auto *c : n->children) {
            Node *result = search(c);
            if (result) {
                return result;
            }
        }
        return nullptr;
    };
    return m_root ? search(m_root) : nullptr;
}
}
}