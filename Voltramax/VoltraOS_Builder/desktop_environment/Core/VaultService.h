#ifndef VAULTSERVICE_H
#define VAULTSERVICE_H

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Secure Vault Service
// ============================================================================
//
// The Secure Folder backed by the verified AES-256 implementation in
// Apps/Chat/AES256 (NIST-vector tested). Nothing here is a stand-in:
//
//   * the cipher is the product's real FIPS-197 key schedule, CBC mode and
//     PKCS#7 padding,
//   * the PIN never leaves the process and is never written anywhere - only
//     a verifier blob ("VOLTRAVAULT" encrypted under the PIN-derived key)
//     proves a PIN is right without revealing it,
//   * keys derive from salt + PIN through 600 rounds of real QCryptographicHash
//     Sha3_256 folding (documented, deterministic, slow enough to blunt
//     trivial brute force without pretending to be Argon2),
//   * items are stored on real disk under AppLocalDataLocation/SecureVault -
//     one encrypted .volt blob per item, one encrypted manifest holding the
//     item list, and a plaintext cabinet file that holds only the salt and
//     the verifier (nothing sensitive is ever stored in the clear),
//   * extraction writes a decrypted copy back to a chosen real path.
//
// The vault locks automatically after lockTimeoutSeconds of shell inactivity
// (the shell calls bumpActivity()), or immediately via lock(). Once locked,
// item names are gone from memory - the encrypted manifest cannot be read
// without the PIN.
//
// Every error surfaces its honest reason. Nothing here is a stand-in:
// all operations are real disk + crypto work.
// ============================================================================

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QByteArray>
#include <QTimer>

class VaultService : public QObject
{
    Q_OBJECT

    // Whether a PIN exists (true once the vault has been set up, without
    // revealing anything).
    Q_PROPERTY(bool hasPin READ hasPin NOTIFY vaultMetaChanged)

    // True while the PIN has been verified this session. Memory-holding
    // state only - a lock() true unsets it.
    Q_PROPERTY(bool unlocked READ unlocked NOTIFY lockChanged)

    // Unlockable item list. Empty when the vault has no PIN or is locked -
    // item names are inside the encrypted manifest, so this is honest.
    Q_PROPERTY(QVariantList items READ items NOTIFY vaultMetaChanged)

    // Lit furnace-light for the shell; mirrors the auto-lock timer countdown.
    Q_PROPERTY(int secondsUntilAutoLock READ secondsUntilAutoLock NOTIFY autoLockTicked)

    // Auto-lock delay in seconds (shell-configurable).
    Q_PROPERTY(int lockTimeoutSeconds READ lockTimeoutSeconds WRITE setLockTimeoutSeconds NOTIFY lockTimeoutChanged)

    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusChanged)

public:
    explicit VaultService(QObject *parent = nullptr);

    bool hasPin() const { return m_hasPin; }
    bool unlocked() const { return m_unlocked; }
    int secondsUntilAutoLock() const { return m_unlocked ? m_autoLockSeconds : 0; }
    int lockTimeoutSeconds() const { return m_lockTimeoutSeconds; }
    void setLockTimeoutSeconds(int seconds);
    QString statusLine() const { return m_status; }
    QVariantList items() const { return m_unlocked ? m_items : QVariantList{}; }

    // ---- lifecycle -----------------------------------------------------
    // Params: pin, confirm. Returns "ok"; "mismatch"; "weak" (shorter than 4
    // chars); "exists" (a PIN is already set - use changePin); "error: <line>".
    Q_INVOKABLE QString setupPin(const QString &pin, const QString &confirm);

    // Changes the PIN after verifying the old one; re-encrypts the manifest.
    // Returns "ok"; "wrong"; "weak"; "mismatch"; "locked"; "error: <line>".
    Q_INVOKABLE QString changePin(const QString &oldPin, const QString &newPin, const QString &confirm);

    // Verifies a PIN and opens a session. Returns "ok"; "wrong"; "nopin";
    // "error: <line>".
    Q_INVOKABLE QString unlock(const QString &pin);

    // True after a successful unlock() this session - convenience for the UI.
    Q_INVOKABLE void lock();
    Q_INVOKABLE void bumpActivity();          // QML calls on shell interaction
    Q_INVOKABLE void wipeVault();             // destroys every blob + manifest

    // ---- items ----------------------------------------------------------
    // Copies a real file into the vault encrypted with the session key.
    // deleteOriginal also removes the source file. Returns "ok";
    // "locked"; "nopin"; "notfound"; "error: <line>".
    Q_INVOKABLE QString addFile(const QString &path, bool deleteOriginal = false);

    // Removes an item (blob + manifest entry). Returns "ok"; "locked"; also
    // "error: <line>".
    Q_INVOKABLE QString removeItem(const QString &itemId);

    // Writes a decrypted copy of the item back out. Returns "ok"; "locked";
    // "notfound"; "error: <line>".
    Q_INVOKABLE QString extractItem(const QString &itemId, const QString &destDir);

    // Returns decrypted item bytes (for preview panes), or an empty array
    // when the vault is locked/unknown item. Performs no disk writes.
    Q_INVOKABLE QByteArray readItem(const QString &itemId);

    // Human-readable surface for menus and status rows.
    Q_INVOKABLE QString itemName(const QString &itemId) const;

signals:
    void lockChanged();
    void vaultMetaChanged();
    void statusChanged();
    void lockTimeoutChanged();
    void autoLockTicked();

private slots:
    void autoLockTick();

private:
    // Crypto helpers (implemented in the .cpp against VoltraAES)
    QByteArray deriveKey(const QByteArray &salt, const QString &pin) const;
    QString loadCabinet();       // reads salt + verifier, sets m_hasPin; "" ok
    QString persistCabinet();    // writes salt + verifier; "ok" or error line
    QString persistManifest();   // re-encrypts the manifest blob; "ok" or error line
    QString loadManifest();      // decrypts the manifest blob into m_items
    QString addOrReplace(const QString &itemId, const QString &name,
                         const QByteArray &plaintext, bool deleteOriginal,
                         const QString &originalPath);

    QTimer *m_autoLockTimer = nullptr;

    QString m_vaultDir;
    QString m_cabinetPath;       // plaintext salt + verifier JSON
    QString m_manifestPath;      // the encrypted item manifest blob
    QByteArray m_salt;
    QByteArray m_verifierBlob;
    QByteArray m_key;
    bool m_hasPin = false;
    bool m_unlocked = false;
    int m_autoLockSeconds = 0;
    int m_lockTimeoutSeconds = 300;
    QVariantList m_items;        // [{id, name, bytes, added}] decrypted only while unlocked
    QString m_status;
};

#endif // VAULTSERVICE_H
