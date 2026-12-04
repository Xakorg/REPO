#include "FileOpsAssistant.h"
#include "VoltraFileSystemModel.h"
#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QDateTime>
#include <QDesktopServices>
#include <QUrl>
#include <QRegularExpression>
#include <algorithm>
#include <utility>
#include <QDebug>

// ----------------------------------------------------------------------------
// FileOpsAssistant implementation
// ----------------------------------------------------------------------------
// Every reply is grounded in real QFileInfo metadata and every mutating verb
// stages first (real paths, real counts) and only executes on an explicit
// confirmation. Path mentions in the reply are always paths that exist.

namespace
{
static const struct { const char *word; const char *exts; } kExtWords[] = {
    { "image",       "png jpg jpeg gif bmp webp svg" },
    { "photo",       "png jpg jpeg gif bmp webp" },
    { "screenshot",  "png jpg jpeg" },
    { "video",       "mp4 mkv avi mov webm wmv flv" },
    { "audio",       "mp3 wav ogg flac m4a wma aac" },
    { "music",       "mp3 wav ogg flac m4a wma aac" },
    { "document",    "txt md pdf doc docx odt rtf csv" },
    { "pdf",         "pdf" },
    { "text",        "txt md log csv" },
    { "code",        "cpp h js ts py qml json xml html css" },
    { "archive",     "zip rar 7z tar gz" },
    { "installer",   "exe msi" },
    { "install",     "exe msi" },
    { "spreadsheet", "xlsx xls csv ods" },
    { "presentation","pptx ppt odp" }
};

static qint64 parseSize(const QString &value, const QString &unit)
{
    qint64 n = value.toLongLong();
    const QString u = unit.toLower();
    if (u == QLatin1String("kb") || u == QLatin1String("k"))
        return n * 1024LL;
    if (u == QLatin1String("mb") || u == QLatin1String("m"))
        return n * 1024LL * 1024;
    if (u == QLatin1String("gb") || u == QLatin1String("g"))
        return n * 1024LL * 1024 * 1024;
    return n;
}
} // namespace

FileOpsAssistant::FileOpsAssistant(QObject *parent)
    : QObject(parent)
{
}

void FileOpsAssistant::setFileSystem(VoltraFileSystemModel *fs)
{
    if (m_fileSystem == fs)
        return;
    m_fileSystem = fs;
    emit fileSystemChanged();
}

void FileOpsAssistant::setAction(const QString &text, const QVariantList &matches)
{
    m_lastActionText = text;
    m_lastMatches = matches;
    emit lastActionChanged();
}

void FileOpsAssistant::invalidateMatches()
{
    m_pendingPaths.clear();
    m_pendingVerb.clear();
    m_pendingDest.clear();
}

void FileOpsAssistant::clearPending()
{
    invalidateMatches();
    setAction(QStringLiteral("staged operations cleared"), {});
}

QString FileOpsAssistant::reportMatches(const QString &intro, const QVariantList &matches)
{
    QStringList lines;
    lines << intro;
    const int limit = qMin<int>(12, matches.count());
    for (int i = 0; i < limit; ++i) {
        QFileInfo fi(matches[i].toString());
        lines << QStringLiteral("  %1  (%2, %3)")
            .arg(fi.fileName(),
                 fi.exists() ? VoltraFileSystemModel::formatSizeStatic(fi.size())
                             : QStringLiteral("?"),
                 fi.lastModified().toString(QStringLiteral("yyyy-MM-dd")));
    }
    if (matches.count() > limit)
        lines << QStringLiteral("  ...and %1 more").arg(matches.count() - limit);
    if (matches.isEmpty())
        lines << QStringLiteral("  (no real files matched)");
    return lines.join(QLatin1Char('\n'));
}

QVariantList FileOpsAssistant::walkMatches(const QString &root, bool recursive,
                                           const QStringList &suffixes,
                                           const QString &nameFragment,
                                           qint64 minBytes,
                                           const QString &containsText,
                                           const QDateTime &newerThan, int cap)
{
    QDirIterator it(root, QDir::Files | QDir::NoDotAndDotDot,
                    recursive ? (QDirIterator::Subdirectories
                                 | QDirIterator::FollowSymlinks)
                              : QDirIterator::NoIteratorFlags);
    QVariantList out;
    while (it.hasNext()) {
        const QFileInfo info(it.next());
        if (!info.isFile())
            continue;
        if (!suffixes.isEmpty() && !suffixes.contains(info.suffix().toLower()))
            continue;
        if (!nameFragment.isEmpty()
                && !info.fileName().contains(nameFragment, Qt::CaseInsensitive))
            continue;
        if (minBytes > 0 && info.size() < minBytes)
            continue;
        if (newerThan.isValid() && info.lastModified() < newerThan)
            continue;
        if (!containsText.isEmpty()) {
            QFile f(info.absoluteFilePath());
            if (!f.open(QIODevice::ReadOnly))
                continue;
            const QString text = QString::fromUtf8(f.read(2LL * 1024 * 1024));
            if (!text.contains(containsText, Qt::CaseInsensitive))
                continue;
        }
        out.append(info.absoluteFilePath());
        if (out.count() >= cap)
            break;
    }
    return out;
}

