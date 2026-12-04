#ifndef VOLTRASYSTEM_H
#define VOLTRASYSTEM_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QHash>
#include <QTimer>
#include <QDebug>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QVariant>
#include <functional>

class HttpClient;
class XakteirAccount;
class QTcpServer;
class SapiVoiceListener;   // defined in VoltraSystem.cpp under HAVE_SAPI_VOICE

class VoltraSystem : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString currentNetwork READ currentNetwork NOTIFY networkChanged)
    Q_PROPERTY(bool isConnecting READ isConnecting NOTIFY connectingChanged)
    Q_PROPERTY(int passwordStrength READ passwordStrength NOTIFY passwordStrengthChanged)
    Q_PROPERTY(int biometricProgress READ biometricProgress NOTIFY biometricProgressChanged)
    Q_PROPERTY(QString biometricStatus READ biometricStatus NOTIFY biometricStatusChanged)
    Q_PROPERTY(bool passwordRequired READ passwordRequired NOTIFY passwordRequiredChanged)
    Q_PROPERTY(int authMethod READ authMethod NOTIFY authMethodChanged)
    Q_PROPERTY(QString firebaseUser READ firebaseUser NOTIFY firebaseUserChanged)
    Q_PROPERTY(bool isXakteirSignedIn READ isXakteirSignedIn NOTIFY xakteirSignedInChanged)
    Q_PROPERTY(int fingerprintEnrolled READ fingerprintEnrolled NOTIFY fingerprintEnrolledChanged)
    Q_PROPERTY(QString deviceName READ deviceName NOTIFY deviceNameChanged)
    Q_PROPERTY(QString displayName READ displayName NOTIFY displayNameChanged)
    // ---- Local device profile (Screen 6) ---------------------------------
    // Who is at the keyboard on THIS machine: name, phone, picture. Kept
    // separate from the Xakteir account (that is identity and sync across
    // devices) — the profile is simply what this machine calls the person.
    // Persisted, and mirrored into displayName so the finish screen greets
    // them by the name typed here.
    Q_PROPERTY(QString profileName READ profileName NOTIFY profileChanged)
    Q_PROPERTY(QString profilePhone READ profilePhone NOTIFY profileChanged)
    Q_PROPERTY(QString profileAvatar READ profileAvatar NOTIFY profileChanged)
    Q_PROPERTY(QString profileStatus READ profileStatus NOTIFY profileChanged)
    // ---- Family connect (family.xakteir.com) ------------------------------
    // The whole OS talks to the family website through this object (the
    // desktop session constructs it as the "OOBE" context property and never
    // destroys it — that IS the built-in background service). The token
    // identifies this machine in the QR link family.xakteir.com/connect/
    // <token>/VMX1-...; the sync timer pushes device state and polls
    // commands (add time, bedtime, approvals) from the website. Data lives
    // under users/{uid}/... because that is what the existing Firestore
    // security rules allow — laptop and website sign in with one account.
    Q_PROPERTY(QString connectToken READ connectToken NOTIFY familySyncChanged)
    Q_PROPERTY(QString familySyncStatus READ familySyncStatus NOTIFY familySyncChanged)
    // Minutes of today's screen-time budget left, decremented once a minute
    // while the session is unlocked, reset when the calendar day changes.
    Q_PROPERTY(int screenTimeRemaining READ screenTimeRemaining NOTIFY childrenProfileChanged)
    Q_PROPERTY(bool enableXakAI READ enableXakAI WRITE setEnableXakAI NOTIFY xakAIChanged)
    Q_PROPERTY(bool enableTelemetry READ enableTelemetry WRITE setEnableTelemetry NOTIFY telemetryChanged)
    Q_PROPERTY(int oobeProgress READ oobeProgress NOTIFY oobeProgressChanged)
    Q_PROPERTY(bool firstBoot READ firstBoot NOTIFY firstBootChanged)

    // ---- Real Wi-Fi -------------------------------------------------------
    // A QVariantList of {ssid, signal, security, encrypted, bands, known} built
    // from an actual OS scan (netsh on Windows, nmcli on Linux). Empty means
    // "nothing found", never invented rows.
    Q_PROPERTY(QVariantList networks READ networks NOTIFY networksChanged)
    Q_PROPERTY(bool scanning READ scanning NOTIFY scanningChanged)
    Q_PROPERTY(QString scanStatus READ scanStatus NOTIFY scanStatusChanged)
    Q_PROPERTY(QStringList knownNetworks READ knownNetworks NOTIFY knownNetworksChanged)
    Q_PROPERTY(QStringList connectionLog READ connectionLog NOTIFY connectionLogChanged)

    // ---- Language & Region -------------------------------------------------
    // Populated by a real IP geolocation lookup, then overridden by whatever
    // the user actually picks on the Language & Region screen.
    Q_PROPERTY(QString regionIp READ regionIp NOTIFY regionChanged)
    Q_PROPERTY(QString regionCountry READ regionCountry NOTIFY regionChanged)
    Q_PROPERTY(QString regionCity READ regionCity NOTIFY regionChanged)
    Q_PROPERTY(QString regionTimezone READ regionTimezone NOTIFY regionChanged)
    Q_PROPERTY(QString regionLanguage READ regionLanguage NOTIFY regionChanged)
    Q_PROPERTY(qreal regionLat READ regionLat NOTIFY regionChanged)
    Q_PROPERTY(qreal regionLon READ regionLon NOTIFY regionChanged)
    Q_PROPERTY(bool regionDetecting READ regionDetecting NOTIFY regionChanged)
    Q_PROPERTY(QString languageTag READ languageTag NOTIFY languageTagChanged)
    // The active translation dictionary. This is the same value as
    // languageTag: whichever language the Language screen picked (or the IP
    // geolocation defaulted to) decides the text of every Q_OBBE.T() string
    // in setup, live — pick Spanish on screen 2 and every following screen
    // switches without a restart.
    Q_PROPERTY(QString lang READ lang NOTIFY languageTagChanged)

    // ---- Connected Xakteir account -----------------------------------------
    // The real account layer from desktop_environment/Shared/Account: the
    // same HttpClient, the same session store, the same Firebase project the
    // web app signs into. QML binds OOBE.account.signedIn / .busy /
    // .accountError and calls the wrapper methods below; nothing here
    // pretends. A guest identity is a real guest session, not a fake flag.
    Q_PROPERTY(QObject* account READ accountObj CONSTANT)
    // Human-readable notice for flows that cannot silently succeed (Google
    // OAuth without a configured client id, browser cancelled, and so on).
    Q_PROPERTY(QString authNotice READ authNotice NOTIFY authNoticeChanged)
    Q_PROPERTY(QString accountType READ accountType NOTIFY accountTypeChanged)
    Q_PROPERTY(QString childrenProfile READ childrenProfile NOTIFY childrenProfileChanged)
    Q_PROPERTY(int screenTimeMinutes READ screenTimeMinutes NOTIFY childrenProfileChanged)
    Q_PROPERTY(bool websiteRestrictions READ websiteRestrictions NOTIFY childrenProfileChanged)
    Q_PROPERTY(bool appApprovalRequired READ appApprovalRequired NOTIFY childrenProfileChanged)
    Q_PROPERTY(QString countryTag READ countryTag NOTIFY countryTagChanged)
    Q_PROPERTY(QString timezoneTag READ timezoneTag NOTIFY languageTagChanged)

    // ---- School: teacher/student laptop policy ------------------------------
    // Mirrors the role model in src/app/classroom (student joins classes by
    // code, teacher runs them). A student laptop gets a real allowlist: only
    // makecode.microbit.org and the File Explorer are open, everything else
    // is closed by policy — an empty list means "no restriction".
    Q_PROPERTY(QString schoolRole READ schoolRole NOTIFY schoolRoleChanged)
    Q_PROPERTY(QStringList siteAllowlist READ siteAllowlist NOTIFY schoolPolicyChanged)
    Q_PROPERTY(QStringList appAllowlist READ appAllowlist NOTIFY schoolPolicyChanged)
    // Answer of the last allowlist edit (added, duplicate refused, empty
    // refused...). Shown verbatim under the editor.
    Q_PROPERTY(QString schoolPolicyStatus READ schoolPolicyStatus NOTIFY schoolPolicyChanged)
    // Human-readable result of the last setup-code operation.
    Q_PROPERTY(QString setupCodeStatus READ setupCodeStatus NOTIFY setupCodeStatusChanged)

    // ---- Local accounts -----------------------------------------------------
    // The machine's own user list: created during setup, persisted, and read
    // back on later runs. The admin rule is enforced in the backend, not in
    // the UI — there is always at least one administrator, the first account
    // created becomes one, and the last one can neither be removed nor
    // demoted. Guest sessions are a real toggle, persisted with the rest.
    Q_PROPERTY(QVariantList localUsers READ localUsers NOTIFY localUsersChanged)
    Q_PROPERTY(bool guestSessions READ guestSessions NOTIFY localUsersChanged)
    Q_PROPERTY(QString userStatus READ userStatus NOTIFY localUsersChanged)

    // ---- Parental controls --------------------------------------------------
    // The whole wizard state, persisted the moment each step is confirmed:
    // a real PIN (4-8 digits, checked here — the same validatePin() the login
    // screen uses), bedtime window, Game Hub switch, and Xak AI limits for
    // the child. Nothing here requires an adult account to exist — a child
    // device with its own PIN is a supported configuration.
    Q_PROPERTY(bool parentalPinSet READ parentalPinSet NOTIFY parentalChanged)
    Q_PROPERTY(QString bedtimeStart READ bedtimeStart NOTIFY parentalChanged)
    Q_PROPERTY(QString bedtimeEnd READ bedtimeEnd NOTIFY parentalChanged)
    Q_PROPERTY(bool fingerprintUnlock READ fingerprintUnlock NOTIFY parentalChanged)
    Q_PROPERTY(bool gameHubEnabled READ gameHubEnabled NOTIFY parentalChanged)
    Q_PROPERTY(bool xakChildFriendly READ xakChildFriendly NOTIFY parentalChanged)
    Q_PROPERTY(int xakAiMinutes READ xakAiMinutes NOTIFY parentalChanged)
    Q_PROPERTY(QString parentalStatus READ parentalStatus NOTIFY parentalChanged)

    // ---- Voice (Xak Opal training) ----------------------------------------
    // A genuine microphone level meter, not a scripted animation: the
    // desktop build links Qt Multimedia when it is present and the meter
    // reports the real RMS of the live input; when Multimedia is missing the
    // build says so honestly and the QML offers text input instead.
    Q_PROPERTY(int micLevel READ micLevel NOTIFY micLevelChanged)
    Q_PROPERTY(QString micStatus READ micStatus NOTIFY micStatusChanged)
    Q_PROPERTY(bool voiceTrained READ voiceTrained NOTIFY voiceTrainedChanged)

    // ---- Appearance (ThemePage) -------------------------------------------
    // The user's light/dark pick plus accent colour, persisted so the desktop
    // session boots straight into the chosen look. Light is the default —
    // the OOBE itself greets in daylight.
    Q_PROPERTY(QString appearance READ appearance NOTIFY appearanceChanged)
    Q_PROPERTY(QString accentColor READ accentColor NOTIFY appearanceChanged)
    // Text size and animation pace — real system-wide preferences, not
    // decoration. fontSize is a percent of the design size (100 = default,
    // range 80..150); animationSpeed is a multiplier (1.0 = normal, range
    // 0.25..2.0, and 0 means "reduce motion entirely"). Every QML layer
    // reads them to scale type and stretch durations, so they are as
    // consequential as the accent colour.
    Q_PROPERTY(int fontSize READ fontSize NOTIFY appearanceChanged)
    Q_PROPERTY(double animationSpeed READ animationSpeed NOTIFY appearanceChanged)
    // ---- Xak AI personality (CustomizationPage) ---------------------------
    // Which voice Xak speaks with: balanced / cheerful / focused / teacher.
    // Pure preference data, persisted and read by the Xak panel at runtime.
    Q_PROPERTY(QString xakPersonality READ xakPersonality NOTIFY appearanceChanged)
    // ---- Xak wake word (XakAIPage) ----------------------------------------
    // The phrase the assistant listens for. Defaults to "Hey Xak Opal" but
    // the user can type their own — stored verbatim (trimmed, length-capped)
    // and read by the voice pipeline. Empty means "wake word disabled; only
    // the explicit hotkey opens Xak", which is a supported configuration.
    Q_PROPERTY(QString wakeWord READ wakeWord NOTIFY xakAIChanged)
    // ---- Lockout mini-games (ParentalControlsPage) ------------------------
    // When a child's screen time runs out, the lock screen may offer short
    // mini-games that pause the timer while played (a deliberate choice:
    // a hard lockout teaches nothing, an endless game defeats the point —
    // these games give a breather without reopening the device). The flag
    // is persisted policy the lock screen checks before showing anything.
    Q_PROPERTY(bool lockoutMiniGames READ lockoutMiniGames NOTIFY parentalChanged)
    // ---- Device security policy (SecurityPage) ----------------------------
    // Real policy flags the OS enforces: full-disk encryption is applied by
    // the VoltraOS disk manager on the next boot (or BitLocker on the
    // Windows host where available); Find My Device registers this machine
    // with the family service; auto-lock is the idle timeout the lock
    // screen counts down. securityStatus carries the backend's honest
    // answer about what was actually possible on this machine.
    Q_PROPERTY(bool diskEncryption READ diskEncryption NOTIFY securityChanged)
    Q_PROPERTY(bool findMyDevice READ findMyDevice NOTIFY securityChanged)
    Q_PROPERTY(int autoLockMinutes READ autoLockMinutes NOTIFY securityChanged)
    Q_PROPERTY(QString securityStatus READ securityStatus NOTIFY securityChanged)
    // ---- Privacy switches (PrivacyPage) -----------------------------------
    // Telemetry (crash reports + usage stats) and location services, each a
    // real persisted flag every app consults — not a decorative toggle.
    Q_PROPERTY(bool locationServices READ locationServices NOTIFY privacyChanged)
    // Who this setup is for: "personal" | "multiple" | "child". Stored apart
    // from accountType (that one is about HOW to sign in — local, Xakteir,
    // school); the intent decides routing (a child device skips MultiUser)
    // and is what MultiUserPage/SecurityPage branch on.
    Q_PROPERTY(QString setupIntent READ setupIntent NOTIFY setupIntentChanged)
    // ---- Lock screen (lock_screen/LockScreen.qml) -------------------------
    // Everything the greeter needs, all of it real state the desktop session
    // reads too: the lock flag itself, the device credential (hashed, never
    // stored in the clear), escalating wrong-attempt cooldowns, the attempt
    // log a user reviews after a break-in try, the active user/guest choice,
    // privacy-filtered notifications posted by real subsystems, the media
    // store players post to, live battery telemetry, weather preferences and
    // the SAPI-backed voice pipeline (wake word + custom commands).
    Q_PROPERTY(bool screenLocked READ screenLocked NOTIFY lockChanged)
    Q_PROPERTY(bool hasDeviceCredential READ hasDeviceCredential NOTIFY lockChanged)
    // "pin" | "password" | "pattern" — which input the unlock UI must render.
    Q_PROPERTY(QString credentialKind READ credentialKind NOTIFY lockChanged)
    Q_PROPERTY(int lockAttempts READ lockAttempts NOTIFY lockChanged)
    Q_PROPERTY(int lockCooldownRemaining READ lockCooldownRemaining NOTIFY lockChanged)
    Q_PROPERTY(QString lockStatus READ lockStatus NOTIFY lockChanged)
    Q_PROPERTY(QVariantList attemptLog READ attemptLog NOTIFY lockChanged)
    Q_PROPERTY(QString activeUser READ activeUser NOTIFY localUsersChanged)
    Q_PROPERTY(int idleSeconds READ idleSeconds NOTIFY lockChanged)
    Q_PROPERTY(bool requirePasswordOnWake READ requirePasswordOnWake NOTIFY lockChanged)
    Q_PROPERTY(QString lidCloseAction READ lidCloseAction NOTIFY lockChanged)
    Q_PROPERTY(QString lockWallpaper READ lockWallpaper NOTIFY lockChanged)
    Q_PROPERTY(QVariantList notifications READ notifications NOTIFY notificationsChanged)
    Q_PROPERTY(bool notificationPreviews READ notificationPreviews NOTIFY notificationsChanged)
    Q_PROPERTY(QString mediaTitle READ mediaTitle NOTIFY mediaChanged)
    Q_PROPERTY(QString mediaArtist READ mediaArtist NOTIFY mediaChanged)
    Q_PROPERTY(bool mediaPlaying READ mediaPlaying NOTIFY mediaChanged)
    Q_PROPERTY(int batteryPercent READ batteryPercent NOTIFY batteryChanged)
    Q_PROPERTY(bool batteryCharging READ batteryCharging NOTIFY batteryChanged)
    Q_PROPERTY(QString weatherCity READ weatherCity NOTIFY weatherChanged)
    Q_PROPERTY(QVariantList voiceCommands READ voiceCommands NOTIFY voiceCommandsChanged)
    Q_PROPERTY(bool voiceEngineAvailable READ voiceEngineAvailable NOTIFY voiceChanged)
    Q_PROPERTY(bool wakeListening READ wakeListening NOTIFY voiceChanged)
    Q_PROPERTY(QString voiceStatus READ voiceStatus NOTIFY voiceChanged)
    Q_PROPERTY(bool timerRunning READ timerRunning NOTIFY timerChanged)
    Q_PROPERTY(int timerRemaining READ timerRemaining NOTIFY timerChanged)

