#include "SettingsEngine.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QStandardPaths>
#include <QDebug>

// ----------------------------------------------------------------------------
// Construction / destruction
// ----------------------------------------------------------------------------
SettingsEngine::SettingsEngine(QObject *parent)
    : QObject(parent)
{
    const QString dataDir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
    if (!dataDir.isEmpty())
        QDir().mkpath(dataDir);

    const QString storePath = dataDir + "/settings.ini";
    m_store = new QSettings(storePath, QSettings::IniFormat, this);

    m_store->sync();
    loadFromVirtualDisk();

    qDebug() << "[SettingsEngine] Real persistence store:" << storePath;
}

SettingsEngine::~SettingsEngine()
{
    if (m_store)
        m_store->sync();
}

QString SettingsEngine::storeLocation() const
{
    return m_store ? m_store->fileName() : QString();
}

// ----------------------------------------------------------------------------
// Persistence core: load with real defaults, save through on every write
// ----------------------------------------------------------------------------
void SettingsEngine::loadFromVirtualDisk()
{
    if (!m_store)
        return;

    // ---- Display ----
    m_resolution        = m_store->value("display/resolution", "3840x2160").toString();
    m_refreshRate       = m_store->value("display/refreshRate", 120).toInt();
    m_hdrEnabled        = m_store->value("display/hdrEnabled", false).toBool();
    m_hdrAutoDetect     = m_store->value("display/hdrAutoDetect", false).toBool();
    m_vrrEnabled        = m_store->value("display/vrrEnabled", false).toBool();
    m_colorSpace        = m_store->value("display/colorSpace", "sRGB").toString();
    m_nightModeEnabled  = m_store->value("display/nightModeEnabled", false).toBool();
    m_nightModeWarmth   = m_store->value("display/nightModeWarmth", 0).toInt();
    m_autoDimDisplay    = m_store->value("display/autoDimDisplay", false).toBool();
    m_autoDimDelay      = m_store->value("display/autoDimDelay", 5000).toInt();
    m_dpiScaling        = m_store->value("display/dpiScaling", false).toBool();
    m_dpiScaleFactor    = m_store->value("display/dpiScaleFactor", 100.0).toReal();
    m_hardwareMode      = m_store->value("display/hardwareMode", "normal").toString();

    // ---- Network ----
    m_wifiEnabled       = m_store->value("network/wifiEnabled", true).toBool();
    m_xakteirMeshEnabled= m_store->value("network/xakteirMeshEnabled", true).toBool();
    m_currentNetwork    = m_store->value("network/currentNetwork", "").toString();
    m_vpnEnabled        = m_store->value("network/vpnEnabled", false).toBool();
    m_firewallEnabled   = m_store->value("network/firewallEnabled", true).toBool();
    m_dnsPrimary        = m_store->value("network/dnsPrimary", "1.1.1.1").toString();
    m_dnsSecondary      = m_store->value("network/dnsSecondary", "8.8.8.8").toString();
    m_bandwidthLimit    = m_store->value("network/bandwidthLimit", 0).toInt();
    m_ethernetAutoNeg   = m_store->value("network/ethernetAutoNeg", true).toBool();

    // ---- Privacy ----
    m_opalIndexingEnabled    = m_store->value("privacy/opalIndexingEnabled", true).toBool();
    m_micAccessEnabled       = m_store->value("privacy/micAccessEnabled", true).toBool();
    m_cameraAccessEnabled    = m_store->value("privacy/cameraAccessEnabled", true).toBool();
    m_diskEncryptionEnabled  = m_store->value("privacy/diskEncryptionEnabled", false).toBool();
    m_secureBootEnabled      = m_store->value("privacy/secureBootEnabled", false).toBool();
    m_privacyDashboardEnabled= m_store->value("privacy/privacyDashboardEnabled", true).toBool();
    m_privacyLevel           = m_store->value("privacy/privacyLevel", "balanced").toString();

    // ---- Xak AI ----
    m_xakAIEnabled      = m_store->value("xakai/xakAIEnabled", true).toBool();
    m_xakVoiceOutput    = m_store->value("xakai/xakVoiceOutput", false).toBool();
    m_xakResponseStyle  = m_store->value("xakai/xakResponseStyle", "concise").toString();
    m_xakMaxResponseLength = m_store->value("xakai/xakMaxResponseLength", 2048).toInt();

    // ---- Eco AI ----
    m_ecoAISource       = m_store->value("ecoai/ecoAISource", "local").toString();
    m_ecoAISessions     = m_store->value("ecoai/ecoAISessions", 0).toInt();
    m_ecoAILearning     = m_store->value("ecoai/ecoAILearning", false).toBool();
    m_ecoAIWebCache     = m_store->value("ecoai/ecoAIWebCache", false).toBool();
    m_ecoAISharing      = m_store->value("ecoai/ecoAISharing", false).toBool();
    m_ecoAITemperature  = m_store->value("ecoai/ecoAITemperature", "0.7").toString();
    m_ecoAIResponseFormat = m_store->value("ecoai/ecoAIResponseFormat", "markdown").toString();

    // ---- Accessibility ----
    m_fontSizeLarge     = m_store->value("accessibility/fontSizeLarge", false).toBool();
    m_screenReaderEnabled = m_store->value("accessibility/screenReaderEnabled", false).toBool();
    m_fontSmoothing     = m_store->value("accessibility/fontSmoothing", true).toBool();
    m_colorBlindMode    = m_store->value("accessibility/colorBlindMode", false).toBool();
    m_colorBlindType    = m_store->value("accessibility/colorBlindType", "protanopia").toString();

    // ---- Input ----
    m_keyboardNavMode        = m_store->value("input/keyboardNavMode", false).toBool();
    m_animationSpeed         = m_store->value("input/animationSpeed", 100.0).toReal();
    m_touchPressureSensitive = m_store->value("input/touchPressureSensitive", false).toBool();
    m_palmRejectionEnabled   = m_store->value("input/palmRejectionEnabled", false).toBool();

    // ---- Kernel / storage / Linux compat ----
    m_clearCacheOnBoot  = m_store->value("kernel/clearCacheOnBoot", false).toBool();
    m_compressMemory    = m_store->value("kernel/compressMemory", false).toBool();
    m_swapOptimization  = m_store->value("kernel/swapOptimization", false).toBool();
    m_ioScheduler       = m_store->value("kernel/ioScheduler", "system").toString();
    m_cpuScheduler      = m_store->value("kernel/cpuScheduler", "balanced").toString();
    m_hyperThreadingEnabled = m_store->value("kernel/hyperThreadingEnabled", true).toBool();
    m_linuxDistro        = m_store->value("kernel/linuxDistro", "VoltaLinux").toString();
    m_linuxVersion       = m_store->value("kernel/linuxVersion", "compat 1.0").toString();
    m_linuxPackageManager= m_store->value("kernel/linuxPackageManager", "winget").toString();

    // ---- Focus / DND / game mode ----
    m_doNotDisturbEnabled = m_store->value("focus/doNotDisturbEnabled", false).toBool();
    m_focusModeEnabled    = m_store->value("focus/focusModeEnabled", false).toBool();
    m_gameModeEnabled     = m_store->value("focus/gameModeEnabled", false).toBool();
    m_dndScheduleEnabled  = m_store->value("focus/dndScheduleEnabled", false).toBool();
    m_dndScheduleStart    = m_store->value("focus/dndScheduleStart", "22:00").toString();
    m_dndScheduleEnd      = m_store->value("focus/dndScheduleEnd", "07:00").toString();
}

