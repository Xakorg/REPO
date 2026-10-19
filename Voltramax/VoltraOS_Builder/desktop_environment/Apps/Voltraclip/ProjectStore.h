#ifndef VOLTRACLIP_PROJECTSTORE_H
#define VOLTRACLIP_PROJECTSTORE_H

#include <QObject>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>

/**
 * ============================================================================
 * VoltraClip - ProjectStore
 * ============================================================================
 *
 * Durable, crash-safe project files. Every autosave goes through a temporary file,
 * an fsync, and an atomic rename, so a power cut during a save cannot corrupt the
 * previous good copy.
 *
 * On-disk layout
 * --------------
 *   <root>/current.vcproj          the live project, rewritten on every autosave
 *   <root>/current.vcproj.bak      the previous good copy, kept by the rename
 *   <root>/journal.vcjournal        append-only note of every save, so the
 *                                  recovery screen can say what was in flight
 *   <root>/projects/<id>.vcproj    finished recordings' metadata
 *   <root>/thumbnails/<id>.png     poster frames
 *   <root>/exports/<id>/           trimmed files, audio-only exports, sheets
 *   <root>/sessions/               crash recovery bundles
 *
 * Why JSON and not a binary format
 * -------------------------------
 * A corrupted project file has to be readable by a human staring at a bug report.
 * Every field name in the file is the same name the QML property uses, so a
 * diff between "what the UI showed" and "what the file says" is obvious.
 *
 * Crash recovery, honestly
 * -------------------------
 * On start, the store looks for sessions left behind by a previous run. If it
 * finds one, it does not silently restore it: it reads the journal, works out
 * how much material was actually written, and reports:
 *
 *   - the project title and when the session started
 *   - the number of frames the encoder confirmed writing
 *   - whether the MP4 was finalised (playable) or not (needs re-encoding)
 *   - a button to keep the project, discard it, or open the folder
 *
 * An un-finalised MP4 has no moov atom, so it is not playable. The recovery path
 * renames it to .incomplete and says so, rather than offering to "play" a file
 * that will not open.
 *
 * Honest limitations:
 *   - fsync via QFile::flush() is a best-effort barrier; Windows can still lose
 *     an unflushed directory entry. The journal exists for that case.
 *   - There is no locking between two VoltraClip instances. A second instance
 *     finds <root>/lock.vcproj and refuses to autosave into the same root rather
 *     than interleaving writes with the first.
 * ============================================================================
 */
class ProjectStore : public QObject
{
    Q_OBJECT

    Q_PROPERTY(QString rootPath READ rootPath CONSTANT)
    Q_PROPERTY(bool writable READ writable NOTIFY rootChanged)
    Q_PROPERTY(QString rootStatus READ rootStatus NOTIFY rootChanged)
    Q_PROPERTY(bool autosaveEnabled READ autosaveEnabled WRITE setAutosaveEnabled NOTIFY
                   autosaveChanged)
    Q_PROPERTY(int autosaveIntervalSeconds READ autosaveIntervalSeconds WRITE
                   setAutosaveIntervalSeconds NOTIFY autosaveChanged)
    Q_PROPERTY(QString currentProjectPath READ currentProjectPath NOTIFY projectChanged)
    Q_PROPERTY(QString currentProjectId READ currentProjectId NOTIFY projectChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY dirtyChanged)
    Q_PROPERTY(qint64 lastSaveUs READ lastSaveUs NOTIFY saved)
    Q_PROPERTY(qint64 lastSaveBytes READ lastSaveBytes NOTIFY saved)
    Q_PROPERTY(int saveCount READ saveCount NOTIFY saved)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(bool lockedByAnotherInstance READ lockedByAnotherInstance NOTIFY
                   rootChanged)
    Q_PROPERTY(QVariantList recoverableSessions READ recoverableSessions NOTIFY
                   recoveryScanned)
    Q_PROPERTY(QVariantList projects READ projects NOTIFY projectsChanged)

public:
    explicit ProjectStore(QObject *parent = nullptr);
    ~ProjectStore() override;