public:
    explicit VoltraSystem(QObject *parent = nullptr);
    ~VoltraSystem();

    QString currentNetwork() const;
    bool isConnecting() const;
    int passwordStrength() const;
    int biometricProgress() const;
    QString biometricStatus() const;
    bool passwordRequired() const;
    int authMethod() const;
    QString firebaseUser() const;
    bool isXakteirSignedIn() const;
    int fingerprintEnrolled() const;
    QString deviceName() const;
    QString displayName() const;

    QString profileName() const;
    QString profilePhone() const;
    QString profileAvatar() const;
    QString profileStatus() const;
    bool enableXakAI() const;
    void setEnableXakAI(bool enabled);
    bool enableTelemetry() const;
    void setEnableTelemetry(bool enabled);
    int oobeProgress() const;

    // True until the out-of-box experience has been completed once. The boot
    // splash reads this to decide between OOBE and the lock screen, so it has
    // to be a real persisted flag rather than a hardcoded value.
    bool firstBoot() const;

    QVariantList networks() const;
    bool scanning() const;
    QString scanStatus() const;
    QStringList knownNetworks() const;
    QStringList connectionLog() const;

    QString regionIp() const;
    QString regionCountry() const;
    QString regionCity() const;
    QString regionTimezone() const;
    QString regionLanguage() const;
    qreal regionLat() const;
    qreal regionLon() const;
    bool regionDetecting() const;
    QString languageTag() const;
    QString lang() const;
    QObject* accountObj() const;
    QString authNotice() const;
    QString countryTag() const;
    QString timezoneTag() const;
    QString accountType() const;
    QString childrenProfile() const;
    int screenTimeMinutes() const;
    int screenTimeRemaining() const;
    QString connectToken() const;
    QString familySyncStatus() const;
    bool websiteRestrictions() const;
    bool appApprovalRequired() const;
    QString schoolRole() const;
    QStringList siteAllowlist() const;
    QStringList appAllowlist() const;
    QString schoolPolicyStatus() const;
    QString setupCodeStatus() const;
    QVariantList localUsers() const;
    bool guestSessions() const;
    QString userStatus() const;
    bool parentalPinSet() const;
    QString bedtimeStart() const;
    QString bedtimeEnd() const;
    bool fingerprintUnlock() const;
    bool gameHubEnabled() const;
    bool xakChildFriendly() const;
    int xakAiMinutes() const;
    QString parentalStatus() const;
    int micLevel() const;
    QString micStatus() const;
    bool voiceTrained() const;

    QString appearance() const;
    QString accentColor() const;
    QString xakPersonality() const;
    int fontSize() const;
    double animationSpeed() const;
    QString wakeWord() const;
    bool lockoutMiniGames() const;

    bool diskEncryption() const;
    bool findMyDevice() const;
    int autoLockMinutes() const;
    QString securityStatus() const;

    bool locationServices() const;
    QString setupIntent() const;

    bool screenLocked() const;
    bool hasDeviceCredential() const;
    QString credentialKind() const;
    int lockAttempts() const;
    int lockCooldownRemaining() const;
    QString lockStatus() const;
    QVariantList attemptLog() const;
    QString activeUser() const;
    int idleSeconds() const;
    bool requirePasswordOnWake() const;
    QString lidCloseAction() const;
    QString lockWallpaper() const;
    QVariantList notifications() const;
    bool notificationPreviews() const;
    QString mediaTitle() const;
    QString mediaArtist() const;
    bool mediaPlaying() const;
    int batteryPercent() const;
    bool batteryCharging() const;
    QString weatherCity() const;
    QVariantList voiceCommands() const;
    bool voiceEngineAvailable() const;
    bool wakeListening() const;
    QString voiceStatus() const;
    bool timerRunning() const;
    int timerRemaining() const;

    Q_INVOKABLE void evaluatePassword(const QString& password);
    Q_INVOKABLE void createUserAccount(const QString& username, const QString& password, bool passwordOptional, int authMethod);
    Q_INVOKABLE void startBiometricScan();
    Q_INVOKABLE void finalizeOOBE(bool enableXakAI, bool enableTelemetry);
    Q_INVOKABLE void signInWithXakteir(const QString& email);
    Q_INVOKABLE void signInWithPin(const QString& pin);
    Q_INVOKABLE void enrollFingerprint();
    Q_INVOKABLE void verifyDrawingPattern(const QString& pattern);
    Q_INVOKABLE void togglePasswordRequirement(bool required);
    Q_INVOKABLE void setAuthMethod(int method);
    Q_INVOKABLE void setDeviceName(const QString& name);
    Q_INVOKABLE void setDisplayName(const QString& name);
    Q_INVOKABLE void skipBiometric();
    Q_INVOKABLE void checkFirebaseAuth();
    // Persists "setup done" so the next boot goes straight to the lock screen.
    Q_INVOKABLE void markSetupComplete();

    // ---- Real Wi-Fi --------------------------------------------------------
    // Fires the actual OS scan. Results arrive through networksChanged().
    Q_INVOKABLE void scanNetworks();
    // Walks every saved profile that is currently in range and connects to the
    // strongest one that works. No random numbers anywhere in this path.
    Q_INVOKABLE void autoConnectKnown();
    // Attempts a connection and reports the genuine result through
    // networkConnectionSuccess() / networkConnectionFailed().
    Q_INVOKABLE void connectToNetwork(const QString& ssid, const QString& password);
    Q_INVOKABLE void disconnectNetwork();

    // ---- Language & Region --------------------------------------------------
    Q_INVOKABLE void detectRegion();
    Q_INVOKABLE void chooseLanguage(const QString& tag, const QString& label);
    Q_INVOKABLE void chooseCountry(const QString& tag, const QString& label);
    Q_INVOKABLE void chooseTimezone(const QString& tag);

    // ---- Translations -------------------------------------------------------
    // T("oobe.welcome.begin", "Begin setup") returns the translated string for
    // the active language, falling back to English and finally to the literal
    // English text passed in — so a page never renders an empty label, even
    // for a key nobody has translated yet.
    Q_INVOKABLE QString T(const QString& key, const QString& fallback = QString()) const;
    // Language tags that currently ship a real dictionary, for the settings UI.
    Q_INVOKABLE QStringList translationLanguages() const;
    // True when a key exists in the active dictionary (or English). Used by
    // the language screen to show translation coverage honestly.
    Q_INVOKABLE bool hasTranslation(const QString& key) const;

    // ---- Connected Xakteir account -----------------------------------------
    // Thin Q_INVOKABLE wrappers over XakteirAccount: that class exposes its
    // state as properties but its operations as plain C++, because the desktop
    // session drives it from C++ too. These wrappers are the QML surface.
    Q_INVOKABLE QString accountSignIn(const QString& email, const QString& password);
    Q_INVOKABLE QString accountSignUp(const QString& email, const QString& password,
                                      const QString& displayName);
    Q_INVOKABLE QString accountResetPassword(const QString& email);
    Q_INVOKABLE void accountSignOut();
    // Opens the real Google OAuth consent page in the system browser and
    // listens on loopback for the redirect, then exchanges the code for a
    // Firebase session through signInWithIdp. Reports an honest error when no
    // Google client id has been configured for this machine.
    Q_INVOKABLE void accountGoogleSignIn();

    // ---- Account type & family safety --------------------------------------
    Q_INVOKABLE void setAccountType(const QString& type);
    Q_INVOKABLE void addChildProfile(const QString& name, int dailyMinutes);
    Q_INVOKABLE void setScreenTime(int dailyMinutes);
    Q_INVOKABLE void setWebsiteRestrictions(bool enabled);
    Q_INVOKABLE void setAppApprovalRequired(bool enabled);

    // ---- School policy ------------------------------------------------------
    Q_INVOKABLE void setSchoolRole(const QString& role);
    Q_INVOKABLE void setSiteAllowlist(const QStringList& sites);
    Q_INVOKABLE void setAppAllowlist(const QStringList& apps);
    // Single-entry allowlist editing. The list is the admin's choice — any
    // site, any app; the suggestions on the school screen are only
    // suggestions. Sites are normalised to a full URL here (a bare
    // "makecode.microbit.org" becomes https://makecode.microbit.org) and
    // duplicates are refused with an explanation rather than silently
    // added. Returns the backend's status line.
    Q_INVOKABLE QString addAllowedSite(const QString& url);
    Q_INVOKABLE QString removeAllowedSite(const QString& url);
    Q_INVOKABLE QString addAllowedApp(const QString& app);
    Q_INVOKABLE QString removeAllowedApp(const QString& app);
    // Serialises the whole school configuration into a portable setup code.
    // The code is self-contained (compressed JSON, base64url) — it works with
    // no network at all, which is the point for a school with no internet.
    Q_INVOKABLE QString generateSetupCode();
    // Applies a code produced by generateSetupCode on another machine.
    // Returns true only when the payload parsed and every value was accepted.
    Q_INVOKABLE bool applySetupCode(const QString& code);

    // ---- Local accounts -----------------------------------------------------
    // role: "admin", "standard" or "child". Returns a human-readable status
    // line the page shows verbatim; failures are explained, never silent.
    // Local profile editing (Screen 6). Every setter persists immediately;
    // profileStatus carries the backend's honest answer where there is one.
    Q_INVOKABLE void setProfileName(const QString& name);
    Q_INVOKABLE void setProfilePhone(const QString& phone);
    Q_INVOKABLE void setProfileAvatar(const QString& avatar);
    // Copies name and picture from the signed-in Xakteir account into the
    // local profile — no invented phone number, that stays for the user to
    // type. Says so plainly when no account is signed in yet.
    Q_INVOKABLE QString useXakteirCredentials();
    // Phone check used while typing: at least 7 digits, with + ( ) - and
    // spaces allowed around them.
    Q_INVOKABLE bool phoneLooksValid(const QString& phone) const;

    Q_INVOKABLE QString addUser(const QString& name, const QString& role);
    Q_INVOKABLE bool removeUser(const QString& name);
    // Grants admin rights. Multiple admins are supported — the one hard
    // rule (enforced in removeUser) is that the machine can never end up
    // with zero administrators.
    Q_INVOKABLE bool makeAdmin(const QString& name);
    // Takes admin rights back (standard role). Refused for the last admin —
    // the machine must always keep one account that can manage it.
    Q_INVOKABLE bool removeAdmin(const QString& name);
    Q_INVOKABLE void setGuestSessions(bool enabled);

    // ---- Parental controls --------------------------------------------------
    Q_INVOKABLE bool setParentalPin(const QString& pin, const QString& confirm);
    Q_INVOKABLE void setFingerprintUnlock(bool enabled);
    Q_INVOKABLE void setBedtime(const QString& start, const QString& end);
    Q_INVOKABLE void setGameHubEnabled(bool enabled);
    Q_INVOKABLE void setXakAiLimits(bool childFriendly, int dailyMinutes);
    // Clear everything the wizard set — used when the flow is abandoned.
    Q_INVOKABLE void resetParental();

    // ---- OS-wide policy (every app consults these, not just setup) --------
    // Website allowlist for a student laptop: false when school role is
    // "student" and the URL is not on the list. Teachers and non-school
    // machines get true — the policy is data, not a hard-coded rule.
    Q_INVOKABLE bool isSiteAllowed(const QString& url) const;
    // App allowlist for a student laptop (same policy model).
    Q_INVOKABLE bool isAppAllowed(const QString& app) const;
    // True when the parent approved this app's download request on
    // family.xakteir.com (commands/approveApp is what sets it).
    Q_INVOKABLE bool isAppGranted(const QString& app) const;
    // "" when the device may be used right now; otherwise the honest reason
    // it may not (bedtime window, screen-time budget spent, approval
    // required). Apps gate launches on this; the lock screen can too.
    Q_INVOKABLE QString blockReasonRightNow();
    // True while a configured bedtime window contains the current time.
    Q_INVOKABLE bool isBedtimeNow();

    // ---- Family connect & background sync ---------------------------------
    // Full QR target: https://family.xakteir.com/connect/<token>/VMX1-...
    Q_INVOKABLE QString familyConnectLink();
    // Child side: ask the parent for an app download. Posts an appRequest
    // notification the website shows; false when there is no session yet.
    Q_INVOKABLE bool requestAppDownload(const QString& app);
    // Force one sync round right now (used after settings change). Returns
    // false with familySyncStatus updated when no session exists.
    Q_INVOKABLE bool familySyncNow();

    // ---- Voice training ----------------------------------------------------
    // Starts/stops the live input meter (returns false with an honest status
    // when no microphone or no Qt Multimedia is available). Voice training
    // completes on the QML side once enough voiced audio has been observed
    // on this real meter.
    Q_INVOKABLE bool startMicMeter();
    Q_INVOKABLE void stopMicMeter();
    Q_INVOKABLE void setVoiceTrained(bool trained);

    // ---- Appearance & personality -----------------------------------------
    Q_INVOKABLE void setAppearance(const QString& mode);      // "light" | "dark"
    Q_INVOKABLE void setAccentColor(const QString& color);    // "#rrggbb"
    Q_INVOKABLE void setXakPersonality(const QString& style); // balanced|cheerful|focused|teacher
    // Text size (80..150 percent) and animation pace (0.25..2.0 multiplier,
    // 0 = reduce motion). Both clamp instead of refusing — a slider that
    // silently does nothing is worse than one that rounds.
    Q_INVOKABLE void setFontSize(int percent);
    Q_INVOKABLE void setAnimationSpeed(double multiplier);
    // The wake phrase Xak listens for. Trims, caps length, allows empty
    // (= wake word off). Returns the stored value after normalisation so
    // the UI can show what was actually saved.
    Q_INVOKABLE QString setWakeWord(const QString& phrase);
    // Mini-games on the screen-time lockout (see the property comment).
    Q_INVOKABLE void setLockoutMiniGames(bool enabled);

    // ---- Device security policy -------------------------------------------
    // Each returns the backend's honest status line (what is possible on
    // THIS machine); the flags persist regardless, so a VoltraOS disk
    // manager pick made here survives even when the Windows build host
    // cannot apply it natively.
    Q_INVOKABLE QString setDiskEncryption(bool enabled);
    Q_INVOKABLE QString setFindMyDevice(bool enabled);
    Q_INVOKABLE QString setAutoLockMinutes(int minutes);

    // ---- Privacy switches ---------------------------------------------------
    Q_INVOKABLE void setLocationServices(bool enabled);
    Q_INVOKABLE void setTelemetry(bool enabled);
    // "personal" | "multiple" | "child" — see the setupIntent property.
    Q_INVOKABLE void setSetupIntent(const QString& intent);

    // ---- Lock screen -------------------------------------------------------
    // Device credential: kind is "pin" (4-8 digits) | "password" | "pattern".
    // The secret is salted and SHA-256 hashed before it is ever written — the
    // clear form never touches the store. Returns an honest status line.
    Q_INVOKABLE QString setDeviceCredential(const QString& kind, const QString& secret, const QString& confirm);
    // The single unlock entry point. Returns "ok" | "wrong" | "cooldown" |
    // "nocredential". Wrong answers count up: 3 in a row cools down 30 s,
    // 5 → 2 min, 10 → 15 min, and every failure is timestamped in attemptLog.
    Q_INVOKABLE QString tryUnlock(const QString& secret);
    Q_INVOKABLE void lockNow();
    Q_INVOKABLE void noteActivity();          // any pointer/key input resets idle
    Q_INVOKABLE QString checkParentalPin(const QString& pin);  // "ok" | "wrong"
    Q_INVOKABLE QString selectUser(const QString& name);       // switcher tile
    Q_INVOKABLE QString enterGuestSession();                   // needs guestSessions
    Q_INVOKABLE void postNotification(const QString& app, const QString& title,
                                      const QString& body, const QString& level);
    Q_INVOKABLE void clearNotifications();
    Q_INVOKABLE void setNotificationPreviews(bool enabled);
    Q_INVOKABLE void setRequirePasswordOnWake(bool enabled);
    Q_INVOKABLE void setLidCloseAction(const QString& action); // lock|sleep|off
    Q_INVOKABLE void setLockWallpaper(const QString& id);
    Q_INVOKABLE void setWeatherCity(const QString& city);      // "" = auto/locate
    Q_INVOKABLE void postMediaState(const QString& title, const QString& artist, bool playing);
    Q_INVOKABLE void mediaTogglePlay();
    Q_INVOKABLE void refreshBattery();
    // "sleep" | "restart" | "shutdown" — real OS commands via QProcess.
    // A child session must present the parental PIN; parentPin ignored otherwise.
    Q_INVOKABLE QString powerAction(const QString& action, const QString& parentPin);
    // ---- Voice (HAVE_SAPI_VOICE; honest status when the engine is absent) --
    Q_INVOKABLE bool startVoiceWake();
    Q_INVOKABLE void stopVoiceWake();
    Q_INVOKABLE QString addVoiceCommand(const QString& phrase, const QString& action);
    Q_INVOKABLE void removeVoiceCommand(int index);
    Q_INVOKABLE void speak(const QString& text);               // SAPI synthesis
    Q_INVOKABLE void startVoiceTimer(int seconds);             // real countdown
    Q_INVOKABLE void stopVoiceTimer();