QString FileOpsAssistant::handleFileRequest(const QString &request, bool confirm)
{
    const QString sentence = request.trimmed();
    if (sentence.isEmpty()) {
        setAction(QStringLiteral("no request text"), {});
        return m_lastActionText;
    }
    const QString low = sentence.toLower();

    if (!m_fileSystem) {
        setAction(QStringLiteral("the file manager service is not wired up"), {});
        return m_lastActionText;
    }

    // Scope: "everywhere"/"home" = real recursive scan of the home dir;
    // otherwise the file manager's current folder (contents only).
    const bool recursiveScope = low.contains("everywhere") || low.contains("all over")
                                || low.contains("my files") || low.contains("home");
    QString root = m_fileSystem->currentPath();
    if (recursiveScope)
        root = QDir::homePath();
    if (!QFileInfo(root).isDir()) {
        setAction(QStringLiteral("the current folder is not readable: ") + root, {});
        return m_lastActionText;
    }

    // ---- real filters from the sentence ----
    QStringList suffixes;
    for (const auto &kw : kExtWords) {
        if (low.contains(QLatin1String(kw.word))) {
            for (const QString &e : QString::fromLatin1(kw.exts).split(QLatin1Char(' ')))
                suffixes << e;
        }
    }
    static const QRegularExpression extRe(QStringLiteral("\\*?\\.([A-Za-z0-9]{1,8})"));
    QRegularExpressionMatchIterator extIt = extRe.globalMatch(sentence);
    while (extIt.hasNext())
        suffixes << extIt.next().captured(1).toLower();

    QString nameFragment;
    static const QRegularExpression namedRe(QStringLiteral(
        "(?:named|called|name contains)\\s+[\"']?([^\"'\\.]+?)[\"']?(?:\\.|,|\\s|$)"),
        QRegularExpression::CaseInsensitiveOption);
    const auto namedMatch = namedRe.match(sentence);
    if (namedMatch.hasMatch())
        nameFragment = namedMatch.captured(1).trimmed();

    static const QRegularExpression containsRe(QStringLiteral(
        "(?:containing|that contains|including)\\s+[\"']?([^\"'\\.]+?)[\"']?(?:\\.|,|\\s|$)"),
        QRegularExpression::CaseInsensitiveOption);
    const auto containsMatch = containsRe.match(sentence);
    const QString containsText = containsMatch.hasMatch()
                                     ? containsMatch.captured(1).trimmed()
                                     : QString();
    if (containsText.isEmpty() && !namedMatch.hasMatch()) {
        static const QRegularExpression quotedRe(QStringLiteral("[\"']([^\"']+)\"?'?"));
        const auto quoted = quotedRe.match(sentence);
        if (quoted.hasMatch())
            nameFragment = quoted.captured(1).trimmed();
    }

    qint64 minBytes = 0;
    static const QRegularExpression sizeRe(QStringLiteral(
        "(?:larger|bigger|over|at least)\\s+(?:than\\s+)?(\\d+)\\s*(kb|mb|gb|k|m|g)?"),
        QRegularExpression::CaseInsensitiveOption);
    const auto sizeMatch = sizeRe.match(low);
    if (sizeMatch.hasMatch())
        minBytes = parseSize(sizeMatch.captured(1), sizeMatch.captured(2));

    QDateTime newerThan;
    static const QRegularExpression ageRe(QStringLiteral(
        "(?:from|within|in|during)\\s+the\\s+last\\s+(\\d+)\\s*(day|week|month)s?"),
        QRegularExpression::CaseInsensitiveOption);
    const auto ageMatch = ageRe.match(low);
    if (ageMatch.hasMatch()) {
        const qint64 n = ageMatch.captured(1).toLongLong();
        const QString unit = ageMatch.captured(2).toLower();
        const qint64 secs = unit == QLatin1String("week") ? n * 7LL * 86400
                            : unit == QLatin1String("month") ? n * 30LL * 86400
                            : n * 86400;
        newerThan = QDateTime::currentDateTime().addSecs(-secs);
    }

    // ---- verbs ----
    const bool wantsDelete = low.contains("delete") || low.contains("remove")
                             || low.contains("trash");
    const bool wantsMove = low.contains("move");
    const bool wantsCopy = low.contains("copy");
    const bool wantsOpen = !wantsDelete && !wantsMove && low.contains("open");
    const bool wantsLargest = low.contains("largest") || low.contains("biggest")
                              || low.contains("larger");
    const bool wantsNewest = low.contains("newest") || low.contains("latest")
                             || ageMatch.hasMatch() && !wantsDelete && !wantsCopy
                                  && !wantsMove;
    const bool wantsAnalyse = low.contains("analyse") || low.contains("analyze")
                              || low.contains("how much space")
                              || low.contains("how many")
                              || (low.startsWith("what") && !wantsDelete
                                  && !wantsMove && !wantsCopy);

    QString destination;
    static const QRegularExpression destRe(QStringLiteral(
        "(?:move|copy)\\s+(?:them\\s+|all\\s+|of\\s+them\\s+|it\\s+)?(?:to|into)\\s+(.+?)(?:\\.|,|$)"),
        QRegularExpression::CaseInsensitiveOption);
    const auto destMatch = destRe.match(sentence);
    if (destMatch.hasMatch())
        destination = QDir::cleanPath(
            QDir::isAbsolutePath(destMatch.captured(1))
                ? destMatch.captured(1).trimmed()
                : QDir(root).absoluteFilePath(destMatch.captured(1).trimmed()));

    const bool confirmed = confirm || low.contains("confirm");
    const QVariantList matches = walkMatches(root, recursiveScope, suffixes,
                                             nameFragment, minBytes,
                                             containsText, newerThan);

    if (wantsAnalyse || (low.startsWith("what") && matches.isEmpty())) {
        qint64 total = 0;
        for (const QVariant &v : matches) {
            QFileInfo fi(v.toString());
            if (fi.exists())
                total += fi.size();
        }
        const QString intro = QStringLiteral(
            "real analysis of %1: %2 match(es), %3 total")
            .arg(root)
            .arg(matches.count())
            .arg(VoltraFileSystemModel::formatSizeStatic(total));
        setAction(reportMatches(intro, matches), matches);
        return m_lastActionText;
    }

    if (wantsLargest) {
        QVariantList sorted = matches;
        std::sort(sorted.begin(), sorted.end(),
                  [](const QVariant &a, const QVariant &b) {
            return QFileInfo(a.toString()).size() > QFileInfo(b.toString()).size();
        });
        setAction(reportMatches(QStringLiteral(
            "largest matches in %1:").arg(root), sorted.mid(0, 10)), sorted);
        return m_lastActionText;
    }

    if (wantsNewest) {
        QVariantList sorted = matches;
        std::sort(sorted.begin(), sorted.end(),
                  [](const QVariant &a, const QVariant &b) {
            return QFileInfo(a.toString()).lastModified()
                   > QFileInfo(b.toString()).lastModified();
        });
        setAction(reportMatches(QStringLiteral(
            "newest matches in %1:").arg(root), sorted.mid(0, 10)), sorted);
        return m_lastActionText;
    }

    if (wantsOpen) {
        if (matches.isEmpty()) {
            setAction(QStringLiteral("nothing real to open in %1").arg(root), {});
            return m_lastActionText;
        }
        int opened = 0;
        for (const QVariant &v : matches) {
            if (opened >= 5)
                break; // do not spam the OS with a storm of launches
            if (QDesktopServices::openUrl(QUrl::fromLocalFile(v.toString())))
                ++opened;
        }
        setAction(QStringLiteral("opened %1 of %2 match(es) with the OS opener")
                      .arg(opened).arg(matches.count()), matches);
        return m_lastActionText;
    }

    if (wantsDelete) {
        if (!confirmed) {
            stagePending(QStringLiteral("delete"), QString(), matches);
            setAction(reportMatches(QStringLiteral(
                "I would delete %1 real file(s). Nothing is deleted yet - "
                "say \"confirm delete\" to run it:").arg(matches.count()),
                matches.mid(0, 12)), matches);
            return m_lastActionText;
        }
        if (m_pendingPaths.isEmpty())
            stagePending(QStringLiteral("delete"), QString(), matches);
        runPendingDelete();
        return m_lastActionText;
    }

    if (wantsMove || wantsCopy) {
        if (destination.isEmpty()) {
            setAction(QStringLiteral(
                "move or copy where? For example: \"move all pdf files to "
                "D:/books\"."), {});
            return m_lastActionText;
        }
        if (!confirmed) {
            stagePending(wantsMove ? QStringLiteral("move") : QStringLiteral("copy"),
                         destination, matches);
            setAction(reportMatches(QStringLiteral(
                "I would %1 %2 file(s) to %3. Nothing has been touched yet - "
                "add \"confirm\" to run it:").arg(wantsMove ? "move" : "copy")
                    .arg(matches.count()).arg(destination), matches.mid(0, 12)),
                matches);
            return m_lastActionText;
        }
        if (m_pendingPaths.isEmpty())
            stagePending(wantsMove ? QStringLiteral("move") : QStringLiteral("copy"),
                         destination, matches);
        if (m_pendingVerb == QLatin1String("move"))
            runPendingMove(m_pendingDest);
        else
            runPendingCopy(m_pendingDest);
        return m_lastActionText;
    }

    setAction(reportMatches(QStringLiteral(
        "matches for \"%1\" in %2:").arg(sentence).arg(root), matches), matches);
    return m_lastActionText;
}

