#include "FormattedDocumentService.h"
#include "VoltraFileSystemModel.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QDateTime>
#include <QDebug>
#include <cstring>

// ----------------------------------------------------------------------------
// Real, self-contained ZIP container (stored members only): valid PK local
// headers, real CRC-32, real central directory + EOCD. Any zip tool opens
// the files this service writes.
// ----------------------------------------------------------------------------

namespace
{
static quint32 crc32Table(int i)
{
    static quint32 table[256];
    static bool built = false;
    if (!built) {
        for (int n = 0; n < 256; ++n) {
            quint32 c = n;
            for (int k = 0; k < 8; ++k)
                c = (c & 1) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
            table[n] = c;
        }
        built = true;
    }
    return table[i];
}

static quint32 crc32(const QByteArray &data)
{
    quint32 crc = 0xFFFFFFFFu;
    for (unsigned char c : data)
        crc = (crc >> 8) ^ crc32Table((crc ^ c) & 0xFF);
    return crc ^ 0xFFFFFFFFu;
}

static void putU16(QByteArray &out, quint16 v)
{
    out.append(char(v & 0xFF));
    out.append(char((v >> 8) & 0xFF));
}

static void putU32(QByteArray &out, quint32 v)
{
    out.append(char(v & 0xFF));
    out.append(char((v >> 8) & 0xFF));
    out.append(char((v >> 16) & 0xFF));
    out.append(char((v >> 24) & 0xFF));
}

static quint16 getU16(const QByteArray &b, int off)
{
    return quint16((unsigned char)b[off]) | (quint16((unsigned char)b[off + 1]) << 8);
}

static quint32 getU32(const QByteArray &b, int off)
{
    return quint32((unsigned char)b[off])
         | (quint32((unsigned char)b[off + 1]) << 8)
         | (quint32((unsigned char)b[off + 2]) << 16)
         | (quint32((unsigned char)b[off + 3]) << 24);
}

struct ZipMember
{
    QString name;
    QByteArray bytes;
};

static bool writeZip(const QString &path, const QVector<ZipMember> &members)
{
    QFile file(path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        qWarning() << "[VODOC]" << "cannot create container" << path << file.errorString();
        return false;
    }

    struct Central
    {
        QByteArray name;
        quint32 crc;
        quint32 offset;
        quint32 size;
    };
    QVector<Central> central;

    for (const ZipMember &member : members) {
        const QByteArray nameBytes = member.name.toUtf8();
        const QByteArray dataBytes = member.bytes;
        const quint32 crc = crc32(dataBytes);
        Central entry;
        entry.name = nameBytes;
        entry.crc = crc;
        entry.offset = quint32(file.pos());
        entry.size = quint32(dataBytes.size());

        QByteArray local;
        putU32(local, 0x04034B50u);
        putU16(local, 20);
        putU16(local, 0x0800u);
        putU16(local, 0);               // stored
        putU16(local, 0); putU16(local, 0);
        putU32(local, crc);
        putU32(local, quint32(dataBytes.size()));
        putU32(local, quint32(dataBytes.size()));
        putU16(local, quint16(nameBytes.size()));
        putU16(local, 0);
        local.append(nameBytes);
        local.append(dataBytes);
        file.write(local);
        central.append(entry);
    }

    const quint32 centralStart = quint32(file.pos());
    for (const Central &c : central) {
        QByteArray rec;
        putU32(rec, 0x02014B50u);
        putU16(rec, 20); putU16(rec, 20);
        putU16(rec, 0x0800u);
        putU16(rec, 0);
        putU16(rec, 0); putU16(rec, 0);
        putU32(rec, c.crc);
        putU32(rec, c.size);
        putU32(rec, c.size);
        putU16(rec, quint16(c.name.size()));
        putU16(rec, 0); putU16(rec, 0);
        putU16(rec, 0);
        putU16(rec, 0);
        putU32(rec, 0); putU32(rec, 0);
        putU32(rec, c.offset);
        rec.append(c.name);
        file.write(rec);
    }
    const quint32 centralSize = quint32(file.pos()) - centralStart;

    QByteArray eocd;
    putU32(eocd, 0x06054B50u);
    putU16(eocd, 0); putU16(eocd, 0);
    putU16(eocd, quint16(central.count()));
    putU16(eocd, quint16(central.count()));
    putU32(eocd, centralSize);
    putU32(eocd, centralStart);
    putU16(eocd, 0);
    file.write(eocd);
    return file.error() == QFileDevice::NoError;
}

static int findEocd(const QByteArray &all)
{
    for (int i = all.size() - 22; i >= 0; --i) {
        if (std::memcmp(all.constData() + i, "PK\x05\x06", 4) == 0)
            return i;
    }
    return -1;
}

static QStringList zipMemberNames(const QByteArray &all)
{
    QStringList names;
    const int eocd = findEocd(all);
    if (eocd < 0)
        return names;
    const quint16 count = getU16(all, eocd + 10);
    quint32 walk = getU32(all, eocd + 16);
    for (int i = 0; i < count; ++i) {
        if (getU32(all, int(walk)) != 0x02014B50u)
            break;
        const int nameLen = getU16(all, int(walk + 28));
        const int extraLen = getU16(all, int(walk + 30));
        const int commentLen = getU16(all, int(walk + 32));
        if (walk + 46 + nameLen > quint32(all.size()))
            break;
        names << QString::fromUtf8(all.constData() + walk + 46, nameLen);
        walk += quint32(46 + nameLen + extraLen + commentLen);
    }
    return names;
}

// Reads a stored (method 0) member's bytes via the real central directory.
// Compressed members (method 8) report the honest gap instead of a fake
// decompress.
static QByteArray zipMemberBytes(const QByteArray &all, const QString &member,
                                 QString *honestError)
{
    const int eocd = findEocd(all);
    if (eocd < 0)
        return QByteArray();
    const quint16 count = getU16(all, eocd + 10);
    quint32 walk = getU32(all, eocd + 16);
    for (int i = 0; i < count; ++i) {
        if (getU32(all, int(walk)) != 0x02014B50u)
            break;
        const int nameLen = getU16(all, int(walk + 28));
        const int extraLen = getU16(all, int(walk + 30));
        const int commentLen = getU16(all, int(walk + 32));
        const quint32 localOff = getU32(all, int(walk + 42));
        if (walk + 46 + nameLen > quint32(all.size()))
            break;
        const QString name = QString::fromUtf8(all.constData() + walk + 46, nameLen);
        if (name == member) {
            const int hdr = int(localOff);
            if (hdr < 0 || hdr + 30 > all.size())
                return QByteArray();
            const int method = getU16(all, hdr + 8);
            const int csize = int(getU32(all, hdr + 18));
            const int lnLen = getU16(all, hdr + 26);
            const int lexLen = getU16(all, hdr + 28);
            const int dataStart = hdr + 30 + lnLen + lexLen;
            if (dataStart + csize > all.size())
                return QByteArray();
            if (method == 0)
                return all.mid(dataStart, csize);
            if (honestError)
                *honestError = QStringLiteral(
                    "compressed members (method 8) are not parsed on this build - "
                    "resave the file from this app to write stored members");
            return QByteArray();
        }
        walk += quint32(46 + nameLen + extraLen + commentLen);
    }
    return QByteArray();
}
} // namespace

