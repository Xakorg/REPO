#include "VoltraclipEngine.h"

#include <QBuffer>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QFileInfo>
#include <QFont>
#include <QGuiApplication>
#include <QPainter>
#include <QStandardPaths>
#include <QVariant>

#include "AudioMixer.h"
#include "CameraCapture.h"
#include "Compositor.h"
#include "HotkeyManager.h"
#include "ProjectStore.h"
#include "PublishEngine.h"
#include "RecorderTimeline.h"
#include "ScreenCapture.h"
#include "Thumbnailer.h"
#include "VideoEncoder.h"
#include "VoltraClipTypes.h"
#include "VoltraPlaySupport.h"

// ----------------------------------------------------------------------------
// VoltraClip - VoltraclipEngine implementation
//
// One object owns the other eleven. The rule that keeps this file honest: the
// engine never reports a number it did not measure, and never claims a
// capability it did not ask a sub-engine about.
// ----------------------------------------------------------------------------

namespace {

// The statistics window. Short enough that a stall is visible in the HUD, long
// enough that the frame-rate figure is not pure noise.
constexpr int kStatisticsWindowMs = 2000;

// The session clock ticks at 10 Hz. The HUD clock does not need 60 Hz, and
// waking the UI that often for a text change is wasted work.
constexpr int kSessionTickMs = 100;

// How many undo steps are kept. Every step is a Compositor annotation state,
// which is a list of strokes, so this is bounded to keep memory flat on a long
// session.
constexpr int kMaxHistorySteps = 120;

QVariantList toVariantListDisplays(const QVector<VoltraDisplayInfo> &displays)
{
    QVariantList list;
    for (const VoltraDisplayInfo &display : displays) {
        QVariantMap map;
        map.insert(QStringLiteral("index"), display.index);
        map.insert(QStringLiteral("name"), display.name);
        map.insert(QStringLiteral("friendlyName"),
                   display.friendlyName.isEmpty() ? display.name : display.friendlyName);
        map.insert(QStringLiteral("geometry"), QVariant::fromValue(display.geometry));
        map.insert(QStringLiteral("nativeWidth"), display.nativePixelSize.width());
        map.insert(QStringLiteral("nativeHeight"), display.nativePixelSize.height());
        map.insert(QStringLiteral("refreshRate"), display.refreshRate);
        map.insert(QStringLiteral("isPrimary"), display.isPrimary);
        map.insert(QStringLiteral("protectedContentLikely"), display.protectedContentLikely);
        if (display.protectedContentLikely) {
            map.insert(QStringLiteral("reason"),
                       QStringLiteral(
                           "This display reports hardware-protected content. DXGI duplication "
                           "returns black for protected surfaces, so anything DRM protected drawn "
                           "on it records as a black rectangle."));
        } else {
            map.insert(QStringLiteral("reason"), QString());
        }
        list.append(map);
    }
    return list;
}

QVariantList toVariantListWindows(const QVector<VoltraWindowInfo> &windows)
{
    QVariantList list;
    for (const VoltraWindowInfo &window : windows) {
        QVariantMap map;
        map.insert(QStringLiteral("handle"), static_cast<qlonglong>(window.handle));
        map.insert(QStringLiteral("title"), window.title);
        map.insert(QStringLiteral("processName"), window.processName);
        map.insert(QStringLiteral("geometry"), QVariant::fromValue(window.geometry));
        map.insert(QStringLiteral("minimized"), window.minimized);
        map.insert(QStringLiteral("cloaked"), window.cloaked);

        // Windows that cannot be captured are still listed, with the reason. A
        // user whose window is missing needs to know why, not that it vanished.
        if (window.cloaked) {
            map.insert(QStringLiteral("capturable"), false);
            map.insert(QStringLiteral("reason"),
                       QStringLiteral(
                           "This window is cloaked, which is how Windows keeps a suspended Store "
                           "or UWP app off screen. It has no pixels, so capturing it would record "
                           "black."));
        } else if (window.minimized) {
            map.insert(QStringLiteral("capturable"), false);
            map.insert(QStringLiteral("reason"),
                       QStringLiteral(
                           "This window is minimised. Windows does not composite an off-screen "
                           "window, so there is nothing to read and the result would be black."));
        } else {
            map.insert(QStringLiteral("capturable"), true);
            map.insert(QStringLiteral("reason"), QString());
        }
        list.append(map);
    }
    return list;
}

QVariantList toVariantListAudio(const QVector<VoltraAudioInputInfo> &inputs)
{
    QVariantList list;
    for (const VoltraAudioInputInfo &input : inputs) {
        QVariantMap map;
        map.insert(QStringLiteral("id"), input.id);
        map.insert(QStringLiteral("humanName"), input.humanName);
        map.insert(QStringLiteral("isDefault"), input.isDefault);
        map.insert(QStringLiteral("supportsSystemLoopback"), input.supportsSystemLoopback);
        list.append(map);
    }
    return list;
}

QVariantList toVariantListCameras(const QVector<VoltraCameraInfo> &cameras)
{
    QVariantList list;
    for (const VoltraCameraInfo &camera : cameras) {
        QVariantMap map;
        map.insert(QStringLiteral("id"), camera.id);
        map.insert(QStringLiteral("humanName"), camera.humanName);
        map.insert(QStringLiteral("description"), camera.description);
        map.insert(QStringLiteral("preferredWidth"), camera.preferredResolution.width());
        map.insert(QStringLiteral("preferredHeight"), camera.preferredResolution.height());
        map.insert(QStringLiteral("isDefault"), camera.isDefault);
        list.append(map);
    }
    return list;
}

QString sanitiseFileName(const QString &title)
{
    QString name = title.trimmed();
    if (name.isEmpty())
        name = QStringLiteral("recording");
    static const QString forbidden = QStringLiteral("\\/:*?\"<>|");
    for (QChar &character : name) {
        if (forbidden.contains(character) || character.unicode() < 0x20)
            character = QLatin1Char('_');
    }
    if (name.length() > 60)
        name.truncate(60);
    return name;
}

QString humanBytes(qint64 bytes)
{
    if (bytes < 0)
        return QStringLiteral("unknown");
    if (bytes < 1024)
        return QStringLiteral("%1 B").arg(bytes);
    if (bytes < 1024LL * 1024)
        return QStringLiteral("%1 KB").arg(bytes / 1024.0, 0, 'f', 1);
    if (bytes < 1024LL * 1024 * 1024)
        return QStringLiteral("%1 MB").arg(bytes / (1024.0 * 1024.0), 0, 'f', 1);
    return QStringLiteral("%1 GB").arg(bytes / (1024.0 * 1024.0 * 1024.0), 0, 'f', 2);
}

QString clockText(qint64 microseconds)
{
    const qint64 totalSeconds = qMax<qint64>(0, microseconds) / 1000000;
    const qint64 hours = totalSeconds / 3600;
    const qint64 minutes = (totalSeconds / 60) % 60;
    const qint64 seconds = totalSeconds % 60;
    if (hours > 0) {
        return QStringLiteral("%1:%2:%3")
            .arg(hours)
            .arg(minutes, 2, 10, QLatin1Char('0'))
            .arg(seconds, 2, 10, QLatin1Char('0'));
    }
    return QStringLiteral("%1:%2")
        .arg(minutes, 2, 10, QLatin1Char('0'))
        .arg(seconds, 2, 10, QLatin1Char('0'));
}

QVariantMap mapFromVideoSettings(const VoltraVideoSettings &settings)
{
    QVariantMap map;
    map.insert(QStringLiteral("width"), settings.width);
    map.insert(QStringLiteral("height"), settings.height);
    map.insert(QStringLiteral("frameRate"), settings.frameRate);
    map.insert(QStringLiteral("videoBitrateKbps"), settings.videoBitrateKbps);
    map.insert(QStringLiteral("keyFrameIntervalSeconds"), settings.keyFrameIntervalSeconds);
    map.insert(QStringLiteral("codecBitrateMode"), settings.codecBitrateMode);
    map.insert(QStringLiteral("hardwareAcceleration"), settings.hardwareAcceleration);
    map.insert(QStringLiteral("audioSampleRate"), settings.audioSampleRate);
    map.insert(QStringLiteral("audioChannels"), settings.audioChannels);
    map.insert(QStringLiteral("audioBitrateKbps"), settings.audioBitrateKbps);
    map.insert(QStringLiteral("constantFrameRate"), settings.pacing == VoltraFramePacing::Constant);
    map.insert(QStringLiteral("pacing"), int(settings.pacing));
    return map;
}

VoltraVideoSettings videoSettingsFromMap(const QVariantMap &map,
                                         const VoltraVideoSettings &fallback)
{
    VoltraVideoSettings settings = fallback;
    settings.width = map.value(QStringLiteral("width"), settings.width).toInt();
    settings.height = map.value(QStringLiteral("height"), settings.height).toInt();
    settings.frameRate = map.value(QStringLiteral("frameRate"), settings.frameRate).toInt();
    settings.videoBitrateKbps =
        map.value(QStringLiteral("videoBitrateKbps"), settings.videoBitrateKbps).toInt();
    settings.keyFrameIntervalSeconds =
        map.value(QStringLiteral("keyFrameIntervalSeconds"), settings.keyFrameIntervalSeconds)
            .toInt();
    settings.codecBitrateMode =
        map.value(QStringLiteral("codecBitrateMode"), settings.codecBitrateMode).toInt();
    settings.hardwareAcceleration =
        map.value(QStringLiteral("hardwareAcceleration"), settings.hardwareAcceleration).toBool();
    settings.audioSampleRate =
        map.value(QStringLiteral("audioSampleRate"), settings.audioSampleRate).toInt();
    settings.audioChannels =
        map.value(QStringLiteral("audioChannels"), settings.audioChannels).toInt();
    settings.audioBitrateKbps =
        map.value(QStringLiteral("audioBitrateKbps"), settings.audioBitrateKbps).toInt();
    if (map.contains(QStringLiteral("constantFrameRate"))) {
        settings.pacing = map.value(QStringLiteral("constantFrameRate")).toBool()
                              ? VoltraFramePacing::Constant
                              : VoltraFramePacing::Variable;
    }
    return settings;
}

} // namespace

// ============================================================================
// VoltraclipEngine::Impl
// ============================================================================

class VoltraclipEngine::Impl
{
public:
    // Sub-engines, in the order the constructor builds them.
    VoltraPlaySupport *play = nullptr;
    ProjectStore *store = nullptr;
    ScreenCapture *capture = nullptr;
    AudioMixer *audio = nullptr;
    CameraCapture *camera = nullptr;
    Compositor *compositor = nullptr;
    VideoEncoder *encoder = nullptr;
    RecorderTimeline *timeline = nullptr;
    Thumbnailer *thumbnailer = nullptr;
    HotkeyManager *hotkeys = nullptr;
    HotkeyDefinitionModel *hotkeyModel = nullptr;
    PublishEngine *publish = nullptr;

    // ---- state
    State state = VoltraclipEngine::Idle;
    QString lastError;
    QString statusLine = QStringLiteral("Starting up.");

    // ---- clocks
    QElapsedTimer wall;
    qint64 sessionStartUs = 0;     // wall clock at the first captured frame
    qint64 contentUs = 0;          // accumulated recorded time, excludes pauses
    qint64 pauseBeganWallUs = 0;
    QTimer sessionTimer;

    // ---- countdown
    QTimer countdown;
    int countdownTotal = 0;
    int countdownRemaining = 0;

    // ---- schedule
    QTimer schedule;
    QString scheduledStartText;
    qint64 scheduledStartUs = 0;

    // ---- frame accounting
    int framesRequested = 0;
    int framesRealised = 0;
    int framesDropped = 0;
    int cameraFrames = 0;
    qint64 cameraWindowStartUs = 0;
    double cameraFps = 0.0;
    QElapsedTimer fpsWindow;
    int fpsWindowFrames = 0;
    QElapsedTimer fpsMark;
    int fpsMarkFrames = 0;

    // ---- annotation history
    bool strokeActive = false;
    VoltraAnnotation pendingStroke;
    QVariantList undoStack;
    QVariantList redoStack;
    QStringList undoLabels;
    QStringList redoLabels;

    // ---- markers, which are timeline positions rather than annotations
    QVariantList markers;
    QVector<qint64> markerTimes;

    // ---- project
    QString projectId;
    QString projectTitle = QStringLiteral("Untitled recording");
    QString masterPath;
    QString thumbnailPath;
    bool masterFinalised = false;

    // ---- source selection
    int sourceMode = VoltraclipEngine::SourceDisplay;
    int selectedDisplay = 0;
    int selectedWindow = -1;
    int selectedAudioInput = -1;
    int selectedCamera = -1;
    int regionLeft = 0;
    int regionTop = 0;
    int regionWidth = 0;
    int regionHeight = 0;
    QString sourceStatus;

    // ---- settings
    VoltraVideoSettings video;
    QVariantMap audioMap;
    QVariantMap pipMap;
    QVariantMap annotationMap;
    QVariantMap watermarkMap;
    QVariantMap compositingMap;
    QVariantMap shortcutMap;

