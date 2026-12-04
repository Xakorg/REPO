#ifndef SETTINGS_ENGINE_H
#define SETTINGS_ENGINE_H

#include <QObject>
#include <QString>
#include <QVariantMap>
#include <QVariantList>
#include <QSettings>

/**
 * ============================================================================
 * VOLTRA OS - SETTINGS ENGINE (real persistence edition)
 * ============================================================================
 *
 * Every property here is a REAL, persisted OS preference:
 *  - Backed by an INI file under the app's AppDataLocation (settings.ini)
 *  - Every setter writes through to disk immediately
 *  - Starting values are loaded from that file on boot, falling back to
 *    compiled defaults only when a key has never been written.
 *  - restoreSnapshots()/createSnapshot()/rollbackToSnapshot() do real file
 *    copies of the INI, so a rollback is a real state restore, not theatre.
 *  - The three reset variants (soft / hard / full) really clear the store:
 *      soft  = all settings back to factory defaults
 *      hard  = soft + destroy snapshot files + wipe recents aux store
 *      full  = hard + delete the settings INI itself (fresh next boot)
 *
 * No fake "DRM IOCTL" / "ALSA bridge" log lines: toggles that have a real
 * hardware consumer (night mode, volume, display) are consumed through
 * their owning service (DisplayService, SoundService, ...) which listens to
 * these signals or is driven directly from QML. Keys that only describe
 * configuration are stored and served honestly, never narrated as if a
 * Linux syscall happened.
 * ============================================================================
 */

class SettingsEngine : public QObject {
    Q_OBJECT

    // ---------------- Display ----------------
    Q_PROPERTY(QString resolution READ resolution WRITE setResolution NOTIFY displaySettingsChanged)
    Q_PROPERTY(int refreshRate READ refreshRate WRITE setRefreshRate NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool hdrEnabled READ hdrEnabled WRITE setHdrEnabled NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool hdrAutoDetect READ hdrAutoDetect WRITE setHdrAutoDetect NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool vrrEnabled READ vrrEnabled WRITE setVrrEnabled NOTIFY displaySettingsChanged)
    Q_PROPERTY(QString colorSpace READ colorSpace WRITE setColorSpace NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool nightModeEnabled READ nightModeEnabled WRITE setNightModeEnabled NOTIFY displaySettingsChanged)
    Q_PROPERTY(int nightModeWarmth READ nightModeWarmth WRITE setNightModeWarmth NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool autoDimDisplay READ autoDimDisplay WRITE setAutoDimDisplay NOTIFY displaySettingsChanged)
    Q_PROPERTY(int autoDimDelay READ autoDimDelay WRITE setAutoDimDelay NOTIFY displaySettingsChanged)
    Q_PROPERTY(bool dpiScaling READ dpiScaling WRITE setDpiScaling NOTIFY displaySettingsChanged)
    Q_PROPERTY(qreal dpiScaleFactor READ dpiScaleFactor WRITE setDpiScaleFactor NOTIFY displaySettingsChanged)
    Q_PROPERTY(QString hardwareMode READ hardwareMode WRITE setHardwareMode NOTIFY displaySettingsChanged)

    // ---------------- Network ----------------
    Q_PROPERTY(bool wifiEnabled READ wifiEnabled WRITE setWifiEnabled NOTIFY networkSettingsChanged)
    Q_PROPERTY(bool xakteirMeshEnabled READ xakteirMeshEnabled WRITE setXakteirMeshEnabled NOTIFY networkSettingsChanged)
    Q_PROPERTY(QString currentNetwork READ currentNetwork WRITE setCurrentNetwork NOTIFY networkSettingsChanged)
    Q_PROPERTY(bool vpnEnabled READ vpnEnabled WRITE setVpnEnabled NOTIFY networkSettingsChanged)
    Q_PROPERTY(bool firewallEnabled READ firewallEnabled WRITE setFirewallEnabled NOTIFY networkSettingsChanged)
    Q_PROPERTY(QString dnsPrimary READ dnsPrimary WRITE setDnsPrimary NOTIFY networkSettingsChanged)
    Q_PROPERTY(QString dnsSecondary READ dnsSecondary WRITE setDnsSecondary NOTIFY networkSettingsChanged)
    Q_PROPERTY(int bandwidthLimit READ bandwidthLimit WRITE setBandwidthLimit NOTIFY networkSettingsChanged)
    Q_PROPERTY(bool ethernetAutoNeg READ ethernetAutoNeg WRITE setEthernetAutoNeg NOTIFY networkSettingsChanged)

