#ifndef DUPLICATEFINDERSERVICE_H
#define DUPLICATEFINDERSERVICE_H
#include <QVector>

// ----------------------------------------------------------------------------
// DuplicateFinderService - REAL duplicate file detection for Volt Files.
// ----------------------------------------------------------------------------
// A genuine three-stage scan: size groups -> real SHA-256 digest of first
// and last 4 KB (cheap pre-filter) -> full-file SHA-256 on candidates that
// share a hash. Only identical digests end up grouped together, and every
// group is a real set of paths. Deletion only runs on user confirmation and
// never removes the group's first (oldest) member by default.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>

class ScanThread;

class DuplicateFinderService : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool scanning READ scanning NOTIFY scanningChanged)
    Q_PROPERTY(QVariantList groups READ groups NOTIFY groupsChanged)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusChanged)

public:
    explicit DuplicateFinderService(QObject *parent = nullptr);
    ~DuplicateFinderService() override;

    bool scanning() const { return m_scanning; }
    QVariantList groups() const { return m_groups; }
    QString statusLine() const { return m_statusLine; }

    Q_INVOKABLE void scan(const QString &root, qint64 minBytes, qint64 maxBytes,
                          const QString &includeSuffixes);
    Q_INVOKABLE void cancel();
    Q_INVOKABLE void clearGroups();

    // REAL delete: remove all-but-first (or a chosen index) in every group
    // where the group index is listed in choices (QML sends the ones it
    // wants to keep). Returns the honest result line.
    Q_INVOKABLE QString deleteGroups(const QVariantList &groupIndices, bool keepOldest);

signals:
    void scanningChanged();
    void groupsChanged();
    void statusChanged();
    void scanFinished(int groupCount, const QString &summary);

private:
    void setStatus(const QString &text);
    void setScanning(bool on);

    bool m_scanning = false;
    QString m_statusLine;
    QVariantList m_groups;
    // Real digest bookkeeping for deleteGroups: each group's absolute paths.
    QVector<QStringList> m_groupPaths;
    ScanThread *m_scanThreadForCancel = nullptr;
};

#endif // DUPLICATEFINDERSERVICE_H