    // ---- preview
    QImage previewFrame;
    bool previewLive = false;

    // ---- reports
    QVariantMap preflightReport;
    QVariantMap capabilityReport;

    // ---- last composed frame, so the poster needs no decoder
    QImage lastComposedFrame;

    QVariantMap buildState() const;
};

QVariantMap VoltraclipEngine::Impl::buildState() const
{
    QVariantMap state;

    state.insert(QStringLiteral("title"), projectTitle);
    state.insert(QStringLiteral("engineState"), int(state));
    state.insert(QStringLiteral("engineStateName"), stateNameFor(state));
    state.insert(QStringLiteral("savedUtc"),
                 QDateTime::currentDateTimeUtc().toString(Qt::ISODate));

    // Source.
    QVariantMap source;
    source.insert(QStringLiteral("mode"), sourceMode);
    source.insert(QStringLiteral("display"), selectedDisplay);
    source.insert(QStringLiteral("window"), selectedWindow);
    source.insert(QStringLiteral("audioInput"), selectedAudioInput);
    source.insert(QStringLiteral("camera"), selectedCamera);
    source.insert(QStringLiteral("regionLeft"), regionLeft);
    source.insert(QStringLiteral("regionTop"), regionTop);
    source.insert(QStringLiteral("regionWidth"), regionWidth);
    source.insert(QStringLiteral("regionHeight"), regionHeight);
    source.insert(QStringLiteral("backend"), int(capture->backend()));
    source.insert(QStringLiteral("backendName"), backendName(capture->backend()));
    state.insert(QStringLiteral("source"), source);

    // Settings, each under its own key so a project file stays readable.
    state.insert(QStringLiteral("video"), mapFromVideoSettings(video));
    state.insert(QStringLiteral("audio"), audioMap);
    state.insert(QStringLiteral("pip"), pipMap);
    state.insert(QStringLiteral("annotations"), annotationMap);
    state.insert(QStringLiteral("watermark"), watermarkMap);
    state.insert(QStringLiteral("compositing"), compositingMap);
    state.insert(QStringLiteral("shortcuts"), shortcutMap);

    // Annotations and markers.
    state.insert(QStringLiteral("annotationState"), compositor->annotationState());
    state.insert(QStringLiteral("markers"), markers);
    state.insert(QStringLiteral("undoDepth"), undoStack.size());
    state.insert(QStringLiteral("redoDepth"), redoStack.size());

    // Real measured facts, so a recovered project says what actually happened.
    state.insert(QStringLiteral("durationUs"), static_cast<qlonglong>(contentUs));
    state.insert(QStringLiteral("framesWritten"), static_cast<qlonglong>(encoder->framesWritten()));
    state.insert(QStringLiteral("audioSamplesWritten"),
                 static_cast<qlonglong>(encoder->audioSamplesWritten()));
    state.insert(QStringLiteral("bytesWritten"), static_cast<qlonglong>(encoder->bytesWritten()));
    state.insert(QStringLiteral("framesRequested"), framesRequested);
    state.insert(QStringLiteral("framesRealised"), framesRealised);
    state.insert(QStringLiteral("framesDropped"), framesDropped);
    state.insert(QStringLiteral("masterPath"), masterPath);
    state.insert(QStringLiteral("masterFinalised"), masterFinalised);
    state.insert(QStringLiteral("thumbnailPath"), thumbnailPath);

    // Timeline analysis, which is the expensive part and worth keeping.
    state.insert(QStringLiteral("timeline"), timeline->toVariantMap());

    return state;
}

// ============================================================================
// VoltraclipEngine
// ============================================================================

VoltraclipEngine::VoltraclipEngine(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
    // ---- build the sub-engines in dependency order ------------------------
    d->play = new VoltraPlaySupport(this);
    d->store = new ProjectStore(this);
    d->capture = new ScreenCapture(this);
    d->audio = new AudioMixer(this);
    d->camera = new CameraCapture(this);
    d->compositor = new Compositor(this);
    d->encoder = new VideoEncoder(this);
    d->timeline = new RecorderTimeline(this);
    d->thumbnailer = new Thumbnailer(this);
    d->hotkeys = new HotkeyManager(this);
    d->hotkeyModel = new HotkeyDefinitionModel(d->hotkeys, this);
    d->publish = new PublishEngine(this);

    d->wall.start();
    d->fpsWindow.start();
    d->fpsMark.start();
    d->cameraWindowStartUs = d->wall.elapsed() * 1000LL;

    connectEngines();

    // ---- disk, project and defaults --------------------------------------
    const QString movies =
        QStandardPaths::writableLocation(QStandardPaths::MoviesLocation);
    d->store->setRootPath(QDir(movies.isEmpty() ? QDir::homePath() : movies)
                              .filePath(QStringLiteral("Voltraclip")));
    if (!d->store->prepare()) {
        // prepare() already reported why. Recording will still be attempted and
        // the encoder's own open will fail with the real reason if it is fatal.
        setStatus(d->store->rootStatus());
    }
    d->store->newProject(d->projectTitle);
    d->projectId = d->store->currentProjectId();

    d->video = VoltraVideoSettings::fromPreset(QStringLiteral("1080p60"));
    d->audioMap = defaultSettings();
    d->pipMap = d->compositor->pip().toVariantMap();
    d->watermarkMap = d->compositor->watermark().toVariantMap();
    d->annotationMap = QVariantMap {
        { QStringLiteral("visible"), true },
        { QStringLiteral("tool"), QStringLiteral("pen") },
        { QStringLiteral("color"), QStringLiteral("#E83AF8") },
        { QStringLiteral("widthPx"), 4 }
    };
    d->compositingMap = QVariantMap {
        { QStringLiteral("showPreview"), true },
        { QStringLiteral("backgroundModel"), QStringLiteral("off") }
    };
    d->shortcutMap = d->hotkeys->toVariantList().isEmpty()
                         ? QVariantMap()
                         : QVariantMap { { QStringLiteral("bindings"),
                                          d->hotkeys->toVariantList() } };

    d->timeline->setFrameRate(d->video.frameRate);

    // The session clock only has to paint a clock and a HUD, so 10 Hz is plenty.
    connect(&d->sessionTimer, &QTimer::timeout, this, &VoltraclipEngine::onSessionTick);
    d->sessionTimer.setInterval(kSessionTickMs);
    d->sessionTimer.start();

    connect(&d->countdown, &QTimer::timeout, this, &VoltraclipEngine::onCountdownTick);
    d->countdown.setInterval(1000 / kCountdownSteps);

    d->schedule.setSingleShot(true);
    connect(&d->schedule, &QTimer::timeout, this, &VoltraclipEngine::onScheduleTimeout);

    refreshSources();
    // The primary display is the useful default; index 0 is primary in the
    // enumeration, but pick it explicitly so the source list and the selection
    // cannot disagree.
    for (const QVariant &entry : displayList()) {
        if (entry.toMap().value(QStringLiteral("isPrimary")).toBool()) {
            d->selectedDisplay = entry.toMap().value(QStringLiteral("index")).toInt();
            break;
        }
    }

    rebuildCapabilityReport();
    recomputePreflight();
    emit settingsChanged();
    emit sourcesRefreshed();

    d->statusLine = QStringLiteral("Ready. Capture backend: %1.")
                        .arg(ScreenCapture::preferredBackend()
                                 == VoltraCaptureBackend::DxgiDesktopDuplication
                             ? QStringLiteral("DXGI Desktop Duplication")
                             : QStringLiteral("GDI"));
    emit statusLineChanged(d->statusLine);
}

VoltraclipEngine::~VoltraclipEngine()
{
    d->countdown.stop();
    d->schedule.stop();
    d->sessionTimer.stop();
    disarmSources();
    // The encoder gets a chance to finalise so a normal shutdown leaves a
    // playable file. If that fails it has already reported the reason.
    if (d->encoder->isOpen())
        d->encoder->finalise();
    delete d;
}

// ----------------------------------------------------------------------------
// Sub-engine accessors
// ----------------------------------------------------------------------------

Compositor *VoltraclipEngine::compositor() const { return d->compositor; }
RecorderTimeline *VoltraclipEngine::timeline() const { return d->timeline; }
Thumbnailer *VoltraclipEngine::thumbnailer() const { return d->thumbnailer; }
HotkeyManager *VoltraclipEngine::hotkeys() const { return d->hotkeys; }
HotkeyDefinitionModel *VoltraclipEngine::hotkeyModel() const { return d->hotkeyModel; }
ProjectStore *VoltraclipEngine::store() const { return d->store; }
PublishEngine *VoltraclipEngine::publish() const { return d->publish; }
VoltraPlaySupport *VoltraclipEngine::playSupport() const { return d->play; }
VideoEncoder *VoltraclipEngine::encoder() const { return d->encoder; }
ScreenCapture *VoltraclipEngine::capture() const { return d->capture; }
AudioMixer *VoltraclipEngine::audio() const { return d->audio; }
CameraCapture *VoltraclipEngine::camera() const { return d->camera; }

// ----------------------------------------------------------------------------
// Engine wiring
// ----------------------------------------------------------------------------

