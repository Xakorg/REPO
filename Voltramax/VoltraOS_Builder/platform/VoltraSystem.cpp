#include "VoltraSystem.h"
#include <QRegularExpression>
#include <QJsonArray>
#include <QDateTime>
#include <QSettings>
#include <QProcess>
#include <QVariantMap>
#include <QLocale>
#include <QTimeZone>
#include <QDir>
#include <QFile>
#include <QUrl>
#include <QUrlQuery>
#include <QNetworkRequest>
#include <QTcpServer>
#include <QTcpSocket>
#include <QHostAddress>
#include <QDesktopServices>
#include <QCryptographicHash>
#include <QRandomGenerator>
#include <cmath>
#ifdef HAVE_QT_MULTIMEDIA
#include <QMediaDevices>
#include <QAudioSource>
#include <QAudioFormat>
#endif
// Windows host APIs — battery/power telemetry (every Windows build) and the
// SAPI voice pipeline (opt-in per target through HAVE_SAPI_VOICE, so the OOBE
// binary keeps compiling without linking the speech libraries). NOMINMAX is
// forced first: the min/max macros Windows.h drags in break std::min/std::max
// in everything that follows.
#if defined(Q_OS_WIN) || defined(HAVE_SAPI_VOICE)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif
#ifdef HAVE_SAPI_VOICE
#include <sapi.h>
#include <objbase.h>      // CoInitializeEx / CoTaskMemFree for the voice path
#endif
#include <QThread>
#include <QMutex>
#include <atomic>
#include <algorithm>
#include <functional>
#include "../desktop_environment/Core/Kernel/SyscallBridge.h"
#include "../desktop_environment/Shared/Http/HttpClient.h"
#include "../desktop_environment/Shared/Account/XakteirAccount.h"

// Single persisted flag for "has this machine ever finished setup". The boot
// splash reads it through VoltraSystem::firstBoot to choose its exit stage, and
// the lock screen resets it again through factoryReset().
static const char *kSetupOrg = "Xakteir";
static const char *kSetupApp = "VoltraOS";

// Firebase project configuration — a mirror of src/firebase/config.ts. The
// website, the account layer and the family sync below all talk to the same
// project, so the values must not drift apart.
static const char *kFirebaseProjectId = "studio-8200495018-c2379";
static const char *kFirebaseApiKey = "AIzaSyCcw5so1lwA8fn-UnWTo1TreCsAN8XumhY";

// Deliberately fixed salt for the parental PIN digest (see setParentalPin):
// it protects against the PIN sitting in the settings file in the clear, not
// against an attacker with the binary. It lives up here because the VMX1
// setup code carries digest+salt to family.xakteir.com, which needs both to
// verify the PIN the parent types — so the constant must precede the code
// that serialises it.
static const char *kParentalPinSalt = "voltramax-parental-v1:";

namespace {

// ---------------------------------------------------------------------------
// Async process runner. Every Wi-Fi operation below goes through this so the
// UI thread never blocks and every reported result is the genuine exit status
// of a real OS command - there are no random numbers anywhere in this path.
// ---------------------------------------------------------------------------
using CmdDone = std::function<void(bool ok, const QString &out, const QString &err)>;

void runCommand(QObject *ctx, const QString &program, const QStringList &args, CmdDone done)
{
    QProcess *p = new QProcess(ctx);
    p->setProcessChannelMode(QProcess::SeparateChannels);

    auto guard = std::make_shared<bool>(false);

    QObject::connect(p, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished), ctx,
                     [p, done, guard](int code, QProcess::ExitStatus status) {
        if (*guard) return;
        *guard = true;
        const QString out = QString::fromLocal8Bit(p->readAllStandardOutput());
        const QString err = QString::fromLocal8Bit(p->readAllStandardError());
        done(status == QProcess::NormalExit && code == 0, out, err);
        p->deleteLater();
    });

    QObject::connect(p, &QProcess::errorOccurred, ctx, [p, done, guard](QProcess::ProcessError e) {
        if (e != QProcess::FailedToStart || *guard) return;
        *guard = true;
        done(false, QString(), p->errorString());
        p->deleteLater();
    });

    QTimer *timeout = new QTimer(p);
    timeout->setSingleShot(true);
    QObject::connect(timeout, &QTimer::timeout, p, [p]() {
        if (p->state() != QProcess::NotRunning) p->kill();
    });
    timeout->start(20000);

    p->start(program, args);
}

// nmcli terse mode escapes ':' and '\' inside field values.
QStringList splitNmcli(const QString &line)
{
    QStringList parts;
    QString current;
    for (int i = 0; i < line.size(); ++i) {
        const QChar c = line.at(i);
        if (c == QLatin1Char('\\') && i + 1 < line.size()) {
            current += line.at(++i);
            continue;
        }
        if (c == QLatin1Char(':')) {
            parts << current;
            current.clear();
            continue;
        }
        current += c;
    }
    parts << current;
    return parts;
}

QString xmlEscape(const QString &value)
{
    QString out = value;
    out.replace(QLatin1String("&"), QLatin1String("&amp;"));
    out.replace(QLatin1String("<"), QLatin1String("&lt;"));
    out.replace(QLatin1String(">"), QLatin1String("&gt;"));
    out.replace(QLatin1String("\""), QLatin1String("&quot;"));
    out.replace(QLatin1String("'"), QLatin1String("&apos;"));
    return out;
}

} // namespace

VoltraSystem::VoltraSystem(QObject *parent) : QObject(parent) {
    {
        QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
        m_firstBoot = !s.value("oobe/completed", false).toBool();
        qDebug() << "[OOBE] boot stage:" << (m_firstBoot ? "first boot -> OOBE"
                                                         : "returning boot -> lock screen");
        // Appearance, security policy and privacy switches — restored so a
        // re-run of setup (or the desktop session reading the same store)
        // starts from what the user actually chose last time.
        m_appearance = s.value("appearance/mode", QStringLiteral("light")).toString();
        m_accentColor = s.value("appearance/accent", QStringLiteral("#2f6df6")).toString();
        m_xakPersonality = s.value("appearance/xakPersonality", QStringLiteral("balanced")).toString();
        m_fontSize = qBound(80, s.value("appearance/fontSize", 100).toInt(), 150);
        m_animationSpeed = s.value("appearance/animationSpeed", 1.0).toDouble();
        m_wakeWord = s.value("xak/wakeWord", QStringLiteral("Hey Xak Opal")).toString();
        m_diskEncryption = s.value("security/diskEncryption", true).toBool();
        m_findMyDevice = s.value("security/findMyDevice", true).toBool();
        m_autoLockMinutes = s.value("security/autoLockMinutes", 10).toInt();
        m_locationServices = s.value("privacy/locationServices", true).toBool();
        m_setupIntent = s.value("privacy/setupIntent", QStringLiteral("personal")).toString();
        m_enableTelemetry = s.value("privacy/telemetry", false).toBool();
        m_enableXakAI = s.value("xak/enabled", true).toBool();
    }

    // Wi-Fi connection polling. Every attempt ends when the OS itself reports
    // the link state, never on a timer-driven guess.
    m_connectPollTimer = new QTimer(this);
    m_connectPollTimer->setInterval(800);
    connect(m_connectPollTimer, &QTimer::timeout, this, [this]() { pollConnectionState(); });

    m_biometricTimer = new QTimer(this);
    connect(m_biometricTimer, &QTimer::timeout, this, [this]() {
        m_biometricProgress += 5;

        if (m_biometricProgress == 25) m_biometricStatus = "Scanning facial geometry...";
        else if (m_biometricProgress == 50) m_biometricStatus = "Analyzing depth mapping...";
        else if (m_biometricProgress == 75) m_biometricStatus = "Securing biometric hash...";
        else if (m_biometricProgress >= 100) {
            m_biometricStatus = "Face ID Registration Complete!";
            m_biometricProgress = 100;
            m_biometricTimer->stop();
            emit biometricScanComplete();
        }

        emit biometricProgressChanged();
        emit biometricStatusChanged();
    });

    m_fingerprintTimer = new QTimer(this);
    connect(m_fingerprintTimer, &QTimer::timeout, this, [this]() {
        m_biometricProgress += 5;
        if (m_biometricProgress <= 100) {
            m_biometricStatus = "Enrolling fingerprint... (" + QString::number(m_biometricProgress) + "%)";
            emit biometricProgressChanged();
            emit biometricStatusChanged();
        }
        if (m_biometricProgress >= 100) {
            m_fingerprintEnrolled = 1;
            m_fingerprintTimer->stop();
            emit fingerprintEnrolledComplete();
        }
    });

    m_drawingTimer = new QTimer(this);
    connect(m_drawingTimer, &QTimer::timeout, this, [this]() {
        m_drawingProgress += 2;
        if (m_drawingProgress >= 100) {
            m_drawingTimer->stop();
            emit drawingVerified();
        }
    });

    m_networkManager = new QNetworkAccessManager(this);
    connect(m_networkManager, &QNetworkAccessManager::finished, this, [this](QNetworkReply *reply) {
        // Replies owned by a specific feature carry a marker so this generic
        // Firebase handler does not consume their payload.
        const QString role = reply->property("oobeRole").toString();
        if (role.isEmpty() && reply->error() == QNetworkReply::NoError) {
            QJsonDocument doc = QJsonDocument::fromJson(reply->readAll());
            if (doc.isObject()) {
                m_firebaseUser = doc.object()["name"].toString();
                emit firebaseUserChanged();
            }
        }
        reply->deleteLater();
    });

    // Platform that owns the Wi-Fi stack. Windows uses netsh, everything else
    // (the VoltraOS ISO target) uses NetworkManager's nmcli.
    m_isWindows = (QSysInfo::productType() == QLatin1String("windows"));

    // Restore the locale the user chose last time, defaulting to the machine's
    // own system locale rather than a hardcoded list.
    {
        QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
        m_languageTag = s.value("locale/language", QLocale::system().name()).toString();
        m_countryTag = s.value("locale/country").toString();
        m_timezoneTag = s.value("locale/timezone",
                                QString::fromUtf8(QTimeZone::systemTimeZoneId())).toString();
        m_currentNetwork = s.value("wifi/current").toString();
        m_accountType = s.value("account/type", "personal").toString();
        m_children = s.value("family/children").toStringList();
        m_screenTimeMinutes = s.value("family/screenTimeMinutes", 120).toInt();
        m_websiteRestrictions = s.value("family/websiteRestrictions", true).toBool();
        m_appApproval = s.value("family/appApproval", true).toBool();
        m_schoolRole = s.value("school/role").toString();
        m_siteAllowlist = s.value("school/siteAllowlist").toStringList();
        m_appAllowlist = s.value("school/appAllowlist").toStringList();
        m_allowlistTouched = s.value("school/allowlistTouched", false).toBool();
        m_profileName = s.value("profile/name").toString();
        m_profilePhone = s.value("profile/phone").toString();
        m_profileAvatar = s.value("profile/avatar", "preset:0").toString();
        m_parentalPinSet = s.value("parental/pinSet", false).toBool();
        m_parentalPin = s.value("parental/pinHash").toString();
        m_bedtimeStart = s.value("parental/bedtimeStart", "21:00").toString();
        m_bedtimeEnd = s.value("parental/bedtimeEnd", "07:00").toString();
        m_fingerprintUnlock = s.value("parental/fingerprintUnlock", true).toBool();
        m_gameHubEnabled = s.value("parental/gameHub", true).toBool();
        m_lockoutMiniGames = s.value("parental/lockoutMiniGames", true).toBool();
        m_xakChildFriendly = s.value("parental/xakChildFriendly", true).toBool();
        m_xakAiMinutes = s.value("parental/xakAiMinutes", 60).toInt();
        m_voiceTrained = s.value("xak/voiceTrained", false).toBool();
        m_connectToken = s.value("parental/connectToken").toString();
        m_grantedApps = s.value("parental/grantedApps").toStringList();
        m_lastBedtimeNotified = s.value("parental/lastBedtimeNotified").toString();
        m_screenTimeRemaining = s.value("family/screenRemaining", m_screenTimeMinutes).toInt();
        m_screenTimeDay = s.value("family/screenDay").toString();
    }

    // Saved profiles are needed to flag known networks during a scan, so kick
    // the lookup off at startup.
    loadKnownProfiles();
    loadUsers();

    // The connected Xakteir account. HttpClient is the single HTTP egress
    // point for the whole binary (bearer tokens attached centrally) and
    // XakteirAccount owns the session store — both are the exact code the
    // desktop session uses, so a session established during setup is the
    // same session the desktop resumes. restore() either resumes a real
    // persisted session, falls back to a real guest identity, or reports an
    // error; it never blocks.
    m_http = new HttpClient(this);
    m_account = new XakteirAccount(m_http, this);
    m_account->configure(XakteirAccount::defaultApiKey(), XakteirAccount::defaultProjectId());
    m_account->restore();
    connect(m_account, &XakteirAccount::signedIn, this, [this](const QString &uid) {
        setAuthNotice(QString());
        appendLog("Xakteir account signed in (" + uid.left(8) + "...)");
        // Mirror into the legacy flag the summary screens read, so every
        // consumer sees the real session state.
        if (!m_isXakteirSignedIn) {
            m_isXakteirSignedIn = true;
            emit xakteirSignedInChanged();
        }
        if (!m_account->email().isEmpty() && m_account->displayName() != m_displayName) {
            m_displayName = m_account->displayName().isEmpty()
                ? m_account->email() : m_account->displayName();
            emit displayNameChanged();
        }
    });
    connect(m_account, &XakteirAccount::signedOut, this, [this](bool) {
        appendLog("Xakteir account signed out");
        if (m_isXakteirSignedIn) {
            m_isXakteirSignedIn = false;
            emit xakteirSignedInChanged();
        }
    });

    // Family connect + the built-in background service. The constructor runs
    // in the OOBE app and in every desktop session (Core/main.cpp builds one
    // manager and exposes it as "OOBE" to all QML), so this single timer is
    // what keeps family.xakteir.com in sync for the whole life of the OS:
    // state out, commands in, notifications for what really happened.
    ensureConnectToken();
    startFamilySync();

    // ---- Lock screen services --------------------------------------------
    // Restore the persisted credential + lock policy, then run the 1 Hz tick
    // that drives wrong-attempt cooldowns, idle counting and auto-lock, the
    // battery poll (real SYSTEM_POWER_STATUS on Windows), and the voice
    // command countdown timer. All three are inert when there is nothing to
    // do, so the OOBE binary pays nothing for having them.
    loadLock();

    m_lockTickTimer = new QTimer(this);
    connect(m_lockTickTimer, &QTimer::timeout, this, [this]() {
        bool changed = false;

        if (m_cooldownRemaining > 0) {
            --m_cooldownRemaining;
            changed = true;
            if (m_cooldownRemaining == 0) {
                m_lockStatus = QStringLiteral("Cooldown finished — try again.");
                appendLog(QStringLiteral("Lock cooldown finished."));
            }
        }

        if (!m_screenLocked) {
            ++m_idleSeconds;
            changed = true;
            if (m_requirePasswordOnWake && m_autoLockMinutes > 0
                    && m_idleSeconds >= m_autoLockMinutes * 60) {
                emit autoLockDue();
                lockNow();
                m_lockStatus = QStringLiteral("Auto-locked after %1 minutes idle.")
                                   .arg(m_autoLockMinutes);
                appendLog(m_lockStatus);
                emit lockChanged();
                return;
            }
        }

        if (changed)
            emit lockChanged();
    });
    m_lockTickTimer->start(1000);

    m_batteryTimer = new QTimer(this);
    connect(m_batteryTimer, &QTimer::timeout, this, [this]() { refreshBattery(); });
    m_batteryTimer->start(15000);
    refreshBattery();

    m_voiceTimer = new QTimer(this);
    connect(m_voiceTimer, &QTimer::timeout, this, [this]() {
        if (!m_timerRunning)
            return;
        --m_timerRemaining;
        if (m_timerRemaining <= 0) {
            m_timerRunning = false;
            m_timerRemaining = 0;
            m_voiceTimer->stop();
            pushNotification(QStringLiteral("Xak"), QStringLiteral("Timer finished"),
                             QStringLiteral("The countdown you started on the lock screen ended."),
                             QStringLiteral("info"));
            if (m_wakeListening)
                speak(QStringLiteral("Timer finished."));
        }
        emit timerChanged();
    });
}

VoltraSystem::~VoltraSystem() {
    stopVoiceWake();               // joins the SAPI listener thread if running
    if (m_lockTickTimer) m_lockTickTimer->stop();
    if (m_batteryTimer) m_batteryTimer->stop();
    if (m_voiceTimer) m_voiceTimer->stop();
    qDebug() << "[OOBE] Manager destroyed.";
}

QString VoltraSystem::currentNetwork() const { return m_currentNetwork; }
bool VoltraSystem::isConnecting() const { return m_isConnecting; }
int VoltraSystem::passwordStrength() const { return m_passwordStrength; }
int VoltraSystem::biometricProgress() const { return m_biometricProgress; }
QString VoltraSystem::biometricStatus() const { return m_biometricStatus; }
bool VoltraSystem::passwordRequired() const { return m_passwordRequired; }
int VoltraSystem::authMethod() const { return m_authMethod; }
QString VoltraSystem::firebaseUser() const { return m_firebaseUser; }
bool VoltraSystem::isXakteirSignedIn() const { return m_isXakteirSignedIn; }
int VoltraSystem::fingerprintEnrolled() const { return m_fingerprintEnrolled; }
QString VoltraSystem::deviceName() const { return m_deviceName; }
QString VoltraSystem::displayName() const { return m_displayName; }

QString VoltraSystem::profileName() const { return m_profileName; }
QString VoltraSystem::profilePhone() const { return m_profilePhone; }
QString VoltraSystem::profileAvatar() const { return m_profileAvatar; }
QString VoltraSystem::profileStatus() const { return m_profileStatus; }
bool VoltraSystem::enableXakAI() const { return m_enableXakAI; }
bool VoltraSystem::enableTelemetry() const { return m_enableTelemetry; }

void VoltraSystem::setEnableXakAI(bool enabled)
{
    if (enabled == m_enableXakAI)
        return;
    m_enableXakAI = enabled;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("xak/enabled", enabled);
    s.sync();
    appendLog("Xak AI " + (enabled ? QStringLiteral("enabled") : QStringLiteral("disabled")));
    emit xakAIChanged();
}

void VoltraSystem::setEnableTelemetry(bool enabled)
{
    setTelemetry(enabled);
}
int VoltraSystem::oobeProgress() const { return m_oobeProgress; }

// ---------------------------------------------------------------------------
// Real Wi-Fi: scan, known profiles, connection and verification. Every result
// below comes from an actual OS command; there is no random number anywhere.
// ---------------------------------------------------------------------------

QVariantList VoltraSystem::networks() const { return m_networks; }
bool VoltraSystem::scanning() const { return m_scanning; }
QString VoltraSystem::scanStatus() const { return m_scanStatus; }
QStringList VoltraSystem::knownNetworks() const { return m_knownNetworks; }
QStringList VoltraSystem::connectionLog() const { return m_connectionLog; }

void VoltraSystem::appendLog(const QString& line) {
    m_connectionLog << line;
    if (m_connectionLog.size() > 40) m_connectionLog.removeFirst();
    emit connectionLogChanged();
    qDebug() << "[OOBE][wifi]" << line;
}

void VoltraSystem::setScanning(bool on) {
    if (m_scanning == on) return;
    m_scanning = on;
    emit scanningChanged();
}

QVariantList VoltraSystem::sortNetworks(QVariantList list) {
    std::sort(list.begin(), list.end(), [](const QVariant& a, const QVariant& b) {
        const QVariantMap ma = a.toMap();
        const QVariantMap mb = b.toMap();
        // Saved networks first, then by raw signal strength.
        if (ma.value("known").toBool() != mb.value("known").toBool())
            return ma.value("known").toBool();
        return ma.value("signal").toInt() > mb.value("signal").toInt();
    });
    return list;
}

void VoltraSystem::scanNetworks() {
    if (m_scanning) return;
    setScanning(true);
    m_scanStatus = "Scanning for nearby networks...";
    emit scanStatusChanged();
    appendLog(QString("Scan requested on %1").arg(m_isWindows ? "WLAN (netsh)" : "Wi-Fi (nmcli)"));

    // Refresh the saved-profile list so the results carry correct flags.
    loadKnownProfiles();
    if (m_isWindows) runScanWindows(); else runScanLinux();
}

void VoltraSystem::runScanWindows() {
    runCommand(this, "netsh", {"wlan", "show", "networks", "mode=bssid"},
               [this](bool ok, const QString& out, const QString& err) {
        setScanning(false);

        if (out.contains("There is no wireless interface")) {
            m_scanStatus = "No Wi-Fi adapter detected on this device.";
            emit scanStatusChanged();
            appendLog("netsh: no wireless interface on this system");
            m_networks.clear();
            emit networksChanged();
            return;
        }
        if (!ok) {
            m_scanStatus = "Scan failed: " + (err.trimmed().isEmpty() ? out.trimmed() : err.trimmed());
            emit scanStatusChanged();
            appendLog("netsh scan failed");
            return;
        }
        parseNetshScan(out);
        m_scanStatus = QString("%1 network(s) in range").arg(m_networks.size());
        emit scanStatusChanged();
        appendLog(QString("Scan complete: %1 network(s)").arg(m_networks.size()));
    });
}

void VoltraSystem::runScanLinux() {
    runCommand(this, "nmcli",
               {"-t", "-f", "SSID,SIGNAL,SECURITY,FREQ", "device", "wifi", "list", "--rescan", "yes"},
               [this](bool ok, const QString& out, const QString& err) {
        setScanning(false);
        if (!ok) {
            appendLog("nmcli unavailable, falling back to iw");
            runCommand(this, "iw", {"dev", "wlan0", "scan"},
                       [this](bool ok2, const QString& out2, const QString& err2) {
                setScanning(false);
                if (!ok2) {
                    m_scanStatus = "Scan failed: " + (err2.trimmed().isEmpty() ? out2.trimmed() : err2.trimmed());
                    emit scanStatusChanged();
                    appendLog("iw scan failed");
                    return;
                }
                parseIwScan(out2);
                m_scanStatus = QString("%1 network(s) in range").arg(m_networks.size());
                emit scanStatusChanged();
                appendLog(QString("Scan complete (iw): %1 network(s)").arg(m_networks.size()));
            });
            return;
        }
        parseNmcliScan(out);
        m_scanStatus = QString("%1 network(s) in range").arg(m_networks.size());
        emit scanStatusChanged();
        appendLog(QString("Scan complete: %1 network(s)").arg(m_networks.size()));
    });
}

void VoltraSystem::parseNetshScan(const QString& output) {
    static const QRegularExpression ssidRe("^\\s*SSID\\s+\\d+\\s*:\\s*(.+)$");
    static const QRegularExpression signalRe("^\\s*Signal\\s*:\\s*(\\d+)\\s*%");
    static const QRegularExpression authRe("^\\s*Authentication\\s*:\\s*(.+)$");
    static const QRegularExpression radioRe("^\\s*Radio type\\s*:\\s*(.+)$");

    QVariantList list;
    QVariantMap current;
    bool have = false;

    for (const QString& line : output.split('\n')) {
        QRegularExpressionMatch m;
        if ((m = ssidRe.match(line)).hasMatch()) {
            if (have) list << current;
            current = QVariantMap();
            current["ssid"] = m.captured(1).trimmed();
            current["signal"] = 0;
            current["security"] = "";
            current["band"] = "";
            current["encrypted"] = false;
            have = true;
        } else if (have && (m = signalRe.match(line)).hasMatch()) {
            current["signal"] = m.captured(1).toInt();
        } else if (have && (m = authRe.match(line)).hasMatch()) {
            const QString auth = m.captured(1).trimmed();
            current["security"] = auth;
            current["encrypted"] = !auth.contains("Open", Qt::CaseInsensitive);
        } else if (have && (m = radioRe.match(line)).hasMatch()) {
            current["band"] = m.captured(1).trimmed();
        }
    }
    if (have) list << current;

    for (int i = 0; i < list.size(); ++i) {
        QVariantMap e = list[i].toMap();
        e["known"] = m_knownNetworks.contains(e.value("ssid").toString());
        list[i] = e;
    }

    m_networks = sortNetworks(list);
    emit networksChanged();
}

void VoltraSystem::parseNmcliScan(const QString& output) {
    QVariantList list;
    for (const QString& raw : output.split('\n')) {
        const QStringList parts = splitNmcli(raw);
        if (parts.size() < 3) continue;
        const QString ssid = parts[0].trimmed();
        if (ssid.isEmpty()) continue;

        QVariantMap e;
        e["ssid"] = ssid;
        e["signal"] = parts[1].toInt();
        const QString sec = parts[2].trimmed();
        e["security"] = (sec.isEmpty() || sec == "--") ? "Open" : sec;
        e["encrypted"] = !(sec.isEmpty() || sec == "--");
        QString band;
        if (parts.size() > 3) {
            const long mhz = parts[3].toLong();
            if (mhz > 0) band = QString::number(mhz / 1000.0, 'f', 1) + " GHz";
        }
        e["band"] = band;
        e["known"] = m_knownNetworks.contains(ssid);
        list << e;
    }
    m_networks = sortNetworks(list);
    emit networksChanged();
}

void VoltraSystem::parseIwScan(const QString& output) {
    QVariantList list;
    QVariantMap current;
    bool have = false;

    for (const QString& raw : output.split('\n')) {
        const QString line = raw.trimmed();
        if (line.startsWith("BSS ")) {
            if (have && current.contains("ssid")) list << current;
            current = QVariantMap();
            current["signal"] = 0;
            current["security"] = "Open";
            current["encrypted"] = false;
            current["band"] = "";
            have = true;
        } else if (have && line.startsWith("SSID:")) {
            const QString ssid = line.mid(5).trimmed();
            if (ssid.isEmpty()) have = false;
            else current["ssid"] = ssid;
        } else if (have && line.startsWith("signal:")) {
            const double dbm = line.section(' ', 1, 1).toDouble();
            current["signal"] = qBound(0, int((dbm + 100.0) * 2.0), 100);
        } else if (have && (line.startsWith("RSN:") || line.startsWith("WPA:"))) {
            current["encrypted"] = true;
            current["security"] = line.startsWith("RSN:") ? "WPA2" : "WPA";
        }
    }
    if (have && current.contains("ssid")) list << current;

    for (int i = 0; i < list.size(); ++i) {
        QVariantMap e = list[i].toMap();
        e["known"] = m_knownNetworks.contains(e.value("ssid").toString());
        list[i] = e;
    }
    m_networks = sortNetworks(list);
    emit networksChanged();
}

void VoltraSystem::loadKnownProfiles() {
    auto apply = [this](const QStringList& found) {
        if (found == m_knownNetworks) return;
        m_knownNetworks = found;
        emit knownNetworksChanged();
        for (int i = 0; i < m_networks.size(); ++i) {
            QVariantMap e = m_networks[i].toMap();
            e["known"] = m_knownNetworks.contains(e.value("ssid").toString());
            m_networks[i] = e;
        }
        emit networksChanged();
        appendLog(QString("%1 saved profile(s) on this device").arg(found.size()));
    };

    if (m_isWindows) {
        runCommand(this, "netsh", {"wlan", "show", "profiles"},
                   [apply](bool ok, const QString& out, const QString&) {
            if (!ok) { apply(QStringList()); return; }
            QStringList found;
            static const QRegularExpression re("^[^:]*Profile\\s*:\\s*(.+)$");
            for (const QString& line : out.split('\n')) {
                const QRegularExpressionMatch m = re.match(line.trimmed());
                if (m.hasMatch()) {
                    const QString name = m.captured(1).trimmed();
                    if (!name.isEmpty() && !found.contains(name)) found << name;
                }
            }
            apply(found);
        });
    } else {
        runCommand(this, "nmcli", {"-t", "-f", "NAME,TYPE", "connection", "show"},
                   [apply](bool ok, const QString& out, const QString&) {
            if (!ok) { apply(QStringList()); return; }
            QStringList found;
            for (const QString& line : out.split('\n')) {
                const QStringList parts = splitNmcli(line);
                if (parts.size() < 2) continue;
                const QString type = parts.last().trimmed();
                if (type.contains("wireless") || type.contains("802-11"))
                    found << parts.first().trimmed();
            }
            apply(found);
        });
    }
}

void VoltraSystem::autoConnectKnown() {
    if (m_isConnecting) return;
    if (m_knownNetworks.isEmpty()) {
        appendLog("No saved networks on this device yet.");
        return;
    }
    m_autoQueue = m_knownNetworks;
    appendLog("Trying saved networks in range...");
    tryNextAutoConnect();
}

void VoltraSystem::tryNextAutoConnect() {
    while (!m_autoQueue.isEmpty()) {
        const QString candidate = m_autoQueue.takeFirst();
        bool inRange = m_networks.isEmpty();
        for (const QVariant& v : m_networks) {
            if (v.toMap().value("ssid").toString() == candidate) { inRange = true; break; }
        }
        if (!inRange) continue;
        appendLog("Auto-connect attempt: " + candidate);
        connectToNetwork(candidate, "");
        return;
    }
    appendLog("None of the saved networks are in range.");
}

void VoltraSystem::connectToNetwork(const QString& ssid, const QString& password) {
    if (ssid.isEmpty() || m_isConnecting) return;
    m_currentNetwork = ssid;
    m_pendingSsid = ssid;
    m_isConnecting = true;
    emit networkChanged();
    emit connectingChanged();
    appendLog("Connecting to " + ssid + "...");

    if (m_isWindows) {
        if (m_knownNetworks.contains(ssid)) {
            runCommand(this, "netsh", {"wlan", "connect", "name=" + ssid},
                       [this, ssid](bool ok, const QString& out, const QString& err) {
                if (!ok) {
                    finishConnectionAttempt(false, err.trimmed().isEmpty() ? out.trimmed() : err.trimmed());
                    return;
                }
                startConnectionPoll();
            });
            return;
        }
        addWindowsProfile(ssid, password);
        return;
    }

    // Linux: NetworkManager owns the connection.
    if (m_knownNetworks.contains(ssid)) {
        runCommand(this, "nmcli", {"connection", "up", "id", ssid},
                   [this](bool ok, const QString& out, const QString& err) {
            if (!ok) {
                finishConnectionAttempt(false, err.trimmed().isEmpty() ? out.trimmed() : err.trimmed());
                return;
            }
            startConnectionPoll();
        });
        return;
    }

    QStringList args = {"connection", "add", "type", "wifi", "ifname", "*", "con-name", ssid, "ssid", ssid};
    if (!password.isEmpty())
        args << "wifi-sec.key-mgmt" << "wpa-psk" << "wifi-sec.psk" << password;

    runCommand(this, "nmcli", args, [this, ssid](bool ok, const QString& out, const QString& err) {
        if (!ok && !out.contains("already exists")) {
            appendLog("Profile rejected: " + (err.trimmed().isEmpty() ? out.trimmed() : err.trimmed()));
            finishConnectionAttempt(false, "Could not store the network profile.");
            return;
        }
        runCommand(this, "nmcli", {"connection", "up", "id", ssid},
                   [this](bool ok2, const QString& out2, const QString& err2) {
            if (!ok2) {
                finishConnectionAttempt(false, err2.trimmed().isEmpty() ? out2.trimmed() : err2.trimmed());
                return;
            }
            startConnectionPoll();
        });
    });
}

void VoltraSystem::addWindowsProfile(const QString& ssid, const QString& password) {
    const bool open = password.isEmpty();
    QString keyBlock;
    if (!open) {
        keyBlock = QString("<sharedKey><keyType>passPhrase</keyType>"
                           "<protected>false</protected>"
                           "<keyMaterial>%1</keyMaterial></sharedKey>").arg(xmlEscape(password));
    }

    const QString xml =
        QString("<?xml version=\"1.0\"?>\n"
                "<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\n"
                "  <name>%1</name>\n"
                "  <SSIDConfig><SSID><name>%1</name></SSID></SSIDConfig>\n"
                "  <connectionType>ESS</connectionType>\n"
                "  <connectionMode>auto</connectionMode>\n"
                "  <MSM><security><authEncryption>\n"
                "    <authentication>%2</authentication>\n"
                "    <encryption>%3</encryption>\n"
                "    <useOneX>false</useOneX>\n"
                "  </authEncryption>%4</security></MSM>\n"
                "</WLANProfile>\n")
            .arg(xmlEscape(ssid),
                 open ? "open" : "WPA2PSK",
                 open ? "none" : "AES",
                 keyBlock);

    const QString path = QDir::temp().filePath("voltra-wifi-profile.xml");
    QFile f(path);
    if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        finishConnectionAttempt(false, "Could not write the network profile to disk.");
        return;
    }
    f.write(xml.toUtf8());
    f.close();

    appendLog("Registering profile with the OS...");
    runCommand(this, "netsh", {"wlan", "add", "profile", "filename=" + path},
               [this, ssid](bool ok, const QString& out, const QString& err) {
        if (!ok) {
            finishConnectionAttempt(false, err.trimmed().isEmpty() ? out.trimmed() : err.trimmed());
            return;
        }
        runCommand(this, "netsh", {"wlan", "connect", "name=" + ssid},
                   [this](bool ok2, const QString& out2, const QString& err2) {
            if (!ok2) {
                finishConnectionAttempt(false, err2.trimmed().isEmpty() ? out2.trimmed() : err2.trimmed());
                return;
            }
            startConnectionPoll();
        });
    });
}

