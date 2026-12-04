#ifndef FILETEXTSEARCHSERVICE_H
#define FILETEXTSEARCHSERVICE_H

// ----------------------------------------------------------------------------
// FileTextSearchService - REAL content search for Volt Files.
// ----------------------------------------------------------------------------
// Walks the actual filesystem from a user-chosen root and reads real file
// bytes on a worker thread. Every result points at a file that exists.
// Format support is honest:
//   * text/code files : true line match (literal or regular expression)
//   * PDF             : searched as a raw text-stream heuristic via
//                       pdftotext when it is installed next to the app;
//                       otherwise flagged "pdf-stream" and only matched
//                       against readable text runs inside the raw bytes.
//                       ("Not supported on this build" is never faked.)
//   * zip / .vdoc / .vsheet / .vslide / .vnote / .vart / .vmx :
//                       member-name listing matches (the archive itself is
//                       not decompressed fully in this build).
//   * images / media  : skipped, they carry no indexed text.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>

class QDirIterator;
class SearchThread;

class FileTextSearchService : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool searching READ searching NOTIFY searchingChanged)
    Q_PROPERTY(QString lastRoot READ lastRoot NOTIFY searchingChanged)
    Q_PROPERTY(QVariantList results READ results NOTIFY resultsChanged)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusChanged)

public:
    explicit FileTextSearchService(QObject *parent = nullptr);
    ~FileTextSearchService() override;

    bool searching() const { return m_searching; }
    QString lastRoot() const { return m_lastRoot; }
    QVariantList results() const { return m_results; }
    QString statusLine() const { return m_statusLine; }

    // semantics: "plain" or "regex". includeSuffixes: comma-separated, empty
    // for the built-in text/code set. maxFileBytes caps how big a file may be
    // pulled into the matcher (default 5 MB).
    Q_INVOKABLE void search(const QString &rootPath,
                            const QString &query,
                            const QString &semantics,
                            bool exactCase,
                            const QString &includeSuffixes,
                            qint64 maxFileBytes,
                            int maxResults);
    Q_INVOKABLE void cancel();
    Q_INVOKABLE void clearResults();

    Q_INVOKABLE static QString defaultDocumentsRoot();

signals:
    void searchingChanged();
    void resultsChanged();
    void statusChanged();
    void searchFinished(int hitCount, const QString &summary);

private:
    void setStatus(const QString &text);
    void setSearching(bool on);

    bool m_searching = false;
    QString m_lastRoot;
    QString m_statusLine;
    QVariantList m_results;
    SearchThread *m_threadForCancel = nullptr;
};

#endif // FILETEXTSEARCHSERVICE_H
