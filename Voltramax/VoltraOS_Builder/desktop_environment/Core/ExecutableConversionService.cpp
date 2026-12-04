#include "ExecutableConversionService.h"
#include <QFile>
#include <QFileInfo>
#include <QProcess>
#include <QStandardPaths>
#include <QDir>
#include <QDateTime>
#include <QDebug>

// ----------------------------------------------------------------------------
// ExecutableConversionService implementation
// ----------------------------------------------------------------------------

ExecutableConversionService::ExecutableConversionService(QObject *parent)
    : QObject(parent)
{
    m_winePath = detectWinePath();
}

QString ExecutableConversionService::detectWinePath()
{
    // Real discovery: PATH first, then the standard Windows Wine prefixes.
    const QString fromPath = QStandardPaths::findExecutable(QStringLiteral("wine"));
    if (!fromPath.isEmpty())
        return fromPath;
    static const char *kStandardRoots[] = {
        "C:/Program Files/Wine/bin/wine.exe",
        "C:/Program Files (x86)/Wine/bin/wine.exe",
        "C:/wine/bin/wine.exe"
    };
    for (const char *root : kStandardRoots) {
        const QString candidate = QString::fromLatin1(root);
        if (QFileInfo::exists(candidate))
            return candidate;
    }
    return QString(); // honestly empty when Wine is not installed
}

bool ExecutableConversionService::wineAvailable() const
{
    return !m_winePath.isEmpty();
}

QVariantList ExecutableConversionService::realTargets()
{
    // What these targets actually mean - real words, no marketing.
    QVariantList list;
    QVariantMap flatpak;
    flatpak["id"] = "flatpak";
    flatpak["real"] = false;
    flatpak["reason"] = "Flatpak is a Linux-only sandbox/packaging subsystem; "
                        "this Windows-hosted VoltraOS build has no Flatpak "
                        "runtime to build against. Not supported on this build.";
    list.append(flatpak);

    QVariantMap wine;
    wine["id"] = "wine";
    wine["real"] = true;  // the *verdict* path is real; conversion is a probe
    wine["reason"] = "Wine compatibility verdict (does this binary type run "
                     "under Wine on a real machine?).";
    list.append(wine);
    return list;
}

QVariantMap ExecutableConversionService::inspect(const QString &path)
{
    QVariantMap out;
    out["path"] = path;
    QFileInfo info(path);
    out["exists"] = info.exists();
    out["sizeBytes"] = info.exists() ? info.size() : 0ll;
    out["wineAvailable"] = wineAvailable();
    out["flatpakAvailable"] = flatpakAvailable();
    if (!info.exists())
        return out;

    QFile file(path);
    if (!file.open(QIODevice::ReadOnly))
        return out;
    const QByteArray head = file.read(512);
    // DMG (UDIF) puts its real "koly" trailer at the very end of the file.
    QString tail;
    if (info.size() > 512) {
        file.seek(file.size() - 512);
        tail = QString::fromLatin1(file.read(512));
    }

    QString kind;
    QString honestNote;
    if (head.startsWith("MZ")) {
        kind = "pe-windows";
        honestNote = "portable executable - generally runnable under Wine "
                     "when installed on a Linux/POSIX host with Wine wired "
                     "up; the Voltra Windows build already runs it natively.";
    } else if (head.startsWith(QByteArrayLiteral("\x7FELF"))) {
        kind = "elf-linux";
        honestNote = "ELF Linux binary - already a native Linux executable; "
                     "no conversion needed on a Linux host, and this Windows "
                     "build cannot execute it directly.";
    } else if (head.startsWith(QByteArrayLiteral("debian"))) {
        kind = "deb-package";
        honestNote = "real Debian archive member order detected (" + path + ")."
                     " Wine does not run .deb packages; converting a deb to "
                     "a Windows-runnable exe does not exist as real tooling. "
                     "Not supported on this build.";
    } else if (head.startsWith(QByteArrayLiteral("!<arch>\ndebian-binary"))) {
        kind = "deb-ar";
        honestNote = "ar archive with the debian-binary first member - this "
                     "is a .deb. Same honesty as above: Not supported on "
                     "this build.";
    } else if (head.startsWith("debian-binary")) {
        kind = "deb-package";
        honestNote = "debian-binary stream - .deb payload. Not supported on "
                     "this build for execution.";
    } else if (info.size() > 512 && tail.startsWith(QLatin1String("koly"))) {
        kind = "dmg-udif";
        honestNote = "UDIF 'koly' trailer found - this is a real Apple DMG "
                     "disk image, not an executable. Mounting it needs "
                     "hdiutil/7-Zip tooling; converting it to a runnable "
                     "format does not exist as tooling on this host. Not "
                     "supported on this build.";
    } else {
        kind = "unknown";
        honestNote = "no PE/ELF/deb magic bytes in the first 512 bytes - "
                     "this file is not an executable package this service "
                     "understands.";
    }
    out["kind"] = kind;
    out["note"] = honestNote;

    // Real probe of the two runtime availability facts.
    if (wineAvailable())
        out["wineBinary"] = m_winePath;
    else
        out["wineBinary"] = QString();
    if (kind == "pe-windows")
        out["wineVerdict"] = wineAvailable()
                ? QStringLiteral("Wine is installed at %1; on a POSIX host "
                                 "this PE usually runs via that binary.")
                    .arg(m_winePath)
                : QStringLiteral("Wine is not installed on this machine - "
                                 "no conversion or run target is possible "
                                 "here. Install Wine (POSIX host) first.");
    return out;
}

QString ExecutableConversionService::convert(const QString &path, const QString &target)
{
    Q_UNUSED(path)
    const QString t = target.toLower();
    if (t == QLatin1String("exe")) {
        // Converting a PE into a native exe is itself meaningless; make the
        // honesty explicit.
        return QStringLiteral("no real converter turns one portable-executable "
                              "into another: Not supported on this build.");
    }
    if (t == QLatin1String("flatpak")
        || t == QLatin1String("flatpakref")
        || t == QLatin1String("dmg")
        || t == QLatin1String("deb")
        || t == QLatin1String("appimage")) {
        // Every one of these flatly does not exist as tooling on a Windows
        // host, and half of them (deb/dmg) are package formats, not
        // executables at all.
        return QStringLiteral("Not supported on this build - %1 conversion "
                              "needs real Linux/POSIX packaging tooling "
                              "(flatpak-build, dpkg-deb, hdiutil) that does "
                              "not run on this host.").arg(target);
    }
    if (t == QLatin1String("wine")) {
        // Wine does not "convert"; it maps win32 calls. The real answer:
        // whether the file is a PE and whether Wine exists.
        const QVariantMap info = inspect(path);
        if (info["kind"] == QLatin1String("pe-windows"))
            return info["wineBinary"].toString().isEmpty()
                ? QStringLiteral("This is a real PE binary but Wine is not "
                                 "installed - Not supported on this build.")
                : QStringLiteral("This PE does not need converting: it runs "
                                 "under the Wine already installed at %1.")
                    .arg(info["wineBinary"].toString());
        return QStringLiteral("%1 is not a Windows PE; Wine cannot run it - "
                              "Not supported on this build.").arg(path);
    }
    return QStringLiteral("unknown conversion target: %1 (real targets: exe, "
                          "flatpak, dmg, deb, appimage, wine)").arg(target);
}
