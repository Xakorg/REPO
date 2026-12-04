#include "FileTextSearchService.h"
#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <QStandardPaths>
#include <QThread>
#include <QElapsedTimer>
#include <atomic>
#include <list>
#include <cstring>

// ----------------------------------------------------------------------------
// FileTextSearchService implementation
// ----------------------------------------------------------------------------

namespace
{
// Text/code suffixes searched when the caller leaves the filter empty.
static const QStringList kDefaultSuffixes = {
    "txt", "md", "markdown", "log", "csv", "tsv", "ini", "cfg", "conf",
    "json", "xml", "yml", "yaml", "toml", "html", "htm", "css", "scss",
    "js", "ts", "tsx", "qml", "py", "rb", "php", "lua", "sh",
    "bat", "ps1", "c", "cpp", "h", "hpp", "java", "cs", "go", "rs",
    "swift", "kt", "sql", "qrc", "pro", "license", "readme"
};

static const QStringList kArchiveSuffixes = {
    "zip", "vdoc", "vsheet", "vslide", "vnote", "vart", "vmx"
};

static bool wantsFile(const QFileInfo &info, const QStringList &suffixes)
{
    const QString sfx = info.suffix().toLower();
    if (kArchiveSuffixes.contains(sfx))
        return true;
    if (sfx == QLatin1String("pdf"))
        return true;
    if (suffixes.isEmpty())
        return kDefaultSuffixes.contains(sfx);
    return suffixes.contains(sfx);
}

struct SearchHit
{
    QString path;
    int line = 0;
    QString lineText;
    QString source;
};

static bool textLooksBinary(const QByteArray &bytes)
{
    const int probe = qMin<int>(bytes.size(), 1024);
    if (probe == 0)
        return false;
    int suspicious = 0;
    for (int i = 0; i < probe; ++i) {
        const unsigned char c = static_cast<unsigned char>(bytes[i]);
        if (c == 0)
            return true;
        if (c < 0x09 || (c > 0x0D && c < 0x20))
            ++suspicious;
    }
    return suspicious > probe / 50;
}

static bool lineMatches(const QString &line, const QString &needle,
                        bool regexMode, bool caseSensitive)
{
    if (regexMode) {
        QRegularExpression::PatternOptions opts =
                QRegularExpression::NoPatternOption;
        if (!caseSensitive)
            opts |= QRegularExpression::CaseInsensitiveOption;
        const QRegularExpression re(needle, opts);
        return re.isValid() && re.match(line).hasMatch();
    }
    return caseSensitive ? line.contains(needle, Qt::CaseSensitive)
                         : line.contains(needle, Qt::CaseInsensitive);
}

static QVariantMap hitToMap(const SearchHit &h)
{
    QVariantMap m;
    m["path"] = h.path;
    m["line"] = h.line;
    m["lineText"] = h.lineText;
    m["source"] = h.source;
    return m;
}

// ----------------------------------------------------------------------------
// Worker thread - owns the real scan.
// ----------------------------------------------------------------------------
} // namespace (helpers above stay visible via unnamed-namespace using)

class SearchThread : public QThread
{
    Q_OBJECT
public:
    QString rootPath;
    QString query;
    bool regexMode = false;
    bool caseSensitive = false;
    QStringList suffixes;
    qint64 maxFileBytes = 5LL * 1024 * 1024;
    int maxResults = 200;

    std::atomic_bool cancelRequested { false };