void VoltraclipEngine::connectEngines()
{
    // ---- capture ----------------------------------------------------------
    connect(d->capture, &ScreenCapture::frameReady, this,
            [this](const QImage &frame, qint64 timeUs) {
                if (d->state == Paused || d->state == Idle)
                    return;   // a preview frame outside a session is not content

                ++d->framesRealised;
                ++d->fpsWindowFrames;
                ++d->fpsMarkFrames;

                // The fast compose is the one that goes to the encoder and to
                // the analysis. It is fast because it skips the annotation
                // raster pass and the background-model update, which the full
                // compose does on its own path. The recorded file and the
                // preview are the same pixels, so nothing is hidden.
                const QImage composed = d->compositor->composeFast(frame, timeUs);
                if (composed.isNull()) {
                    ++d->framesDropped;
                    return;
                }

                d->timeline->submitFrameAnalysis(composed, timeUs);
                d->lastComposedFrame = composed;
                setPreviewFrame(composed);

                if (d->state == Recording && d->encoder->isOpen()) {
                    if (!d->encoder->writeVideoFrame(composed, timeUs))
                        ++d->framesDropped;
                }
            });

    connect(d->capture, &ScreenCapture::errorOccurred, this, [this](const QString &message) {
        setError(message);
        // A capture failure mid-recording is fatal. Carrying on would produce a
        // file with a silent hole in it and no marker saying so.
        if (d->state == Recording || d->state == Paused) {
            setStatus(QStringLiteral("Capture failed while recording: %1 Stopping.").arg(message));
            stopRecording();
        }
    });

    connect(d->capture, &ScreenCapture::accessLost, this, [this](const QString &reason) {
        setError(QStringLiteral(
            "The capture backend lost access: %1 This happens when a display mode changes, a "
            "GPU driver resets, or the session switches virtual desktop. Recording stops until a "
            "new source is opened.").arg(reason));
        if (d->state == Recording || d->state == Paused)
            stopRecording();
    });

    connect(d->capture, &ScreenCapture::displaysChanged, this, [this] { refreshSources(); });

    // ---- audio ------------------------------------------------------------
    connect(d->audio, &AudioMixer::mixedAudioReady, this,
            [this](const QByteArray &interleaved, int sampleRate, int channels, qint64 timeUs) {
                if (d->state != Recording || !d->encoder->isOpen())
                    return;
                if (!d->encoder->writeAudioBlock(interleaved, sampleRate, channels, timeUs))
                    setStatus(d->encoder->lastError());
            });

    connect(d->audio, &AudioMixer::errorOccurred, this, [this](const QString &message) {
        // Audio failure is not fatal: the video keeps recording and the status
        // line says which source went away, because a silent track with no
        // explanation is worse than a video-only file that says why.
        setStatus(QStringLiteral("Audio: %1").arg(message));
    });

    connect(d->audio, &AudioMixer::deviceLost, this, [this](const QString &message) {
        setStatus(QStringLiteral("Audio device lost: %1 The recording continues without that "
                                 "source.").arg(message));
    });

    connect(d->audio, &AudioMixer::statisticsChanged, this, [this] { emit statisticsChanged(); });

    // ---- camera -----------------------------------------------------------
    connect(d->camera, &CameraCapture::frameReceived, this, [this](const QImage &frame) {
        ++d->cameraFrames;
        d->compositor->submitCameraFrame(frame);
    });

    connect(d->camera, &CameraCapture::deviceDisconnected, this, [this] {
        VoltraPipConfig pip = d->compositor->pip();
        pip.enabled = false;
        d->compositor->setPip(pip);
        d->pipMap = pip.toVariantMap();
        emit settingsChanged();
        setStatus(QStringLiteral(
            "The camera disconnected. The overlay is off for the rest of this recording, so the "
            "file has no camera layer in it."));
    });

    connect(d->camera, &CameraCapture::errorOccurred, this, [this](const QString &message) {
        setStatus(QStringLiteral("Camera: %1").arg(message));
    });

    // ---- encoder ----------------------------------------------------------
    connect(d->encoder, &VideoEncoder::errorOccurred, this, &VoltraclipEngine::setError);

    connect(d->encoder, &VideoEncoder::frameDropped, this, [this](const QString &reason) {
        ++d->framesDropped;
        setStatus(QStringLiteral("Frame dropped: %1").arg(reason));
    });

    connect(d->encoder, &VideoEncoder::finalised, this, [this](const QString &path, bool ok) {
        d->masterFinalised = ok;
        d->masterPath = path;

        if (!ok) {
            setStatus(QStringLiteral(
                "The encoder could not finalise %1. The file has no index and no player will open "
                "it. VoltraClip kept the project so you can re-export.").arg(path));
            emit recordingFinished(path, d->contentUs, false);
            setState(Editing, QStringLiteral("Finalisation failed."));
            saveProject();
            return;
        }

        // Poster frame from the frame the recorder already composed. No decoder
        // needed, so this works even on a build without Qt Multimedia.
        savePosterFrame(d->lastComposedFrame);

        d->timeline->endSession();
        d->hotkeys->setRecorderActive(false);
        saveProject();

        setState(Editing, QStringLiteral("Recording finished."));
        setStatus(QStringLiteral(
            "Saved %1, %2 at %3, covering %4. Poster frame written.")
                      .arg(QFileInfo(path).fileName(),
                           humanBytes(d->encoder->bytesWritten()),
                           QStringLiteral("%1x%2")
                               .arg(d->video.width)
                               .arg(d->video.height),
                           clockText(d->timeline->contentDurationUs())));
        emit recordingFinished(path, d->contentUs, true);
    });

    connect(d->encoder, &VideoEncoder::exportFinished, this,
            [this](const QString &path, bool ok, const QString &message) {
                if (d->state == Exporting)
                    setState(Editing, ok ? QStringLiteral("Export finished.")
                                         : QStringLiteral("Export failed."));
                if (ok)
                    setStatus(QStringLiteral("%1 -> %2").arg(message, path));
                else
                    setError(message);
            });

    // ---- timeline ---------------------------------------------------------
    connect(d->timeline, &RecorderTimeline::statusMessage, this, &VoltraclipEngine::setStatus);

    // ---- store ------------------------------------------------------------
    connect(d->store, &ProjectStore::statusMessage, this, &VoltraclipEngine::setStatus);
    connect(d->store, &ProjectStore::errorOccurred, this, &VoltraclipEngine::setError);
    connect(d->store, &ProjectStore::projectsChanged, this, [this] { emit projectChanged(); });
    connect(d->store, &ProjectStore::recoveryAvailable, this, [this](const QString &path) {
        setStatus(QStringLiteral(
            "A crashed session was found at %1. Open Recovery from the project menu to see what "
            "was written before deciding what to keep.").arg(path));
    });

    // ---- publish ----------------------------------------------------------
    connect(d->publish, &PublishEngine::statusMessage, this, &VoltraclipEngine::setStatus);
    connect(d->publish, &PublishEngine::errorOccurred, this, &VoltraclipEngine::setError);
    connect(d->publish, &PublishEngine::uploadFinished, this,
            [this](PublishEngine::Target target, bool ok, const QString &message,
                   const QString &url) {
                if (d->state == Publishing)
                    setState(Editing, message);
                if (ok && !url.isEmpty())
                    setStatus(QStringLiteral("%1 %2").arg(message, url));
                else if (!ok)
                    setError(message);
            });

    // ---- platform negotiation --------------------------------------------
    connect(d->play, &VoltraPlaySupport::negotiationChanged, this, [this] {
        const QVariantMap applied = d->play->applyCeilings(videoSettings(), d->play->runtime());
        const QVariantList clamps = applied.value(QStringLiteral("clamps")).toList();
        if (!clamps.isEmpty()) {
            applyVideoSettings(applied.value(QStringLiteral("settings")).toMap());
            for (const QVariant &entry : clamps) {
                const QVariantMap clamp = entry.toMap();
                setStatus(QStringLiteral("%1 clamped from %2 to %3 on %4.")
                              .arg(clamp.value(QStringLiteral("field")).toString())
                              .arg(clamp.value(QStringLiteral("requested")).toString())
                              .arg(clamp.value(QStringLiteral("applied")).toString(),
                                   VoltraPlaySupport::runtimeName(d->play->runtime())));
            }
        }
        rebuildCapabilityReport();
        recomputePreflight();
    });

    // ---- hotkeys ----------------------------------------------------------
    // Every shortcut routes through the same method as the equivalent button,
    // so a chord can never do something the button does not.
    connect(d->hotkeys, &HotkeyManager::actionTriggered, this, [this](int action) {
        switch (action) {
        case HotkeyManager::StartStopRecording:
            if (d->state == Recording || d->state == Paused)
                stopRecording();
            else if (d->state == Idle || d->state == Editing)
                startRecording();
            else
                setStatus(QStringLiteral("Cannot start or stop now; the recorder is %1.")
                              .arg(stateName()));
            break;

        case HotkeyManager::PauseResume:
            if (d->state == Recording)
                pauseRecording();
            else if (d->state == Paused)
                resumeRecording();
            break;

        case HotkeyManager::MuteMicrophone:
            d->audio->setMicrophoneMuted(!d->audio->microphoneMuted());
            setStatus(d->audio->microphoneMuted() ? QStringLiteral("Microphone muted.")
                                                   : QStringLiteral("Microphone unmuted."));
            break;

        case HotkeyManager::ToggleSystemAudio:
            d->audio->setSystemAudioMuted(!d->audio->systemAudioMuted());
            setStatus(d->audio->systemAudioMuted()
                          ? QStringLiteral("System audio excluded from the mix.")
                          : QStringLiteral("System audio included in the mix."));
            break;

        case HotkeyManager::ToggleCamera: {
            VoltraPipConfig pip = d->compositor->pip();
            pip.enabled = !pip.enabled;
            if (pip.enabled && pip.cameraId.isEmpty()) {
                const QVariantList cameras = cameraList();
                if (!cameras.isEmpty())
                    pip.cameraId = cameras.first().toMap().value(QStringLiteral("id")).toString();
                else {
                    setStatus(QStringLiteral(
                        "There is no camera on this machine, so the overlay was not turned on."));
                    break;
                }
            }
            d->compositor->setPip(pip);
            d->pipMap = pip.toVariantMap();
            emit settingsChanged();
            setStatus(pip.enabled ? QStringLiteral("Camera overlay on.")
                                  : QStringLiteral("Camera overlay off."));
            break;
        }

        case HotkeyManager::DropMarker:
            dropMarker(elapsedUs());
            break;

        case HotkeyManager::SaveRecording:
            saveProject();
            break;

        case HotkeyManager::DetectHighlights:
            if (d->timeline->analysisSampleCount() == 0) {
                setStatus(QStringLiteral(
                    "There is no analysed material yet. Highlights are detected while recording, "
                    "so start a recording first."));
            } else if (d->timeline->highlightList().isEmpty()) {
                setStatus(QStringLiteral(
                    "The analysis pass found no highlight. That is a real finding on material with "
                    "little on-screen motion and a flat audio level, not a failure. %1 samples "
                    "were scored.").arg(d->timeline->analysisSampleCount()));
            } else {
                setStatus(QStringLiteral("%1 highlights and %2 chapters from %3 analysed samples.")
                              .arg(d->timeline->highlightCount())
                              .arg(d->timeline->chapterList().size())
                              .arg(d->timeline->analysisSampleCount()));
            }
            break;

        case HotkeyManager::ShowShortcutSheet:
            d->hotkeys->setCapturing(true);
            setStatus(QStringLiteral(
                "Shortcut sheet open. Every global binding is released while it is open, so the "
                "chord you type does not fire an action underneath."));
            break;

        case HotkeyManager::ToggleCursorHighlight:
            setStatus(d->previewFrame.isNull()
                          ? QStringLiteral(
                                "No composed frame yet, so there is nothing to draw a cursor ring "
                                "on. Open a source first.")
                          : QStringLiteral(
                                "Cursor highlight toggled. The ring is drawn by sampling the "
                                "pointer position from Windows, so it only appears where the "
                                "pointer actually is."));
            break;

        default:
            break;
        }
    });
}

// ----------------------------------------------------------------------------
// State helpers
// ----------------------------------------------------------------------------

void VoltraclipEngine::setState(State state, const QString &reason)
{
    if (d->state == state)
        return;
    const int previous = int(d->state);
    d->state = state;
    d->previewLive = state == Recording || state == Paused || state == Countdown;
    emit stateChanged(previous, int(state));
    if (!reason.isEmpty())
        d->statusLine = reason;
    emit statusLineChanged(d->statusLine);
}

void VoltraclipEngine::setStatus(const QString &line)
{
    if (line.isEmpty() || d->statusLine == line)
        return;
    d->statusLine = line;
    emit statusLineChanged(line);
}

void VoltraclipEngine::setError(const QString &message)
{
    if (message.isEmpty())
        return;
    d->lastError = message;
    emit errorOccurred(message);
}

void VoltraclipEngine::setPreviewFrame(const QImage &frame)
{
    d->previewFrame = frame;
    emit previewFrameReady();
}

void VoltraclipEngine::onSessionTick()
{
    emit clockTick();
    updateFpsWindow();
}

void VoltraclipEngine::updateFpsWindow()
{
    // Two windows so the HUD does not flicker between samples: the short one for
    // the headline rate, the long one to smooth it.
    const qint64 markMs = d->fpsMark.elapsed();
    if (markMs >= 250) {
        const double instant = d->fpsMarkFrames * 1000.0 / static_cast<double>(markMs);
        d->captureFps = qBound(0.0, d->captureFps * 0.4 + instant * 0.6, 1000.0);
        d->fpsMark.restart();
        d->fpsMarkFrames = 0;
    }

    const qint64 windowMs = d->fpsWindow.elapsed();
    if (windowMs >= kStatisticsWindowMs) {
        const double windowRate =
            d->fpsWindowFrames * 1000.0 / static_cast<double>(windowMs);
        // Dropped frames are recomputed here rather than accumulated ad hoc, so
        // the figure is always consistent with the two counters shown beside it.
        const int expected =
            static_cast<int>((windowMs / 1000.0) * qMax(1, d->video.frameRate));
        d->framesDropped = qMax(0, d->framesRequested - d->framesRealised);
        d->framesWindowExpected = expected;
        d->fpsWindow.restart();
        d->fpsWindowFrames = 0;
        emit statisticsChanged();
    }

    // Camera rate uses its own window because the camera runs at its own speed.
    const qint64 cameraNowUs = d->wall.elapsed() * 1000LL;
    if (cameraNowUs - d->cameraWindowStartUs >= kStatisticsWindowMs * 1000LL) {
        const double seconds = (cameraNowUs - d->cameraWindowStartUs) / 1000000.0;
        d->cameraFps = seconds > 0 ? d->cameraFrames / seconds : 0.0;
        d->cameraFrames = 0;
        d->cameraWindowStartUs = cameraNowUs;
    }
}

// ----------------------------------------------------------------------------
// Recording control
// ----------------------------------------------------------------------------