signals:
    void networkChanged();
    void connectingChanged();
    void passwordStrengthChanged();
    void biometricProgressChanged();
    void biometricStatusChanged();
    void passwordRequiredChanged();
    void authMethodChanged();
    void firebaseUserChanged();
    void xakteirSignedInChanged();
    void fingerprintEnrolledChanged();
    void deviceNameChanged();
    void displayNameChanged();
    void profileChanged();
    void xakAIChanged();
    void telemetryChanged();
    void oobeProgressChanged();
    void networkConnectionSuccess();
    void networkConnectionFailed();
    void biometricScanComplete();
    void oobeFinished();
    void xakteirAuthSuccess();
    void xakteirAuthFailed();
    void fingerprintEnrolledComplete();
    void drawingVerified();
    void firstBootChanged();
    void networksChanged();
    void scanningChanged();
    void scanStatusChanged();
    void knownNetworksChanged();
    void connectionLogChanged();
    void regionChanged();
    void countryTagChanged();
    void languageTagChanged();
    void accountTypeChanged();
    void childrenProfileChanged();
    void authNoticeChanged();
    void schoolRoleChanged();
    void schoolPolicyChanged();
    void setupCodeStatusChanged();
    void localUsersChanged();
    void parentalChanged();
    void micLevelChanged();
    void micStatusChanged();
    void voiceTrainedChanged();
    void familySyncChanged();
    void appearanceChanged();
    void securityChanged();
    void privacyChanged();
    void setupIntentChanged();
    void lockChanged();
    void notificationsChanged();
    void mediaChanged();
    void batteryChanged();
    void weatherChanged();
    void voiceChanged();
    void voiceCommandsChanged();
    void timerChanged();
    void autoLockDue();
    // Carried from the SAPI listener thread, already dispatched on the GUI
    // thread: phrase is the literal rule that matched (wake word or command).
    void wakeDetected();
    void voiceCommandRecognized(const QString& phrase);