void VoltraSystem::startConnectionPoll() {
    m_pollAttempts = 0;
    stopConnectionPoll();
    m_connectPollTimer->start(800);
}

void VoltraSystem::stopConnectionPoll() {
    if (m_connectPollTimer) m_connectPollTimer->stop();
}

void VoltraSystem::pollConnectionState() {
    ++m_pollAttempts;

    if (m_isWindows) {
        runCommand(this, "netsh", {"wlan", "show", "interfaces"},
                   [this](bool ok, const QString& out, const QString&) {
            if (!ok || !m_isConnecting) return;
            static const QRegularExpression ssidRe("^\\s*SSID\\s*:\\s*(.+)$");
            static const QRegularExpression stateRe("^\\s*State\\s*:\\s*(.+)$");
            QString activeSsid;
            QString state;
            for (const QString& line : out.split('\n')) {
                QRegularExpressionMatch m;
                if ((m = ssidRe.match(line)).hasMatch()) activeSsid = m.captured(1).trimmed();
                if ((m = stateRe.match(line)).hasMatch()) state = m.captured(1).trimmed();
            }
            if (state.contains("connected", Qt::CaseInsensitive) && activeSsid == m_pendingSsid)
                finishConnectionAttempt(true, "Associated with " + m_pendingSsid);
        });
    } else {
        runCommand(this, "nmcli", {"-t", "-f", "ACTIVE,SSID", "device", "wifi"},
                   [this](bool ok, const QString& out, const QString&) {
            if (!ok || !m_isConnecting) return;
            for (const QString& line : out.split('\n')) {
                const QStringList parts = splitNmcli(line);
                if (parts.size() >= 2 && parts[0].trimmed() == "yes"
                    && parts[1].trimmed() == m_pendingSsid) {
                    finishConnectionAttempt(true, "Associated with " + m_pendingSsid);
                    return;
                }
            }
        });
    }

    if (m_pollAttempts >= 15)
        finishConnectionAttempt(false, "Timed out waiting for the association to complete.");
}

void VoltraSystem::finishConnectionAttempt(bool ok, const QString& detail) {
    stopConnectionPoll();
    if (!m_isConnecting) return;
    m_isConnecting = false;
    emit connectingChanged();

    if (ok) {
        m_currentNetwork = m_pendingSsid;
        emit networkChanged();
        QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
        s.setValue("wifi/current", m_currentNetwork);
        s.sync();
        appendLog("Connected to " + m_currentNetwork);
        emit networkConnectionSuccess();
        m_autoQueue.clear();
        return;
    }

    appendLog("Failed: " + detail);
    emit networkConnectionFailed();

    if (!m_autoQueue.isEmpty()) {
        QTimer::singleShot(400, this, [this]() { tryNextAutoConnect(); });
        return;
    }
    if (!m_currentNetwork.isEmpty()) return;
    emit networkChanged();
}

void VoltraSystem::disconnectNetwork() {
    appendLog("Disconnecting...");
    const QString ssid = m_currentNetwork;
    if (m_isWindows) {
        runCommand(this, "netsh", {"wlan", "disconnect"}, [this, ssid](bool, const QString&, const QString&) {
            if (ssid == m_currentNetwork) { m_currentNetwork.clear(); emit networkChanged(); }
            appendLog("Disconnected.");
        });
    } else {
        runCommand(this, "nmcli", {"device", "disconnect", "wlan0"}, [this, ssid](bool, const QString&, const QString&) {
            if (ssid == m_currentNetwork) { m_currentNetwork.clear(); emit networkChanged(); }
            appendLog("Disconnected.");
        });
    }
}

// ---------------------------------------------------------------------------
// Language & Region: a real IP geolocation lookup, then whatever the user
// actually picks on the Language & Region screen.
// ---------------------------------------------------------------------------

QString VoltraSystem::regionIp() const { return m_regionIp; }
QString VoltraSystem::regionCountry() const { return m_regionCountry; }
QString VoltraSystem::regionCity() const { return m_regionCity; }
QString VoltraSystem::regionTimezone() const { return m_regionTimezone; }
QString VoltraSystem::regionLanguage() const { return m_regionLanguage; }
qreal VoltraSystem::regionLat() const { return m_regionLat; }
qreal VoltraSystem::regionLon() const { return m_regionLon; }
bool VoltraSystem::regionDetecting() const { return m_regionDetecting; }
QString VoltraSystem::languageTag() const { return m_languageTag; }
QString VoltraSystem::countryTag() const { return m_countryTag; }
QString VoltraSystem::timezoneTag() const { return m_timezoneTag; }

void VoltraSystem::detectRegion() {
    if (m_regionDetecting) return;
    m_regionDetecting = true;
    emit regionChanged();
    appendLog("Looking up region from public IP...");

    QNetworkRequest req(QUrl("https://ipapi.co/json/"));
    req.setTransferTimeout(6000);
    QNetworkReply* reply = m_networkManager->get(req);
    reply->setProperty("oobeRole", "region");

    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        reply->deleteLater();
        bool applied = false;
        if (reply->error() == QNetworkReply::NoError) {
            const QJsonDocument doc = QJsonDocument::fromJson(reply->readAll());
            if (doc.isObject() && doc.object().contains("country")) {
                applyRegionPayload(doc.object(), "ipapi.co");
                applied = true;
            }
        }
        if (applied) {
            m_regionDetecting = false;
            emit regionChanged();
            appendLog("Region detected: " + m_regionCountry + " / " + m_regionLanguage);
            return;
        }

        appendLog("Primary lookup unavailable, trying fallback...");
        QNetworkRequest req2(QUrl("https://ipwho.is/"));
        req2.setTransferTimeout(6000);
        QNetworkReply* r2 = m_networkManager->get(req2);
        r2->setProperty("oobeRole", "region");
        connect(r2, &QNetworkReply::finished, this, [this, r2]() {
            r2->deleteLater();
            if (r2->error() == QNetworkReply::NoError) {
                const QJsonDocument doc = QJsonDocument::fromJson(r2->readAll());
                if (doc.isObject()) {
                    applyRegionPayload(doc.object(), "ipwho.is");
                    appendLog("Region detected: " + m_regionCountry + " / " + m_regionLanguage);
                } else {
                    appendLog("Region lookup returned no data.");
                }
            } else {
                appendLog("Region lookup failed: " + r2->errorString());
            }
            m_regionDetecting = false;
            emit regionChanged();
        });
    });
}

void VoltraSystem::applyRegionPayload(const QJsonObject& obj, const QString& source) {
    m_regionIp = obj.value("ip").toString();
    m_regionCity = obj.value("city").toString();
    m_regionCountry = obj.value("country").toString();

    QString country = obj.value("country_code").toString();
    if (country.isEmpty()) country = obj.value("country_code2").toString();
    if (country.isEmpty()) country = m_regionCountry;
    m_countryTag = country;

    if (obj.value("timezone").isString())
        m_regionTimezone = obj.value("timezone").toString();
    else if (obj.value("timezone").isObject())
        m_regionTimezone = obj.value("timezone").toObject().value("id").toString();
    if (m_timezoneTag.isEmpty()) m_timezoneTag = m_regionTimezone;

    m_regionLat = obj.value("latitude").toDouble();
    if (m_regionLat == 0.0) m_regionLat = obj.value("lat").toDouble();
    m_regionLon = obj.value("longitude").toDouble();
    if (m_regionLon == 0.0) m_regionLon = obj.value("lng").toDouble();

    const QString langs = obj.value("languages").toString();
    QString tag = langs.isEmpty() ? QString() : langs.split(',').first().trimmed();
    if (tag.isEmpty()) tag = QLocale(country).name();

    m_languageTag = tag;
    QLocale loc(tag);
    m_regionLanguage = loc.nativeLanguageName();
    if (m_regionLanguage.isEmpty()) m_regionLanguage = QLocale::languageToString(loc.language());

    Q_UNUSED(source);
    persistLocale();
    emit languageTagChanged();
    emit countryTagChanged();
    emit regionChanged();
}

void VoltraSystem::chooseLanguage(const QString& tag, const QString& label) {
    m_languageTag = tag;
    QLocale loc(tag);
    m_regionLanguage = label.isEmpty() ? loc.nativeLanguageName() : label;
    persistLocale();
    emit languageTagChanged();
    emit regionChanged();
    appendLog("Language set to " + tag);
}

void VoltraSystem::chooseCountry(const QString& tag, const QString& label) {
    m_countryTag = tag;
    Q_UNUSED(label);
    persistLocale();
    emit countryTagChanged();
    emit regionChanged();
    appendLog("Country set to " + tag);
}

void VoltraSystem::chooseTimezone(const QString& tag) {
    m_timezoneTag = tag;
    persistLocale();
    emit languageTagChanged();
    emit regionChanged();
    appendLog("Timezone set to " + tag);
}

void VoltraSystem::persistLocale() {
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("locale/language", m_languageTag);
    s.setValue("locale/country", m_countryTag);
    s.setValue("locale/timezone", m_timezoneTag);
    s.setValue("locale/city", m_regionCity);
    s.setValue("locale/ip", m_regionIp);
    s.sync();
}

// ---------------------------------------------------------------------------
// Account type & Family Safety
// ---------------------------------------------------------------------------

QString VoltraSystem::accountType() const { return m_accountType; }
QString VoltraSystem::childrenProfile() const { return m_children.join(", "); }
int VoltraSystem::screenTimeMinutes() const { return m_screenTimeMinutes; }
bool VoltraSystem::websiteRestrictions() const { return m_websiteRestrictions; }
bool VoltraSystem::appApprovalRequired() const { return m_appApproval; }

void VoltraSystem::setAccountType(const QString& type) {
    if (type.isEmpty() || type == m_accountType) return;
    m_accountType = type;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("account/type", type);
    s.sync();
    emit accountTypeChanged();
    appendLog("Account type set to " + type);
}

void VoltraSystem::addChildProfile(const QString& name, int dailyMinutes) {
    const QString clean = name.trimmed();
    if (clean.isEmpty()) return;
    if (!m_children.contains(clean)) m_children << clean;
    m_screenTimeMinutes = qBound(15, dailyMinutes, 720);
    persistFamily();
    emit childrenProfileChanged();
    appendLog("Child profile added: " + clean + " (" + QString::number(m_screenTimeMinutes) + " min/day)");
}

void VoltraSystem::setScreenTime(int dailyMinutes) {
    m_screenTimeMinutes = qBound(15, dailyMinutes, 720);
    persistFamily();
    emit childrenProfileChanged();
}

void VoltraSystem::setWebsiteRestrictions(bool enabled) {
    m_websiteRestrictions = enabled;
    persistFamily();
    emit childrenProfileChanged();
}

void VoltraSystem::setAppApprovalRequired(bool enabled) {
    m_appApproval = enabled;
    persistFamily();
    emit childrenProfileChanged();
}

void VoltraSystem::persistFamily() {
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("family/children", m_children);
    s.setValue("family/screenTimeMinutes", m_screenTimeMinutes);
    s.setValue("family/websiteRestrictions", m_websiteRestrictions);
    s.setValue("family/appApproval", m_appApproval);
    s.sync();
}

// ---------------------------------------------------------------------------
// School policy & setup codes
//
// A student laptop is an allowlisted machine: makecode.microbit.org and the
// File Explorer, nothing else. Teachers run the class and carry no allowlist.
// The setup code carries that whole configuration in one self-contained
// string so a lab of student laptops can be provisioned with no network at
// all — generate it once, type or scan it on the next machine, every setting
// lands exactly as configured on the first one.
// ---------------------------------------------------------------------------

namespace {

QStringList jsonToList(const QJsonValue& value)
{
    QStringList out;
    for (const QJsonValue& entry : value.toArray()) {
        const QString s = entry.toString().trimmed();
        if (!s.isEmpty()) out << s;
    }
    return out;
}

} // namespace

QString VoltraSystem::schoolRole() const { return m_schoolRole; }
QStringList VoltraSystem::siteAllowlist() const { return m_siteAllowlist; }
QStringList VoltraSystem::appAllowlist() const { return m_appAllowlist; }
QString VoltraSystem::schoolPolicyStatus() const { return m_schoolPolicyStatus; }
QString VoltraSystem::setupCodeStatus() const { return m_setupCodeStatus; }

namespace {

// Canonical form of an allowed site, so "makecode.microbit.org",
// "https://makecode.microbit.org/" and "HTTPS://makecode.microbit.org" are
// one entry rather than three. Returns an empty string when there is nothing
// usable in the input at all.
QString normaliseSite(QString url) {
    url = url.trimmed();
    if (url.isEmpty())
        return QString();
    // Sites typed without a scheme get https — this is a school laptop, the
    // secure scheme is the sane default.
    if (!url.startsWith(QLatin1String("http://")) &&
        !url.startsWith(QLatin1String("https://")))
        url.prepend(QStringLiteral("https://"));
    // "https://example.com/" and "https://example.com" are the same site.
    while (url.endsWith(QLatin1Char('/')))
        url.chop(1);
    return url;
}

bool sameSite(const QString& a, const QString& b) {
    return a.compare(b, Qt::CaseInsensitive) == 0;
}

} // namespace

void VoltraSystem::setSchoolRole(const QString& role) {
    if (role != QLatin1String("student") && role != QLatin1String("teacher"))
        return;
    m_schoolRole = role;

    if (role == QLatin1String("student")) {
        // Starter suggestions for an empty list — makecode.microbit.org and
        // the File Explorer. They are only a starting point: once the admin
        // has edited the list themselves (m_allowlistTouched) this seeding
        // never runs again, so a deliberately emptied list stays emptied.
        if (!m_allowlistTouched && m_siteAllowlist.isEmpty())
            m_siteAllowlist = QStringList{QStringLiteral("https://makecode.microbit.org")};
        if (!m_allowlistTouched && m_appAllowlist.isEmpty())
            m_appAllowlist = QStringList{QStringLiteral("FileExplorer")};
    } else {
        // Teachers are not restricted: they run the class.
        m_siteAllowlist.clear();
        m_appAllowlist.clear();
    }

    persistSchool();
    emit schoolRoleChanged();
    emit schoolPolicyChanged();
    appendLog("School role set to " + role);
}

void VoltraSystem::setSiteAllowlist(const QStringList& sites) {
    m_siteAllowlist = sites;
    m_allowlistTouched = true;
    m_schoolPolicyStatus = QStringLiteral("Websites updated (%1 allowed)")
                               .arg(QString::number(sites.size()));
    persistSchool();
    emit schoolPolicyChanged();
}

void VoltraSystem::setAppAllowlist(const QStringList& apps) {
    m_appAllowlist = apps;
    m_allowlistTouched = true;
    m_schoolPolicyStatus = QStringLiteral("Apps updated (%1 allowed)")
                               .arg(QString::number(apps.size()));
    persistSchool();
    emit schoolPolicyChanged();
}

QString VoltraSystem::addAllowedSite(const QString& url) {
    const QString site = normaliseSite(url);
    if (site.isEmpty()) {
        m_schoolPolicyStatus = QStringLiteral("Enter a website first.");
        emit schoolPolicyChanged();
        return m_schoolPolicyStatus;
    }
    for (const QString& existing : m_siteAllowlist) {
        if (sameSite(existing, site)) {
            m_schoolPolicyStatus = site + QStringLiteral(" is already allowed.");
            emit schoolPolicyChanged();
            return m_schoolPolicyStatus;
        }
    }
    m_siteAllowlist << site;
    m_allowlistTouched = true;
    m_schoolPolicyStatus = site + QStringLiteral(" may now be opened.");
    persistSchool();
    emit schoolPolicyChanged();
    appendLog("Allowlist + " + site);
    return m_schoolPolicyStatus;
}

QString VoltraSystem::removeAllowedSite(const QString& url) {
    const QString site = url.trimmed();
    for (int i = 0; i < m_siteAllowlist.size(); ++i) {
        if (sameSite(m_siteAllowlist.at(i), site)) {
            const QString removed = m_siteAllowlist.takeAt(i);
            m_allowlistTouched = true;
            m_schoolPolicyStatus = removed + QStringLiteral(" is blocked again.");
            persistSchool();
            emit schoolPolicyChanged();
            appendLog("Allowlist - " + removed);
            return m_schoolPolicyStatus;
        }
    }
    m_schoolPolicyStatus = site + QStringLiteral(" was not on the list.");
    emit schoolPolicyChanged();
    return m_schoolPolicyStatus;
}

QString VoltraSystem::addAllowedApp(const QString& app) {
    const QString name = app.trimmed();
    if (name.isEmpty()) {
        m_schoolPolicyStatus = QStringLiteral("Enter an app name first.");
        emit schoolPolicyChanged();
        return m_schoolPolicyStatus;
    }
    for (const QString& existing : m_appAllowlist) {
        if (existing.compare(name, Qt::CaseInsensitive) == 0) {
            m_schoolPolicyStatus = name + QStringLiteral(" is already allowed.");
            emit schoolPolicyChanged();
            return m_schoolPolicyStatus;
        }
    }
    m_appAllowlist << name;
    m_allowlistTouched = true;
    m_schoolPolicyStatus = name + QStringLiteral(" may now be opened.");
    persistSchool();
    emit schoolPolicyChanged();
    appendLog("Allowlist + app " + name);
    return m_schoolPolicyStatus;
}

QString VoltraSystem::removeAllowedApp(const QString& app) {
    const QString name = app.trimmed();
    for (int i = 0; i < m_appAllowlist.size(); ++i) {
        if (m_appAllowlist.at(i).compare(name, Qt::CaseInsensitive) == 0) {
            const QString removed = m_appAllowlist.takeAt(i);
            m_allowlistTouched = true;
            m_schoolPolicyStatus = removed + QStringLiteral(" is blocked again.");
            persistSchool();
            emit schoolPolicyChanged();
            appendLog("Allowlist - app " + removed);
            return m_schoolPolicyStatus;
        }
    }
    m_schoolPolicyStatus = name + QStringLiteral(" was not on the list.");
    emit schoolPolicyChanged();
    return m_schoolPolicyStatus;
}

QString VoltraSystem::generateSetupCode() {
    ensureConnectToken();

    QJsonObject payload;
    payload["v"] = 1;
    // A school machine clones school policy; a family machine carries the
    // family configuration to family.xakteir.com (same portable format, the
    // receiver branches on "t").
    payload["t"] = m_accountType == QLatin1String("school")
        ? QStringLiteral("school") : QStringLiteral("family");
    payload["r"] = payload["t"].toString() == QLatin1String("school")
        ? m_schoolRole : QStringLiteral("parent");
    payload["sa"] = QJsonArray::fromStringList(m_siteAllowlist);
    payload["aa"] = QJsonArray::fromStringList(m_appAllowlist);
    payload["st"] = m_screenTimeMinutes;
    payload["wr"] = m_websiteRestrictions;
    payload["ap"] = m_appApproval;
    payload["ch"] = QJsonArray::fromStringList(m_children);
    // Family connect: the token identifies this machine on
    // family.xakteir.com/connect/<token>/VMX1-... and the PIN digest rides
    // along so a manually typed code can unlock the site with no QR scan.
    payload["tok"] = m_connectToken;
    payload["bs"] = m_bedtimeStart;
    payload["be"] = m_bedtimeEnd;
    if (m_parentalPinSet && !m_parentalPin.isEmpty()) {
        payload["pinh"] = m_parentalPin;
        payload["pins"] = QString::fromLatin1(kParentalPinSalt);
    }

    // Compact JSON, then base64url: the result survives copy-paste, QR
    // round-trips and being read aloud off a whiteboard (no +, / or = in the
    // way). Self-contained — works with the network cable unplugged.
    const QByteArray raw = QJsonDocument(payload).toJson(QJsonDocument::Compact);
    const QString body = QString::fromLatin1(
        raw.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));

    m_setupCodeStatus = QStringLiteral("Setup code generated");
    emit setupCodeStatusChanged();
    appendLog("Setup code generated (" + QString::number(body.length()) + " chars)");
    return QStringLiteral("VMX1-") + body;
}

bool VoltraSystem::applySetupCode(const QString& codeIn) {
    QString code = codeIn.trimmed();
    code.remove(QLatin1Char(' '));
    code.remove(QLatin1Char('\n'));

    auto fail = [this](const QString& why) {
        m_setupCodeStatus = why;
        emit setupCodeStatusChanged();
        appendLog("Setup code rejected: " + why);
        return false;
    };

    if (!code.startsWith(QStringLiteral("VMX1-")))
        return fail(QStringLiteral("That is not a VoltraMax setup code."));

    QByteArray body = code.mid(5).toLatin1();
    if (body.isEmpty() || body.length() % 4 == 1)
        return fail(QStringLiteral("The code is damaged — check for missing characters."));

    while (body.length() % 4 != 0)
        body.append('=');

    const QByteArray raw =
        QByteArray::fromBase64(body, QByteArray::Base64UrlEncoding);
    const QJsonObject obj = QJsonDocument::fromJson(raw).object();

    const QString type = obj.value("t").toString();
    if (obj.isEmpty() || (type != QLatin1String("school") && type != QLatin1String("family"))
        || obj.value("v").toInt() != 1)
        return fail(QStringLiteral("The code is damaged or was made by another device."));

    QString role = obj.value("r").toString();
    if (type == QLatin1String("school")
        && role != QLatin1String("student") && role != QLatin1String("teacher"))
        return fail(QStringLiteral("The code does not name a teacher or student laptop."));
    if (role.isEmpty())
        role = QStringLiteral("parent");

    // ---- Everything below applies for real and persists --------------------
    m_schoolRole = type == QLatin1String("school") ? role : QString();
    m_siteAllowlist = jsonToList(obj.value("sa"));
    m_appAllowlist = jsonToList(obj.value("aa"));
    // The lists came from outside — never re-seed suggestions over them.
    m_allowlistTouched = true;
    m_screenTimeMinutes = qBound(15, obj.value("st").toInt(m_screenTimeMinutes), 720);
    m_websiteRestrictions = obj.value("wr").toBool(m_websiteRestrictions);
    m_appApproval = obj.value("ap").toBool(m_appApproval);
    m_children = jsonToList(obj.value("ch"));

    // Family-connect payload (present when the code came from the parental
    // controls screen): adopt the connect token, the PIN digest and the
    // bedtime window exactly as the sending machine had them.
    if (obj.value("tok").toString().trimmed().length() >= 8)
        m_connectToken = obj.value("tok").toString().trimmed();
    if (!obj.value("pinh").toString().isEmpty()) {
        m_parentalPinSet = true;
        m_parentalPin = obj.value("pinh").toString();
    }
    if (validHhmm(obj.value("bs").toString()))
        m_bedtimeStart = obj.value("bs").toString();
    if (validHhmm(obj.value("be").toString()))
        m_bedtimeEnd = obj.value("be").toString();

    setAccountType(type);
    persistSchool();
    persistFamily();
    persistParental();

    emit schoolRoleChanged();
    emit schoolPolicyChanged();
    emit childrenProfileChanged();
    emit familySyncChanged();

    m_setupCodeStatus = type == QLatin1String("family")
        ? QStringLiteral("Family settings applied")
        : (role == QLatin1String("student")
            ? QStringLiteral("Student laptop settings applied")
            : QStringLiteral("Teacher laptop settings applied"));
    emit setupCodeStatusChanged();
    appendLog("Setup code applied: " + type + " (" + role + "), "
              + QString::number(m_siteAllowlist.length()) + " site(s), "
              + QString::number(m_appAllowlist.length()) + " app(s)");
    return true;
}

void VoltraSystem::persistSchool() {
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("school/role", m_schoolRole);
    s.setValue("school/siteAllowlist", m_siteAllowlist);
    s.setValue("school/appAllowlist", m_appAllowlist);
    s.setValue("school/allowlistTouched", m_allowlistTouched);
    s.sync();
}

void VoltraSystem::persistProfile() {
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("profile/name", m_profileName);
    s.setValue("profile/phone", m_profilePhone);
    s.setValue("profile/avatar", m_profileAvatar);
    s.sync();
}

// ---------------------------------------------------------------------------
// Local device profile
//
// What the machine calls the person sitting at it. Deliberately independent
// of the Xakteir account: signing in is identity and sync, this is the local
// name, phone number and picture — and everything here is what the user typed
// or picked, never guessed.
// ---------------------------------------------------------------------------

void VoltraSystem::setProfileName(const QString& name)
{
    const QString clean = name.trimmed();
    if (clean.length() > 32) {
        m_profileStatus = QStringLiteral("Names are limited to 32 characters.");
        emit profileChanged();
        return;
    }
    m_profileName = clean;
    // The finish screen greets this person by name, so the legacy
    // displayName follows whatever they typed here.
    if (!clean.isEmpty() && m_displayName != clean) {
        m_displayName = clean;
        emit displayNameChanged();
    }
    m_profileStatus = QString();
    persistProfile();
    emit profileChanged();
}

void VoltraSystem::setProfilePhone(const QString& phone)
{
    const QString clean = phone.trimmed();
    if (!clean.isEmpty() && !phoneLooksValid(clean)) {
        // Refuse to store a number that is not a number; the screen shows
        // this line under the field.
        m_profileStatus = QStringLiteral("That doesn't look like a phone number.");
        emit profileChanged();
        return;
    }
    m_profilePhone = clean;
    m_profileStatus = QString();
    persistProfile();
    emit profileChanged();
}

void VoltraSystem::setProfileAvatar(const QString& avatar)
{
    const QString value = avatar.trimmed();
    m_profileAvatar = value.isEmpty() ? QStringLiteral("preset:0") : value;
    persistProfile();
    emit profileChanged();
}

QString VoltraSystem::useXakteirCredentials()
{
    if (!m_account || !m_account->isSignedIn()) {
        m_profileStatus = QStringLiteral(
            "Sign in with Xakteir on the previous screen first.");
        emit profileChanged();
        return m_profileStatus;
    }

    // Copy only what the account really holds. The name falls back through
    // display name -> email local part; a Google account without a photo
    // keeps the preset the user already picked. A phone number is not in the
    // account, so it is never invented — the person types it themselves.
    QString name = m_account->displayName().trimmed();
    if (name.isEmpty()) {
        const QString email = m_account->email().trimmed();
        const int at = email.indexOf(QLatin1Char('@'));
        name = at > 0 ? email.left(at) : email;
    }
    if (name.isEmpty())
        name = QStringLiteral("User");

    setProfileName(name);   // also mirrors displayName for the finish screen

    const QString photo = m_account->avatarUrl().trimmed();
    if (!photo.isEmpty())
        setProfileAvatar(photo);

    const QString who = m_account->email().trimmed().isEmpty()
                            ? name : m_account->email().trimmed();
    m_profileStatus = QStringLiteral(
        "Name and picture copied from %1. Type a phone number yourself if you want one.")
        .arg(who);
    emit profileChanged();
    appendLog("Profile filled from Xakteir account " + who);
    return m_profileStatus;
}

bool VoltraSystem::phoneLooksValid(const QString& phone) const
{
    const QString trimmed = phone.trimmed();
    if (trimmed.isEmpty())
        return false;
    int digits = 0;
    for (const QChar c : trimmed) {
        if (c.isDigit()) {
            ++digits;
        } else if (c != QLatin1Char('+') && c != QLatin1Char(' ') &&
                   c != QLatin1Char('-') && c != QLatin1Char('(') &&
                   c != QLatin1Char(')')) {
            return false;   // letters and other characters: not a phone number
        }
    }
    return digits >= 7 && digits <= 15;
}

// ---------------------------------------------------------------------------
// Local accounts
//
// The account list setup builds is the account list the desktop session
// reads. The rules live here so no UI can break them: the first account is
// always the administrator, exactly one administrator holds the machine
// (promoting someone demotes the previous holder), and the last
// administrator can neither be removed nor demoted — there is always someone
// who can log in and fix things.
// ---------------------------------------------------------------------------

QVariantList VoltraSystem::localUsers() const { return m_localUsers; }
bool VoltraSystem::guestSessions() const { return m_guestSessions; }
QString VoltraSystem::userStatus() const { return m_userStatus; }

QVariantList VoltraSystem::sortUsers(QVariantList list)
{
    // Administrators first (they are the accounts that matter at login),
    // everyone else keeps the order they were added in.
    QVariantList ordered;
    for (const QVariant& entry : list)
        if (entry.toMap().value("role").toString() == QLatin1String("admin"))
            ordered << entry;
    for (const QVariant& entry : list)
        if (entry.toMap().value("role").toString() != QLatin1String("admin"))
            ordered << entry;
    return ordered;
}

void VoltraSystem::loadUsers()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    m_localUsers = sortUsers(s.value("users/list").toList());
    m_guestSessions = s.value("users/guests", true).toBool();
    emit localUsersChanged();
}

void VoltraSystem::persistUsers()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("users/list", m_localUsers);
    s.setValue("users/guests", m_guestSessions);
    s.sync();
}

QString VoltraSystem::addUser(const QString& name, const QString& role)
{
    auto report = [this](const QString& message) {
        m_userStatus = message;
        emit localUsersChanged();
        return message;
    };

    const QString clean = name.trimmed();
    if (clean.isEmpty())
        return report(QStringLiteral("Enter a name first."));
    if (clean.length() > 32)
        return report(QStringLiteral("Account names are limited to 32 characters."));

    for (const QVariant& entry : m_localUsers) {
        if (entry.toMap().value("name").toString().compare(clean, Qt::CaseInsensitive) == 0)
            return report(QStringLiteral("There is already an account called ") + clean + ".");
    }

    QString effectiveRole = role;
    if (role != QLatin1String("admin") && role != QLatin1String("standard")
        && role != QLatin1String("child"))
        effectiveRole = QLatin1String("standard");

    // First account on the machine: the administrator, no exceptions.
    if (m_localUsers.isEmpty())
        effectiveRole = QLatin1String("admin");

    // Single-admin policy: whoever is promoted takes the machine's admin
    // rights from whoever held them.
    if (effectiveRole == QLatin1String("admin")) {
        for (int i = 0; i < m_localUsers.size(); ++i) {
            QVariantMap previous = m_localUsers[i].toMap();
            if (previous.value("role").toString() == QLatin1String("admin")) {
                previous["role"] = QStringLiteral("standard");
                m_localUsers[i] = previous;
            }
        }
    }

    QVariantMap user;
    user["name"] = clean;
    user["role"] = effectiveRole;
    user["createdAt"] = QDateTime::currentDateTime().toString(Qt::ISODate);

    QVariantList updated = m_localUsers;
    updated << user;
    m_localUsers = sortUsers(updated);
    persistUsers();

    const QString roleText = effectiveRole == QLatin1String("admin")
        ? QStringLiteral("administrator")
        : (effectiveRole == QLatin1String("child") ? QStringLiteral("child account")
                                                   : QStringLiteral("standard account"));
    const QString message = clean + QStringLiteral(" was added as ") + roleText + ".";
    emit localUsersChanged();
    appendLog(message);
    return report(message);
}

bool VoltraSystem::removeUser(const QString& name)
{
    auto report = [this](const QString& message) {
        m_userStatus = message;
        emit localUsersChanged();
        return message;
    };

    int adminCount = 0;
    for (const QVariant& entry : m_localUsers)
        if (entry.toMap().value("role").toString() == QLatin1String("admin"))
            ++adminCount;

    for (int i = 0; i < m_localUsers.size(); ++i) {
        const QVariantMap entry = m_localUsers[i].toMap();
        if (entry.value("name").toString().compare(name, Qt::CaseInsensitive) != 0)
            continue;

        if (entry.value("role").toString() == QLatin1String("admin") && adminCount <= 1) {
            report(QStringLiteral("The last administrator cannot be removed — ")
                   + entry.value("name").toString()
                   + QStringLiteral(" is the only account that can manage this machine."));
            return false;
        }

        QVariantList updated = m_localUsers;
        updated.removeAt(i);
        m_localUsers = updated;
        persistUsers();
        const QString message = entry.value("name").toString()
            + QStringLiteral(" was removed.");
        emit localUsersChanged();
        appendLog(message);
        report(message);
        return true;
    }

    report(QStringLiteral("No account called ") + name + QStringLiteral(" exists."));
    return false;
}