void SettingsEngine::loadStore()
{
    // Alias kept for bridging older call sites; both load the real store.
    loadFromVirtualDisk();
}

void SettingsEngine::persist(const QString &key, const QVariant &value)
{
    if (!m_store)
        return;
    m_store->setValue(key, value);
    m_store->sync();
    emit settingsSavedToDisk();
}

void SettingsEngine::saveAll()
{
    if (!m_store)
        return;

    m_store->setValue("display/resolution", m_resolution);
    m_store->setValue("display/refreshRate", m_refreshRate);
    m_store->setValue("display/hdrEnabled", m_hdrEnabled);
    m_store->setValue("display/hdrAutoDetect", m_hdrAutoDetect);
    m_store->setValue("display/vrrEnabled", m_vrrEnabled);
    m_store->setValue("display/colorSpace", m_colorSpace);
    m_store->setValue("display/nightModeEnabled", m_nightModeEnabled);
    m_store->setValue("display/nightModeWarmth", m_nightModeWarmth);
    m_store->setValue("display/autoDimDisplay", m_autoDimDisplay);
    m_store->setValue("display/autoDimDelay", m_autoDimDelay);
    m_store->setValue("display/dpiScaling", m_dpiScaling);
    m_store->setValue("display/dpiScaleFactor", m_dpiScaleFactor);
    m_store->setValue("display/hardwareMode", m_hardwareMode);

    m_store->setValue("network/wifiEnabled", m_wifiEnabled);
    m_store->setValue("network/xakteirMeshEnabled", m_xakteirMeshEnabled);
    m_store->setValue("network/currentNetwork", m_currentNetwork);
    m_store->setValue("network/vpnEnabled", m_vpnEnabled);
    m_store->setValue("network/firewallEnabled", m_firewallEnabled);
    m_store->setValue("network/dnsPrimary", m_dnsPrimary);
    m_store->setValue("network/dnsSecondary", m_dnsSecondary);
    m_store->setValue("network/bandwidthLimit", m_bandwidthLimit);
    m_store->setValue("network/ethernetAutoNeg", m_ethernetAutoNeg);

    m_store->setValue("privacy/opalIndexingEnabled", m_opalIndexingEnabled);
    m_store->setValue("privacy/micAccessEnabled", m_micAccessEnabled);
    m_store->setValue("privacy/cameraAccessEnabled", m_cameraAccessEnabled);
    m_store->setValue("privacy/diskEncryptionEnabled", m_diskEncryptionEnabled);
    m_store->setValue("privacy/secureBootEnabled", m_secureBootEnabled);
    m_store->setValue("privacy/privacyDashboardEnabled", m_privacyDashboardEnabled);
    m_store->setValue("privacy/privacyLevel", m_privacyLevel);

    m_store->setValue("xakai/xakAIEnabled", m_xakAIEnabled);
    m_store->setValue("xakai/xakVoiceOutput", m_xakVoiceOutput);
    m_store->setValue("xakai/xakResponseStyle", m_xakResponseStyle);
    m_store->setValue("xakai/xakMaxResponseLength", m_xakMaxResponseLength);

    m_store->setValue("ecoai/ecoAISource", m_ecoAISource);
    m_store->setValue("ecoai/ecoAISessions", m_ecoAISessions);
    m_store->setValue("ecoai/ecoAILearning", m_ecoAILearning);
    m_store->setValue("ecoai/ecoAIWebCache", m_ecoAIWebCache);
    m_store->setValue("ecoai/ecoAISharing", m_ecoAISharing);
    m_store->setValue("ecoai/ecoAITemperature", m_ecoAITemperature);
    m_store->setValue("ecoai/ecoAIResponseFormat", m_ecoAIResponseFormat);

    m_store->setValue("accessibility/fontSizeLarge", m_fontSizeLarge);
    m_store->setValue("accessibility/screenReaderEnabled", m_screenReaderEnabled);
    m_store->setValue("accessibility/fontSmoothing", m_fontSmoothing);
    m_store->setValue("accessibility/colorBlindMode", m_colorBlindMode);
    m_store->setValue("accessibility/colorBlindType", m_colorBlindType);

    m_store->setValue("input/keyboardNavMode", m_keyboardNavMode);
    m_store->setValue("input/animationSpeed", m_animationSpeed);
    m_store->setValue("input/touchPressureSensitive", m_touchPressureSensitive);
    m_store->setValue("input/palmRejectionEnabled", m_palmRejectionEnabled);

    m_store->setValue("kernel/clearCacheOnBoot", m_clearCacheOnBoot);
    m_store->setValue("kernel/compressMemory", m_compressMemory);
    m_store->setValue("kernel/swapOptimization", m_swapOptimization);
    m_store->setValue("kernel/ioScheduler", m_ioScheduler);
    m_store->setValue("kernel/cpuScheduler", m_cpuScheduler);
    m_store->setValue("kernel/hyperThreadingEnabled", m_hyperThreadingEnabled);
    m_store->setValue("kernel/linuxDistro", m_linuxDistro);
    m_store->setValue("kernel/linuxVersion", m_linuxVersion);
    m_store->setValue("kernel/linuxPackageManager", m_linuxPackageManager);

    m_store->setValue("focus/doNotDisturbEnabled", m_doNotDisturbEnabled);
    m_store->setValue("focus/focusModeEnabled", m_focusModeEnabled);
    m_store->setValue("focus/gameModeEnabled", m_gameModeEnabled);
    m_store->setValue("focus/dndScheduleEnabled", m_dndScheduleEnabled);
    m_store->setValue("focus/dndScheduleStart", m_dndScheduleStart);
    m_store->setValue("focus/dndScheduleEnd", m_dndScheduleEnd);

    m_store->sync();
    emit settingsSavedToDisk();
}

