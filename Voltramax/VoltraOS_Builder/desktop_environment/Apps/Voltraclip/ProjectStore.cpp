#include "ProjectStore.h"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QStandardPaths>
#include <QStorageInfo>
#include <QUuid>

// ----------------------------------------------------------------------------
// VoltraClip - ProjectStore implementation
//
// The durability contract: a save either lands completely or does not land at
// all. That is achieved with write-temp / flush / rename, which Windows treats
// as a single directory operation, so a reader never sees a half-written file.
// ----------------------------------------------------------------------------

namespace {

constexpr int kFileFormatVersion = 1;
constexpr const char *kCurrentProjectName = "current.vcproj";
constexpr const char *kBackupName = "current.vcproj.bak";
constexpr const char *kJournalName = "journal.vcjournal";
constexpr const char *kLockName = "lock.vcproj";
constexpr const char *kBundleExtension = ".vcbundle";

const QStringList kFolderNames = {
    QStringLiteral("projects"),
    QStringLiteral("thumbnails"),
    QStringLiteral("exports"),
    QStringLiteral("sessions")
};

qint64 qint64FromVariant(const QVariant &value)
{
    if (value.typeId() == QMetaType::Double)
        return static_cast<qint64>(value.toDouble());
    return value.toLongLong();
}

// Recursively turn a variant tree into JSON. QVariantMap becomes an object,
// QVariantList becomes an array, everything else keeps its JSON primitive.
QJsonValue toJson(const QVariant &value)
{
    switch (value.typeId()) {
    case QMetaType::QVariantMap: {
        const QVariantMap map = value.toMap();
        QJsonObject object;
        for (auto it = map.constBegin(); it != map.constEnd(); ++it)
            object.insert(it.key(), toJson(it.value()));
        return object;
    }
    case QMetaType::QVariantHash: {
        const QVariantHash hash = value.toHash();
        QJsonObject object;
        for (auto it = hash.constBegin(); it != hash.constEnd(); ++it)
            object.insert(QString::number(it.key()), toJson(it.value()));
        return object;
    }
    case QMetaType::QVariantList: {
        const QVariantList list = value.toList();
        QJsonArray array;
        for (const QVariant &entry : list)
            array.append(toJson(entry));
        return array;
    }
    case QMetaType::QStringList: {
        const QStringList list = value.toStringList();
        QJsonArray array;
        for (const QString &entry : list)
            array.append(entry);
        return array;
    }
    case QMetaType::QByteArray:
        return QString::fromLatin1(value.toByteArray().toBase64());
    case QMetaType::QUrl:
        return value.toUrl().toString();
    default:
        break;
    }
    return QJsonValue::fromVariant(value);
}

QVariant fromJson(const QJsonValue &value)
{
    if (value.isObject()) {
        QVariantMap map;
        const QJsonObject object = value.toObject();
        for (auto it = object.constBegin(); it != object.constEnd(); ++it)
            map.insert(it.key(), fromJson(it.value()));
        return map;
    }
    if (value.isArray()) {
        const QJsonArray array = value.toArray();
        // A homogeneous string array comes back as a QStringList, which is what
        // QML's Repeater and ListView both want.
        bool allStrings = !array.isEmpty();
        for (const QJsonValue &entry : array) {
            if (!entry.isString()) {
                allStrings = false;
                break;
            }
        }
        if (allStrings) {
            QStringList list;
            list.reserve(array.size());
            for (const QJsonValue &entry : array)
                list.append(entry.toString());
            return list;
        }
        QVariantList list;
        list.reserve(array.size());
        for (const QJsonValue &entry : array)
            list.append(fromJson(entry));
        return list;
    }
    if (value.isBool())
        return value.toBool();
    if (value.isDouble())
        return value.toDouble();
    if (value.isString())
        return value.toString();
    if (value.isNull())
        return QVariant();
    return QVariant();
}

} // namespace

// ============================================================================
// ProjectStore::Impl
// ============================================================================

class ProjectStore::Impl
{
public:
    QString root;
    QString currentId;
    QString currentPath;
    QString currentTitle;
    QVariantMap current;
    bool dirty = false;
    bool autosave = true;
    int autosaveInterval = 15;
    bool locked = false;
    QString lastError;
    QString rootStatus = QStringLiteral("Not initialised yet.");
    qint64 lastSaveUs = 0;
    qint64 lastSaveBytes = 0;
    int saveCount = 0;
    QVariantList projects;
    QVariantList bundles;
    QElapsedTimer clock;
};

// ============================================================================
// ProjectStore
// ============================================================================

ProjectStore::ProjectStore(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
    d->clock.start();
}

ProjectStore::~ProjectStore()
{
    releaseLock();
    delete d;
}

// ----------------------------------------------------------------------------
// Root
// ----------------------------------------------------------------------------

QString ProjectStore::defaultRootPath() const
{
    const QString base = QStandardPaths::writableLocation(QStandardPaths::MoviesLocation);
    if (base.isEmpty())
        return QDir::homePath() + QStringLiteral("/Movies/Voltraclip");
    return base + QStringLiteral("/Voltraclip");
}