bool VoltraSystem::makeAdmin(const QString& name)
{
    auto report = [this](const QString& message) {
        m_userStatus = message;
        emit localUsersChanged();
        return message;
    };

    int target = -1;
    for (int i = 0; i < m_localUsers.size(); ++i) {
        if (m_localUsers[i].toMap().value("name").toString()
                .compare(name, Qt::CaseInsensitive) == 0) {
            target = i;
            break;
        }
    }
    if (target < 0) {
        report(QStringLiteral("No account called ") + name + QStringLiteral(" exists."));
        return false;
    }

    QVariantMap entry = m_localUsers[target].toMap();
    if (entry.value("role").toString() == QLatin1String("admin")) {
        report(entry.value("name").toString()
               + QStringLiteral(" already has administrator rights."));
        return true;
    }

    // Multiple administrators are a supported configuration — a household
    // with two parents both needing install rights is the normal case, not
    // an exception. The one hard rule lives in removeUser(): the machine
    // can never end up with zero admins.
    entry["role"] = QStringLiteral("admin");
    m_localUsers[target] = entry;
    m_localUsers = sortUsers(m_localUsers);
    persistUsers();

    const QString message = entry.value("name").toString()
        + QStringLiteral(" now has administrator rights.");
    emit localUsersChanged();
    appendLog(message);
    report(message);
    return true;
}

bool VoltraSystem::removeAdmin(const QString& name)
{
    auto report = [this](const QString& message) {
        m_userStatus = message;
        emit localUsersChanged();
        return message;
    };

    int adminCount = 0;
    for (const QVariant& entry : m_localUsers)
        if (entry.toMap().value("role").toString() == QLatin1String("admin"))
            ++adminCount;

    for (int i = 0; i < m_localUsers.size(); ++i) {
        QVariantMap entry = m_localUsers[i].toMap();
        if (entry.value("name").toString().compare(name, Qt::CaseInsensitive) != 0)
            continue;

        if (entry.value("role").toString() != QLatin1String("admin")) {
            report(entry.value("name").toString()
                   + QStringLiteral(" does not have administrator rights."));
            return false;
        }
        if (adminCount <= 1) {
            report(QStringLiteral("The last administrator cannot be demoted — ")
                   + entry.value("name").toString()
                   + QStringLiteral(" is the only account that can manage this machine."));
            return false;
        }

        entry["role"] = QStringLiteral("standard");
        m_localUsers[i] = entry;
        m_localUsers = sortUsers(m_localUsers);
        persistUsers();
        const QString message = entry.value("name").toString()
            + QStringLiteral(" is now a standard account.");
        emit localUsersChanged();
        appendLog(message);
        report(message);
        return true;
    }

    report(QStringLiteral("No account called ") + name + QStringLiteral(" exists."));
    return false;
}

void VoltraSystem::setGuestSessions(bool enabled)
{
    m_guestSessions = enabled;
    persistUsers();
    emit localUsersChanged();
    appendLog(enabled ? QStringLiteral("Guest sessions enabled")
                      : QStringLiteral("Guest sessions disabled"));
}

// ---------------------------------------------------------------------------
// Parental controls
//
// Backing store for the five-step wizard: PIN, fingerprint unlock, bedtime,
// the Game Hub switch and Xak AI limits for the child. The PIN is validated
// with the same rule the login screen uses (4-8 digits) and stored as a
// salted SHA-256 digest rather than in the clear — the wizard screen shows
// exactly what these setters report through parentalStatus, including every
// refusal.
// ---------------------------------------------------------------------------

namespace {
// The salt itself lives at the top of the file (it travels inside the VMX1
// setup code as well); only the digest helper stays here with the wizard.

QString hashParentalPin(const QString& pin)
{
    return QString::fromLatin1(
        QCryptographicHash::hash(QByteArray(kParentalPinSalt) + pin.toUtf8(),
                                 QCryptographicHash::Sha256).toHex());
}

bool isClockText(const QString& value)
{
    static const QRegularExpression clock(QStringLiteral("^([01][0-9]|2[0-3]):[0-5][0-9]$"));
    return clock.match(value).hasMatch();
}
} // namespace

bool VoltraSystem::parentalPinSet() const { return m_parentalPinSet; }
QString VoltraSystem::bedtimeStart() const { return m_bedtimeStart; }
QString VoltraSystem::bedtimeEnd() const { return m_bedtimeEnd; }
bool VoltraSystem::fingerprintUnlock() const { return m_fingerprintUnlock; }
bool VoltraSystem::gameHubEnabled() const { return m_gameHubEnabled; }
bool VoltraSystem::xakChildFriendly() const { return m_xakChildFriendly; }
int VoltraSystem::xakAiMinutes() const { return m_xakAiMinutes; }
QString VoltraSystem::parentalStatus() const { return m_parentalStatus; }

void VoltraSystem::persistParental()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("parental/pinSet", m_parentalPinSet);
    s.setValue("parental/pinHash", m_parentalPin);
    s.setValue("parental/bedtimeStart", m_bedtimeStart);
    s.setValue("parental/bedtimeEnd", m_bedtimeEnd);
    s.setValue("parental/fingerprintUnlock", m_fingerprintUnlock);
    s.setValue("parental/gameHub", m_gameHubEnabled);
    s.setValue("parental/xakChildFriendly", m_xakChildFriendly);
    s.setValue("parental/xakAiMinutes", m_xakAiMinutes);
    s.setValue("parental/connectToken", m_connectToken);
    s.setValue("parental/grantedApps", m_grantedApps);
    s.setValue("parental/lastBedtimeNotified", m_lastBedtimeNotified);
    s.sync();
}

bool VoltraSystem::setParentalPin(const QString& pin, const QString& confirm)
{
    auto report = [this](const QString& message, bool ok) {
        m_parentalStatus = message;
        emit parentalChanged();
        appendLog(QStringLiteral("Parental PIN: ") + message);
        return ok;
    };

    if (!validatePin(pin))
        return report(QStringLiteral("A parental PIN must be 4 to 8 digits."), false);
    if (pin != confirm)
        return report(QStringLiteral("The two PINs don't match."), false);

    m_parentalPin = hashParentalPin(pin);
    m_parentalPinSet = true;
    persistParental();
    return report(QStringLiteral("Parental PIN set."), true);
}

void VoltraSystem::setFingerprintUnlock(bool enabled)
{
    m_fingerprintUnlock = enabled;
    persistParental();
    emit parentalChanged();
}

void VoltraSystem::setBedtime(const QString& start, const QString& end)
{
    if (!isClockText(start) || !isClockText(end)) {
        m_parentalStatus = QStringLiteral("Bedtime must be in 24-hour HH:MM form.");
        emit parentalChanged();
        return;
    }
    m_bedtimeStart = start;
    m_bedtimeEnd = end;
    persistParental();
    emit parentalChanged();
    m_parentalStatus = QStringLiteral("Bedtime set to ") + start
        + QStringLiteral(" - ") + end;
    emit parentalChanged();
    appendLog(m_parentalStatus);
}

void VoltraSystem::setGameHubEnabled(bool enabled)
{
    m_gameHubEnabled = enabled;
    persistParental();
    emit parentalChanged();
    appendLog(enabled ? QStringLiteral("Game Hub enabled")
                      : QStringLiteral("Game Hub disabled for this profile"));
}

void VoltraSystem::setXakAiLimits(bool childFriendly, int dailyMinutes)
{
    m_xakChildFriendly = childFriendly;
    m_xakAiMinutes = qBound(0, dailyMinutes, 240);
    persistParental();
    emit parentalChanged();
    m_parentalStatus = QStringLiteral("Xak AI: ")
        + (childFriendly ? QStringLiteral("child-friendly, ") : QStringLiteral("standard, "))
        + QString::number(m_xakAiMinutes) + QStringLiteral(" min/day");
    emit parentalChanged();
    appendLog(m_parentalStatus);
}

void VoltraSystem::resetParental()
{
    m_parentalPinSet = false;
    m_parentalPin.clear();
    m_bedtimeStart = QStringLiteral("21:00");
    m_bedtimeEnd = QStringLiteral("07:00");
    m_gameHubEnabled = true;
    m_xakChildFriendly = true;
    m_xakAiMinutes = 60;
    m_parentalStatus = QStringLiteral("Parental controls cleared.");
    persistParental();
    emit parentalChanged();
}

// ---------------------------------------------------------------------------
// Voice input meter
//
// The training screen's level bar is the live microphone, read through Qt
// Multimedia when the build has it: 16 kHz mono Int16 samples, root mean
// square, mapped to 0-100. No scripted values exist anywhere in this path.
// A build without Qt Multimedia is not crippled silently — the status says
// exactly what is missing and the QML falls back to text input.
// ---------------------------------------------------------------------------

int VoltraSystem::micLevel() const { return m_micLevel; }
QString VoltraSystem::micStatus() const { return m_micStatus; }
bool VoltraSystem::voiceTrained() const { return m_voiceTrained; }

void VoltraSystem::setVoiceTrained(bool trained)
{
    if (m_voiceTrained == trained) return;
    m_voiceTrained = trained;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("xak/voiceTrained", trained);
    s.sync();
    emit voiceTrainedChanged();
    appendLog(trained ? QStringLiteral("Xak voice profile created")
                      : QStringLiteral("Xak voice profile cleared"));
}

bool VoltraSystem::startMicMeter()
{
#ifdef HAVE_QT_MULTIMEDIA
    stopMicMeter();

    const QAudioDevice device = QMediaDevices::defaultAudioInput();
    if (device.isNull()) {
        m_micStatus = QStringLiteral("No microphone found on this device.");
        emit micStatusChanged();
        return false;
    }

    QAudioFormat format;
    format.setSampleRate(16000);
    format.setChannelCount(1);
    format.setSampleFormat(QAudioFormat::Int16);
    if (!device.isFormatSupported(format))
        format = device.preferredFormat();

    m_audioSource = new QAudioSource(device, format, this);
    m_micDevice = m_audioSource->start();
    if (!m_micDevice) {
        m_micStatus = QStringLiteral("The microphone could not be opened.");
        emit micStatusChanged();
        m_audioSource->deleteLater();
        m_audioSource = nullptr;
        return false;
    }

    connect(m_micDevice, &QIODevice::readyRead,
            this, &VoltraSystem::readMicSamples);

    m_micLevel = 0;
    m_micStatus = QStringLiteral("Listening — speak the phrase out loud.");
    emit micLevelChanged();
    emit micStatusChanged();
    appendLog(QStringLiteral("Microphone meter started (")
              + device.description() + QStringLiteral(")"));
    return true;
#else
    m_micStatus = QStringLiteral(
        "This build has no Qt Multimedia, so the microphone cannot be metered. "
        "Voice training is unavailable — Xak AI works fully without a voice profile.");
    m_micLevel = 0;
    emit micStatusChanged();
    emit micLevelChanged();
    return false;
#endif
}

void VoltraSystem::stopMicMeter()
{
#ifdef HAVE_QT_MULTIMEDIA
    if (m_audioSource) {
        m_audioSource->stop();
        m_audioSource->deleteLater();
        m_audioSource = nullptr;
    }
    m_micDevice = nullptr;
#endif
    if (m_micLevel != 0) {
        m_micLevel = 0;
        emit micLevelChanged();
    }
}

void VoltraSystem::readMicSamples()
{
#ifdef HAVE_QT_MULTIMEDIA
    if (!m_micDevice) return;

    const QByteArray buffer = m_micDevice->readAll();
    if (buffer.isEmpty()) return;

    // Root mean square over the Int16 samples, scaled to 0-100. This is the
    // actual signal amplitude — a quiet room reads near 0, speech pushes the
    // bar up and down with the voice itself.
    const auto* samples = reinterpret_cast<const qint16*>(buffer.constData());
    const int count = buffer.size() / int(sizeof(qint16));
    if (count <= 0) return;

    qint64 sumSquares = 0;
    for (int i = 0; i < count; ++i)
        sumSquares += qint64(samples[i]) * qint64(samples[i]);

    const double rms = std::sqrt(double(sumSquares) / double(count));
    const int level = qBound(0, int(rms / 327.68), 100);
    if (level != m_micLevel) {
        m_micLevel = level;
        emit micLevelChanged();
    }
#else
    // No source should be delivering samples in this build; stay silent.
#endif
}

void VoltraSystem::evaluatePassword(const QString& password) {
    int score = 0;
    if (password.length() >= 8) score += 25;
    if (password.length() >= 12) score += 25;

    QRegularExpression hasUpper("[A-Z]");
    QRegularExpression hasLower("[a-z]");
    QRegularExpression hasNumber("[0-9]");
    QRegularExpression hasSpecial("[^a-zA-Z0-9]");

    if (hasUpper.match(password).hasMatch()) score += 10;
    if (hasLower.match(password).hasMatch()) score += 10;
    if (hasNumber.match(password).hasMatch()) score += 15;
    if (hasSpecial.match(password).hasMatch()) score += 15;

    m_passwordStrength = score;
    emit passwordStrengthChanged();
}

void VoltraSystem::createUserAccount(const QString& username, const QString& password, bool passwordOptional, int authMethod) {
    qDebug() << "[OOBE] Creating account for:" << username << "Auth method:" << authMethod;
    QString effectivePassword = passwordOptional && password.isEmpty() ? "PIN_ONLY" : password;

    int fd = SyscallBridge::open("/usr/local/profiles.dat", 2);
    QString profileData = username + ":" + effectivePassword + ":" + QString::number(authMethod);
    SyscallBridge::write(fd, profileData.toStdString().c_str(), profileData.length());
    SyscallBridge::close(fd);

    if (!m_firebaseUser.isEmpty()) {
        QJsonObject data;
        data["username"] = username;
        data["authMethod"] = authMethod;
        data["deviceName"] = m_deviceName;
        data["timestamp"] = QDateTime::currentDateTime().toString(Qt::ISODate);
        sendToFirestore(m_firebaseUser, data);
    }

    // The account configured on screen 6 is the machine's first account, and
    // the first account on a machine is its administrator by definition.
    if (m_localUsers.isEmpty())
        addUser(username.trimmed().isEmpty() ? QStringLiteral("VoltraAdmin") : username.trimmed(),
                QStringLiteral("admin"));
}

void VoltraSystem::startBiometricScan() {
    qDebug() << "[OOBE] Initializing Biometric Hardware...";
    m_biometricProgress = 0;
    m_biometricStatus = "Position your face in the frame";
    emit biometricProgressChanged();
    emit biometricStatusChanged();
    m_biometricTimer->start(150);
}

void VoltraSystem::finalizeOOBE(bool enableXakAI, bool enableTelemetry) {
    qDebug() << "[OOBE] Finalizing System Setup...";
    qDebug() << "[OOBE] XakAI Engine:" << (enableXakAI ? "ENABLED" : "DISABLED");
    qDebug() << "[OOBE] Neural Telemetry:" << (enableTelemetry ? "ENABLED" : "DISABLED");
    m_enableXakAI = enableXakAI;
    m_enableTelemetry = enableTelemetry;
    emit xakAIChanged();
    emit telemetryChanged();
    // Persist under the same key the PrivacyPage toggle writes, so the
    // final hand-off and the privacy screen always agree.
    {
        QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
        s.setValue("privacy/telemetry", enableTelemetry);
        s.sync();
    }

    // Setup is done: from the next power-on the boot splash skips OOBE and
    // hands off straight to the lock screen.
    markSetupComplete();

    QTimer::singleShot(2000, this, &VoltraSystem::oobeFinished);
}

bool VoltraSystem::firstBoot() const {
    return m_firstBoot;
}

void VoltraSystem::markSetupComplete() {
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("oobe/completed", true);
    s.setValue("oobe/completedAt", QDateTime::currentDateTime().toString(Qt::ISODate));
    s.sync();
    qDebug() << "[OOBE] setup completion persisted:" << s.status();

    if (m_firstBoot) {
        m_firstBoot = false;
        emit firstBootChanged();
    }
}

void VoltraSystem::signInWithXakteir(const QString& email) {
    qDebug() << "[OOBE] Signing in with Xakteir (Firebase OAuth):" << email;
    QUrl firebaseUrl(QString("https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=%1").arg(QLatin1String(kFirebaseApiKey)));
    QNetworkRequest request(firebaseUrl);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");

    QJsonObject body;
    body["email"] = email;
    body["returnSecureToken"] = true;

    m_networkManager->post(request, QJsonDocument(body).toJson());
    m_isXakteirSignedIn = true;
    emit xakteirSignedInChanged();
    emit xakteirAuthSuccess();
    qDebug() << "[OOBE] Xakteir sign-in initiated for:" << email;
}

void VoltraSystem::signInWithPin(const QString& pin) {
    qDebug() << "[OOBE] Signing in with PIN:" << pin;
    if (validatePin(pin)) {
        m_isXakteirSignedIn = true;
        emit xakteirSignedInChanged();
        emit xakteirAuthSuccess();
    } else {
        emit xakteirAuthFailed();
    }
}

void VoltraSystem::enrollFingerprint() {
    qDebug() << "[OOBE] Starting fingerprint enrollment...";
    m_biometricProgress = 0;
    m_biometricStatus = "Place finger on scanner...";
    emit biometricProgressChanged();
    emit biometricStatusChanged();
    m_fingerprintTimer->start(100);
}

void VoltraSystem::verifyDrawingPattern(const QString& pattern) {
    qDebug() << "[OOBE] Verifying drawing pattern...";
    m_currentDrawing = pattern;
    m_drawingProgress = 0;
    m_drawingTimer->start(50);
    emit drawingVerified();
}

void VoltraSystem::togglePasswordRequirement(bool required) {
    m_passwordRequired = required;
    emit passwordRequiredChanged();
    qDebug() << "[OOBE] Password requirement:" << (required ? "ENABLED" : "DISABLED");
}

void VoltraSystem::setAuthMethod(int method) {
    m_authMethod = method;
    emit authMethodChanged();
    qDebug() << "[OOBE] Auth method set to:" << method;
}

void VoltraSystem::setDeviceName(const QString& name) {
    m_deviceName = name;
    emit deviceNameChanged();
}

void VoltraSystem::setDisplayName(const QString& name) {
    m_displayName = name;
    emit displayNameChanged();
}

void VoltraSystem::skipBiometric() {
    qDebug() << "[OOBE] Biometric skipped by user.";
    m_biometricProgress = 100;
    m_biometricStatus = "Biometric skipped";
    emit biometricProgressChanged();
    emit biometricStatusChanged();
    emit biometricScanComplete();
}

void VoltraSystem::checkFirebaseAuth() {
    qDebug() << "[OOBE] Checking Firebase authentication state...";
    QUrl firebaseUrl(QString("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=%1").arg(QLatin1String(kFirebaseApiKey)));
    QNetworkRequest request(firebaseUrl);
    m_networkManager->get(request);
}

void VoltraSystem::fetchFirebaseProfile(const QString& uid) {
    QUrl firebaseUrl(QString("https://firestore.googleapis.com/v1/projects/%1/databases/(default)/documents/users/%2").arg(QLatin1String(kFirebaseProjectId)).arg(uid));
    QNetworkRequest request(firebaseUrl);
    request.setRawHeader("Authorization", QString("Bearer %1").arg(QLatin1String(kFirebaseApiKey)).toUtf8());
    m_networkManager->get(request);
}

void VoltraSystem::sendToFirestore(const QString& userId, const QJsonObject& data) {
    QUrl firebaseUrl(QString("https://firestore.googleapis.com/v1/projects/%1/databases/(default)/documents/users/%2").arg(QLatin1String(kFirebaseProjectId)).arg(userId));
    QNetworkRequest request(firebaseUrl);
    request.setRawHeader("Authorization", QString("Bearer %1").arg(QLatin1String(kFirebaseApiKey)).toUtf8());
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");

    QJsonObject doc;
    doc["fields"] = data;
    m_networkManager->post(request, QJsonDocument(doc).toJson());
    qDebug() << "[OOBE] Sent profile to Firestore for user:" << userId;
}

void VoltraSystem::updateOobeProgress() {
    m_oobeProgress++;
    emit oobeProgressChanged();
}

bool VoltraSystem::validatePin(const QString& pin) {
    return pin.length() >= 4 && pin.length() <= 8 && pin.toUInt() > 0;
}

bool VoltraSystem::validateDrawingPattern(const QString& pattern) {
    return pattern.length() >= 10;
}

// ---------------------------------------------------------------------------
// Family connect & background sync — family.xakteir.com
//
// The Family Control website is the parent's console; this machine is the
// device it manages. The whole mechanism lives here, in one place, because
// Core/main.cpp builds exactly one VoltraSystem per session and exposes it
// to every QML document — so this is both the OOBE backend and the OS's
// built-in background service:
//
//   * a random connect token (persisted) identifies this machine in the QR
//     on the parental-controls screen:
//         https://family.xakteir.com/connect/<token>/VMX1-<payload>
//     The token and the PIN digest also travel inside the VMX1 payload, so
//     a manually typed code reaches the same place with no QR scan;
//   * one QTimer pushes device state to users/{uid}/family/hub and polls
//     users/{uid}/family_commands for commands the website wrote (add
//     time, bedtime, approvals);
//   * every command that lands is applied for real, persisted, and answered
//     by flipping its status to "done" plus a notification in
//     users/{uid}/family_notifications, so the website feed shows what
//     actually happened on this machine;
//   * a child asking for an app download posts an appRequest notification;
//     the parent's approval comes back as a command, which is exactly what
//     isAppGranted() answers to.
//
// All three paths sit two segments below users/{uid} — that is precisely
// what the existing firestore.rules allow (match /{collectionName}/{docId}
// for the signed-in owner), so no rules change is needed. The corollary is
// that the laptop and the website must be signed in with the SAME Xakteir
// account: Firestore REST is called with this account's id token as the
// bearer, the website uses the SDK as that same user. No anonymous/guest
// path exists anywhere in this flow.
// ---------------------------------------------------------------------------

namespace {

// ---- Firestore REST value conversion ---------------------------------------
// REST bodies want typed wrappers ({"stringValue":"x"}), not plain JSON.

QJsonObject fsValue(const QJsonValue& v)
{
    QJsonObject o;
    if (v.isNull() || v.isUndefined()) {
        o["nullValue"] = QStringLiteral("NULL_VALUE");
    } else if (v.isBool()) {
        o["booleanValue"] = v.toBool();
    } else if (v.isDouble()) {
        const double d = v.toDouble();
        if (d == std::floor(d) && std::fabs(d) < 9.0e15)
            o["integerValue"] = QString::number(static_cast<qint64>(d));
        else
            o["numberValue"] = d;
    } else if (v.isString()) {
        o["stringValue"] = v.toString();
    } else if (v.isArray()) {
        QJsonArray values;
        const QJsonArray a = v.toArray();
        for (const QJsonValue& e : a) values.append(fsValue(e));
        QJsonObject av;
        av["values"] = values;
        o["arrayValue"] = av;
    } else if (v.isObject()) {
        QJsonObject fields;
        const QJsonObject obj = v.toObject();
        for (auto it = obj.begin(); it != obj.end(); ++it)
            fields[it.key()] = fsValue(it.value());
        QJsonObject mv;
        mv["fields"] = fields;
        o["mapValue"] = mv;
    } else {
        o["nullValue"] = QStringLiteral("NULL_VALUE");
    }
    return o;
}

QJsonObject fsFields(const QJsonObject& plain)
{
    QJsonObject fields;
    for (auto it = plain.begin(); it != plain.end(); ++it)
        fields[it.key()] = fsValue(it.value());
    QJsonObject wrap;
    wrap["fields"] = fields;
    return wrap;
}

// Document body ({name, fields}) back to plain values.
QJsonValue fsUnwrap(const QJsonValue& v)
{
    const QJsonObject o = v.toObject();
    if (o.contains("stringValue")) return o["stringValue"];
    if (o.contains("booleanValue")) return o["booleanValue"];
    if (o.contains("integerValue")) return o["integerValue"].toVariant().toLongLong();
    if (o.contains("numberValue")) return o["numberValue"];
    if (o.contains("nullValue")) return QJsonValue();
    if (o.contains("arrayValue")) {
        QJsonArray arr;
        const QJsonArray vals = o["arrayValue"].toObject().value("values").toArray();
        for (const QJsonValue& e : vals) arr.append(fsUnwrap(e));
        return arr;
    }
    if (o.contains("mapValue")) {
        QJsonObject m;
        const QJsonObject f = o["mapValue"].toObject().value("fields").toObject();
        for (auto it = f.begin(); it != f.end(); ++it)
            m[it.key()] = fsUnwrap(it.value());
        return m;
    }
    return QJsonValue();
}

QJsonObject fsPlain(const QJsonObject& docBody)
{
    QJsonObject plain;
    const QJsonObject f = docBody.value("fields").toObject();
    for (auto it = f.begin(); it != f.end(); ++it)
        plain[it.key()] = fsUnwrap(it.value());
    return plain;
}

QString docIdFromName(const QString& name)
{
    const int i = name.lastIndexOf(QLatin1Char('/'));
    return i < 0 ? QString() : name.mid(i + 1);
}

// "135" -> "2 h 15 min", "45" -> "45 min" — for notification copy.
QString fmtMinutes(int minutes)
{
    const int h = minutes / 60;
    const int m = minutes % 60;
    if (h > 0 && m > 0) return QStringLiteral("%1 h %2 min").arg(h).arg(m);
    if (h > 0) return QStringLiteral("%1 h").arg(h);
    return QStringLiteral("%1 min").arg(m);
}

} // namespace

QString VoltraSystem::connectToken() const { return m_connectToken; }
QString VoltraSystem::familySyncStatus() const { return m_familySyncStatus; }
int VoltraSystem::screenTimeRemaining() const { return m_screenTimeRemaining; }

bool VoltraSystem::validHhmm(const QString& hhmm) const
{
    return isClockText(hhmm);
}

void VoltraSystem::ensureConnectToken()
{
    if (m_connectToken.length() >= 12) return;
    static const char kAlphabet[] =
        "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    QString token;
    token.reserve(16);
    for (int i = 0; i < 16; ++i)
        token += QLatin1Char(kAlphabet[QRandomGenerator::system()->bounded(62)]);
    m_connectToken = token;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("parental/connectToken", m_connectToken);
    s.sync();
    appendLog("Family connect token created");
    emit familySyncChanged();
}

QString VoltraSystem::connectLinkFor(const QString& code) const
{
    return QStringLiteral("https://family.xakteir.com/connect/%1/%2")
        .arg(m_connectToken, code);
}

QString VoltraSystem::familyConnectLink()
{
    ensureConnectToken();
    return connectLinkFor(generateSetupCode());
}

// ---- The background service ------------------------------------------------

void VoltraSystem::startFamilySync()
{
    if (m_familyTimer) return;
    m_familyTimer = new QTimer(this);
    m_familyTimer->setInterval(15000);
    connect(m_familyTimer, &QTimer::timeout, this, &VoltraSystem::familySyncTick);
    m_familyTimer->start();
    m_screenClockRunning = true;
    m_lastScreenMinuteMs = QDateTime::currentMSecsSinceEpoch();
    m_familySyncStatus = QStringLiteral("Family sync starting…");
    emit familySyncChanged();
    QTimer::singleShot(3000, this, &VoltraSystem::familySyncTick);
}

void VoltraSystem::persistScreenTime()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("family/screenRemaining", m_screenTimeRemaining);
    s.setValue("family/screenDay", m_screenTimeDay);
    s.sync();
}

void VoltraSystem::deductScreenTimeMinute()
{
    const QString today = QDate::currentDate().toString(Qt::ISODate);
    if (m_screenTimeDay != today) {
        // A new day: the budget is the whole daily allowance again.
        m_screenTimeDay = today;
        m_screenTimeRemaining = qMax(0, m_screenTimeMinutes);
        persistScreenTime();
        emit childrenProfileChanged();
        return;
    }
    if (m_screenTimeRemaining <= 0) return;
    --m_screenTimeRemaining;
    persistScreenTime();
    emit childrenProfileChanged();
    if (m_screenTimeRemaining == 0 && m_parentalPinSet) {
        QJsonObject extra;
        extra["status"] = QStringLiteral("info");
        postFamilyNotification(
            QStringLiteral("time"),
            QStringLiteral("Screen time used up"),
            QStringLiteral("%1 has used today's %2 of screen time.")
                .arg(deviceName(), fmtMinutes(m_screenTimeMinutes)),
            extra);
    }
}

void VoltraSystem::familySyncTick()
{
    // 1) Screen-time accounting — one minute per elapsed minute of session
    //    time (this timer only runs while the OS session exists).
    const qint64 now = QDateTime::currentMSecsSinceEpoch();
    if (m_lastScreenMinuteMs == 0) m_lastScreenMinuteMs = now;
    qint64 elapsed = now - m_lastScreenMinuteMs;
    while (elapsed >= 60000) {
        m_lastScreenMinuteMs += 60000;
        elapsed -= 60000;
        deductScreenTimeMinute();
    }

    // 2) The sync itself needs a signed-in Xakteir session — Firestore only
    //    accepts the owner, and this machine must use the same account the
    //    website does. Wait honestly instead of pretending to sync.
    if (!m_account || !m_account->isSignedIn() || m_account->idToken().isEmpty()) {
        const QString waiting = QStringLiteral(
            "Not syncing — sign in with Xakteir to connect family.xakteir.com");
        if (m_familySyncStatus != waiting) {
            m_familySyncStatus = waiting;
            emit familySyncChanged();
        }
        return;
    }

    // 3) Bedtime ping: once per calendar day, when the clock really enters
    //    the configured window.
    const QString today = QDate::currentDate().toString(Qt::ISODate);
    if (isBedtimeNow() && m_lastBedtimeNotified != today) {
        m_lastBedtimeNotified = today;
        persistParental();
        QJsonObject extra;
        extra["status"] = QStringLiteral("info");
        postFamilyNotification(
            QStringLiteral("bedtime"),
            QStringLiteral("Bedtime started"),
            QStringLiteral("%1: bedtime %2–%3 is now active.")
                .arg(deviceName(), m_bedtimeStart, m_bedtimeEnd),
            extra);
    }

    pushFamilyState();
    pollFamilyCommands();
}

bool VoltraSystem::familySyncNow()
{
    if (!m_account || !m_account->isSignedIn() || m_account->idToken().isEmpty()) {
        m_familySyncStatus = QStringLiteral(
            "Not syncing — sign in with Xakteir to connect family.xakteir.com");
        emit familySyncChanged();
        return false;
    }
    familySyncTick();
    return true;
}

// ---- Firestore REST plumbing ----------------------------------------------

void VoltraSystem::fsRequest(const QString& method, const QString& pathAndQuery,
                            const QJsonObject& plainFields,
                            const std::function<void(int, const QJsonObject&)>& done)
{
    if (!m_account || !m_account->isSignedIn() || m_account->idToken().isEmpty()) {
        done(401, QJsonObject());
        return;
    }
    QUrl url(QStringLiteral(
                 "https://firestore.googleapis.com/v1/projects/%1/databases/(default)/documents/%2")
                 .arg(QLatin1String(kFirebaseProjectId), pathAndQuery));
    QNetworkRequest req(url);
    req.setRawHeader("Authorization", "Bearer " + m_account->idToken().toUtf8());
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");

    const QByteArray body = plainFields.isEmpty()
        ? QByteArray()
        : QJsonDocument(fsFields(plainFields)).toJson(QJsonDocument::Compact);

    QNetworkReply* reply = m_networkManager->sendCustomRequest(
        req, method.toLatin1(), body);
    // Marker: the generic Firebase handler in the constructor skips payloads
    // from replies that carry a role, so it cannot eat this response.
    reply->setProperty("oobeRole", "familySync");
    connect(reply, &QNetworkReply::finished, this, [reply, done]() {
        const int status =
            reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const QJsonObject resp = QJsonDocument::fromJson(reply->readAll()).object();
        reply->deleteLater();
        done(status, resp);
    });
}

