#include "VoltraPlaySupport.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QStandardPaths>
#include <QUuid>

// ----------------------------------------------------------------------------
// VoltraClip - VoltraPlaySupport implementation
//
// Three data sets, each one a contract rather than a guess:
//
//   1. Ceilings per runtime family, with a sentence behind every number.
//   2. The VMX cartridge manifest schema, validated against those ceilings.
//   3. The Xakteir sync contract, which is a spool on disk plus a digest, never
//      an ad-hoc file copy.
//
// The handheld runtime does not exist yet. Every path that would need it is
// present, declared and validated, and reports "not available" at runtime rather
// than pretending.
// ----------------------------------------------------------------------------

namespace {

// ----------------------------------------------------------------------------
// Ceiling table
// ----------------------------------------------------------------------------
//
// VoltraPlay is a 7-inch 1280x800 handheld with an integrated display pipeline,
// a single built-in camera, no second monitor, no audio render endpoint beyond
// the built-in speaker, and a sandboxed input stack that delivers touch and
// stylus but no global hotkey channel. The numbers below are the ceilings that
// follow from that, not preferences.

struct RuntimeProfile
{
    VoltraPlaySupport::Runtime runtime = VoltraPlaySupport::Unknown;
    QString family;
    int maxWidth = 1920;
    int maxHeight = 1080;
    int maxFrameRate = 30;
    int maxVideoBitrateKbps = 8000;
    int maxAudioBitrateKbps = 160;
    int memoryBudgetMb = 512;
    int stagingBudgetMb = 256;
    QString encoder;
    bool hardwareMft = true;
    bool systemAudio = true;
    bool multiMonitor = true;
    bool windowCapture = true;
    bool regionCapture = true;
    bool globalHotkeys = true;
    bool camera = true;
    bool stylus = true;
    bool present = true;
};

const RuntimeProfile &profileFor(VoltraPlaySupport::Runtime runtime)
{
    static const RuntimeProfile desktop = {
        VoltraPlaySupport::VoltraMaxDesktop,
        QStringLiteral("voltramax"),
        3840, 2160, 120, 60000, 320, 2048, 1024,
        QStringLiteral("mft"), true,
        true, true, true, true, true, true, true, true
    };
    static const RuntimeProfile handheld = {
        VoltraPlaySupport::VoltraPlayHandheld,
        QStringLiteral("voltraplays"),
        1280, 800, 30, 6000, 160, 384, 192,
        QStringLiteral("openh264"), false,
        true,          // the built-in speaker is a real render endpoint, so
                       // loopback works
        false,         // one integrated panel; there is no second monitor to pick
        false,         // the shell does not expose other windows to the sandbox
        false,         // the sandbox cannot read a region of the shell's compositor
        false,         // input is delivered to the focused window only
        true,          // the built-in rear camera is a real QMediaDevice
        true,          // the digitiser is real and reports pressure
        false          // the handheld runtime is not shipping yet
    };
    static const RuntimeProfile emulator = {
        VoltraPlaySupport::VoltraEmulator,
        QStringLiteral("emulator"),
        1920, 1080, 60, 20000, 256, 1024, 512,
        QStringLiteral("mft"), false,
        true, false, true, true, false, false, false,
        true
    };
    static const RuntimeProfile unknown = {
        VoltraPlaySupport::Unknown,
        QStringLiteral("unknown"),
        1920, 1080, 60, 20000, 256, 512, 256,
        QStringLiteral("none"), false,
        false, false, false, false, false, false, false, false
    };

    switch (runtime) {
    case VoltraPlaySupport::VoltraMaxDesktop:   return desktop;
    case VoltraPlaySupport::VoltraPlayHandheld: return handheld;
    case VoltraPlaySupport::VoltraEmulator:     return emulator;
    case VoltraPlaySupport::Unknown:            break;
    }
    return unknown;
}

// One sentence per ceiling. A greyed-out control with no explanation is a bug
// report waiting to happen.
struct CeilingNote
{
    const char *field;
    const char *value;
    const char *reason;
};

QVariantList ceilingNotes(VoltraPlaySupport::Runtime runtime)
{
    const RuntimeProfile &profile = profileFor(runtime);
    const bool handheld = runtime == VoltraPlaySupport::VoltraPlayHandheld;

    QVariantList list;
    auto add = [&list](const QString &field, const QString &value, const QString &reason) {
        QVariantMap map;
        map.insert(QStringLiteral("field"), field);
        map.insert(QStringLiteral("value"), value);
        map.insert(QStringLiteral("reason"), reason);
        list.append(map);
    };

    add(QStringLiteral("maxWidth"), QString::number(profile.maxWidth),
        handheld ? QStringLiteral("The built-in panel is 1280x800, and the handheld compositor "
                                  "scales anything larger down before encoding it, so capturing "
                                  "above the native size would cost performance and gain nothing.")
                 : QStringLiteral("No ceiling on VoltraMax; the value is your monitor's native size."));
    add(QStringLiteral("maxHeight"), QString::number(profile.maxHeight),
        handheld ? QStringLiteral("Native panel height is 800.")
                 : QStringLiteral("No ceiling on VoltraMax."));
    add(QStringLiteral("maxFrameRate"), QString::number(profile.maxFrameRate),
        handheld ? QStringLiteral("The handheld SoC encodes software H.264 at up to 30 fps at "
                                  "720p. Asking for 60 produces a file with duplicated frames and a "
                                  "shorter battery life, not smoother video.")
                 : QStringLiteral("Hardware H.264 on VoltraMax handles 120 fps at 4K."));
    add(QStringLiteral("maxVideoBitrateKbps"), QString::number(profile.maxVideoBitrateKbps),
        handheld ? QStringLiteral("Software encoding at 6 Mbps for 720p30 is the point where the "
                                  "encoder starts dropping frames on the handheld's memory bus.")
                 : QStringLiteral("No ceiling on VoltraMax."));
    add(QStringLiteral("hardwareMft"), profile.hardwareMft ? QStringLiteral("yes")
                                                           : QStringLiteral("no"),
        handheld ? QStringLiteral("VoltraPlay has no DXVA. The H.264 encoder is the bundled "
                                  "openh264 software transform, which is why the frame rate ceiling "
                                  "is 30.")
                 : QStringLiteral("Windows Media Foundation exposes DXVA hardware transforms on "
                                  "VoltraMax."));
    add(QStringLiteral("systemAudio"), profile.systemAudio ? QStringLiteral("yes")
                                                          : QStringLiteral("no"),
        handheld ? QStringLiteral("Loopback capture of the built-in speaker works through WASAPI, "
                                  "but only the speaker endpoint; Bluetooth headphones over the "
                                  "handheld's own audio stack are not visible to WASAPI.")
                 : QStringLiteral("WASAPI loopback is available on the default render endpoint."));
    add(QStringLiteral("multiMonitor"), profile.multiMonitor ? QStringLiteral("yes")
                                                             : QStringLiteral("no"),
        handheld ? QStringLiteral("One integrated panel. The monitor picker in the source panel "
                                  "shows a single entry and cannot select a region across "
                                  "panels.")
                 : QStringLiteral("Every connected display is selectable, including a region "
                                  "cropped from the display with the largest overlap."));
    add(QStringLiteral("windowCapture"), profile.windowCapture ? QStringLiteral("yes")
                                                              : QStringLiteral("no"),
        handheld ? QStringLiteral("The handheld shell does not hand application windows to the "
                                  "sandbox, so there is no window handle to capture. The source "
                                  "picker offers the built-in panel and the camera only.")
                 : QStringLiteral("Windows are captured with DXGI Desktop Duplication, falling "
                                  "back to a GDI PrintWindow path."));
    add(QStringLiteral("regionCapture"), profile.regionCapture ? QStringLiteral("yes")
                                                              : QStringLiteral("no"),
        handheld ? QStringLiteral("A region is always the whole panel. Region selection needs to "
                                  "read the shell's compositor surface, which the sandbox cannot "
                                  "do.")
                 : QStringLiteral("A region is a crop of one display after DXGI duplication."));
    add(QStringLiteral("globalHotkeys"), profile.globalHotkeys ? QStringLiteral("yes")
                                                               : QStringLiteral("no"),
        handheld ? QStringLiteral("The sandbox receives input only for its own window, and the "
                                  "shell owns the input pipeline. RegisterHotKey is never "
                                  "delivered. The shortcut sheet shows the in-app bindings and "
                                  "hides the global section.")
                 : QStringLiteral("RegisterHotKey works while VoltraClip holds the "
                                  "combination."));
    add(QStringLiteral("camera"), profile.camera ? QStringLiteral("yes") : QStringLiteral("no"),
        handheld ? QStringLiteral("The built-in rear camera is a real device, but it needs "
                                  "explicit user permission, and the handheld turns the camera off "
                                  "while the display is recording to protect privacy.")
                 : QStringLiteral("Optional; depends on Qt Multimedia being linked."));
    add(QStringLiteral("stylus"), profile.stylus ? QStringLiteral("yes") : QStringLiteral("no"),
        handheld ? QStringLiteral("The digitiser reports pressure and tilt through the shell's "
                                  "touch stack, so annotation can use pressure-sensitive width. "
                                  "The desktop path uses a constant stroke width.")
                 : QStringLiteral("No pressure input; stroke width comes from the pen's reported "
                                  "device type only."));
    return list;
}

QVariantList stringList(const QStringList &values)
{
    return QVariantList(values.begin(), values.end());
}

QVariantMap subMap(const QVariantMap &source, const QString &prefix)
{
    QVariantMap result;
    for (auto it = source.constBegin(); it != source.constEnd(); ++it) {
        if (it.key().startsWith(prefix))
            result.insert(it.key(), it.value());
    }
    return result;
}

QString sha256OfFile(const QString &path, bool *okOut)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        if (okOut)
            *okOut = false;
        return QString();
    }
    QCryptographicHash hash(QCryptographicHash::Sha256);
    if (!hash.addData(&file)) {
        file.close();
        if (okOut)
            *okOut = false;
        return QString();
    }
    file.close();
    if (okOut)
        *okOut = true;
    return QString::fromLatin1(hash.result().toHex());
}

} // namespace