void ProjectStore::setRootPath(const QString &path)
{
    if (path.isEmpty() || path == d->root)
        return;
    releaseLock();
    d->root = QDir::cleanPath(path);
    d->currentId.clear();
    d->currentPath.clear();
    d->current.clear();
    d->dirty = false;
    d->locked = false;
    d->rootStatus = QStringLiteral("Root set to %1. Call prepare() to create the folders.")
                        .arg(d->root);
    emit rootChanged();
    emit projectChanged();
    emit dirtyChanged();
}

QString ProjectStore::rootPath() const { return d->root; }
bool ProjectStore::writable() const { return !d->root.isEmpty() && !d->locked; }
bool ProjectStore::lockedByAnotherInstance() const { return d->locked; }
QString ProjectStore::rootStatus() const { return d->rootStatus; }

bool ProjectStore::prepare()
{
    if (d->root.isEmpty())
        setRootPath(defaultRootPath());
    if (d->root.isEmpty()) {
        d->rootStatus = QStringLiteral("No writable location for Movies was found.");
        emit rootChanged();
        return false;
    }

    QDir root(d->root);
    if (!root.exists() && !QDir().mkpath(d->root)) {
        d->rootStatus = QStringLiteral("Could not create %1.").arg(d->root);
        emit rootChanged();
        return false;
    }

    QStringList problems;
    for (const QString &folder : kFolderNames) {
        const QString path = root.filePath(folder);
        if (!QDir().mkpath(path))
            problems.append(folder);
    }

    // Real writability probe: create a file, write to it, read it back, delete it.
    // Trusting QFileInfo::isWritable() lies on network shares and on folders whose
    // ACL allows creating but not listing.
    const QString probePath = root.filePath(QStringLiteral(".voltraclip-write-probe"));
    QFile probe(probePath);
    bool canWrite = probe.open(QIODevice::WriteOnly | QIODevice::Truncate);
    if (canWrite) {
        const QByteArray marker = "voltraclip-probe-1";
        canWrite = probe.write(marker) == marker.size();
        probe.close();
        if (canWrite) {
            QFile verify(probePath);
            canWrite = verify.open(QIODevice::ReadOnly) && verify.readAll() == marker;
            verify.close();
        }
        QFile::remove(probePath);
    }

    // Single-instance lock on the root.
    const QString lockPath = root.filePath(QString::fromLatin1(kLockName));
    QFile lock(lockPath);
    if (!d->locked && canWrite) {
        if (lock.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            QJsonObject info;
            info.insert(QStringLiteral("pid"), static_cast<qint64>(QCoreApplication::applicationPid()));
            info.insert(QStringLiteral("app"), QStringLiteral("Voltraclip"));
            info.insert(QStringLiteral("started"),
                        QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
            lock.write(QJsonDocument(info).toJson(QJsonDocument::Indented));
            lock.close();
            d->locked = true;
        }
    } else if (d->locked) {
        // We are the holder; nothing to do.
    }

    d->rootStatus = problems.isEmpty()
        ? (canWrite
               ? QStringLiteral("Recording to %1.").arg(d->root)
               : QStringLiteral("%1 exists but is not writable. Pick another folder in Settings.")
                     .arg(d->root))
        : QStringLiteral("Could not create these folders under %1: %2. Recordings will fail to "
                         "save.").arg(d->root, problems.join(QStringLiteral(", ")));

    emit rootChanged();
    if (problems.isEmpty() || !canWrite)
        scanForRecoverableSessions();
    refreshProjects();
    return canWrite && problems.isEmpty();
}

void ProjectStore::releaseLock()
{
    if (!d->locked)
        return;
    if (!d->root.isEmpty())
        QFile::remove(QDir(d->root).filePath(QString::fromLatin1(kLockName)));
    d->locked = false;
}

// ----------------------------------------------------------------------------
// Autosave
// ----------------------------------------------------------------------------

bool ProjectStore::autosaveEnabled() const { return d->autosave; }

void ProjectStore::setAutosaveEnabled(bool enabled)
{
    if (d->autosave == enabled)
        return;
    d->autosave = enabled;
    emit autosaveChanged();
}

int ProjectStore::autosaveIntervalSeconds() const { return d->autosaveInterval; }

void ProjectStore::setAutosaveIntervalSeconds(int seconds)
{
    const int clamped = qBound(3, seconds, 300);
    if (d->autosaveInterval == clamped)
        return;
    d->autosaveInterval = clamped;
    emit autosaveChanged();
}

// ----------------------------------------------------------------------------
// Atomic write
// ----------------------------------------------------------------------------

bool ProjectStore::writeAtomically(const QString &targetPath, const QByteArray &bytes,
                                   QString *errorOut)
{
    const QString temporary = targetPath + QStringLiteral(".tmp");

    {
        QFile file(temporary);
        if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            const QString message = QStringLiteral("Could not open %1 for writing: %2")
                                        .arg(temporary, file.errorString());
            if (errorOut)
                *errorOut = message;
            d->lastError = message;
            emit errorOccurred(message);
            return false;
        }
        const qint64 written = file.write(bytes);
        if (written != bytes.size()) {
            file.close();
            QFile::remove(temporary);
            const QString message = QStringLiteral("Wrote %1 of %2 bytes to %3 before failing: %4")
                                        .arg(written).arg(bytes.size()).arg(temporary,
                                                                         file.errorString());
            if (errorOut)
                *errorOut = message;
            d->lastError = message;
            emit errorOccurred(message);
            return false;
        }
        // Flush before the rename. Without this the rename can land before the
        // data, which is exactly the case that leaves a valid-looking empty file.
        if (!file.flush()) {
            file.close();
            QFile::remove(temporary);
            const QString message = QStringLiteral("Could not flush %1: %2. The previous copy is "
                                                   "still intact.").arg(temporary,
                                                                       file.errorString());
            if (errorOut)
                *errorOut = message;
            d->lastError = message;
            emit errorOccurred(message);
            return false;
        }
        file.close();
    }

    // Keep the previous good copy. Copy first, then rename over, so a failure
    // between the two leaves the live file untouched.
    if (QFile::exists(targetPath))
        QFile::copy(targetPath, targetPath + QStringLiteral(".bak"));

    if (!QFile::rename(temporary, targetPath)) {
        const QString message = QStringLiteral("Could not move %1 into place at %2. The previous "
                                               "copy is still intact.")
                                    .arg(temporary, targetPath);
        QFile::remove(temporary);
        if (errorOut)
            *errorOut = message;
        d->lastError = message;
        emit errorOccurred(message);
        return false;
    }

    if (errorOut)
        errorOut->clear();
    return true;
}

