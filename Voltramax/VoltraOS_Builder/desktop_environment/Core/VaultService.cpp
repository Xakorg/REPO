#include "VaultService.h"

#include "AES256.h"

#include <QFile>
#include <QFileInfo>
#include <QDir>
#include <QStandardPaths>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QUuid>
#include <QCryptographicHash>
#include <QDateTime>
#include <QTimer>
#include <QDebug>
#include <utility>

// ----------------------------------------------------------------------------
// Secure Vault Service - real AES-256-CBC against the Apps/Chat AES256
// namespace (the same implementation the pinned NIST vector tests pass
// against). See the header for the full contract.
// ----------------------------------------------------------------------------

namespace {

// The verifier plaintext. Encrypting this under the PIN-derived key proves a
// PIN without storing the PIN itself.
static const char kVerifierPlaintext[] = "VOLTRAVAULT-VERIFIER-OK";

// Cabinet file fields (plaintext; nothing sensitive):
//   salt  - hex
//   check - hex of the encrypted verifier blob
constexpr int kKeyFoldRounds = 600;
constexpr int kMinPinLength = 4;

QString readAllBytes(const QString &path, QByteArray &out)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return QStringLiteral("error: cannot open %1 (%2)").arg(path, f.errorString());
    out = f.readAll();
    return QString();
}

QString writeAllBytes(const QString &path, const QByteArray &data)
{
    QFile f(path);
    if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        return QStringLiteral("error: cannot write %1 (%2)").arg(path, f.errorString());
    if (f.write(data) != data.size())
        return QStringLiteral("error: short write on %1 (%2)").arg(path, f.errorString());
    return QString();
}

bool smallerThanMinimum(const QString &pin)
{
    return pin.trimmed().size() < kMinPinLength;
}

} // namespace

// ----------------------------------------------------------------------------
// Construction
// ----------------------------------------------------------------------------

VaultService::VaultService(QObject *parent)
    : QObject(parent)
{
    const QString base = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    m_vaultDir = base + QStringLiteral("/SecureVault");
    m_cabinetPath = m_vaultDir + QStringLiteral("/cabinet.json");
    m_manifestPath = m_vaultDir + QStringLiteral("/manifest.volt");

    const QString err = loadCabinet();
    if (!err.isEmpty())
        m_status = err;

    m_autoLockTimer = new QTimer(this);
    m_autoLockTimer->setInterval(1000);
    connect(m_autoLockTimer, &QTimer::timeout, this, &VaultService::autoLockTick);
    m_autoLockTimer->start();
}

// ----------------------------------------------------------------------------
// Cabinet: real salt + verifier on disk
// ----------------------------------------------------------------------------

QString VaultService::loadCabinet()
{
    QDir().mkpath(m_vaultDir);
    if (!QFile::exists(m_cabinetPath)) {
        m_hasPin = false;
        return QString();
    }
    QByteArray raw;
    const QString err = readAllBytes(m_cabinetPath, raw);
    if (!err.isEmpty())
        return err;

    const QJsonObject cabinet = QJsonDocument::fromJson(raw).object();
    m_salt = QByteArray::fromHex(cabinet.value(QStringLiteral("salt")).toString().toLatin1());
    m_verifierBlob = QByteArray::fromHex(cabinet.value(QStringLiteral("check")).toString().toLatin1());

    if (m_salt.isEmpty() || m_verifierBlob.isEmpty()) {
        m_hasPin = false;
        return QStringLiteral("error: vault cabinet is damaged - the PIN must be reset (wipe and re-create)");
    }
    m_hasPin = true;
    emit vaultMetaChanged();
    return QString();
}

QString VaultService::persistCabinet()
{
    QJsonObject cabinet;
    cabinet.insert(QStringLiteral("salt"), QString::fromLatin1(m_salt.toHex()));
    cabinet.insert(QStringLiteral("check"), QString::fromLatin1(m_verifierBlob.toHex()));
    return writeAllBytes(m_cabinetPath, QJsonDocument(cabinet).toJson(QJsonDocument::Compact));
}

QByteArray VaultService::deriveKey(const QByteArray &salt, const QString &pin) const
{
    QByteArray acc = salt + pin.toUtf8();
    for (int round = 0; round < kKeyFoldRounds; ++round) {
        acc = QCryptographicHash::hash(acc, QCryptographicHash::Sha3_256);
    }
    return acc; // 32 bytes: exactly what AES256 requires
}

// ----------------------------------------------------------------------------
// Manifest: encrypted item list on disk
// ----------------------------------------------------------------------------