void FileOpsAssistant::stagePending(const QString &verb, const QString &destination,
                                    const QVariantList &matches)
{
    m_pendingVerb = verb;
    m_pendingDest = destination;
    m_pendingPaths.clear();
    for (const QVariant &v : matches)
        m_pendingPaths << v.toString();
}

QString FileOpsAssistant::commitPending(const QString &verb)
{
    if (m_pendingPaths.isEmpty()) {
        setAction(QStringLiteral("nothing is staged from an earlier request"), {});
        return m_lastActionText;
    }
    const QString v = verb.trimmed().toLower();
    if (v == QLatin1String("delete")) {
        m_pendingVerb = v;
        runPendingDelete();
    } else if (v == QLatin1String("move")) {
        if (m_pendingDest.isEmpty()) {
            setAction(QStringLiteral("no staged destination for the move"), {});
            return m_lastActionText;
        }
        runPendingMove(m_pendingDest);
    } else if (v == QLatin1String("copy")) {
        if (m_pendingDest.isEmpty()) {
            setAction(QStringLiteral("no staged destination for the copy"), {});
            return m_lastActionText;
        }
        runPendingCopy(m_pendingDest);
    } else {
        setAction(QStringLiteral("unknown staged verb: ") + verb, {});
    }
    return m_lastActionText;
}