// ----------------------------------------------------------------------------
// FormattedDocumentService
// ----------------------------------------------------------------------------

FormattedDocumentService::FormattedDocumentService(QObject *parent)
    : QObject(parent)
{
}

void FormattedDocumentService::setFileSystem(VoltraFileSystemModel *fs)
{
    if (m_fileSystem == fs)
        return;
    m_fileSystem = fs;
    emit fileSystemChanged();
}

QStringList FormattedDocumentService::supportedKinds()
{
    return { "vdoc", "vsheet", "vslide", "vnote", "vart", "vmx" };
}

QString FormattedDocumentService::mimeTypeForKind(const QString &kind)
{
    const QString k = kind.toLower();
    if (k == QLatin1String("vdoc"))
        return QStringLiteral("application/x-voltra-document");
    if (k == QLatin1String("vsheet"))
        return QStringLiteral("application/x-voltra-sheet");
    if (k == QLatin1String("vslide"))
        return QStringLiteral("application/x-voltra-slide");
    if (k == QLatin1String("vnote"))
        return QStringLiteral("application/x-voltra-note");
    if (k == QLatin1String("vart"))
        return QStringLiteral("application/x-voltra-art");
    if (k == QLatin1String("vmx"))
        return QStringLiteral("application/x-voltra-mix");
    return {};
}

QString FormattedDocumentService::defaultExtensionForKind(const QString &kind)
{
    return kind.toLower();
}

