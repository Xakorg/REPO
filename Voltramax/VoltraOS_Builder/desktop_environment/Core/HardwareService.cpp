#include "HardwareService.h"

#include <QDebug>
#include <QGuiApplication>
#include <QProcess>
#include <QRegularExpression>
#include <QScreen>
#include <QDateTime>

#ifdef Q_OS_WIN
#  include <windows.h>
#endif

// ----------------------------------------------------------------------------
// VoltraOS Desktop - Hardware Service implementation.
// See HardwareService.h for the source-of-truth table of which OS call backs
// each value. Everything here is a read; nothing is synthesised.
// ----------------------------------------------------------------------------

HardwareService::HardwareService(QObject *parent)
    : QObject(parent)
{
    // CPU percentages need two samples; prime now so the daemon's first
    // poll (2 s out) already reports a real busy-time delta.
    primeCpuCounters();
    readStorage();
    readWifiSsid();
    qInfo() << "[VDS-HW] Hardware service up | storage"
            << m_storageUsedGB << "/" << m_storageTotalGB << "GB"
            << "| wifi:" << (m_wifiSsid.isEmpty() ? "<none>" : m_wifiSsid);
}

// ============================================================================
// CPU - GetSystemTimes() deltas
// ============================================================================

bool HardwareService::readCpuTimes(quint64 &idleTicks, quint64 &totalTicks) const
{
#ifdef Q_OS_WIN
    FILETIME idleFt, kernelFt, userFt;
    if (!GetSystemTimes(&idleFt, &kernelFt, &userFt))
        return false;

    auto toU64 = [](const FILETIME &ft) -> quint64 {
        return (quint64(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
    };
    quint64 idle = toU64(idleFt);
    quint64 kernel = toU64(kernelFt);   // kernel time INCLUDES idle time
    quint64 user = toU64(userFt);
    idleTicks = idle;
    totalTicks = kernel + user;
    return true;
#else
    Q_UNUSED(idleTicks);
    Q_UNUSED(totalTicks);
    return false;
#endif
}

void HardwareService::primeCpuCounters()
{
    m_cpuPrimed = readCpuTimes(m_prevIdle, m_prevTotal);
}

void HardwareService::readStorage()
{
#ifdef Q_OS_WIN
    // Measure the drive Windows itself lives on - the one users think of
    // when the UI says "storage".
    wchar_t systemDir[MAX_PATH] = {0};
    GetWindowsDirectoryW(systemDir, MAX_PATH);
    QString root = QString::fromWCharArray(systemDir).left(3);   // "C:/"

    ULARGE_INTEGER totalBytes{}, freeBytes{};
    if (GetDiskFreeSpaceExW(reinterpret_cast<LPCWSTR>(root.utf16()),
                            nullptr, &totalBytes, &freeBytes)) {
        const double gb = 1024.0 * 1024.0 * 1024.0;
        m_storageTotalGB = totalBytes.QuadPart / gb;
        m_storageUsedGB = (totalBytes.QuadPart - freeBytes.QuadPart) / gb;
    }
#else
    // The desktop host is Windows-only today; keep the members at 0 rather
    // than inventing a capacity if this ever compiles elsewhere.
    m_storageTotalGB = 0.0;
    m_storageUsedGB = 0.0;
#endif
}

// ============================================================================
// Wi-Fi - real netsh output
// ============================================================================

void HardwareService::readWifiSsid()
{
    m_wifiSsidReadAt = QDateTime::currentMSecsSinceEpoch();

    QProcess proc;
    proc.start(QStringLiteral("netsh"),
               {QStringLiteral("wlan"), QStringLiteral("show"),
                QStringLiteral("interfaces")});
    if (!proc.waitForFinished(3000) || proc.exitStatus() != QProcess::NormalExit) {
        m_wifiSsid.clear();
        return;
    }

    // Match the "SSID" line only - "BSSID" holds a MAC and must be skipped.
    static const QRegularExpression ssidLine(
        QStringLiteral("^\\s*SSID\\s+[^:]*:\\s*(.*)$"),
        QRegularExpression::MultilineOption);
    const QRegularExpressionMatch m = ssidLine.match(QString::fromLocal8Bit(proc.readAllStandardOutput()));
    if (m.hasMatch()) {
        m_wifiSsid = m.captured(1).trimmed();
        // netsh prints "SSID <n> :" with an empty value for the not-connected
        // placeholder; treat blank as no network.
        if (m_wifiSsid.isEmpty())
            m_wifiSsid.clear();
    } else {
        m_wifiSsid.clear();
    }
}

QStringList HardwareService::scanWifiNetworks()
{
    QProcess proc;
    proc.start(QStringLiteral("netsh"),
               {QStringLiteral("wlan"), QStringLiteral("show"),
                QStringLiteral("networks"), QStringLiteral("mode=bssid")});
    if (!proc.waitForFinished(5000) || proc.exitStatus() != QProcess::NormalExit) {
        qWarning() << "[VDS-HW] Wi-Fi scan failed (no WLAN interface or service)";
        return {};
    }

    const QString out = QString::fromLocal8Bit(proc.readAllStandardOutput());
    if (out.contains(QStringLiteral("There is no wireless interface"),
                     Qt::CaseInsensitive) ||
        out.contains(QStringLiteral("not found"), Qt::CaseInsensitive)) {
        qInfo() << "[VDS-HW] Wi-Fi scan: no wireless interface on this machine";
        return {};
    }

    QStringList networks;
    QString pendingSsid;
    const QStringList lines = out.split(QLatin1Char('\n'));
    for (const QString &raw : lines) {
        const QString line = raw.trimmed();
        if (line.startsWith(QStringLiteral("SSID"), Qt::CaseInsensitive) &&
            !line.startsWith(QStringLiteral("BSSID"), Qt::CaseInsensitive)) {
            const int colon = line.indexOf(QLatin1Char(':'));
            if (colon >= 0) {
                pendingSsid = line.mid(colon + 1).trimmed();
                if (!pendingSsid.isEmpty())
                    networks << pendingSsid;   // name now, signal appended below
            }
        } else if (line.startsWith(QStringLiteral("Signal"), Qt::CaseInsensitive) &&
                   !networks.isEmpty()) {
            const int colon = line.indexOf(QLatin1Char(':'));
            const QString signal = colon >= 0 ? line.mid(colon + 1).trimmed() : QString();
            if (!signal.isEmpty()) {
                // Attach the signal reading to the SSID we just collected.
                QString &last = networks.last();
                if (!last.contains(QLatin1Char('(')))
                    last += QStringLiteral(" (") + signal + QLatin1Char(')');
            }
        }
    }

    networks.removeDuplicates();
    qInfo() << "[VDS-HW] Wi-Fi scan found" << networks.size() << "network(s)";
    return networks;
}

// ============================================================================
// Sample - the one call the daemon's stats timer makes
// ============================================================================

QVariantMap HardwareService::sample()
{
    QVariantMap map;

    // ---- CPU: busy time between this reading and the previous one ----------
    quint64 idle = 0, total = 0;
    if (readCpuTimes(idle, total)) {
        if (m_cpuPrimed && total > m_prevTotal) {
            const quint64 dTotal = total - m_prevTotal;
            const quint64 dIdle = idle - m_prevIdle;
            const double busy = 100.0 * (1.0 - (double(dIdle) / double(dTotal)));
            m_cpuUsage = qBound(0.0, busy, 100.0);
        }
        m_prevIdle = idle;
        m_prevTotal = total;
        m_cpuPrimed = true;
    }
    map.insert(QStringLiteral("cpuUsage"), m_cpuUsage);

    // ---- Memory ------------------------------------------------------------
#ifdef Q_OS_WIN
    MEMORYSTATUSEX mem{};
    mem.dwLength = sizeof(mem);
    if (GlobalMemoryStatusEx(&mem)) {
        m_ramUsage = double(100 - mem.dwMemoryLoad);
        if (m_ramUsage < 0.0)
            m_ramUsage = 0.0;
        if (m_ramUsage > 100.0)
            m_ramUsage = 100.0;
    }
#endif
    map.insert(QStringLiteral("ramUsage"), m_ramUsage);

    // ---- Storage (cheap enough to re-read every sample) --------------------
    readStorage();
    map.insert(QStringLiteral("storageUsed"), m_storageUsedGB);
    map.insert(QStringLiteral("storageTotal"), m_storageTotalGB);

    // ---- Uptime ------------------------------------------------------------
    map.insert(QStringLiteral("uptimeSeconds"), qint64(uptimeSeconds()));

    emit sampleChanged();
    return map;
}

QVariantMap HardwareService::displayInfo() const
{
    QVariantMap info;
    QScreen *screen = QGuiApplication::primaryScreen();
    if (!screen) {
        qWarning() << "[VDS-HW] No primary screen available";
        return info;
    }
    const QSize px = screen->size();
    info.insert(QStringLiteral("width"), px.width());
    info.insert(QStringLiteral("height"), px.height());
    info.insert(QStringLiteral("refreshRate"), screen->refreshRate());
    info.insert(QStringLiteral("name"), screen->name());
    info.insert(QStringLiteral("logicalDpi"), screen->logicalDotsPerInch());
    return info;
}

quint64 HardwareService::uptimeSeconds() const
{
#ifdef Q_OS_WIN
    return GetTickCount64() / 1000ULL;
#else
    return 0;
#endif
}