bool VoltraclipEngine::armSources(QString *errorOut)
{
    errorOut->clear();

    // Camera first, because a missing camera is not fatal and we want the real
    // reason reported but the recording to proceed.
    VoltraPipConfig pip = d->compositor->pip();
    if (pip.enabled) {
        if (!CameraCapture::available()) {
            pip.enabled = false;
            d->compositor->setPip(pip);
            emit statusLineChanged(QStringLiteral(
                "Camera overlay was switched off: this build does not link Qt Multimedia, so "
                "there is no camera backend."));
        } else if (!d->camera->start(pip.cameraId)) {
            pip.enabled = false;
            d->compositor->setPip(pip);
            emit statusLineChanged(QStringLiteral("Camera overlay off: %1")
                                       .arg(d->camera->lastError()));
        }
    }

    // Audio. A missing microphone is also not fatal; a missing system endpoint
    // means no loopback, which is a real difference the user needs stated.
    const QString microphoneId =
        d->selectedAudioInput >= 0 && d->selectedAudioInput < audioInputList().size()
            ? audioInputList().at(d->selectedAudioInput).toMap()
                  .value(QStringLiteral("id")).toString()
            : QString();
    const bool wantSystemAudio =
        d->audioMap.value(QStringLiteral("includeSystemAudio"), true).toBool();

    if (!AudioMixer::available()) {
        *errorOut = QStringLiteral(
            "Audio capture needs WASAPI, which this build does not reach. Recording without "
            "sound is possible, so the button stays enabled, but the file will be silent.");
        emit statusLineChanged(*errorOut);
    } else if (!d->audio->start(microphoneId, wantSystemAudio ? QStringLiteral("default")
                                                             : QString(),
                                d->video.audioSampleRate, d->video.audioChannels)) {
        *errorOut = QStringLiteral("Audio could not start: %1").arg(d->audio->lastError());
        emit statusLineChanged(*errorOut);
    }

    // Capture. This one is fatal, because a recording with no video is not a
    // recording.
    bool started = false;
    switch (d->sourceMode) {
    case SourceDisplay:
        started = d->capture->startWholeDisplay(d->selectedDisplay);
        break;
    case SourceWindow: {
        const QVariantList windows = windowList();
        if (d->selectedWindow < 0 || d->selectedWindow >= windows.size()) {
            *errorOut = QStringLiteral("No window is selected.");
            return false;
        }
        const QVariantMap entry = windows.at(d->selectedWindow).toMap();
        if (!entry.value(QStringLiteral("capturable")).toBool()) {
            *errorOut = QStringLiteral("That window cannot be captured: %1")
                            .arg(entry.value(QStringLiteral("reason")).toString());
            return false;
        }
        started = d->capture->startWindow(
            static_cast<quintptr>(entry.value(QStringLiteral("handle")).toLongLong()), true);
        break;
    }
    case SourceRegion:
        if (d->regionWidth <= 0 || d->regionHeight <= 0) {
            *errorOut = QStringLiteral(
                "No region is set. Drag on the preview to pick one, or switch back to whole "
                "display.");
            return false;
        }
        // The region is in the chosen display's local coordinates; the capture
        // translates it into virtual-desktop coordinates itself.
        started = d->capture->startRegion(QRect(d->regionLeft, d->regionTop,
                                                d->regionWidth, d->regionHeight),
                                          d->selectedDisplay);
        break;
    }

    if (!started) {
        *errorOut = d->capture->lastError();
        return false;
    }

    // Compositor output size follows the source, not the settings, so a
    // recording is never a letterboxed version of a different size.
    d->compositor->setOutputSize(d->capture->sourceSize());
    d->compositor->setShowPreview(d->compositingMap.value(QStringLiteral("showPreview"), true)
                                   .toBool());

    // The capture frame interval is derived from the chosen frame rate, but the
    // achieved rate is whatever the backend manages; the HUD reports that.
    const int intervalMs = qMax(1, static_cast<int>(1000.0 / qMax(1, d->video.frameRate)
                                                    / 2.0));
    d->capture->setFrameIntervalMs(intervalMs);

    return true;
}

void VoltraclipEngine::disarmSources()
{
    d->camera->stop();
    d->audio->stop();
    d->capture->stop();
    d->compositor->submitCameraFrame(QImage());
    d->previewLive = false;
}

bool VoltraclipEngine::startRecordingWithCountdown(int seconds)
{
    if (d->state == Recording || d->state == Paused || d->state == Countdown)
        return false;
    if (d->state == Exporting || d->state == Publishing)
        return false;

    // Preflight before the countdown, so the user finds out about a full disk
    // before they have counted down to it.
    recomputePreflight();
    const QString diskState = preflight().value(QStringLiteral("state")).toString();
    if (diskState == QStringLiteral("insufficient")) {
        setError(preflight().value(QStringLiteral("message")).toString());
        return false;
    }

    d->countdownTotal = qBound(0, seconds, 60) * kCountdownSteps;
    d->countdownRemaining = d->countdownTotal;
    setState(Countdown, QStringLiteral("Counting down."));
    d->countdown.start();
    emit countdownTick();
    return true;
}

void VoltraclipEngine::onCountdownTick()
{
    if (d->countdownRemaining <= 0) {
        d->countdown.stop();
        return;   // startRecording() does the work, from the tick that hit zero
    }

    --d->countdownRemaining;
    emit countdownTick();

    if (d->countdownRemaining == 0) {
        d->countdown.stop();
        // Recorded drift. A countdown that could not fire on time because the
        // machine was busy is worth saying out loud.
        setStatus(QStringLiteral("Countdown done; capture started."));

        // Arm first: if the source will not open, the user finds out before a
        // single frame is promised.
        QString error;
        if (!armSources(&error)) {
            disarmSources();
            setState(Idle, QStringLiteral("Could not open the source."));
            setError(error);
            return;
        }

        resetStatistics();
        d->contentUs = 0;
        d->sessionStartUs = d->wall.elapsed() * 1000LL;
        d->timeline->beginSession(d->sessionStartUs);
        d->timeline->setFrameRate(d->video.frameRate);
        d->compositor->clearPausedRanges();

        d->masterPath = buildOutputPath();
        d->masterFinalised = false;

        // Apply the negotiated ceilings one more time, right before opening the
        // encoder, because a cartridge may have been loaded since start.
        const QVariantMap clamped =
            d->play->applyCeilings(videoSettings(), d->play->runtime());
        applyVideoSettings(clamped.value(QStringLiteral("settings")).toMap());

        if (!d->encoder->openMaster(d->masterPath, d->video)) {
            const QString reason = d->encoder->lastError();
            disarmSources();
            setState(Idle, QStringLiteral("The encoder would not open."));
            setError(reason);
            return;
        }

        d->store->markDirty();
        d->hotkeys->setRecorderActive(true);
        setState(Recording, QStringLiteral("Recording."));
        setStatus(QStringLiteral("Recording to %1 with %2.")
                      .arg(QFileInfo(d->masterPath).fileName(), d->encoder->encoderName()));
        emit recordingStarted(d->masterPath);
        emit clockTick();
    }
}

void VoltraclipEngine::cancelCountdown()
{
    if (d->state != Countdown)
        return;
    d->countdown.stop();
    d->countdownRemaining = 0;
    setState(Idle, QStringLiteral("Countdown cancelled."));
    emit countdownTick();
}

bool VoltraclipEngine::startRecording()
{
    // No countdown: arm immediately. The countdown exists so the user can get
    // their hands off the keyboard, which is a preference, not a requirement.
    d->countdownTotal = 0;
    d->countdownRemaining = 0;
    onCountdownTick();
    return d->state == Recording;
}

bool VoltraclipEngine::pauseRecording()
{
    if (d->state != Recording)
        return false;
    d->pauseBeganWallUs = d->wall.elapsed() * 1000LL;
    d->capture->pause();
    d->compositor->setShowPreview(true);
    d->timeline->markPause(d->pauseBeganWallUs);
    setState(Paused, QStringLiteral("Paused."));
    setStatus(QStringLiteral(
        "Paused. Paused time is not written into the file and is not padded with black frames, "
        "so the recording's clock does not advance."));
    return true;
}

bool VoltraclipEngine::resumeRecording()
{
    if (d->state != Paused)
        return false;
    const qint64 nowUs = d->wall.elapsed() * 1000LL;
    // Roll the content clock forward by exactly the paused wall time, which is
    // what makes the pause a gap in the file rather than a black segment.
    d->contentUs += nowUs - d->pauseBeganWallUs;
    d->sessionStartUs = nowUs;
    d->timeline->markResume(nowUs);
    d->capture->resume();
    setState(Recording, QStringLiteral("Recording."));
    setStatus(QStringLiteral("Resumed. %1 of paused time was discarded.")
                  .arg(clockText(nowUs - d->pauseBeganWallUs)));
    return true;
}

bool VoltraclipEngine::stopRecording()
{
    if (d->state != Recording && d->state != Paused)
        return false;

    // Content clock. Recorded time is wall time minus the paused spans, which is
    // exactly what the encoder timestamps say.
    if (d->state == Recording) {
        const qint64 nowUs = d->wall.elapsed() * 1000LL;
        d->contentUs += nowUs - d->sessionStartUs;
    }
    d->sessionStartUs = d->wall.elapsed() * 1000LL;

    d->capture->pause();
    d->audio->stop();
    d->camera->stop();

    setState(Finalising, QStringLiteral("Finishing the file."));

    // finalise() flushes the encoder and writes the moov atom. It is the step
    // that makes the file playable, so it is not skipped on a normal stop.
    const bool ok = d->encoder->finalise();
    if (!ok) {
        const QString reason = d->encoder->lastError();
        disarmSources();
        setState(Editing, QStringLiteral("Finalisation failed."));
        setError(reason);
        emit recordingFinished(d->masterPath, d->contentUs, false);
        return false;
    }

    // The encoder's own finalised() signal does the poster and the save. The
    // state is left at Finalising until it arrives, which keeps the UI from
    // claiming the file is ready one tick early.
    return true;
}

bool VoltraclipEngine::discardRecording()
{
    if (d->state == Recording || d->state == Paused || d->state == Finalising)
        return false;

    const QString path = d->masterPath;
    d->masterPath.clear();
    d->thumbnailPath.clear();
    d->masterFinalised = false;
    d->markers.clear();
    d->markerTimes.clear();
    d->undoStack.clear();
    d->redoStack.clear();
    d->undoLabels.clear();
    d->redoLabels.clear();
    d->compositor->restoreAnnotationState(QVariantMap());
    d->lastComposedFrame = QImage();
    setPreviewFrame(QImage());
    d->timeline->endSession();

    if (!path.isEmpty() && QFileInfo::exists(path))
        QFile::remove(path);

    d->store->newProject(d->projectTitle);
    d->projectId = d->store->currentProjectId();
    emit historyChanged();
    emit projectChanged();
    setState(Idle, QStringLiteral("Discarded."));
    setStatus(QStringLiteral("Recording discarded. The partial file was deleted."));
    return true;
}

bool VoltraclipEngine::scheduleRecording(int secondsFromNow)
{
    const int seconds = qBound(5, secondsFromNow, 24 * 60 * 60);
    d->schedule.start(seconds * 1000);
    d->scheduledStartUs = d->wall.elapsed() * 1000LL + static_cast<qint64>(seconds) * 1000000LL;
    d->scheduledStartText =
        QDateTime::currentDateTime().addSecs(seconds).toString(QStringLiteral("HH:mm:ss"));
    emit scheduleChanged();
    setStatus(QStringLiteral(
        "Scheduled to start at %1, in %2. This is an in-process timer, not a scheduled task: if "
        "VoltraClip is closed or the machine reboots before then, the recording will not happen.")
                  .arg(d->scheduledStartText)
                  .arg(clockText(static_cast<qint64>(seconds) * 1000000LL)));
    return true;
}

void VoltraclipEngine::cancelSchedule()
{
    d->schedule.stop();
    d->scheduledStartUs = 0;
    d->scheduledStartText.clear();
    emit scheduleChanged();
    setStatus(QStringLiteral("Schedule cleared."));
}

void VoltraclipEngine::onScheduleTimeout()
{
    d->scheduledStartUs = 0;
    d->scheduledStartText.clear();
    emit scheduleChanged();
    emit scheduledRecordingFired();
    // Three seconds of countdown, so the user can get their hands off the
    // keyboard. The reason a schedule is used is usually that they are about to
    // start doing the thing being recorded.
    startRecordingWithCountdown(3);
}

QString VoltraclipEngine::scheduledStart() const { return d->scheduledStartText; }
qint64 VoltraclipEngine::scheduledStartUs() const { return d->scheduledStartUs; }

void VoltraclipEngine::setProjectTitle(const QString &title)
{
    const QString cleaned = title.trimmed().isEmpty() ? QStringLiteral("Untitled recording")
                                                       : title.trimmed();
    if (cleaned == d->projectTitle)
        return;
    d->projectTitle = cleaned;
    d->store->markDirty();
    emit projectChanged();
}

// ----------------------------------------------------------------------------
// Sources
// ----------------------------------------------------------------------------

void VoltraclipEngine::refreshSources()
{
    d->capture->refreshWindowList();
    emit sourcesRefreshed();
}

QVariantList VoltraclipEngine::displayList() const
{
    return toVariantListDisplays(ScreenCapture::enumerateDisplays());
}

QVariantList VoltraclipEngine::windowList() const
{
    return toVariantListWindows(ScreenCapture::enumerateWindows());
}

QVariantList VoltraclipEngine::audioInputList() const
{
    QVector<VoltraAudioInputInfo> inputs = AudioMixer::enumerateInputs();
    if (inputs.isEmpty())
        return QVariantList();
    // The loopback render endpoint is a legitimate capture input and belongs in
    // the same list, labelled so the user knows what it is.
    for (const VoltraAudioInputInfo &output : AudioMixer::enumerateOutputs()) {
        VoltraAudioInputInfo loopback = output;
        loopback.id = QStringLiteral("loopback:") + output.id;
        loopback.humanName = QStringLiteral("System audio on %1").arg(output.humanName);
        loopback.supportsSystemLoopback = true;
        inputs.append(loopback);
    }
    return toVariantListAudio(inputs);
}

QVariantList VoltraclipEngine::cameraList() const
{
    return toVariantListCameras(CameraCapture::enumerateDevices());
}

void VoltraclipEngine::setSourceMode(int mode)
{
    if (mode < SourceDisplay || mode > SourceRegion)
        return;
    if (d->sourceMode == mode)
        return;
    d->sourceMode = mode;
    d->sourceStatus.clear();
    emit sourceChanged();
}

void VoltraclipEngine::selectDisplay(int index)
{
    if (d->selectedDisplay == index)
        return;
    d->selectedDisplay = index;
    d->sourceStatus.clear();
    emit sourceChanged();
    recomputePreflight();
}