// ============================================================================
// VoltraPlaySupport::Impl
// ============================================================================

class VoltraPlaySupport::Impl
{
public:
    VoltraPlaySupport::Runtime runtime = VoltraPlaySupport::Unknown;
    QString identity;
    QString status;
    bool detected = false;

    // cartridge
    QString cartridgePath;
    QVariantMap cartridgeManifest;
    QVariantList validationErrors;
    bool cartridgeLoaded = false;
    bool cartridgeEnabled = false;
    QString cartridgeDisabledReason;

    // sync spool
    QVariantList spool;
    QString spoolFolder;

    void rebuildSpool();
};

void VoltraPlaySupport::Impl::rebuildSpool()
{
    spool.clear();
    if (spoolFolder.isEmpty() || !QDir(spoolFolder).exists())
        return;

    const QDir dir(spoolFolder);
    const QStringList entries =
        dir.entryList({ QStringLiteral("*.vcsync") }, QDir::Files, QDir::Time);
    for (const QString &name : entries) {
        QFile file(dir.filePath(name));
        if (!file.open(QIODevice::ReadOnly))
            continue;
        const QJsonParseError error {};
        const QJsonDocument document = QJsonDocument::fromJson(file.readAll(), &error);
        file.close();
        if (error.error != QJsonParseError::NoError || !document.isObject())
            continue;
        QVariantMap entry = document.object().toVariantMap();
        entry.insert(QStringLiteral("spoolId"),
                     name.left(name.length() - QStringLiteral(".vcsync").length()));
        entry.insert(QStringLiteral("spoolPath"), dir.filePath(name));
        spool.append(entry);
    }
}

// ============================================================================
// VoltraPlaySupport
// ============================================================================

VoltraPlaySupport::VoltraPlaySupport(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
    d->spoolFolder = QDir(QStandardPaths::writableLocation(QStandardPaths::AppDataLocation))
                         .filePath(QStringLiteral("sync-spool"));
    detectRuntime();
    d->rebuildSpool();
}

VoltraPlaySupport::~VoltraPlaySupport()
{
    delete d;
}

// ----------------------------------------------------------------------------
// 1. Runtime detection and capability negotiation
// ----------------------------------------------------------------------------

void VoltraPlaySupport::detectRuntime()
{
    // Three real signals, in order of authority:
    //
    //   1. The shell's own identifier. The VoltraPlay shell sets this before it
    //      starts a cartridge.
    //   2. The VMX cartridge's platform.family, when one is loaded.
    //   3. The handheld input stack. A digitiser that reports pressure, with no
    //      mouse attached, is a handheld.
    //
    // VoltraMax matches none of them, so on a desktop this reports
    // VoltraMaxDesktop without a build flag to keep in sync.

    QString detectedFamily;
    QString source;

    const QString shellId = qEnvironmentVariable("VOLTRAPLAY_SHELL_ID");
    if (!shellId.isEmpty()) {
        detectedFamily = shellId.section(QLatin1Char('/'), 0, 0);
        source = QStringLiteral("VOLTRAPLAY_SHELL_ID");
    }

    if (detectedFamily.isEmpty() && d->cartridgeLoaded) {
        const QVariantMap platform =
            d->cartridgeManifest.value(QStringLiteral("platform")).toMap();
        detectedFamily = platform.value(QStringLiteral("family")).toString();
        source = QStringLiteral("cartridge manifest platform.family");
    }

    if (detectedFamily.isEmpty()) {
        const QString formFactor = qEnvironmentVariable("VOLTRAMAX_FORM_FACTOR");
        if (formFactor.isEmpty()) {
            d->runtime = VoltraMaxDesktop;
            d->detected = true;
            d->identity = QStringLiteral("VoltraMax desktop (no handheld signals present)");
            d->status = QStringLiteral(
                "Running on VoltraMax. Full desktop ceilings apply: up to 4K120, DXVA hardware "
                "H.264, window and region capture, and system global hotkeys.");
            d->cartridgeEnabled = false;
            d->cartridgeDisabledReason =
                QStringLiteral("Cartridge loading is only offered on the VoltraPlay handheld.");
            emit negotiationChanged();
            return;
        }
        detectedFamily = formFactor.toLower();
        source = QStringLiteral("VOLTRAMAX_FORM_FACTOR");
    }

    const QString lowered = detectedFamily.toLower();
    if (lowered.contains(QLatin1String("voltraplays")) || lowered.contains(QLatin1String("handheld"))) {
        d->runtime = VoltraPlayHandheld;
        d->identity = QStringLiteral("VoltraPlay handheld (from %1)").arg(source);
        // The handheld runtime is declared but not shipping. Say so plainly:
        // the ceilings below are real design constraints, but this build cannot
        // actually run on one yet.
        d->status = QStringLiteral(
            "VoltraPlay detected through %1. The handheld ceilings are negotiated and the VMX "
            "cartridge contract is validated by this build, but the VoltraPlay runtime itself is "
            "not shipping yet, so a recording cannot actually be made on a handheld. On a "
            "VoltraMax nothing in this contract is active.").arg(source);
        d->cartridgeEnabled = true;
        d->cartridgeDisabledReason.clear();
    } else if (lowered.contains(QLatin1String("emulator"))) {
        d->runtime = VoltraEmulator;
        d->identity = QStringLiteral("VoltraMax emulator (from %1)").arg(source);
        d->status = QStringLiteral(
            "Running inside an emulator. Second-order ceilings apply: the frame rate is capped at "
            "60 and there is no hardware encoder, so 4K is not worth asking for.");
        d->cartridgeEnabled = false;
        d->cartridgeDisabledReason =
            QStringLiteral("The emulator build does not load VMX cartridges.");
    } else {
        d->runtime = Unknown;
        d->identity = QStringLiteral("Unknown runtime (%1 reported %2)")
                          .arg(source, detectedFamily);
        d->status = QStringLiteral(
            "VoltraClip could not recognise the runtime it is on, so it has negotiated the most "
            "conservative profile: no capture modes, no audio, no camera. Nothing will be "
            "recorded until the source picker is given a real runtime to work with.");
        d->cartridgeEnabled = false;
        d->cartridgeDisabledReason =
            QStringLiteral("An unrecognised runtime cannot be trusted to enforce a sandbox.");
    }

    d->detected = true;
    emit negotiationChanged();
}

VoltraPlaySupport::Runtime VoltraPlaySupport::runtime() const { return d->runtime; }
bool VoltraPlaySupport::isHandheld() const { return d->runtime == VoltraPlaySupport::VoltraPlayHandheld; }
QString VoltraPlaySupport::runtimeIdentity() const { return d->identity; }
bool VoltraPlaySupport::handheldRuntimePresent() const
{
    // Honest: this build cannot run a VoltraPlay shell, so the runtime is never
    // present, whatever the environment variables claim.
    return false;
}
QString VoltraPlaySupport::handheldStatus() const { return d->status; }
QString VoltraPlaySupport::runtimeName(Runtime runtime) { return profileFor(runtime).family; }

QVariantMap VoltraPlaySupport::negotiate(Runtime runtime) const
{
    const RuntimeProfile &profile = profileFor(runtime);

    QVariantMap result;
    result.insert(QStringLiteral("runtime"), int(runtime));
    result.insert(QStringLiteral("family"), profile.family);
    result.insert(QStringLiteral("present"), profile.present);
    result.insert(QStringLiteral("identity"),
                  runtime == d->runtime ? d->identity : runtimeName(runtime));

    QVariantMap capture;
    capture.insert(QStringLiteral("maxWidth"), profile.maxWidth);
    capture.insert(QStringLiteral("maxHeight"), profile.maxHeight);
    capture.insert(QStringLiteral("maxFrameRate"), profile.maxFrameRate);
    capture.insert(QStringLiteral("maxVideoBitrateKbps"), profile.maxVideoBitrateKbps);
    capture.insert(QStringLiteral("maxAudioBitrateKbps"), profile.maxAudioBitrateKbps);
    capture.insert(QStringLiteral("systemAudio"), profile.systemAudio);
    capture.insert(QStringLiteral("multiMonitor"), profile.multiMonitor);
    capture.insert(QStringLiteral("windowCapture"), profile.windowCapture);
    capture.insert(QStringLiteral("regionCapture"), profile.regionCapture);
    capture.insert(QStringLiteral("globalHotkeys"), profile.globalHotkeys);
    capture.insert(QStringLiteral("camera"), profile.camera);
    capture.insert(QStringLiteral("stylus"), profile.stylus);
    result.insert(QStringLiteral("capture"), capture);

    QVariantMap codecs;
    codecs.insert(QStringLiteral("encoder"), profile.encoder);
    codecs.insert(QStringLiteral("hardwareMft"), profile.hardwareMft);
    if (profile.hardwareMft) {
        codecs.insert(QStringLiteral("video"), stringList({ QStringLiteral("h264") }));
        codecs.insert(QStringLiteral("audio"), stringList({ QStringLiteral("aac-lc"),
                                                            QStringLiteral("mp3") }));
    } else {
        codecs.insert(QStringLiteral("video"), stringList({ QStringLiteral("h264") }));
        codecs.insert(
            QStringLiteral("audio"),
            stringList({ QStringLiteral("aac-lc") }));
    }
    result.insert(QStringLiteral("codecs"), codecs);

    QVariantMap memory;
    memory.insert(QStringLiteral("budgetMb"), profile.memoryBudgetMb);
    memory.insert(QStringLiteral("stagingMb"), profile.stagingBudgetMb);
    result.insert(QStringLiteral("memory"), memory);

    QVariantList disabled;
    if (!profile.windowCapture)
        disabled.append(QStringLiteral("Capture a specific window"));
    if (!profile.regionCapture)
        disabled.append(QStringLiteral("Capture a region"));
    if (!profile.multiMonitor)
        disabled.append(QStringLiteral("Choose a monitor"));
    if (!profile.globalHotkeys)
        disabled.append(QStringLiteral("Global shortcuts"));
    if (!profile.systemAudio)
        disabled.append(QStringLiteral("System audio"));
    if (!profile.camera)
        disabled.append(QStringLiteral("Camera overlay"));
    if (!profile.stylus)
        disabled.append(QStringLiteral("Pressure-sensitive strokes"));
    if (!profile.hardwareMft)
        disabled.append(QStringLiteral("Hardware-accelerated encoding"));
    result.insert(QStringLiteral("disabled"), disabled);

    result.insert(QStringLiteral("ceilingNotes"), ceilingNotes(runtime));
    return result;
}