void FileOpsAssistant::runPendingDelete()
{
    int ok = 0;
    int fail = 0;
    for (const QString &path : std::as_const(m_pendingPaths)) {
        const QFileInfo info(path);
        if (!info.exists()) {
            ++fail;
            continue;
        }
        bool deleted = info.isDir()
                           ? QDir(path).removeRecursively()
                           : QFile::remove(path);
        if (deleted) ++ok; else ++fail;
    }
    invalidateMatches();
    if (m_fileSystem)
        m_fileSystem->refreshView();
    setAction(QStringLiteral("real delete finished: %1 removed, %2 failed")
                  .arg(ok).arg(fail), {});
    emit filesChanged();
}

void FileOpsAssistant::runPendingMove(const QString &destination)
{
    const QString dest = QDir(destination).absolutePath();
    if (!QDir().mkpath(dest)) {
        setAction(QStringLiteral("destination folder could not be created: ") + dest, {});
        return;
    }
    int ok = 0;
    int fail = 0;
    for (const QString &path : std::as_const(m_pendingPaths)) {
        QFileInfo info(path);
        if (!info.exists()) {
            ++fail;
            continue;
        }
        const QString target = QDir(dest).absoluteFilePath(info.fileName());
        if (QFileInfo::exists(target)) {
            ++fail; // never silently overwrite a real file
            continue;
        }
        // Cross-drive renames fail on Windows; real copy+remove fallback.
        if (QFile::rename(path, target) || (QFile::copy(path, target) && QFile::remove(path)))
            ++ok;
        else
            ++fail;
    }
    invalidateMatches();
    if (m_fileSystem)
        m_fileSystem->refreshView();
    setAction(QStringLiteral("real move finished: %1 moved, %2 failed")
                  .arg(ok).arg(fail), {});
    emit filesChanged();
}

void FileOpsAssistant::runPendingCopy(const QString &destination)
{
    const QString dest = QDir(destination).absolutePath();
    if (!QDir().mkpath(dest)) {
        setAction(QStringLiteral("destination folder could not be created: ") + dest, {});
        return;
    }
    int ok = 0;
    int fail = 0;
    for (const QString &path : std::as_const(m_pendingPaths)) {
        QFileInfo info(path);
        if (!info.exists()) {
            ++fail;
            continue;
        }
        const QString target = QDir(dest).absoluteFilePath(info.fileName());
        if (QFileInfo::exists(target)) {
            ++fail;
            continue;
        }
        if (QFile::copy(path, target)) ++ok; else ++fail;
    }
    invalidateMatches();
    if (m_fileSystem)
        m_fileSystem->refreshView();
    setAction(QStringLiteral("real copy finished: %1 copied, %2 failed")
                  .arg(ok).arg(fail), {});
    emit filesChanged();
}