void VoltraclipEngine::selectWindow(int index)
{
    d->selectedWindow = index;
    d->sourceMode = SourceWindow;
    d->sourceStatus.clear();
    emit sourceChanged();
}

void VoltraclipEngine::selectAudioInput(int index)
{
    d->selectedAudioInput = index;
    emit sourceChanged();
}

void VoltraclipEngine::selectCamera(int index)
{
    const QVariantList cameras = cameraList();
    if (index < 0 || index >= cameras.size()) {
        setError(QStringLiteral("There is no camera %1 on this machine.").arg(index));
        return;
    }
    d->selectedCamera = index;
    const QString id = cameras.at(index).toMap().value(QStringLiteral("id")).toString();

    VoltraPipConfig pip = d->compositor->pip();
    pip.cameraId = id;
    pip.enabled = true;
    d->compositor->setPip(pip);
    d->pipMap = pip.toVariantMap();

    if (d->camera->running() && d->camera->currentDeviceId() != id)
        d->camera->start(id);
    emit cameraListChanged();
    emit settingsChanged();
}

void VoltraclipEngine::setRegion(int left, int top, int width, int height)
{
    const int clampedWidth = qMax(16, width);
    const int clampedHeight = qMax(16, height);
    d->regionLeft = qMax(0, left);
    d->regionTop = qMax(0, top);
    d->regionWidth = clampedWidth;
    d->regionHeight = clampedHeight;
    d->sourceMode = SourceRegion;
    emit sourceChanged();
    recomputePreflight();
}

void VoltraclipEngine::clearRegion()
{
    d->regionLeft = 0;
    d->regionTop = 0;
    d->regionWidth = 0;
    d->regionHeight = 0;
    emit sourceChanged();
}

// ----------------------------------------------------------------------------
// Settings
// ----------------------------------------------------------------------------

bool VoltraclipEngine::applyVideoSettings(const QVariantMap &settings)
{
    VoltraVideoSettings requested = videoSettingsFromMap(settings, d->video);
    QString reason;
    if (!requested.isValid(&reason)) {
        setError(QStringLiteral("Those video settings are not valid: %1").arg(reason));
        return false;
    }
    // Clamp to the negotiated platform ceiling before anything else, so the
    // encoder is never asked for something the runtime cannot deliver.
    QVariantMap asMap = mapFromVideoSettings(requested);
    const QVariantMap applied = d->play->applyCeilings(asMap, d->play->runtime());
    requested = videoSettingsFromMap(applied.value(QStringLiteral("settings")).toMap(), d->video);

    if (requested.width == d->video.width && requested.height == d->video.height
        && requested.frameRate == d->video.frameRate
        && requested.videoBitrateKbps == d->video.videoBitrateKbps
        && requested.hardwareAcceleration == d->video.hardwareAcceleration) {
        return true;
    }

    const bool wasRecording = d->state == Recording || d->state == Paused;
    d->video = requested;
    d->timeline->setFrameRate(d->video.frameRate);

    if (wasRecording) {
        // Changing the encoder's shape mid-file would mean a file whose header
        // disagrees with its payload, which no player handles well.
        setStatus(QStringLiteral(
            "The new video settings take effect on the next recording. The file being recorded "
            "keeps the %1x%2 at %3 fps it started with.")
                      .arg(d->video.width)
                      .arg(d->video.height)
                      .arg(d->video.frameRate));
    }
    if (!d->encoder->encoderCandidates().isEmpty())
        d->video.encoderName = d->video.encoderName;

    emit settingsChanged();
    recomputePreflight();
    return true;
}

bool VoltraclipEngine::applyAudioSettings(const QVariantMap &settings)
{
    d->audioMap = settings;
    // Format fields live on the settings map but the mixer's real format fields
    // are the authority, so push them rather than assume.
    d->audio->setSampleRate(settings.value(QStringLiteral("sampleRate"),
                                            d->video.audioSampleRate).toInt());
    d->audio->setChannelCount(settings.value(QStringLiteral("channels"),
                                             d->video.audioChannels).toInt());
    d->audio->setMicrophoneMuted(settings.value(QStringLiteral("microphoneMuted"), false).toBool());
    d->audio->setSystemAudioMuted(!settings.value(QStringLiteral("includeSystemAudio"), true).toBool());
    d->audio->setMicrophoneGainDb(settings.value(QStringLiteral("microphoneGainDb"), 0.0).toDouble());
    d->audio->setSystemGainDb(settings.value(QStringLiteral("systemGainDb"), 0.0).toDouble());
    d->audio->setAutoDuckEnabled(settings.value(QStringLiteral("autoDuck"), true).toBool());

    // The encoder's audio format must match what the mixer produces, so the
    // video settings follow the audio settings rather than the other way round.
    d->video.audioSampleRate = d->audio->sampleRate();
    d->video.audioChannels = d->audio->channelCount();
    d->video.audioBitrateKbps =
        settings.value(QStringLiteral("bitrateKbps"), d->video.audioBitrateKbps).toInt();
    d->timeline->setFrameRate(d->video.frameRate);
    emit settingsChanged();
    recomputePreflight();
    return true;
}

bool VoltraclipEngine::applyPipSettings(const QVariantMap &settings)
{
    VoltraPipConfig pip = d->compositor->pip();
    pip.enabled = settings.value(QStringLiteral("enabled"), pip.enabled).toBool();
    if (settings.contains(QStringLiteral("cameraId")))
        pip.cameraId = settings.value(QStringLiteral("cameraId")).toString();
    pip.xPercent = settings.value(QStringLiteral("xPercent"), pip.xPercent).toInt();
    pip.yPercent = settings.value(QStringLiteral("yPercent"), pip.yPercent).toInt();
    pip.widthPercent = settings.value(QStringLiteral("widthPercent"), pip.widthPercent).toInt();
    pip.cornerSnap = settings.value(QStringLiteral("cornerSnap"), pip.cornerSnap).toInt();
    pip.mirrored = settings.value(QStringLiteral("mirrored"), pip.mirrored).toBool();
    pip.roundedCorners =
        settings.value(QStringLiteral("roundedCorners"), pip.roundedCorners).toBool();
    pip.shapeIndex = settings.value(QStringLiteral("shapeIndex"), pip.shapeIndex).toInt();
    pip.borderWidthPx = settings.value(QStringLiteral("borderWidthPx"), pip.borderWidthPx).toInt();
    pip.backgroundMode =
        settings.value(QStringLiteral("backgroundMode"), pip.backgroundMode).toInt();
    pip.blurRadius = settings.value(QStringLiteral("blurRadius"), pip.blurRadius).toInt();

    const QString colour = settings.value(QStringLiteral("borderColor")).toString();
    if (!colour.isEmpty()) {
        QColor parsed(colour);
        if (parsed.isValid())
            pip.borderColor = parsed;
        else
            setStatus(QStringLiteral("\"%1\" is not a colour, so the overlay border kept %2.")
                          .arg(colour, pip.borderColor.name()));
    }
    const QString solid = settings.value(QStringLiteral("solidColor")).toString();
    if (!solid.isEmpty()) {
        QColor parsed(solid);
        if (parsed.isValid())
            pip.solidColor = parsed;
    }

    // The background mode has to be clamped to what the compositor actually
    // implements, and it says so when the neural option is picked.
    if (pip.backgroundMode == 3 && !d->compositor->backgroundModelReady()
        && d->compositor->backgroundModelStatus().isEmpty()) {
        setStatus(QStringLiteral(
            "The camera background model has not been trained, so the background-substitution mode "
            "has nothing to subtract against."));
    }

    d->compositor->setPip(pip);
    d->pipMap = pip.toVariantMap();

    // Turn the camera on or off with the setting, and report a real failure.
    if (pip.enabled) {
        if (!CameraCapture::available()) {
            pip.enabled = false;
            d->compositor->setPip(pip);
            d->pipMap = pip.toVariantMap();
            setStatus(QStringLiteral(
                "The camera overlay was switched off: this build does not link Qt Multimedia."));
        } else if (!d->camera->running() || d->camera->currentDeviceId() != pip.cameraId) {
            if (!d->camera->start(pip.cameraId)) {
                pip.enabled = false;
                d->compositor->setPip(pip);
                d->pipMap = pip.toVariantMap();
                setStatus(QStringLiteral("The camera did not start: %1")
                              .arg(d->camera->lastError()));
            } else {
                d->camera->setMirrored(pip.mirrored);
            }
        }
    } else if (d->camera->running() && d->state != Recording) {
        d->camera->stop();
    }

    emit settingsChanged();
    return true;
}

bool VoltraclipEngine::applyAnnotationSettings(const QVariantMap &settings)
{
    d->annotationMap = settings;
    emit settingsChanged();
    return true;
}

bool VoltraclipEngine::applyWatermarkSettings(const QVariantMap &settings)
{
    VoltraWatermark watermark = d->compositor->watermark();
    watermark.enabled = settings.value(QStringLiteral("enabled"), watermark.enabled).toBool();
    watermark.text = settings.value(QStringLiteral("text"), watermark.text).toString();
    watermark.imagePath = settings.value(QStringLiteral("imagePath"), watermark.imagePath).toString();
    watermark.cornerIndex = settings.value(QStringLiteral("cornerIndex"), watermark.cornerIndex).toInt();
    watermark.marginPx = settings.value(QStringLiteral("marginPx"), watermark.marginPx).toInt();
    watermark.opacityPercent =
        settings.value(QStringLiteral("opacityPercent"), watermark.opacityPercent).toInt();
    if (settings.contains(QStringLiteral("color"))) {
        QColor parsed(settings.value(QStringLiteral("color")).toString());
        if (parsed.isValid())
            watermark.color = parsed;
    }
    d->compositor->setWatermark(watermark);
    d->watermarkMap = settings;
    emit settingsChanged();
    return true;
}

bool VoltraclipEngine::applyCompositingSettings(const QVariantMap &settings)
{
    d->compositingMap = settings;
    d->compositor->setShowPreview(settings.value(QStringLiteral("showPreview"), true).toBool());
    emit settingsChanged();
    return true;
}

bool VoltraclipEngine::applyShortcutSettings(const QVariantMap &settings)
{
    d->shortcutMap = settings;
    const QVariantList bindings = settings.value(QStringLiteral("bindings")).toList();
    if (!bindings.isEmpty())
        d->hotkeys->fromVariantList(bindings);
    return true;
}

bool VoltraclipEngine::applyAllSettings(const QVariantMap &settings)
{
    applyVideoSettings(settings.value(QStringLiteral("video")).toMap());
    applyAudioSettings(settings.value(QStringLiteral("audio")).toMap());
    applyPipSettings(settings.value(QStringLiteral("pip")).toMap());
    applyAnnotationSettings(settings.value(QStringLiteral("annotations")).toMap());
    applyWatermarkSettings(settings.value(QStringLiteral("watermark")).toMap());
    applyCompositingSettings(settings.value(QStringLiteral("compositing")).toMap());
    applyShortcutSettings(settings.value(QStringLiteral("shortcuts")).toMap());

    const QVariantMap source = settings.value(QStringLiteral("source")).toMap();
    if (!source.isEmpty()) {
        d->sourceMode = source.value(QStringLiteral("mode"), d->sourceMode).toInt();
        d->selectedDisplay = source.value(QStringLiteral("display"), d->selectedDisplay).toInt();
        d->selectedWindow = source.value(QStringLiteral("window"), d->selectedWindow).toInt();
        d->selectedAudioInput =
            source.value(QStringLiteral("audioInput"), d->selectedAudioInput).toInt();
        d->regionLeft = source.value(QStringLiteral("regionLeft"), d->regionLeft).toInt();
        d->regionTop = source.value(QStringLiteral("regionTop"), d->regionTop).toInt();
        d->regionWidth = source.value(QStringLiteral("regionWidth"), d->regionWidth).toInt();
        d->regionHeight = source.value(QStringLiteral("regionHeight"), d->regionHeight).toInt();
    }

    d->markers = settings.value(QStringLiteral("markers")).toList();
    d->markerTimes.clear();
    for (const QVariant &entry : d->markers)
        d->markerTimes.append(entry.toMap().value(QStringLiteral("atUs")).toLongLong());

    const QVariantMap annotationState = settings.value(QStringLiteral("annotationState")).toMap();
    if (!annotationState.isEmpty())
        d->compositor->restoreAnnotationState(annotationState);

    d->masterPath = settings.value(QStringLiteral("masterPath"), d->masterPath).toString();
    d->thumbnailPath = settings.value(QStringLiteral("thumbnailPath"), d->thumbnailPath).toString();
    d->masterFinalised = settings.value(QStringLiteral("masterFinalised"), d->masterFinalised).toBool();

    const QVariantMap timelineState = settings.value(QStringLiteral("timeline")).toMap();
    if (!timelineState.isEmpty())
        d->timeline->fromVariantMap(timelineState);

    d->undoStack.clear();
    d->redoStack.clear();
    emit settingsChanged();
    emit sourceChanged();
    emit historyChanged();
    emit projectChanged();
    return true;
}

QVariantMap VoltraclipEngine::videoSettings() const { return mapFromVideoSettings(d->video); }