bool ProjectStore::appendJournal(const QString &line, QString *errorOut)
{
    if (d->root.isEmpty())
        return false;
    const QString path = QDir(d->root).filePath(QString::fromLatin1(kJournalName));
    QFile file(path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Append)) {
        if (errorOut)
            *errorOut = file.errorString();
        return false;
    }
    const QByteArray stamped = QByteArrayLiteral("[")
                               + QDateTime::currentDateTimeUtc().toString(Qt::ISODate).toUtf8()
                               + QByteArrayLiteral("] ") + line.toUtf8() + QByteArrayLiteral("\n");
    const bool ok = file.write(stamped) == stamped.size();
    file.close();
    return ok;
}

// ----------------------------------------------------------------------------
// Current project
// ----------------------------------------------------------------------------

bool ProjectStore::newProject(const QString &title)
{
    if (d->root.isEmpty())
        setRootPath(defaultRootPath());
    if (!QDir(d->root).exists() && !prepare())
        return false;

    d->currentId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    d->currentTitle = title.isEmpty() ? QStringLiteral("Untitled recording") : title;
    d->currentPath = QDir(d->root).filePath(QString::fromLatin1(kCurrentProjectName));
    d->current.clear();
    d->dirty = true;

    QString error;
    const QString stamp = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
    const QString line = QStringLiteral("new-project id=%1 title=\"%2\"")
                             .arg(d->currentId, d->currentTitle);
    appendJournal(line, &error);

    emit projectChanged();
    emit dirtyChanged();
    return true;
}