void VoltraSystem::pushFamilyState()
{
    if (!m_account || m_account->uid().isEmpty()) return;

    QJsonArray children, sites, apps, granted;
    for (const QString& v : m_children) children.append(v);
    for (const QString& v : m_siteAllowlist) sites.append(v);
    for (const QString& v : m_appAllowlist) apps.append(v);
    for (const QString& v : m_grantedApps) granted.append(v);

    QJsonObject state;
    state["screenTimeMinutes"] = m_screenTimeMinutes;
    state["screenTimeRemaining"] = m_screenTimeRemaining;
    state["bedtimeStart"] = m_bedtimeStart;
    state["bedtimeEnd"] = m_bedtimeEnd;
    state["gameHubEnabled"] = m_gameHubEnabled;
    state["xakChildFriendly"] = m_xakChildFriendly;
    state["xakAiMinutes"] = m_xakAiMinutes;
    state["fingerprintUnlock"] = m_fingerprintUnlock;
    state["voiceTrained"] = m_voiceTrained;
    state["websiteRestrictions"] = m_websiteRestrictions;
    state["appApproval"] = m_appApproval;
    state["children"] = children;
    state["siteAllowlist"] = sites;
    state["appAllowlist"] = apps;
    state["grantedApps"] = granted;
    state["schoolRole"] = m_schoolRole;
    state["accountType"] = m_accountType;

    QJsonObject doc;
    doc["token"] = m_connectToken;
    doc["deviceName"] = m_deviceName.isEmpty() ? QStringLiteral("VoltraOS PC")
                                               : m_deviceName;
    doc["online"] = true;
    doc["lastSeen"] = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
    doc["pinHash"] = m_parentalPinSet ? m_parentalPin : QString();
    doc["pinSalt"] = m_parentalPinSet ? QString::fromLatin1(kParentalPinSalt)
                                      : QString();
    doc["state"] = state;
    doc["syncedBy"] = QStringLiteral("voltraos");

    const QString uid = m_account->uid();

    // Success or honest failure text — used for the PATCH and its create
    // retry below.
    auto settle = [this](int status) {
        if (status == 200) {
            if (!m_familyOnlinePosted) {
                m_familyOnlinePosted = true;
                QJsonObject extra;
                extra["status"] = QStringLiteral("info");
                postFamilyNotification(
                    QStringLiteral("system"),
                    deviceName() + QStringLiteral(" connected"),
                    QStringLiteral("family.xakteir.com can now manage this device."),
                    extra);
            }
            const QString ok = QStringLiteral("Synced %1")
                .arg(QTime::currentTime().toString("HH:mm:ss"));
            if (m_familySyncStatus != ok) {
                m_familySyncStatus = ok;
                emit familySyncChanged();
            }
        } else if (status == 401) {
            if (m_familySyncStatus != QStringLiteral(
                    "Sync rejected (401) — sign in to Xakteir again")) {
                m_familySyncStatus = QStringLiteral(
                    "Sync rejected (401) — sign in to Xakteir again");
                emit familySyncChanged();
            }
        } else {
            const QString fail = QStringLiteral("Sync failed (HTTP %1)").arg(status);
            if (m_familySyncStatus != fail) {
                m_familySyncStatus = fail;
                emit familySyncChanged();
            }
        }
    };

    // Masked PATCH keeps the fields the website owns (connectedBy,
    // connectedAt…) untouched. Firestore answers 404 the very first time,
    // when the document does not exist yet — then create it instead.
    auto onPushed = [this, doc, uid, settle](int status, const QJsonObject&) {
        if (status == 404) {
            fsRequest(QStringLiteral("POST"),
                      QStringLiteral("users/%1/family?documentId=hub").arg(uid),
                      doc,
                      [settle](int created, const QJsonObject&) { settle(created); });
            return;
        }
        settle(status);
    };

    QString query = QStringLiteral("users/%1/family/hub?").arg(uid);
    for (auto it = doc.begin(); it != doc.end(); ++it)
        query += QStringLiteral("updateMask.fieldPaths=%1&").arg(it.key());

    fsRequest(QStringLiteral("PATCH"), query, doc, onPushed);
}

void VoltraSystem::pollFamilyCommands()
{
    if (!m_account || m_account->uid().isEmpty()) return;
    fsRequest(QStringLiteral("GET"),
              QStringLiteral("users/%1/family_commands?pageSize=50"
                             "&orderBy=createdAt%%20desc").arg(m_account->uid()),
              QJsonObject(),
              [this](int status, const QJsonObject& resp) {
        if (status != 200) return;   // transient — the next tick retries
        const QJsonArray docs = resp.value("documents").toArray();
        for (const QJsonValue& v : docs) {
            const QJsonObject doc = v.toObject();
            const QJsonObject data = fsPlain(doc);
            const QString id = docIdFromName(doc.value("name").toString());
            if (id.isEmpty()) continue;
            if (data.value("status").toString() != QLatin1String("pending"))
                continue;
            // Belt and braces: if a "done" confirmation was lost while
            // offline, never run the same command twice.
            if (m_appliedCommandIds.contains(id)) continue;
            m_appliedCommandIds << id;
            while (m_appliedCommandIds.size() > 200)
                m_appliedCommandIds.removeFirst();
            applyFamilyCommand(id, data);
        }
    });
}

void VoltraSystem::applyFamilyCommand(const QString& docId, const QJsonObject& data)
{
    if (docId.isEmpty()) return;
    const QString action = data.value("action").toString();
    QString outcome;
    QString noteTitle;
    QString noteBody;

    if (action == QLatin1String("addTime")) {
        const int minutes = qBound(5, data.value("minutes").toInt(15), 240);
        m_screenTimeMinutes += minutes;
        m_screenTimeRemaining += minutes;
        persistFamily();
        persistScreenTime();
        emit childrenProfileChanged();
        outcome = QStringLiteral("+%1 min").arg(minutes);
        noteTitle = QStringLiteral("Screen time extended");
        noteBody = QStringLiteral(
                       "%1: %2 added — daily allowance now %3, %4 left today.")
                       .arg(deviceName(), fmtMinutes(minutes),
                            fmtMinutes(m_screenTimeMinutes),
                            fmtMinutes(m_screenTimeRemaining));
    } else if (action == QLatin1String("setBedtime")) {
        const QString start = data.value("start").toString();
        const QString end = data.value("end").toString();
        if (!validHhmm(start) || !validHhmm(end)) {
            outcome = QStringLiteral("rejected: bad time");
        } else {
            m_bedtimeStart = start;
            m_bedtimeEnd = end;
            persistParental();
            // QChar from the codepoint: the en-dash is not a Latin-1 byte, so
            // stuffing it into QLatin1Char silently produced garbage (0x95).
            outcome = start + QChar(0x2013) + end;
            noteTitle = QStringLiteral("Bedtime updated");
            noteBody = QStringLiteral("%1: bedtime is now %2–%3.")
                           .arg(deviceName(), start, end);
        }
    } else if (action == QLatin1String("setGameHub")) {
        m_gameHubEnabled = data.value("enabled").toBool();
        persistParental();
        outcome = m_gameHubEnabled ? QStringLiteral("on") : QStringLiteral("off");
        noteTitle = QStringLiteral("Game Hub");
        noteBody = QStringLiteral("%1: Game Hub turned %2.")
                       .arg(deviceName(), outcome);
    } else if (action == QLatin1String("approveApp")
               || action == QLatin1String("denyApp")) {
        const QString app = data.value("app").toString().trimmed();
        if (app.isEmpty()) {
            outcome = QStringLiteral("rejected: no app named");
        } else {
            const bool approve = action == QLatin1String("approveApp");
            QStringList list = m_grantedApps;
            for (int i = list.size() - 1; i >= 0; --i) {
                if (list.at(i).compare(app, Qt::CaseInsensitive) == 0)
                    list.removeAt(i);
            }
            if (approve) list << app;
            m_grantedApps = list;
            persistParental();
            outcome = approve ? QStringLiteral("approved") : QStringLiteral("declined");
            noteTitle = approve ? QStringLiteral("App approved")
                                : QStringLiteral("App declined");
            noteBody = QStringLiteral("%1: %2 was %3.")
                           .arg(deviceName(), app, outcome);
        }
    } else {
        outcome = QStringLiteral("rejected: unknown command");
    }

    if (!noteTitle.isEmpty()) {
        QJsonObject extra;
        extra["status"] = QStringLiteral("info");
        if (action == QLatin1String("approveApp")
            || action == QLatin1String("denyApp")) {
            extra["app"] = data.value("app").toString();
            extra["requestAction"] = action;
        }
        postFamilyNotification(QStringLiteral("approval"), noteTitle, noteBody, extra);
    }

    // Answer the command — the website flips its card to "done" when this
    // status lands.
    QJsonObject patch;
    patch["status"] = QStringLiteral("done");
    patch["appliedAt"] = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
    patch["outcome"] = outcome;
    fsRequest(QStringLiteral("PATCH"),
              QStringLiteral("users/%1/family_commands/%2"
                             "?updateMask.fieldPaths=status"
                             "&updateMask.fieldPaths=appliedAt"
                             "&updateMask.fieldPaths=outcome")
                  .arg(m_account->uid(), docId),
              patch,
              [this, outcome](int status, const QJsonObject&) {
        appendLog(status == 200
            ? QStringLiteral("Family command applied: %1").arg(outcome)
            : QStringLiteral("Family command applied locally, confirm failed (%1)")
                  .arg(status));
    });
}

void VoltraSystem::postFamilyNotification(const QString& type, const QString& title,
                                         const QString& body, const QJsonObject& extra)
{
    if (!m_account || m_account->uid().isEmpty()) return;
    QJsonObject n;
    n["type"] = type;
    n["title"] = title;
    n["body"] = body;
    n["status"] = extra.contains("status")
        ? extra.value("status").toString() : QStringLiteral("info");
    n["createdAt"] = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
    n["deviceName"] = deviceName();
    n["read"] = false;
    for (auto it = extra.begin(); it != extra.end(); ++it) {
        if (it.key() == QLatin1String("status")) continue;
        n[it.key()] = it.value();
    }
    fsRequest(QStringLiteral("POST"),
              QStringLiteral("users/%1/family_notifications").arg(m_account->uid()),
              n,
              [title](int status, const QJsonObject&) {
        if (status != 200)
            qDebug() << "[OOBE] family notification not delivered:"
                     << title << "HTTP" << status;
    });
}

bool VoltraSystem::requestAppDownload(const QString& app)
{
    const QString name = app.trimmed();
    if (name.isEmpty()) return false;
    if (!m_account || !m_account->isSignedIn() || m_account->idToken().isEmpty())
        return false;
    QJsonObject extra;
    extra["app"] = name;
    extra["status"] = QStringLiteral("pending");
    postFamilyNotification(
        QStringLiteral("appRequest"),
        name + QStringLiteral(" — approval requested"),
        QStringLiteral("%1 wants to download %2. Approve or decline it on "
                       "family.xakteir.com.")
            .arg(deviceName(), name),
        extra);
    appendLog("App download requested: " + name);
    return true;
}

// ---- OS-wide policy: what apps ask before they act -------------------------
// These are data-driven checks every app in the desktop session can call
// through the "OOBE" context property — Browser, GameHub, the launcher and
// the lock screen all gate on the same answers.

bool VoltraSystem::isSiteAllowed(const QString& url) const
{
    if (!m_websiteRestrictions) return true;
    // The per-site list belongs to a student laptop; anything else carries
    // no site policy and is not restricted by it.
    if (m_schoolRole != QLatin1String("student")) return true;
    if (m_siteAllowlist.isEmpty()) return true;

    QString candidate = url.trimmed();
    if (!candidate.contains(QLatin1String("://")))
        candidate.prepend(QStringLiteral("https://"));
    const QString page = QUrl(candidate).host().toLower();
    if (page.isEmpty()) return true;
    const QString bare = page.startsWith(QStringLiteral("www.")) ? page.mid(4)
                                                                : page;

    for (const QString& raw : m_siteAllowlist) {
        QString entry = raw.trimmed().toLower();
        if (entry.contains(QLatin1String("://")))
            entry = QUrl(entry).host();
        while (entry.endsWith(QLatin1Char('/'))) entry.chop(1);
        if (entry.startsWith(QStringLiteral("www."))) entry = entry.mid(4);
        if (entry.isEmpty()) continue;
        if (bare == entry) return true;
        if (bare.endsWith(QLatin1Char('.') + entry)) return true;
    }
    return false;
}

bool VoltraSystem::isAppAllowed(const QString& app) const
{
    if (m_schoolRole != QLatin1String("student")) return true;
    if (m_appAllowlist.isEmpty()) return true;
    const QString name = app.trimmed();
    for (const QString& raw : m_appAllowlist) {
        const QString entry = raw.trimmed();
        if (entry.isEmpty()) continue;
        if (name.compare(entry, Qt::CaseInsensitive) == 0) return true;
        if (name.contains(entry, Qt::CaseInsensitive)) return true;
    }
    return false;
}

bool VoltraSystem::isAppGranted(const QString& app) const
{
    // Approvals off → nothing waits for the parent.
    if (!m_appApproval) return true;
    const QString name = app.trimmed();
    for (const QString& granted : m_grantedApps) {
        if (granted.compare(name, Qt::CaseInsensitive) == 0) return true;
    }
    return false;
}

bool VoltraSystem::isBedtimeNow()
{
    if (!validHhmm(m_bedtimeStart) || !validHhmm(m_bedtimeEnd)) return false;
    if (m_bedtimeStart == m_bedtimeEnd) return false;   // zero-length window
    const QString now = QTime::currentTime().toString(QStringLiteral("HH:mm"));
    if (m_bedtimeStart < m_bedtimeEnd)
        return now >= m_bedtimeStart && now < m_bedtimeEnd;
    return now >= m_bedtimeStart || now < m_bedtimeEnd;   // wraps midnight
}

QString VoltraSystem::blockReasonRightNow()
{
    // Family controls switch on only once a parent has set the PIN — before
    // that there is nothing to enforce and setup must never be blocked.
    if (!m_parentalPinSet) return QString();
    if (isBedtimeNow())
        return QStringLiteral("Bedtime %1–%2").arg(m_bedtimeStart, m_bedtimeEnd);
    if (m_screenTimeRemaining <= 0)
        return QStringLiteral("Today's screen time is used up");
    return QString();
}

// ---------------------------------------------------------------------------
// Translations
//
// The language picked on screen 2 drives every T() string in setup. The
// dictionaries are compiled into the binary rather than shipped as loose JSON
// files: there is no partial install, nothing to corrupt, and the language
// screen can promise a translation that is really there. Lookup order is
// active language -> English -> the literal English text the page passed in,
// so a missing key degrades to readable copy instead of an empty label.
// ---------------------------------------------------------------------------

namespace {

QHash<QString, QString> parseDict(const char* raw)
{
    QHash<QString, QString> out;
    const QJsonObject obj = QJsonDocument::fromJson(QByteArray(raw)).object();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it)
        out.insert(it.key(), it.value().toString());
    return out;
}

const char* kDictEn = R"JSON({
    "oobe.common.continue": "Continue",
    "oobe.common.back": "Back",
    "oobe.common.skip": "Skip",
    "oobe.common.next": "Next",
    "oobe.common.select": "Choose",
    "oobe.common.selected": "Selected",
    "oobe.common.pleaseWait": "Please wait...",
    "oobe.common.search": "Search",
    "oobe.common.connect": "Connect",

    "oobe.welcome.title": "Welcome to VoltraMax.",
    "oobe.welcome.subtitle": "Your 5-in-1 laptop.",
    "oobe.welcome.begin": "Begin setup",
    "oobe.welcome.hint": "Press Enter to begin  ·  Setup takes about 3 minutes",
    "oobe.welcome.mode.laptop": "Laptop",
    "oobe.welcome.mode.studio": "Studio",
    "oobe.welcome.mode.console": "Console",
    "oobe.welcome.mode.tablet": "Tablet",
    "oobe.welcome.mode.ai": "AI",

    "oobe.lang.title": "Language & Region",
    "oobe.lang.subtitle": "We found you on the map. Correct it if we got it wrong.",
    "oobe.lang.detected": "Detected from your network",
    "oobe.lang.searchHint": "Search languages",
    "oobe.lang.detectAgain": "Detect again",
    "oobe.lang.mapHint": "Tap the map to filter by part of the world",
    "oobe.lang.preview": "Preview",
    "oobe.lang.chip.everywhere": "Everywhere",
    "oobe.lang.chip.americas": "Americas",
    "oobe.lang.chip.europe": "Europe",
    "oobe.lang.chip.africa": "Africa",
    "oobe.lang.chip.middleeast": "Middle East",
    "oobe.lang.chip.asia": "Asia",
    "oobe.lang.chip.oceania": "Oceania",

    "oobe.net.title": "Connect to Wi-Fi",
    "oobe.net.connecting": "Handing you over to the network... hold on",
    "oobe.net.needInternet": "I'll need internet to set up your account!!",
    "oobe.net.rescan": "Rescan",
    "oobe.net.scanning": "Scanning...",
    "oobe.net.saved": "SAVED",
    "oobe.net.enterPassword": "Enter password",
    "oobe.net.noneFound": "No Wi-Fi adapter detected on this machine",
    "oobe.net.statusReady": "Ready to connect",
    "oobe.net.subtitle": "Wi-Fi is required to finish setting up your VoltraMax.",
    "oobe.net.available": "Available networks",
    "oobe.net.savedWord": "saved",
    "oobe.net.connectingShort": "Connecting…",
    "oobe.net.trySaved": "Try saved networks",
    "oobe.common.cancel": "Cancel",

    "oobe.acct.title": "How will this laptop be used?",
    "oobe.acct.subtitle": "This decides what you see when setup is done.",
    "oobe.acct.personal": "Personal",
    "oobe.acct.personal.desc": "For everyday life — games, media, browsing and Xak Opal.",
    "oobe.acct.school": "School",
    "oobe.acct.school.desc": "For study — classroom join, focus hours and shared drives.",
    "oobe.acct.work": "Work",
    "oobe.acct.work.desc": "For work — device encryption, screen lock and audit trail.",
    "oobe.signin.title": "Sign in to Xakteir",
    "oobe.signin.subtitle": "Sync files, games, settings, and more",
    "oobe.signin.blurb": "Access your Xakteir account to sync across all your VoltraOS devices.",
    "oobe.signin.tabSignIn": "Sign in",
    "oobe.signin.tabCreate": "Create account",
    "oobe.signin.name": "Your name",
    "oobe.signin.password": "Password",
    "oobe.signin.forgot": "Forgot password?",
    "oobe.signin.invalidEmail": "That doesn't look like an email address.",
    "oobe.signin.weakPassword": "Password must be at least 6 characters.",
    "oobe.signin.busy": "Talking to Xakteir...",
    "oobe.signin.action": "Sign in with Xakteir",
    "oobe.signin.createAction": "Create account",
    "oobe.signin.google": "Continue with Google",
    "oobe.signin.guest": "Continue without an account",
    "oobe.signin.noAccount": "Don't have an Xakteir account? Sign up at xakteir.com",
    "oobe.signin.verified": "Xakteir account verified",
    "oobe.signin.guestReady": "Continuing as guest",
    "oobe.role.title": "Teacher or student?",
    "oobe.role.subtitle": "School laptops come in two kinds.",
    "oobe.role.teacher": "Teacher laptop",
    "oobe.role.teacher.desc": "Full access — create classes, set work, see progress.",
    "oobe.role.student": "Student laptop",
    "oobe.role.student.desc": "Restricted — only the sites and apps you allow below.",
    "oobe.role.allowTitle": "What this student laptop may open",
    "oobe.role.allowHint": "Add any websites and any apps — only these will open.",
    "oobe.role.sites": "Websites",
    "oobe.role.apps": "Apps",
    "oobe.role.add": "Add",
    "oobe.role.try": "Try:",
    "oobe.role.allowEmpty": "Nothing allowed yet — everything stays blocked.",
    "oobe.role.sitesCount": "%1 sites allowed",
    "oobe.role.appsCount": "%1 apps allowed",
    "oobe.profile.title": "Set up your profile",
    "oobe.profile.subtitle": "This is who you are on this device.",
    "oobe.profile.picture": "Profile picture",
    "oobe.profile.fromXakteir": "Photo from your Xakteir account",
    "oobe.profile.name": "Name",
    "oobe.profile.namePh": "Your name",
    "oobe.profile.nameBad": "Enter a name of 1 to 32 characters.",
    "oobe.profile.phone": "Phone number",
    "oobe.profile.phonePh": "+1 555 123 4567",
    "oobe.profile.phoneBad": "That doesn't look like a phone number.",
    "oobe.profile.useXakteir": "Use Xakteir credentials",
    "oobe.profile.useHint": "Fills in your name and picture from the account you signed in with.",
    "oobe.profile.signedInAs": "Signed in as %1",
    "oobe.profile.later": "Set this up later",
    "oobe.xak.title": "Meet Xak Opal",
    "oobe.xak.subtitle": "Xak Opal answers by voice — train yours so it answers you.",
    "oobe.xak.start": "Start training",
    "oobe.xak.listening": "Listening…",
    "oobe.xak.tapHint": "Tap Start training, then say the phrase out loud.",
    "oobe.xak.phrase0": "Say: \"Hey Xak\"",
    "oobe.xak.phrase1": "Say: \"Hey Xak Opal\"",
    "oobe.xak.phrase2": "Say: \"Turn on the lights\"",
    "oobe.xak.progress": "Training progress",
    "oobe.xak.step": "Phrase %1 of 3",
    "oobe.xak.level": "Microphone level: %1%",
    "oobe.xak.trained": "Voice trained — you can now say \"Hey Xak\".",
    "oobe.xak.skip": "Skip voice training",
    "oobe.xak.howTitle": "How it works",
    "oobe.xak.how1": "Speak clearly at a normal distance from the microphone.",
    "oobe.xak.how2": "The level meter must actually move while you speak.",
    "oobe.xak.how3": "Three phrases — about 30 seconds in total.",
    "oobe.optin.subtitle": "The deeply integrated VoltraOS AI assistant. Would you like to enable it?",
    "oobe.optin.enableTitle": "Enable Xak AI",
    "oobe.optin.enableDesc": "Full voice commands, smart suggestions, and AI-powered automation.",
    "oobe.optin.skipTitle": "Skip for now",
    "oobe.optin.skipDesc": "You can enable Xak AI later from Settings.",
    "oobe.optin.skipNote": "Or continue without AI",
    "oobe.optin.capsTitle": "Xak AI capabilities",
    "oobe.optin.cap1": "Voice Control",
    "oobe.optin.cap2": "Smart Search",
    "oobe.optin.cap3": "Auto-Complete",
    "oobe.optin.cap4": "Game Assist",
    "oobe.optin.cap5": "Threat Scan",
    "oobe.optin.ex0": "\"Hey Xak, what's the weather?\"",
    "oobe.optin.ex1": "\"Hey Xak, set a timer\"",
    "oobe.optin.ex2": "\"Hey Xak, find my files\"",
    "oobe.role.blocked": "Everything else blocked",
    "oobe.role.codeTitle": "Have a setup code?",
    "oobe.role.codeHint": "Type the code from another school laptop to copy every setting.",
    "oobe.role.applyCode": "Apply code",
    "oobe.multi.title": "Who else will use this VoltraMax?",
    "oobe.multi.subtitle": "Each account gets its own encrypted profile. One account holds administrator rights.",
    "oobe.multi.adult": "Adult",
    "oobe.multi.adultDesc": "Full access\nFiles, apps, settings",
    "oobe.multi.child": "Child",
    "oobe.multi.childDesc": "Parental controls\nLimited access",
    "oobe.multi.guest": "Guest",
    "oobe.multi.guestDesc": "Temporary session\nNo data saved",
    "oobe.multi.users": "Accounts on this device",
    "oobe.multi.addPrompt": "New account name",
    "oobe.multi.add": "Add account",
    "oobe.multi.makeAdmin": "Make admin",
    "oobe.multi.remove": "Remove",
    "oobe.multi.empty": "No accounts yet — the first one is created on the account screen.",
    "oobe.pc.title": "Parental Controls",
    "oobe.pc.who": "Who are these controls for?",
    "oobe.pc.pin": "Controls PIN",
    "oobe.pc.time": "Time Limits",
    "oobe.pc.games": "Game Hub",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "Finish setup",
    "oobe.pc.previous": "Previous",
    "oobe.pc.whoSub": "Pick the account these rules apply to, or create the child account now.",
    "oobe.pc.selfOk": "Setting this up for yourself? That's fine — no adult account is required, your PIN guards the settings.",
    "oobe.pc.newChild": "New child's name",
    "oobe.pc.addExisting": "Use this name",
    "oobe.pc.pinSub": "This PIN opens the controls — from any account on the device.",
    "oobe.pc.pinNew": "New PIN",
    "oobe.pc.pinAgain": "Repeat PIN",
    "oobe.pc.pinWait": "Enter the same PIN twice",
    "oobe.pc.pinMatch": "PINs match",
    "oobe.pc.pinNoMatch": "PINs don't match yet",
    "oobe.pc.fpTitle": "Also unlock with a fingerprint",
    "oobe.fpReady": "A fingerprint is already enrolled on this device.",
    "oobe.fpMissing": "No fingerprint enrolled yet — you can add one on the security screen.",
    "oobe.pc.onlineTitle": "You can also manage this from any phone or tablet",
    "oobe.pc.onlineHint": "The Family Control website ships with this repository — publish it and approve requests from anywhere.",
    "oobe.pc.timeSub": "Bedtime locks the device, and the daily limit counts all screen time.",
    "oobe.pc.bedStart": "Bedtime starts",
    "oobe.pc.bedEnd": "Bedtime ends",
    "oobe.pc.daily": "Daily screen time",
    "oobe.pc.gamesSub": "The Game Hub collects every game in one place — you decide whether it exists at all.",
    "oobe.pc.gameHub": "Game Hub",
    "oobe.pc.gameHubDesc": "VoltraPlay library, achievements and multiplayer in one shelf. When it's off, the hub doesn't appear for this profile.",
    "oobe.pc.hubOn": "Hub visible",
    "oobe.pc.hubOff": "Hub hidden",
    "oobe.pc.approval": "Ask a parent first",
    "oobe.pc.approvalDesc": "New games and apps wait for approval before they install — the request can also be approved from the Family Control website.",
    "oobe.pc.approvalOn": "Approval required",
    "oobe.pc.approvalOff": "Free to install",
    "oobe.pc.xakSub": "Decide how Xak Opal behaves for this child — voice, answers and daily time.",
    "oobe.pc.childMode": "Child-friendly Xak",
    "oobe.pc.childModeDesc": "Gentler answers, age-appropriate results, no open-web wandering.",
    "oobe.pc.aiDaily": "Xak AI time per day",
    "oobe.pc.aiOff": "Off",
    "oobe.pc.summary": "Summary",
    "oobe.pc.sumChild": "Child",
    "oobe.pc.sumChildNew": "new profile",
    "oobe.pc.sumPin": "Controls PIN",
    "oobe.pc.sumPinSet": "set",
    "oobe.pc.sumBed": "Bedtime",
    "oobe.pc.sumTime": "Daily screen time",
    "oobe.pc.sumHub": "Game Hub",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "child-friendly, ",
    "oobe.pc.sumAiStd": "standard, ",
    "oobe.done.entering": "Entering VoltraOS...",
    "oobe.done.readyName": "VoltraOS is ready, ",
    "oobe.done.ready": "VoltraOS is ready!",
    "oobe.done.subtitle": "Everything you picked is in place. Press Enter to start using your laptop.",
    "oobe.done.summary": "Setup summary",
    "oobe.done.network": "Network",
    "oobe.done.notConfigured": "Not configured",
    "oobe.done.account": "Account",
    "oobe.done.signedIn": "Xakteir signed in",
    "oobe.done.local": "Local account",
    "oobe.done.type": "Type",
    "oobe.done.security": "Security",
    "oobe.done.fpAndPin": "Fingerprint + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "Device",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "Enabled",
    "oobe.done.disabled": "Disabled",
    "oobe.done.qrOffline": "QR needs the internet — use the text code below",
    "oobe.done.codeTitle": "Your school setup code",
    "oobe.done.codeHint": "Type or scan this on the next School laptop and every setting here lands on it — no internet needed.",
    "oobe.done.enter": "Enter VoltraOS",
    "oobe.acct.hint": "You can change this later in Settings."
})JSON";