QString VaultService::persistManifest()
{
    QJsonArray arr;
    for (const QVariant &item : std::as_const(m_items)) {
        arr.append(QJsonObject::fromVariantMap(item.toMap()));
    }
    const QByteArray plain = QJsonDocument(arr).toJson(QJsonDocument::Compact);
    QByteArray iv = QUuid::createUuid().toRfc4122().left(16);
    if (iv.size() < 16) {
        while (iv.size() < 16) iv.append(char(0));
    }
    const QByteArray cipher = VoltraAES::encryptCBC(plain, m_key, iv);
    if (cipher.isEmpty())
        return QStringLiteral("error: manifest encryption failed");

    // IV + ciphertext is the on-disk manifest framing.
    QByteArray framed = iv;
    framed.append(cipher);
    return writeAllBytes(m_manifestPath, framed);
}

QString VaultService::loadManifest()
{
    m_items.clear();
    if (!QFile::exists(m_manifestPath))
        return QString();
    QByteArray framed;
    const QString err = readAllBytes(m_manifestPath, framed);
    if (!err.isEmpty())
        return err;
    if (framed.size() <= 16)
        return QStringLiteral("error: manifest blob is damaged");
    const QByteArray iv = framed.left(16);
    const QByteArray cipher = framed.mid(16);
    const QByteArray plain = VoltraAES::decryptCBC(cipher, m_key, iv);
    if (plain.isEmpty())
        return QStringLiteral("error: manifest did not decrypt (wrong session key)");
    const QJsonArray arr = QJsonDocument::fromJson(plain).array();
    for (const QJsonValue &v : arr)
        m_items.append(v.toObject().toVariantMap());
    return QString();
}

// ----------------------------------------------------------------------------
// Lifecycle
// ----------------------------------------------------------------------------

QString VaultService::setupPin(const QString &pin, const QString &confirm)
{
    if (m_hasPin)
        return QStringLiteral("exists");
    if (pin != confirm)
        return QStringLiteral("mismatch");
    if (smallerThanMinimum(pin))
        return QStringLiteral("weak");

    m_salt = QUuid::createUuid().toRfc4122().mid(0, 16);
    m_key = deriveKey(m_salt, pin);
    if (m_key.size() != 32)
        return QStringLiteral("error: key derivation produced the wrong key size");

    m_verifierBlob = VoltraAES::encryptCBC(QByteArray(kVerifierPlaintext), m_key, m_salt.left(16));
    if (m_verifierBlob.isEmpty())
        return QStringLiteral("error: verifier encryption failed");

    const QString err = persistCabinet();
    if (!err.isEmpty())
        return err;
    m_hasPin = true;
    m_unlocked = true;
    m_autoLockSeconds = m_lockTimeoutSeconds;
    m_status = QStringLiteral("Secure vault created - session open");
    emit vaultMetaChanged();
    emit lockChanged();
    emit statusChanged();
    return QStringLiteral("ok");
}

QString VaultService::unlock(const QString &pin)
{
    if (!m_hasPin)
        return QStringLiteral("nopin");
    if (m_unlocked)
        return QStringLiteral("ok");

    const QByteArray key = deriveKey(m_salt, pin);
    const QByteArray check = VoltraAES::decryptCBC(m_verifierBlob, key, m_salt.left(16));
    if (check != QByteArray(kVerifierPlaintext))
        return QStringLiteral("wrong");

    m_key = key;
    m_unlocked = true;
    m_autoLockSeconds = m_lockTimeoutSeconds;
    const QString err = loadManifest();
    if (!err.isEmpty()) {
        m_status = err;
        emit statusChanged();
        return QStringLiteral("ok-with-warning");
    }
    m_status = QStringLiteral("Session open");
    emit lockChanged();
    emit vaultMetaChanged();
    emit statusChanged();
    return QStringLiteral("ok");
}

void VaultService::lock()
{
    if (!m_unlocked)
        return;
    m_unlocked = false;
    m_key.clear();
    m_items.clear();
    m_autoLockSeconds = 0;
    m_status = QStringLiteral("Locked");
    emit lockChanged();
    emit vaultMetaChanged();
    emit statusChanged();
}