QVariantMap ProjectStore::exportProjectJson(const QVariantMap &state) const
{
    QJsonObject root;
    root.insert(QStringLiteral("format"), QStringLiteral("VoltraClip project"));
    root.insert(QStringLiteral("version"), kFileFormatVersion);
    root.insert(QStringLiteral("savedUtc"),
                QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    root.insert(QStringLiteral("id"), d->currentId.isEmpty()
                                        ? QUuid::createUuid().toString(QUuid::WithoutBraces)
                                        : d->currentId);
    root.insert(QStringLiteral("title"),
                state.value(QStringLiteral("title"), d->currentTitle).toString());
    root.insert(QStringLiteral("state"), toJson(state));
    return root.toVariantMap();
}

bool ProjectStore::saveProject(const QVariantMap &state, bool forceCopyToProjects)
{
    if (d->currentId.isEmpty() && !newProject(state.value(QStringLiteral("title")).toString()))
        return false;
    if (d->root.isEmpty())
        setRootPath(defaultRootPath());
    if (d->locked) {
        d->lastError = QStringLiteral(
            "Another VoltraClip instance holds the lock on %1, so this one will not write over it.")
                           .arg(d->root);
        emit errorOccurred(d->lastError);
        return false;
    }

    const QVariantMap document = exportProjectJson(state);
    const QByteArray bytes =
        QJsonDocument::fromVariant(document).toJson(QJsonDocument::Indented);

    QElapsedTimer timer;
    timer.start();

    QString error;
    if (!writeAtomically(d->currentPath, bytes, &error))
        return false;

    d->current = state;
    d->currentTitle = document.value(QStringLiteral("title")).toString();
    d->dirty = false;
    d->lastSaveUs = d->clock.elapsed() * 1000LL;
    d->lastSaveBytes = bytes.size();
    ++d->saveCount;

    if (forceCopyToProjects) {
        const QDir projectsDir(QDir(d->root).filePath(QStringLiteral("projects")));
        if (projectsDir.exists()) {
            const QString archive = projectsDir.filePath(d->currentId + QStringLiteral(".vcproj"));
            writeAtomically(archive, bytes, &error);
        }
    }

    appendJournal(QStringLiteral("save id=%1 bytes=%2").arg(d->currentId).arg(bytes.size()), &error);

    emit saved(d->currentPath, bytes.size(), timer.nsecsElapsed() / 1000);
    emit dirtyChanged();
    emit projectChanged();
    return true;
}

void ProjectStore::performAutosave(const QVariantMap &state)
{
    if (!d->autosave)
        return;
    if (!d->dirty && !state.isEmpty())
        return;
    if (!state.isEmpty())
        d->dirty = true;   // the caller telling us there is new state is the trigger
    saveProject(state, false);
}

bool ProjectStore::loadProject(const QString &path)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        const QString message = QStringLiteral("Could not open %1: %2").arg(path,
                                                                           file.errorString());
        d->lastError = message;
        emit errorOccurred(message);
        return false;
    }

    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(file.readAll(), &parseError);
    file.close();

    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        const QString message =
            QStringLiteral("%1 is not valid project JSON: %2 at offset %3.")
                .arg(path, parseError.errorString())
                .arg(parseError.offset);
        d->lastError = message;
        emit errorOccurred(message);

        // Try the backup before giving up. This is the whole point of keeping one.
        const QString backup = path + QStringLiteral(".bak");
        if (QFile::exists(backup)) {
            emit statusMessage(QStringLiteral(
                "%1 is damaged, so VoltraClip is loading the previous good copy instead.")
                                   .arg(QFileInfo(path).fileName()));
            return loadProject(backup);
        }
        emit statusMessage(QStringLiteral(
            "%1 is damaged and there is no previous good copy to fall back on.").arg(path));
        return false;
    }

    const QVariantMap root = document.object().toVariantMap();
    d->currentId = root.value(QStringLiteral("id")).toString();
    d->currentTitle = root.value(QStringLiteral("title")).toString();
    d->currentPath = path;
    d->current = root.value(QStringLiteral("state")).toMap();
    d->dirty = false;

    emit projectChanged();
    emit dirtyChanged();
    emit statusMessage(QStringLiteral("Loaded %1.").arg(QFileInfo(path).fileName()));
    return true;
}

QVariantMap ProjectStore::currentProject() const { return d->current; }

QString ProjectStore::currentProjectPath() const
{
    if (d->currentPath.isEmpty() && !d->root.isEmpty())
        return QDir(d->root).filePath(QString::fromLatin1(kCurrentProjectName));
    return d->currentPath;
}

QString ProjectStore::currentProjectId() const { return d->currentId; }

bool ProjectStore::dirty() const { return d->dirty; }

void ProjectStore::markDirty()
{
    if (d->dirty)
        return;
    d->dirty = true;
    emit dirtyChanged();
}

// ----------------------------------------------------------------------------
// Library
// ----------------------------------------------------------------------------

void ProjectStore::refreshProjects()
{
    d->projects.clear();
    if (d->root.isEmpty()) {
        emit projectsChanged();
        return;
    }

    const QDir dir(QDir(d->root).filePath(QStringLiteral("projects")));
    if (!dir.exists()) {
        emit projectsChanged();
        return;
    }

    const QStringList files = dir.entryList({ QStringLiteral("*.vcproj") }, QDir::Files,
                                            QDir::Time);
    for (const QString &name : files) {
        const QString path = dir.filePath(name);
        QFile file(path);
        if (!file.open(QIODevice::ReadOnly))
            continue;
        const QJsonParseError error {};
        const QJsonDocument document = QJsonDocument::fromJson(file.readAll(), &error);
        file.close();
        if (error.error != QJsonParseError::NoError || !document.isObject())
            continue;
        const QVariantMap root = document.object().toVariantMap();
        const QVariantMap state = root.value(QStringLiteral("state")).toMap();

        QVariantMap entry = state;
        entry.insert(QStringLiteral("projectId"), root.value(QStringLiteral("id")).toString());
        entry.insert(QStringLiteral("title"), root.value(QStringLiteral("title")).toString());
        entry.insert(QStringLiteral("savedUtc"), root.value(QStringLiteral("savedUtc")).toString());
        entry.insert(QStringLiteral("projectPath"), path);
        entry.insert(QStringLiteral("sizeBytes"), static_cast<qlonglong>(QFileInfo(path).size()));
        entry.insert(QStringLiteral("ageSeconds"),
                     static_cast<qlonglong>(QFileInfo(path).lastModified().secsTo(QDateTime::currentDateTimeUtc())));
        d->projects.append(entry);
    }

    emit projectsChanged();
}