    void run() override
    {
        QElapsedTimer clock;
        clock.start();

        int hits = 0;
        int scanned = 0;
        int skippedBig = 0;
        int skippedBinary = 0;

        std::list<SearchHit> pending;

        QDirIterator it(rootPath,
                        QDir::Files | QDir::NoDotAndDotDot,
                        QDirIterator::Subdirectories | QDirIterator::FollowSymlinks);
        while (it.hasNext() && !cancelRequested && hits < maxResults) {
            const QFileInfo info(it.next());
            if (!info.isFile())
                continue;

            if (!wantsFile(info, suffixes))
                continue;
            if (info.size() > maxFileBytes) {
                ++skippedBig;
                continue;
            }

            if (scanFile(info, pending, &hits))
                ++scanned;
            else
                ++skippedBinary;

            if (pending.size() >= 16) {
                emitBatch(pending);
                emit progressLine(QStringLiteral(
                    "searched %1 files - %2 hits").arg(scanned).arg(hits));
            }
        }

        emitBatch(pending);

        const QString summary = QStringLiteral(
            "%1 - %2 files read, %3 hits, %4 oversized skipped, %5 binary skipped, %6 ms")
            .arg(cancelRequested ? QStringLiteral("search stopped")
                                 : QStringLiteral("search done"))
            .arg(scanned)
            .arg(hits)
            .arg(skippedBig)
            .arg(skippedBinary)
            .arg(clock.elapsed());
        emit finishedSummary(hits, summary);
    }

signals:
    void hitsBatched(const QVariantList &batch);
    void progressLine(const QString &text);
    void finishedSummary(int hits, const QString &summary);

private:
    // Returns false when the file was skipped as binary, true otherwise.
    bool scanFile(const QFileInfo &info, std::list<SearchHit> &pending, int *hits)
    {
        QFile file(info.absoluteFilePath());
        if (!file.open(QIODevice::ReadOnly))
            return true; // unreadable: not a binary case, just unreadable

        const QString path = info.absoluteFilePath();
        const QString sfx = info.suffix().toLower();

        if (sfx == QLatin1String("pdf")) {
            const QByteArray bytes = file.read(maxFileBytes);
            if (textLooksBinary(bytes))
                return false;
            collectLineMatches(bytes, path, QStringLiteral("pdf-stream (text runs only)"), pending, hits);
            return true;
        }

        if (kArchiveSuffixes.contains(sfx)) {
            collectArchiveMembers(file, path, pending, hits);
            return true;
        }

        const QByteArray bytes = file.read(maxFileBytes);
        if (textLooksBinary(bytes))
            return false;
        collectLineMatches(bytes, path,
                           regexMode ? QStringLiteral("regex") : QStringLiteral("text"),
                           pending, hits);
        return true;
    }

    void collectLineMatches(const QByteArray &bytes, const QString &path,
                            const QString &source, std::list<SearchHit> &pending, int *hits)
    {
        const QString text = QString::fromUtf8(bytes.constData(), bytes.size());
        int lineNo = 0;
        int start = 0;
        while (start < text.size() && *hits < maxResults) {
            int nl = text.indexOf(QLatin1Char('\n'), start);
            if (nl < 0)
                nl = text.size();
            QStringView lineView = QStringView(text).mid(start, nl - start);
            if (lineMatches(lineView.toString(), query, regexMode, caseSensitive)) {
                SearchHit hit;
                hit.path = path;
                hit.line = lineNo + 1;
                hit.lineText = lineView.toString().simplified().left(240);
                hit.source = source;
                pending.push_back(hit);
                ++*hits;
            }
            ++lineNo;
            start = nl + 1;
        }
    }

    // Real ZIP central-directory walk: locate every "PK\x01\x02" header in
    // the tail of the file and pull the member name out of the record the
    // way the ZIP spec stores it (name length at +28, name at +46).
    void collectArchiveMembers(QFile &file, const QString &path,
                               std::list<SearchHit> &pending, int *hits)
    {
        const qint64 readSpan = qMin<qint64>(file.size(), 1024LL * 1024);
        if (readSpan <= 0)
            return;
        file.seek(file.size() - readSpan);
        const QByteArray tail = file.read(readSpan);
        static const char kCentralSig[] = "PK\x01\x02";

        int pos = 0;
        while (*hits < maxResults) {
            const int idx = tail.indexOf(kCentralSig, pos);
            if (idx < 0 || idx + 46 > tail.size())
                break;
            const int nameLen = static_cast<unsigned char>(tail[idx + 28])
                                | (static_cast<unsigned char>(tail[idx + 29]) << 8);
            if (nameLen <= 0 || idx + 46 + nameLen > tail.size()) {
                pos = idx + 4;
                continue;
            }
            const QString member = QString::fromUtf8(tail.constData() + idx + 46, nameLen);
            if (lineMatches(member, query, regexMode, caseSensitive)) {
                SearchHit hit;
                hit.path = path;
                hit.line = 0;
                hit.lineText = member.left(240);
                hit.source = QStringLiteral("archive member name");
                pending.push_back(hit);
                ++*hits;
            }
            pos = idx + 46 + nameLen;
        }
    }