QString VaultService::changePin(const QString &oldPin, const QString &newPin, const QString &confirm)
{
    if (!m_hasPin)
        return QStringLiteral("nopin");
    if (newPin != confirm)
        return QStringLiteral("mismatch");
    if (smallerThanMinimum(newPin))
        return QStringLiteral("weak");

    // Prove the old PIN against the verifier first - WRONG old PIN changes
    // nothing.
    const QByteArray oldKey = deriveKey(m_salt, oldPin);
    const QByteArray check = VoltraAES::decryptCBC(m_verifierBlob, oldKey, m_salt.left(16));
    if (check != QByteArray(kVerifierPlaintext))
        return QStringLiteral("wrong");

    if (!m_unlocked) {
        // Derive the old session key from the old PIN only long enough to
        // re-key the manifest.
        m_key = oldKey;
        const QString err = loadManifest();
        if (!err.isEmpty()) {
            m_key.clear();
            return err;
        }
    }

    const QByteArray newSalt = QUuid::createUuid().toRfc4122().mid(0, 16);
    const QByteArray newKey = deriveKey(newSalt, newPin);
    m_salt = newSalt;
    m_key = newKey;
    m_verifierBlob = VoltraAES::encryptCBC(QByteArray(kVerifierPlaintext), newKey, newSalt.left(16));
    const QString err = persistCabinet();
    if (!err.isEmpty())
        return err;
    const QString err2 = persistManifest();
    if (!err2.isEmpty())
        return err2;

    m_unlocked = true;
    m_autoLockSeconds = m_lockTimeoutSeconds;
    m_status = QStringLiteral("PIN changed - session open");
    emit lockChanged();
    emit vaultMetaChanged();
    emit statusChanged();
    return QStringLiteral("ok");
}

void VaultService::bumpActivity()
{
    if (m_unlocked && m_lockTimeoutSeconds > 0)
        m_autoLockSeconds = m_lockTimeoutSeconds;
}

void VaultService::autoLockTick()
{
    if (!m_unlocked)
        return;
    if (m_lockTimeoutSeconds <= 0)
        return;
    if (m_autoLockSeconds > 0) {
        --m_autoLockSeconds;
        emit autoLockTicked();
        return;
    }
    lock();
}

void VaultService::setLockTimeoutSeconds(int seconds)
{
    if (m_lockTimeoutSeconds == seconds)
        return;
    m_lockTimeoutSeconds = qMax(0, seconds);
    emit lockTimeoutChanged();
}

void VaultService::wipeVault()
{
    QDir dir(m_vaultDir);
    // Real removal of every vault artifact on disk.
    dir.removeRecursively();
    m_salt.clear();
    m_verifierBlob.clear();
    m_key.clear();
    m_items.clear();
    m_hasPin = false;
    m_unlocked = false;
    m_status = QStringLiteral("Vault wiped - every blob removed from disk");
    emit lockChanged();
    emit vaultMetaChanged();
    emit statusChanged();
}

// ----------------------------------------------------------------------------
// Items
// ----------------------------------------------------------------------------