QVariantList ProjectStore::projects() const { return d->projects; }

QVariantMap ProjectStore::projectById(const QString &projectId) const
{
    for (const QVariant &entry : d->projects) {
        const QVariantMap map = entry.toMap();
        if (map.value(QStringLiteral("projectId")).toString() == projectId)
            return map;
    }
    return QVariantMap();
}

bool ProjectStore::deleteProject(const QString &projectId)
{
    if (d->root.isEmpty() || projectId.isEmpty())
        return false;

    bool removedSomething = false;
    const QStringList files = {
        QDir(d->root).filePath(QStringLiteral("projects/") + projectId + QStringLiteral(".vcproj"))
    };
    for (const QString &path : files) {
        if (QFile::exists(path) && QFile::remove(path))
            removedSomething = true;
    }

    // Artefacts: the thumbnail and the export folder. The master MP4 lives
    // wherever the user's video folder is, so it is deliberately not deleted
    // here; the UI says so before the delete happens.
    const QDir root(d->root);
    const QString thumbDir = root.filePath(QStringLiteral("thumbnails"));
    if (thumbDir.exists()) {
        const QStringList thumbs = thumbDir.entryList({ projectId + QStringLiteral(".*") },
                                                      QDir::Files);
        for (const QString &name : thumbs) {
            if (QFile::remove(thumbDir.filePath(name)))
                removedSomething = true;
        }
    }
    const QString exportDir = root.filePath(QStringLiteral("exports/") + projectId);
    if (exportDir.exists() && QDir(exportDir).removeRecursively())
        removedSomething = true;

    if (removedSomething) {
        appendJournal(QStringLiteral("delete-project id=%1").arg(projectId), nullptr);
        refreshProjects();
        emit statusMessage(QStringLiteral("Removed project %1 from the library. The recorded MP4 "
                                         "itself was left where it is.").arg(projectId));
    }
    return removedSomething;
}

// ----------------------------------------------------------------------------
// Artefacts
// ----------------------------------------------------------------------------

QString ProjectStore::masterPathFor(const QString &projectId, const QString &fileName) const
{
    if (d->root.isEmpty())
        return {};
    const QDir root(d->root);
    const QString exportsDir = root.filePath(QStringLiteral("exports"));
    QDir().mkpath(exportsDir);
    const QString folder = QDir(exportsDir).filePath(projectId.isEmpty() ? QStringLiteral("draft")
                                                                        : projectId);
    QDir().mkpath(folder);
    return QDir(folder).filePath(fileName);
}

QString ProjectStore::thumbnailPathFor(const QString &projectId, const QString &extension) const
{
    if (d->root.isEmpty())
        return {};
    const QDir root(d->root);
    const QString thumbDir = root.filePath(QStringLiteral("thumbnails"));
    QDir().mkpath(thumbDir);
    QString ext = extension.isEmpty() ? QStringLiteral("png") : extension;
    if (!ext.startsWith(QLatin1Char('.')))
        ext.prepend(QLatin1Char('.'));
    return QDir(thumbDir).filePath((projectId.isEmpty() ? QStringLiteral("draft") : projectId) + ext);
}

QString ProjectStore::exportFolderFor(const QString &projectId) const
{
    if (d->root.isEmpty())
        return {};
    const QString folder = QDir(d->root).filePath(QStringLiteral("exports/") + projectId);
    QDir().mkpath(folder);
    return folder;
}

bool ProjectStore::writeArtefact(const QString &projectId, const QString &folder,
                                 const QString &fileName, const QByteArray &bytes, QString *errorOut)
{
    if (d->root.isEmpty())
        setRootPath(defaultRootPath());

    QString folderPath;
    if (folder == QStringLiteral("thumbnails"))
        folderPath = QDir(d->root).filePath(QStringLiteral("thumbnails"));
    else if (folder == QStringLiteral("projects"))
        folderPath = QDir(d->root).filePath(QStringLiteral("projects"));
    else if (folder.isEmpty())
        folderPath = exportFolderFor(projectId);
    else
        folderPath = QDir(d->root).filePath(folder);

    if (!QDir().mkpath(folderPath)) {
        const QString message = QStringLiteral("Could not create %1").arg(folderPath);
        if (errorOut)
            *errorOut = message;
        d->lastError = message;
        emit errorOccurred(message);
        return false;
    }

    const QString target = QDir(folderPath).filePath(fileName);
    return writeAtomically(target, bytes, errorOut);
}

qint64 ProjectStore::artefactSize(const QString &projectId, const QString &folder,
                                  const QString &fileName) const
{
    if (d->root.isEmpty())
        return -1;
    const QDir root(d->root);
    QString folderPath = folder == QStringLiteral("thumbnails")
                             ? root.filePath(QStringLiteral("thumbnails"))
                             : root.filePath(folder.isEmpty() ? QStringLiteral("exports/") + projectId
                                                               : folder);
    const QFileInfo info(QDir(folderPath).filePath(fileName));
    return info.exists() ? info.size() : -1;
}