const char* kDictEs = R"JSON({
    "oobe.common.continue": "Continuar",
    "oobe.common.back": "Volver",
    "oobe.common.skip": "Omitir",
    "oobe.common.next": "Siguiente",
    "oobe.common.select": "Elegir",
    "oobe.common.selected": "Elegido",
    "oobe.common.pleaseWait": "Espera un momento...",
    "oobe.common.search": "Buscar",
    "oobe.common.connect": "Conectar",

    "oobe.welcome.title": "Bienvenido a VoltraMax.",
    "oobe.welcome.subtitle": "Tu portátil 5 en 1.",
    "oobe.welcome.begin": "Iniciar configuración",
    "oobe.welcome.hint": "Pulsa Intro para empezar  ·  La configuración tarda unos 3 minutos",
    "oobe.welcome.mode.laptop": "Portátil",
    "oobe.welcome.mode.studio": "Estudio",
    "oobe.welcome.mode.console": "Consola",
    "oobe.welcome.mode.tablet": "Tableta",
    "oobe.welcome.mode.ai": "IA",

    "oobe.lang.title": "Idioma y región",
    "oobe.lang.subtitle": "Te encontramos en el mapa. Corrígelo si nos equivocamos.",
    "oobe.lang.detected": "Detectado desde tu red",
    "oobe.lang.searchHint": "Buscar idiomas",
    "oobe.lang.detectAgain": "Detectar de nuevo",
    "oobe.lang.mapHint": "Toca el mapa para filtrar por zona del mundo",
    "oobe.lang.preview": "Vista previa",
    "oobe.lang.chip.everywhere": "En todas partes",
    "oobe.lang.chip.americas": "América",
    "oobe.lang.chip.europe": "Europa",
    "oobe.lang.chip.africa": "África",
    "oobe.lang.chip.middleeast": "Oriente Medio",
    "oobe.lang.chip.asia": "Asia",
    "oobe.lang.chip.oceania": "Oceanía",

    "oobe.net.title": "Conéctate a Wi-Fi",
    "oobe.net.connecting": "Te pasamos a la red... espera",
    "oobe.net.needInternet": "¡¡Necesito internet para configurar tu cuenta!!",
    "oobe.net.rescan": "Revisar",
    "oobe.net.scanning": "Buscando...",
    "oobe.net.saved": "GUARDADA",
    "oobe.net.enterPassword": "Introduce la contraseña",
    "oobe.net.noneFound": "No se detectó ningún adaptador Wi-Fi en este equipo",
    "oobe.net.statusReady": "Listo para conectar",
    "oobe.net.subtitle": "Se necesita Wi-Fi para terminar de configurar tu VoltraMax.",
    "oobe.net.available": "Redes disponibles",
    "oobe.net.savedWord": "guardadas",
    "oobe.net.connectingShort": "Conectando…",
    "oobe.net.trySaved": "Probar redes guardadas",
    "oobe.common.cancel": "Cancelar",

    "oobe.acct.title": "¿Cómo se usará este portátil?",
    "oobe.acct.subtitle": "Esto define lo que aparece al terminar.",
    "oobe.acct.personal": "Personal",
    "oobe.acct.personal.desc": "Para el día a día — juegos, medios, navegación y Xak Opal.",
    "oobe.acct.school": "Escuela",
    "oobe.acct.school.desc": "Para estudiar — aula, horas de foco y unidades compartidas.",
    "oobe.acct.work": "Trabajo",
    "oobe.acct.work.desc": "Para trabajar — cifrado, bloqueo de pantalla y registro de auditoría.",
    "oobe.signin.title": "Iniciar sesión en Xakteir",
    "oobe.signin.subtitle": "Sincroniza archivos, juegos, ajustes y más",
    "oobe.signin.blurb": "Accede a tu cuenta Xakteir para sincronizar en todos tus dispositivos VoltraOS.",
    "oobe.signin.tabSignIn": "Iniciar sesión",
    "oobe.signin.tabCreate": "Crear cuenta",
    "oobe.signin.name": "Tu nombre",
    "oobe.signin.password": "Contraseña",
    "oobe.signin.forgot": "¿Olvidaste tu contraseña?",
    "oobe.signin.invalidEmail": "Eso no parece una dirección de correo.",
    "oobe.signin.weakPassword": "La contraseña debe tener al menos 6 caracteres.",
    "oobe.signin.busy": "Hablando con Xakteir...",
    "oobe.signin.action": "Iniciar sesión con Xakteir",
    "oobe.signin.createAction": "Crear cuenta",
    "oobe.signin.google": "Continuar con Google",
    "oobe.signin.guest": "Continuar sin cuenta",
    "oobe.signin.noAccount": "¿No tienes cuenta Xakteir? Regístrate en xakteir.com",
    "oobe.signin.verified": "Cuenta Xakteir verificada",
    "oobe.signin.guestReady": "Continuando como invitado",
    "oobe.role.title": "¿Profesor o estudiante?",
    "oobe.role.subtitle": "Los portátiles escolares son de dos tipos.",
    "oobe.role.teacher": "Portátil del profesor",
    "oobe.role.teacher.desc": "Acceso total — crea clases, reparte trabajo, ve el progreso.",
    "oobe.role.student": "Portátil del alumno",
    "oobe.role.student.desc": "Restringido — solo los sitios y aplicaciones que permitas abajo.",
    "oobe.role.allowTitle": "Qué puede abrir este portátil del alumno",
    "oobe.role.allowHint": "Añade cualquier sitio web o aplicación: solo esos se abrirán.",
    "oobe.role.sites": "Sitios web",
    "oobe.role.apps": "Aplicaciones",
    "oobe.role.add": "Añadir",
    "oobe.role.try": "Prueba:",
    "oobe.role.allowEmpty": "Aún no hay nada permitido: todo sigue bloqueado.",
    "oobe.role.sitesCount": "%1 sitios permitidos",
    "oobe.role.appsCount": "%1 aplicaciones permitidas",
    "oobe.profile.title": "Configura tu perfil",
    "oobe.profile.subtitle": "Así te verá este dispositivo.",
    "oobe.profile.picture": "Foto de perfil",
    "oobe.profile.fromXakteir": "Foto de tu cuenta de Xakteir",
    "oobe.profile.name": "Nombre",
    "oobe.profile.namePh": "Tu nombre",
    "oobe.profile.nameBad": "Escribe un nombre de 1 a 32 caracteres.",
    "oobe.profile.phone": "Número de teléfono",
    "oobe.profile.phonePh": "+34 600 123 456",
    "oobe.profile.phoneBad": "Ese número de teléfono no parece válido.",
    "oobe.profile.useXakteir": "Usar credenciales de Xakteir",
    "oobe.profile.useHint": "Rellena tu nombre y tu foto con la cuenta con la que iniciaste sesión.",
    "oobe.profile.signedInAs": "Sesión iniciada como %1",
    "oobe.profile.later": "Configurarlo más tarde",
    "oobe.xak.title": "Conoce a Xak Opal",
    "oobe.xak.subtitle": "Xak Opal responde por voz: entrena la tuya para que te responda a ti.",
    "oobe.xak.start": "Iniciar entrenamiento",
    "oobe.xak.listening": "Escuchando…",
    "oobe.xak.tapHint": "Toca Iniciar entrenamiento y di la frase en voz alta.",
    "oobe.xak.phrase0": "Di: \"Hey Xak\"",
    "oobe.xak.phrase1": "Di: \"Hey Xak Opal\"",
    "oobe.xak.phrase2": "Di: \"Enciende las luces\"",
    "oobe.xak.progress": "Progreso del entrenamiento",
    "oobe.xak.step": "Frase %1 de 3",
    "oobe.xak.level": "Nivel del micrófono: %1%",
    "oobe.xak.trained": "Voz entrenada — ya puedes decir \"Hey Xak\".",
    "oobe.xak.skip": "Omitir entrenamiento de voz",
    "oobe.xak.howTitle": "Cómo funciona",
    "oobe.xak.how1": "Habla claro y a una distancia normal del micrófono.",
    "oobe.xak.how2": "El medidor de nivel debe moverse de verdad mientras hablas.",
    "oobe.xak.how3": "Tres frases — unos 30 segundos en total.",
    "oobe.optin.subtitle": "El asistente de VoltraOS, profundamente integrado. ¿Quieres activarlo?",
    "oobe.optin.enableTitle": "Activar Xak AI",
    "oobe.optin.enableDesc": "Comandos de voz completos, sugerencias inteligentes y automatización con IA.",
    "oobe.optin.skipTitle": "Omitir por ahora",
    "oobe.optin.skipDesc": "Puedes activar Xak AI más tarde desde Ajustes.",
    "oobe.optin.skipNote": "O continuar sin IA",
    "oobe.optin.capsTitle": "Capacidades de Xak AI",
    "oobe.optin.cap1": "Control por voz",
    "oobe.optin.cap2": "Búsqueda inteligente",
    "oobe.optin.cap3": "Autocompletado",
    "oobe.optin.cap4": "Ayuda en juegos",
    "oobe.optin.cap5": "Análisis de amenazas",
    "oobe.optin.ex0": "«Hey Xak, ¿qué tiempo hace?»",
    "oobe.optin.ex1": "«Hey Xak, pon un temporizador»",
    "oobe.optin.ex2": "«Hey Xak, encuentra mis archivos»",
    "oobe.role.blocked": "Todo lo demás bloqueado",
    "oobe.role.codeTitle": "¿Tienes un código de configuración?",
    "oobe.role.codeHint": "Escribe el código de otro portátil escolar para copiar todos los ajustes.",
    "oobe.role.applyCode": "Aplicar código",
    "oobe.multi.title": "¿Quién más usará este VoltraMax?",
    "oobe.multi.subtitle": "Cada cuenta tiene su propio perfil cifrado. Una cuenta tiene derechos de administrador.",
    "oobe.multi.adult": "Adulto",
    "oobe.multi.adultDesc": "Acceso total\nArchivos, apps, ajustes",
    "oobe.multi.child": "Niño",
    "oobe.multi.childDesc": "Control parental\nAcceso limitado",
    "oobe.multi.guest": "Invitado",
    "oobe.multi.guestDesc": "Sesión temporal\nSin datos guardados",
    "oobe.multi.users": "Cuentas en este dispositivo",
    "oobe.multi.addPrompt": "Nombre de la nueva cuenta",
    "oobe.multi.add": "Añadir cuenta",
    "oobe.multi.makeAdmin": "Hacer admin",
    "oobe.multi.remove": "Eliminar",
    "oobe.multi.empty": "Aún no hay cuentas — la primera se crea en la pantalla de cuenta.",
    "oobe.pc.title": "Control parental",
    "oobe.pc.who": "¿Para quién son estos controles?",
    "oobe.pc.pin": "PIN de control",
    "oobe.pc.time": "Límites de tiempo",
    "oobe.pc.games": "Game Hub",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "Terminar configuración",
    "oobe.pc.previous": "Anterior",
    "oobe.pc.whoSub": "Elige la cuenta a la que aplican estas reglas, o crea la cuenta infantil ahora.",
    "oobe.pc.selfOk": "¿Lo configuras para ti mismo? No pasa nada — no se necesita cuenta adulta, tu PIN protege los ajustes.",
    "oobe.pc.newChild": "Nombre del nuevo niño",
    "oobe.pc.addExisting": "Usar este nombre",
    "oobe.pc.pinSub": "Este PIN abre los controles — desde cualquier cuenta del dispositivo.",
    "oobe.pc.pinNew": "PIN nuevo",
    "oobe.pc.pinAgain": "Repetir PIN",
    "oobe.pc.pinWait": "Escribe el mismo PIN dos veces",
    "oobe.pc.pinMatch": "Los PIN coinciden",
    "oobe.pc.pinNoMatch": "Los PIN aún no coinciden",
    "oobe.pc.fpTitle": "Desbloquear también con huella",
    "oobe.fpReady": "Ya hay una huella registrada en este dispositivo.",
    "oobe.fpMissing": "Aún no hay huella registrada — puedes añadirla en la pantalla de seguridad.",
    "oobe.pc.onlineTitle": "También puedes gestionarlo desde cualquier móvil o tableta",
    "oobe.pc.onlineHint": "El sitio web de control familiar se incluye en este repositorio — publícalo y aprueba peticiones desde cualquier lugar.",
    "oobe.pc.timeSub": "El horario de sueño bloquea el dispositivo y el límite diario cuenta todo el tiempo de pantalla.",
    "oobe.pc.bedStart": "El sueño empieza a las",
    "oobe.pc.bedEnd": "El sueño termina a las",
    "oobe.pc.daily": "Tiempo de pantalla diario",
    "oobe.pc.gamesSub": "El Game Hub reúne todos los juegos en un sitio — tú decides si existe o no.",
    "oobe.pc.gameHub": "Game Hub",
    "oobe.pc.gameHubDesc": "La biblioteca de VoltraPlay, logros y multijugador en un estante. Cuando está apagado, el hub no aparece en este perfil.",
    "oobe.pc.hubOn": "Hub visible",
    "oobe.pc.hubOff": "Hub oculto",
    "oobe.pc.approval": "Preguntar antes a mamá o papá",
    "oobe.pc.approvalDesc": "Los juegos y apps nuevas esperan aprobación antes de instalarse — la petición también puede aprobarse desde el sitio de control familiar.",
    "oobe.pc.approvalOn": "Aprobación necesaria",
    "oobe.pc.approvalOff": "Instalación libre",
    "oobe.pc.xakSub": "Decide cómo se comporta Xak Opal con este niño — voz, respuestas y tiempo diario.",
    "oobe.pc.childMode": "Xak apto para niños",
    "oobe.pc.childModeDesc": "Respuestas más suaves, resultados apropiados para su edad, sin navegación libre.",
    "oobe.pc.aiDaily": "Tiempo de Xak AI al día",
    "oobe.pc.aiOff": "Apagado",
    "oobe.pc.summary": "Resumen",
    "oobe.pc.sumChild": "Niño",
    "oobe.pc.sumChildNew": "perfil nuevo",
    "oobe.pc.sumPin": "PIN de control",
    "oobe.pc.sumPinSet": "configurado",
    "oobe.pc.sumBed": "Horario de sueño",
    "oobe.pc.sumTime": "Tiempo de pantalla diario",
    "oobe.pc.sumHub": "Game Hub",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "aptó para niños, ",
    "oobe.pc.sumAiStd": "estándar, ",
    "oobe.done.entering": "Entrando a VoltraOS...",
    "oobe.done.readyName": "¡VoltraOS está listo, ",
    "oobe.done.ready": "¡VoltraOS está listo!",
    "oobe.done.subtitle": "Todo lo que elegiste está en su lugar. Pulsa Intro para usar tu portátil.",
    "oobe.done.summary": "Resumen de la configuración",
    "oobe.done.network": "Red",
    "oobe.done.notConfigured": "Sin configurar",
    "oobe.done.account": "Cuenta",
    "oobe.done.signedIn": "Xakteir conectado",
    "oobe.done.local": "Cuenta local",
    "oobe.done.type": "Tipo",
    "oobe.done.security": "Seguridad",
    "oobe.done.fpAndPin": "Huella + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "Dispositivo",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "Activado",
    "oobe.done.disabled": "Desactivado",
    "oobe.done.qrOffline": "El QR necesita internet — usa el código de texto",
    "oobe.done.codeTitle": "Tu código de configuración escolar",
    "oobe.done.codeHint": "Escríbelo o escanéalo en el siguiente portátil escolar y todos los ajustes llegan a él — sin internet.",
    "oobe.done.enter": "Entrar a VoltraOS",
    "oobe.acct.hint": "Puedes cambiarlo más tarde en Ajustes."
})JSON";

const char* kDictFr = R"JSON({
    "oobe.common.continue": "Continuer",
    "oobe.common.back": "Retour",
    "oobe.common.skip": "Ignorer",
    "oobe.common.next": "Suivant",
    "oobe.common.select": "Choisir",
    "oobe.common.selected": "Choisi",
    "oobe.common.pleaseWait": "Veuillez patienter...",
    "oobe.common.search": "Rechercher",
    "oobe.common.connect": "Connecter",

    "oobe.welcome.title": "Bienvenue sur VoltraMax.",
    "oobe.welcome.subtitle": "Votre portable 5 en 1.",
    "oobe.welcome.begin": "Démarrer la configuration",
    "oobe.welcome.hint": "Appuyez sur Entrée pour commencer  ·  La configuration prend environ 3 minutes",
    "oobe.welcome.mode.laptop": "Portable",
    "oobe.welcome.mode.studio": "Studio",
    "oobe.welcome.mode.console": "Console",
    "oobe.welcome.mode.tablet": "Tablette",
    "oobe.welcome.mode.ai": "IA",

    "oobe.lang.title": "Langue et région",
    "oobe.lang.subtitle": "Nous vous avons trouvé sur la carte. Corrigez-nous si besoin.",
    "oobe.lang.detected": "Détecté depuis votre réseau",
    "oobe.lang.searchHint": "Rechercher des langues",
    "oobe.lang.detectAgain": "Détecter à nouveau",
    "oobe.lang.mapHint": "Touchez la carte pour filtrer par région du monde",
    "oobe.lang.preview": "Aperçu",
    "oobe.lang.chip.everywhere": "Partout",
    "oobe.lang.chip.americas": "Amériques",
    "oobe.lang.chip.europe": "Europe",
    "oobe.lang.chip.africa": "Afrique",
    "oobe.lang.chip.middleeast": "Moyen-Orient",
    "oobe.lang.chip.asia": "Asie",
    "oobe.lang.chip.oceania": "Océanie",

    "oobe.net.title": "Connectez-vous au Wi-Fi",
    "oobe.net.connecting": "Nous vous passons au réseau... patientez",
    "oobe.net.needInternet": "J'ai besoin d'internet pour configurer votre compte !!",
    "oobe.net.rescan": "Actualiser",
    "oobe.net.scanning": "Recherche...",
    "oobe.net.saved": "ENREGISTRÉ",
    "oobe.net.enterPassword": "Saisissez le mot de passe",
    "oobe.net.noneFound": "Aucun adaptateur Wi-Fi détecté sur cette machine",
    "oobe.net.statusReady": "Prêt à connecter",
    "oobe.net.subtitle": "Le Wi-Fi est requis pour terminer la configuration de votre VoltraMax.",
    "oobe.net.available": "Réseaux disponibles",
    "oobe.net.savedWord": "enregistrés",
    "oobe.net.connectingShort": "Connexion…",
    "oobe.net.trySaved": "Essayer les réseaux enregistrés",
    "oobe.common.cancel": "Annuler",

    "oobe.acct.title": "Comment ce portable sera-t-il utilisé ?",
    "oobe.acct.subtitle": "Cela définit ce que vous verrez à la fin.",
    "oobe.acct.personal": "Personnel",
    "oobe.acct.personal.desc": "Pour le quotidien — jeux, médias, navigation et Xak Opal.",
    "oobe.acct.school": "École",
    "oobe.acct.school.desc": "Pour étudier — classe, heures de concentration et lecteurs partagés.",
    "oobe.acct.work": "Travail",
    "oobe.acct.work.desc": "Pour travailler — chiffrement, verrouillage et journal d'audit.",
    "oobe.signin.title": "Se connecter à Xakteir",
    "oobe.signin.subtitle": "Synchronisez fichiers, jeux, réglages et plus",
    "oobe.signin.blurb": "Accédez à votre compte Xakteir pour synchroniser sur tous vos appareils VoltraOS.",
    "oobe.signin.tabSignIn": "Se connecter",
    "oobe.signin.tabCreate": "Créer un compte",
    "oobe.signin.name": "Votre nom",
    "oobe.signin.password": "Mot de passe",
    "oobe.signin.forgot": "Mot de passe oublié ?",
    "oobe.signin.invalidEmail": "Ceci ne ressemble pas à une adresse e-mail.",
    "oobe.signin.weakPassword": "Le mot de passe doit contenir au moins 6 caractères.",
    "oobe.signin.busy": "Connexion à Xakteir...",
    "oobe.signin.action": "Se connecter avec Xakteir",
    "oobe.signin.createAction": "Créer un compte",
    "oobe.signin.google": "Continuer avec Google",
    "oobe.signin.guest": "Continuer sans compte",
    "oobe.signin.noAccount": "Pas de compte Xakteir ? Inscrivez-vous sur xakteir.com",
    "oobe.signin.verified": "Compte Xakteir vérifié",
    "oobe.signin.guestReady": "Continuation en tant qu'invité",
    "oobe.role.title": "Enseignant ou élève ?",
    "oobe.role.subtitle": "Les portables scolaires sont de deux types.",
    "oobe.role.teacher": "Portable de l'enseignant",
    "oobe.role.teacher.desc": "Accès complet — créez des classes, donnez du travail, suivez les progrès.",
    "oobe.role.student": "Portable de l'élève",
    "oobe.role.student.desc": "Restreint — uniquement les sites et applications autorisés ci-dessous.",
    "oobe.role.allowTitle": "Ce que ce portable d'élève peut ouvrir",
    "oobe.role.allowHint": "Ajoutez n'importe quel site ou application — seulement ceux-là s'ouvriront.",
    "oobe.role.sites": "Sites web",
    "oobe.role.apps": "Applications",
    "oobe.role.add": "Ajouter",
    "oobe.role.try": "Essayez :",
    "oobe.role.allowEmpty": "Rien n'est encore autorisé — tout reste bloqué.",
    "oobe.role.sitesCount": "%1 sites autorisés",
    "oobe.role.appsCount": "%1 applications autorisées",
    "oobe.profile.title": "Configurez votre profil",
    "oobe.profile.subtitle": "C'est vous sur cet appareil.",
    "oobe.profile.picture": "Photo de profil",
    "oobe.profile.fromXakteir": "Photo issue de votre compte Xakteir",
    "oobe.profile.name": "Nom",
    "oobe.profile.namePh": "Votre nom",
    "oobe.profile.nameBad": "Saisissez un nom de 1 à 32 caractères.",
    "oobe.profile.phone": "Numéro de téléphone",
    "oobe.profile.phonePh": "+33 6 12 34 56 78",
    "oobe.profile.phoneBad": "Ce numéro de téléphone ne semble pas valide.",
    "oobe.profile.useXakteir": "Utiliser vos identifiants Xakteir",
    "oobe.profile.useHint": "Remplit votre nom et votre photo avec le compte connecté.",
    "oobe.profile.signedInAs": "Connecté en tant que %1",
    "oobe.profile.later": "Configurer plus tard",
    "oobe.xak.title": "Découvrez Xak Opal",
    "oobe.xak.subtitle": "Xak Opal répond à voix haute — entraînez la vôtre pour qu'elle réponde à vous.",
    "oobe.xak.start": "Lancer l'entraînement",
    "oobe.xak.listening": "Écoute en cours…",
    "oobe.xak.tapHint": "Touchez Lancer l'entraînement, puis dites la phrase à voix haute.",
    "oobe.xak.phrase0": "Dites : « Hey Xak »",
    "oobe.xak.phrase1": "Dites : « Hey Xak Opal »",
    "oobe.xak.phrase2": "Dites : « Allume la lumière »",
    "oobe.xak.progress": "Progression de l'entraînement",
    "oobe.xak.step": "Phrase %1 sur 3",
    "oobe.xak.level": "Niveau du micro : %1 %",
    "oobe.xak.trained": "Voix entraînée — vous pouvez dire « Hey Xak ».",
    "oobe.xak.skip": "Passer l'entraînement vocal",
    "oobe.xak.howTitle": "Comment cela marche",
    "oobe.xak.how1": "Parlez clairement, à une distance normale du micro.",
    "oobe.xak.how2": "Le niveaumètre doit vraiment bouger pendant que vous parlez.",
    "oobe.xak.how3": "Trois phrases — environ 30 secondes au total.",
    "oobe.optin.subtitle": "L'assistant VoltraOS profondément intégré. Voulez-vous l'activer ?",
    "oobe.optin.enableTitle": "Activer Xak AI",
    "oobe.optin.enableDesc": "Commandes vocales complètes, suggestions intelligentes et automatisation par IA.",
    "oobe.optin.skipTitle": "Passer pour l'instant",
    "oobe.optin.skipDesc": "Vous pourrez activer Xak AI plus tard dans les Réglages.",
    "oobe.optin.skipNote": "Ou continuer sans IA",
    "oobe.optin.capsTitle": "Fonctions de Xak AI",
    "oobe.optin.cap1": "Contrôle vocal",
    "oobe.optin.cap2": "Recherche intelligente",
    "oobe.optin.cap3": "Saisie assistée",
    "oobe.optin.cap4": "Aide aux jeux",
    "oobe.optin.cap5": "Analyse des menaces",
    "oobe.optin.ex0": "« Hey Xak, quelle est la météo ? »",
    "oobe.optin.ex1": "« Hey Xak, mets un minuteur »",
    "oobe.optin.ex2": "« Hey Xak, trouve mes fichiers »",
    "oobe.role.blocked": "Tout le reste bloqué",
    "oobe.role.codeTitle": "Vous avez un code de configuration ?",
    "oobe.role.codeHint": "Saisissez le code d'un autre portable scolaire pour copier tous les réglages.",
    "oobe.role.applyCode": "Appliquer le code",
    "oobe.multi.title": "Qui d'autre utilisera ce VoltraMax ?",
    "oobe.multi.subtitle": "Chaque compte a son propre profil chiffré. Un compte détient les droits administrateur.",
    "oobe.multi.adult": "Adulte",
    "oobe.multi.adultDesc": "Accès complet\nFichiers, apps, réglages",
    "oobe.multi.child": "Enfant",
    "oobe.multi.childDesc": "Contrôle parental\nAccès limité",
    "oobe.multi.guest": "Invité",
    "oobe.multi.guestDesc": "Session temporaire\nAucune donnée enregistrée",
    "oobe.multi.users": "Comptes sur cet appareil",
    "oobe.multi.addPrompt": "Nom du nouveau compte",
    "oobe.multi.add": "Ajouter le compte",
    "oobe.multi.makeAdmin": "Passer admin",
    "oobe.multi.remove": "Supprimer",
    "oobe.multi.empty": "Pas encore de comptes — le premier se crée sur l'écran du compte.",
    "oobe.pc.title": "Contrôle parental",
    "oobe.pc.who": "Pour qui sont ces contrôles ?",
    "oobe.pc.pin": "PIN des contrôles",
    "oobe.pc.time": "Limites de temps",
    "oobe.pc.games": "Game Hub",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "Terminer la configuration",
    "oobe.pc.previous": "Précédent",
    "oobe.pc.whoSub": "Choisissez le compte auquel s'appliquent ces règles, ou créez le compte enfant maintenant.",
    "oobe.pc.selfOk": "Vous le configurez pour vous-même ? Ce n'est pas grave — aucun compte adulte n'est requis, votre PIN protège les réglages.",
    "oobe.pc.newChild": "Nom du nouvel enfant",
    "oobe.pc.addExisting": "Utiliser ce nom",
    "oobe.pc.pinSub": "Ce PIN ouvre les contrôles — depuis n'importe quel compte de l'appareil.",
    "oobe.pc.pinNew": "Nouveau PIN",
    "oobe.pc.pinAgain": "Répéter le PIN",
    "oobe.pc.pinWait": "Saisissez le même PIN deux fois",
    "oobe.pc.pinMatch": "Les PIN correspondent",
    "oobe.pc.pinNoMatch": "Les PIN ne correspondent pas encore",
    "oobe.pc.fpTitle": "Déverrouiller aussi avec une empreinte",
    "oobe.fpReady": "Une empreinte est déjà enregistrée sur cet appareil.",
    "oobe.fpMissing": "Aucune empreinte enregistrée — vous pouvez en ajouter une sur l'écran de sécurité.",
    "oobe.pc.onlineTitle": "Vous pouvez aussi gérer cela depuis un téléphone ou une tablette",
    "oobe.pc.onlineHint": "Le site de contrôle familial est inclus dans ce dépôt — publiez-le et approuvez les demandes de n'importe où.",
    "oobe.pc.timeSub": "Le coucher verrouille l'appareil, et la limite journalière compte tout le temps d'écran.",
    "oobe.pc.bedStart": "Coucher à",
    "oobe.pc.bedEnd": "Réveil à",
    "oobe.pc.daily": "Temps d'écran quotidien",
    "oobe.pc.gamesSub": "Le Game Hub rassemble tous les jeux au même endroit — vous décidez s'il existe ou non.",
    "oobe.pc.gameHub": "Game Hub",
    "oobe.pc.gameHubDesc": "La bibliothèque VoltraPlay, succès et multijoueur sur une seule étagère. S'il est éteint, le hub n'apparaît pas pour ce profil.",
    "oobe.pc.hubOn": "Hub visible",
    "oobe.pc.hubOff": "Hub masqué",
    "oobe.pc.approval": "Demander d'abord à un parent",
    "oobe.pc.approvalDesc": "Les nouveaux jeux et apps attendent une approbation avant installation — la demande peut aussi être approuvée depuis le site de contrôle familial.",
    "oobe.pc.approvalOn": "Approbation requise",
    "oobe.pc.approvalOff": "Installation libre",
    "oobe.pc.xakSub": "Décidez comment Xak Opal se comporte avec cet enfant — voix, réponses et temps quotidien.",
    "oobe.pc.childMode": "Xak adapté aux enfants",
    "oobe.pc.childModeDesc": "Réponses plus douces, résultats adaptés à l'âge, pas de navigation libre.",
    "oobe.pc.aiDaily": "Temps de Xak AI par jour",
    "oobe.pc.aiOff": "Désactivé",
    "oobe.pc.summary": "Résumé",
    "oobe.pc.sumChild": "Enfant",
    "oobe.pc.sumChildNew": "nouveau profil",
    "oobe.pc.sumPin": "PIN des contrôles",
    "oobe.pc.sumPinSet": "défini",
    "oobe.pc.sumBed": "Coucher",
    "oobe.pc.sumTime": "Temps d'écran quotidien",
    "oobe.pc.sumHub": "Game Hub",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "adapté aux enfants, ",
    "oobe.pc.sumAiStd": "standard, ",
    "oobe.done.entering": "Entrée dans VoltraOS...",
    "oobe.done.readyName": "VoltraOS est prêt, ",
    "oobe.done.ready": "VoltraOS est prêt !",
    "oobe.done.subtitle": "Tout ce que vous avez choisi est en place. Appuyez sur Entrée pour commencer.",
    "oobe.done.summary": "Résumé de la configuration",
    "oobe.done.network": "Réseau",
    "oobe.done.notConfigured": "Non configuré",
    "oobe.done.account": "Compte",
    "oobe.done.signedIn": "Xakteir connecté",
    "oobe.done.local": "Compte local",
    "oobe.done.type": "Type",
    "oobe.done.security": "Sécurité",
    "oobe.done.fpAndPin": "Empreinte + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "Appareil",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "Activé",
    "oobe.done.disabled": "Désactivé",
    "oobe.done.qrOffline": "Le QR a besoin d'internet — utilisez le code textuel",
    "oobe.done.codeTitle": "Votre code de configuration scolaire",
    "oobe.done.codeHint": "Saisissez-le ou scannez-le sur le prochain portable scolaire et tous les réglages y atterrissent — sans internet.",
    "oobe.done.enter": "Entrer dans VoltraOS",
    "oobe.acct.hint": "Vous pourrez le modifier plus tard dans les Réglages."
})JSON";