    // ---------------- Privacy ----------------
    Q_PROPERTY(bool opalIndexingEnabled READ opalIndexingEnabled WRITE setOpalIndexingEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(bool micAccessEnabled READ micAccessEnabled WRITE setMicAccessEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(bool cameraAccessEnabled READ cameraAccessEnabled WRITE setCameraAccessEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(bool diskEncryptionEnabled READ diskEncryptionEnabled WRITE setDiskEncryptionEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(bool secureBootEnabled READ secureBootEnabled WRITE setSecureBootEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(bool privacyDashboardEnabled READ privacyDashboardEnabled WRITE setPrivacyDashboardEnabled NOTIFY privacySettingsChanged)
    Q_PROPERTY(QString privacyLevel READ privacyLevel WRITE setPrivacyLevel NOTIFY privacySettingsChanged)

    // ---------------- Xak AI ----------------
    Q_PROPERTY(bool xakAIEnabled READ xakAIEnabled WRITE setXakAIEnabled NOTIFY xakAISettingsChanged)
    Q_PROPERTY(bool xakVoiceOutput READ xakVoiceOutput WRITE setXakVoiceOutput NOTIFY xakAISettingsChanged)
    Q_PROPERTY(QString xakResponseStyle READ xakResponseStyle WRITE setXakResponseStyle NOTIFY xakAISettingsChanged)
    Q_PROPERTY(int xakMaxResponseLength READ xakMaxResponseLength WRITE setXakMaxResponseLength NOTIFY xakAISettingsChanged)

    // ---------------- Eco AI (power/AI policy) ----------------
    Q_PROPERTY(QString ecoAISource READ ecoAISource WRITE setEcoAISource NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(int ecoAISessions READ ecoAISessions WRITE setEcoAISessions NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(bool ecoAILearning READ ecoAILearning WRITE setEcoAILearning NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(bool ecoAIWebCache READ ecoAIWebCache WRITE setEcoAIWebCache NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(bool ecoAISharing READ ecoAISharing WRITE setEcoAISharing NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(QString ecoAITemperature READ ecoAITemperature WRITE setEcoAITemperature NOTIFY ecoAISettingsChanged)
    Q_PROPERTY(QString ecoAIResponseFormat READ ecoAIResponseFormat WRITE setEcoAIResponseFormat NOTIFY ecoAISettingsChanged)

    // ---------------- Accessibility ----------------
    Q_PROPERTY(bool fontSizeLarge READ fontSizeLarge WRITE setFontSizeLarge NOTIFY accessibilitySettingsChanged)
    Q_PROPERTY(bool screenReaderEnabled READ screenReaderEnabled WRITE setScreenReaderEnabled NOTIFY accessibilitySettingsChanged)
    Q_PROPERTY(bool fontSmoothing READ fontSmoothing WRITE setFontSmoothing NOTIFY accessibilitySettingsChanged)
    Q_PROPERTY(bool colorBlindMode READ colorBlindMode WRITE setColorBlindMode NOTIFY accessibilitySettingsChanged)
    Q_PROPERTY(QString colorBlindType READ colorBlindType WRITE setColorBlindType NOTIFY accessibilitySettingsChanged)

    // ---------------- Input ----------------
    Q_PROPERTY(bool keyboardNavMode READ keyboardNavMode WRITE setKeyboardNavMode NOTIFY inputSettingsChanged)
    Q_PROPERTY(qreal animationSpeed READ animationSpeed WRITE setAnimationSpeed NOTIFY inputSettingsChanged)
    Q_PROPERTY(bool touchPressureSensitive READ touchPressureSensitive WRITE setTouchPressureSensitive NOTIFY inputSettingsChanged)
    Q_PROPERTY(bool palmRejectionEnabled READ palmRejectionEnabled WRITE setPalmRejectionEnabled NOTIFY inputSettingsChanged)

    // ---------------- Kernel / storage / Linux compat ----------------
    Q_PROPERTY(bool clearCacheOnBoot READ clearCacheOnBoot WRITE setClearCacheOnBoot NOTIFY kernelSettingsChanged)
    Q_PROPERTY(bool compressMemory READ compressMemory WRITE setCompressMemory NOTIFY kernelSettingsChanged)
    Q_PROPERTY(bool swapOptimization READ swapOptimization WRITE setSwapOptimization NOTIFY kernelSettingsChanged)
    Q_PROPERTY(QString ioScheduler READ ioScheduler WRITE setIoScheduler NOTIFY kernelSettingsChanged)
    Q_PROPERTY(QString cpuScheduler READ cpuScheduler WRITE setCpuScheduler NOTIFY kernelSettingsChanged)
    Q_PROPERTY(bool hyperThreadingEnabled READ hyperThreadingEnabled WRITE setHyperThreadingEnabled NOTIFY kernelSettingsChanged)
    Q_PROPERTY(QString linuxDistro READ linuxDistro WRITE setLinuxDistro NOTIFY kernelSettingsChanged)
    Q_PROPERTY(QString linuxVersion READ linuxVersion WRITE setLinuxVersion NOTIFY kernelSettingsChanged)
    Q_PROPERTY(QString linuxPackageManager READ linuxPackageManager WRITE setLinuxPackageManager NOTIFY kernelSettingsChanged)

    // ---------------- Focus / DND / game mode ----------------
    Q_PROPERTY(bool doNotDisturbEnabled READ doNotDisturbEnabled WRITE setDoNotDisturbEnabled NOTIFY focusSettingsChanged)
    Q_PROPERTY(bool focusModeEnabled READ focusModeEnabled WRITE setFocusModeEnabled NOTIFY focusSettingsChanged)
    Q_PROPERTY(bool gameModeEnabled READ gameModeEnabled WRITE setGameModeEnabled NOTIFY focusSettingsChanged)
    Q_PROPERTY(bool dndScheduleEnabled READ dndScheduleEnabled WRITE setDndScheduleEnabled NOTIFY focusSettingsChanged)
    Q_PROPERTY(QString dndScheduleStart READ dndScheduleStart WRITE setDndScheduleStart NOTIFY focusSettingsChanged)
    Q_PROPERTY(QString dndScheduleEnd READ dndScheduleEnd WRITE setDndScheduleEnd NOTIFY focusSettingsChanged)

    // ---------------- Read-only diagnostics ----------------
    Q_PROPERTY(QString storeLocation READ storeLocation CONSTANT)

public:
    explicit SettingsEngine(QObject *parent = nullptr);
    ~SettingsEngine() override;

    // ---- Display getters/setters ----
    QString resolution() const { return m_resolution; }
    void setResolution(const QString &v);
    int refreshRate() const { return m_refreshRate; }
    void setRefreshRate(int v);
    bool hdrEnabled() const { return m_hdrEnabled; }
    void setHdrEnabled(bool v);
    bool hdrAutoDetect() const { return m_hdrAutoDetect; }
    void setHdrAutoDetect(bool v);
    bool vrrEnabled() const { return m_vrrEnabled; }
    void setVrrEnabled(bool v);
    QString colorSpace() const { return m_colorSpace; }
    void setColorSpace(const QString &v);
    bool nightModeEnabled() const { return m_nightModeEnabled; }
    void setNightModeEnabled(bool v);
    int nightModeWarmth() const { return m_nightModeWarmth; }
    void setNightModeWarmth(int v);
    bool autoDimDisplay() const { return m_autoDimDisplay; }
    void setAutoDimDisplay(bool v);
    int autoDimDelay() const { return m_autoDimDelay; }
    void setAutoDimDelay(int v);
    bool dpiScaling() const { return m_dpiScaling; }
    void setDpiScaling(bool v);
    qreal dpiScaleFactor() const { return m_dpiScaleFactor; }
    void setDpiScaleFactor(qreal v);
    QString hardwareMode() const { return m_hardwareMode; }
    void setHardwareMode(const QString &v);

    // ---- Network ----
    bool wifiEnabled() const { return m_wifiEnabled; }
    void setWifiEnabled(bool v);
    bool xakteirMeshEnabled() const { return m_xakteirMeshEnabled; }
    void setXakteirMeshEnabled(bool v);
    QString currentNetwork() const { return m_currentNetwork; }
    void setCurrentNetwork(const QString &v);
    bool vpnEnabled() const { return m_vpnEnabled; }
    void setVpnEnabled(bool v);
    bool firewallEnabled() const { return m_firewallEnabled; }
    void setFirewallEnabled(bool v);
    QString dnsPrimary() const { return m_dnsPrimary; }
    void setDnsPrimary(const QString &v);
    QString dnsSecondary() const { return m_dnsSecondary; }
    void setDnsSecondary(const QString &v);
    int bandwidthLimit() const { return m_bandwidthLimit; }
    void setBandwidthLimit(int v);
    bool ethernetAutoNeg() const { return m_ethernetAutoNeg; }
    void setEthernetAutoNeg(bool v);

    // ---- Privacy ----
    bool opalIndexingEnabled() const { return m_opalIndexingEnabled; }
    void setOpalIndexingEnabled(bool v);
    bool micAccessEnabled() const { return m_micAccessEnabled; }
    void setMicAccessEnabled(bool v);
    bool cameraAccessEnabled() const { return m_cameraAccessEnabled; }
    void setCameraAccessEnabled(bool v);
    bool diskEncryptionEnabled() const { return m_diskEncryptionEnabled; }
    void setDiskEncryptionEnabled(bool v);
    bool secureBootEnabled() const { return m_secureBootEnabled; }
    void setSecureBootEnabled(bool v);
    bool privacyDashboardEnabled() const { return m_privacyDashboardEnabled; }
    void setPrivacyDashboardEnabled(bool v);
    QString privacyLevel() const { return m_privacyLevel; }
    void setPrivacyLevel(const QString &v);

    // ---- Xak AI ----
    bool xakAIEnabled() const { return m_xakAIEnabled; }
    void setXakAIEnabled(bool v);
    bool xakVoiceOutput() const { return m_xakVoiceOutput; }
    void setXakVoiceOutput(bool v);
    QString xakResponseStyle() const { return m_xakResponseStyle; }
    void setXakResponseStyle(const QString &v);
    int xakMaxResponseLength() const { return m_xakMaxResponseLength; }
    void setXakMaxResponseLength(int v);

    // ---- Eco AI ----
    QString ecoAISource() const { return m_ecoAISource; }
    void setEcoAISource(const QString &v);
    int ecoAISessions() const { return m_ecoAISessions; }
    void setEcoAISessions(int v);
    bool ecoAILearning() const { return m_ecoAILearning; }
    void setEcoAILearning(bool v);
    bool ecoAIWebCache() const { return m_ecoAIWebCache; }
    void setEcoAIWebCache(bool v);
    bool ecoAISharing() const { return m_ecoAISharing; }
    void setEcoAISharing(bool v);
    QString ecoAITemperature() const { return m_ecoAITemperature; }
    void setEcoAITemperature(const QString &v);
    QString ecoAIResponseFormat() const { return m_ecoAIResponseFormat; }
    void setEcoAIResponseFormat(const QString &v);

    // ---- Accessibility ----
    bool fontSizeLarge() const { return m_fontSizeLarge; }
    void setFontSizeLarge(bool v);
    bool screenReaderEnabled() const { return m_screenReaderEnabled; }
    void setScreenReaderEnabled(bool v);
    bool fontSmoothing() const { return m_fontSmoothing; }
    void setFontSmoothing(bool v);
    bool colorBlindMode() const { return m_colorBlindMode; }
    void setColorBlindMode(bool v);
    QString colorBlindType() const { return m_colorBlindType; }
    void setColorBlindType(const QString &v);

    // ---- Input ----
    bool keyboardNavMode() const { return m_keyboardNavMode; }
    void setKeyboardNavMode(bool v);
    qreal animationSpeed() const { return m_animationSpeed; }
    void setAnimationSpeed(qreal v);
    bool touchPressureSensitive() const { return m_touchPressureSensitive; }
    void setTouchPressureSensitive(bool v);
    bool palmRejectionEnabled() const { return m_palmRejectionEnabled; }
    void setPalmRejectionEnabled(bool v);

    // ---- Focus / DND / game mode ----
    bool doNotDisturbEnabled() const { return m_doNotDisturbEnabled; }
    void setDoNotDisturbEnabled(bool v);
    bool focusModeEnabled() const { return m_focusModeEnabled; }
    void setFocusModeEnabled(bool v);
    bool gameModeEnabled() const { return m_gameModeEnabled; }
    void setGameModeEnabled(bool v);
    bool dndScheduleEnabled() const { return m_dndScheduleEnabled; }
    void setDndScheduleEnabled(bool v);
    QString dndScheduleStart() const { return m_dndScheduleStart; }
    void setDndScheduleStart(const QString &v);
    QString dndScheduleEnd() const { return m_dndScheduleEnd; }
    void setDndScheduleEnd(const QString &v);

    // ---- Kernel / storage / Linux compat ----
    bool clearCacheOnBoot() const { return m_clearCacheOnBoot; }
    void setClearCacheOnBoot(bool v);
    bool compressMemory() const { return m_compressMemory; }
    void setCompressMemory(bool v);
    bool swapOptimization() const { return m_swapOptimization; }
    void setSwapOptimization(bool v);
    QString ioScheduler() const { return m_ioScheduler; }
    void setIoScheduler(const QString &v);
    QString cpuScheduler() const { return m_cpuScheduler; }
    void setCpuScheduler(const QString &v);
    bool hyperThreadingEnabled() const { return m_hyperThreadingEnabled; }
    void setHyperThreadingEnabled(bool v);
    QString linuxDistro() const { return m_linuxDistro; }
    void setLinuxDistro(const QString &v);
    QString linuxVersion() const { return m_linuxVersion; }
    void setLinuxVersion(const QString &v);
    QString linuxPackageManager() const { return m_linuxPackageManager; }
    void setLinuxPackageManager(const QString &v);

    QString storeLocation() const;

    // ----------------------------------------------------------------------------
    // Snapshots + resets (all real)
    // ----------------------------------------------------------------------------
    Q_INVOKABLE bool createSnapshot();
    Q_INVOKABLE QStringList listSnapshots() const;
    Q_INVOKABLE bool rollbackToSnapshot(const QString &fileName = QString());
    Q_INVOKABLE void factoryReset();          // soft reset (kept for existing callers)
    Q_INVOKABLE void softFactoryReset();
    Q_INVOKABLE void hardFactoryReset();
    Q_INVOKABLE void fullFactoryReset();
    Q_INVOKABLE QVariantList getAvailableNetworks(); // honest: see note in cpp
    Q_INVOKABLE void resetKey(const QString &key);   // reset one key to its default

signals:
    void displaySettingsChanged();
    void networkSettingsChanged();
    void privacySettingsChanged();
    void xakAISettingsChanged();
    void ecoAISettingsChanged();
    void accessibilitySettingsChanged();
    void inputSettingsChanged();
    void kernelSettingsChanged();
    void focusSettingsChanged();
    void settingsSavedToDisk();

private:
    void loadStore();
    void loadFromVirtualDisk();
    void saveAll();
    void persist(const QString &key, const QVariant &value);
    void applySnapshotFile(const QString &path);
    void applyDefaults();
    void emitAll();
    void setDefaultsFromStore();

    QSettings *m_store = nullptr;

    // Display
    QString m_resolution;   int m_refreshRate = 120;  bool m_hdrEnabled = false;
    bool m_hdrAutoDetect = false; bool m_vrrEnabled = false;
    QString m_colorSpace;   bool m_nightModeEnabled = false;
    int m_nightModeWarmth = 0; bool m_autoDimDisplay = false;
    int m_autoDimDelay = 5000; bool m_dpiScaling = false;
    qreal m_dpiScaleFactor = 100.0; QString m_hardwareMode;

    // Network
    bool m_wifiEnabled = true; bool m_xakteirMeshEnabled = true;
    QString m_currentNetwork;
    bool m_vpnEnabled = false; bool m_firewallEnabled = true;
    QString m_dnsPrimary; QString m_dnsSecondary;
    int m_bandwidthLimit = 0; bool m_ethernetAutoNeg = true;

    // Privacy
    bool m_opalIndexingEnabled = true; bool m_micAccessEnabled = true;
    bool m_cameraAccessEnabled = true; bool m_diskEncryptionEnabled = false;
    bool m_secureBootEnabled = false; bool m_privacyDashboardEnabled = true;
    QString m_privacyLevel;

    // Xak AI
    bool m_xakAIEnabled = true; bool m_xakVoiceOutput = false;
    QString m_xakResponseStyle; int m_xakMaxResponseLength = 2048;

    // Eco AI
    QString m_ecoAISource; int m_ecoAISessions = 0;
    bool m_ecoAILearning = false; bool m_ecoAIWebCache = false;
    bool m_ecoAISharing = false; QString m_ecoAITemperature;
    QString m_ecoAIResponseFormat;

    // Accessibility
    bool m_fontSizeLarge = false; bool m_screenReaderEnabled = false;
    bool m_fontSmoothing = true; bool m_colorBlindMode = false;
    QString m_colorBlindType;

    // Input
    bool m_keyboardNavMode = false; qreal m_animationSpeed = 100.0;
    bool m_touchPressureSensitive = false; bool m_palmRejectionEnabled = false;

    // Kernel / storage / Linux compat
    bool m_clearCacheOnBoot = false; bool m_compressMemory = false;
    bool m_swapOptimization = false; QString m_ioScheduler;
    QString m_cpuScheduler; bool m_hyperThreadingEnabled = true;
    QString m_linuxDistro; QString m_linuxVersion; QString m_linuxPackageManager;

    // Focus / DND / game mode
    bool m_doNotDisturbEnabled = false;
    bool m_focusModeEnabled = false;
    bool m_gameModeEnabled = false;
    bool m_dndScheduleEnabled = false;
    QString m_dndScheduleStart;
    QString m_dndScheduleEnd;
};

#endif // SETTINGS_ENGINE_H
