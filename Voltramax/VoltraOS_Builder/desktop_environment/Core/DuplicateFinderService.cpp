#include "DuplicateFinderService.h"
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QCryptographicHash>
#include <QHash>
#include <QThread>
#include <QElapsedTimer>
#include <atomic>
#include <algorithm>

// ----------------------------------------------------------------------------
// Worker thread - real staged duplicate detection.
// ----------------------------------------------------------------------------

namespace
{
struct ScanCandidate
{
    QString path;
    qint64 size = 0;
    QDateTime modified;
};

struct DigestGroup
{
    QString hex;
    QStringList paths;
};

static QString fmtSize(qint64 bytes)
{
    if (bytes < 1024)
        return QString::number(bytes) + QStringLiteral(" B");
    if (bytes < 1024 * 1024)
        return QString::number(double(bytes) / 1024.0, 'f', 1) + QStringLiteral(" KB");
    if (bytes < 1024LL * 1024 * 1024)
        return QString::number(double(bytes) / (1024.0 * 1024.0), 'f', 1) + QStringLiteral(" MB");
    return QString::number(double(bytes) / (1024.0 * 1024.0 * 1024.0), 'f', 2) + QStringLiteral(" GB");
}

// Cheap pre-filter: head+tail of the file folded into one SHA-256 block.
static QByteArray partialDigest(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return {};
    QCryptographicHash hash(QCryptographicHash::Sha256);
    hash.addData(f.read(4096));
    const qint64 tailStart = f.size() > 4096 ? f.size() - 4096 : 0;
    f.seek(tailStart);
    hash.addData(f.read(4096));
    hash.addData(QByteArray::number(f.size()));
    return hash.result();
}

static QByteArray fullDigest(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return {};
    QCryptographicHash hash(QCryptographicHash::Sha256);
    char buffer[64 * 1024];
    while (!f.atEnd()) {
        const qint64 n = f.read(buffer, sizeof(buffer));
        if (n <= 0)
            break;
        hash.addData(buffer, int(n));
    }
    return hash.result();
}
} // namespace (helpers above stay visible)

class ScanThread : public QThread
{
    Q_OBJECT
public:
    QString root;
    qint64 minBytes = 0;
    qint64 maxBytes = 0; // 0 = unlimited
    QStringList suffixes;

    std::atomic_bool cancelRequested { false };

    void run() override
    {
        QElapsedTimer clock;
        clock.start();

        // ---- Stage 1: group by real size ----
        QHash<qint64, QVector<ScanCandidate>> bySize;
        int filesSeen = 0;
        QDirIterator it(root, QDir::Files | QDir::NoDotAndDotDot,
                        QDirIterator::Subdirectories | QDirIterator::FollowSymlinks);
        while (it.hasNext() && !cancelRequested) {
            const QFileInfo info(it.next());
            ++filesSeen;
            if (!info.isFile())
                continue;
            const qint64 sz = info.size();
            if (sz < minBytes)
                continue;
            if (maxBytes > 0 && sz > maxBytes)
                continue;
            if (!suffixes.isEmpty() && !suffixes.contains(info.suffix().toLower()))
                continue;
            bySize[sz].append({ info.absoluteFilePath(), sz, info.lastModified() });
        }

        // ---- Stage 2: partial digest inside each colliding size group ----
        QHash<QByteArray, QVector<ScanCandidate>> byPartial;
        for (auto sizeIt = bySize.constBegin(); sizeIt != bySize.constEnd(); ++sizeIt) {
            if (sizeIt.value().size() < 2)
                continue;
            for (const ScanCandidate &c : sizeIt.value()) {
                if (cancelRequested)
                    break;
                const QByteArray digest = partialDigest(c.path);
                if (digest.isEmpty())
                    continue;
                byPartial[digest].append(c);
            }
        }

        // ---- Stage 3: real full-file SHA-256 confirms every group ----
        QVector<DigestGroup> groups;
        for (auto partIt = byPartial.constBegin(); partIt != byPartial.constEnd(); ++partIt) {
            if (partIt.value().size() < 2)
                continue;
            QHash<QByteArray, QStringList> finalBuckets;
            for (const ScanCandidate &c : partIt.value()) {
                if (cancelRequested)
                    break;
                const QByteArray digest = fullDigest(c.path);
                if (digest.isEmpty())
                    continue;
                finalBuckets[digest].append(c.path);
            }
            for (auto gIt = finalBuckets.constBegin(); gIt != finalBuckets.constEnd(); ++gIt) {
                if (gIt.value().size() < 2)
                    continue;
                DigestGroup dg;
                dg.hex = QString::fromLatin1(gIt.key().toHex());
                dg.paths = gIt.value();
                std::sort(dg.paths.begin(), dg.paths.end());
                groups.append(dg);
            }
        }
        std::sort(groups.begin(), groups.end(),
                  [](const DigestGroup &a, const DigestGroup &b) {
            return a.paths.first() < b.paths.first();
        });

        // ---- Emit a real, typed result ----
        QVariantList out;
        qint64 wasted = 0;
        for (const DigestGroup &g : groups) {
            const QFileInfo rinfo(g.paths.first());
            wasted += rinfo.size() * qint64(g.paths.size() - 1);
            QVariantMap gm;
            gm[QStringLiteral("digest")] = g.hex.left(16);
            gm[QStringLiteral("keeping")] = g.paths.first();
            gm[QStringLiteral("wastedBytes")] = rinfo.size() * qint64(g.paths.size() - 1);
            QVariantList rows;
            for (const QString &p : g.paths) {
                QFileInfo fi(p);
                QVariantMap row;
                row[QStringLiteral("path")] = p;
                row[QStringLiteral("size")] = fmtSize(fi.size());
                row[QStringLiteral("modified")] =
                    fi.lastModified().toString(QStringLiteral("yyyy-MM-dd hh:mm"));
                rows.append(row);
            }
            gm[QStringLiteral("rows")] = rows;
            out.append(gm);
        }

        const QString summary = QStringLiteral(
            "%1 - %2 files seen, %3 exact duplicate group(s), %4 waste, %5 ms")
            .arg(cancelRequested ? QStringLiteral("scan stopped")
                                 : QStringLiteral("scan done"))
            .arg(filesSeen)
            .arg(groups.size())
            .arg(fmtSize(wasted))
            .arg(clock.elapsed());
        emit finishedSummary(out, groups.size(), summary);
    }

signals:
    void finishedSummary(const QVariantList &groups, int count, const QString &summary);
};