QVariantMap VoltraPlaySupport::applyCeilings(QVariantMap videoSettings, Runtime runtime) const
{
    const RuntimeProfile &profile = profileFor(runtime);
    QVariantList clamps;

    auto clampValue = [&clamps](const QString &key, int requested, int ceiling) {
        if (requested > ceiling) {
            QVariantMap clamp;
            clamp.insert(QStringLiteral("field"), key);
            clamp.insert(QStringLiteral("requested"), requested);
            clamp.insert(QStringLiteral("applied"), ceiling);
            clamps.append(clamp);
            return ceiling;
        }
        return requested;
    };

    const int requestedWidth = videoSettings.value(QStringLiteral("width"), 1920).toInt();
    const int requestedHeight = videoSettings.value(QStringLiteral("height"), 1080).toInt();
    const int requestedFps = videoSettings.value(QStringLiteral("frameRate"), 60).toInt();
    const int requestedVideo = videoSettings.value(QStringLiteral("videoBitrateKbps"), 8000).toInt();
    const int requestedAudio = videoSettings.value(QStringLiteral("audioBitrateKbps"), 192).toInt();
    const bool requestedHardware =
        videoSettings.value(QStringLiteral("hardwareAcceleration"), true).toBool();

    videoSettings.insert(QStringLiteral("width"),
                         clampValue(QStringLiteral("width"), requestedWidth, profile.maxWidth));
    videoSettings.insert(QStringLiteral("height"),
                         clampValue(QStringLiteral("height"), requestedHeight, profile.maxHeight));
    videoSettings.insert(
        QStringLiteral("frameRate"),
        clampValue(QStringLiteral("frameRate"), requestedFps, profile.maxFrameRate));
    videoSettings.insert(QStringLiteral("videoBitrateKbps"),
                         clampValue(QStringLiteral("videoBitrateKbps"), requestedVideo,
                                    profile.maxVideoBitrateKbps));
    videoSettings.insert(QStringLiteral("audioBitrateKbps"),
                         clampValue(QStringLiteral("audioBitrateKbps"), requestedAudio,
                                    profile.maxAudioBitrateKbps));

    if (requestedHardware && !profile.hardwareMft) {
        videoSettings.insert(QStringLiteral("hardwareAcceleration"), false);
        QVariantMap clamp;
        clamp.insert(QStringLiteral("field"), QStringLiteral("hardwareAcceleration"));
        clamp.insert(QStringLiteral("requested"), true);
        clamp.insert(QStringLiteral("applied"), false);
        clamp.insert(QStringLiteral("reason"),
                    QStringLiteral("This runtime has no hardware H.264 transform."));
        clamps.append(clamp);
    }

    QVariantMap result;
    result.insert(QStringLiteral("settings"), videoSettings);
    result.insert(QStringLiteral("clamps"), clamps);
    result.insert(QStringLiteral("clamped"), !clamps.isEmpty());
    result.insert(QStringLiteral("family"), profile.family);
    return result;
}

QVariantList VoltraPlaySupport::captureCeilings() const
{
    const RuntimeProfile &profile = profileFor(d->runtime);
    QVariantList list;
    auto add = [&list](const QString &key, const QVariant &value, bool available,
                       const QString &reason) {
        QVariantMap map;
        map.insert(QStringLiteral("capability"), key);
        map.insert(QStringLiteral("available"), available);
        map.insert(QStringLiteral("ceiling"), value);
        map.insert(QStringLiteral("reason"), reason);
        list.append(map);
    };

    add(QStringLiteral("display"), QStringLiteral("%1x%2").arg(profile.maxWidth).arg(profile.maxHeight),
        true,
        d->runtime == VoltraPlaySupport::VoltraPlayHandheld
            ? QStringLiteral("One integrated 1280x800 panel.")
            : QStringLiteral("Every connected display, at its native resolution."));
    add(QStringLiteral("window"), QString(), profile.windowCapture,
        profile.windowCapture
            ? QStringLiteral("DXGI Desktop Duplication with a GDI PrintWindow fallback.")
            : QStringLiteral("The sandbox has no handle on other windows."));
    add(QStringLiteral("region"), QString(), profile.regionCapture,
        profile.regionCapture
            ? QStringLiteral("A crop of one display, chosen by largest overlap.")
            : QStringLiteral("Not exposed by the sandbox."));
    add(QStringLiteral("systemAudio"), QStringLiteral("%1 kbps").arg(profile.maxAudioBitrateKbps),
        profile.systemAudio,
        profile.systemAudio
            ? QStringLiteral("WASAPI loopback on the default render endpoint.")
            : QStringLiteral("No render endpoint is visible to the sandbox."));
    add(QStringLiteral("camera"), QStringLiteral("built-in rear"), profile.camera,
        profile.camera ? QStringLiteral("A real QMediaDevice, behind a permission prompt.")
                       : QStringLiteral("No camera device is reported."));
    add(QStringLiteral("globalHotkeys"), QString(), profile.globalHotkeys,
        profile.globalHotkeys
            ? QStringLiteral("RegisterHotKey, with conflicts reported.")
            : QStringLiteral("The shell owns the input pipeline. In-app bindings still work."));
    return list;
}

QVariantList VoltraPlaySupport::disabledFeatures() const
{
    return negotiate(d->runtime).value(QStringLiteral("disabled")).toList();
}

QVariantList VoltraPlaySupport::substitutions() const
{
    const RuntimeProfile &profile = profileFor(d->runtime);
    QVariantList list;
    auto add = [&list](const QString &from, const QString &to, const QString &reason) {
        QVariantMap map;
        map.insert(QStringLiteral("from"), from);
        map.insert(QStringLiteral("to"), to);
        map.insert(QStringLiteral("reason"), reason);
        list.append(map);
    };

    if (profile.stylus && d->runtime != VoltraMaxDesktop) {
        add(QStringLiteral("Click a tool in the toolbar"),
            QStringLiteral("Tap the tool, then drag on the canvas"),
            QStringLiteral("There is no mouse cursor on the handheld, so a pointer-driven "
                           "tool-picker interaction has to become a tap-then-draw gesture."));
        add(QStringLiteral("Hover to reveal the trim handles"),
            QStringLiteral("Second tap on a handle to arm it, then drag"),
            QStringLiteral("Touch has no hover state."));
    }
    if (!profile.hardwareMft) {
        add(QStringLiteral("Hardware-accelerated encode"),
            QStringLiteral("Software %1 encode").arg(profile.encoder),
            QStringLiteral("No DXVA transform is registered, so the software encoder is what "
                           "actually runs."));
    }
    if (!profile.multiMonitor) {
        add(QStringLiteral("Pick a monitor, then a region"),
            QStringLiteral("Capture the whole panel"),
            QStringLiteral("One display means region selection has nothing to select against."));
    }
    if (!profile.regionCapture) {
        add(QStringLiteral("Region capture"),
            QStringLiteral("Full-panel capture"),
            QStringLiteral("The sandbox cannot read a sub-region of the shell's surface."));
    }
    return list;
}