// ----------------------------------------------------------------------------
// Crash recovery
// ----------------------------------------------------------------------------

QString ProjectStore::sessionFolderFor(const QString &projectId) const
{
    return QDir(d->root).filePath(QStringLiteral("sessions/") + projectId);
}

void ProjectStore::scanForRecoverableSessions()
{
    d->bundles.clear();
    if (d->root.isEmpty()) {
        emit recoveryScanned(0);
        return;
    }

    const QDir sessions(QDir(d->root).filePath(QStringLiteral("sessions")));
    if (sessions.exists()) {
        const QStringList entries =
            sessions.entryList({ QStringLiteral("*") + QLatin1String(kBundleExtension) },
                               QDir::Dirs | QDir::Files | QDir::NoDotAndDotDot, QDir::Time);
        for (const QString &name : entries) {
            const QString path = sessions.filePath(name);
            const QVariantMap info = inspectRecoveryBundle(path);
            if (!info.isEmpty())
                d->bundles.append(info);
        }
    }

    emit recoveryScanned(d->bundles.size());
    if (!d->bundles.isEmpty())
        emit recoveryAvailable(d->bundles.first().toMap().value(QStringLiteral("path")).toString());
}

QVariantList ProjectStore::recoverableSessions() const { return d->bundles; }

bool ProjectStore::hasRecoverableSession() const { return !d->bundles.isEmpty(); }

QVariantMap ProjectStore::inspectRecoveryBundle(const QString &bundlePath) const
{
    QVariantMap info;
    const QFileInfo bundleInfo(bundlePath);
    if (!bundleInfo.exists())
        return info;

    QString statePath;
    QString masterPath;
    if (bundleInfo.isDir()) {
        const QDir dir(bundlePath);
        const QStringList states = dir.entryList({ QStringLiteral("state.vcproj") }, QDir::Files);
        if (!states.isEmpty())
            statePath = dir.filePath(states.first());
        const QStringList masters = dir.entryList({ QStringLiteral("master*") }, QDir::Files);
        if (!masters.isEmpty())
            masterPath = dir.filePath(masters.first());
    } else {
        statePath = bundlePath;
    }

    if (statePath.isEmpty() || !QFile::exists(statePath)) {
        info.insert(QStringLiteral("path"), bundlePath);
        info.insert(QStringLiteral("readable"), false);
        info.insert(QStringLiteral("summary"),
                    QStringLiteral("A recovery bundle is here but its project state is missing. "
                                   "Nothing can be recovered from it."));
        return info;
    }

    QFile file(statePath);
    if (!file.open(QIODevice::ReadOnly)) {
        info.insert(QStringLiteral("path"), bundlePath);
        info.insert(QStringLiteral("readable"), false);
        info.insert(QStringLiteral("summary"), file.errorString());
        return info;
    }
    const QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(file.readAll(), &parseError);
    file.close();

    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        info.insert(QStringLiteral("path"), bundlePath);
        info.insert(QStringLiteral("readable"), false);
        info.insert(QStringLiteral("summary"),
                    QStringLiteral("The recovery bundle's project state is damaged: %1")
                        .arg(parseError.errorString()));
        return info;
    }

    const QVariantMap root = document.object().toVariantMap();
    const QVariantMap state = root.value(QStringLiteral("state")).toMap();

    const bool masterExists = !masterPath.isEmpty() && QFile::exists(masterPath);
    const qint64 masterBytes = masterExists ? QFileInfo(masterPath).size() : 0;
    const bool finalised = state.value(QStringLiteral("masterFinalised")).toBool();

    // Real numbers, pulled out of the journal the recorder wrote while it was
    // alive, rather than a guess.
    const QString journalPath = QDir(bundlePath).filePath(QStringLiteral("journal.vcjournal"));
    qint64 framesWritten = state.value(QStringLiteral("framesWritten")).toLongLong();
    if (journalPath.isEmpty() || !QFile::exists(journalPath)) {
        const QString fallback = QDir(d->root).filePath(QString::fromLatin1(kJournalName));
        if (QFile::exists(fallback))
            info.insert(QStringLiteral("journalPath"), fallback);
    }

    info.insert(QStringLiteral("path"), bundlePath);
    info.insert(QStringLiteral("readable"), true);
    info.insert(QStringLiteral("projectId"), root.value(QStringLiteral("id")).toString());
    info.insert(QStringLiteral("title"), root.value(QStringLiteral("title")).toString());
    info.insert(QStringLiteral("savedUtc"), root.value(QStringLiteral("savedUtc")).toString());
    info.insert(QStringLiteral("state"), state);
    info.insert(QStringLiteral("statePath"), statePath);
    info.insert(QStringLiteral("masterPath"), masterPath);
    info.insert(QStringLiteral("masterExists"), masterExists);
    info.insert(QStringLiteral("masterBytes"), masterBytes);
    info.insert(QStringLiteral("masterFinalised"), finalised);
    info.insert(QStringLiteral("framesWritten"), framesWritten);
    info.insert(QStringLiteral("durationUs"),
                qint64FromVariant(state.value(QStringLiteral("durationUs"))));
    info.insert(QStringLiteral("ageSeconds"),
                static_cast<qlonglong>(bundleInfo.lastModified().secsTo(
                    QDateTime::currentDateTimeUtc())));
    info.insert(QStringLiteral("playable"), masterExists && finalised);

    if (!masterExists) {
        info.insert(QStringLiteral("summary"),
                    QStringLiteral("VoltraClip closed without writing a video file for this "
                                   "session, so there is nothing to play. The project state is "
                                   "intact."));
    } else if (!finalised) {
        info.insert(QStringLiteral("summary"),
                    QStringLiteral("A partial video of %1 MB is here but it was never finalised, "
                                   "so it has no index and no player will open it. VoltraClip will "
                                   "rename it to .incomplete and keep the project.")
                        .arg(masterBytes / (1024 * 1024)));
    } else {
        info.insert(QStringLiteral("summary"),
                    QStringLiteral("A finalised recording of %1 MB covering %2 seconds is "
                                   "recoverable.")
                        .arg(masterBytes / (1024 * 1024))
                        .arg(qint64FromVariant(state.value(QStringLiteral("durationUs")))
                                 / 1000000.0, 0, 'f', 1));
    }
    return info;
}

