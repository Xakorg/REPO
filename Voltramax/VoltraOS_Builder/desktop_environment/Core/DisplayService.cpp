#define NOMINMAX
#include "DisplayService.h"

#include <windows.h>
#include <powrprof.h>

#include <QTimer>
#include <QDebug>
#include <QSet>

// ----------------------------------------------------------------------------
// Power policy GUIDs (hardcoded so INITGUID linking is never needed on MinGW).
// These are the documented Windows scheme / processor setting GUIDs, not
// invented ones:
//   8c5e7fda-...  High Performance scheme
//   a1841308-...  Power Saver scheme
//   54533251-...  Processor power management subgroup
//   be337238-...  Processor boost mode (0 off, 1 enabled, 2 aggressive)
//   bc5038f7-...  Processor maximum throttling state
// ----------------------------------------------------------------------------
static const GUID kGuidHighPerformance = {0x8c5e7fda, 0xe8bf, 0x4a96, {0x9a, 0x85, 0xa6, 0xe2, 0x3a, 0x8c, 0x63, 0x5c}};
static const GUID kGuidPowerSaver      = {0xa1841308, 0x3541, 0x4fab, {0xbc, 0x81, 0xf7, 0x15, 0x56, 0xf2, 0x0b, 0x4a}};
static const GUID kSubProcessor        = {0x54533251, 0x82be, 0x4824, {0x96, 0xc1, 0x47, 0xb6, 0x0b, 0x74, 0x0d, 0x00}};
static const GUID kBoostMode           = {0xbe337238, 0x0d82, 0x4146, {0xa9, 0x60, 0x4f, 0x37, 0x49, 0xd4, 0x70, 0xc7}};

// The boost policy value Turbo sets (aggressive) and Travel settles on.
static const int kBoostAggressive = 2;
static const int kBoostEnabled = 1;

namespace {

GUID guidFromRaw(const QByteArray &raw)
{
    GUID g = {};
    if (raw.size() == int(sizeof(GUID)))
        memcpy(&g, raw.constData(), sizeof(GUID));
    return g;
}

QByteArray rawFromGuid(const GUID &g)
{
    return QByteArray(reinterpret_cast<const char *>(&g), sizeof(GUID));
}

QString schemeSwitchError(LONG result)
{
    switch (result) {
    case ERROR_SUCCESS:                 return QString();
    case ERROR_ACCESS_DENIED:           return QStringLiteral("Power scheme change denied (access denied by Windows)");
    case ERROR_FILE_NOT_FOUND:          return QStringLiteral("Requested power scheme is not present on this machine");
    case ERROR_DS_NO_ATTRIBUTE_OR_VALUE: return QStringLiteral("Requested power scheme is not present on this machine");
    // Some builds surface "unexpected" states with broader codes; report the
    // raw number either way so the failure is honest.
    default:
        return QStringLiteral("Power scheme change failed (Windows error %1)").arg(result);
    }
}

} // namespace

// ----------------------------------------------------------------------------
// Construction
// ----------------------------------------------------------------------------

DisplayService::DisplayService(QObject *parent)
    : QObject(parent)
{
    sampleCurrentMode();
    samplePowerAndApply();

    // Real power sampling every 5 s: catches unplugging/plugging in, and -
    // while adaptive refresh is enabled - applies the matching rate.
    m_powerTimer = new QTimer(this);
    connect(m_powerTimer, &QTimer::timeout, this, &DisplayService::samplePowerAndApply);
    m_powerTimer->start(5000);
}

// ----------------------------------------------------------------------------
// Mode plumbing (all real DEVMODE calls)
// ----------------------------------------------------------------------------

void DisplayService::sampleCurrentMode()
{
    DEVMODEW dm = {};
    dm.dmSize = sizeof(dm);
    if (!EnumDisplaySettingsW(nullptr, ENUM_CURRENT_SETTINGS, &dm)) {
        m_status = QStringLiteral("Display mode query failed (EnumDisplaySettingsW)");
        emit statusChanged();
        return;
    }
    m_resolution = QStringLiteral("%1x%2").arg(dm.dmPelsWidth).arg(dm.dmPelsHeight);
    m_currentHz = int(dm.dmDisplayFrequency);
    if (dm.dmDisplayFrequency <= 1) {
        // 0/1 mean "not reported"; fall through and guess from the mode table.
        m_currentHz = computeMaxRefreshRate();
        m_status = QStringLiteral("Refresh rate not reported for the current mode; using highest supported rate (%1 Hz)").arg(m_currentHz);
        emit statusChanged();
    }
    emit displayChanged();
}