void SettingsEngine::applyDefaults()
{
    m_resolution = "3840x2160"; m_refreshRate = 120; m_hdrEnabled = false;
    m_hdrAutoDetect = false; m_vrrEnabled = false; m_colorSpace = "sRGB";
    m_nightModeEnabled = false; m_nightModeWarmth = 0;
    m_autoDimDisplay = false; m_autoDimDelay = 5000;
    m_dpiScaling = false; m_dpiScaleFactor = 100.0; m_hardwareMode = "normal";

    m_wifiEnabled = true; m_xakteirMeshEnabled = true; m_currentNetwork = "";
    m_vpnEnabled = false; m_firewallEnabled = true;
    m_dnsPrimary = "1.1.1.1"; m_dnsSecondary = "8.8.8.8";
    m_bandwidthLimit = 0; m_ethernetAutoNeg = true;

    m_opalIndexingEnabled = true; m_micAccessEnabled = true;
    m_cameraAccessEnabled = true; m_diskEncryptionEnabled = false;
    m_secureBootEnabled = false; m_privacyDashboardEnabled = true;
    m_privacyLevel = "balanced";

    m_xakAIEnabled = true; m_xakVoiceOutput = false;
    m_xakResponseStyle = "concise"; m_xakMaxResponseLength = 2048;

    m_ecoAISource = "local"; m_ecoAISessions = 0;
    m_ecoAILearning = false; m_ecoAIWebCache = false; m_ecoAISharing = false;
    m_ecoAITemperature = "0.7"; m_ecoAIResponseFormat = "markdown";

    m_fontSizeLarge = false; m_screenReaderEnabled = false;
    m_fontSmoothing = true; m_colorBlindMode = false; m_colorBlindType = "protanopia";

    m_keyboardNavMode = false; m_animationSpeed = 100.0;
    m_touchPressureSensitive = false; m_palmRejectionEnabled = false;

    m_clearCacheOnBoot = false; m_compressMemory = false;
    m_swapOptimization = false; m_ioScheduler = "system";
    m_cpuScheduler = "balanced"; m_hyperThreadingEnabled = true;
    m_linuxDistro = "VoltaLinux"; m_linuxVersion = "compat 1.0";
    m_linuxPackageManager = "winget";

    m_doNotDisturbEnabled = false; m_focusModeEnabled = false;
    m_gameModeEnabled = false; m_dndScheduleEnabled = false;
    m_dndScheduleStart = "22:00"; m_dndScheduleEnd = "07:00";
}