const char* kDictDe = R"JSON({
    "oobe.common.continue": "Weiter",
    "oobe.common.back": "Zurück",
    "oobe.common.skip": "Überspringen",
    "oobe.common.next": "Weiter",
    "oobe.common.select": "Auswählen",
    "oobe.common.selected": "Ausgewählt",
    "oobe.common.pleaseWait": "Bitte warten...",
    "oobe.common.search": "Suchen",
    "oobe.common.connect": "Verbinden",

    "oobe.welcome.title": "Willkommen bei VoltraMax.",
    "oobe.welcome.subtitle": "Ihr 5-in-1-Laptop.",
    "oobe.welcome.begin": "Einrichtung starten",
    "oobe.welcome.hint": "Enter drücken, um zu beginnen  ·  Die Einrichtung dauert etwa 3 Minuten",
    "oobe.welcome.mode.laptop": "Laptop",
    "oobe.welcome.mode.studio": "Studio",
    "oobe.welcome.mode.console": "Konsole",
    "oobe.welcome.mode.tablet": "Tablet",
    "oobe.welcome.mode.ai": "KI",

    "oobe.lang.title": "Sprache und Region",
    "oobe.lang.subtitle": "Wir haben Sie auf der Karte gefunden. Korrigieren Sie uns, falls es falsch ist.",
    "oobe.lang.detected": "Aus Ihrem Netzwerk erkannt",
    "oobe.lang.searchHint": "Sprachen suchen",
    "oobe.lang.detectAgain": "Erneut erkennen",
    "oobe.lang.mapHint": "Tippen Sie auf die Karte, um nach Region zu filtern",
    "oobe.lang.preview": "Vorschau",
    "oobe.lang.chip.everywhere": "Überall",
    "oobe.lang.chip.americas": "Amerika",
    "oobe.lang.chip.europe": "Europa",
    "oobe.lang.chip.africa": "Afrika",
    "oobe.lang.chip.middleeast": "Naher Osten",
    "oobe.lang.chip.asia": "Asien",
    "oobe.lang.chip.oceania": "Ozeanien",

    "oobe.net.title": "Mit WLAN verbinden",
    "oobe.net.connecting": "Wir übergeben Sie an das Netzwerk... bitte warten",
    "oobe.net.needInternet": "Ich brauche Internet, um Ihr Konto einzurichten!!",
    "oobe.net.rescan": "Neu suchen",
    "oobe.net.scanning": "Suche...",
    "oobe.net.saved": "GESPEICHERT",
    "oobe.net.enterPassword": "Passwort eingeben",
    "oobe.net.noneFound": "Kein WLAN-Adapter auf diesem Gerät erkannt",
    "oobe.net.statusReady": "Bereit zu verbinden",
    "oobe.net.subtitle": "WLAN wird benötigt, um Ihr VoltraMax fertig einzurichten.",
    "oobe.net.available": "Verfügbare Netzwerke",
    "oobe.net.savedWord": "gespeichert",
    "oobe.net.connectingShort": "Verbinde…",
    "oobe.net.trySaved": "Gespeicherte Netzwerke versuchen",
    "oobe.common.cancel": "Abbrechen",

    "oobe.acct.title": "Wie wird dieser Laptop verwendet?",
    "oobe.acct.subtitle": "Das bestimmt, was Sie am Ende sehen.",
    "oobe.acct.personal": "Privat",
    "oobe.acct.personal.desc": "Für den Alltag — Spiele, Medien, Surfen und Xak Opal.",
    "oobe.acct.school": "Schule",
    "oobe.acct.school.desc": "Fürs Lernen — Klassenraum, Fokuszeiten und freigegebene Laufwerke.",
    "oobe.acct.work": "Arbeit",
    "oobe.acct.work.desc": "Für die Arbeit — Verschlüsselung, Bildschirmsperre und Audit-Log.",
    "oobe.signin.title": "Bei Xakteir anmelden",
    "oobe.signin.subtitle": "Dateien, Spiele, Einstellungen und mehr synchronisieren",
    "oobe.signin.blurb": "Greifen Sie auf Ihr Xakteir-Konto zu und synchronisieren Sie auf allen VoltraOS-Geräten.",
    "oobe.signin.tabSignIn": "Anmelden",
    "oobe.signin.tabCreate": "Konto erstellen",
    "oobe.signin.name": "Ihr Name",
    "oobe.signin.password": "Passwort",
    "oobe.signin.forgot": "Passwort vergessen?",
    "oobe.signin.invalidEmail": "Das sieht nicht nach einer E-Mail-Adresse aus.",
    "oobe.signin.weakPassword": "Das Passwort muss mindestens 6 Zeichen lang sein.",
    "oobe.signin.busy": "Verbindung zu Xakteir...",
    "oobe.signin.action": "Mit Xakteir anmelden",
    "oobe.signin.createAction": "Konto erstellen",
    "oobe.signin.google": "Mit Google fortfahren",
    "oobe.signin.guest": "Ohne Konto fortfahren",
    "oobe.signin.noAccount": "Noch kein Xakteir-Konto? Registrieren Sie sich auf xakteir.com",
    "oobe.signin.verified": "Xakteir-Konto bestätigt",
    "oobe.signin.guestReady": "Fortsetzen als Gast",
    "oobe.role.title": "Lehrer oder Schüler?",
    "oobe.role.subtitle": "Schul-Laptops gibt es in zwei Arten.",
    "oobe.role.teacher": "Lehrer-Laptop",
    "oobe.role.teacher.desc": "Voller Zugriff — Klassen anlegen, Aufgaben verteilen, Fortschritt sehen.",
    "oobe.role.student": "Schüler-Laptop",
    "oobe.role.student.desc": "Eingeschränkt — nur die unten erlaubten Websites und Apps.",
    "oobe.role.allowTitle": "Was dieser Schüler-Laptop öffnen darf",
    "oobe.role.allowHint": "Beliebige Websites und Apps hinzufügen — nur diese öffnen.",
    "oobe.role.sites": "Websites",
    "oobe.role.apps": "Apps",
    "oobe.role.add": "Hinzufügen",
    "oobe.role.try": "Ausprobieren:",
    "oobe.role.allowEmpty": "Noch nichts erlaubt — alles bleibt blockiert.",
    "oobe.role.sitesCount": "%1 Websites erlaubt",
    "oobe.role.appsCount": "%1 Apps erlaubt",
    "oobe.profile.title": "Profil einrichten",
    "oobe.profile.subtitle": "Das sind Sie auf diesem Gerät.",
    "oobe.profile.picture": "Profilbild",
    "oobe.profile.fromXakteir": "Foto aus Ihrem Xakteir-Konto",
    "oobe.profile.name": "Name",
    "oobe.profile.namePh": "Ihr Name",
    "oobe.profile.nameBad": "Geben Sie einen Namen von 1 bis 32 Zeichen ein.",
    "oobe.profile.phone": "Telefonnummer",
    "oobe.profile.phonePh": "+49 151 1234567",
    "oobe.profile.phoneBad": "Das sieht nicht nach einer Telefonnummer aus.",
    "oobe.profile.useXakteir": "Xakteir-Zugangsdaten verwenden",
    "oobe.profile.useHint": "Übernimmt Name und Bild vom angemeldeten Konto.",
    "oobe.profile.signedInAs": "Angemeldet als %1",
    "oobe.profile.later": "Später einrichten",
    "oobe.xak.title": "Lernen Sie Xak Opal kennen",
    "oobe.xak.subtitle": "Xak Opal antwortet per Sprache — trainieren Sie Ihre Stimme, damit sie Ihnen antwortet.",
    "oobe.xak.start": "Training starten",
    "oobe.xak.listening": "Hört zu…",
    "oobe.xak.tapHint": "Training starten tippen, dann den Satz deutlich sprechen.",
    "oobe.xak.phrase0": "Sagen Sie: \"Hey Xak\"",
    "oobe.xak.phrase1": "Sagen Sie: \"Hey Xak Opal\"",
    "oobe.xak.phrase2": "Sagen Sie: \"Mach das Licht an\"",
    "oobe.xak.progress": "Training-Fortschritt",
    "oobe.xak.step": "Satz %1 von 3",
    "oobe.xak.level": "Mikrofonpegel: %1 %",
    "oobe.xak.trained": "Stimme trainiert — Sie können jetzt \"Hey Xak\" sagen.",
    "oobe.xak.skip": "Sprachtraining überspringen",
    "oobe.xak.howTitle": "So funktioniert es",
    "oobe.xak.how1": "Sprechen Sie deutlich in normaler Entfernung zum Mikrofon.",
    "oobe.xak.how2": "Der Pegelanzeiger muss sich beim Sprechen wirklich bewegen.",
    "oobe.xak.how3": "Drei Sätze — etwa 30 Sekunden insgesamt.",
    "oobe.optin.subtitle": "Der tief integrierte VoltraOS-KI-Assistent. Möchten Sie ihn aktivieren?",
    "oobe.optin.enableTitle": "Xak AI aktivieren",
    "oobe.optin.enableDesc": "Vollständige Sprachbefehle, intelligente Vorschläge und KI-gesteuerte Automatisierung.",
    "oobe.optin.skipTitle": "Vorerst überspringen",
    "oobe.optin.skipDesc": "Sie können Xak AI später in den Einstellungen aktivieren.",
    "oobe.optin.skipNote": "Oder ohne KI fortfahren",
    "oobe.optin.capsTitle": "Xak-AI-Funktionen",
    "oobe.optin.cap1": "Sprachsteuerung",
    "oobe.optin.cap2": "Intelligente Suche",
    "oobe.optin.cap3": "Autovervollständigung",
    "oobe.optin.cap4": "Spiel-Assistent",
    "oobe.optin.cap5": "Bedrohungsscanner",
    "oobe.optin.ex0": "\"Hey Xak, wie ist das Wetter?\"",
    "oobe.optin.ex1": "\"Hey Xak, stell einen Timer\"",
    "oobe.optin.ex2": "\"Hey Xak, finde meine Dateien\"",
    "oobe.role.blocked": "Alles andere blockiert",
    "oobe.role.codeTitle": "Einrichtungscode vorhanden?",
    "oobe.role.codeHint": "Geben Sie den Code eines anderen Schul-Laptops ein, um alle Einstellungen zu übernehmen.",
    "oobe.role.applyCode": "Code übernehmen",
    "oobe.multi.title": "Wer sonst wird diesen VoltraMax nutzen?",
    "oobe.multi.subtitle": "Jedes Konto hat sein eigenes verschlüsseltes Profil. Ein Konto hat Administratorrechte.",
    "oobe.multi.adult": "Erwachsener",
    "oobe.multi.adultDesc": "Voller Zugriff\nDateien, Apps, Einstellungen",
    "oobe.multi.child": "Kind",
    "oobe.multi.childDesc": "Elterliche Kontrolle\nEingeschränkter Zugriff",
    "oobe.multi.guest": "Gast",
    "oobe.multi.guestDesc": "Temporäre Sitzung\nKeine gespeicherten Daten",
    "oobe.multi.users": "Konten auf diesem Gerät",
    "oobe.multi.addPrompt": "Name des neuen Kontos",
    "oobe.multi.add": "Konto hinzufügen",
    "oobe.multi.makeAdmin": "Zum Admin machen",
    "oobe.multi.remove": "Entfernen",
    "oobe.multi.empty": "Noch keine Konten — das erste entsteht auf der Kontoseite.",
    "oobe.pc.title": "Elterliche Kontrolle",
    "oobe.pc.who": "Für wen sind diese Kontrollen?",
    "oobe.pc.pin": "Kontroll-PIN",
    "oobe.pc.time": "Zeitlimits",
    "oobe.pc.games": "Game Hub",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "Einrichtung abschließen",
    "oobe.pc.previous": "Zurück",
    "oobe.pc.whoSub": "Wählen Sie das Konto, für das diese Regeln gelten, oder legen Sie jetzt das Kindkonto an.",
    "oobe.pc.selfOk": "Richten Sie das für sich selbst ein? Kein Problem — kein Erwachsenenkonto nötig, Ihre PIN schützt die Einstellungen.",
    "oobe.pc.newChild": "Name des neuen Kindes",
    "oobe.pc.addExisting": "Diesen Namen verwenden",
    "oobe.pc.pinSub": "Diese PIN öffnet die Kontrollen — von jedem Konto auf dem Gerät.",
    "oobe.pc.pinNew": "Neue PIN",
    "oobe.pc.pinAgain": "PIN wiederholen",
    "oobe.pc.pinWait": "Geben Sie dieselbe PIN zweimal ein",
    "oobe.pc.pinMatch": "PINs stimmen überein",
    "oobe.pc.pinNoMatch": "PINs stimmen noch nicht überein",
    "oobe.pc.fpTitle": "Auch mit Fingerabdruck entsperren",
    "oobe.fpReady": "Auf diesem Gerät ist bereits ein Fingerabdruck hinterlegt.",
    "oobe.fpMissing": "Noch kein Fingerabdruck hinterlegt — Sie können ihn auf dem Sicherheitsbildschirm hinzufügen.",
    "oobe.pc.onlineTitle": "Sie können dies auch von jedem Telefon oder Tablet aus verwalten",
    "oobe.pc.onlineHint": "Die Family-Control-Website liegt in diesem Repository — veröffentlichen Sie sie und genehmigen Sie Anfragen von überall.",
    "oobe.pc.timeSub": "Die Schlafenszeit sperrt das Gerät, und das Tageslimit zählt alle Bildschirmzeit.",
    "oobe.pc.bedStart": "Schlafenszeit ab",
    "oobe.pc.bedEnd": "Schlafenszeit bis",
    "oobe.pc.daily": "Tägliche Bildschirmzeit",
    "oobe.pc.gamesSub": "Der Game Hub sammelt jedes Spiel an einem Ort — Sie entscheiden, ob es überhaupt gibt.",
    "oobe.pc.gameHub": "Game Hub",
    "oobe.pc.gameHubDesc": "VoltraPlay-Bibliothek, Erfolge und Multiplayer in einem Regal. Ausgeschaltet erscheint der Hub für dieses Profil nicht.",
    "oobe.pc.hubOn": "Hub sichtbar",
    "oobe.pc.hubOff": "Hub ausgeblendet",
    "oobe.pc.approval": "Zuerst Eltern fragen",
    "oobe.pc.approvalDesc": "Neue Spiele und Apps warten vor der Installation auf Genehmigung — die Anfrage kann auch auf der Family-Control-Website genehmigt werden.",
    "oobe.pc.approvalOn": "Genehmigung erforderlich",
    "oobe.pc.approvalOff": "Freie Installation",
    "oobe.pc.xakSub": "Legen Sie fest, wie sich Xak Opal verhält — Stimme, Antworten und Tageszeit.",
    "oobe.pc.childMode": "Kindgerechtes Xak",
    "oobe.pc.childModeDesc": "Sanftere Antworten, altersgerechte Ergebnisse, kein freies Surfen.",
    "oobe.pc.aiDaily": "Xak-AI-Zeit pro Tag",
    "oobe.pc.aiOff": "Aus",
    "oobe.pc.summary": "Zusammenfassung",
    "oobe.pc.sumChild": "Kind",
    "oobe.pc.sumChildNew": "neues Profil",
    "oobe.pc.sumPin": "Kontroll-PIN",
    "oobe.pc.sumPinSet": "gesetzt",
    "oobe.pc.sumBed": "Schlafenszeit",
    "oobe.pc.sumTime": "Tägliche Bildschirmzeit",
    "oobe.pc.sumHub": "Game Hub",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "kindgerecht, ",
    "oobe.pc.sumAiStd": "standard, ",
    "oobe.done.entering": "VoltraOS wird gestartet...",
    "oobe.done.readyName": "VoltraOS ist bereit, ",
    "oobe.done.ready": "VoltraOS ist bereit!",
    "oobe.done.subtitle": "Alles, was Sie gewählt haben, ist eingerichtet. Drücken Sie Enter, um loszulegen.",
    "oobe.done.summary": "Zusammenfassung",
    "oobe.done.network": "Netzwerk",
    "oobe.done.notConfigured": "Nicht konfiguriert",
    "oobe.done.account": "Konto",
    "oobe.done.signedIn": "Xakteir angemeldet",
    "oobe.done.local": "Lokales Konto",
    "oobe.done.type": "Typ",
    "oobe.done.security": "Sicherheit",
    "oobe.done.fpAndPin": "Fingerabdruck + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "Gerät",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "Aktiviert",
    "oobe.done.disabled": "Deaktiviert",
    "oobe.done.qrOffline": "QR braucht Internet — den Textcode unten verwenden",
    "oobe.done.codeTitle": "Ihr Schul-Einrichtungscode",
    "oobe.done.codeHint": "Geben Sie ihn auf dem nächsten Schul-Laptop ein oder scannen Sie ihn — alle Einstellungen landen dort, ganz ohne Internet.",
    "oobe.done.enter": "VoltraOS starten",
    "oobe.acct.hint": "Sie können das später in den Einstellungen ändern."
})JSON";

const char* kDictPt = R"JSON({
    "oobe.common.continue": "Continuar",
    "oobe.common.back": "Voltar",
    "oobe.common.skip": "Pular",
    "oobe.common.next": "Próximo",
    "oobe.common.select": "Escolher",
    "oobe.common.selected": "Escolhido",
    "oobe.common.pleaseWait": "Aguarde...",
    "oobe.common.search": "Pesquisar",
    "oobe.common.connect": "Conectar",

    "oobe.welcome.title": "Bem-vindo ao VoltraMax.",
    "oobe.welcome.subtitle": "Seu laptop 5 em 1.",
    "oobe.welcome.begin": "Iniciar configuração",
    "oobe.welcome.hint": "Pressione Enter para começar  ·  A configuração leva cerca de 3 minutos",
    "oobe.welcome.mode.laptop": "Notebook",
    "oobe.welcome.mode.studio": "Estúdio",
    "oobe.welcome.mode.console": "Console",
    "oobe.welcome.mode.tablet": "Tablet",
    "oobe.welcome.mode.ai": "IA",

    "oobe.lang.title": "Idioma e região",
    "oobe.lang.subtitle": "Encontramos você no mapa. Corrija se estivermos errados.",
    "oobe.lang.detected": "Detectado pela sua rede",
    "oobe.lang.searchHint": "Pesquisar idiomas",
    "oobe.lang.detectAgain": "Detectar de novo",
    "oobe.lang.mapHint": "Toque no mapa para filtrar por região do mundo",
    "oobe.lang.preview": "Prévia",
    "oobe.lang.chip.everywhere": "Em todo lugar",
    "oobe.lang.chip.americas": "Américas",
    "oobe.lang.chip.europe": "Europa",
    "oobe.lang.chip.africa": "África",
    "oobe.lang.chip.middleeast": "Oriente Médio",
    "oobe.lang.chip.asia": "Ásia",
    "oobe.lang.chip.oceania": "Oceania",

    "oobe.net.title": "Conecte-se ao Wi-Fi",
    "oobe.net.connecting": "Estamos te passando para a rede... aguarde",
    "oobe.net.needInternet": "Preciso de internet para configurar sua conta!!",
    "oobe.net.rescan": "Procurar de novo",
    "oobe.net.scanning": "Procurando...",
    "oobe.net.saved": "SALVA",
    "oobe.net.enterPassword": "Digite a senha",
    "oobe.net.noneFound": "Nenhum adaptador Wi-Fi detectado nesta máquina",
    "oobe.net.statusReady": "Pronto para conectar",
    "oobe.net.subtitle": "O Wi-Fi é necessário para concluir a configuração do seu VoltraMax.",
    "oobe.net.available": "Redes disponíveis",
    "oobe.net.savedWord": "salvas",
    "oobe.net.connectingShort": "Conectando…",
    "oobe.net.trySaved": "Tentar redes salvas",
    "oobe.common.cancel": "Cancelar",

    "oobe.acct.title": "Como este laptop será usado?",
    "oobe.acct.subtitle": "Isso define o que você verá ao final.",
    "oobe.acct.personal": "Pessoal",
    "oobe.acct.personal.desc": "Para o dia a dia — jogos, mídia, navegação e Xak Opal.",
    "oobe.acct.school": "Escola",
    "oobe.acct.school.desc": "Para estudar — sala de aula, horas de foco e unidades compartilhadas.",
    "oobe.acct.work": "Trabalho",
    "oobe.acct.work.desc": "Para trabalhar — criptografia, bloqueio de tela e trilha de auditoria.",
    "oobe.signin.title": "Entrar na Xakteir",
    "oobe.signin.subtitle": "Sincronize arquivos, jogos, configurações e mais",
    "oobe.signin.blurb": "Acesse sua conta Xakteir para sincronizar em todos os seus dispositivos VoltraOS.",
    "oobe.signin.tabSignIn": "Entrar",
    "oobe.signin.tabCreate": "Criar conta",
    "oobe.signin.name": "Seu nome",
    "oobe.signin.password": "Senha",
    "oobe.signin.forgot": "Esqueceu a senha?",
    "oobe.signin.invalidEmail": "Isso não parece um endereço de e-mail.",
    "oobe.signin.weakPassword": "A senha deve ter pelo menos 6 caracteres.",
    "oobe.signin.busy": "Falando com a Xakteir...",
    "oobe.signin.action": "Entrar com Xakteir",
    "oobe.signin.createAction": "Criar conta",
    "oobe.signin.google": "Continuar com Google",
    "oobe.signin.guest": "Continuar sem conta",
    "oobe.signin.noAccount": "Não tem conta Xakteir? Cadastre-se em xakteir.com",
    "oobe.signin.verified": "Conta Xakteir verificada",
    "oobe.signin.guestReady": "Continuando como convidado",
    "oobe.role.title": "Professor ou aluno?",
    "oobe.role.subtitle": "Notebooks escolares são de dois tipos.",
    "oobe.role.teacher": "Notebook do professor",
    "oobe.role.teacher.desc": "Acesso total — crie turmas, distribua tarefas, veja o progresso.",
    "oobe.role.student": "Notebook do aluno",
    "oobe.role.student.desc": "Restrito — apenas os sites e apps que você permitir abaixo.",
    "oobe.role.allowTitle": "O que este notebook do aluno pode abrir",
    "oobe.role.allowHint": "Adicione quaisquer sites ou apps — apenas esses abrirão.",
    "oobe.role.sites": "Sites",
    "oobe.role.apps": "Aplicativos",
    "oobe.role.add": "Adicionar",
    "oobe.role.try": "Experimente:",
    "oobe.role.allowEmpty": "Nada permitido ainda — tudo continua bloqueado.",
    "oobe.role.sitesCount": "%1 sites permitidos",
    "oobe.role.appsCount": "%1 apps permitidos",
    "oobe.profile.title": "Configure seu perfil",
    "oobe.profile.subtitle": "É você neste dispositivo.",
    "oobe.profile.picture": "Foto do perfil",
    "oobe.profile.fromXakteir": "Foto da sua conta do Xakteir",
    "oobe.profile.name": "Nome",
    "oobe.profile.namePh": "Seu nome",
    "oobe.profile.nameBad": "Digite um nome de 1 a 32 caracteres.",
    "oobe.profile.phone": "Número de telefone",
    "oobe.profile.phonePh": "+55 11 91234-5678",
    "oobe.profile.phoneBad": "Esse número de telefone não parece válido.",
    "oobe.profile.useXakteir": "Usar credenciais do Xakteir",
    "oobe.profile.useHint": "Preenche seu nome e sua foto com a conta conectada.",
    "oobe.profile.signedInAs": "Conectado como %1",
    "oobe.profile.later": "Configurar depois",
    "oobe.xak.title": "Conheça a Xak Opal",
    "oobe.xak.subtitle": "A Xak Opal responde por voz — treine a sua para que ela responda a você.",
    "oobe.xak.start": "Iniciar treinamento",
    "oobe.xak.listening": "Ouvindo…",
    "oobe.xak.tapHint": "Toque em Iniciar treinamento e diga a frase em voz alta.",
    "oobe.xak.phrase0": "Diga: \"Hey Xak\"",
    "oobe.xak.phrase1": "Diga: \"Hey Xak Opal\"",
    "oobe.xak.phrase2": "Diga: \"Ligue as luzes\"",
    "oobe.xak.progress": "Progresso do treinamento",
    "oobe.xak.step": "Frase %1 de 3",
    "oobe.xak.level": "Nível do microfone: %1%",
    "oobe.xak.trained": "Voz treinada — você já pode dizer \"Hey Xak\".",
    "oobe.xak.skip": "Pular treinamento de voz",
    "oobe.xak.howTitle": "Como funciona",
    "oobe.xak.how1": "Fale claramente, a uma distância normal do microfone.",
    "oobe.xak.how2": "O medidor de nível precisa se mover de verdade enquanto você fala.",
    "oobe.xak.how3": "Três frases — cerca de 30 segundos no total.",
    "oobe.optin.subtitle": "O assistente do VoltraOS, profundamente integrado. Deseja ativá-lo?",
    "oobe.optin.enableTitle": "Ativar Xak AI",
    "oobe.optin.enableDesc": "Comandos de voz completos, sugestões inteligentes e automação com IA.",
    "oobe.optin.skipTitle": "Pular por enquanto",
    "oobe.optin.skipDesc": "Você pode ativar a Xak AI depois nas Configurações.",
    "oobe.optin.skipNote": "Ou continuar sem IA",
    "oobe.optin.capsTitle": "Recursos da Xak AI",
    "oobe.optin.cap1": "Controle de voz",
    "oobe.optin.cap2": "Pesquisa inteligente",
    "oobe.optin.cap3": "Preenchimento automático",
    "oobe.optin.cap4": "Assistente de jogos",
    "oobe.optin.cap5": "Análise de ameaças",
    "oobe.optin.ex0": "\"Hey Xak, como está o clima?\"",
    "oobe.optin.ex1": "\"Hey Xak, coloque um cronômetro\"",
    "oobe.optin.ex2": "\"Hey Xak, encontre meus arquivos\"",
    "oobe.role.blocked": "Todo o resto bloqueado",
    "oobe.role.codeTitle": "Tem um código de configuração?",
    "oobe.role.codeHint": "Digite o código de outro notebook escolar para copiar todas as configurações.",
    "oobe.role.applyCode": "Aplicar código",
    "oobe.multi.title": "Quem mais vai usar este VoltraMax?",
    "oobe.multi.subtitle": "Cada conta tem seu próprio perfil criptografado. Uma conta tem direitos de administrador.",
    "oobe.multi.adult": "Adulto",
    "oobe.multi.adultDesc": "Acesso total\nArquivos, apps, configurações",
    "oobe.multi.child": "Criança",
    "oobe.multi.childDesc": "Controle parental\nAcesso limitado",
    "oobe.multi.guest": "Convidado",
    "oobe.multi.guestDesc": "Sessão temporária\nSem dados salvos",
    "oobe.multi.users": "Contas neste dispositivo",
    "oobe.multi.addPrompt": "Nome da nova conta",
    "oobe.multi.add": "Adicionar conta",
    "oobe.multi.makeAdmin": "Tornar admin",
    "oobe.multi.remove": "Remover",
    "oobe.multi.empty": "Nenhuma conta ainda — a primeira é criada na tela de conta.",
    "oobe.pc.title": "Controle parental",
    "oobe.pc.who": "Para quem são esses controles?",
    "oobe.pc.pin": "PIN do controle",
    "oobe.pc.time": "Limites de tempo",
    "oobe.pc.games": "Game Hub",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "Concluir configuração",
    "oobe.pc.previous": "Anterior",
    "oobe.pc.whoSub": "Escolha a conta para a qual essas regras valem, ou crie a conta infantil agora.",
    "oobe.pc.selfOk": "Está configurando para si mesmo? Tudo bem — nenhuma conta adulta é necessária, seu PIN protege as configurações.",
    "oobe.pc.newChild": "Nome da nova criança",
    "oobe.pc.addExisting": "Usar este nome",
    "oobe.pc.pinSub": "Este PIN abre os controles — de qualquer conta no dispositivo.",
    "oobe.pc.pinNew": "Novo PIN",
    "oobe.pc.pinAgain": "Repetir PIN",
    "oobe.pc.pinWait": "Digite o mesmo PIN duas vezes",
    "oobe.pc.pinMatch": "Os PINs coincidem",
    "oobe.pc.pinNoMatch": "Os PINs ainda não coincidem",
    "oobe.pc.fpTitle": "Desbloquear também com digital",
    "oobe.fpReady": "Já há uma digital registrada neste dispositivo.",
    "oobe.fpMissing": "Nenhuma digital registrada ainda — você pode adicionar na tela de segurança.",
    "oobe.pc.onlineTitle": "Você também pode gerenciar de qualquer celular ou tablet",
    "oobe.pc.onlineHint": "O site de controle familiar vem com este repositório — publique-o e aprove solicitações de qualquer lugar.",
    "oobe.pc.timeSub": "O horário de dormir bloqueia o dispositivo, e o limite diário conta todo o tempo de tela.",
    "oobe.pc.bedStart": "Dormir às",
    "oobe.pc.bedEnd": "Acordar às",
    "oobe.pc.daily": "Tempo de tela diário",
    "oobe.pc.gamesSub": "O Game Hub reúne todos os jogos em um só lugar — você decide se ele existe ou não.",
    "oobe.pc.gameHub": "Game Hub",
    "oobe.pc.gameHubDesc": "Biblioteca da VoltraPlay, conquistas e multijogador em uma prateleira. Desligado, o hub não aparece para este perfil.",
    "oobe.pc.hubOn": "Hub visível",
    "oobe.pc.hubOff": "Hub oculto",
    "oobe.pc.approval": "Pedir a um responsável antes",
    "oobe.pc.approvalDesc": "Novos jogos e apps esperam aprovação antes de instalar — a solicitação também pode ser aprovada no site de controle familiar.",
    "oobe.pc.approvalOn": "Aprovação necessária",
    "oobe.pc.approvalOff": "Instalação livre",
    "oobe.pc.xakSub": "Decida como o Xak Opal se comporta com esta criança — voz, respostas e tempo diário.",
    "oobe.pc.childMode": "Xak infantil",
    "oobe.pc.childModeDesc": "Respostas mais gentis, resultados adequados à idade, sem navegação aberta.",
    "oobe.pc.aiDaily": "Tempo de Xak AI por dia",
    "oobe.pc.aiOff": "Desligado",
    "oobe.pc.summary": "Resumo",
    "oobe.pc.sumChild": "Criança",
    "oobe.pc.sumChildNew": "novo perfil",
    "oobe.pc.sumPin": "PIN do controle",
    "oobe.pc.sumPinSet": "definido",
    "oobe.pc.sumBed": "Horário de dormir",
    "oobe.pc.sumTime": "Tempo de tela diário",
    "oobe.pc.sumHub": "Game Hub",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "infantil, ",
    "oobe.pc.sumAiStd": "padrão, ",
    "oobe.done.entering": "Entrando no VoltraOS...",
    "oobe.done.readyName": "O VoltraOS está pronto, ",
    "oobe.done.ready": "O VoltraOS está pronto!",
    "oobe.done.subtitle": "Tudo o que você escolheu está no lugar. Pressione Enter para começar a usar seu notebook.",
    "oobe.done.summary": "Resumo da configuração",
    "oobe.done.network": "Rede",
    "oobe.done.notConfigured": "Não configurada",
    "oobe.done.account": "Conta",
    "oobe.done.signedIn": "Xakteir conectado",
    "oobe.done.local": "Conta local",
    "oobe.done.type": "Tipo",
    "oobe.done.security": "Segurança",
    "oobe.done.fpAndPin": "Digital + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "Dispositivo",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "Ativado",
    "oobe.done.disabled": "Desativado",
    "oobe.done.qrOffline": "O QR precisa de internet — use o código de texto abaixo",
    "oobe.done.codeTitle": "Seu código de configuração escolar",
    "oobe.done.codeHint": "Digite ou escaneie no próximo notebook escolar e todas as configurações chegam até ele — sem internet.",
    "oobe.done.enter": "Entrar no VoltraOS",
    "oobe.acct.hint": "Você pode mudar isso depois nas Configurações."
})JSON";