QVariantList VoltraPlaySupport::hotkeyCeiling() const
{
    const RuntimeProfile &profile = profileFor(d->runtime);
    QVariantList list;
    auto add = [&list](const QString &scope, const QString &key, bool available,
                       const QString &note) {
        QVariantMap map;
        map.insert(QStringLiteral("scope"), scope);
        map.insert(QStringLiteral("combination"), key);
        map.insert(QStringLiteral("available"), available);
        map.insert(QStringLiteral("note"), note);
        list.append(map);
    };

    const QStringList inApp = { QStringLiteral("Space"), QStringLiteral("F9"),
                                QStringLiteral("F10"), QStringLiteral("Esc") };
    for (const QString &key : inApp) {
        add(QStringLiteral("inApp"), key, true,
            QStringLiteral("Delivered to the focused VoltraClip window."));
    }

    if (profile.globalHotkeys) {
        const QStringList globalKeys = { QStringLiteral("Ctrl+Alt+R"), QStringLiteral("Ctrl+Alt+P"),
                                         QStringLiteral("Ctrl+Alt+M"), QStringLiteral("Ctrl+Alt+C"),
                                         QStringLiteral("Ctrl+Alt+S"), QStringLiteral("F1") };
        for (const QString &key : globalKeys) {
            add(QStringLiteral("global"), key, true,
                QStringLiteral("Registered with RegisterHotKey while VoltraClip is running."));
        }
    } else {
        // Rather than listing bindings that will never fire, the sheet shows one
        // entry per in-app binding and one line explaining the absence.
        QVariantMap absent;
        absent.insert(QStringLiteral("scope"), QStringLiteral("global"));
        absent.insert(QStringLiteral("combination"), QString());
        absent.insert(QStringLiteral("available"), false);
        absent.insert(QStringLiteral("note"),
                      QStringLiteral("No global hotkeys on %1. The shell owns the input pipeline "
                                     "and the sandbox receives input only for its own window, so "
                                     "RegisterHotKey is never delivered. Use the on-screen "
                                     "controls or the keyboard with VoltraClip focused."
                                     ).arg(profile.family));
        list.append(absent);
    }
    return list;
}

int VoltraPlaySupport::maxWidth() const { return profileFor(d->runtime).maxWidth; }
int VoltraPlaySupport::maxHeight() const { return profileFor(d->runtime).maxHeight; }
int VoltraPlaySupport::maxFrameRate() const { return profileFor(d->runtime).maxFrameRate; }
int VoltraPlaySupport::maxVideoBitrateKbps() const { return profileFor(d->runtime).maxVideoBitrateKbps; }
int VoltraPlaySupport::maxAudioBitrateKbps() const { return profileFor(d->runtime).maxAudioBitrateKbps; }
int VoltraPlaySupport::memoryBudgetMb() const { return profileFor(d->runtime).memoryBudgetMb; }
int VoltraPlaySupport::stagingBudgetMb() const { return profileFor(d->runtime).stagingBudgetMb; }

QVariantList VoltraPlaySupport::codecs() const
{
    return negotiate(d->runtime).value(QStringLiteral("codecs")).toMap().value(QStringLiteral("video"))
        .toList()
        + negotiate(d->runtime).value(QStringLiteral("codecs")).toMap().value(QStringLiteral("audio"))
              .toList();
}

bool VoltraPlaySupport::systemAudioAvailable() const { return profileFor(d->runtime).systemAudio; }
bool VoltraPlaySupport::multiMonitorAvailable() const { return profileFor(d->runtime).multiMonitor; }
bool VoltraPlaySupport::windowCaptureAvailable() const { return profileFor(d->runtime).windowCapture; }
bool VoltraPlaySupport::regionCaptureAvailable() const { return profileFor(d->runtime).regionCapture; }
bool VoltraPlaySupport::globalHotkeysAvailable() const { return profileFor(d->runtime).globalHotkeys; }
bool VoltraPlaySupport::cameraAvailable() const { return profileFor(d->runtime).camera; }
bool VoltraPlaySupport::stylusInputAvailable() const { return profileFor(d->runtime).stylus; }

QVariantList VoltraPlaySupport::explainCeilings(Runtime runtime) const { return ceilingNotes(runtime); }

// ----------------------------------------------------------------------------
// 2. VMX cartridge contract
// ----------------------------------------------------------------------------

QVariantList VoltraPlaySupport::permissionCatalog()
{
    return stringList({
        QStringLiteral("capture.display"),
        QStringLiteral("capture.window"),
        QStringLiteral("capture.region"),
        QStringLiteral("audio.microphone"),
        QStringLiteral("audio.systemLoopback"),
        QStringLiteral("camera.overlay"),
        QStringLiteral("input.globalHotkey"),
        QStringLiteral("input.stylusPressure"),
        QStringLiteral("storage.recordings"),
        QStringLiteral("network.xakview.upload"),
        QStringLiteral("network.youtube.upload"),
        QStringLiteral("sync.xakteir.account")
    });
}

QVariantList VoltraPlaySupport::captureModeCatalog()
{
    return stringList({
        QStringLiteral("display.primary"),
        QStringLiteral("display.secondary"),
        QStringLiteral("window.foreground"),
        QStringLiteral("window.region"),
        QStringLiteral("panel.builtin")
    });
}

QStringList VoltraPlaySupport::platformFamilies()
{
    return { QStringLiteral("voltramax"), QStringLiteral("voltraplays"),
             QStringLiteral("emulator") };
}

QString VoltraPlaySupport::cartridgeManifestVersion() const
{
    return QStringLiteral("3");
}

bool VoltraPlaySupport::cartridgeLoadingEnabled() const { return d->cartridgeEnabled; }

QString VoltraPlaySupport::cartridgeDisabledReason() const { return d->cartridgeDisabledReason; }