// ----------------------------------------------------------------------------
// Service proxies the real worker thread.
// ----------------------------------------------------------------------------

DuplicateFinderService::DuplicateFinderService(QObject *parent)
    : QObject(parent)
{
}

DuplicateFinderService::~DuplicateFinderService()
{
    cancel();
}

void DuplicateFinderService::setStatus(const QString &text)
{
    if (m_statusLine == text)
        return;
    m_statusLine = text;
    emit statusChanged();
}

void DuplicateFinderService::setScanning(bool on)
{
    if (m_scanning == on)
        return;
    m_scanning = on;
    emit scanningChanged();
}

void DuplicateFinderService::scan(const QString &root, qint64 minBytes, qint64 maxBytes,
                                  const QString &includeSuffixes)
{
    if (m_scanning) {
        setStatus(QStringLiteral("a scan is already running - press Stop first"));
        return;
    }
    if (!QFileInfo(root).isDir()) {
        setStatus(QStringLiteral("not a folder: ") + root);
        return;
    }
    m_groups.clear();
    m_groupPaths.clear();
    emit groupsChanged();

    auto *thread = new ScanThread;
    thread->root = QDir(root).absolutePath();
    thread->minBytes = minBytes;
    thread->maxBytes = maxBytes;
    if (!includeSuffixes.trimmed().isEmpty()) {
        for (const QString &s : includeSuffixes.split(QLatin1Char(','), Qt::SkipEmptyParts)) {
            const QString t = s.trimmed().toLower();
            if (!t.isEmpty())
                thread->suffixes << t;
        }
    }

    connect(thread, &ScanThread::finishedSummary, this,
            [this](const QVariantList &groups, int count, const QString &summary) {
        m_groups = groups;
        m_groupPaths.clear();
        for (const QVariant &gv : groups) {
            const QVariantMap gm = gv.toMap();
            QStringList paths;
            for (const QVariant &rv : gm.value(QStringLiteral("rows")).toList())
                paths << rv.toMap().value(QStringLiteral("path")).toString();
            m_groupPaths.append(paths);
        }
        emit groupsChanged();
        setStatus(summary);
        setScanning(false);
        emit scanFinished(count, summary);
    });
    connect(thread, &QThread::finished, thread, &QObject::deleteLater);

    setScanning(true);
    setStatus(QStringLiteral("scanning ") + thread->root);
    thread->start();
    m_scanThreadForCancel = thread;
}

void DuplicateFinderService::cancel()
{
    if (!m_scanThreadForCancel)
        return;
    m_scanThreadForCancel->cancelRequested = true;
    m_scanThreadForCancel = nullptr;
}

void DuplicateFinderService::clearGroups()
{
    m_groups.clear();
    m_groupPaths.clear();
    emit groupsChanged();
    setStatus(QString());
}

    // keepOldest=true keeps the first member of every group (sorted by path);
// groupIndices selects which groups actually get processed (empty = all).
QString DuplicateFinderService::deleteGroups(const QVariantList &groupIndices,
                                             bool keepOldest)
{
    if (m_groups.isEmpty())
        return QStringLiteral("nothing to delete - run a scan first");

    int removed = 0;
    qint64 freed = 0;
    const bool all = groupIndices.isEmpty();
    for (int i = 0; i < m_groupPaths.size(); ++i) {
        if (!all && !groupIndices.contains(QVariant(i)))
            continue;
        const QStringList paths = m_groupPaths[i];
        for (int j = keepOldest ? 1 : 0; j < paths.count(); ++j) {
            QFileInfo fi(paths[j]);
            if (!fi.exists())
                continue;
            if (QFile::remove(paths[j])) {
                ++removed;
                freed += fi.size();
            }
        }
    }
    // Refresh the model of the groups that survive the removal.
    if (m_groups.size() > 0 && removed > 0) {
        for (int i = 0; i < m_groups.size(); ++i) {
            QVariantMap gm = m_groups[i].toMap();
            QVariantList rows = gm.value(QStringLiteral("rows")).toList();
            QVariantList keep;
            for (const QVariant &rv : rows) {
                const QString p = rv.toMap().value(QStringLiteral("path")).toString();
                if (QFileInfo::exists(p))
                    keep.append(rv);
            }
            if (keep != rows) {
                gm[QStringLiteral("rows")] = keep;
                m_groups[i] = gm;
            }
        }
        emit groupsChanged();
    }
}
#include "DuplicateFinderService.moc"