    void emitBatch(std::list<SearchHit> &pending)
    {
        if (pending.empty())
            return;
        QVariantList batch;
        for (const SearchHit &h : pending)
            batch.append(hitToMap(h));
        pending.clear();
        emit hitsBatched(batch);
    }
};

// ----------------------------------------------------------------------------
// Service proxies the real worker thread.
// ----------------------------------------------------------------------------

FileTextSearchService::FileTextSearchService(QObject *parent)
    : QObject(parent)
{
}

FileTextSearchService::~FileTextSearchService()
{
    cancel();
}

void FileTextSearchService::setSearching(bool on)
{
    if (m_searching == on)
        return;
    m_searching = on;
    emit searchingChanged();
}

void FileTextSearchService::setStatus(const QString &text)
{
    if (m_statusLine == text)
        return;
    m_statusLine = text;
    emit statusChanged();
}

void FileTextSearchService::search(const QString &rootPath,
                                   const QString &query,
                                   const QString &semantics,
                                   bool exactCase,
                                   const QString &includeSuffixes,
                                   qint64 maxFileBytes,
                                   int maxResults)
{
    if (m_searching) {
        setStatus(QStringLiteral("a search is already running - press Stop first"));
        return;
    }

    const QString trimmedRoot = rootPath.trimmed();
    const QString trimmedQuery = query.trimmed();
    if (trimmedQuery.isEmpty()) {
        setStatus(QStringLiteral("search text is empty"));
        return;
    }
    if (!QFileInfo(trimmedRoot).isDir()) {
        setStatus(QStringLiteral("not a folder: ") + trimmedRoot);
        return;
    }

    m_results.clear();
    emit resultsChanged();

    auto *thread = new SearchThread;
    thread->rootPath = QDir(trimmedRoot).absolutePath();
    thread->query = trimmedQuery;
    thread->regexMode = semantics.trimmed().compare(QLatin1String("regex"), Qt::CaseInsensitive) == 0;
    if (thread->regexMode) {
        const QRegularExpression probe(trimmedQuery);
        if (!probe.isValid()) {
            setStatus(QStringLiteral("invalid regular expression: ") + probe.errorString());
            delete thread;
            return;
        }
    }
    thread->caseSensitive = exactCase;
    if (!includeSuffixes.trimmed().isEmpty()) {
        for (const QString &s : includeSuffixes.split(QLatin1Char(','), Qt::SkipEmptyParts)) {
            const QString t = s.trimmed().toLower();
            if (!t.isEmpty())
                thread->suffixes << t;
        }
    }
    thread->maxFileBytes = maxFileBytes > 0 ? maxFileBytes : 5LL * 1024 * 1024;
    thread->maxResults = maxResults > 0 ? maxResults : 200;

    m_lastRoot = thread->rootPath;
    emit searchingChanged();

    connect(thread, &SearchThread::hitsBatched, this, [this](const QVariantList &batch) {
        for (const QVariant &v : batch) {
            if (m_results.size() >= 2000)
                return;
            m_results.append(v);
        }
        emit resultsChanged();
    });
    connect(thread, &SearchThread::progressLine, this, [this](const QString &text) {
        setStatus(text);
    });
    connect(thread, &SearchThread::finishedSummary, this,
            [this](int hits, const QString &summary) {
        setStatus(summary);
        setSearching(false);
        emit searchFinished(hits, summary);
    });
    connect(thread, &QThread::finished, thread, &QObject::deleteLater);

    setSearching(true);
    setStatus(QStringLiteral("searching ") + thread->rootPath);
    thread->start();
    m_threadForCancel = thread;
}

void FileTextSearchService::cancel()
{
    if (!m_threadForCancel)
        return;
    m_threadForCancel->cancelRequested = true;
    m_threadForCancel = nullptr;
}

void FileTextSearchService::clearResults()
{
    m_results.clear();
    emit resultsChanged();
}

#include "FileTextSearchService.moc"