QVariantMap VoltraPlaySupport::buildCartridgeManifest(const QString &cartridgeId,
                                                      const QString &version) const
{
    const RuntimeProfile &profile = profileFor(VoltraPlaySupport::VoltraPlayHandheld);
    const QString id = cartridgeId.isEmpty()
                           ? QUuid::createUuid().toString(QUuid::WithoutBraces)
                           : cartridgeId;

    QVariantMap capture;
    capture.insert(QStringLiteral("modes"), captureModeCatalog());
    capture.insert(QStringLiteral("maxWidth"), profile.maxWidth);
    capture.insert(QStringLiteral("maxHeight"), profile.maxHeight);
    capture.insert(QStringLiteral("maxFrameRate"), profile.maxFrameRate);
    capture.insert(QStringLiteral("maxBitrateKbps"), profile.maxVideoBitrateKbps);
    capture.insert(QStringLiteral("systemAudio"), profile.systemAudio);
    capture.insert(QStringLiteral("multiMonitor"), profile.multiMonitor);
    capture.insert(QStringLiteral("regionCapture"), profile.regionCapture);
    capture.insert(QStringLiteral("windowCapture"), profile.windowCapture);
    capture.insert(QStringLiteral("globalHotkeys"), profile.globalHotkeys);

    QVariantMap codecs;
    codecs.insert(QStringLiteral("video"), stringList({ QStringLiteral("h264") }));
    codecs.insert(QStringLiteral("audio"), stringList({ QStringLiteral("aac-lc") }));
    codecs.insert(QStringLiteral("encoder"), profile.encoder);
    codecs.insert(QStringLiteral("hardwareMft"), profile.hardwareMft);

    QVariantMap memory;
    memory.insert(QStringLiteral("budgetMb"), profile.memoryBudgetMb);
    memory.insert(QStringLiteral("stagingMb"), profile.stagingBudgetMb);
    memory.insert(QStringLiteral("maxTrackers"), 12);

    QVariantMap sandbox;
    sandbox.insert(QStringLiteral("grants"), permissionCatalog());
    // Deliberate denials. A recorder that cannot write outside its own folder and
    // cannot read the user's documents is a much smaller blast radius.
    sandbox.insert(QStringLiteral("deny"),
                   stringList({ QStringLiteral("filesystem.home.docs"),
                                QStringLiteral("filesystem.home.desktop"),
                                QStringLiteral("clipboard.read"),
                                QStringLiteral("input.keylog"),
                                QStringLiteral("camera.frontFacing") }));
    sandbox.insert(QStringLiteral("network"),
                   stringList({ QStringLiteral("xakview"), QStringLiteral("youtube") }));
    sandbox.insert(QStringLiteral("filesystem"),
                   QStringLiteral("app-private:recordings,sync-spool,exports"));

    QVariantMap payload;
    payload.insert(QStringLiteral("entryPoint"), QStringLiteral("Apps/Voltraclip/Voltraclip.qml"));
    payload.insert(QStringLiteral("sha256"), QString());
    payload.insert(QStringLiteral("bytes"), 0);
    payload.insert(QStringLiteral("qml"), stringList({
        QStringLiteral("Apps/Voltraclip/Voltraclip.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraSourcePicker.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraCameraOverlay.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraTimelinePanel.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraPublishDialog.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraSettingsPanel.qml"),
        QStringLiteral("Apps/Voltraclip/VoltraShortcutSheet.qml")
    }));
    payload.insert(QStringLiteral("assets"), stringList({ QStringLiteral("Resources.qrc") }));

    QVariantMap platform;
    platform.insert(QStringLiteral("family"), profile.family);
    platform.insert(QStringLiteral("runtimeMin"), QStringLiteral("voltraplays-0.9.0"));
    platform.insert(QStringLiteral("arch"), QStringLiteral("aarch64"));

    QVariantMap manifest;
    manifest.insert(QStringLiteral("format"), QStringLiteral("VoltraMax.VMX.Cartridge"));
    manifest.insert(QStringLiteral("manifestVersion"), kCartridgeManifestVersion);
    manifest.insert(QStringLiteral("cartridgeId"), id);
    manifest.insert(QStringLiteral("product"), QStringLiteral("Voltraclip"));
    manifest.insert(QStringLiteral("version"), version.isEmpty() ? QStringLiteral("0.1.0")
                                                                 : version);
    manifest.insert(QStringLiteral("builtUtc"),
                    QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    manifest.insert(QStringLiteral("platform"), platform);
    manifest.insert(QStringLiteral("permissions"), permissionCatalog());
    manifest.insert(QStringLiteral("capture"), capture);
    manifest.insert(QStringLiteral("codecs"), codecs);
    manifest.insert(QStringLiteral("memory"), memory);
    manifest.insert(QStringLiteral("sandbox"), sandbox);
    manifest.insert(QStringLiteral("payload"), payload);
    manifest.insert(QStringLiteral("signature"),
                    QStringLiteral("unsigned:this manifest is a template, not a distributable "
                                   "cartridge"));
    return manifest;
}

QVariantList VoltraPlaySupport::validateCartridgeManifest(const QVariantMap &manifest) const
{
    QVariantList errors;

    auto fail = [&errors](const QString &field, const QString &message) {
        QVariantMap entry;
        entry.insert(QStringLiteral("field"), field);
        entry.insert(QStringLiteral("error"), message);
        errors.append(entry);
    };

    if (manifest.isEmpty()) {
        fail(QStringLiteral("<root>"), QStringLiteral("The manifest is empty."));
        return errors;
    }

    // ---- identity ---------------------------------------------------------
    if (manifest.value(QStringLiteral("format")).toString()
        != QStringLiteral("VoltraMax.VMX.Cartridge")) {
        fail(QStringLiteral("format"),
             QStringLiteral("Expected format \"VoltraMax.VMX.Cartridge\" but found \"%1\".")
                 .arg(manifest.value(QStringLiteral("format")).toString()));
    }

    const int manifestVersion = manifest.value(QStringLiteral("manifestVersion")).toInt();
    if (manifestVersion != kCartridgeManifestVersion) {
        fail(QStringLiteral("manifestVersion"),
             QStringLiteral("This build reads manifest version %1. The manifest declares %2, so "
                            "VoltraClip cannot know whether its field meanings match.")
                 .arg(kCartridgeManifestVersion)
                 .arg(manifestVersion));
    }

    const QString cartridgeId = manifest.value(QStringLiteral("cartridgeId")).toString();
    if (cartridgeId.length() < 32 || cartridgeId.length() > 64) {
        fail(QStringLiteral("cartridgeId"),
             QStringLiteral("A cartridge id is 32 to 64 hex characters. This one is %1 characters.")
                 .arg(cartridgeId.length()));
    } else {
        for (const QChar &character : cartridgeId) {
            if (!character.isDigit() && (character < QLatin1Char('a') || character > QLatin1Char('f'))) {
                fail(QStringLiteral("cartridgeId"),
                     QStringLiteral("A cartridge id is lowercase hex. This one contains \"%1\".")
                         .arg(character));
                break;
            }
        }
    }

    if (manifest.value(QStringLiteral("product")).toString() != QStringLiteral("Voltraclip")) {
        fail(QStringLiteral("product"),
             QStringLiteral("This build is Voltraclip. The manifest declares product \"%1\".")
                 .arg(manifest.value(QStringLiteral("product")).toString()));
    }

    const QString version = manifest.value(QStringLiteral("version")).toString();
    const QStringList versionParts = version.split(QLatin1Char('.'));
    if (versionParts.size() != 3) {
        fail(QStringLiteral("version"),
             QStringLiteral("A version is three dot-separated numbers. This one is \"%1\".")
                 .arg(version));
    } else {
        for (const QString &part : versionParts) {
            bool numeric = false;
            part.toInt(&numeric);
            if (!numeric) {
                fail(QStringLiteral("version"),
                     QStringLiteral("\"%1\" has a non-numeric component in \"%2\".").arg(part,
                                                                                      version));
                break;
            }
        }
    }

    // ---- platform ---------------------------------------------------------
    const QVariantMap platform = manifest.value(QStringLiteral("platform")).toMap();
    if (platform.isEmpty()) {
        fail(QStringLiteral("platform"), QStringLiteral("The manifest has no platform block."));
    } else {
        const QString family = platform.value(QStringLiteral("family")).toString();
        if (!platformFamilies().contains(family)) {
            fail(QStringLiteral("platform.family"),
                 QStringLiteral("\"%1\" is not one of voltramax, voltraplays, emulator.")
                     .arg(family));
        } else {
            // The ceilings a cartridge claims must fit the platform it targets.
            // This is the check that would catch a handheld cartridge asking for
            // 4K60 with DXVA.
            const Runtime target = family == QStringLiteral("voltramax")
                                       ? VoltraMaxDesktop
                                       : (family == QStringLiteral("voltraplays")
                                              ? VoltraPlayHandheld
                                              : VoltraEmulator);
            const RuntimeProfile &profile = profileFor(target);
            const QVariantMap capture = manifest.value(QStringLiteral("capture")).toMap();

            const int claimedWidth = capture.value(QStringLiteral("maxWidth"), 0).toInt();
            const int claimedHeight = capture.value(QStringLiteral("maxHeight"), 0).toInt();
            const int claimedFps = capture.value(QStringLiteral("maxFrameRate"), 0).toInt();
            const int claimedBitrate = capture.value(QStringLiteral("maxBitrateKbps"), 0).toInt();

            if (claimedWidth > profile.maxWidth) {
                fail(QStringLiteral("capture.maxWidth"),
                     QStringLiteral("The cartridge asks for %1 px wide, but %2's ceiling is %3 px. "
                                    "A cartridge cannot raise a platform ceiling; it can only "
                                    "request less.")
                         .arg(claimedWidth)
                         .arg(profile.family)
                         .arg(profile.maxWidth));
            }
            if (claimedHeight > profile.maxHeight) {
                fail(QStringLiteral("capture.maxHeight"),
                     QStringLiteral("The cartridge asks for %1 px tall, but %2's ceiling is %3 px.")
                         .arg(claimedHeight)
                         .arg(profile.family)
                         .arg(profile.maxHeight));
            }
            if (claimedFps > profile.maxFrameRate) {
                fail(QStringLiteral("capture.maxFrameRate"),
                     QStringLiteral("The cartridge asks for %1 fps, but %2 caps at %3 fps.")
                         .arg(claimedFps)
                         .arg(profile.family)
                         .arg(profile.maxFrameRate));
            }
            if (claimedBitrate > profile.maxVideoBitrateKbps) {
                fail(QStringLiteral("capture.maxBitrateKbps"),
                     QStringLiteral("The cartridge asks for %1 kbps of video, but %2 caps at %3 kbps.")
                         .arg(claimedBitrate)
                         .arg(profile.family)
                         .arg(profile.maxVideoBitrateKbps));
            }

            // Feature claims must not exceed platform support either.
            const bool claimsHotkeys = capture.value(QStringLiteral("globalHotkeys"), false).toBool();
            if (claimsHotkeys && !profile.globalHotkeys) {
                fail(QStringLiteral("capture.globalHotkeys"),
                     QStringLiteral("The cartridge asks for global hotkeys, but %2 delivers input "
                                    "only to the focused window. Remove the permission or the "
                                    "cartridge will never work.")
                         .arg(profile.family));
            }
            const bool claimsWindows = capture.value(QStringLiteral("windowCapture"), false).toBool();
            if (claimsWindows && !profile.windowCapture) {
                fail(QStringLiteral("capture.windowCapture"),
                     QStringLiteral("The cartridge asks to capture windows, but %2 exposes no window "
                                    "handles to the sandbox.")
                         .arg(profile.family));
            }
            const bool claimsMultiMonitor = capture.value(QStringLiteral("multiMonitor"), false).toBool();
            if (claimsMultiMonitor && !profile.multiMonitor) {
                fail(QStringLiteral("capture.multiMonitor"),
                     QStringLiteral("The cartridge asks for multiple monitors, but %2 has one "
                                    "integrated panel.")
                         .arg(profile.family));
            }

            const QVariantMap codecs = manifest.value(QStringLiteral("codecs")).toMap();
            const bool claimsHardware = codecs.value(QStringLiteral("hardwareMft"), false).toBool();
            if (claimsHardware && !profile.hardwareMft) {
                fail(QStringLiteral("codecs.hardwareMft"),
                     QStringLiteral("The cartridge asks for a hardware H.264 transform, but %2 has "
                                    "no DXVA. The encoder would be software openh264.")
                         .arg(profile.family));
            }
            const QString encoder = codecs.value(QStringLiteral("encoder")).toString();
            if (encoder.isEmpty()) {
                fail(QStringLiteral("codecs.encoder"),
                     QStringLiteral("The codec block must name the encoder it expects."));
            } else if (encoder != profile.encoder) {
                fail(QStringLiteral("codecs.encoder"),
                     QStringLiteral("The cartridge expects the \"%1\" encoder, but %2 provides "
                                    "\"%3\".")
                         .arg(encoder)
                         .arg(profile.family)
                         .arg(profile.encoder));
            }
        }
    }

    // ---- permissions ------------------------------------------------------
    const QVariantList permissions = manifest.value(QStringLiteral("permissions")).toList();
    if (permissions.isEmpty()) {
        fail(QStringLiteral("permissions"),
             QStringLiteral("A cartridge must declare at least one permission."));
    } else {
        const QVariantList catalog = permissionCatalog();
        for (const QVariant &entry : permissions) {
            const QString name = entry.toString();
            if (!catalog.contains(name))
                fail(QStringLiteral("permissions"), QStringLiteral("\"%1\" is not a permission "
                                                                  "VoltraClip knows about.")
                                       .arg(name));
        }
        // Permissions and capabilities must agree, or the sandbox will grant
        // something the platform cannot deliver.
        if (permissions.contains(QStringLiteral("input.globalHotkey"))
            && !manifest.value(QStringLiteral("capture")).toMap()
                    .value(QStringLiteral("globalHotkeys"), false).toBool()) {
            fail(QStringLiteral("permissions"),
                 QStringLiteral("The permission \"input.globalHotkey\" is granted but the capture "
                                "block says global hotkeys are off. Those contradict each other."));
        }
        if (permissions.contains(QStringLiteral("capture.window"))
            && !manifest.value(QStringLiteral("capture")).toMap()
                    .value(QStringLiteral("windowCapture"), false).toBool()) {
            fail(QStringLiteral("permissions"),
                 QStringLiteral("The permission \"capture.window\" is granted but window capture "
                                "is off."));
        }
    }

    // ---- capture modes ----------------------------------------------------
    const QVariantList modes =
        manifest.value(QStringLiteral("capture")).toMap().value(QStringLiteral("modes")).toList();
    if (modes.isEmpty()) {
        fail(QStringLiteral("capture.modes"),
             QStringLiteral("At least one capture mode has to be declared, or the cartridge "
                            "cannot record anything."));
    } else {
        const QVariantList modeCatalog = captureModeCatalog();
        for (const QVariant &entry : modes) {
            const QString mode = entry.toString();
            if (!modeCatalog.contains(mode)) {
                fail(QStringLiteral("capture.modes"),
                     QStringLiteral("\"%1\" is not a capture mode VoltraClip implements.").arg(mode));
                continue;
            }
            const Runtime target = platform.value(QStringLiteral("family")).toString()
                                       == QStringLiteral("voltraplays")
                                   ? VoltraPlayHandheld
                                   : VoltraMaxDesktop;
            const RuntimeProfile &profile = profileFor(target);
            if (mode == QStringLiteral("window.foreground") && !profile.windowCapture)
                fail(QStringLiteral("capture.modes"),
                     QStringLiteral("Mode \"%1\" needs window capture, which %2 does not offer.")
                         .arg(mode, profile.family));
            if (mode == QStringLiteral("window.region") && !profile.regionCapture)
                fail(QStringLiteral("capture.modes"),
                     QStringLiteral("Mode \"%1\" needs region capture, which %2 does not offer.")
                         .arg(mode, profile.family));
            if (mode == QStringLiteral("display.secondary") && !profile.multiMonitor)
                fail(QStringLiteral("capture.modes"),
                     QStringLiteral("Mode \"%1\" needs a second display, which %2 does not have.")
                         .arg(mode, profile.family));
            if (mode == QStringLiteral("panel.builtin") && target != VoltraPlayHandheld)
                fail(QStringLiteral("capture.modes"),
                     QStringLiteral("Mode \"panel.builtin\" is a handheld-only mode and this "
                                    "cartridge targets \"%1\".")
                         .arg(platform.value(QStringLiteral("family")).toString()));
        }
    }

    // ---- memory budget ----------------------------------------------------
    const QVariantMap memory = manifest.value(QStringLiteral("memory")).toMap();
    if (memory.isEmpty()) {
        fail(QStringLiteral("memory"), QStringLiteral("The manifest has no memory block."));
    } else {
        const Runtime target = platform.value(QStringLiteral("family")).toString()
                                   == QStringLiteral("voltraplays")
                                   ? VoltraPlayHandheld
                                   : VoltraMaxDesktop;
        const RuntimeProfile &profile = profileFor(target);
        const int budget = memory.value(QStringLiteral("budgetMb"), 0).toInt();
        const int staging = memory.value(QStringLiteral("stagingMb"), 0).toInt();
        if (budget <= 0) {
            fail(QStringLiteral("memory.budgetMb"),
                 QStringLiteral("A memory budget of %1 MB is not usable.").arg(budget));
        } else if (budget > profile.memoryBudgetMb) {
            fail(QStringLiteral("memory.budgetMb"),
                 QStringLiteral("The cartridge asks for %1 MB but %2 only grants %3 MB.")
                     .arg(budget)
                     .arg(profile.family)
                     .arg(profile.memoryBudgetMb));
        }
        if (staging < 0) {
            fail(QStringLiteral("memory.stagingMb"),
                 QStringLiteral("A staging budget cannot be negative."));
        } else if (staging > budget) {
            fail(QStringLiteral("memory.stagingMb"),
                 QStringLiteral("A %1 MB staging buffer cannot fit inside a %2 MB budget.")
                     .arg(staging)
                     .arg(budget));
        }
        const int trackers = memory.value(QStringLiteral("maxTrackers"), 0).toInt();
        if (trackers < 0 || trackers > 64) {
            fail(QStringLiteral("memory.maxTrackers"),
                 QStringLiteral("maxTrackers must be between 0 and 64; %1 was asked for.")
                     .arg(trackers));
        }
    }

    // ---- sandbox ----------------------------------------------------------
    const QVariantMap sandbox = manifest.value(QStringLiteral("sandbox")).toMap();
    if (sandbox.isEmpty()) {
        fail(QStringLiteral("sandbox"),
             QStringLiteral("The manifest has no sandbox block. A cartridge without a sandbox is "
                            "not loadable."));
    } else {
        const QVariantList grants = sandbox.value(QStringLiteral("grants")).toList();
        const QVariantList permissionList = permissions;
        for (const QVariant &grant : grants) {
            if (!permissionList.contains(grant))
                fail(QStringLiteral("sandbox.grants"),
                     QStringLiteral("The sandbox grants \"%1\" but the permissions block does not "
                                    "declare it. Grant and declaration have to match.")
                         .arg(grant.toString()));
        }
        const QString filesystem = sandbox.value(QStringLiteral("filesystem")).toString();
        if (filesystem.isEmpty()) {
            fail(QStringLiteral("sandbox.filesystem"),
                 QStringLiteral("The sandbox must say which folders the cartridge may touch. An "
                                "empty string means everything, which is not acceptable."));
        } else if (!filesystem.startsWith(QLatin1String("app-private:"))) {
            fail(QStringLiteral("sandbox.filesystem"),
                 QStringLiteral("VoltraClip only accepts app-private filesystem scopes. \"%1\" "
                                "reaches outside the sandbox.")
                     .arg(filesystem));
        }
        // The deny list is the interesting one. These are the grants a screen
        // recorder must never have, whatever else it asks for.
        const QVariantList denies = sandbox.value(QStringLiteral("deny")).toList();
        for (const QString &required : { QStringLiteral("input.keylog"),
                                         QStringLiteral("clipboard.read") }) {
            if (!denies.contains(required))
                fail(QStringLiteral("sandbox.deny"),
                     QStringLiteral("A screen recorder must deny \"%1\". It is absent from the "
                                    "deny list.")
                         .arg(required));
        }
    }

    // ---- payload ----------------------------------------------------------
    const QVariantMap payload = manifest.value(QStringLiteral("payload")).toMap();
    if (payload.isEmpty()) {
        fail(QStringLiteral("payload"), QStringLiteral("The manifest has no payload block."));
    } else {
        const QString entryPoint = payload.value(QStringLiteral("entryPoint")).toString();
        if (entryPoint.isEmpty()) {
            fail(QStringLiteral("payload.entryPoint"),
                 QStringLiteral("The cartridge has no entry point."));
        } else if (!entryPoint.endsWith(QLatin1String(".qml"))) {
            fail(QStringLiteral("payload.entryPoint"),
                 QStringLiteral("The entry point \"%1\" is not a QML file. VoltraCartridge loads "
                                "a QML file as the cartridge's window.")
                     .arg(entryPoint));
        } else if (!entryPoint.contains(QLatin1String("/Voltraclip/"))) {
            fail(QStringLiteral("payload.entryPoint"),
                 QStringLiteral("The entry point \"%1\" is outside Apps/Voltraclip/. A cartridge "
                                "may not load a window from another app's directory.")
                     .arg(entryPoint));
        }
        const qint64 bytes = payload.value(QStringLiteral("bytes"), 0).toLongLong();
        const Runtime target = platform.value(QStringLiteral("family")).toString()
                                   == QStringLiteral("voltraplays")
                                   ? VoltraPlayHandheld
                                   : VoltraMaxDesktop;
        const RuntimeProfile &profile = profileFor(target);
        const qint64 budgetBytes = profile.memoryBudgetMb * 1024LL * 1024LL;
        if (bytes <= 0) {
            fail(QStringLiteral("payload.bytes"),
                 QStringLiteral("The payload declares %1 bytes, which is not a real file size.")
                     .arg(bytes));
        } else if (bytes > budgetBytes) {
            fail(QStringLiteral("payload.bytes"),
                 QStringLiteral("The payload is %1 MB, larger than %2's %3 MB memory budget. It "
                                "would be paged in from storage on every launch, which is not what "
                                "the budget is for.")
                     .arg(bytes / (1024 * 1024))
                     .arg(profile.family)
                     .arg(profile.memoryBudgetMb));
        }
        const QVariantList qmlFiles = payload.value(QStringLiteral("qml")).toList();
        if (qmlFiles.isEmpty()) {
            fail(QStringLiteral("payload.qml"),
                 QStringLiteral("The payload lists no QML files, so the cartridge has no UI."));
        }
        for (const QVariant &entry : qmlFiles) {
            if (!entry.toString().startsWith(QLatin1String("Apps/Voltraclip/"))) {
                fail(QStringLiteral("payload.qml"),
                     QStringLiteral("\"%1\" is outside Apps/Voltraclip/. A cartridge may not "
                                    "pull in another app's files.")
                         .arg(entry.toString()));
            }
        }
    }

    // ---- signature --------------------------------------------------------
    const QVariantMap signature = manifest.value(QStringLiteral("signature")).toMap();
    const QString signatureValue = manifest.value(QStringLiteral("signature")).toString();
    if (signatureValue.startsWith(QLatin1String("unsigned:"))) {
        if (signatureValue.contains(QLatin1String("template"))) {
            // This is the manifest this build generates as a template, which is
            // fine to validate and refuse to install.
            fail(QStringLiteral("signature"),
                 QStringLiteral("This is an unsigned template. It is a valid manifest to read and "
                                "an invalid cartridge to install; sign it before shipping."));
        } else {
            fail(QStringLiteral("signature"),
                 QStringLiteral("A cartridge must carry a signature. An unsigned cartridge is "
                                "refused, not trusted."));
        }
    } else if (signature.isEmpty() && signatureValue.isEmpty()) {
        fail(QStringLiteral("signature"), QStringLiteral("There is no signature block."));
    } else {
        const QString algorithm = signature.value(QStringLiteral("algorithm")).toString();
        if (algorithm.isEmpty()) {
            fail(QStringLiteral("signature.algorithm"),
                 QStringLiteral("The signature does not name an algorithm."));
        } else if (algorithm != QStringLiteral("ed25519")
                   && algorithm != QStringLiteral("ecdsa-p256-sha256")) {
            fail(QStringLiteral("signature.algorithm"),
                 QStringLiteral("\"%1\" is not a signature algorithm the loader accepts. Use "
                                "ed25519 or ecdsa-p256-sha256.")
                     .arg(algorithm));
        }
        const QString value = signature.value(QStringLiteral("value")).toString();
        if (value.isEmpty() || value.length() < 32) {
            fail(QStringLiteral("signature.value"),
                 QStringLiteral("The signature is %1 characters long. That is too short to be a "
                                "%2 signature.")
                     .arg(value.length())
                     .arg(algorithm));
        }
        const QString keyId = signature.value(QStringLiteral("keyId")).toString();
        if (keyId.isEmpty())
            fail(QStringLiteral("signature.keyId"),
                 QStringLiteral("The signature does not name a key, so there is nothing to verify "
                                "it against."));
    }

    return errors;
}

bool VoltraPlaySupport::isManifestAcceptable(const QVariantMap &manifest) const
{
    return validateCartridgeManifest(manifest).isEmpty();
}

bool VoltraPlaySupport::loadCartridge(const QString &path)
{
    d->validationErrors.clear();
    d->cartridgePath = path;
    d->cartridgeLoaded = false;
    d->cartridgeManifest.clear();
    emit cartridgeChanged();

    if (!d->cartridgeEnabled) {
        d->validationErrors.append(QStringLiteral(
            "Cartridge loading is disabled on this runtime: %1").arg(d->cartridgeDisabledReason));
        emit cartridgeChanged();
        emit errorOccurred(d->validationErrors.first().toString());
        return false;
    }

    const QFileInfo info(path);
    if (!info.exists() || !info.isFile()) {
        d->validationErrors.append(QStringLiteral("%1 is not a file.").arg(path));
        emit cartridgeChanged();
        emit errorOccurred(d->validationErrors.first().toString());
        return false;
    }

    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        d->validationErrors.append(QStringLiteral("Could not open %1: %2")
                                       .arg(path, file.errorString()));
        emit cartridgeChanged();
        emit errorOccurred(d->validationErrors.first().toString());
        return false;
    }
    const QByteArray raw = file.readAll();
    file.close();

    QJsonParseError parseError {};
    const QJsonDocument document = QJsonDocument::fromJson(raw, &parseError);
    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        d->validationErrors.append(QStringLiteral("%1 is not a JSON object: %2 at byte %3.")
                                       .arg(path, parseError.errorString())
                                       .arg(parseError.offset));
        emit cartridgeChanged();
        emit errorOccurred(d->validationErrors.first().toString());
        return false;
    }

    d->cartridgeManifest = document.object().toVariantMap();
    d->validationErrors = validateCartridgeManifest(d->cartridgeManifest);

    // The payload digest is checked against the real bytes of the cartridge file,
    // not against whatever the manifest claims its own hash is.
    const QString declaredDigest =
        d->cartridgeManifest.value(QStringLiteral("payload")).toMap()
            .value(QStringLiteral("sha256")).toString();
    if (!declaredDigest.isEmpty()) {
        bool ok = false;
        const QString actual = sha256OfFile(path, &ok);
        if (ok && actual != declaredDigest.toLower()) {
            QVariantMap entry;
            entry.insert(QStringLiteral("field"), QStringLiteral("payload.sha256"));
            entry.insert(QStringLiteral("error"),
                         QStringLiteral("The cartridge's SHA-256 does not match its own bytes. "
                                        "Expected %1, computed %2. The file has been modified or "
                                        "corrupted.")
                             .arg(declaredDigest, actual));
            d->validationErrors.append(entry);
        }
    }

    if (!d->validationErrors.isEmpty()) {
        QString first = d->validationErrors.first().toMap().value(QStringLiteral("error")).toString();
        emit cartridgeChanged();
        emit errorOccurred(QStringLiteral("%1 is not loadable: %2")
                               .arg(info.fileName(), first));
        return false;
    }

    d->cartridgeLoaded = true;
    // Re-negotiate from the cartridge's declared platform, so a handheld
    // cartridge actually changes the ceilings this build applies.
    const QString family =
        d->cartridgeManifest.value(QStringLiteral("platform")).toMap()
            .value(QStringLiteral("family")).toString();
    if (family == QStringLiteral("voltraplays"))
        d->runtime = VoltraPlayHandheld;
    else if (family == QStringLiteral("emulator"))
        d->runtime = VoltraEmulator;
    else if (family == QStringLiteral("voltramax"))
        d->runtime = VoltraMaxDesktop;

    emit cartridgeChanged();
    emit negotiationChanged();
    emit statusMessage(QStringLiteral("Loaded cartridge %1 %2 for %3.")
                           .arg(d->cartridgeManifest.value(QStringLiteral("product")).toString(),
                                d->cartridgeManifest.value(QStringLiteral("version")).toString(),
                                family));
    return true;
}