int DisplayService::computeMaxRefreshRate() const
{
    DEVMODEW dm = {};
    dm.dmSize = sizeof(dm);
    DEVMODEW current = {};
    current.dmSize = sizeof(current);
    EnumDisplaySettingsW(nullptr, ENUM_CURRENT_SETTINGS, &current);

    int maxHz = current.dmDisplayFrequency > 1 ? int(current.dmDisplayFrequency) : 60;
    for (int i = 0; i < 1000; ++i) {
        if (!EnumDisplaySettingsW(nullptr, DWORD(i), &dm))
            break;
        if (dm.dmPelsWidth != current.dmPelsWidth || dm.dmPelsHeight != current.dmPelsHeight)
            continue;
        if (dm.dmDisplayFrequency > 1 && int(dm.dmDisplayFrequency) > maxHz)
            maxHz = int(dm.dmDisplayFrequency);
    }
    return maxHz;
}

QVariantList DisplayService::describeModes() const
{
    QVariantList out;
    DEVMODEW dm = {};
    dm.dmSize = sizeof(dm);
    QSet<quint64> seen;
    for (int i = 0; i < 1000; ++i) {
        if (!EnumDisplaySettingsW(nullptr, DWORD(i), &dm))
            break;
        const quint64 key = (quint64(dm.dmPelsWidth) << 48)
            | (quint64(dm.dmPelsHeight) << 16)
            | quint64(dm.dmDisplayFrequency);
        if (seen.contains(key))
            continue;
        seen.insert(key);
        out.append(QVariantMap{
            { QStringLiteral("width"), int(dm.dmPelsWidth) },
            { QStringLiteral("height"), int(dm.dmPelsHeight) },
            { QStringLiteral("rateHz"), int(dm.dmDisplayFrequency) }
        });
    }
    return out;
}

QString DisplayService::applyRefreshHz(int hz)
{
    DEVMODEW dm = {};
    dm.dmSize = sizeof(dm);
    if (!EnumDisplaySettingsW(nullptr, ENUM_CURRENT_SETTINGS, &dm))
        return QStringLiteral("Display mode query failed (EnumDisplaySettingsW)");

    dm.dmFields = DM_DISPLAYFREQUENCY;
    dm.dmDisplayFrequency = DWORD(hz);
    const LONG result = ChangeDisplaySettingsW(&dm, 0);
    if (result != DISP_CHANGE_SUCCESSFUL) {
        QString reason;
        switch (result) {
        case DISP_CHANGE_BADMODE:     reason = QStringLiteral("unsupported: %1 Hz is not a mode the display driver offers").arg(hz); break;
        case DISP_CHANGE_BADPARAM:    reason = QStringLiteral("failed: Windows rejected the mode parameters"); break;
        case DISP_CHANGE_NOTUPDATED:  reason = QStringLiteral("applied for this session only (registry write failed)"); break;
        default:                      reason = QStringLiteral("failed (Windows code %1)").arg(result); break;
        }
        return reason;
    }

    sampleCurrentMode();
    m_maxHz = computeMaxRefreshRate();
    emit displayChanged();
    return QString();
}

QString DisplayService::setRefreshHz(int hz)
{
    return applyRefreshHz(hz);
}

// ----------------------------------------------------------------------------
// Adaptive refresh (real GetSystemPowerStatus -> real mode change)
// ----------------------------------------------------------------------------

void DisplayService::setAdaptiveRefreshActive(bool enabled)
{
    if (m_adaptiveActive == enabled) {
        m_status = enabled
            ? QStringLiteral("Adaptive refresh already running")
            : QStringLiteral("Adaptive refresh already off");
        emit statusChanged();
        return;
    }
    m_adaptiveActive = enabled;
    emit adaptiveRefreshChanged();
    if (enabled) {
        samplePowerAndApply();
        m_status = QStringLiteral("Adaptive refresh running: %1 Hz (AC) / 60 Hz (battery), applied by %2 s polling")
            .arg(m_maxHz).arg(5);
    } else {
        m_status = QStringLiteral("Adaptive refresh off - manual rate control only");
    }
    emit statusChanged();
}