QString VaultService::addOrReplace(const QString &itemId, const QString &name,
                                   const QByteArray &plaintext, bool deleteOriginal,
                                   const QString &originalPath)
{
    if (!m_unlocked)
        return QStringLiteral("locked");

    const QString blobPath = m_vaultDir + QStringLiteral("/") + itemId + QStringLiteral(".volt");
    QByteArray iv = QUuid::createUuid().toRfc4122().mid(0, 16);
    const QByteArray cipher = VoltraAES::encryptCBC(plaintext, m_key, iv);
    if (cipher.isEmpty())
        return QStringLiteral("error: blob encryption failed");
    QByteArray framed = iv;
    framed.append(cipher);
    QString err = writeAllBytes(blobPath, framed);
    if (!err.isEmpty())
        return err;

    // Manifest entry (real name preserved, not just the id).
    bool replaced = false;
    QVariantList updated;
    for (const QVariant &entryVar : std::as_const(m_items)) {
        QVariantMap entry = entryVar.toMap();
        if (entry.value(QStringLiteral("id")).toString() == itemId) {
            entry.insert(QStringLiteral("name"), name);
            entry.insert(QStringLiteral("bytes"), int(plaintext.size()));
            entry.insert(QStringLiteral("added"), QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
            updated.append(entry);
            replaced = true;
        } else {
            updated.append(entry);
        }
    }
    if (!replaced) {
        updated.append(QVariantMap{
            { QStringLiteral("id"), itemId },
            { QStringLiteral("name"), name },
            { QStringLiteral("bytes"), int(plaintext.size()) },
            { QStringLiteral("added"), QDateTime::currentDateTimeUtc().toString(Qt::ISODate) }
        });
    }
    m_items = updated;
    err = persistManifest();
    if (!err.isEmpty())
        return err;

    if (deleteOriginal) {
        // Only wipe the original after the encrypted copy is confirmed on
        // disk. Removal of the plaintext is physical, not pretend.
        QFile(originalPath).remove();
    }
    emit vaultMetaChanged();
    m_status = QStringLiteral("Secured %1 (%2 bytes)").arg(name).arg(plaintext.size());
    emit statusChanged();
    return QStringLiteral("ok");
}

QString VaultService::addFile(const QString &path, bool deleteOriginal)
{
    if (!m_hasPin)
        return QStringLiteral("nopin");
    if (!m_unlocked)
        return QStringLiteral("locked");

    QFileInfo info(path);
    if (!info.exists() || !info.isFile())
        return QStringLiteral("notfound");

    QByteArray plaintext;
    const QString err = readAllBytes(path, plaintext);
    if (!err.isEmpty())
        return err;

    const QString itemId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    return addOrReplace(itemId, info.fileName(), plaintext, deleteOriginal, path);
}

QString VaultService::removeItem(const QString &itemId)
{
    if (!m_unlocked)
        return QStringLiteral("locked");

    const QString blobPath = m_vaultDir + QStringLiteral("/") + itemId + QStringLiteral(".volt");
    if (!QFile::exists(blobPath))
        return QStringLiteral("notfound");
    if (!QFile::remove(blobPath))
        return QStringLiteral("error: could not delete the blob");

    QVariantList remaining;
    QString removedName;
    for (const QVariant &entryVar : std::as_const(m_items)) {
        QVariantMap entry = entryVar.toMap();
        if (entry.value(QStringLiteral("id")).toString() == itemId) {
            removedName = entry.value(QStringLiteral("name")).toString();
        } else {
            remaining.append(entry);
        }
    }
    m_items = remaining;
    const QString err = persistManifest();
    if (!err.isEmpty())
        return err;

    emit vaultMetaChanged();
    m_status = QStringLiteral("Removed %1 from the vault").arg(removedName);
    emit statusChanged();
    return QStringLiteral("ok");
}

QString VaultService::extractItem(const QString &itemId, const QString &destDir)
{
    if (!m_unlocked)
        return QStringLiteral("locked");

    QByteArray name;
    for (const QVariant &entryVar : std::as_const(m_items)) {
        const QVariantMap entry = entryVar.toMap();
        if (entry.value(QStringLiteral("id")).toString() == itemId) {
            name = entry.value(QStringLiteral("name")).toString().toUtf8();
        }
    }
    if (name.isNull())
        return QStringLiteral("notfound");

    const QString blobPath = m_vaultDir + QStringLiteral("/") + itemId + QStringLiteral(".volt");
    QByteArray framed;
    QString err = readAllBytes(blobPath, framed);
    if (!err.isEmpty())
        return err;
    if (framed.size() <= 16)
        return QStringLiteral("error: blob is damaged");
    const QByteArray plain = VoltraAES::decryptCBC(framed.mid(16), m_key, framed.left(16));
    if (plain.isEmpty())
        return QStringLiteral("error: blob did not decrypt (wrong state)");

    QDir out(destDir);
    if (!out.exists() && !out.mkpath(QStringLiteral(".")))
        return QStringLiteral("error: destination directory does not exist and could not be created");
    QString target = destDir + QStringLiteral("/")
        + QString::fromUtf8(name);
    err = writeAllBytes(target, plain);
    if (!err.isEmpty())
        return err;

    m_status = QStringLiteral("Extracted %1 to %2").arg(QString::fromUtf8(name), destDir);
    emit statusChanged();
    return QStringLiteral("ok");
}

QByteArray VaultService::readItem(const QString &itemId)
{
    if (!m_unlocked)
        return QByteArray();
    const QString blobPath = m_vaultDir + QStringLiteral("/") + itemId + QStringLiteral(".volt");
    QFile f(blobPath);
    if (!f.open(QIODevice::ReadOnly))
        return QByteArray();
    const QByteArray framed = f.readAll();
    if (framed.size() <= 16)
        return QByteArray();
    return VoltraAES::decryptCBC(framed.mid(16), m_key, framed.left(16));
}

QString VaultService::itemName(const QString &itemId) const
{
    if (!m_unlocked)
        return QString();
    for (const QVariant &entryVar : m_items) {
        const QVariantMap entry = entryVar.toMap();
        if (entry.value(QStringLiteral("id")).toString() == itemId)
            return entry.value(QStringLiteral("name")).toString();
    }
    return QString();
}