bool VoltraPlaySupport::unloadCartridge()
{
    if (!d->cartridgeLoaded && d->cartridgePath.isEmpty())
        return false;
    d->cartridgeLoaded = false;
    d->cartridgePath.clear();
    d->cartridgeManifest.clear();
    d->validationErrors.clear();
    emit cartridgeChanged();
    detectRuntime();
    emit statusMessage(QStringLiteral("Cartridge unloaded."));
    return true;
}

QString VoltraPlaySupport::cartridgePath() const { return d->cartridgePath; }
bool VoltraPlaySupport::cartridgeLoaded() const { return d->cartridgeLoaded; }
QVariantMap VoltraPlaySupport::cartridgeManifest() const { return d->cartridgeManifest; }
QVariantList VoltraPlaySupport::cartridgeValidationErrors() const { return d->validationErrors; }

// ----------------------------------------------------------------------------
// 3. Xakteir sync
// ----------------------------------------------------------------------------

bool VoltraPlaySupport::syncAvailable() const
{
    // Sync is available on every runtime in the sense that the spool, the digest
    // and the receive path all work. What differs is the direction: a handheld
    // pushes, VoltraMax receives.
    return true;
}

QString VoltraPlaySupport::syncStatus() const
{
    if (d->spool.isEmpty()) {
        return QStringLiteral(
            "No recordings are waiting to sync. When one is queued, its SHA-256 and byte count are "
            "written next to it and the Xakteir daemon transfers it over the signed-in account.");
    }
    int pending = 0;
    int failed = 0;
    for (const QVariant &entry : d->spool) {
        const QString state = entry.toMap().value(QStringLiteral("state")).toString();
        if (state == QStringLiteral("failed"))
            ++failed;
        else
            ++pending;
    }
    return QStringLiteral("%1 recording(s) waiting for the Xakteir account, %2 failed.")
        .arg(pending)
        .arg(failed);
}