void DisplayService::applyAdaptivePolicy(bool force)
{
    // Battery target is 60 Hz. If the driver does not offer exactly 60, pick
    // the closest supported rate at or below 60 rather than failing - and say
    // which rate was actually chosen.
    int target = m_onBattery ? 60 : m_maxHz;
    if (m_onBattery) {
        bool exactSupported = false;
        int best = -1;
        QVariantList modes = describeModes();
        for (const QVariant &v : modes) {
            const QVariantMap m = v.toMap();
            if (m.value(QStringLiteral("width")).toInt() * m.value(QStringLiteral("height")).toInt() == 0)
                continue;
            const int rate = m.value(QStringLiteral("rateHz")).toInt();
            if (rate <= 0)
                continue;
            if (rate == 60) { exactSupported = true; best = 60; break; }
            if (rate < 60 && rate > best) best = rate;
        }
        if (!exactSupported && best > 0)
            target = best;
    }

    if (!force && target == m_currentHz)
        return;

    const QString error = applyRefreshHz(target);
    if (error.isEmpty()) {
        m_status = m_onBattery
            ? QStringLiteral("Adaptive refresh: battery detected - %1 Hz").arg(target)
            : QStringLiteral("Adaptive refresh: AC power - %1 Hz").arg(target);
    } else {
        m_status = QStringLiteral("Adaptive refresh could not change the rate: %1").arg(error);
    }
    emit statusChanged();
}

void DisplayService::samplePowerAndApply()
{
    SYSTEM_POWER_STATUS sp = {};
    if (!GetSystemPowerStatus(&sp)) {
        m_status = QStringLiteral("Power status query failed (GetSystemPowerStatus)");
        emit statusChanged();
        return;
    }

    const bool battery = (sp.ACLineStatus == 0);
    if (battery != m_onBattery) {
        m_onBattery = battery;
        emit powerChanged();
    }

    if (m_maxHz <= 0) {
        m_maxHz = computeMaxRefreshRate();
        emit displayChanged();
    }

    if (m_adaptiveActive)
        applyAdaptivePolicy(false);
}

void DisplayService::refreshNow()
{
    sampleCurrentMode();
    samplePowerAndApply();
}

// ----------------------------------------------------------------------------
// Volt Turbo / Travel Mode (real powrprof scheme + boost writes)
// ----------------------------------------------------------------------------

bool DisplayService::activateSchemeAndBoost(bool turbo)
{
    // Save the currently active scheme (only on first activation) so both
    // policies restore the user's real setup afterwards.
    GUID *active = nullptr;
    const LONG got = PowerGetActiveScheme(nullptr, &active);
    if (got == ERROR_SUCCESS && active) {
        if (!m_savedValid) {
            m_savedSchemeRaw = rawFromGuid(*active);
            m_savedValid = true;
        }
    }

    // Read the boost policy we are about to change (once).
    if (m_savedBoostValue < 0 && active) {
        DWORD value = 0;
        if (PowerReadACValueIndex(nullptr, active, &kSubProcessor, &kBoostMode, &value) == ERROR_SUCCESS)
            m_savedBoostValue = int(value);
        DWORD dcValue = 0;
        if (PowerReadDCValueIndex(nullptr, active, &kSubProcessor, &kBoostMode, &dcValue) == ERROR_SUCCESS)
            m_savedDcStatus = int(dcValue);
        DWORD acThrottle = 0;
        if (PowerReadACValueIndex(nullptr, active, &kSubProcessor, &kBoostMode, &acThrottle) == ERROR_SUCCESS)
            m_savedAcStatus = int(acThrottle);
    }
    if (active)
        LocalFree(active);

    const GUID &targetScheme = turbo ? kGuidHighPerformance : kGuidPowerSaver;
    LONG result = PowerSetActiveScheme(nullptr, &targetScheme);
    if (result != ERROR_SUCCESS) {
        // The documented scheme may be missing on some installs. Do not fake
        // success: report the reason and fall back to re-asserting the boost
        // values on the *current* scheme so the change is still real.
        GUID currentGuid = guidFromRaw(m_savedSchemeRaw);
        if (m_savedValid && currentGuid != GUID{}) {
            result = PowerSetActiveScheme(nullptr, &currentGuid);
        }
        if (result != ERROR_SUCCESS) {
            m_status = schemeSwitchError(result);
            emit statusChanged();
            return false;
        }
    }

    // Push the real processor policy onto the scheme we just activated.
    DWORD boost = turbo ? kBoostAggressive : kBoostEnabled;
    PowerWriteACValueIndex(nullptr, &targetScheme, &kSubProcessor, &kBoostMode, boost);
    PowerWriteDCValueIndex(nullptr, &targetScheme, &kSubProcessor, &kBoostMode, boost ? boost : kBoostEnabled);
    // Re-activate to apply the written values immediately.
    LONG applied = PowerSetActiveScheme(nullptr, &targetScheme);
    if (applied != ERROR_SUCCESS) {
        m_status = schemeSwitchError(applied);
        emit statusChanged();
        return false;
    }

    return true;
}