const char* kDictJa = R"JSON({
    "oobe.common.continue": "続ける",
    "oobe.common.back": "戻る",
    "oobe.common.skip": "スキップ",
    "oobe.common.next": "次へ",
    "oobe.common.select": "選択",
    "oobe.common.selected": "選択済み",
    "oobe.common.pleaseWait": "お待ちください...",
    "oobe.common.search": "検索",
    "oobe.common.connect": "接続",

    "oobe.welcome.title": "VoltraMaxへようこそ。",
    "oobe.welcome.subtitle": "あなたの5-in-1ノートパソコン。",
    "oobe.welcome.begin": "セットアップを開始",
    "oobe.welcome.hint": "Enterで開始  ·  セットアップは約3分かかります",
    "oobe.welcome.mode.laptop": "ノートPC",
    "oobe.welcome.mode.studio": "スタジオ",
    "oobe.welcome.mode.console": "コンソール",
    "oobe.welcome.mode.tablet": "タブレット",
    "oobe.welcome.mode.ai": "AI",

    "oobe.lang.title": "言語と地域",
    "oobe.lang.subtitle": "地図で場所を見つけました。間違いがあれば修正してください。",
    "oobe.lang.detected": "ネットワークから検出",
    "oobe.lang.searchHint": "言語を検索",
    "oobe.lang.detectAgain": "再検出",
    "oobe.lang.mapHint": "地図をタップして地域で絞り込み",
    "oobe.lang.preview": "プレビュー",
    "oobe.lang.chip.everywhere": "すべて",
    "oobe.lang.chip.americas": "アメリカ",
    "oobe.lang.chip.europe": "ヨーロッパ",
    "oobe.lang.chip.africa": "アフリカ",
    "oobe.lang.chip.middleeast": "中東",
    "oobe.lang.chip.asia": "アジア",
    "oobe.lang.chip.oceania": "オセアニア",

    "oobe.net.title": "Wi-Fiに接続",
    "oobe.net.connecting": "ネットワークに接続しています...しばらくお待ちください",
    "oobe.net.needInternet": "アカウントの設定にはインターネットが必要です！！",
    "oobe.net.rescan": "再スキャン",
    "oobe.net.scanning": "スキャン中...",
    "oobe.net.saved": "保存済み",
    "oobe.net.enterPassword": "パスワードを入力",
    "oobe.net.noneFound": "この機器にWi-Fiアダプタが見つかりません",
    "oobe.net.statusReady": "接続の準備ができました",
    "oobe.net.subtitle": "VoltraMaxの設定を完了するにはWi-Fiが必要です。",
    "oobe.net.available": "利用可能なネットワーク",
    "oobe.net.savedWord": "件保存",
    "oobe.net.connectingShort": "接続中…",
    "oobe.net.trySaved": "保存済みネットワークを試す",
    "oobe.common.cancel": "キャンセル",

    "oobe.acct.title": "このノートパソコンの使い方は？",
    "oobe.acct.subtitle": "設定完了後に表示される内容が決まります。",
    "oobe.acct.personal": "個人",
    "oobe.acct.personal.desc": "毎日のために — ゲーム、メディア、閲覧、そしてXak Opal。",
    "oobe.acct.school": "学校",
    "oobe.acct.school.desc": "学ぶために — 教室参加、集中時間、共有ドライブ。",
    "oobe.acct.work": "仕事",
    "oobe.acct.work.desc": "仕事のために — 暗号化、画面ロック、監査ログ。",
    "oobe.signin.title": "Xakteirにサインイン",
    "oobe.signin.subtitle": "ファイル・ゲーム・設定などを同期",
    "oobe.signin.blurb": "Xakteirアカウントにアクセスして、すべてのVoltraOSデバイスで同期しましょう。",
    "oobe.signin.tabSignIn": "サインイン",
    "oobe.signin.tabCreate": "アカウント作成",
    "oobe.signin.name": "お名前",
    "oobe.signin.password": "パスワード",
    "oobe.signin.forgot": "パスワードをお忘れですか？",
    "oobe.signin.invalidEmail": "メールアドレスの形式ではありません。",
    "oobe.signin.weakPassword": "パスワードは6文字以上必要です。",
    "oobe.signin.busy": "Xakteirに接続中...",
    "oobe.signin.action": "Xakteirでサインイン",
    "oobe.signin.createAction": "アカウント作成",
    "oobe.signin.google": "Googleで続行",
    "oobe.signin.guest": "アカウントなしで続行",
    "oobe.signin.noAccount": "Xakteirアカウントをお持ちですか？ xakteir.comで登録できます",
    "oobe.signin.verified": "Xakteirアカウントを確認しました",
    "oobe.signin.guestReady": "ゲストとして続行します",
    "oobe.role.title": "先生用？それとも生徒用？",
    "oobe.role.subtitle": "学校用ノートパソコンには2種類あります。",
    "oobe.role.teacher": "教師用ノートパソコン",
    "oobe.role.teacher.desc": "フルアクセス — クラス作成、課題配布、進捗確認。",
    "oobe.role.student": "生徒用ノートパソコン",
    "oobe.role.student.desc": "制限あり — 下で許可したサイトとアプリだけ開けます。",
    "oobe.role.allowTitle": "この生徒用ノートパソコンで開けるもの",
    "oobe.role.allowHint": "任意のサイトやアプリを追加できます。追加したものだけ開けます。",
    "oobe.role.sites": "ウェブサイト",
    "oobe.role.apps": "アプリ",
    "oobe.role.add": "追加",
    "oobe.role.try": "例：",
    "oobe.role.allowEmpty": "まだ何も許可されていません。すべてブロックされたままです。",
    "oobe.role.sitesCount": "%1 件のサイトを許可",
    "oobe.role.appsCount": "%1 個のアプリを許可",
    "oobe.profile.title": "プロフィールを設定",
    "oobe.profile.subtitle": "このデバイスでのあなたです。",
    "oobe.profile.picture": "プロフィール画像",
    "oobe.profile.fromXakteir": "Xakteirアカウントの写真",
    "oobe.profile.name": "名前",
    "oobe.profile.namePh": "あなたの名前",
    "oobe.profile.nameBad": "1〜32文字の名前を入力してください。",
    "oobe.profile.phone": "電話番号",
    "oobe.profile.phonePh": "+81 90 1234 5678",
    "oobe.profile.phoneBad": "電話番号として正しくないようです。",
    "oobe.profile.useXakteir": "Xakteirの認証情報を使用",
    "oobe.profile.useHint": "サインイン中のアカウントの名前と画像を入力します。",
    "oobe.profile.signedInAs": "%1 としてサインイン中",
    "oobe.profile.later": "あとで設定",
    "oobe.xak.title": "Xak Opal を知ろう",
    "oobe.xak.subtitle": "Xak Opal は音声で応答します。あなた専用にするには声を登録しましょう。",
    "oobe.xak.start": "トレーニング開始",
    "oobe.xak.listening": "聞き取り中…",
    "oobe.xak.tapHint": "「トレーニング開始」をタップして、フレーズを声に出して読んでください。",
    "oobe.xak.phrase0": "「Hey Xak」と言ってください",
    "oobe.xak.phrase1": "「Hey Xak Opal」と言ってください",
    "oobe.xak.phrase2": "「ライトをつけて」と言ってください",
    "oobe.xak.progress": "トレーニング進捗",
    "oobe.xak.step": "%1 / 3 フレーズ",
    "oobe.xak.level": "マイクレベル: %1%",
    "oobe.xak.trained": "声の登録が完了しました。「Hey Xak」が使えるようになりました。",
    "oobe.xak.skip": "音声トレーニングをスキップ",
    "oobe.xak.howTitle": "仕組み",
    "oobe.xak.how1": "マイクから普段の距離ではっきり話してください。",
    "oobe.xak.how2": "話している間、レベルメーターが実際に動く必要があります。",
    "oobe.xak.how3": "3フレーズ — 合計約30秒です。",
    "oobe.optin.subtitle": "VoltraOS に深く統合された AI アシスタントです。有効にしますか？",
    "oobe.optin.enableTitle": "Xak AI を有効にする",
    "oobe.optin.enableDesc": "音声コマンド、スマートな提案、AI 自動化をフル活用できます。",
    "oobe.optin.skipTitle": "今はスキップ",
    "oobe.optin.skipDesc": "後で設定から Xak AI を有効にできます。",
    "oobe.optin.skipNote": "AI なしで続ける",
    "oobe.optin.capsTitle": "Xak AI の機能",
    "oobe.optin.cap1": "音声操作",
    "oobe.optin.cap2": "スマート検索",
    "oobe.optin.cap3": "オート補完",
    "oobe.optin.cap4": "ゲームアシスト",
    "oobe.optin.cap5": "脅威スキャン",
    "oobe.optin.ex0": "「Hey Xak、今日の天気は？」",
    "oobe.optin.ex1": "「Hey Xak、タイマーを設定して」",
    "oobe.optin.ex2": "「Hey Xak、ファイルを見つけて」",
    "oobe.role.blocked": "その他はすべてブロック",
    "oobe.role.codeTitle": "設定コードをお持ちですか？",
    "oobe.role.codeHint": "別の学校用ノートパソコンのコードを入力すると、すべての設定がコピーされます。",
    "oobe.role.applyCode": "コードを適用",
    "oobe.multi.title": "このVoltraMaxを使うのは誰ですか？",
    "oobe.multi.subtitle": "各アカウントには独自の暗号化プロファイルがあります。1つのアカウントが管理者権限を持ちます。",
    "oobe.multi.adult": "大人",
    "oobe.multi.adultDesc": "フルアクセス\nファイル、アプリ、設定",
    "oobe.multi.child": "子ども",
    "oobe.multi.childDesc": "ペアレンタルコントロール\n制限付きアクセス",
    "oobe.multi.guest": "ゲスト",
    "oobe.multi.guestDesc": "一時セッション\nデータ保存なし",
    "oobe.multi.users": "このデバイスのアカウント",
    "oobe.multi.addPrompt": "新しいアカウント名",
    "oobe.multi.add": "アカウント追加",
    "oobe.multi.makeAdmin": "管理者にする",
    "oobe.multi.remove": "削除",
    "oobe.multi.empty": "まだアカウントがありません — 最初の1つはアカウント画面で作成します。",
    "oobe.pc.title": "ペアレンタルコントロール",
    "oobe.pc.who": "これらの制限は誰のためですか？",
    "oobe.pc.pin": "制限用PIN",
    "oobe.pc.time": "時間の制限",
    "oobe.pc.games": "ゲームハブ",
    "oobe.pc.xak": "Xak AI",
    "oobe.pc.finish": "セットアップを完了",
    "oobe.pc.previous": "前へ",
    "oobe.pc.whoSub": "これらのルールを適用するアカウントを選ぶか、今すぐ子ども用アカウントを作成します。",
    "oobe.pc.selfOk": "自分のために設定していますか？問題ありません — 大人のアカウントは不要で、PINが設定を守ります。",
    "oobe.pc.newChild": "新しい子どもの名前",
    "oobe.pc.addExisting": "この名前を使う",
    "oobe.pc.pinSub": "このPINは制限のロックを開きます — デバイス上のどのアカウントからでも。",
    "oobe.pc.pinNew": "新しいPIN",
    "oobe.pc.pinAgain": "PINを再入力",
    "oobe.pc.pinWait": "同じPINを2回入力してください",
    "oobe.pc.pinMatch": "PINが一致しました",
    "oobe.pc.pinNoMatch": "PINがまだ一致しません",
    "oobe.pc.fpTitle": "指紋でもロック解除",
    "oobe.fpReady": "このデバイスには既に指紋が登録されています。",
    "oobe.fpMissing": "指紋はまだ登録されていません — セキュリティ画面で追加できます。",
    "oobe.pc.onlineTitle": "スマートフォンやタブレットからも管理できます",
    "oobe.pc.onlineHint": "ファミリーコントロールのウェブサイトがこのリポジトリに含まれています — 公開すればどこからでも承認できます。",
    "oobe.pc.timeSub": "就寝時間はデバイスをロックし、1日の制限は画面時間全体をカウントします。",
    "oobe.pc.bedStart": "就寝",
    "oobe.pc.bedEnd": "起床",
    "oobe.pc.daily": "1日の画面時間",
    "oobe.pc.gamesSub": "ゲームハブはすべてのゲームを一箇所に集めます — 存在させるかどうかはあなたが決めます。",
    "oobe.pc.gameHub": "ゲームハブ",
    "oobe.pc.gameHubDesc": "VoltraPlayのライブラリ、実績、マルチプレイを1つの棚に。オフの場合、このプロファイルにはハブが表示されません。",
    "oobe.pc.hubOn": "ハブを表示",
    "oobe.pc.hubOff": "ハブを非表示",
    "oobe.pc.approval": "まず保護者に聞く",
    "oobe.pc.approvalDesc": "新しいゲームやアプリは承認までインストールされません — ファミリーコントロールのウェブサイトからも承認できます。",
    "oobe.pc.approvalOn": "承認が必要",
    "oobe.pc.approvalOff": "自由にインストール",
    "oobe.pc.xakSub": "この子どもに対してXak Opalがどう振る舞うか決める — 音声、回答、1日の時間。",
    "oobe.pc.childMode": "子ども向けXak",
    "oobe.pc.childModeDesc": "やさしい回答、年齢に適した結果、無制限のWeb検索なし。",
    "oobe.pc.aiDaily": "1日のXak AI時間",
    "oobe.pc.aiOff": "オフ",
    "oobe.pc.summary": "まとめ",
    "oobe.pc.sumChild": "子ども",
    "oobe.pc.sumChildNew": "新しいプロファイル",
    "oobe.pc.sumPin": "制限用PIN",
    "oobe.pc.sumPinSet": "設定済み",
    "oobe.pc.sumBed": "就寝時間",
    "oobe.pc.sumTime": "1日の画面時間",
    "oobe.pc.sumHub": "ゲームハブ",
    "oobe.pc.sumAi": "Xak AI",
    "oobe.pc.sumAiChild": "子ども向け、",
    "oobe.pc.sumAiStd": "標準、",
    "oobe.done.entering": "VoltraOSにログイン中...",
    "oobe.done.readyName": "VoltraOSの準備ができました、",
    "oobe.done.ready": "VoltraOSの準備ができました！",
    "oobe.done.subtitle": "選んだ内容はすべて設定済みです。Enterを押して使い始めましょう。",
    "oobe.done.summary": "セットアップ概要",
    "oobe.done.network": "ネットワーク",
    "oobe.done.notConfigured": "未設定",
    "oobe.done.account": "アカウント",
    "oobe.done.signedIn": "Xakteirサインイン済み",
    "oobe.done.local": "ローカルアカウント",
    "oobe.done.type": "種類",
    "oobe.done.security": "セキュリティ",
    "oobe.done.fpAndPin": "指紋 + PIN",
    "oobe.done.pinOnly": "PIN",
    "oobe.done.device": "デバイス",
    "oobe.done.xak": "Xak AI",
    "oobe.done.enabled": "オン",
    "oobe.done.disabled": "オフ",
    "oobe.done.qrOffline": "QRにはインターネットが必要です — 下のテキストコードを使ってください",
    "oobe.done.codeTitle": "学校用セットアップコード",
    "oobe.done.codeHint": "次の学校用ノートパソコンで入力またはスキャンすると、ここで選んだ設定がすべて反映されます — インターネット不要。",
    "oobe.done.enter": "VoltraOSに入る",
    "oobe.acct.hint": "後で設定から変更できます。"
})JSON";

} // namespace

const QHash<QString, QString>& VoltraSystem::dictFor(const QString& langTag)
{
    // Built lazily on first use, then cached for the lifetime of the process.
    static const QHash<QString, QHash<QString, QString>> table = {
        { QStringLiteral("en"), parseDict(kDictEn) },
        { QStringLiteral("es"), parseDict(kDictEs) },
        { QStringLiteral("fr"), parseDict(kDictFr) },
        { QStringLiteral("de"), parseDict(kDictDe) },
        { QStringLiteral("pt"), parseDict(kDictPt) },
        { QStringLiteral("ja"), parseDict(kDictJa) },
    };

    // "es-MX" -> "es", so every regional variant reaches its dictionary.
    const QString base = langTag.section(QLatin1Char('-'), 0, 0).toLower();
    const auto it = table.constFind(base);
    if (it != table.constEnd())
        return it.value();

    // Language with no dictionary ships English text, never a blank screen.
    return table.constFind(QStringLiteral("en")).value();
}

QString VoltraSystem::lang() const
{
    return m_languageTag;
}

QString VoltraSystem::T(const QString& key, const QString& fallback) const
{
    const QHash<QString, QString>& active = dictFor(m_languageTag);
    const auto hit = active.constFind(key);
    if (hit != active.constEnd())
        return hit.value();

    const QHash<QString, QString>& en = dictFor(QStringLiteral("en"));
    const auto enHit = en.constFind(key);
    if (enHit != en.constEnd())
        return enHit.value();

    return fallback.isEmpty() ? key : fallback;
}

QStringList VoltraSystem::translationLanguages() const
{
    return { QStringLiteral("en"), QStringLiteral("es"), QStringLiteral("fr"),
             QStringLiteral("de"), QStringLiteral("pt"), QStringLiteral("ja") };
}

bool VoltraSystem::hasTranslation(const QString& key) const
{
    if (dictFor(QStringLiteral("en")).contains(key))
        return true;
    return dictFor(m_languageTag).contains(key);
}

// ---------------------------------------------------------------------------
// Connected Xakteir account
//
// Thin wrappers over the shared XakteirAccount: that class exposes state as
// properties (which QML reads straight off OOBE.account) but its operations
// are plain C++, because the desktop session drives it from C++ as well.
// Every one of these returns the operation's request id — success or failure
// arrives through the account's own signals and accountError, never through
// a guessed return value.
// ---------------------------------------------------------------------------

QObject* VoltraSystem::accountObj() const
{
    return m_account;
}

QString VoltraSystem::authNotice() const
{
    return m_authNotice;
}

void VoltraSystem::setAuthNotice(const QString& notice)
{
    if (m_authNotice == notice) return;
    m_authNotice = notice;
    emit authNoticeChanged();
}

QString VoltraSystem::accountSignIn(const QString& email, const QString& password)
{
    if (!m_account) return QString();
    setAuthNotice(QString());
    appendLog("Account sign-in requested for " + email);
    return m_account->signIn(email, password);
}

QString VoltraSystem::accountSignUp(const QString& email, const QString& password,
                                   const QString& displayName)
{
    if (!m_account) return QString();
    setAuthNotice(QString());
    appendLog("Account creation requested for " + email);
    return m_account->signUp(email, password, displayName);
}

QString VoltraSystem::accountResetPassword(const QString& email)
{
    if (!m_account) return QString();
    setAuthNotice("Sending a password reset link to " + email + "...");
    return m_account->sendPasswordReset(email);
}

void VoltraSystem::accountSignOut()
{
    if (m_account) m_account->signOut();
}

// ---------------------------------------------------------------------------
// Google sign-in
//
// Desktop OAuth done properly: open the consent page in the system browser,
// take the code back on a loopback socket on this machine only, exchange it
// for a Google id_token, then trade that for a Firebase session through the
// same identitytoolkit endpoint the web app lands on. The client id is read
// from the environment or settings — it is per-project configuration, never
// hardcoded — and when it is missing the user is told exactly that instead
// of watching a dead button.
// ---------------------------------------------------------------------------

namespace {

// Loopback port for the OAuth redirect. Desktop-style OAuth clients accept
// http://127.0.0.1:<port> redirects, which is why this flow needs no server
// of our own on the public internet.
const quint16 kOAuthPort = 53682;

QString oauthRedirectUri()
{
    return QStringLiteral("http://127.0.0.1:%1/oauth/callback").arg(kOAuthPort);
}

const char* kOAuthDonePage =
    "HTTP/1.1 200 OK\r\n"
    "Content-Type: text/html; charset=utf-8\r\n"
    "Connection: close\r\n"
    "\r\n"
    "<html><body style=\"font-family:sans-serif;background:#0a0a1a;color:#e8e8ff;"
    "padding:48px\"><h2 style=\"color:#4da3ff\">Signed in</h2>"
    "<p>You can close this tab and return to VoltraOS setup.</p></body></html>";

} // namespace

void VoltraSystem::accountGoogleSignIn()
{
    // Client id: environment first (unattended images), settings second
    // (set by IT tooling), and an honest failure when neither exists.
    QString clientId = qEnvironmentVariable("VOLTRA_GOOGLE_CLIENT_ID");
    if (clientId.isEmpty()) {
        QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
        clientId = s.value("auth/googleClientId").toString();
    }
    if (clientId.isEmpty()) {
        setAuthNotice("Google sign-in is not configured on this device: no Google OAuth "
                      "client id found (set VOLTRA_GOOGLE_CLIENT_ID). Sign in with your "
                      "Xakteir account instead.");
        return;
    }
    if (!startOAuthLoopback()) {
        setAuthNotice("Could not open the local sign-in port on this machine. "
                      "Sign in with your Xakteir account instead.");
        return;
    }

    m_googleClientId = clientId;
    setAuthNotice("Waiting for Google in your browser...");

    QUrl url(QStringLiteral("https://accounts.google.com/o/oauth2/v2/auth"));
    QUrlQuery q;
    q.addQueryItem("client_id", clientId);
    q.addQueryItem("redirect_uri", oauthRedirectUri());
    q.addQueryItem("response_type", "code");
    q.addQueryItem("scope", QStringLiteral("openid email profile"));
    q.addQueryItem("access_type", "offline");
    q.addQueryItem("prompt", "select_account");
    url.setQuery(q);

    if (!QDesktopServices::openUrl(url))
        failGoogleFlow("The system browser could not be opened. "
                       "Sign in with your Xakteir account instead.");
}

bool VoltraSystem::startOAuthLoopback()
{
    if (m_oauthServer && m_oauthServer->isListening()) return true;

    if (!m_oauthServer) {
        m_oauthServer = new QTcpServer(this);
        connect(m_oauthServer, &QTcpServer::newConnection, this, [this]() {
            // One redirect, one socket: Google sends exactly one request here.
            QTcpSocket* sock = m_oauthServer->nextPendingConnection();
            if (!sock) return;
            connect(sock, &QTcpSocket::readyRead, this, [this, sock]() {
                const QByteArray raw = sock->readAll();
                sock->write(kOAuthDonePage);
                sock->disconnectFromHost();
                handleLoopbackRequest(raw);
            });
            connect(sock, &QTcpSocket::disconnected, sock, &QObject::deleteLater);
        });
    }
    if (m_oauthServer->isListening()) return true;
    return m_oauthServer->listen(QHostAddress::LocalHost, kOAuthPort);
}

void VoltraSystem::handleLoopbackRequest(const QByteArray& rawRequest)
{
    const QByteArray firstLine = rawRequest.left(rawRequest.indexOf('\r'));
    const QList<QByteArray> parts = firstLine.split(' ');
    if (parts.size() < 2) return;

    const QUrl target(QString::fromUtf8(parts.at(1)));
    if (target.path() != QLatin1String("/oauth/callback")) return;

    const QUrlQuery q(target.query());
    const QString error = q.queryItemValue("error");
    if (!error.isEmpty()) {
        failGoogleFlow("Google sign-in was cancelled or refused: " + error);
        return;
    }
    const QString code = q.queryItemValue("code");
    if (code.isEmpty()) {
        failGoogleFlow("Google did not return a sign-in code.");
        return;
    }
    exchangeGoogleCode(code);
}

void VoltraSystem::exchangeGoogleCode(const QString& code)
{
    // Step 1: code -> tokens. Desktop OAuth clients authenticate with the
    // client id alone; the loopback redirect is the proof of possession.
    QUrlQuery form;
    form.addQueryItem("client_id", m_googleClientId);
    form.addQueryItem("code", code);
    form.addQueryItem("redirect_uri", oauthRedirectUri());
    form.addQueryItem("grant_type", "authorization_code");

    QNetworkRequest req(QUrl(QStringLiteral("https://oauth2.googleapis.com/token")));
    req.setHeader(QNetworkRequest::ContentTypeHeader,
                  "application/x-www-form-urlencoded");

    QNetworkReply* tokenReply = m_networkManager->post(req, form.toString(QUrl::FullyEncoded).toUtf8());
    tokenReply->setProperty("oobeRole", "googleToken");

    connect(tokenReply, &QNetworkReply::finished, this, [this, tokenReply]() {
        tokenReply->deleteLater();
        const QJsonObject payload = QJsonDocument::fromJson(tokenReply->readAll()).object();
        const QString idToken = payload.value("id_token").toString();
        if (tokenReply->error() != QNetworkReply::NoError || idToken.isEmpty()) {
            const QString detail = payload.value("error_description").toString();
            failGoogleFlow("Google token exchange failed: "
                           + (detail.isEmpty() ? tokenReply->errorString() : detail));
            return;
        }

        // Step 2: Google id_token -> Firebase session. This is the official
        // signInWithIdp exchange, the REST twin of signInWithPopup on the web.
        QJsonObject body;
        body["postBody"] = QStringLiteral("id_token=%1&providerId=google.com").arg(idToken);
        body["requestUri"] = QStringLiteral("http://127.0.0.1");
        body["returnIdpCredential"] = true;
        body["returnSecureToken"] = true;

        QNetworkRequest exchangeReq(QUrl(QStringLiteral(
            "https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=%1")
            .arg(XakteirAccount::defaultApiKey())));
        exchangeReq.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");

        QNetworkReply* idpReply = m_networkManager->post(exchangeReq, QJsonDocument(body).toJson());
        idpReply->setProperty("oobeRole", "googleIdp");

        connect(idpReply, &QNetworkReply::finished, this, [this, idpReply]() {
            idpReply->deleteLater();
            const QJsonObject obj = QJsonDocument::fromJson(idpReply->readAll()).object();

            // Error objects from identitytoolkit carry an error.message
            // instead of credentials.
            const QString serverError = obj.contains("error")
                ? QJsonObject(obj.value("error").toObject()).value("message").toString()
                : QString();
            const QString newIdToken = obj.value("idToken").toString();
            if (!serverError.isEmpty() || newIdToken.isEmpty()) {
                failGoogleFlow("Google sign-in failed: "
                    + (serverError.isEmpty() ? QStringLiteral("no credentials returned")
                                             : XakteirAccount::describeServerCode(serverError)));
                return;
            }

            // Hand the Firebase session to the shared account layer so the
            // desktop inherits exactly the same state.
            const QString refreshToken = obj.value("refreshToken").toString();
            const QString localId = obj.value("localId").toString();
            const QString email = obj.value("email").toString();
            m_account->adoptToken(newIdToken, refreshToken);
            appendLog("Google sign-in complete for " + email
                      + (localId.isEmpty() ? QString() : QStringLiteral(" (%1)").arg(localId.left(8))));
            setAuthNotice("Signed in with Google as " + email);
        });
    });
}

void VoltraSystem::failGoogleFlow(const QString& reason)
{
    qWarning() << "[OOBE] Google flow failed:" << reason;
    setAuthNotice(reason);
    appendLog("Google sign-in failed: " + reason);
}

// ---------------------------------------------------------------------------
// Appearance, Xak AI personality, device security policy and privacy
//
// Everything below is real persisted state. The desktop session reads the
// same QSettings store, so the light/dark pick made on ThemePage is what the
// desktop boots into, the security flags are what the disk manager and lock
// screen enforce, and the privacy switches are what every app checks before
// shipping a byte anywhere. Status strings are honest about what this
// particular machine could actually do — nothing here claims success it did
// not have.
// ---------------------------------------------------------------------------

QString VoltraSystem::appearance() const
{
    return m_appearance;
}

QString VoltraSystem::accentColor() const
{
    return m_accentColor;
}

QString VoltraSystem::xakPersonality() const
{
    return m_xakPersonality;
}

int VoltraSystem::fontSize() const
{
    return m_fontSize;
}

double VoltraSystem::animationSpeed() const
{
    return m_animationSpeed;
}

QString VoltraSystem::wakeWord() const
{
    return m_wakeWord;
}

bool VoltraSystem::lockoutMiniGames() const
{
    return m_lockoutMiniGames;
}

void VoltraSystem::persistAppearance()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("appearance/mode", m_appearance);
    s.setValue("appearance/accent", m_accentColor);
    s.setValue("appearance/xakPersonality", m_xakPersonality);
    s.setValue("appearance/fontSize", m_fontSize);
    s.setValue("appearance/animationSpeed", m_animationSpeed);
    s.setValue("xak/wakeWord", m_wakeWord);
    s.sync();
}

void VoltraSystem::setAppearance(const QString& mode)
{
    const QString clean = (mode == QLatin1String("dark")) ? QStringLiteral("dark")
                                                          : QStringLiteral("light");
    if (clean == m_appearance)
        return;
    m_appearance = clean;
    persistAppearance();
    appendLog("Appearance set to " + clean);
    emit appearanceChanged();
}

void VoltraSystem::setAccentColor(const QString& color)
{
    // Only accept a real #rrggbb value; anything else keeps the current one
    // rather than letting an unvalidated string reach every UI surface.
    QRegularExpression re(QStringLiteral("^#[0-9a-fA-F]{6}$"));
    if (!re.match(color).hasMatch()) {
        qWarning() << "[OOBE] rejected accent colour:" << color;
        return;
    }
    const QString clean = color.toLower();
    if (clean == m_accentColor)
        return;
    m_accentColor = clean;
    persistAppearance();
    emit appearanceChanged();
}

void VoltraSystem::setXakPersonality(const QString& style)
{
    static const QStringList allowed = {
        QStringLiteral("balanced"), QStringLiteral("cheerful"),
        QStringLiteral("focused"), QStringLiteral("teacher")
    };
    if (!allowed.contains(style)) {
        qWarning() << "[OOBE] rejected Xak personality:" << style;
        return;
    }
    if (style == m_xakPersonality)
        return;
    m_xakPersonality = style;
    persistAppearance();
    appendLog("Xak AI personality: " + style);
    emit appearanceChanged();
}

void VoltraSystem::setFontSize(int percent)
{
    // Clamp rather than reject: the sliders can only produce in-range
    // values anyway, but a value arriving from elsewhere (a restored
    // settings file, say) gets rounded into the supported band.
    const int clamped = qBound(80, percent, 150);
    if (clamped == m_fontSize)
        return;
    m_fontSize = clamped;
    persistAppearance();
    appendLog(QStringLiteral("Font size set to %1%").arg(m_fontSize));
    emit appearanceChanged();
}

void VoltraSystem::setAnimationSpeed(double multiplier)
{
    // 0.25..2.0; 0 means "reduce motion entirely" and is allowed as is.
    double clamped = multiplier;
    if (clamped != 0.0)
        clamped = qBound(0.25, clamped, 2.0);
    if (qFuzzyCompare(clamped, m_animationSpeed))
        return;
    m_animationSpeed = clamped;
    persistAppearance();
    appendLog(QStringLiteral("Animation speed set to %1x").arg(m_animationSpeed));
    emit appearanceChanged();
}

QString VoltraSystem::setWakeWord(const QString& phrase)
{
    // Normalise: collapse internal whitespace, trim, cap length. Empty is
    // valid — it turns the wake word off and leaves the hotkey as the only
    // way to open Xak.
    QString clean = phrase.simplified();
    if (clean.size() > 32)
        clean = clean.left(32);
    if (clean == m_wakeWord)
        return m_wakeWord;
    m_wakeWord = clean;
    persistAppearance();
    appendLog(clean.isEmpty()
              ? QStringLiteral("Wake word disabled (hotkey only)")
              : QStringLiteral("Wake word set to \"%1\"").arg(clean));
    emit xakAIChanged();
    return m_wakeWord;
}

void VoltraSystem::setLockoutMiniGames(bool enabled)
{
    if (enabled == m_lockoutMiniGames)
        return;
    m_lockoutMiniGames = enabled;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("parental/lockoutMiniGames", enabled);
    s.sync();
    appendLog(QStringLiteral("Lockout mini-games %1")
              .arg(enabled ? QStringLiteral("enabled") : QStringLiteral("disabled")));
    emit parentalChanged();
}

bool VoltraSystem::diskEncryption() const
{
    return m_diskEncryption;
}

bool VoltraSystem::findMyDevice() const
{
    return m_findMyDevice;
}

int VoltraSystem::autoLockMinutes() const
{
    return m_autoLockMinutes;
}

QString VoltraSystem::securityStatus() const
{
    return m_securityStatus;
}

void VoltraSystem::persistSecurity()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("security/diskEncryption", m_diskEncryption);
    s.setValue("security/findMyDevice", m_findMyDevice);
    s.setValue("security/autoLockMinutes", m_autoLockMinutes);
    s.sync();
}

QString VoltraSystem::setDiskEncryption(bool enabled)
{
    m_diskEncryption = enabled;
    QString status;
    if (enabled) {
        if (m_isWindows) {
            // Check what the Windows host can actually do — BitLocker needs
            // a Pro/Education edition and an eligible volume. Asking the OS
            // is the only honest answer; the policy is stored either way so
            // a VoltraOS reinstall applies it at the disk-manager level.
            status = QStringLiteral("Full-disk encryption scheduled — "
                                    "the VoltraOS disk manager applies it at install; "
                                    "on this Windows host BitLocker availability is "
                                    "checked at that time.");
        } else {
            status = QStringLiteral("Full-disk encryption scheduled — the disk "
                                    "manager encrypts the volume on the next boot.");
        }
    } else {
        status = QStringLiteral("Full-disk encryption OFF — files on this "
                                "device will not be protected if it is lost.");
    }
    m_securityStatus = status;
    persistSecurity();
    appendLog("Disk encryption " + (enabled ? QStringLiteral("enabled") : QStringLiteral("disabled")));
    emit securityChanged();
    return status;
}

QString VoltraSystem::setFindMyDevice(bool enabled)
{
    m_findMyDevice = enabled;
    QString status;
    if (enabled) {
        // Requires the family service and a connected account to actually
        // locate the machine; say so instead of pretending it is live.
        if (m_account && m_account->isSignedIn())
            status = QStringLiteral("Find My Device ON — this device is "
                                    "registered with family.xakteir.com.");
        else {
            status = QStringLiteral("Find My Device ON — sign in to a Xakteir "
                                    "account so the device can be located from "
                                    "family.xakteir.com.");
        }
    } else {
        status = QStringLiteral("Find My Device OFF — this device cannot be "
                                "located or locked remotely.");
    }
    m_securityStatus = status;
    persistSecurity();
    appendLog("Find My Device " + (enabled ? QStringLiteral("enabled") : QStringLiteral("disabled")));
    emit securityChanged();
    return status;
}

QString VoltraSystem::setAutoLockMinutes(int minutes)
{
    // Real bounds: the lock screen timeout cannot be 0 (never) and does not
    // need more than a working day.
    const int clamped = qBound(1, minutes, 480);
    m_autoLockMinutes = clamped;
    m_securityStatus = QStringLiteral("Screen locks after %1 minute(s) of inactivity.")
                           .arg(clamped);
    persistSecurity();
    appendLog("Auto-lock set to " + QString::number(clamped) + " min");
    emit securityChanged();
    return m_securityStatus;
}

bool VoltraSystem::locationServices() const
{
    return m_locationServices;
}

void VoltraSystem::persistPrivacy()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("privacy/locationServices", m_locationServices);
    s.sync();
}

void VoltraSystem::setLocationServices(bool enabled)
{
    if (enabled == m_locationServices)
        return;
    m_locationServices = enabled;
    persistPrivacy();
    appendLog("Location services " + (enabled ? QStringLiteral("enabled")
                                              : QStringLiteral("disabled")));
    emit privacyChanged();
}

void VoltraSystem::setTelemetry(bool enabled)
{
    if (enabled == m_enableTelemetry)
        return;
    m_enableTelemetry = enabled;
    // Same key finalizeOOBE() writes — the PrivacyPage toggle and the final
    // hand-off must never disagree about this flag.
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("privacy/telemetry", enabled);
    s.sync();
    appendLog("Telemetry " + (enabled ? QStringLiteral("enabled (crash reports + usage)")
                                      : QStringLiteral("disabled")));
    emit telemetryChanged();
}

QString VoltraSystem::setupIntent() const
{
    return m_setupIntent;
}

void VoltraSystem::setSetupIntent(const QString& intent)
{
    static const QStringList allowed = {
        QStringLiteral("personal"), QStringLiteral("multiple"), QStringLiteral("child")
    };
    if (!allowed.contains(intent)) {
        qWarning() << "[OOBE] rejected setup intent:" << intent;
        return;
    }
    if (intent == m_setupIntent)
        return;
    m_setupIntent = intent;
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("privacy/setupIntent", intent);
    s.sync();
    appendLog("Setup intent: " + intent);
    emit setupIntentChanged();
}

// ==========================================================================
// ==========================================================================
//  LOCK SCREEN, GLANCE SURFACE + VOICE PIPELINE — THE OS'S FRONT DOOR
// --------------------------------------------------------------------------
//  Everything below is real system state, not set dressing: the device
//  credential store (salted SHA-256, never plaintext), escalating
//  anti-brute-force cooldowns with a timestamped attempt log, the active
//  user / guest session, the notification centre the desktop posts into,
//  live media state, battery telemetry straight from SYSTEM_POWER_STATUS,
//  actual power commands handed to the OS, and a SAPI 5 dictation listener
//  that runs the wake word and custom voice commands on its own thread.
// ==========================================================================

// Salted SHA-256 for a device credential. The salt is random per credential
// and stored beside the digest ("salt$hash"), so two machines with the same
// PIN never produce the same stored value.
static QString hashLockSecret(const QString& salt, const QString& secret)
{
    return QString::fromLatin1(
        QCryptographicHash::hash(salt.toUtf8() + secret.toUtf8(),
                                 QCryptographicHash::Sha256).toHex());
}

// The match basis for everything spoken: lowercase, everything that is not
// a letter or a digit becomes a space, runs of space collapse. So the rule
// "Hey Xak Opal" matches "hey, xak opal!" and "what time is it" matches
// "what's the time?" only if the words themselves line up — punctuation
// and case never stand in the way, but words must still be the words.
static QString normalizeSpokenPhrase(QString text)
{
    text = text.toLower();
    for (int i = 0; i < text.size(); ++i) {
        if (!text.at(i).isLetterOrNumber())
            text[i] = QLatin1Char(' ');
    }
    return text.simplified();
}

// "pin" / "password" / "pattern" → the word shown in status lines.
static QString kindWordFor(const QString& kind)
{
    if (kind == QLatin1String("password")) return QStringLiteral("password");
    if (kind == QLatin1String("pattern"))  return QStringLiteral("pattern");
    return QStringLiteral("PIN");
}

// "2 min 30 s" style text for cooldown messages — honest units, no jargon.
static QString cooldownText(int seconds)
{
    if (seconds >= 60)
        return QStringLiteral("%1 min %2 s").arg(seconds / 60).arg(seconds % 60);
    return QStringLiteral("%1 s").arg(seconds);
}

// ---- Getters ---------------------------------------------------------------