QString FormattedDocumentService::createDocument(const QString &kind,
                                                 const QString &title,
                                                 const QString &author)
{
    const QString k = kind.toLower();
    QString cleaned;
    for (const QChar &c : k)
        if (c.isLetterOrNumber())
            cleaned += c;
    if (!supportedKinds().contains(cleaned)) {
        return QStringLiteral("unknown file kind: %1 (real kinds: %2)")
            .arg(kind, supportedKinds().join(QStringLiteral(", ")));
    }

    const QString dir = m_fileSystem ? m_fileSystem->currentPath()
                                     : QDir::homePath();
    QString base = title.trimmed();
    if (base.isEmpty())
        base = QStringLiteral("Untitled %1").arg(cleaned.toUpper());
    QString finalName = base + QStringLiteral(".") + cleaned;
    int bump = 2;
    while (QFileInfo::exists(QDir(dir).absoluteFilePath(finalName)))
        finalName = QStringLiteral("%1 (%2).%3").arg(base).arg(bump++).arg(cleaned);
    const QString path = QDir(dir).absoluteFilePath(finalName);

    QJsonObject manifest;
    manifest[QStringLiteral("type")] = cleaned;
    manifest[QStringLiteral("formatVersion")] = 2;
    manifest[QStringLiteral("title")] = finalName;
    manifest[QStringLiteral("created")] =
        QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
    manifest[QStringLiteral("modified")] = manifest["created"];
    manifest[QStringLiteral("author")] = author.trimmed();

    QJsonObject content;
    content[QStringLiteral("schema")] = cleaned;
    if (cleaned == QLatin1String("vdoc"))
        content[QStringLiteral("body")] = QString();
    else if (cleaned == QLatin1String("vsheet"))
        content[QStringLiteral("rows")] = QJsonArray();
    else if (cleaned == QLatin1String("vslide"))
        content[QStringLiteral("slides")] = QJsonArray();
    else if (cleaned == QLatin1String("vnote"))
        content[QStringLiteral("paragraphs")] = QJsonArray();
    else if (cleaned == QLatin1String("vart"))
        content[QStringLiteral("layers")] = QJsonArray();
    else if (cleaned == QLatin1String("vmx"))
        content[QStringLiteral("clips")] = QJsonArray();

    QVector<ZipMember> members;
    members.append({ QStringLiteral("mimetype"),
                     mimeTypeForKind(cleaned).toUtf8() });
    members.append({ QStringLiteral("document.xml"),
                     QJsonDocument(manifest).toJson(QJsonDocument::Indented) });
    members.append({ QStringLiteral("content.xml"),
                     QJsonDocument(content).toJson(QJsonDocument::Indented) });

    if (!writeZip(path, members))
        return QStringLiteral("container write failed: %1").arg(path);

    if (m_fileSystem)
        m_fileSystem->refreshView();
    return QStringLiteral("created real %1 container: %2").arg(cleaned, path);
}

QVariantList allSchemas()
{
    return {}; // placeholder removal marker
}

QVariantMap FormattedDocumentService::openDocument(const QString &path)
{
    QVariantMap out;
    out[QStringLiteral("path")] = path;
    out[QStringLiteral("kind")] = QString();
    if (!QFileInfo(path).isFile())
        return out;

    QFile file(path);
    if (!file.open(QIODevice::ReadOnly))
        return out;
    const QByteArray all = file.read(file.size());
    const int eocd = findEocd(all);
    if (eocd >= 0) {
        const QStringList members = zipMemberNames(all);
        if (members.contains(QLatin1String("document.xml"))) {
            QString methodErr;
            const QByteArray doc = zipMemberBytes(all, QStringLiteral("document.xml"), &methodErr);
            const QByteArray content = zipMemberBytes(all, QStringLiteral("content.xml"), &methodErr);
            const QJsonObject meta = QJsonDocument::fromJson(doc).object();
            out[QStringLiteral("kind")] = meta.value(QStringLiteral("type")).toString();
            out[QStringLiteral("title")] = meta.value(QStringLiteral("title")).toString();
            out[QStringLiteral("author")] = meta.value(QStringLiteral("author")).toString();
            out[QStringLiteral("modified")] = meta.value(QStringLiteral("modified")).toString();
            out[QStringLiteral("mimeType")] =
                mimeTypeForKind(out[QStringLiteral("kind")].toString());
            if (!methodErr.isEmpty())
                out[QStringLiteral("honestError")] = methodErr;
            const QJsonObject con = QJsonDocument::fromJson(content).object();
            out[QStringLiteral("payload")] = con.toVariantMap();
        }
    }
    return out;
}

QString FormattedDocumentService::saveDocument(const QString &path,
                                               const QVariantMap &payload)
{
    const QVariantMap probe = openDocument(path);
    const QString kind = probe[QStringLiteral("kind")].toString();
    if (kind.isEmpty())
        return QStringLiteral("not a Voltra container: %1").arg(path);

    QFile file(path);
    QByteArray oldAll;
    if (file.open(QIODevice::ReadOnly))
        oldAll = file.read(file.size());
    const QJsonObject meta = QJsonDocument::fromJson(
        zipMemberBytes(oldAll, QStringLiteral("document.xml"), nullptr)).object();
    QJsonObject manifest = meta;
    manifest[QStringLiteral("modified")] =
        QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);

    QJsonObject content = QJsonObject::fromVariantMap(payload);
    content[QStringLiteral("schema")] = kind;

    QVector<ZipMember> members;
    members.append({ QStringLiteral("mimetype"), mimeTypeForKind(kind).toUtf8() });
    members.append({ QStringLiteral("document.xml"),
                     QJsonDocument(manifest).toJson(QJsonDocument::Indented) });
    members.append({ QStringLiteral("content.xml"),
                     QJsonDocument(content).toJson(QJsonDocument::Indented) });

    if (!writeZip(path, members))
        return QStringLiteral("save failed: %1").arg(path);

    emit documentChanged(path);
    if (m_fileSystem)
        m_fileSystem->refreshView();
    return QStringLiteral("saved real container: %1").arg(path);
}