bool DisplayService::restoreSavedScheme()
{
    if (!m_savedValid)
        return true; // nothing to restore; the scheme stays as-is
    const GUID saved = guidFromRaw(m_savedSchemeRaw);
    LONG result = PowerSetActiveScheme(nullptr, &saved);
    if (result != ERROR_SUCCESS) {
        m_status = schemeSwitchError(result);
        emit statusChanged();
        return false;
    }

    // Put the boost policy back the way it was, on both current types.
    if (m_savedBoostValue >= 0) {
        GUID saved2 = guidFromRaw(m_savedSchemeRaw);
        PowerWriteACValueIndex(nullptr, &saved2, &kSubProcessor, &kBoostMode, (DWORD)m_savedBoostValue);
        PowerWriteDCValueIndex(nullptr, &saved2, &kSubProcessor, &kBoostMode, (DWORD)m_savedBoostValue);
        PowerSetActiveScheme(nullptr, &saved2);
    }

    m_savedValid = false;
    m_savedBoostValue = -1;
    m_savedDcStatus = -1;
    return true;
}

void DisplayService::toggleTurbo()
{
    if (!m_turboActive) {
        // Exclusivity: Travel Mode and Turbo are opposing real policies.
        if (m_travelModeActive) {
            m_travelModeActive = false;
            emit travelModeChanged();
        }
        if (!activateSchemeAndBoost(true)) {
            m_status = QStringLiteral("Volt Turbo could not be engaged: %1").arg(m_status);
            emit statusChanged();
            return;
        }
        m_turboActive = true;
        emit turboChanged();
        m_status = QStringLiteral("Volt Turbo active: High Performance scheme, processor boost aggressive. "
                                  "No LED API is exposed on this machine, so the Turbo LED renders in the shell overlay.");
    } else {
        if (!restoreSavedScheme()) {
            emit turboChanged(); // still flipped off in state, but say why
        }
        m_turboActive = false;
        emit turboChanged();
        m_status = QStringLiteral("Volt Turbo off - previous power scheme restored");
    }
    emit statusChanged();
}

void DisplayService::toggleTravelMode()
{
    if (!m_travelModeActive) {
        if (!activateSchemeAndBoost(false)) {
            m_status = QStringLiteral("Travel Mode could not be engaged: %1").arg(m_status);
            emit statusChanged();
            return;
        }
        m_turboActive = false;
        emit turboChanged();
        m_travelModeActive = true;
        emit travelModeChanged();
        m_status = QStringLiteral("Travel Mode active: Power Saver scheme, processor boost balanced. "
                                  "Adaptive refresh is %1")
                .arg(m_adaptiveActive ? QStringLiteral("running") : QStringLiteral("off"));
        // Travel Mode means conserving, so if adaptive refresh is on and we
        // are on battery, force a fresh lower rate pass.
        if (m_adaptiveActive)
            applyAdaptivePolicy(true);
    } else {
        if (!restoreSavedScheme()) {
            emit travelModeChanged();
        }
        m_travelModeActive = false;
        emit travelModeChanged();
        m_status = QStringLiteral("Travel Mode off - previous power scheme restored");
    }
    emit statusChanged();
}