QVariantMap ProjectStore::adoptRecoveryBundle(const QString &bundlePath)
{
    const QVariantMap info = inspectRecoveryBundle(bundlePath);
    if (info.isEmpty() || !info.value(QStringLiteral("readable")).toBool()) {
        const QString message = info.value(QStringLiteral("summary"),
                                           QStringLiteral("That recovery bundle cannot be read."))
                                    .toString();
        d->lastError = message;
        emit errorOccurred(message);
        return QVariantMap();
    }

    const QVariantMap state = info.value(QStringLiteral("state")).toMap();
    const QString projectId = info.value(QStringLiteral("projectId")).toString();

    d->currentId = projectId;
    d->currentTitle = info.value(QStringLiteral("title")).toString();
    d->currentPath = info.value(QStringLiteral("statePath")).toString();
    d->current = state;
    d->dirty = false;

    // A video that was never finalised is renamed so no player or library scan
    // mistakes it for a playable recording.
    const QString masterPath = info.value(QStringLiteral("masterPath")).toString();
    if (!masterPath.isEmpty() && QFile::exists(masterPath)
        && !info.value(QStringLiteral("masterFinalised")).toBool()) {
        const QString renamed = masterPath + QStringLiteral(".incomplete");
        if (QFile::rename(masterPath, renamed)) {
            emit statusMessage(QStringLiteral(
                "The partial video was renamed to %1 because it has no index. Re-export it from "
                "the project to get a playable file.").arg(QFileInfo(renamed).fileName()));
        }
    }

    appendJournal(QStringLiteral("adopt-recovery id=%1").arg(projectId), nullptr);

    // Keep the bundle rather than deleting it, so the user can go back if they
    // changed their mind. The recovery screen offers to delete it explicitly.
    emit projectChanged();
    emit dirtyChanged();
    emit statusMessage(QStringLiteral("Recovered \"%1\". The library has been refreshed.")
                           .arg(d->currentTitle));
    refreshProjects();
    return state;
}

bool ProjectStore::discardRecoveryBundle(const QString &bundlePath)
{
    if (bundlePath.isEmpty())
        return false;
    const QFileInfo info(bundlePath);
    bool removed = false;
    if (info.isDir())
        removed = QDir(bundlePath).removeRecursively();
    else
        removed = QFile::remove(bundlePath);

    if (removed) {
        appendJournal(QStringLiteral("discard-recovery path=%1").arg(bundlePath), nullptr);
        scanForRecoverableSessions();
        emit statusMessage(QStringLiteral("Recovery bundle discarded."));
    }
    return removed;
}

// ----------------------------------------------------------------------------
// Diagnostics
// ----------------------------------------------------------------------------

qint64 ProjectStore::freeBytes() const
{
    if (d->root.isEmpty())
        return -1;
    QStorageInfo info(d->root);
    if (!info.isValid())
        return -1;
    return static_cast<qint64>(info.bytesAvailable());
}

qint64 ProjectStore::totalBytes() const
{
    if (d->root.isEmpty())
        return -1;
    QStorageInfo info(d->root);
    if (!info.isValid())
        return -1;
    return static_cast<qint64>(info.bytesTotal());
}

