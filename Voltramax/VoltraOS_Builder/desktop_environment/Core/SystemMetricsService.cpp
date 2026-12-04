// Windows API first, with the NTDDI floor that unlocks the IfTable2 structs,
// then Qt headers - Qt's own headers may pull windows.h with an older floor.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#ifndef NTDDI_VERSION
#define NTDDI_VERSION 0x06010000
#endif
#include <winsock2.h>
#include <ws2ipdef.h>   // defines _WS2IPDEF_ so netioapi.h exposes MIB_IF_ROW2/TABLE2
#include <windows.h>
#include <iphlpapi.h>
#include <netioapi.h>

#include "SystemMetricsService.h"

#include <QDateTime>
#include <QDebug>

#if defined(min)
#undef min
#endif
#include <algorithm>

// ----------------------------------------------------------------------------
// Construction: real 1-second network tick, 2-second battery tick.
// ----------------------------------------------------------------------------
SystemMetricsService::SystemMetricsService(QObject *parent)
    : QObject(parent)
{
    m_drainClock.start();

    connect(&m_networkTimer, &QTimer::timeout, this, &SystemMetricsService::pollNetwork);
    m_networkTimer.start(1000);

    connect(&m_batteryTimer, &QTimer::timeout, this, &SystemMetricsService::pollBattery);
    m_batteryTimer.start(2000);

    // Prime the octet baseline so the first delta is a real 1-second window.
    pollNetwork();
}

SystemMetricsService::~SystemMetricsService()
{
    if (m_networkTimer.isActive()) m_networkTimer.stop();
    if (m_batteryTimer.isActive()) m_batteryTimer.stop();
}

void SystemMetricsService::refresh()
{
    pollNetwork();
    pollBattery();
}

// ----------------------------------------------------------------------------
// Network: sum real octets across physical (non-loopback, non-tunnel) NICS
// ----------------------------------------------------------------------------
quint64 SystemMetricsService::sampleOctets(bool receive, quint64 *before) const
{
    PMIB_IF_TABLE2 table = nullptr;
    quint64 total = 0;

    if (GetIfTable2(&table) == NO_ERROR && table && table->NumEntries > 0) {
        for (ULONG i = 0; i < table->NumEntries; ++i) {
            const MIB_IF_ROW2 &row = table->Table[i];

            if (row.Type == IF_TYPE_SOFTWARE_LOOPBACK
                || row.Type == IF_TYPE_TUNNEL
                || row.Type == IF_TYPE_OTHER)
                continue;

            const bool isUp = (row.OperStatus == IfOperStatusUp);
            if (!isUp && row.InOctets == 0 && row.OutOctets == 0)
                continue;

            total += receive ? static_cast<quint64>(row.InOctets)
                             : static_cast<quint64>(row.OutOctets);
        }
        FreeMibTable(table);
    } else if (before) {
        *before = 0;
    }

    if (before)
        *before = total;
    return total;
}

void SystemMetricsService::pollNetwork()
{
    const quint64 nowRx = sampleOctets(true, nullptr);
    const quint64 nowTx = sampleOctets(false, nullptr);

    if (m_prevRx != 0 || m_prevTx != 0) {
        const quint64 dRx = (nowRx > m_prevRx) ? nowRx - m_prevRx : 0;
        const quint64 dTx = (nowTx > m_prevTx) ? nowTx - m_prevTx : 0;

        // EMA keeps the chart honest while steadying jitter.
        const double alpha = 0.4;
        m_downloadBps = m_downloadBps * (1.0 - alpha) + static_cast<double>(dRx) * alpha;
        m_uploadBps   = m_uploadBps   * (1.0 - alpha) + static_cast<double>(dTx) * alpha;
        emit metricsUpdated();
    }

    m_prevRx = nowRx;
    m_prevTx = nowTx;
}

// ----------------------------------------------------------------------------
// Battery: GetSystemPowerStatus + self-measured drain rate
// ----------------------------------------------------------------------------
void SystemMetricsService::pollBattery()
{
    SYSTEM_POWER_STATUS sps;
    if (!GetSystemPowerStatus(&sps)) {
        m_batteryPresent = false;
        m_batteryPercent = -1;
        m_runtimeMinutes = -1;
        emit batteryUpdated();
        return;
    }

    m_batteryPresent = !(sps.BatteryFlag & 16);
    m_onBattery = (sps.ACLineStatus == 0) && m_batteryPresent;
    m_charging = m_batteryPresent && (sps.BatteryFlag & 8);

    if (sps.BatteryLifePercent != 255 && m_batteryPresent)
        m_batteryPercent = static_cast<int>(sps.BatteryLifePercent);
    else
        m_batteryPercent = -1;

    // Runtime prediction.
    if (!m_onBattery || m_charging || m_batteryPercent < 0) {
        m_runtimeMinutes = -1;   // nothing to predict while plugged in
    } else {
        bool cameFromOs = false;
        // Windows' own estimate, when it publishes one (0xFFFFFFFF = unknown).
        if (sps.BatteryLifeTime != 0xFFFFFFFFu && sps.BatteryLifeTime > 0) {
            m_runtimeMinutes = static_cast<int>(sps.BatteryLifeTime / 60);
            cameFromOs = true;
        }
        if (!cameFromOs) {
            m_drainHistory.append(qMakePair(m_batteryPercent, m_drainClock.elapsed()));
            while (m_drainHistory.size() > 400)      // ~13 minutes @2s
                m_drainHistory.removeFirst();

            // Minimum span before the slope means anything.
            const qint64 spanMs = m_drainHistory.last().second - m_drainHistory.first().second;
            if (spanMs >= 120000 && m_drainHistory.size() >= 2) {
                const int pctDrop = m_drainHistory.first().first - m_drainHistory.last().first;
                if (pctDrop > 0) {
                    const double pctPerHour =
                        static_cast<double>(pctDrop) / (static_cast<double>(spanMs) / 3600000.0);
                    if (pctPerHour > 0.0)
                        m_runtimeMinutes = qRound(static_cast<double>(m_batteryPercent) / pctPerHour * 60.0);
                }
            } else {
                m_runtimeMinutes = -1;   // still collecting: honest unknown
            }
        }
    }

    emit batteryUpdated();
}
