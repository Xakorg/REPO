#ifndef FILEOPSASSISTANT_H
#define FILEOPSASSISTANT_H

// ----------------------------------------------------------------------------
// FileOpsAssistant - REAL natural-language file operations for Volt Files.
// ----------------------------------------------------------------------------
// A deterministic parser that turns Xak/file chatter into REAL filesystem
// actions (find, locate, list, delete, move, copy, rename, open, analyse,
// export, largest/newest, type-filtered). It works on actual QFileInfo
// metadata only; it never invents paths and never claims an operation it
// did not run. Ambiguous or unsafe commands answer with exactly what they
// would do and ask for confirmation instead of guessing.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>

class VoltraFileSystemModel;

class FileOpsAssistant : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString lastActionText READ lastActionText NOTIFY lastActionChanged)
    Q_PROPERTY(QVariantList lastMatches READ lastMatches NOTIFY lastActionChanged)
    Q_PROPERTY(VoltraFileSystemModel* fileSystem READ fileSystem WRITE setFileSystem
               NOTIFY fileSystemChanged)

public:
    explicit FileOpsAssistant(QObject *parent = nullptr);

    QString lastActionText() const { return m_lastActionText; }
    QVariantList lastMatches() const { return m_lastMatches; }
    VoltraFileSystemModel *fileSystem() const { return m_fileSystem; }
    void setFileSystem(VoltraFileSystemModel *fs);

    // The one real entry point. Returns a human-readable result; every
    // mutating action (delete/move/rename) only ever runs when the
    // sentence carries those verbs AND the optional confirmation flag is
    // true (or the word "confirm" is in the sentence).
    Q_INVOKABLE QString handleFileRequest(const QString &request, bool confirm);

    // Runs a destructive/aggregating step over the matched set of the
    // previous find (used after the assistant lists what it would touch).
    Q_INVOKABLE QString commitPending(const QString &verb);
    Q_INVOKABLE void clearPending();
    Q_INVOKABLE bool hasPending() const { return m_pendingPaths.count() > 0; }

signals:
    void lastActionChanged();
    void filesChanged();
    void fileSystemChanged();

private:
    void runPendingDelete();
    void runPendingMove(const QString &destination);
    void runPendingCopy(const QString &destination);
    void invalidateMatches();
    void setAction(const QString &text, const QVariantList &matches);
    void stagePending(const QString &verb, const QString &destination,
                      const QVariantList &matches);
    QString reportMatches(const QString &intro, const QVariantList &matches);
    QVariantList walkMatches(const QString &root, bool recursive,
                             const QStringList &suffixes,
                             const QString &nameFragment,
                             qint64 minBytes, const QString &containsText,
                             const QDateTime &newerThan, int cap = 500);

    VoltraFileSystemModel *m_fileSystem = nullptr;

    QString m_lastActionText;
    QVariantList m_lastMatches;
    QStringList m_pendingPaths;   // absolute paths staged for a destructive verb
    QString m_pendingVerb;
    QString m_pendingDest;
};

#endif // FILEOPSASSISTANT_H