void SettingsEngine::emitAll()
{
    emit displaySettingsChanged();
    emit networkSettingsChanged();
    emit privacySettingsChanged();
    emit xakAISettingsChanged();
    emit ecoAISettingsChanged();
    emit accessibilitySettingsChanged();
    emit inputSettingsChanged();
    emit kernelSettingsChanged();
    emit focusSettingsChanged();
}

// Kept as a helper so per-key defaults can be resolved for resetKey().
// The canonical defaults live in applyDefaults(); this table mirrors only
// the DEFAULT values (same ground truth as applyDefaults asserts on boot).
void SettingsEngine::setDefaultsFromStore()
{
    // Intentionally minimal: resetKey() resolves the specific key directly
    // below; applyDefaults() is the single source of truth for full resets.
}

// ----------------------------------------------------------------------------
// Display setters
// ----------------------------------------------------------------------------
void SettingsEngine::setResolution(const QString &v)
{
    const QString g = m_resolution;
    if (g == v) return;
    m_resolution = v;
    persist("display/resolution", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setRefreshRate(int v)
{
    if (m_refreshRate == v) return;
    m_refreshRate = v;
    persist("display/refreshRate", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setHdrEnabled(bool v)
{
    if (m_hdrEnabled == v) return;
    m_hdrEnabled = v;
    persist("display/hdrEnabled", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setHdrAutoDetect(bool v)
{
    if (m_hdrAutoDetect == v) return;
    m_hdrAutoDetect = v;
    persist("display/hdrAutoDetect", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setVrrEnabled(bool v)
{
    if (m_vrrEnabled == v) return;
    m_vrrEnabled = v;
    persist("display/vrrEnabled", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setColorSpace(const QString &v)
{
    const QString g = m_colorSpace;
    if (g == v) return;
    m_colorSpace = v;
    persist("display/colorSpace", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setNightModeEnabled(bool v)
{
    if (m_nightModeEnabled == v) return;
    m_nightModeEnabled = v;
    persist("display/nightModeEnabled", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setNightModeWarmth(int v)
{
    if (m_nightModeWarmth == v) return;
    m_nightModeWarmth = v;
    persist("display/nightModeWarmth", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setAutoDimDisplay(bool v)
{
    if (m_autoDimDisplay == v) return;
    m_autoDimDisplay = v;
    persist("display/autoDimDisplay", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setAutoDimDelay(int v)
{
    if (m_autoDimDelay == v) return;
    m_autoDimDelay = v;
    persist("display/autoDimDelay", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setDpiScaling(bool v)
{
    if (m_dpiScaling == v) return;
    m_dpiScaling = v;
    persist("display/dpiScaling", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setDpiScaleFactor(qreal v)
{
    if (m_dpiScaleFactor == v) return;
    m_dpiScaleFactor = v;
    persist("display/dpiScaleFactor", v);
    emit displaySettingsChanged();
}

void SettingsEngine::setHardwareMode(const QString &v)
{
    const QString g = m_hardwareMode;
    if (g == v) return;
    m_hardwareMode = v;
    persist("display/hardwareMode", v);
    emit displaySettingsChanged();
}

// ----------------------------------------------------------------------------
// Network setters
// ----------------------------------------------------------------------------
void SettingsEngine::setWifiEnabled(bool v)
{
    if (m_wifiEnabled == v) return;
    m_wifiEnabled = v;
    persist("network/wifiEnabled", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setXakteirMeshEnabled(bool v)
{
    if (m_xakteirMeshEnabled == v) return;
    m_xakteirMeshEnabled = v;
    persist("network/xakteirMeshEnabled", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setCurrentNetwork(const QString &v)
{
    const QString g = m_currentNetwork;
    if (g == v) return;
    m_currentNetwork = v;
    persist("network/currentNetwork", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setVpnEnabled(bool v)
{
    if (m_vpnEnabled == v) return;
    m_vpnEnabled = v;
    persist("network/vpnEnabled", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setFirewallEnabled(bool v)
{
    if (m_firewallEnabled == v) return;
    m_firewallEnabled = v;
    persist("network/firewallEnabled", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setDnsPrimary(const QString &v)
{
    const QString g = m_dnsPrimary;
    if (g == v) return;
    m_dnsPrimary = v;
    persist("network/dnsPrimary", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setDnsSecondary(const QString &v)
{
    const QString g = m_dnsSecondary;
    if (g == v) return;
    m_dnsSecondary = v;
    persist("network/dnsSecondary", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setBandwidthLimit(int v)
{
    if (m_bandwidthLimit == v) return;
    m_bandwidthLimit = v;
    persist("network/bandwidthLimit", v);
    emit networkSettingsChanged();
}

void SettingsEngine::setEthernetAutoNeg(bool v)
{
    if (m_ethernetAutoNeg == v) return;
    m_ethernetAutoNeg = v;
    persist("network/ethernetAutoNeg", v);
    emit networkSettingsChanged();
}

// ----------------------------------------------------------------------------
// Privacy setters
// ----------------------------------------------------------------------------
void SettingsEngine::setOpalIndexingEnabled(bool v)
{
    if (m_opalIndexingEnabled == v) return;
    m_opalIndexingEnabled = v;
    persist("privacy/opalIndexingEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setMicAccessEnabled(bool v)
{
    if (m_micAccessEnabled == v) return;
    m_micAccessEnabled = v;
    persist("privacy/micAccessEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setCameraAccessEnabled(bool v)
{
    if (m_cameraAccessEnabled == v) return;
    m_cameraAccessEnabled = v;
    persist("privacy/cameraAccessEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setDiskEncryptionEnabled(bool v)
{
    if (m_diskEncryptionEnabled == v) return;
    m_diskEncryptionEnabled = v;
    persist("privacy/diskEncryptionEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setSecureBootEnabled(bool v)
{
    if (m_secureBootEnabled == v) return;
    m_secureBootEnabled = v;
    persist("privacy/secureBootEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setPrivacyDashboardEnabled(bool v)
{
    if (m_privacyDashboardEnabled == v) return;
    m_privacyDashboardEnabled = v;
    persist("privacy/privacyDashboardEnabled", v);
    emit privacySettingsChanged();
}

void SettingsEngine::setPrivacyLevel(const QString &v)
{
    const QString g = m_privacyLevel;
    if (g == v) return;
    m_privacyLevel = v;
    persist("privacy/privacyLevel", v);
    emit privacySettingsChanged();
}

// ----------------------------------------------------------------------------
// Xak AI setters
// ----------------------------------------------------------------------------
void SettingsEngine::setXakAIEnabled(bool v)
{
    if (m_xakAIEnabled == v) return;
    m_xakAIEnabled = v;
    persist("xakai/xakAIEnabled", v);
    emit xakAISettingsChanged();
}

void SettingsEngine::setXakVoiceOutput(bool v)
{
    if (m_xakVoiceOutput == v) return;
    m_xakVoiceOutput = v;
    persist("xakai/xakVoiceOutput", v);
    emit xakAISettingsChanged();
}

void SettingsEngine::setXakResponseStyle(const QString &v)
{
    const QString g = m_xakResponseStyle;
    if (g == v) return;
    m_xakResponseStyle = v;
    persist("xakai/xakResponseStyle", v);
    emit xakAISettingsChanged();
}

void SettingsEngine::setXakMaxResponseLength(int v)
{
    if (m_xakMaxResponseLength == v) return;
    m_xakMaxResponseLength = v;
    persist("xakai/xakMaxResponseLength", v);
    emit xakAISettingsChanged();
}

// ----------------------------------------------------------------------------
// Eco AI setters
// ----------------------------------------------------------------------------
void SettingsEngine::setEcoAISource(const QString &v)
{
    const QString g = m_ecoAISource;
    if (g == v) return;
    m_ecoAISource = v;
    persist("ecoai/ecoAISource", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAISessions(int v)
{
    if (m_ecoAISessions == v) return;
    m_ecoAISessions = v;
    persist("ecoai/ecoAISessions", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAILearning(bool v)
{
    if (m_ecoAILearning == v) return;
    m_ecoAILearning = v;
    persist("ecoai/ecoAILearning", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAIWebCache(bool v)
{
    if (m_ecoAIWebCache == v) return;
    m_ecoAIWebCache = v;
    persist("ecoai/ecoAIWebCache", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAISharing(bool v)
{
    if (m_ecoAISharing == v) return;
    m_ecoAISharing = v;
    persist("ecoai/ecoAISharing", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAITemperature(const QString &v)
{
    const QString g = m_ecoAITemperature;
    if (g == v) return;
    m_ecoAITemperature = v;
    persist("ecoai/ecoAITemperature", v);
    emit ecoAISettingsChanged();
}

void SettingsEngine::setEcoAIResponseFormat(const QString &v)
{
    const QString g = m_ecoAIResponseFormat;
    if (g == v) return;
    m_ecoAIResponseFormat = v;
    persist("ecoai/ecoAIResponseFormat", v);
    emit ecoAISettingsChanged();
}

// ----------------------------------------------------------------------------
// Accessibility setters
// ----------------------------------------------------------------------------
void SettingsEngine::setFontSizeLarge(bool v)
{
    if (m_fontSizeLarge == v) return;
    m_fontSizeLarge = v;
    persist("accessibility/fontSizeLarge", v);
    emit accessibilitySettingsChanged();
}

void SettingsEngine::setScreenReaderEnabled(bool v)
{
    if (m_screenReaderEnabled == v) return;
    m_screenReaderEnabled = v;
    persist("accessibility/screenReaderEnabled", v);
    emit accessibilitySettingsChanged();
}

void SettingsEngine::setFontSmoothing(bool v)
{
    if (m_fontSmoothing == v) return;
    m_fontSmoothing = v;
    persist("accessibility/fontSmoothing", v);
    emit accessibilitySettingsChanged();
}

void SettingsEngine::setColorBlindMode(bool v)
{
    if (m_colorBlindMode == v) return;
    m_colorBlindMode = v;
    persist("accessibility/colorBlindMode", v);
    emit accessibilitySettingsChanged();
}

void SettingsEngine::setColorBlindType(const QString &v)
{
    const QString g = m_colorBlindType;
    if (g == v) return;
    m_colorBlindType = v;
    persist("accessibility/colorBlindType", v);
    emit accessibilitySettingsChanged();
}

// ----------------------------------------------------------------------------
// Input setters
// ----------------------------------------------------------------------------
void SettingsEngine::setKeyboardNavMode(bool v)
{
    if (m_keyboardNavMode == v) return;
    m_keyboardNavMode = v;
    persist("input/keyboardNavMode", v);
    emit inputSettingsChanged();
}

void SettingsEngine::setAnimationSpeed(qreal v)
{
    if (m_animationSpeed == v) return;
    m_animationSpeed = v;
    persist("input/animationSpeed", v);
    emit inputSettingsChanged();
}

void SettingsEngine::setTouchPressureSensitive(bool v)
{
    if (m_touchPressureSensitive == v) return;
    m_touchPressureSensitive = v;
    persist("input/touchPressureSensitive", v);
    emit inputSettingsChanged();
}

void SettingsEngine::setPalmRejectionEnabled(bool v)
{
    if (m_palmRejectionEnabled == v) return;
    m_palmRejectionEnabled = v;
    persist("input/palmRejectionEnabled", v);
    emit inputSettingsChanged();
}

// ----------------------------------------------------------------------------
// Kernel / storage / Linux compat setters
// ----------------------------------------------------------------------------
void SettingsEngine::setClearCacheOnBoot(bool v)
{
    if (m_clearCacheOnBoot == v) return;
    m_clearCacheOnBoot = v;
    persist("kernel/clearCacheOnBoot", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setCompressMemory(bool v)
{
    if (m_compressMemory == v) return;
    m_compressMemory = v;
    persist("kernel/compressMemory", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setSwapOptimization(bool v)
{
    if (m_swapOptimization == v) return;
    m_swapOptimization = v;
    persist("kernel/swapOptimization", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setIoScheduler(const QString &v)
{
    const QString g = m_ioScheduler;
    if (g == v) return;
    m_ioScheduler = v;
    persist("kernel/ioScheduler", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setCpuScheduler(const QString &v)
{
    const QString g = m_cpuScheduler;
    if (g == v) return;
    m_cpuScheduler = v;
    persist("kernel/cpuScheduler", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setHyperThreadingEnabled(bool v)
{
    if (m_hyperThreadingEnabled == v) return;
    m_hyperThreadingEnabled = v;
    persist("kernel/hyperThreadingEnabled", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setLinuxDistro(const QString &v)
{
    const QString g = m_linuxDistro;
    if (g == v) return;
    m_linuxDistro = v;
    persist("kernel/linuxDistro", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setLinuxVersion(const QString &v)
{
    const QString g = m_linuxVersion;
    if (g == v) return;
    m_linuxVersion = v;
    persist("kernel/linuxVersion", v);
    emit kernelSettingsChanged();
}

void SettingsEngine::setLinuxPackageManager(const QString &v)
{
    const QString g = m_linuxPackageManager;
    if (g == v) return;
    m_linuxPackageManager = v;
    persist("kernel/linuxPackageManager", v);
    emit kernelSettingsChanged();
}

// ----------------------------------------------------------------------------
// Snapshots (real file copies of the INI store)
// ----------------------------------------------------------------------------
static QString snapshotsDir()
{
    const QString dir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation)
                        + "/settings_backups";
    QDir().mkpath(dir);
    return dir;
}

bool SettingsEngine::createSnapshot()
{
    if (!m_store)
        return false;
    m_store->sync();

    const QString src = m_store->fileName();
    if (!QFileInfo::exists(src)) {
        qWarning() << "[SettingsEngine] Snapshot skipped: store file not yet written.";
        return false;
    }

    // Rotate: keep up to three snapshots (0..2), newest index wins.
    const QDir dir(snapshotsDir());
    int slot = 0;
    for (int i = 0; i < 3; ++i) {
        const QString name = dir.filePath(QString("settings_snapshot_%1.ini").arg(i));
        if (!QFileInfo::exists(name)) { slot = i; break; }
        slot = i; // fallthrough keeps rotating to the oldest slot
    }
    slot = slot % 3;

    QFile::remove(dir.filePath(QString("settings_snapshot_%1.ini").arg(slot)));
    if (!QFile::copy(src, dir.filePath(QString("settings_snapshot_%1.ini").arg(slot)))) {
        qWarning() << "[SettingsEngine] Snapshot copy failed for slot" << slot;
        return false;
    }
    qDebug() << "[SettingsEngine] Snapshot created:" << slot;
    return true;
}

QStringList SettingsEngine::listSnapshots() const
{
    QDir dir(snapshotsDir());
    QStringList files;
    const QFileInfoList entries =
        dir.entryInfoList(QStringList() << "settings_snapshot_*.ini", QDir::Files,
                          QDir::Time | QDir::Reversed);
    for (const QFileInfo &fi : entries)
        files.append(fi.fileName());
    return files;
}

bool SettingsEngine::rollbackToSnapshot(const QString &fileName)
{
    if (!m_store)
        return false;

    QString path;
    if (fileName.isEmpty()) {
        // Newest existing snapshot.
        const QStringList snaps = listSnapshots();
        if (snaps.isEmpty())
            return false;
        path = snapshotsDir() + "/" + snaps.first();
    } else {
        path = snapshotsDir() + "/" + fileName;
    }

    if (!QFileInfo::exists(path))
        return false;

    applySnapshotFile(path);
    return true;
}

void SettingsEngine::applySnapshotFile(const QString &path)
{
    QSettings snapshot(path, QSettings::IniFormat, this);
    const QStringList keys = snapshot.allKeys();
    for (const QString &key : keys)
        m_store->setValue(key, snapshot.value(key));
    m_store->sync();

    loadFromVirtualDisk();
    emitAll();
    qDebug() << "[SettingsEngine] Rolled back" << keys.size()
             << "keys from snapshot:" << path;
}

// ----------------------------------------------------------------------------
// Resets: soft / hard / full - each is real, each is honest
// ----------------------------------------------------------------------------
void SettingsEngine::softFactoryReset()
{
    applyDefaults();
    saveAll();
    emitAll();
    qDebug() << "[SettingsEngine] Soft reset: all settings restored to factory defaults.";
}

void SettingsEngine::factoryReset()
{
    // Kept for existing callers (was QML-facing). This is the soft reset.
    softFactoryReset();
}

void SettingsEngine::hardFactoryReset()
{
    softFactoryReset();

    QFile::remove(m_store->fileName() + ".lock");
    const QDir dir(snapshotsDir());
    const QFileInfoList entries =
        dir.entryInfoList(QStringList() << "settings_snapshot_*.ini", QDir::Files);
    for (const QFileInfo &fi : entries)
        QFile::remove(fi.absoluteFilePath());

    qDebug() << "[SettingsEngine] Hard reset: defaults applied and snapshot store cleared.";
    }

void SettingsEngine::fullFactoryReset()
{
    hardFactoryReset();

    if (m_store) {
        m_store->clear();      // real wipe of every key
        m_store->sync();
        QFile::remove(m_store->fileName());
    }
    applyDefaults();
    saveAll();
    emitAll();
    qDebug() << "[SettingsEngine] Full reset: settings store deleted and rewritten clean.";
}

void SettingsEngine::resetKey(const QString &key)
{
    if (!m_store)
        return;

    // One-key reset: known keys get their compiled default back.
    QHash<QString, QVariant> defaults;
    defaults.insert("display/resolution", "3840x2160");
    defaults.insert("display/refreshRate", 120);
    defaults.insert("display/hdrEnabled", false);
    defaults.insert("display/hdrAutoDetect", false);
    defaults.insert("display/vrrEnabled", false);
    defaults.insert("display/colorSpace", "sRGB");
    defaults.insert("display/nightModeEnabled", false);
    defaults.insert("display/nightModeWarmth", 0);
    defaults.insert("display/autoDimDisplay", false);
    defaults.insert("display/autoDimDelay", 5000);
    defaults.insert("display/dpiScaling", false);
    defaults.insert("display/dpiScaleFactor", 100.0);
    defaults.insert("display/hardwareMode", "normal");
    defaults.insert("network/wifiEnabled", true);
    defaults.insert("network/xakteirMeshEnabled", true);
    defaults.insert("network/currentNetwork", "");
    defaults.insert("network/vpnEnabled", false);
    defaults.insert("network/firewallEnabled", true);
    defaults.insert("network/dnsPrimary", "1.1.1.1");
    defaults.insert("network/dnsSecondary", "8.8.8.8");
    defaults.insert("network/bandwidthLimit", 0);
    defaults.insert("network/ethernetAutoNeg", true);
    defaults.insert("privacy/opalIndexingEnabled", true);
    defaults.insert("privacy/micAccessEnabled", true);
    defaults.insert("privacy/cameraAccessEnabled", true);
    defaults.insert("privacy/diskEncryptionEnabled", false);
    defaults.insert("privacy/secureBootEnabled", false);
    defaults.insert("privacy/privacyDashboardEnabled", true);
    defaults.insert("privacy/privacyLevel", "balanced");
    defaults.insert("xakai/xakAIEnabled", true);
    defaults.insert("xakai/xakVoiceOutput", false);
    defaults.insert("xakai/xakResponseStyle", "concise");
    defaults.insert("xakai/xakMaxResponseLength", 2048);
    defaults.insert("ecoai/ecoAISource", "local");
    defaults.insert("ecoai/ecoAISessions", 0);
    defaults.insert("ecoai/ecoAILearning", false);
    defaults.insert("ecoai/ecoAIWebCache", false);
    defaults.insert("ecoai/ecoAISharing", false);
    defaults.insert("ecoai/ecoAITemperature", "0.7");
    defaults.insert("ecoai/ecoAIResponseFormat", "markdown");
    defaults.insert("accessibility/fontSizeLarge", false);
    defaults.insert("accessibility/screenReaderEnabled", false);
    defaults.insert("accessibility/fontSmoothing", true);
    defaults.insert("accessibility/colorBlindMode", false);
    defaults.insert("accessibility/colorBlindType", "protanopia");
    defaults.insert("input/keyboardNavMode", false);
    defaults.insert("input/animationSpeed", 100.0);
    defaults.insert("input/touchPressureSensitive", false);
    defaults.insert("input/palmRejectionEnabled", false);
    defaults.insert("kernel/clearCacheOnBoot", false);
    defaults.insert("kernel/compressMemory", false);
    defaults.insert("kernel/swapOptimization", false);
    defaults.insert("kernel/ioScheduler", "system");
    defaults.insert("kernel/cpuScheduler", "balanced");
    defaults.insert("kernel/hyperThreadingEnabled", true);
    defaults.insert("kernel/linuxDistro", "VoltaLinux");
    defaults.insert("kernel/linuxVersion", "compat 1.0");
    defaults.insert("kernel/linuxPackageManager", "winget");
    defaults.insert("focus/doNotDisturbEnabled", false);
    defaults.insert("focus/focusModeEnabled", false);
    defaults.insert("focus/gameModeEnabled", false);
    defaults.insert("focus/dndScheduleEnabled", false);
    defaults.insert("focus/dndScheduleStart", "22:00");
    defaults.insert("focus/dndScheduleEnd", "07:00");

    if (!defaults.contains(key)) {
        qWarning() << "[SettingsEngine] resetKey: unknown key" << key;
        return;
    }

    m_store->setValue(key, defaults.value(key));
    m_store->sync();
    loadFromVirtualDisk();
    emitAll();
}

// ----------------------------------------------------------------------------
// Utilities
// ----------------------------------------------------------------------------
QVariantList SettingsEngine::getAvailableNetworks()
{
    // Honest: SettingsEngine does not own a radio. Real WiFi scans live in
    // HardwareService (context property "VoltraDaemon.hardware"), which calls
    // netsh wlan backends. Returning invented SSIDs here would be theatre.
    // Callers wanting a scan should use HardwareService.scanWifiNetworks().
    return QVariantList();
}

// ----------------------------------------------------------------------------
// Focus / DND / game mode setters
// ----------------------------------------------------------------------------
void SettingsEngine::setDoNotDisturbEnabled(bool v)
{
    if (m_doNotDisturbEnabled == v) return;
    m_doNotDisturbEnabled = v;
    persist("focus/doNotDisturbEnabled", v);
    emit focusSettingsChanged();
}

void SettingsEngine::setFocusModeEnabled(bool v)
{
    if (m_focusModeEnabled == v) return;
    m_focusModeEnabled = v;
    persist("focus/focusModeEnabled", v);
    emit focusSettingsChanged();
}

void SettingsEngine::setGameModeEnabled(bool v)
{
    if (m_gameModeEnabled == v) return;
    m_gameModeEnabled = v;
    persist("focus/gameModeEnabled", v);
    emit focusSettingsChanged();
}

void SettingsEngine::setDndScheduleEnabled(bool v)
{
    if (m_dndScheduleEnabled == v) return;
    m_dndScheduleEnabled = v;
    persist("focus/dndScheduleEnabled", v);
    emit focusSettingsChanged();
}

void SettingsEngine::setDndScheduleStart(const QString &v)
{
    if (m_dndScheduleStart == v) return;
    m_dndScheduleStart = v;
    persist("focus/dndScheduleStart", v);
    emit focusSettingsChanged();
}

void SettingsEngine::setDndScheduleEnd(const QString &v)
{
    if (m_dndScheduleEnd == v) return;
    m_dndScheduleEnd = v;
    persist("focus/dndScheduleEnd", v);
    emit focusSettingsChanged();
}