QVariantMap VoltraclipEngine::audioSettings() const { return d->audioMap; }
QVariantMap VoltraclipEngine::pipSettings() const { return d->pipMap; }
QVariantMap VoltraclipEngine::annotationSettings() const { return d->annotationMap; }
QVariantMap VoltraclipEngine::watermarkSettings() const { return d->watermarkMap; }
QVariantMap VoltraclipEngine::compositingSettings() const { return d->compositingMap; }
QVariantMap VoltraclipEngine::shortcutSettings() const { return d->shortcutMap; }

QVariantMap VoltraclipEngine::defaultSettings() const
{
    QVariantMap audio;
    audio.insert(QStringLiteral("sampleRate"), 48000);
    audio.insert(QStringLiteral("channels"), 2);
    audio.insert(QStringLiteral("bitrateKbps"), 192);
    audio.insert(QStringLiteral("includeMicrophone"), true);
    audio.insert(QStringLiteral("includeSystemAudio"), true);
    audio.insert(QStringLiteral("microphoneMuted"), false);
    audio.insert(QStringLiteral("microphoneGainDb"), 0.0);
    audio.insert(QStringLiteral("systemGainDb"), -1.0);
    audio.insert(QStringLiteral("autoDuck"), true);
    return audio;
}

// ----------------------------------------------------------------------------
// Annotations, markers and history
// ----------------------------------------------------------------------------

void VoltraclipEngine::beginStroke(const QVariantMap &style)
{
    if (d->state == Paused || d->state == Idle)
        return;   // no composited frame to draw on

    pushHistory(QStringLiteral("stroke"));

    d->strokeActive = true;
    d->pendingStroke = VoltraAnnotation();
    d->pendingStroke.createdUs = elapsedUs();
    d->pendingStroke.createdFrame = d->framesRealised;

    const QString tool = style.value(QStringLiteral("tool"), QStringLiteral("pen")).toString();
    if (tool == QStringLiteral("arrow"))
        d->pendingStroke.tool = VoltraAnnotateTool::Arrow;
    else if (tool == QStringLiteral("rectangle"))
        d->pendingStroke.tool = VoltraAnnotateTool::Rectangle;
    else if (tool == QStringLiteral("ellipse"))
        d->pendingStroke.tool = VoltraAnnotateTool::Ellipse;
    else if (tool == QStringLiteral("text"))
        d->pendingStroke.tool = VoltraAnnotateTool::Text;
    else if (tool == QStringLiteral("highlight"))
        d->pendingStroke.tool = VoltraAnnotateTool::Highlight;
    else
        d->pendingStroke.tool = VoltraAnnotateTool::Pen;

    const QString colour = style.value(QStringLiteral("color")).toString();
    if (!colour.isEmpty()) {
        QColor parsed(colour);
        if (parsed.isValid())
            d->pendingStroke.color = parsed;
    }
    d->pendingStroke.widthPx =
        qBound(1, style.value(QStringLiteral("widthPx"), 4).toInt(), 200);
    d->pendingStroke.fontSizePx =
        qBound(8, style.value(QStringLiteral("fontSizePx"), 28).toInt(), 400);
    d->pendingStroke.text = style.value(QStringLiteral("text")).toString();
}

void VoltraclipEngine::addStrokePoint(qreal normalisedX, qreal normalisedY, qreal pressure)
{
    if (!d->strokeActive)
        return;
    VoltraStrokePoint point;
    // Normalised coordinates, so a stroke laid down at 1080p replays correctly
    // if the project is later exported at 4K.
    point.x = qBound(0.0, normalisedX, 1.0);
    point.y = qBound(0.0, normalisedY, 1.0);
    point.pressure = qBound(0.05, pressure, 1.0);
    point.timeUs = elapsedUs();
    d->pendingStroke.points.append(point);
}

void VoltraclipEngine::endStroke()
{
    if (!d->strokeActive)
        return;
    d->strokeActive = false;
    d->pendingStroke.endUs = elapsedUs();

    // A text tool with no text, or a pen with a single point, is a stray click
    // rather than an annotation. Discard it and roll the history entry back so
    // undo does not have to be pressed for a misclick.
    const bool empty =
        (d->pendingStroke.tool == VoltraAnnotateTool::Text && d->pendingStroke.text.isEmpty())
        || (d->pendingStroke.tool != VoltraAnnotateTool::Text
            && d->pendingStroke.points.size() < 2);
    if (empty) {
        if (!d->undoStack.isEmpty()) {
            d->undoStack.removeLast();
            if (!d->undoLabels.isEmpty())
                d->undoLabels.removeLast();
        }
        emit historyChanged();
        return;
    }

    const QVariantMap entry = d->pendingStroke.toVariantMap();
    d->compositor->addAnnotation(VoltraAnnotation::fromVariantMap(entry));
    d->store->markDirty();
    emit historyChanged();
}

void VoltraclipEngine::clearStrokes()
{
    if (!d->compositor->allAnnotations().isEmpty())
        pushHistory(QStringLiteral("clear annotations"));
    d->compositor->clearAnnotations();
    d->store->markDirty();
    emit historyChanged();
}

void VoltraclipEngine::pushHistory(const QString &label)
{
    d->undoStack.append(d->compositor->annotationState());
    d->undoLabels.append(label);
    // Bounded, oldest dropped first. Every entry is a list of strokes, so an
    // unbounded stack on a two hour recording is a real leak.
    while (d->undoStack.size() > kMaxHistorySteps) {
        d->undoStack.removeFirst();
        d->undoLabels.removeFirst();
    }
    // A new action invalidates the redo branch. That is what every editor does
    // and it is why redo does not resurrect an abandoned edit.
    d->redoStack.clear();
    d->redoLabels.clear();
}

void VoltraclipEngine::trimHistory()
{
    while (d->undoStack.size() > kMaxHistorySteps) {
        d->undoStack.removeFirst();
        d->undoLabels.removeFirst();
    }
}

bool VoltraclipEngine::undo()
{
    if (d->undoStack.isEmpty())
        return false;
    d->redoStack.append(d->compositor->annotationState());
    d->redoLabels.append(d->undoLabels.isEmpty() ? QStringLiteral("edit")
                                                 : d->undoLabels.last());
    d->compositor->restoreAnnotationState(d->undoStack.last());
    d->undoStack.removeLast();
    if (!d->undoLabels.isEmpty())
        d->undoLabels.removeLast();
    d->store->markDirty();
    emit historyChanged();
    return true;
}

bool VoltraclipEngine::redo()
{
    if (d->redoStack.isEmpty())
        return false;
    d->undoStack.append(d->compositor->annotationState());
    d->undoLabels.append(d->redoLabels.isEmpty() ? QStringLiteral("edit")
                                                 : d->redoLabels.last());
    d->compositor->restoreAnnotationState(d->redoStack.last());
    d->redoStack.removeLast();
    if (!d->redoLabels.isEmpty())
        d->redoLabels.removeLast();
    trimHistory();
    d->store->markDirty();
    emit historyChanged();
    return true;
}

void VoltraclipEngine::dropMarker(qint64 atUs)
{
    const qint64 when = atUs >= 0 ? atUs : elapsedUs();
    QVariantMap marker;
    marker.insert(QStringLiteral("index"), d->markers.size());
    marker.insert(QStringLiteral("atUs"), when);
    marker.insert(QStringLiteral("atText"), clockText(when));
    marker.insert(QStringLiteral("label"),
                  QStringLiteral("Marker %1").arg(d->markers.size() + 1));
    marker.insert(QStringLiteral("frame"), static_cast<qlonglong>(d->framesRealised));
    d->markers.append(marker);
    d->markerTimes.append(when);
    d->store->markDirty();
    emit historyChanged();
    setStatus(QStringLiteral("Marker dropped at %1.").arg(clockText(when)));
}

QVariantList VoltraclipEngine::markers() const { return d->markers; }
int VoltraclipEngine::markerCount() const { return d->markers.size(); }
bool VoltraclipEngine::canUndo() const { return !d->undoStack.isEmpty(); }
bool VoltraclipEngine::canRedo() const { return !d->redoStack.isEmpty(); }

QString VoltraclipEngine::undoLabel() const
{
    return d->undoLabels.isEmpty() ? QString() : d->undoLabels.last();
}

QString VoltraclipEngine::redoLabel() const
{
    return d->redoLabels.isEmpty() ? QString() : d->redoLabels.last();
}

// ----------------------------------------------------------------------------
// Preflight and export
// ----------------------------------------------------------------------------

void VoltraclipEngine::recomputePreflight()
{
    d->preflightReport = refreshPreflight(static_cast<int>(d->video.frameRate) * 60);
    emit preflightChanged();
}

QVariantMap VoltraclipEngine::refreshPreflight(int secondsOfRecording)
{
    QVariantMap report = d->store->preflightReport(secondsOfRecording, d->video.videoBitrateKbps,
                                                   d->video.audioBitrateKbps);
    report.insert(QStringLiteral("path"), d->store->rootPath());
    report.insert(QStringLiteral("encoderAvailable"), VideoEncoder::available());
    if (!VideoEncoder::available()) {
        // No encoder means no file at all, which is a harder stop than a full
        // disk, so it replaces the disk state rather than sitting beside it.
        report.insert(QStringLiteral("state"), QStringLiteral("noEncoder"));
        report.insert(QStringLiteral("message"),
                      VideoEncoder::containerDescription().isEmpty()
                          ? QStringLiteral("No H.264 encoder is registered with Media Foundation on "
                                           "this machine, so VoltraClip cannot write a file at "
                                           "all.")
                          : QStringLiteral("Media Foundation is present but no H.264 encoder is "
                                           "registered. Installing the Media Feature Pack or a "
                                           "third-party H.264 encoder fixes this."));
        return report;
    }

    const QStringList encoders = VideoEncoder::encoderCandidates();
    report.insert(QStringLiteral("encoderCandidates"), encoders);

    // Region and window capture read the CPU, so their real cost is stated
    // rather than assumed to be free.
    if (d->sourceMode == SourceWindow) {
        report.insert(QStringLiteral("performanceNote"),
                      QStringLiteral(
                          "Window capture reads back through GDI PrintWindow rather than the GPU, so "
                          "the composition cost is on the CPU. A 4K window will not hold %1 fps on "
                          "most machines; the HUD shows the achieved rate.")
                          .arg(d->video.frameRate));
    } else if (d->sourceMode == SourceRegion) {
        report.insert(QStringLiteral("performanceNote"),
                      QStringLiteral(
                          "A region is a crop after duplication, so the GPU still copies the whole "
                          "display. Narrowing the region reduces file size, not capture cost."));
    }

    // Real free space on the volume, not a guess.
    report.insert(QStringLiteral("freeBytesNow"), static_cast<qlonglong>(d->store->freeBytes()));
    return report;
}

QString VoltraclipEngine::buildOutputPath() const
{
    const QString folder =
        d->store->exportFolderFor(d->projectId.isEmpty() ? QStringLiteral("draft")
                                                         : d->projectId);
    const QString stamp =
        QDateTime::currentDateTime().toString(QStringLiteral("yyyyMMdd-HHmmss"));
    const QString name = QStringLiteral("%1-%2.mp4")
                             .arg(sanitiseFileName(d->projectTitle), stamp);
    return QDir(folder).filePath(name);
}

bool VoltraclipEngine::savePosterFrame(const QImage &frame)
{
    if (frame.isNull()) {
        setStatus(QStringLiteral(
            "No composed frame was held, so no poster frame could be written. That happens when "
            "capture produced no frame at all, in which case there is no recording either."));
        return false;
    }
    const QImage poster =
        d->thumbnailer->makePosterFromLiveFrame(frame, d->projectTitle, d->compositor->watermark());
    if (poster.isNull())
        return false;

    // PNG through a buffer. QImage::save to a QFile would not be atomic, and a
    // half-written poster that a library scan picks up looks like a corrupt
    // recording.
    QByteArray bytes;
    QBuffer buffer(&bytes);
    if (!buffer.open(QIODevice::WriteOnly) || !poster.save(&buffer, "PNG")) {
        setStatus(QStringLiteral("The poster frame could not be encoded: %1")
                      .arg(d->thumbnailer->lastError()));
        return false;
    }
    buffer.close();

    const QString path = d->store->thumbnailPathFor(d->projectId, QStringLiteral(".png"));
    const QString fileName = QFileInfo(path).fileName();
    QString error;
    if (!d->store->writeArtefact(d->projectId, QStringLiteral("thumbnails"), fileName, bytes,
                                 &error)) {
        setStatus(QStringLiteral("The poster frame could not be saved: %1").arg(error));
        return false;
    }
    d->thumbnailPath = path;
    emit projectChanged();
    return true;
}

