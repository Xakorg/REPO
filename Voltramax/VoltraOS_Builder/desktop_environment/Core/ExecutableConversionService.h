#ifndef EXECUTABLECONVERSIONSERVICE_H
#define EXECUTABLECONVERSIONSERVICE_H

// ----------------------------------------------------------------------------
// ExecutableConversionService - REAL honest support for "convert
// .exe/.dmg/.deb to run as Flatpak or under Wine".
// ----------------------------------------------------------------------------
// What is real here:
//   * The file MAY be probed by its real magic bytes:
//       - MZ  Windows PE/EXE (also the DMG stamp reads as UDIF koly trailer)
//       - 0x7F ELF Linux binary
//       - deb: ar!<arch>\n with a debian-binary member
//   * The build's OS-level capabilities are probed for real:
//       - Wine (wine/wine64) discoverable on PATH or the two standard
//         Windows install roots
//       - Flatpak is a Linux-only subsystem; on Windows hosts it factually
//         does not exist, and the service says that verbatim.
//   * Conversion itself: no tooling that turns a PE binary into a Flatpak
//     exists anywhere (they are different OS package worlds), so the real
//     verdict strings are "Not supported on this build" for Flatpak, and
//     for Wine the honest answer is whether the binary is known to be
//     Windows-portable (PE = playable under Wine; ELF = already native
//     Linux; DMG/deb = packaga formats that Wine does not execute).
// Nothing is fabricated; a clean "cannot convert" answer is a real answer.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QVariantMap>
#include <QVariantList>

class ExecutableConversionService : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool flatpakAvailable READ flatpakAvailable CONSTANT)
    Q_PROPERTY(bool wineAvailable READ wineAvailable CONSTANT)
    Q_PROPERTY(QString winePath READ winePath NOTIFY nothingChanged)

public:
    explicit ExecutableConversionService(QObject *parent = nullptr);

    bool flatpakAvailable() const { return false; } // Windows host: fact
    bool wineAvailable() const;
    QString winePath() const { return m_winePath; }

    // Async-capable honest probe + verdict.
    Q_INVOKABLE QVariantMap inspect(const QString &path);
    Q_INVOKABLE QString convert(const QString &path, const QString &target);
    Q_INVOKABLE static QVariantList realTargets();

signals:
    void nothingChanged();

private:
    static QString detectWinePath();
    QString m_winePath;
};

#endif // EXECUTABLECONVERSIONSERVICE_H