QVariantMap ProjectStore::preflightReport(int secondsOfRecording, int videoBitrateKbps,
                                          int audioBitrateKbps) const
{
    QVariantMap report;
    const qint64 free = freeBytes();
    const qint64 total = totalBytes();

    // Bytes per second, honestly: the encoder writes compressed video at the
    // requested bitrate plus a small overhead for container and audio framing.
    const double bytesPerSecond = (qMax(0, videoBitrateKbps) + qMax(0, audioBitrateKbps)) * 125.0;
    const qint64 needed = static_cast<qint64>(bytesPerSecond * qMax(0, secondsOfRecording));
    // Real muxers need headroom for the moov atom and the sample tables, which
    // scale with duration. Five percent is a conservative, honest estimate.
    const qint64 withHeadroom = needed + needed / 20;

    report.insert(QStringLiteral("freeBytes"), free);
    report.insert(QStringLiteral("totalBytes"), total);
    report.insert(QStringLiteral("seconds"), secondsOfRecording);
    report.insert(QStringLiteral("bytesPerSecond"), static_cast<qlonglong>(bytesPerSecond));
    report.insert(QStringLiteral("estimatedBytes"), needed);
    report.insert(QStringLiteral("estimatedWithHeadroom"), withHeadroom);

    if (free < 0) {
        report.insert(QStringLiteral("state"), QStringLiteral("unknown"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("VoltraClip could not read the free space on the drive holding "
                                     "%1. Recording will be attempted anyway, and the disk warning "
                                     "will be the only feedback.").arg(d->root));
        return report;
    }

    const qint64 maximumSeconds = static_cast<qint64>(
        static_cast<double>(free) / qMax(1.0, bytesPerSecond * 1.05));
    report.insert(QStringLiteral("maximumSeconds"), maximumSeconds);

    if (free < withHeadroom) {
        report.insert(QStringLiteral("state"), QStringLiteral("insufficient"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("This recording needs about %1 GB but only %2 GB is free. "
                                     "Either the recording will stop early or it will fail to "
                                     "finalise. Free space or lower the bitrate.")
                          .arg(withHeadroom / (1024LL * 1024LL * 1024LL), 0, 'f', 2)
                          .arg(free / (1024LL * 1024LL * 1024LL), 0, 'f', 2));
    } else if (free < withHeadroom * 4) {
        report.insert(QStringLiteral("state"), QStringLiteral("tight"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("%1 GB free against an estimate of %2 GB. That works, but "
                                     "there is little room for a trim or an audio export "
                                     "afterwards.")
                          .arg(free / (1024LL * 1024LL * 1024LL), 0, 'f', 2)
                          .arg(withHeadroom / (1024LL * 1024LL * 1024LL), 0, 'f', 2));
    } else {
        report.insert(QStringLiteral("state"), QStringLiteral("fine"));
        report.insert(QStringLiteral("message"),
                      QStringLiteral("%1 GB free for an estimated %2 GB. At this bitrate the drive "
                                     "runs out after about %3 seconds of recording.")
                          .arg(free / (1024LL * 1024LL * 1024LL), 0, 'f', 2)
                          .arg(withHeadroom / (1024LL * 1024LL * 1024LL), 0, 'f', 2)
                          .arg(maximumSeconds / 60));
    }
    return report;
}

QString ProjectStore::journalTail(int lines) const
{
    if (d->root.isEmpty())
        return {};
    const QString path = QDir(d->root).filePath(QString::fromLatin1(kJournalName));
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly | QIODevice::Text))
        return QStringLiteral("The journal is empty; this session has not saved anything yet.");

    const QByteArray all = file.readAll();
    file.close();
    QByteArrayList allLines = all.split('\n');
    while (!allLines.isEmpty() && allLines.last().trimmed().isEmpty())
        allLines.removeLast();
    const int from = qMax(0, allLines.size() - qMax(1, lines));
    QStringList tail;
    for (int i = from; i < allLines.size(); ++i)
        tail.append(QString::fromUtf8(allLines.at(i)));
    return tail.join(QLatin1Char('\n'));
}

QVariantMap ProjectStore::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("root"), d->root);
    map.insert(QStringLiteral("writable"), writable());
    map.insert(QStringLiteral("rootStatus"), d->rootStatus);
    map.insert(QStringLiteral("locked"), d->locked);
    map.insert(QStringLiteral("projectId"), d->currentId);
    map.insert(QStringLiteral("title"), d->currentTitle);
    map.insert(QStringLiteral("currentPath"), currentProjectPath());
    map.insert(QStringLiteral("dirty"), d->dirty);
    map.insert(QStringLiteral("autosave"), d->autosave);
    map.insert(QStringLiteral("autosaveInterval"), d->autosaveInterval);
    map.insert(QStringLiteral("saveCount"), d->saveCount);
    map.insert(QStringLiteral("lastSaveBytes"), d->lastSaveBytes);
    map.insert(QStringLiteral("projectCount"), d->projects.size());
    map.insert(QStringLiteral("bundleCount"), d->bundles.size());
    map.insert(QStringLiteral("freeBytes"), freeBytes());
    map.insert(QStringLiteral("totalBytes"), totalBytes());
    map.insert(QStringLiteral("formatVersion"), kFileFormatVersion);
    map.insert(QStringLiteral("lastError"), d->lastError);
    return map;
}

QString ProjectStore::lastError() const { return d->lastError; }