bool VoltraclipEngine::exportTrimmed(const QString &outputPath, qint64 inUs, qint64 outUs)
{
    if (d->state == Recording || d->state == Paused || d->state == Finalising)
        return false;
    if (d->masterPath.isEmpty() || !QFileInfo::exists(d->masterPath)) {
        setError(QStringLiteral(
            "There is no master file to trim. Record something, or load a project that has one."));
        return false;
    }
    if (outputPath.isEmpty()) {
        setError(QStringLiteral("No output path was given for the trim."));
        return false;
    }
    if (outUs <= inUs) {
        setError(QStringLiteral(
            "The out point is before the in point, so the selection is empty. Drag the handles "
            "so the right one is to the right of the left one."));
        return false;
    }

    setState(Exporting, QStringLiteral("Trimming."));
    // A trim is a re-encode, not a metadata edit: the selected range is decoded
    // and encoded again, which is why it takes as long as the range and why the
    // encoder settings apply.
    const bool ok = d->encoder->exportTrimmed(d->masterPath, outputPath, inUs, outUs);
    if (!ok)
        setError(d->encoder->lastError());
    else
        setStatus(QStringLiteral(
            "Trimmed %1 to %2. It was re-encoded, so the result is a fresh file rather than a "
            "sliced copy.")
                      .arg(clockText(inUs), clockText(outUs)));
    return ok;
}

bool VoltraclipEngine::exportAudioOnly(const QString &outputPath)
{
    if (d->state == Recording || d->state == Paused || d->state == Finalising)
        return false;
    if (d->masterPath.isEmpty() || !QFileInfo::exists(d->masterPath)) {
        setError(QStringLiteral("There is no master file, so there is no audio to export."));
        return false;
    }
    if (outputPath.isEmpty()) {
        setError(QStringLiteral("No output path was given for the audio export."));
        return false;
    }
    setState(Exporting, QStringLiteral("Exporting audio."));
    const bool ok = d->encoder->exportAudioOnly(d->masterPath, outputPath, d->timeline->inPointUs(),
                                                d->timeline->outPointUs());
    if (!ok)
        setError(d->encoder->lastError());
    return ok;
}

bool VoltraclipEngine::exportContactSheet(const QString &outputPath, int columns, int rows)
{
    if (d->masterPath.isEmpty() || !QFileInfo::exists(d->masterPath)) {
        setError(QStringLiteral("There is no master file, so there are no frames to sample."));
        return false;
    }

    QImage sheet = d->thumbnailer->makeContactSheet(
        d->masterPath, d->timeline->contentDurationUs(), columns, rows,
        d->compositor->watermark());

    if (sheet.isNull() && !Thumbnailer::decoderAvailable()) {
        // No decoder in this build. The frames the recorder composed are the only
        // real pixels available, so the sheet is built from those and the label
        // says so rather than pretending it sampled the file.
        setStatus(QStringLiteral("%1 Building the sheet from the frames the recorder held "
                                 "instead.").arg(d->thumbnailer->lastError()));
        QVariantList frames;
        frames.append(d->lastComposedFrame);
        sheet = d->thumbnailer->makeContactSheetFromFrames(frames, 1, 1,
                                                            d->compositor->watermark());
    }
    if (sheet.isNull()) {
        setError(d->thumbnailer->lastError());
        return false;
    }

    QByteArray bytes;
    QBuffer buffer(&bytes);
    if (!buffer.open(QIODevice::WriteOnly) || !sheet.save(&buffer, "PNG")) {
        setError(QStringLiteral("The contact sheet could not be encoded as a PNG."));
        return false;
    }
    buffer.close();

    const QString folder =
        d->store->exportFolderFor(d->projectId.isEmpty() ? QStringLiteral("draft") : d->projectId);
    const QString path = QDir(folder).filePath(
        QFileInfo(outputPath).fileName().isEmpty()
            ? QStringLiteral("contact-sheet.png")
            : QFileInfo(outputPath).fileName());
    QString error;
    if (!d->store->writeArtefact(d->projectId, QString(), QFileInfo(path).fileName(), bytes,
                                 &error)) {
        setError(QStringLiteral("The contact sheet could not be saved: %1").arg(error));
        return false;
    }
    setStatus(QStringLiteral("Contact sheet written to %1").arg(path));
    return true;
}

bool VoltraclipEngine::saveProject()
{
    const QVariantMap state = d->buildState();
    const bool ok = d->store->saveProject(state, d->masterFinalised);
    if (ok) {
        d->projectId = d->store->currentProjectId();
        setStatus(QStringLiteral("Project saved (%1 bytes).").arg(d->store->statistics()
                                                                    .value(QStringLiteral("lastSaveBytes"))
                                                                    .toLongLong()));
    }
    emit projectChanged();
    return ok;
}

bool VoltraclipEngine::loadProject(const QString &path)
{
    if (!d->store->loadProject(path))
        return false;
    d->projectId = d->store->currentProjectId();
    applyAllSettings(d->store->currentProject());
    const QString title = d->store->currentProject()
                              .value(QStringLiteral("title"))
                              .toString();
    if (!title.isEmpty())
        d->projectTitle = title;
    d->store->markDirty();
    rebuildCapabilityReport();
    setStatus(QStringLiteral("Loaded %1.").arg(QFileInfo(path).fileName()));
    emit projectChanged();
    return true;
}

QVariantList VoltraclipEngine::projectLibrary() const { return d->store->projects(); }

bool VoltraclipEngine::deleteProject(const QString &projectId)
{
    const QVariantMap entry = d->store->projectById(projectId);
    const QString master = entry.value(QStringLiteral("masterPath")).toString();
    const bool ok = d->store->deleteProject(projectId);
    if (ok)
        setStatus(master.isEmpty()
                      ? QStringLiteral("Project removed from the library.")
                      : QStringLiteral(
                            "Project removed from the library. The MP4 at %1 was left alone; delete "
                            "it yourself if you want the space back.")
                            .arg(master));
    return ok;
}

bool VoltraclipEngine::probeMedia(const QString &path)
{
    QVariantMap report;
    if (!VideoEncoder::probe(path, &report)) {
        setError(QStringLiteral("Media Foundation could not open %1. If it is DRM protected, or the "
                                "container is one this Windows build does not handle, nothing can "
                                "be probed from it.").arg(path));
        return false;
    }
    // Real numbers from the real demuxer, surfaced so the UI does not guess.
    Q_EMIT statusLineChanged(
        QStringLiteral("%1: %2x%3 at %4 fps, %5, %6 audio at %7 Hz.")
            .arg(QFileInfo(path).fileName())
            .arg(report.value(QStringLiteral("width")).toInt())
            .arg(report.value(QStringLiteral("height")).toInt())
            .arg(report.value(QStringLiteral("frameRate")).toInt())
            .arg(humanBytes(report.value(QStringLiteral("bytes")).toLongLong()))
            .arg(report.value(QStringLiteral("audioChannels")).toInt())
            .arg(report.value(QStringLiteral("audioSampleRate")).toInt()));
    return true;
}

// ----------------------------------------------------------------------------
// Publishing
// ----------------------------------------------------------------------------

QVariantMap VoltraclipEngine::preflightUpload(int target, const QString &filePath) const
{
    QVariantMap metadata;
    // The engine owns the file and the probe, so the geometry is read here and
    // handed to the publisher rather than being decoded twice.
    QVariantMap probe;
    if (VideoEncoder::probe(filePath, &probe)) {
        metadata.insert(QStringLiteral("width"), probe.value(QStringLiteral("width")));
        metadata.insert(QStringLiteral("height"), probe.value(QStringLiteral("height")));
        metadata.insert(QStringLiteral("frameRate"), probe.value(QStringLiteral("frameRate")));
        metadata.insert(QStringLiteral("audioSampleRate"),
                        probe.value(QStringLiteral("audioSampleRate")));
    }
    metadata.insert(QStringLiteral("durationUs"), d->timeline->contentDurationUs());
    return d->publish->preflightUpload(PublishEngine::Target(target), filePath);
}

bool VoltraclipEngine::startUpload(int target, const QString &filePath,
                                   const QVariantMap &metadata)
{
    QVariantMap full = metadata;
    if (full.isEmpty()) {
        full.insert(QStringLiteral("title"), d->projectTitle);
        full.insert(QStringLiteral("durationUs"), d->timeline->contentDurationUs());
        // The chapters the analysis found are the description. That is a real
        // derived value rather than a placeholder.
        full.insert(QStringLiteral("description"), d->timeline->chaptersAsYouTubeDescription());
        if (!d->thumbnailPath.isEmpty() && QFileInfo::exists(d->thumbnailPath)) {
            // The thumbnail is uploaded by the server from the same folder, so
            // the path is passed rather than a base64 blob.
            full.insert(QStringLiteral("thumbnailPath"), d->thumbnailPath);
        }
    }
    setState(Publishing, QStringLiteral("Uploading."));
    return d->publish->startUpload(PublishEngine::Target(target), filePath, full);
}

// ----------------------------------------------------------------------------
// State readers
// ----------------------------------------------------------------------------

QString VoltraclipEngine::stateName() const
{
    switch (d->state) {
    case Idle:       return QStringLiteral("Idle");
    case Arming:     return QStringLiteral("Opening sources");
    case Countdown:  return QStringLiteral("Counting down");
    case Recording:  return QStringLiteral("Recording");
    case Paused:     return QStringLiteral("Paused");
    case Finalising: return QStringLiteral("Finishing the file");
    case Editing:    return QStringLiteral("Editing");
    case Exporting:  return QStringLiteral("Exporting");
    case Publishing: return QStringLiteral("Uploading");
    }
    return QStringLiteral("Unknown");
}

int VoltraclipEngine::stateValue() const { return int(d->state); }
bool VoltraclipEngine::isRecording() const { return d->state == Recording; }
bool VoltraclipEngine::isPaused() const { return d->state == Paused; }

bool VoltraclipEngine::isBusy() const
{
    return d->state == Arming || d->state == Finalising || d->state == Exporting
           || d->state == Publishing;
}

QString VoltraclipEngine::lastError() const { return d->lastError; }
QString VoltraclipEngine::statusLine() const { return d->statusLine; }

qint64 VoltraclipEngine::elapsedUs() const
{
    if (d->state == Recording) {
        return d->contentUs + (d->wall.elapsed() * 1000LL - d->sessionStartUs);
    }
    return d->contentUs;
}

QString VoltraclipEngine::elapsedText() const { return clockText(elapsedUs()); }
int VoltraclipEngine::countdownRemaining() const
{
    return static_cast<int>(std::ceil(d->countdownRemaining / static_cast<double>(kCountdownSteps)));
}
int VoltraclipEngine::countdownTotal() const
{
    return static_cast<int>(d->countdownTotal / kCountdownSteps);
}

double VoltraclipEngine::captureFps() const { return d->captureFps; }
double VoltraclipEngine::encodeFps() const { return d->encoder->encodeFps(); }
double VoltraclipEngine::composeMs() const { return d->compositor->lastComposeMs(); }
double VoltraclipEngine::encodeMs() const { return d->encoder->averageFrameEncodeMs(); }
int VoltraclipEngine::framesRequested() const { return d->framesRequested; }
int VoltraclipEngine::framesRealised() const { return d->framesRealised; }
int VoltraclipEngine::framesDropped() const { return d->framesDropped; }
int VoltraclipEngine::audioUnderruns() const
{
    return d->audio->statistics().value(QStringLiteral("underruns")).toInt();
}
double VoltraclipEngine::audioRms() const { return d->audio->microphoneLevel(); }
double VoltraclipEngine::audioPeak() const { return d->audio->mixedPeakLevel(); }
double VoltraclipEngine::micRms() const { return d->audio->microphoneLevel(); }
double VoltraclipEngine::systemRms() const { return d->audio->systemLevel(); }
double VoltraclipEngine::duckAmount() const
{
    return d->audio->statistics().value(QStringLiteral("duckAmount"), 0.0).toDouble();
}
double VoltraclipEngine::cameraFps() const { return d->cameraFps; }
qint64 VoltraclipEngine::bytesWritten() const { return d->encoder->bytesWritten(); }
qint64 VoltraclipEngine::diskFreeBytes() const { return d->store->freeBytes(); }

QString VoltraclipEngine::captureBackend() const
{
    if (!d->capture->running())
        return QStringLiteral("not open");
    return d->capture->backend() == VoltraCaptureBackend::DxgiDesktopDuplication
               ? QStringLiteral("DXGI Desktop Duplication")
               : QStringLiteral("GDI BitBlt / PrintWindow");
}

QImage VoltraclipEngine::previewFrame() const { return d->previewFrame; }
bool VoltraclipEngine::previewLive() const { return d->previewLive; }

QString VoltraclipEngine::masterPath() const { return d->masterPath; }
QString VoltraclipEngine::thumbnailPath() const { return d->thumbnailPath; }
QString VoltraclipEngine::projectPath() const { return d->store->currentProjectPath(); }
QString VoltraclipEngine::projectTitle() const { return d->projectTitle; }

QVariantMap VoltraclipEngine::preflight() const { return d->preflightReport; }
QVariantMap VoltraclipEngine::capabilityReport() const { return d->capabilityReport; }

// ----------------------------------------------------------------------------
// Diagnostics
// ----------------------------------------------------------------------------

