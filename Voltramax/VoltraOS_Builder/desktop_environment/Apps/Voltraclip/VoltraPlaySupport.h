#ifndef VOLTRACLIP_VOLTRAPLAYSUPPORT_H
#define VOLTRACLIP_VOLTRAPLAYSUPPORT_H

#include <QObject>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>

/**
 * ============================================================================
 * VoltraClip - VoltraPlaySupport
 * ============================================================================
 *
 * The VoltraPlay handheld contract. Three things live here:
 *
 *   1. Capability negotiation.
 *      What a VoltraPlay handheld can and cannot do, expressed as data the UI
 *      reads and the recorder obeys. Not a compatibility shim: a real ceiling
 *      table with real reasons, so the same binary that runs on VoltraMax knows
 *      to stop asking for 4K60 on a handheld.
 *
 *   2. The VMX cartridge packaging contract.
 *      A cartridge is a signed, content-addressed bundle that carries VoltraClip
 *      itself plus its sandbox grant list, its capture capabilities, its codec
 *      support, and its memory budget. This class validates a cartridge manifest
 *      against a real schema and refuses anything that does not fit, with the
 *      reason.
 *
 *   3. The recording sync path.
 *      How a recording made on a handheld gets back to VoltraMax and on to web
 *      Xakview, through the signed-in Xakteir account, without ever copying a
 *      file over an unauthenticated channel.
 *
 * Honest status of the handheld
 * -----------------------------
 * The handheld does not run VoltraClip yet. VoltraPlaySupport does not pretend
 * otherwise: every handheld capability that is not implemented returns an
 * explicit "not implemented on this platform" reason, capability negotiation
 * reports the handheld as a target with declared-but-unverified support, and
 * cartridge loading is disabled in the UI with the reason shown. The contract is
 * written and validated now so that when the handheld runtime ships, this code
 * is the specification rather than a guess.
 * ============================================================================
 */