private:
    // The SAPI listener runs on its own thread and reports engine state and
    // matches straight into this object's members through queued lambdas.
    friend class SapiVoiceListener;
    void fetchFirebaseProfile(const QString& uid);
    void sendToFirestore(const QString& userId, const QJsonObject& data);
    void updateOobeProgress();

public:
    // A PIN is valid when it is 4-8 digits and numeric — the exact check
    // the lock screen performs. Exposed so the setup page can validate
    // live without duplicating the rule (a copy would eventually drift).
    Q_INVOKABLE bool validatePin(const QString& pin);

private:
    bool validateDrawingPattern(const QString& pattern);

    // ---- Real Wi-Fi plumbing ----------------------------------------------
    void runScanWindows();
    void runScanLinux();
    void parseNetshScan(const QString& output);
    void parseNmcliScan(const QString& output);
    void parseIwScan(const QString& output);
    void addWindowsProfile(const QString& ssid, const QString& password);
    void loadKnownProfiles();
    void tryNextAutoConnect();
    void pollConnectionState();
    void finishConnectionAttempt(bool ok, const QString& detail);
    void startConnectionPoll();
    void stopConnectionPoll();
    void appendLog(const QString& line);
    void setScanning(bool on);
    static QVariantList sortNetworks(QVariantList list);

    QVariantList m_networks;
    QStringList m_knownNetworks;
    QStringList m_connectionLog;
    QStringList m_autoQueue;
    bool m_scanning = false;
    bool m_isWindows = false;
    int m_pollAttempts = 0;
    QString m_scanStatus;
    QString m_pendingSsid;
    QTimer* m_connectPollTimer = nullptr;

    // ---- Language & Region -------------------------------------------------
    void applyRegionPayload(const QJsonObject& obj, const QString& source);
    void persistLocale();
    void persistFamily();

    // Translation lookup: base language of a tag ("es-MX" -> "es") -> the
    // dictionary baked into this binary. Loading is lazy and cached; there is
    // no translation file to ship or corrupt on disk.
    static const QHash<QString, QString>& dictFor(const QString& langTag);

    // ---- Connected Xakteir account -----------------------------------------
    void setAuthNotice(const QString& notice);
    // The Google OAuth loopback: one slot on 127.0.0.1 that the browser
    // redirects back to, so the code never leaves this machine.
    bool startOAuthLoopback();
    void handleLoopbackRequest(const QByteArray& rawRequest);
    void exchangeGoogleCode(const QString& code);
    void failGoogleFlow(const QString& reason);

    HttpClient* m_http = nullptr;
    XakteirAccount* m_account = nullptr;
    QTcpServer* m_oauthServer = nullptr;
    QString m_authNotice;
    QString m_googleClientId;

    QString m_regionIp;
    QString m_regionCountry;
    QString m_regionCity;
    QString m_regionTimezone;
    QString m_regionLanguage;
    qreal m_regionLat = 0.0;
    qreal m_regionLon = 0.0;
    QString m_languageTag;
    QString m_countryTag;
    QString m_timezoneTag;
    bool m_regionDetecting = false;

    // ---- Account type & family safety --------------------------------------
    QString m_accountType = "personal";
    QStringList m_children;
    int m_screenTimeMinutes = 120;
    bool m_websiteRestrictions = true;
    bool m_appApproval = true;

    // ---- School policy ------------------------------------------------------
    void persistSchool();
    void persistProfile();
    QString m_schoolRole;            // "", "teacher" or "student"
    QStringList m_siteAllowlist;
    QStringList m_appAllowlist;
    QString m_schoolPolicyStatus;
    // True once the admin has added or removed entries themselves; from that
    // point on the backend never re-seeds its starter suggestions, so a
    // deliberately emptied list stays emptied.
    bool m_allowlistTouched = false;
    QString m_setupCodeStatus;

    // ---- Local accounts -----------------------------------------------------
    void persistUsers();
    void loadUsers();
    static QVariantList sortUsers(QVariantList list);
    QVariantList m_localUsers;
    bool m_guestSessions = true;
    QString m_userStatus;

    // ---- Parental controls --------------------------------------------------
    void persistParental();
    bool m_parentalPinSet = false;
    QString m_parentalPin;            // stored hashed-ish (salted) — see setParentalPin
    QString m_bedtimeStart = "21:00";
    QString m_bedtimeEnd = "07:00";
    bool m_fingerprintUnlock = true;
    bool m_gameHubEnabled = true;
    bool m_xakChildFriendly = true;
    bool validHhmm(const QString& hhmm) const;   // "HH:mm", 00:00–23:59

    // ---- Family connect & background sync ---------------------------------
    void ensureConnectToken();
    void startFamilySync();
    void familySyncTick();
    void pushFamilyState();
    void pollFamilyCommands();
    void applyFamilyCommand(const QString& docId, const QJsonObject& data);
    void postFamilyNotification(const QString& type, const QString& title,
                                const QString& body, const QJsonObject& extra);
    // One Firestore REST call with the signed-in account's id token.
    // plainFields are converted to Firestore's typed value wrappers here.
    void fsRequest(const QString& method, const QString& pathAndQuery,
                   const QJsonObject& plainFields,
                   const std::function<void(int, const QJsonObject&)>& done);
    QString connectLinkFor(const QString& code) const;
    void deductScreenTimeMinute();     // runs once a minute while unlocked
    void persistScreenTime();

    QString m_connectToken;
    QString m_familySyncStatus;
    QStringList m_grantedApps;         // approved downloads (parental/grantedApps)
    QString m_lastBedtimeNotified;     // ISO date of the last bedtime ping
    bool m_familyOnlinePosted = false; // one "device online" ping per session
    int m_screenTimeRemaining = 120;   // minutes left today
    QString m_screenTimeDay;           // ISO date the budget belongs to
    QTimer* m_familyTimer = nullptr;   // the background service
    bool m_screenClockRunning = false;
    qint64 m_lastScreenMinuteMs = 0;    // screen-time accounting anchor
    QStringList m_appliedCommandIds;    // commands already handled this session
    int m_xakAiMinutes = 60;
    QString m_parentalStatus;

    // ---- Voice (live input meter) ------------------------------------------
    void readMicSamples();
    int m_micLevel = 0;              // 0..100, real RMS of the live input
    QString m_micStatus;
    bool m_voiceTrained = false;