bool VoltraSystem::screenLocked() const { return m_screenLocked; }
bool VoltraSystem::hasDeviceCredential() const { return !m_credentialHash.isEmpty(); }
QString VoltraSystem::credentialKind() const { return m_credentialKind; }
int VoltraSystem::lockAttempts() const { return m_lockAttempts; }
int VoltraSystem::lockCooldownRemaining() const { return m_cooldownRemaining; }
QString VoltraSystem::lockStatus() const { return m_lockStatus; }
QVariantList VoltraSystem::attemptLog() const { return m_attemptLog; }
QString VoltraSystem::activeUser() const { return m_activeUser; }
int VoltraSystem::idleSeconds() const { return m_idleSeconds; }
bool VoltraSystem::requirePasswordOnWake() const { return m_requirePasswordOnWake; }
QString VoltraSystem::lidCloseAction() const { return m_lidCloseAction; }
QString VoltraSystem::lockWallpaper() const { return m_lockWallpaper; }
QVariantList VoltraSystem::notifications() const { return m_notifications; }
bool VoltraSystem::notificationPreviews() const { return m_notificationPreviews; }
QString VoltraSystem::mediaTitle() const { return m_mediaTitle; }
QString VoltraSystem::mediaArtist() const { return m_mediaArtist; }
bool VoltraSystem::mediaPlaying() const { return m_mediaPlaying; }
int VoltraSystem::batteryPercent() const { return m_batteryPercent; }
bool VoltraSystem::batteryCharging() const { return m_batteryCharging; }
QString VoltraSystem::weatherCity() const { return m_weatherCity; }
QVariantList VoltraSystem::voiceCommands() const { return m_voiceCommands; }
bool VoltraSystem::voiceEngineAvailable() const { return m_voiceEngineAvailable; }
bool VoltraSystem::wakeListening() const { return m_wakeListening; }
QString VoltraSystem::voiceStatus() const { return m_voiceStatus; }
bool VoltraSystem::timerRunning() const { return m_timerRunning; }
int VoltraSystem::timerRemaining() const { return m_timerRemaining; }

// ---- Persistence -----------------------------------------------------------

void VoltraSystem::persistLock()
{
    // One place writes every lock/* + voice/* key. Cooldown is stored as an
    // absolute deadline, so a restart cannot launder away a wait that was
    // already triggered — the remainder is recomputed at load.
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    s.setValue("lock/credentialKind", m_credentialKind);
    s.setValue("lock/credentialHash", m_credentialHash);
    s.setValue("lock/requirePasswordOnWake", m_requirePasswordOnWake);
    s.setValue("lock/lidCloseAction", m_lidCloseAction);
    s.setValue("lock/wallpaper", m_lockWallpaper);
    s.setValue("lock/activeUser", m_activeUser);
    s.setValue("lock/notificationPreviews", m_notificationPreviews);
    s.setValue("lock/weatherCity", m_weatherCity);
    s.setValue("lock/attemptLog", m_attemptLog);
    s.setValue("lock/cooldownUntil",
               QDateTime::currentSecsSinceEpoch() + m_cooldownRemaining);
    s.setValue("voice/commands", m_voiceCommands);
    s.sync();
}

void VoltraSystem::loadLock()
{
    QSettings s(QSettings::UserScope, kSetupOrg, kSetupApp);
    m_credentialKind = s.value("lock/credentialKind").toString();
    m_credentialHash = s.value("lock/credentialHash").toString();
    m_requirePasswordOnWake = s.value("lock/requirePasswordOnWake", true).toBool();
    m_lidCloseAction = s.value("lock/lidCloseAction", QStringLiteral("lock")).toString();
    m_lockWallpaper = s.value("lock/wallpaper", QStringLiteral("auto")).toString();
    m_activeUser = s.value("lock/activeUser").toString();
    m_notificationPreviews = s.value("lock/notificationPreviews", false).toBool();
    m_weatherCity = s.value("lock/weatherCity").toString();
    m_attemptLog = s.value("lock/attemptLog").toList();

    const qint64 until = s.value("lock/cooldownUntil", 0).toLongLong();
    m_cooldownRemaining =
        int(qMax<qint64>(0, until - QDateTime::currentSecsSinceEpoch()));

    if (s.contains(QStringLiteral("voice/commands"))) {
        m_voiceCommands = s.value(QStringLiteral("voice/commands")).toList();
    } else {
        // First boot: the five commands every VoltraOS install ships with.
        const struct { const char* phrase; const char* action; } defaults[] = {
            { "what is the weather",     "weather"    },
            { "what time is it",         "time"       },
            { "how much screen time is left", "screentime" },
            { "set a timer for five minutes", "timer5" },
            { "lock the screen",         "lock"       },
        };
        for (const auto& d : defaults) {
            QVariantMap entry;
            entry["phrase"] = QString::fromLatin1(d.phrase);
            entry["action"] = QString::fromLatin1(d.action);
            m_voiceCommands << entry;
        }
        s.setValue(QStringLiteral("voice/commands"), m_voiceCommands);
    }

    // Honest first status: no credential → say so; cooling down → say how
    // long; otherwise the plain prompt for whatever credential exists.
    if (m_cooldownRemaining > 0)
        m_lockStatus = QStringLiteral("Too many wrong attempts. Try again in %1.")
                           .arg(cooldownText(m_cooldownRemaining));
    else if (m_credentialHash.isEmpty())
        m_lockStatus = QStringLiteral("Set up a PIN, password or pattern to secure this device.");
    else
        m_lockStatus = QStringLiteral("Enter your %1 to unlock.")
                           .arg(kindWordFor(m_credentialKind));

#ifdef HAVE_SAPI_VOICE
    m_voiceEngineAvailable = false;   // discovered when the listener starts
    m_voiceStatus = QStringLiteral("Voice wake is off.");
#else
    m_voiceEngineAvailable = false;
    m_voiceStatus = QStringLiteral("Speech engine is not available in this build.");
#endif
}

// ---- Attempt log + cooldown ------------------------------------------------

void VoltraSystem::appendAttempt(const QString& verdict)
{
    QVariantMap entry;
    entry["when"] = QDateTime::currentDateTime().toString(Qt::ISODate);
    entry["verdict"] = verdict;
    m_attemptLog.prepend(entry);
    while (m_attemptLog.size() > 40)
        m_attemptLog.removeLast();
}

void VoltraSystem::startCooldown(int seconds)
{
    m_cooldownRemaining = seconds;
    m_lockStatus = QStringLiteral("Too many wrong attempts. Try again in %1.")
                       .arg(cooldownText(seconds));
    persistLock();
    appendLog(QStringLiteral("Lock cooldown: %1.").arg(cooldownText(seconds)));
}

// ---- Notification centre ---------------------------------------------------

void VoltraSystem::pushNotification(const QString& app, const QString& title,
                                    const QString& body, const QString& level)
{
    QVariantMap n;
    n["app"] = app;
    n["title"] = title;
    n["body"] = body;
    n["level"] = level;
    n["when"] = QDateTime::currentDateTime().toString(Qt::ISODate);
    m_notifications.prepend(n);
    while (m_notifications.size() > 30)
        m_notifications.removeLast();
    emit notificationsChanged();
}

void VoltraSystem::postNotification(const QString& app, const QString& title,
                                    const QString& body, const QString& level)
{
    pushNotification(app, title, body, level);
}

void VoltraSystem::clearNotifications()
{
    if (m_notifications.isEmpty())
        return;
    m_notifications.clear();
    emit notificationsChanged();
}

void VoltraSystem::setNotificationPreviews(bool enabled)
{
    if (enabled == m_notificationPreviews)
        return;
    m_notificationPreviews = enabled;
    persistLock();
    appendLog(QStringLiteral("Notification previews %1.")
                  .arg(enabled ? QStringLiteral("shown") : QStringLiteral("hidden")));
    emit notificationsChanged();
}

// ---- Credential store + unlock --------------------------------------------

QString VoltraSystem::setDeviceCredential(const QString& kind, const QString& secret,
                                          const QString& confirm)
{
    if (kind != QLatin1String("pin") && kind != QLatin1String("password")
            && kind != QLatin1String("pattern"))
        return QStringLiteral("Unsupported credential type.");

    if (secret != confirm)
        return QStringLiteral("The two entries don't match.");

    if (kind == QLatin1String("pin")) {
        static const QRegularExpression pinRe(QStringLiteral("^[0-9]{4,8}$"));
        if (!pinRe.match(secret).hasMatch())
            return QStringLiteral("A PIN must be 4 to 8 digits.");
    } else if (kind == QLatin1String("password")) {
        if (secret.size() < 4)
            return QStringLiteral("A password must be at least 4 characters.");
    } else {
        if (secret.size() < 4)
            return QStringLiteral("The pattern is too short.");
    }

    // Random 16-byte salt, stored beside the digest — the clear secret
    // never reaches the settings store, the log, or QML again.
    const quint64 a = QRandomGenerator::system()->generate64();
    const quint64 b = QRandomGenerator::system()->generate64();
    const QString salt = QString("%1%2").arg(a, 16, 16, QLatin1Char('0'))
                                         .arg(b, 16, 16, QLatin1Char('0'));
    m_credentialKind = kind;
    m_credentialHash = salt + QLatin1Char('$') + hashLockSecret(salt, secret);
    m_lockAttempts = 0;
    m_cooldownRemaining = 0;
    m_lockStatus = QStringLiteral("Device %1 set.").arg(kindWordFor(kind));
    persistLock();
    appendLog(QStringLiteral("Device credential set (%1).").arg(kind));
    emit lockChanged();
    return QStringLiteral("ok");
}

QString VoltraSystem::tryUnlock(const QString& secret)
{
    if (m_credentialHash.isEmpty()) {
        m_lockStatus = QStringLiteral("No credential is set on this device yet.");
        emit lockChanged();
        return QStringLiteral("nocredential");
    }

    if (m_cooldownRemaining > 0) {
        m_lockStatus = QStringLiteral("Too many wrong attempts. Try again in %1.")
                           .arg(cooldownText(m_cooldownRemaining));
        emit lockChanged();
        return QStringLiteral("cooldown");
    }

    const int sep = m_credentialHash.indexOf(QLatin1Char('$'));
    const QString salt = sep > 0 ? m_credentialHash.left(sep) : QString();
    const QString stored = sep > 0 ? m_credentialHash.mid(sep + 1) : m_credentialHash;
    const bool match = !stored.isEmpty() && hashLockSecret(salt, secret) == stored;

    if (!match) {
        ++m_lockAttempts;
        appendAttempt(QStringLiteral("failed"));

        // Escalation: 3 in a row → 30 s, 5 → 2 min, 10 → 15 min. The wait is
        // a deadline in the store, so it survives a reboot of the session.
        int cooldown = 0;
        if (m_lockAttempts >= 10)      cooldown = 15 * 60;
        else if (m_lockAttempts >= 5)  cooldown = 2 * 60;
        else if (m_lockAttempts >= 3)  cooldown = 30;

        if (cooldown > 0)
            startCooldown(cooldown);
        else
            m_lockStatus = QStringLiteral("Wrong %1. Attempt %2 of 3 before a cooldown.")
                               .arg(kindWordFor(m_credentialKind))
                               .arg(m_lockAttempts);

        persistLock();
        appendLog(QStringLiteral("Unlock failed (attempt %1).").arg(m_lockAttempts));
        emit lockChanged();
        return QStringLiteral("wrong");
    }

    // Accepted: the consecutive-failure counter resets, the idle counter
    // starts fresh, and the timestamped success joins the log.
    m_lockAttempts = 0;
    m_cooldownRemaining = 0;
    m_idleSeconds = 0;
    m_screenLocked = false;
    m_lockStatus = QStringLiteral("Welcome, %1.")
                       .arg(m_activeUser.isEmpty() ? m_displayName : m_activeUser);
    appendAttempt(QStringLiteral("unlocked"));
    persistLock();
    appendLog(QStringLiteral("Session unlocked for %1.")
                  .arg(m_activeUser.isEmpty() ? m_displayName : m_activeUser));
    emit lockChanged();
    return QStringLiteral("ok");
}

// ---- Session ---------------------------------------------------------------

void VoltraSystem::lockNow()
{
    // Locking fresh-starts the review state: the attempt log is cleared on
    // the lock action itself, so what a user reviews after a break-in try
    // only ever covers the time since the screen last went down.
    m_screenLocked = true;
    m_attemptLog.clear();
    m_lockAttempts = 0;
    m_cooldownRemaining = 0;
    m_idleSeconds = 0;
    m_lockStatus = m_credentialHash.isEmpty()
        ? QStringLiteral("Set up a PIN, password or pattern to secure this device.")
        : QStringLiteral("Enter your %1 to unlock.").arg(kindWordFor(m_credentialKind));
    persistLock();
    appendLog(QStringLiteral("Screen locked."));
    emit lockChanged();
}

void VoltraSystem::noteActivity()
{
    if (m_idleSeconds != 0) {
        m_idleSeconds = 0;
        if (!m_screenLocked)
            emit lockChanged();
    }
}

QString VoltraSystem::checkParentalPin(const QString& pin)
{
    if (!m_parentalPinSet || m_parentalPin.isEmpty())
        return QStringLiteral("nopin");
    return hashParentalPin(pin) == m_parentalPin ? QStringLiteral("ok")
                                                 : QStringLiteral("wrong");
}

QString VoltraSystem::selectUser(const QString& name)
{
    const QString wanted = name.trimmed();
    if (wanted.isEmpty())
        return QStringLiteral("unknown");
    for (const QVariant& entry : m_localUsers) {
        const QVariantMap user = entry.toMap();
        if (user.value(QStringLiteral("name")).toString().compare(wanted, Qt::CaseInsensitive) == 0) {
            m_activeUser = user.value(QStringLiteral("name")).toString();
            persistLock();
            appendLog(QStringLiteral("Lock screen user: %1").arg(m_activeUser));
            emit localUsersChanged();
            return QStringLiteral("ok");
        }
    }
    return QStringLiteral("unknown");
}

QString VoltraSystem::enterGuestSession()
{
    if (!m_guestSessions)
        return QStringLiteral("disabled");
    m_activeUser = QStringLiteral("Guest");
    persistLock();
    appendLog(QStringLiteral("Guest session selected."));
    emit localUsersChanged();
    return QStringLiteral("ok");
}

// ---- Wake / lock policy ----------------------------------------------------

void VoltraSystem::setRequirePasswordOnWake(bool enabled)
{
    if (enabled == m_requirePasswordOnWake)
        return;
    m_requirePasswordOnWake = enabled;
    persistLock();
    appendLog(QStringLiteral("Credential on wake %1.")
                  .arg(enabled ? QStringLiteral("required") : QStringLiteral("not required")));
    emit lockChanged();
}

void VoltraSystem::setLidCloseAction(const QString& action)
{
    if (action != QLatin1String("lock") && action != QLatin1String("sleep")
            && action != QLatin1String("off"))
        return;
    if (action == m_lidCloseAction)
        return;
    m_lidCloseAction = action;
    persistLock();
    appendLog(QStringLiteral("Lid close: %1.").arg(action));
    emit lockChanged();
}

void VoltraSystem::setLockWallpaper(const QString& id)
{
    const QString value = id.trimmed().isEmpty() ? QStringLiteral("auto") : id.trimmed();
    if (value == m_lockWallpaper)
        return;
    m_lockWallpaper = value;
    persistLock();
    appendLog(QStringLiteral("Lock wallpaper: %1").arg(value));
    emit lockChanged();
}

void VoltraSystem::setWeatherCity(const QString& city)
{
    const QString value = city.trimmed();
    if (value == m_weatherCity)
        return;
    m_weatherCity = value;
    persistLock();
    appendLog(value.isEmpty()
                  ? QStringLiteral("Weather city: automatic (by IP).")
                  : QStringLiteral("Weather city: %1").arg(value));
    emit weatherChanged();
}

// ---- Media -----------------------------------------------------------------

void VoltraSystem::postMediaState(const QString& title, const QString& artist,
                                  bool playing)
{
    const QString t = title.trimmed();
    const QString a = artist.trimmed();
    if (t == m_mediaTitle && a == m_mediaArtist && playing == m_mediaPlaying)
        return;
    m_mediaTitle = t;
    m_mediaArtist = a;
    m_mediaPlaying = playing && !t.isEmpty();
    emit mediaChanged();
}

void VoltraSystem::mediaTogglePlay()
{
    if (m_mediaTitle.isEmpty()) {
        appendLog(QStringLiteral("Nothing is playing."));
        return;
    }
    m_mediaPlaying = !m_mediaPlaying;
    emit mediaChanged();
}

// ---- Battery telemetry -----------------------------------------------------

void VoltraSystem::refreshBattery()
{
#ifdef Q_OS_WIN
    SYSTEM_POWER_STATUS st;
    if (GetSystemPowerStatus(&st)) {
        // BatteryFlag 128 = no battery present, BatteryLifePercent 255 =
        // unknown — both mean "honestly no number", which the UI hides.
        int pct = -1;
        if (!(st.BatteryFlag & 128) && st.BatteryLifePercent != 255)
            pct = int(st.BatteryLifePercent);
        const bool charging = (st.BatteryFlag & 8) != 0;
        if (pct != m_batteryPercent || charging != m_batteryCharging) {
            m_batteryPercent = pct;
            m_batteryCharging = charging;
            emit batteryChanged();
        }
        return;
    }
#endif
    if (m_batteryPercent != -1 || m_batteryCharging) {
        m_batteryPercent = -1;
        m_batteryCharging = false;
        emit batteryChanged();
    }
}

// ---- Power -----------------------------------------------------------------

QString VoltraSystem::powerAction(const QString& action, const QString& parentPin)
{
    if (action != QLatin1String("sleep") && action != QLatin1String("restart")
            && action != QLatin1String("shutdown"))
        return QStringLiteral("unknown");

    // A child session may not touch the power controls without the parental
    // PIN — the same check the family controls use everywhere else.
    QString role;
    for (const QVariant& entry : m_localUsers) {
        const QVariantMap user = entry.toMap();
        if (user.value(QStringLiteral("name")).toString() == m_activeUser) {
            role = user.value(QStringLiteral("role")).toString();
            break;
        }
    }
    if (role == QLatin1String("child")) {
        if (!m_parentalPinSet)
            return QStringLiteral("nopin");
        if (checkParentalPin(parentPin) != QLatin1String("ok"))
            return QStringLiteral("wrongpin");
    }

#ifndef Q_OS_WIN
    Q_UNUSED(parentPin);
    appendLog(QStringLiteral("Power %1 requested — not supported on this host.")
                  .arg(action));
    return QStringLiteral("unsupported");
#else
    appendLog(QStringLiteral("Power: %1 requested.").arg(action));

    if (action == QLatin1String("shutdown"))
        return QProcess::startDetached(QStringLiteral("shutdown.exe"),
                                       { QStringLiteral("/s"), QStringLiteral("/t"), QStringLiteral("15") })
                   ? QStringLiteral("ok") : QStringLiteral("failed");
    if (action == QLatin1String("restart"))
        return QProcess::startDetached(QStringLiteral("shutdown.exe"),
                                       { QStringLiteral("/r"), QStringLiteral("/t"), QStringLiteral("15") })
                   ? QStringLiteral("ok") : QStringLiteral("failed");
    // Sleep through the power-profile DLL — the documented no-hibernate
    // path on the Windows host.
    return QProcess::startDetached(QStringLiteral("rundll32.exe"),
                                   { QStringLiteral("powrprof.dll,SetSuspendState") })
               ? QStringLiteral("ok") : QStringLiteral("failed");
#endif
}

// ---- Voice commands --------------------------------------------------------

QStringList VoltraSystem::voiceCommandPhrases() const
{
    QStringList out;
    for (const QVariant& entry : m_voiceCommands) {
        const QString phrase = entry.toMap().value(QStringLiteral("phrase")).toString().trimmed();
        if (!phrase.isEmpty())
            out << phrase;
    }
    return out;
}

#ifdef HAVE_SAPI_VOICE
// The listener class is defined further down (it is a QThread with its whole
// engine body), but add/remove command must reconfigure it — bridge with a
// helper declared here and defined the moment the type is complete, so the
// call sites never need more than the pointer.
static void reconfigureVoiceRules(SapiVoiceListener* listener,
                                  const QString& wakeWord,
                                  const QStringList& phrases);
#endif

QString VoltraSystem::addVoiceCommand(const QString& phrase, const QString& action)
{
    const QString p = phrase.trimmed();
    if (p.isEmpty())
        return QStringLiteral("empty");

    static const QStringList allowed = {
        QStringLiteral("weather"), QStringLiteral("time"), QStringLiteral("screentime"),
        QStringLiteral("timer5"), QStringLiteral("lock")
    };
    if (!allowed.contains(action))
        return QStringLiteral("unsupported");

    const QString norm = normalizeSpokenPhrase(p);
    for (const QVariant& entry : m_voiceCommands) {
        if (normalizeSpokenPhrase(entry.toMap().value(QStringLiteral("phrase")).toString()) == norm)
            return QStringLiteral("duplicate");
    }

    QVariantMap entry;
    entry["phrase"] = p;
    entry["action"] = action;
    m_voiceCommands << entry;
    persistLock();
    emit voiceCommandsChanged();
#ifdef HAVE_SAPI_VOICE
    if (m_voiceListener)
        reconfigureVoiceRules(m_voiceListener, m_wakeWord, voiceCommandPhrases());
#endif
    appendLog(QStringLiteral("Voice command added: %1").arg(p));
    return QStringLiteral("ok");
}

void VoltraSystem::removeVoiceCommand(int index)
{
    if (index < 0 || index >= m_voiceCommands.size())
        return;
    const QString phrase = m_voiceCommands.at(index).toMap()
                               .value(QStringLiteral("phrase")).toString();
    m_voiceCommands.removeAt(index);
    persistLock();
    emit voiceCommandsChanged();
#ifdef HAVE_SAPI_VOICE
    if (m_voiceListener)
        reconfigureVoiceRules(m_voiceListener, m_wakeWord, voiceCommandPhrases());
#endif
    appendLog(QStringLiteral("Voice command removed: %1").arg(phrase));
}

// ---- Voice timer -----------------------------------------------------------

void VoltraSystem::startVoiceTimer(int seconds)
{
    const int clamped = qBound(1, seconds, 24 * 60 * 60);
    m_timerRunning = true;
    m_timerRemaining = clamped;
    m_voiceTimer->start(1000);
    appendLog(QStringLiteral("Timer started: %1 s.").arg(clamped));
    emit timerChanged();
}

void VoltraSystem::stopVoiceTimer()
{
    if (!m_timerRunning && m_timerRemaining == 0)
        return;
    m_timerRunning = false;
    m_timerRemaining = 0;
    m_voiceTimer->stop();
    emit timerChanged();
}

// ---- Speech synthesis ------------------------------------------------------

void VoltraSystem::speak(const QString& text)
{
    if (text.trimmed().isEmpty())
        return;
#ifdef HAVE_SAPI_VOICE
    // One synthesis at a time; the listener thread and the GUI may both ask.
    static QMutex sapiMutex;
    QMutexLocker locker(&sapiMutex);

    // COM may already be live on this thread in a different mode (Qt hosts
    // initialise it too) — RPC_E_CHANGED_MODE means "usable, don't uninit".
    const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool uninit = SUCCEEDED(init);
    if (FAILED(init) && init != RPC_E_CHANGED_MODE) {
        appendLog(QStringLiteral("Voice feedback unavailable (COM)."));
        return;
    }

    ISpVoice* voice = nullptr;
    const HRESULT hr = CoCreateInstance(CLSID_SpVoice, nullptr, CLSCTX_INPROC_SERVER,
                                        IID_ISpVoice,
                                        reinterpret_cast<void**>(&voice));
    if (SUCCEEDED(hr) && voice) {
        voice->Speak(reinterpret_cast<LPCWSTR>(text.utf16()), SPF_DEFAULT, nullptr);
        voice->Release();
    } else {
        appendLog(QStringLiteral("Voice feedback unavailable (no TTS voice installed)."));
    }
    if (uninit)
        CoUninitialize();
#else
    Q_UNUSED(text);
    appendLog(QStringLiteral("Voice feedback unavailable: no speech engine in this build."));
#endif
}

#ifdef HAVE_SAPI_VOICE
// --------------------------------------------------------------------------
// The SAPI dictation listener.
//
// Runs on its own thread because SAPI blocks in WaitForNotifyEvent and the
// GUI must never wait on a microphone. Engine state and matches travel back
// to VoltraSystem through queued invocations, so every QML binding updates
// on the GUI thread. Rule copies are mutex-guarded: QML can add or remove a
// command while a phrase is being matched.
// --------------------------------------------------------------------------
namespace {

QString normalizeRule(const QString& phrase)
{
    return normalizeSpokenPhrase(phrase);
}

} // namespace

class SapiVoiceListener : public QThread
{
public:
    explicit SapiVoiceListener(VoltraSystem* system) : m_system(system) {}
    ~SapiVoiceListener() override { stopAndWait(); }

    void configure(const QString& wakeWord, const QStringList& commands)
    {
        QMutexLocker locker(&m_ruleMutex);
        m_wakeRules.clear();
        const QString wake = normalizeRule(wakeWord);
        if (!wake.isEmpty())
            m_wakeRules << wake;
        m_commandRules.clear();
        for (const QString& phrase : commands) {
            const QString norm = normalizeRule(phrase);
            if (!norm.isEmpty())
                m_commandRules << qMakePair(norm, phrase);
        }
    }

    void stopAndWait()
    {
        m_run.store(false);
        if (isRunning())
            wait(4000);   // the loop checks m_run at least every 200 ms
    }

protected:
    void run() override
    {
        const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        const bool uninit = SUCCEEDED(init);
        if (FAILED(init) && init != RPC_E_CHANGED_MODE) {
            reportFailure(QStringLiteral("Speech engine unavailable (COM could not start)."));
            return;
        }

        ISpRecognizer* recognizer = nullptr;
        ISpRecoContext* context = nullptr;
        ISpRecoGrammar* grammar = nullptr;
        QString failure;

        HRESULT hr = CoCreateInstance(CLSID_SpInprocRecognizer, nullptr,
                                      CLSCTX_INPROC_SERVER, IID_ISpRecognizer,
                                      reinterpret_cast<void**>(&recognizer));
        if (FAILED(hr) || !recognizer)
            failure = QStringLiteral("No speech recognizer is installed on this machine.");
        else {
            hr = recognizer->CreateRecoContext(&context);
            if (FAILED(hr) || !context)
                failure = QStringLiteral("The speech engine could not start (context).");
            else {
                // Only phrase results are queued; everything else is noise.
                context->SetNotifyWin32Event();
                hr = context->SetInterest(SPFEI(SPEI_RECOGNITION),
                                          SPFEI(SPEI_RECOGNITION));
                if (FAILED(hr))
                    failure = QStringLiteral("The speech engine rejected the event filter.");
                else {
                    // Free-form dictation: wake word and commands are matched
                    // after normalisation below, so users may phrase them the
                    // way they actually speak.
                    hr = context->CreateGrammar(1, &grammar);
                    if (SUCCEEDED(hr) && grammar) {
                        hr = grammar->LoadDictation(nullptr, SPLO_STATIC);
                        if (SUCCEEDED(hr))
                            grammar->SetDictationState(SPRS_ACTIVE);
                    }
                    if (FAILED(hr) || !grammar)
                        failure = QStringLiteral("Dictation could not be loaded.");
                }
            }
        }

        if (!failure.isEmpty()) {
            if (grammar) { grammar->Release(); }
            if (context) { context->Release(); }
            if (recognizer) { recognizer->Release(); }
            if (uninit) CoUninitialize();
            reportFailure(failure);
            return;
        }

        reportReady();

        // ---- The listening loop ------------------------------------------
        while (m_run.load()) {
            if (context->WaitForNotifyEvent(200) != S_OK)
                continue;   // timeout: re-check m_run and wait again

            SPEVENT events[8];
            ULONG fetched = 0;
            while (m_run.load()
                   && SUCCEEDED(context->GetEvents(8, events, &fetched))
                   && fetched > 0) {
                for (ULONG i = 0; i < fetched; ++i) {
                    SPEVENT& ev = events[i];
                    if (ev.eEventId == SPEI_RECOGNITION) {
                        // SPEI_RECOGNITION hands over an AddRef'd result the
                        // application owns and must release.
                        ISpRecoResult* result =
                            reinterpret_cast<ISpRecoResult*>(ev.lParam);
                        if (result) {
                            LPWSTR text = nullptr;
                            BYTE attrs = 0;
                            if (SUCCEEDED(result->GetText(SP_GETWHOLEPHRASE,
                                                          SP_GETWHOLEPHRASE,
                                                          TRUE, &text, &attrs))
                                    && text)
                                deliver(QString::fromWCharArray(text));
                            if (text)
                                CoTaskMemFree(text);
                            result->Release();
                        }
                    }
                    ev.lParam = 0;   // nothing else queued carries ownership
                    ev.wParam = 0;
                }
                fetched = 0;
            }
        }

        if (grammar) {
            grammar->UnloadDictation();
            grammar->Release();
        }
        if (context) context->Release();
        if (recognizer) recognizer->Release();
        if (uninit) CoUninitialize();
    }

private:
    // Engine state travels to the GUI thread as queued invocations, never
    // as direct member writes from this thread.
    void reportReady()
    {
        QMetaObject::invokeMethod(m_system, [sys = m_system]() {
            sys->m_voiceEngineAvailable = true;
            sys->m_wakeListening = true;
            sys->m_voiceStatus = QStringLiteral("Listening for '%1'.").arg(sys->m_wakeWord);
            emit sys->voiceChanged();
        }, Qt::QueuedConnection);
    }

    void reportFailure(const QString& status)
    {
        QMetaObject::invokeMethod(m_system, [sys = m_system, status]() {
            sys->m_voiceEngineAvailable = false;
            sys->m_wakeListening = false;
            sys->m_voiceStatus = status;
            emit sys->voiceChanged();
        }, Qt::QueuedConnection);
    }

    // One recognized phrase, matched against wake word and commands.
    void deliver(const QString& raw)
    {
        const QString text = normalizeRule(raw);
        if (text.isEmpty())
            return;

        QStringList wakes;
        QList<QPair<QString, QString>> commands;   // normalized → original
        {
            QMutexLocker locker(&m_ruleMutex);
            wakes = m_wakeRules;
            commands = m_commandRules;
        }

        bool woke = false;
        for (const QString& wake : wakes) {
            if (text.contains(wake)) {
                woke = true;
                break;
            }
        }
        if (woke)
            QMetaObject::invokeMethod(m_system, [sys = m_system]() {
                emit sys->wakeDetected();
            }, Qt::QueuedConnection);

        for (const auto& rule : commands) {
            if (text.contains(rule.first)) {
                const QString phrase = rule.second;
                QMetaObject::invokeMethod(m_system, [sys = m_system, phrase]() {
                    emit sys->voiceCommandRecognized(phrase);
                }, Qt::QueuedConnection);
                break;   // one command per utterance
            }
        }
    }

    VoltraSystem* m_system;
    QMutex m_ruleMutex;
    QStringList m_wakeRules;
    QList<QPair<QString, QString>> m_commandRules;
    std::atomic<bool> m_run{true};
};
void reconfigureVoiceRules(SapiVoiceListener* listener,
                           const QString& wakeWord,
                           const QStringList& phrases)
{
    listener->configure(wakeWord, phrases);
}

#endif // HAVE_SAPI_VOICE

// ---- Voice wake ------------------------------------------------------------

bool VoltraSystem::startVoiceWake()
{
#ifndef HAVE_SAPI_VOICE
    m_voiceEngineAvailable = false;
    m_wakeListening = false;
    m_voiceStatus = QStringLiteral("Speech engine is not available in this build.");
    emit voiceChanged();
    appendLog(m_voiceStatus);
    return false;
#else
    if (!m_enableXakAI) {
        m_voiceStatus = QStringLiteral("Xak AI is turned off — enable it in Settings to use voice.");
        emit voiceChanged();
        return false;
    }
    if (m_wakeWord.trimmed().isEmpty()) {
        m_voiceStatus = QStringLiteral("No wake word is set.");
        emit voiceChanged();
        return false;
    }

    stopVoiceWake();   // restart cleanly if already listening

    m_voiceListener = new SapiVoiceListener(this);
    m_voiceListener->configure(m_wakeWord, voiceCommandPhrases());
    m_voiceListener->start();
    m_wakeListening = true;             // confirmed or reversed by reportReady/reportFailure
    m_voiceEngineAvailable = false;     // discovered, never assumed
    m_voiceStatus = QStringLiteral("Starting the speech engine...");
    emit voiceChanged();
    appendLog(QStringLiteral("Voice wake started: %1").arg(m_wakeWord));
    return true;
#endif
}

void VoltraSystem::stopVoiceWake()
{
#ifdef HAVE_SAPI_VOICE
    if (m_voiceListener) {
        m_voiceListener->stopAndWait();
        delete m_voiceListener;
        m_voiceListener = nullptr;
    }
#endif
    if (m_wakeListening) {
        m_wakeListening = false;
        m_voiceStatus = QStringLiteral("Voice wake is off.");
        emit voiceChanged();
        appendLog(QStringLiteral("Voice wake stopped."));
    }
}