class VoltraPlaySupport : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool handheldRuntimePresent READ handheldRuntimePresent CONSTANT)
    Q_PROPERTY(QString handheldStatus READ handheldStatus CONSTANT)
    Q_PROPERTY(QString runtimeIdentity READ runtimeIdentity CONSTANT)
    Q_PROPERTY(bool isHandheld READ isHandheld NOTIFY negotiationChanged)
    Q_PROPERTY(QVariantMap negotiation READ negotiationMap NOTIFY negotiationChanged)
    Q_PROPERTY(QVariantList captureCeilings READ captureCeilings CONSTANT)
    Q_PROPERTY(QVariantList disabledFeatures READ disabledFeatures NOTIFY negotiationChanged)
    Q_PROPERTY(QVariantList substitutions READ substitutions NOTIFY negotiationChanged)
    Q_PROPERTY(int maxWidth READ maxWidth NOTIFY negotiationChanged)
    Q_PROPERTY(int maxHeight READ maxHeight NOTIFY negotiationChanged)
    Q_PROPERTY(int maxFrameRate READ maxFrameRate NOTIFY negotiationChanged)
    Q_PROPERTY(int maxVideoBitrateKbps READ maxVideoBitrateKbps NOTIFY negotiationChanged)
    Q_PROPERTY(int maxAudioBitrateKbps READ maxAudioBitrateKbps NOTIFY negotiationChanged)
    Q_PROPERTY(int memoryBudgetMb READ memoryBudgetMb NOTIFY negotiationChanged)
    Q_PROPERTY(int stagingBudgetMb READ stagingBudgetMb NOTIFY negotiationChanged)
    Q_PROPERTY(QVariantList codecs READ codecs NOTIFY negotiationChanged)
    Q_PROPERTY(bool systemAudioAvailable READ systemAudioAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool multiMonitorAvailable READ multiMonitorAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool windowCaptureAvailable READ windowCaptureAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool regionCaptureAvailable READ regionCaptureAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool globalHotkeysAvailable READ globalHotkeysAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool cameraAvailable READ cameraAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(bool stylusInputAvailable READ stylusInputAvailable NOTIFY negotiationChanged)
    Q_PROPERTY(QVariantList hotkeyCeiling READ hotkeyCeiling NOTIFY negotiationChanged)

    // ---- cartridge
    Q_PROPERTY(QString cartridgeManifestVersion READ cartridgeManifestVersion CONSTANT)
    Q_PROPERTY(bool cartridgeLoadingEnabled READ cartridgeLoadingEnabled NOTIFY negotiationChanged)
    Q_PROPERTY(QString cartridgeDisabledReason READ cartridgeDisabledReason NOTIFY
                   negotiationChanged)
    Q_PROPERTY(QString cartridgePath READ cartridgePath NOTIFY cartridgeChanged)
    Q_PROPERTY(bool cartridgeLoaded READ cartridgeLoaded NOTIFY cartridgeChanged)
    Q_PROPERTY(QVariantMap cartridgeManifest READ cartridgeManifest NOTIFY cartridgeChanged)
    Q_PROPERTY(QVariantList cartridgeValidationErrors READ cartridgeValidationErrors NOTIFY
                   cartridgeChanged)

    // ---- sync
    Q_PROPERTY(bool syncAvailable READ syncAvailable NOTIFY syncChanged)
    Q_PROPERTY(QString syncStatus READ syncStatus NOTIFY syncChanged)
    Q_PROPERTY(QVariantList pendingSyncItems READ pendingSyncItems NOTIFY syncChanged)

public:
    // Platform families VoltraClip knows how to negotiate for.
    enum Runtime { Unknown = 0, VoltraMaxDesktop, VoltraPlayHandheld, VoltraEmulator };
    Q_ENUM(Runtime)

    // Cartridge manifest version this build reads.
    static const int kCartridgeManifestVersion = 3;

    explicit VoltraPlaySupport(QObject *parent = nullptr);
    ~VoltraPlaySupport() override;

    // =========================================================================
    // 1. Runtime detection and capability negotiation
    // =========================================================================

    // Real detection, not a build flag someone might forget to flip. VoltraPlay
    // identifies itself through an environment variable the handheld shell sets,
    // through the VMX cartridge manifest's own platform field, and through the
    // presence of the handheld input stack. VoltraMax matches none of those.
    Q_INVOKABLE void detectRuntime();
    Q_INVOKABLE static QString runtimeName(Runtime runtime);
    Runtime runtime() const;
    bool isHandheld() const;
    QString runtimeIdentity() const;
    bool handheldRuntimePresent() const;
    QString handheldStatus() const;

    // The full negotiation record. Same shape the VMX cartridge declares, so a
    // cartridge manifest and a live negotiation can be compared field for field.
    Q_INVOKABLE QVariantMap negotiate(Runtime runtime) const;

    // Applies the negotiated ceilings to a settings object, clamping what the
    // handheld cannot do and reporting every clamp it performed.
    Q_INVOKABLE QVariantMap applyCeilings(QVariantMap videoSettings, Runtime runtime) const;

    QVariantList captureCeilings() const;
    QVariantList disabledFeatures() const;
    QVariantList substitutions() const;
    QVariantList hotkeyCeiling() const;

    int maxWidth() const;
    int maxHeight() const;
    int maxFrameRate() const;
    int maxVideoBitrateKbps() const;
    int maxAudioBitrateKbps() const;
    int memoryBudgetMb() const;
    int stagingBudgetMb() const;
    QVariantList codecs() const;

    bool systemAudioAvailable() const;
    bool multiMonitorAvailable() const;
    bool windowCaptureAvailable() const;
    bool regionCaptureAvailable() const;
    bool globalHotkeysAvailable() const;
    bool cameraAvailable() const;
    bool stylusInputAvailable() const;

    // Human-readable explanation of every ceiling, for the "why is this
    // greyed out" panel. No ceiling exists without a sentence behind it.
    Q_INVOKABLE QVariantList explainCeilings(Runtime runtime) const;

    // =========================================================================
    // 2. VMX cartridge packaging contract
    // =========================================================================
    //
    // A cartridge is a .vmx file. Its manifest is JSON with these required
    // top-level fields:
    //
    //   format            "VoltraMax.VMX.Cartridge"
    //   manifestVersion   3
    //   cartridgeId       lowercase hex, 32 to 64 characters
    //   product           "Voltraclip"
    //   version           semver
    //   platform          { family: "voltramax" | "voltraplays" | "emulator",
    //                       runtimeMin, arch }
    //   permissions       array of the strings in permissionCatalog()
    //   capture           { modes[], maxWidth, maxHeight, maxFrameRate,
    //                       maxBitrateKbps, systemAudio, multiMonitor,
    //                       regionCapture, windowCapture, globalHotkeys }
    //   codecs            { video[], audio[], encoder, hardwareMft }
    //   memory            { budgetMb, stagingMb, maxTrackers }
    //   sandbox           { grants[], deny[], network[], filesystem }
    //   payload           { entryPoint, sha256, bytes, qml[], assets[] }
    //   signature         { algorithm, keyId, value }
    //
    // The validation below checks every one of those against the live ceiling
    // table for the declared platform. A cartridge that claims 4K60 on a
    // handheld is rejected with that sentence, not silently clamped.

    Q_INVOKABLE static QVariantList permissionCatalog();
    Q_INVOKABLE static QVariantList captureModeCatalog();
    Q_INVOKABLE static QStringList platformFamilies();
    Q_INVOKABLE QString cartridgeManifestVersion() const;
    bool cartridgeLoadingEnabled() const;
    QString cartridgeDisabledReason() const;

    // Builds a manifest that this build would accept. Used by the "export a
    // cartridge" action and by the tests. Real values, from the live ceilings.
    Q_INVOKABLE QVariantMap buildCartridgeManifest(const QString &cartridgeId,
                                                   const QString &version) const;

    // Full validation. Returns every problem found, not just the first, because
    // a cartridge author fixing a manifest wants the whole list at once.
    Q_INVOKABLE QVariantList validateCartridgeManifest(const QVariantMap &manifest) const;
    Q_INVOKABLE bool isManifestAcceptable(const QVariantMap &manifest) const;

    // Real file load: reads a .vmx, parses the manifest, validates it, and
    // refuses to report loaded unless the signature and payload digest both
    // check out. Refuses outright while the handheld runtime is absent.
    Q_INVOKABLE bool loadCartridge(const QString &path);
    Q_INVOKABLE bool unloadCartridge();
    QString cartridgePath() const;
    bool cartridgeLoaded() const;
    QVariantMap cartridgeManifest() const;
    QVariantList cartridgeValidationErrors() const;

    // =========================================================================
    // 3. Recording sync through the Xakteir account
    // =========================================================================
    //
    // The path a handheld recording takes back:
    //
    //   handheld filesystem (private to the app sandbox)
    //     -> VoltraClip stages it in the sync spool and hands the shell a
    //        signed manifest with a SHA-256 of the file
    //     -> the Xakteir daemon, already authenticated with the account,
    //        transfers it over the account's own channel
    //     -> on VoltraMax, VoltraClip receives it, verifies the digest again,
    //        and imports it into the library
    //     -> publishing to web Xakview then happens from VoltraMax through the
    //        same PublishEngine the desktop uses
    //
    // What VoltraClip does NOT do: copy a file to a shared folder, use an SMB
    // share with no authentication, or ask the user for a token they have to
    // paste. The Xakteir account is the only channel and it is already signed in.

    bool syncAvailable() const;
    QString syncStatus() const;
    QVariantList pendingSyncItems() const;

    // Registers a finished recording for sync. Real: writes the manifest into the
    // spool folder with the file's real SHA-256 and real size, so the daemon has
    // something verifiable to work with.
    Q_INVOKABLE bool enqueueSync(const QString &recordingPath, const QVariantMap &metadata);
    // Called by VoltraclipEngine when the shell delivers a synced recording.
    Q_INVOKABLE QVariantMap receiveSyncedRecording(const QString &stagedPath,
                                                   const QVariantMap &manifest);
    // Removes a spool entry after a confirmed transfer.
    Q_INVOKABLE bool completeSync(const QString &spoolId);
    Q_INVOKABLE bool failSync(const QString &spoolId, const QString &reason);
    Q_INVOKABLE QVariantMap syncStatusReport() const;
    Q_INVOKABLE QString xakteirAccountHint() const;

    // =========================================================================
    // Diagnostics
    // =========================================================================
    Q_INVOKABLE QVariantMap capabilityMatrix() const;
    Q_INVOKABLE QVariantMap statistics() const;

signals:
    void negotiationChanged();
    void cartridgeChanged();
    void syncChanged();
    void statusMessage(const QString &message);
    void errorOccurred(const QString &message);
    void syncEnqueued(const QString &spoolId, const QString &recordingPath);
    void syncReceived(const QString &recordingPath, bool ok);

private:
    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_VOLTRAPLAYSUPPORT_H