    // ---- root --------------------------------------------------------------
    // Default root: QStandardPaths::MoviesLocation/Voltraclip. Passing an explicit
    // path is what the tests and the VMX cartridge loader use.
    Q_INVOKABLE void setRootPath(const QString &path);
    QString rootPath() const;
    bool writable() const;
    QString rootStatus() const;
    bool lockedByAnotherInstance() const;

    // Creates the folder tree and probes writability for real.
    Q_INVOKABLE bool prepare();
    Q_INVOKABLE QString defaultRootPath() const;

    // ---- autosave ----------------------------------------------------------
    bool autosaveEnabled() const;
    void setAutosaveEnabled(bool enabled);
    int autosaveIntervalSeconds() const;
    void setAutosaveIntervalSeconds(int seconds);

    // ---- current project ---------------------------------------------------
    Q_INVOKABLE bool newProject(const QString &title);
    Q_INVOKABLE bool saveProject(const QVariantMap &state, bool forceCopyToProjects = false);
    Q_INVOKABLE bool loadProject(const QString &path);
    Q_INVOKABLE QVariantMap currentProject() const;
    Q_INVOKABLE QVariantMap exportProjectJson(const QVariantMap &state) const;
    QString currentProjectPath() const;
    QString currentProjectId() const;
    bool dirty() const;
    void markDirty();

    // ---- library -----------------------------------------------------------
    Q_INVOKABLE QVariantList projects() const;
    Q_INVOKABLE void refreshProjects();
    Q_INVOKABLE bool deleteProject(const QString &projectId);
    Q_INVOKABLE QVariantMap projectById(const QString &projectId) const;

    // ---- per-project artefacts --------------------------------------------
    // Each returns a real, absolute path with the folder already created.
    Q_INVOKABLE QString masterPathFor(const QString &projectId, const QString &fileName) const;
    Q_INVOKABLE QString thumbnailPathFor(const QString &projectId, const QString &extension) const;
    Q_INVOKABLE QString exportFolderFor(const QString &projectId) const;
    Q_INVOKABLE bool writeArtefact(const QString &projectId, const QString &folder,
                                   const QString &fileName, const QByteArray &bytes,
                                   QString *errorOut);
    Q_INVOKABLE qint64 artefactSize(const QString &projectId, const QString &folder,
                                    const QString &fileName) const;

    // ---- crash recovery ---------------------------------------------------
    Q_INVOKABLE void scanForRecoverableSessions();
    QVariantList recoverableSessions() const;
    Q_INVOKABLE QVariantMap inspectRecoveryBundle(const QString &bundlePath) const;
    // Keeps the bundle and returns the recovered project state, or an empty map.
    Q_INVOKABLE QVariantMap adoptRecoveryBundle(const QString &bundlePath);
    Q_INVOKABLE bool discardRecoveryBundle(const QString &bundlePath);
    // True when a recovery bundle exists, so the launcher can show a banner.
    Q_INVOKABLE bool hasRecoverableSession() const;

    // ---- diagnostics ------------------------------------------------------
    // Real free-space probe on the volume holding the root.
    Q_INVOKABLE qint64 freeBytes() const;
    Q_INVOKABLE qint64 totalBytes() const;
    Q_INVOKABLE QVariantMap statistics() const;
    QString lastError() const;

    // Called by the engine's autosave timer. Writes only when dirty.
    Q_INVOKABLE void performAutosave(const QVariantMap &state);

    Q_INVOKABLE QString journalTail(int lines) const;
    Q_INVOKABLE QVariantMap preflightReport(int secondsOfRecording, int videoBitrateKbps,
                                            int audioBitrateKbps) const;

signals:
    void rootChanged();
    void autosaveChanged();
    void projectChanged();
    void dirtyChanged();
    void saved(const QString &path, qint64 bytes, qint64 elapsedUs);
    void projectsChanged();
    void recoveryScanned(int bundleCount);
    void recoveryAvailable(const QString &bundlePath);
    void errorOccurred(const QString &message);
    void statusMessage(const QString &message);

private:
    bool writeAtomically(const QString &targetPath, const QByteArray &bytes, QString *errorOut);
    bool appendJournal(const QString &line, QString *errorOut);
    QString sessionFolderFor(const QString &projectId) const;
    void releaseLock();

    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_PROJECTSTORE_H