QVariantList VoltraPlaySupport::pendingSyncItems() const { return d->spool; }

bool VoltraPlaySupport::enqueueSync(const QString &recordingPath, const QVariantMap &metadata)
{
    const QFileInfo info(recordingPath);
    if (!info.exists() || info.size() == 0) {
        emit errorOccurred(QStringLiteral("%1 is missing or empty, so there is nothing to sync.")
                               .arg(recordingPath));
        return false;
    }
    if (!QDir().mkpath(d->spoolFolder)) {
        emit errorOccurred(QStringLiteral("Could not create the sync spool at %1.")
                               .arg(d->spoolFolder));
        return false;
    }

    bool hashed = false;
    const QString digest = sha256OfFile(recordingPath, &hashed);
    if (!hashed) {
        emit errorOccurred(QStringLiteral("Could not read %1 to compute its digest, so it will "
                                          "not be queued: an unverifiable file has no business in "
                                          "the sync channel.").arg(recordingPath));
        return false;
    }

    const QString spoolId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    const QString spoolPath = QDir(d->spoolFolder).filePath(spoolId + QStringLiteral(".vcsync"));

    QVariantMap entry = metadata;
    entry.insert(QStringLiteral("spoolId"), spoolId);
    entry.insert(QStringLiteral("recordingPath"), info.absoluteFilePath());
    entry.insert(QStringLiteral("fileName"), info.fileName());
    entry.insert(QStringLiteral("sizeBytes"), static_cast<qlonglong>(info.size()));
    entry.insert(QStringLiteral("sha256"), digest);
    entry.insert(QStringLiteral("queuedUtc"),
                 QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    entry.insert(QStringLiteral("state"), QStringLiteral("pending"));
    entry.insert(QStringLiteral("direction"), QStringLiteral("handheldToVoltraMax"));

    QFile file(spoolPath);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        emit errorOccurred(QStringLiteral("Could not write the sync manifest %1: %2")
                               .arg(spoolPath, file.errorString()));
        return false;
    }
    file.write(QJsonDocument(QJsonObject::fromVariantMap(entry)).toJson(QJsonDocument::Indented));
    file.close();

    // A sidecar marker so a scanner can find the payload without parsing JSON.
    QFile marker(spoolPath + QStringLiteral(".ref"));
    if (marker.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        marker.write(info.absoluteFilePath().toUtf8());
        marker.close();
    }

    d->rebuildSpool();
    emit syncChanged();
    emit syncEnqueued(spoolId, info.absoluteFilePath());
    emit statusMessage(QStringLiteral("Queued %1 (%2 MB, sha256 %3...) for the Xakteir account.")
                           .arg(info.fileName())
                           .arg(info.size() / (1024 * 1024))
                           .arg(digest.left(12)));
    return true;
}