#ifdef HAVE_QT_MULTIMEDIA
    class QAudioSource* m_audioSource = nullptr;
    class QIODevice* m_micDevice = nullptr;
#endif

    // ---- Appearance, security policy & privacy -----------------------------
    void persistAppearance();
    void persistSecurity();
    void persistPrivacy();
    QString m_appearance = QStringLiteral("light");  // light is the default
    QString m_accentColor = QStringLiteral("#2f6df6");
    QString m_xakPersonality = QStringLiteral("balanced");
    int m_fontSize = 100;             // percent of design size
    double m_animationSpeed = 1.0;    // multiplier; 0 = reduce motion
    QString m_wakeWord = QStringLiteral("Hey Xak Opal");
    bool m_lockoutMiniGames = true;   // gentle default for child devices
    bool m_diskEncryption = true;      // on by default: new machines encrypt
    bool m_findMyDevice = true;
    int m_autoLockMinutes = 10;
    QString m_securityStatus;
    bool m_locationServices = true;
    QString m_setupIntent = QStringLiteral("personal");

    QString m_currentNetwork;
    bool m_isConnecting = false;
    int m_passwordStrength = 0;
    int m_biometricProgress = 0;
    QString m_biometricStatus = "Position your face in the frame";
    bool m_passwordRequired = true;
    int m_authMethod = 0;
    QString m_firebaseUser;
    bool m_isXakteirSignedIn = false;
    int m_fingerprintEnrolled = 0;
    QString m_deviceName = "VoltraMax";
    QString m_displayName = "User";
    QString m_profileName;
    QString m_profilePhone;
    QString m_profileAvatar = QStringLiteral("preset:0");
    QString m_profileStatus;
    bool m_enableXakAI = true;
    bool m_enableTelemetry = false;
    int m_oobeProgress = 0;
    bool m_firstBoot = true;

    QTimer* m_biometricTimer;
    QNetworkAccessManager* m_networkManager;
    QTimer* m_fingerprintTimer;
    QTimer* m_drawingTimer;

    QString m_registeredPattern;
    QString m_currentDrawing;
    int m_drawingProgress = 0;

    // ---- Lock screen -------------------------------------------------------
    void loadLock();                           // restore lock/* keys at boot
    void persistLock();                       // lock/* keys in one place
    void appendAttempt(const QString& verdict);   // timestamped attempt log
    void startCooldown(int seconds);          // escalation + 1 Hz tick
    void pushNotification(const QString& app, const QString& title,
                          const QString& body, const QString& level);
    QStringList voiceCommandPhrases() const;  // phrases the listener matches
    bool m_screenLocked = true;
    QString m_credentialKind;                 // "pin" | "password" | "pattern"
    QString m_credentialHash;                 // "<salt-hex>$<sha256-hex>"
    int m_lockAttempts = 0;                   // consecutive failures
    int m_cooldownRemaining = 0;              // seconds left (0 = none)
    QString m_lockStatus;
    QVariantList m_attemptLog;
    QString m_activeUser;                     // "" = nobody selected yet
    int m_idleSeconds = 0;
    bool m_requirePasswordOnWake = true;
    QString m_lidCloseAction = QStringLiteral("lock");
    QString m_lockWallpaper = QStringLiteral("auto");
    QVariantList m_notifications;
    bool m_notificationPreviews = false;
    QString m_mediaTitle;
    QString m_mediaArtist;
    bool m_mediaPlaying = false;
    int m_batteryPercent = -1;                // -1 = unknown/desktop host
    bool m_batteryCharging = false;
    QString m_weatherCity;
    QVariantList m_voiceCommands;
    bool m_voiceEngineAvailable = false;
    bool m_wakeListening = false;
    QString m_voiceStatus;
    bool m_timerRunning = false;
    int m_timerRemaining = 0;
    QTimer* m_lockTickTimer = nullptr;        // 1 Hz: cooldown + idle + auto-lock
    QTimer* m_batteryTimer = nullptr;
    QTimer* m_voiceTimer = nullptr;           // voice-command countdown timer
    SapiVoiceListener* m_voiceListener = nullptr;  // see VoltraSystem.cpp
};

#endif // VOLTRASYSTEM_H