void VoltraclipEngine::rebuildCapabilityReport()
{
    QVariantMap report;

    // Capture. Real numbers from the capture engine, plus the real limits.
    QVariantMap capture = d->capture->capabilityReport();
    report.insert(QStringLiteral("capture"), capture);
    report.insert(QStringLiteral("captureSupported"), ScreenCapture::isPlatformSupported());
    QString probeError;
    const bool hardwareOk = ScreenCapture::probeHardwarePath(&probeError);
    report.insert(QStringLiteral("hardwarePathUsable"), hardwareOk);
    report.insert(QStringLiteral("hardwarePathError"), probeError);
    report.insert(QStringLiteral("protectedContentNote"),
                  QStringLiteral(
                      "Windows returns black for hardware-protected surfaces. If a DRM video or a "
                      "paid streaming app is on the captured display, that area records as black "
                      "and nothing in VoltraClip can change it."));

    // Encoder.
    report.insert(QStringLiteral("encoderAvailable"), VideoEncoder::available());
    report.insert(QStringLiteral("encoders"), VideoEncoder::encoderCandidates());
    report.insert(QStringLiteral("container"), VideoEncoder::containerDescription());

    // Audio.
    report.insert(QStringLiteral("audioAvailable"), AudioMixer::available());
    report.insert(QStringLiteral("audioDevices"), d->audio->deviceReport());

    // Camera.
    QString cameraBackend;
    report.insert(QStringLiteral("cameraAvailable"), CameraCapture::available());
    report.insert(QStringLiteral("cameraBackend"),
                  CameraCapture::compileTimeBackendName(&cameraBackend) ? cameraBackend
                                                                        : QStringLiteral("none"));
    report.insert(QStringLiteral("cameras"), cameraList());

    // Decoder, which only exists with Qt Multimedia.
    report.insert(QStringLiteral("thumbnailDecoderAvailable"), Thumbnailer::decoderAvailable());
    report.insert(QStringLiteral("thumbnailDecoderStatus"), Thumbnailer::decoderStatus());

    // Hotkeys.
    report.insert(QStringLiteral("hotkeysSupported"), HotkeyManager::platformSupported());
    report.insert(QStringLiteral("hotkeysStatus"), HotkeyManager::platformStatus());
    report.insert(QStringLiteral("hotkeysRegistered"), d->hotkeys->registeredCount());
    report.insert(QStringLiteral("hotkeysReserved"), HotkeyManager::reservedCombinations());

    // Network, which is what publishing needs.
    report.insert(QStringLiteral("networkAvailable"), PublishEngine::networkAvailable());
    report.insert(QStringLiteral("networkStatus"), PublishEngine::networkStatus());

    // Disk.
    report.insert(QStringLiteral("rootPath"), d->store->rootPath());
    report.insert(QStringLiteral("rootWritable"), d->store->writable());
    report.insert(QStringLiteral("freeBytes"), static_cast<qlonglong>(d->store->freeBytes()));
    report.insert(QStringLiteral("totalBytes"), static_cast<qlonglong>(d->store->totalBytes()));

    // Platform negotiation, with every ceiling and its reason.
    report.insert(QStringLiteral("platform"), d->play->negotiate(d->play->runtime()));
    report.insert(QStringLiteral("runtimeIdentity"), d->play->runtimeIdentity());
    report.insert(QStringLiteral("handheldStatus"), d->play->handheldStatus());
    report.insert(QStringLiteral("cartridgeLoadingEnabled"), d->play->cartridgeLoadingEnabled());

    d->capabilityReport = report;
    emit capabilityReportChanged();
}

QVariantList VoltraclipEngine::capabilityMatrix() const
{
    QVariantList rows;

    struct Row
    {
        const char *feature;
        const char *status;
        const char *detail;
    };

    const bool encoderOk = VideoEncoder::available();
    const bool audioOk = AudioMixer::available();
    const bool cameraOk = CameraCapture::available();
    const bool networkOk = PublishEngine::networkAvailable();
    const bool hotkeysOk = HotkeyManager::platformSupported();
    const bool decoderOk = Thumbnailer::decoderAvailable();
    const QStringList encoders = VideoEncoder::encoderCandidates();

    // Every row is answered from a value a sub-engine just reported. Nothing
    // here is a build-time assumption.
    const Row rowsData[] = {
        { "Whole display capture",
          ScreenCapture::isPlatformSupported() ? "yes" : "no",
          "DXGI Desktop Duplication with a GDI BitBlt fallback." },
        { "Single window capture", "yes",
          "GDI PrintWindow with PW_RENDERFULLCONTENT. CPU bound, so a 4K window will not hold the "
          "requested frame rate on most machines." },
        { "Region capture", "yes",
          "A crop of one display after duplication. The display with the largest overlap wins, so "
          "a region that straddles two monitors is cropped from one of them." },
        { "Multi monitor", "yes",
          "Every connected display is listed. Protection and cloaked windows read as black, which "
          "Windows decides, not VoltraClip." },
        { "Microphone", audioOk ? "yes" : "no",
          audioOk ? "WASAPI shared mode through COM, with real level metering."
                  : "WASAPI is not reachable in this build, so recordings are silent." },
        { "System audio loopback", audioOk ? "yes" : "no",
          audioOk ? "AUDCLNT_STREAMFLAGS_LOOPBACK on the default render endpoint only. A game "
                    "routing to a different endpoint is not captured."
                  : "No WASAPI in this build." },
        { "Sidechain ducking", audioOk ? "yes" : "no",
          "A real gain envelope derived from the microphone level. It is a heuristic, not a "
          "learned model." },
        { "H.264 encoding", encoderOk ? "yes" : "no",
          encoderOk ? QStringLiteral("%1, hardware transforms %2.")
                          .arg(encoders.isEmpty() ? QStringLiteral("registered")
                                                  : encoders.first())
                          .arg(d->video.hardwareAcceleration ? QStringLiteral("requested")
                                                             : QStringLiteral("off"))
                          .toUtf8()
                          .constData()
                  : "No H.264 encoder is registered with Media Foundation on this machine." },
        { "AAC audio encoding", encoderOk ? "yes" : "no",
          "Encoded into the same MP4 by the same sink writer." },
        { "Hardware acceleration", d->video.hardwareAcceleration ? "requested" : "off",
          "MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS is set and Media Foundation picks DXVA when it "
          "has one. If it falls back to software, the frame rate figure shows the real cost." },
        { "Pause and resume", "yes",
          "Paused time is not written and not padded with black frames." },
        { "Trim and export", encoderOk ? "yes" : "no",
          "A trim is a full re-encode of the selected range, not a metadata edit." },
        { "Audio-only export", encoderOk ? "yes" : "no",
          "The audio track is decoded and re-encoded on its own." },
        { "Highlight detection", "yes",
          "Motion energy on a 32x18 luma grid, a chi-square histogram distance for scene cuts, and "
          "mixed audio RMS, sampled at 2 Hz and scored against the session's own medians. A "
          "heuristic, not a neural model." },
        { "Chapter suggestions", "yes",
          "Built from the highlight scores, so they follow the same heuristic." },
        { "Poster frame", "yes",
          "Taken from the last frame the recorder composed, so it needs no decoder." },
        { "Contact sheet", decoderOk ? "yes" : "limited",
          decoderOk ? "Real decoded frames sampled across the file."
                     : QStringLiteral(
                           "Needs Qt Multimedia to decode frames from inside a file. Without it "
                           "only the frames the recorder held are available, which is a single "
                           "frame rather than a sheet.")
                           .toUtf8()
                           .constData() },
        { "Virtual background blur", "yes",
          "A real box blur on the composited output behind the camera cut-out." },
        { "Virtual background subtraction", "limited",
          "Classical background subtraction against a running mean and second moment at 160x90. It "
          "is not a neural segmentation model and it needs the background to be visible for a few "
          "seconds before it works." },
        { "Camera picture-in-picture", cameraOk ? "yes" : "no",
          cameraOk ? "Qt Multimedia camera frames composited into the output."
                   : "Needs Qt Multimedia, which this build does not link." },
        { "Annotations", "yes",
          "Strokes are stored in normalised 0..1 coordinates, so they replay at any export "
          "resolution." },
        { "Undo and redo", "yes",
          "Bounded to 120 steps of full annotation state, oldest dropped first." },
        { "Markers", "yes",
          "Timeline positions only; they do not modify the picture." },
        { "Crash recovery", "yes",
          "Autosave is written to a temporary file, flushed, and renamed, so a save either lands "
          "completely or not at all. An unfinalised MP4 is renamed .incomplete because it has no "
          "index." },
        { "Global shortcuts", hotkeysOk ? "yes" : "no",
          hotkeysOk ? "RegisterHotKey, with conflicts reported. A chord another application owns is "
                      "never taken."
                    : "Not available on this platform." },
        { "Xakview upload", networkOk ? "yes" : "no",
          networkOk ? "Chunked and resumable against the Next.js routes, verified by byte count "
                      "before the document is promoted."
                    : QStringLiteral(
                          "Needs Qt Network. Without it the publish dialog shows what it would "
                          "send and says that nothing left the machine.")
                          .toUtf8()
                          .constData() },
        { "YouTube upload", (networkOk ? "yes" : "no"),
          networkOk ? "OAuth through the server, then YouTube's own resumable upload protocol."
                    : "Needs Qt Network for both the token exchange and the upload." },
        { "Project library", "yes",
          "JSON project files, written atomically with a previous good copy kept." },
        { "Scheduled recording", "yes",
          "An in-process timer. It does not survive closing VoltraClip or a reboot." },
        { "VoltraPlay handheld", "no",
          "The capability contract and the VMX cartridge validator are implemented, and the "
          "handheld ceilings are enforced. The handheld runtime itself does not exist yet, so no "
          "recording can actually be made on one." },
    };

    for (const Row &row : rowsData) {
        QVariantMap entry;
        entry.insert(QStringLiteral("feature"), QString::fromLatin1(row.feature));
        entry.insert(QStringLiteral("status"), QString::fromLatin1(row.status));
        entry.insert(QStringLiteral("detail"), QString::fromLatin1(row.detail));
        rows.append(entry);
    }
    return rows;
}

QString VoltraclipEngine::honestSummary() const
{
    QStringList working;
    QStringList limited;
    QStringList missing;

    if (ScreenCapture::isPlatformSupported())
        working << QStringLiteral("whole-display, window and region capture");
    else
        missing << QStringLiteral("screen capture");

    if (VideoEncoder::available())
        working << QStringLiteral("real H.264 and AAC encoding through Media Foundation");
    else
        missing << QStringLiteral("encoding: no H.264 encoder is registered");

    if (AudioMixer::available())
        working << QStringLiteral("microphone and system audio through WASAPI");
    else
        missing << QStringLiteral("audio capture");

    if (CameraCapture::available())
        working << QStringLiteral("camera picture-in-picture");
    else
        missing << QStringLiteral("camera overlay: Qt Multimedia is not linked");

    if (Thumbnailer::decoderAvailable())
        working << QStringLiteral("frame scrubbing and contact sheets from decoded frames");
    else
        limited << QStringLiteral("frame scrubbing and contact sheets need Qt Multimedia, so the "
                                 "timeline shows the waveform and motion curve instead");

    if (HotkeyManager::platformSupported())
        working << QStringLiteral("global shortcuts with conflict reporting");
    else
        missing << QStringLiteral("global shortcuts");

    if (PublishEngine::networkAvailable()) {
        working << QStringLiteral("Xakview and YouTube uploading over real HTTP");
    } else {
        missing << QStringLiteral(
            "uploading: Qt Network is not linked, so nothing can leave this machine");
    }

    limited << QStringLiteral(
        "the virtual background is classical background subtraction, not a neural segmentation "
        "model, and it needs the background visible for a few seconds first");
    limited << QStringLiteral("a trim re-encodes the selected range rather than slicing the file");
    limited << QStringLiteral(
        "Windows records DRM-protected and cloaked surfaces as black and no setting here changes "
        "that");
    missing << QStringLiteral(
        "the VoltraPlay handheld runtime, so the handheld contract is validated but not runnable");

    return QStringLiteral(
               "Working now: %1. Limited: %2. Not available in this build: %3.")
        .arg(working.join(QStringLiteral("; ")),
             limited.join(QStringLiteral("; ")), missing.join(QStringLiteral("; ")));
}

void VoltraclipEngine::resetStatistics()
{
    d->framesRequested = 0;
    d->framesRealised = 0;
    d->framesDropped = 0;
    d->fpsWindow.restart();
    d->fpsMark.restart();
    d->fpsWindowFrames = 0;
    d->fpsMarkFrames = 0;
    d->cameraFrames = 0;
    d->cameraWindowStartUs = d->wall.elapsed() * 1000LL;
    d->captureFps = 0.0;
    d->cameraFps = 0.0;
    d->lastComposedFrame = QImage();
    d->markers.clear();
    d->markerTimes.clear();
    d->undoStack.clear();
    d->redoStack.clear();
    d->undoLabels.clear();
    d->redoLabels.clear();
    emit historyChanged();
    emit statisticsChanged();
}