QVariantMap VoltraPlaySupport::receiveSyncedRecording(const QString &stagedPath,
                                                      const QVariantMap &manifest)
{
    QVariantMap result;
    const QFileInfo staged(stagedPath);

    result.insert(QStringLiteral("stagedPath"), staged.absoluteFilePath());
    result.insert(QStringLiteral("exists"), staged.exists() && staged.isFile());

    if (!staged.exists() || !staged.isFile()) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("reason"),
                      QStringLiteral("The Xakteir daemon reported %1 but there is no file there.")
                          .arg(stagedPath));
        emit syncReceived(stagedPath, false);
        return result;
    }

    // Verify the digest the manifest claims. This is the whole point of the
    // contract: a truncated transfer is caught here rather than imported.
    const QString claimed = manifest.value(QStringLiteral("sha256")).toString().toLower();
    if (claimed.isEmpty()) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("reason"),
                      QStringLiteral("The sync manifest carries no SHA-256, so VoltraClip cannot "
                                     "verify the transfer and will not import it."));
        emit syncReceived(stagedPath, false);
        return result;
    }

    bool hashed = false;
    const QString actual = sha256OfFile(staged.absoluteFilePath(), &hashed);
    if (!hashed) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("reason"), QStringLiteral("Could not read the staged file to "
                                                               "verify its digest."));
        emit syncReceived(stagedPath, false);
        return result;
    }

    result.insert(QStringLiteral("claimedSha256"), claimed);
    result.insert(QStringLiteral("actualSha256"), actual);

    if (actual != claimed) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("reason"),
                      QStringLiteral("The transferred file does not match its digest. The manifest "
                                     "says %1 and the bytes hash to %2. The transfer was truncated "
                                     "or corrupted; ask the handheld to resend it.")
                          .arg(claimed, actual));
        emit syncReceived(stagedPath, false);
        emit errorOccurred(result.value(QStringLiteral("reason")).toString());
        return result;
    }

    const qint64 claimedBytes =
        static_cast<qint64>(manifest.value(QStringLiteral("sizeBytes"), 0).toDouble());
    if (claimedBytes > 0 && claimedBytes != staged.size()) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("reason"),
                      QStringLiteral("The file is %1 bytes but the manifest says %2. Even though "
                                     "the digest matched, the sizes disagree, so it is not "
                                     "imported.")
                          .arg(staged.size())
                          .arg(claimedBytes));
        emit syncReceived(stagedPath, false);
        return result;
    }

    QVariantMap info = manifest;
    info.insert(QStringLiteral("path"), staged.absoluteFilePath());
    info.insert(QStringLiteral("fileName"), staged.fileName());
    info.insert(QStringLiteral("sizeBytes"), static_cast<qlonglong>(staged.size()));
    info.insert(QStringLiteral("receivedUtc"),
                QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    info.insert(QStringLiteral("verified"), true);
    info.insert(QStringLiteral("ok"), true);
    info.insert(QStringLiteral("reason"),
                QStringLiteral("Verified against its digest and imported from the Xakteir account."));

    result = info;
    d->rebuildSpool();
    emit syncChanged();
    emit syncReceived(staged.absoluteFilePath(), true);
    emit statusMessage(QStringLiteral("Imported %1 from the handheld, digest verified.")
                           .arg(staged.fileName()));
    return result;
}

bool VoltraPlaySupport::completeSync(const QString &spoolId)
{
    const QString path =
        QDir(d->spoolFolder).filePath(spoolId + QStringLiteral(".vcsync"));
    if (!QFile::exists(path)) {
        emit errorOccurred(QStringLiteral("No sync entry called %1.").arg(spoolId));
        return false;
    }
    QFile::remove(path);
    QFile::remove(path + QStringLiteral(".ref"));
    d->rebuildSpool();
    emit syncChanged();
    emit statusMessage(QStringLiteral("Sync entry %1 closed.").arg(spoolId));
    return true;
}

bool VoltraPlaySupport::failSync(const QString &spoolId, const QString &reason)
{
    const QString path =
        QDir(d->spoolFolder).filePath(spoolId + QStringLiteral(".vcsync"));
    if (!QFile::exists(path))
        return false;

    QFile file(path);
    if (!file.open(QIODevice::ReadOnly))
        return false;
    const QJsonParseError error {};
    const QJsonDocument document = QJsonDocument::fromJson(file.readAll(), &error);
    file.close();
    if (error.error != QJsonParseError::NoError || !document.isObject())
        return false;

    QVariantMap entry = document.object().toVariantMap();
    entry.insert(QStringLiteral("state"), QStringLiteral("failed"));
    entry.insert(QStringLiteral("failure"), reason);
    entry.insert(QStringLiteral("failedUtc"),
                 QDateTime::currentDateTimeUtc().toString(Qt::ISODate));

    file.open(QIODevice::WriteOnly | QIODevice::Truncate);
    file.write(QJsonDocument(QJsonObject::fromVariantMap(entry)).toJson(QJsonDocument::Indented));
    file.close();

    d->rebuildSpool();
    emit syncChanged();
    emit errorOccurred(QStringLiteral("Sync entry %1 failed: %2").arg(spoolId, reason));
    return true;
}

QVariantMap VoltraPlaySupport::syncStatusReport() const
{
    QVariantMap report;
    report.insert(QStringLiteral("available"), syncAvailable());
    report.insert(QStringLiteral("spoolFolder"), d->spoolFolder);
    report.insert(QStringLiteral("pendingCount"), d->spool.size());
    report.insert(QStringLiteral("items"), d->spool);
    report.insert(QStringLiteral("account"), xakteirAccountHint());
    report.insert(QStringLiteral("path"),
                  QStringLiteral("handheld recording -> signed manifest with SHA-256 -> Xakteir "
                                 "daemon over the signed-in account -> VoltraMax verify -> "
                                 "library -> Xakview upload"));
    return report;
}

QString VoltraPlaySupport::xakteirAccountHint() const
{
    // The account identity belongs to the Xakteir daemon, not to VoltraClip.
    // Reading it here would mean reading another app's credential store, so
    // VoltraClip asks the daemon instead of guessing.
    return QStringLiteral(
        "The Xakteir daemon owns the account credentials. VoltraClip never reads them; it hands "
        "the daemon a signed spool entry and the daemon transfers it over whatever account is "
        "already signed in.");
}

// ----------------------------------------------------------------------------
// Diagnostics
// ----------------------------------------------------------------------------

QVariantMap VoltraPlaySupport::capabilityMatrix() const
{
    QVariantMap matrix;
    matrix.insert(QStringLiteral("desktop"), negotiate(VoltraMaxDesktop));
    matrix.insert(QStringLiteral("handheld"), negotiate(VoltraPlayHandheld));
    matrix.insert(QStringLiteral("emulator"), negotiate(VoltraEmulator));
    matrix.insert(QStringLiteral("unknown"), negotiate(Unknown));
    matrix.insert(QStringLiteral("active"), negotiate(d->runtime));
    matrix.insert(QStringLiteral("activeRuntime"), runtimeName(d->runtime));
    matrix.insert(QStringLiteral("handheldRuntimePresent"), handheldRuntimePresent());
    matrix.insert(QStringLiteral("cartridgeLoadingEnabled"), d->cartridgeEnabled);
    matrix.insert(QStringLiteral("permissionCatalog"), permissionCatalog());
    matrix.insert(QStringLiteral("captureModes"), captureModeCatalog());
    return matrix;
}

QVariantMap VoltraPlaySupport::statistics() const
{
    QVariantMap map;
    map.insert(QStringLiteral("runtime"), int(d->runtime));
    map.insert(QStringLiteral("runtimeName"), runtimeName(d->runtime));
    map.insert(QStringLiteral("identity"), d->identity);
    map.insert(QStringLiteral("status"), d->status);
    map.insert(QStringLiteral("isHandheld"), isHandheld());
    map.insert(QStringLiteral("handheldRuntimePresent"), handheldRuntimePresent());
    map.insert(QStringLiteral("cartridgeLoaded"), d->cartridgeLoaded);
    map.insert(QStringLiteral("cartridgePath"), d->cartridgePath);
    map.insert(QStringLiteral("cartridgeErrors"), d->validationErrors);
    map.insert(QStringLiteral("spoolCount"), d->spool.size());
    map.insert(QStringLiteral("spoolFolder"), d->spoolFolder);
    map.insert(QStringLiteral("maxWidth"), maxWidth());
    map.insert(QStringLiteral("maxHeight"), maxHeight());
    map.insert(QStringLiteral("maxFrameRate"), maxFrameRate());
    map.insert(QStringLiteral("maxVideoBitrateKbps"), maxVideoBitrateKbps());
    map.insert(QStringLiteral("memoryBudgetMb"), memoryBudgetMb());
    return map;
}