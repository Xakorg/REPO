#ifndef VOLTRACLIP_TYPES_H
#define VOLTRACLIP_TYPES_H

// ----------------------------------------------------------------------------
// VoltraClip - shared value types
// ----------------------------------------------------------------------------
// Every engine in the Voltraclip app includes this header. It intentionally
// holds no logic and no platform includes so it can be pulled into any engine
// without dragging in COM or Media Foundation.
//
// The enums below are mirrored one-for-one into QML by VoltraclipEngine, which
// exposes them as integer properties plus a helper that turns an enum into its
// human readable label. QML never guesses a number: it asks the engine.
// ----------------------------------------------------------------------------

#include <QByteArray>
#include <QColor>
#include <QDateTime>
#include <QMetaType>
#include <QRect>
#include <QSize>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>

// ============================================================================
// Enumerations
// ============================================================================

// How the compositor obtains the primary (screen) source.
enum class VoltraSourceKind {
    Unknown = 0,
    WholeDisplay,   // every pixel of one physical monitor
    Window,         // a single top-level window, tracked or one-shot
    Region          // an arbitrary rectangle, possibly spanning monitors
};

// What the platform was actually able to give us for the active session.
enum class VoltraCaptureBackend {
    None = 0,
    DxgiDesktopDuplication,   // IDXGIOutputDuplication, Windows 8+
    BitBltWindow,             // PrintWindow / BitBlt fallback, Windows XP+
    Unsupported               // no real capture path on this platform
};

// Top level recorder state machine.
enum class VoltraSessionState {
    Idle = 0,
    Preflight,     // checking disk, devices, encoder
    Countdown,
    Recording,
    Paused,
    Finalising,    // flushing the sink writer
    Exporting,     // re-muxing for trim / audio-only
    Failed
};

// Annotation tool held by the Compositor and driven from the QML toolbar.
enum class VoltraAnnotateTool {
    None = 0,
    Pen,
    Highlighter,
    Arrow,
    Rectangle,
    Ellipse,
    Text,
    Blur          // pixelate patch over a region
};

// Publish destinations. A cross-publish simply sets both bits.
enum class VoltraPublishTarget {
    None    = 0,
    Xakview = 0x1,
    YouTube = 0x2
};
Q_DECLARE_FLAGS(VoltraPublishTargets, VoltraPublishTarget)
Q_DECLARE_OPERATORS_FOR_FLAGS(VoltraPublishTargets)

// How the encoder emits frame timing.
enum class VoltraFramePacing {
    Constant = 0,   // CFR, fixed 1/fps cadence
    Variable       // VFR, one sample per captured frame
};

// Visibility a recording is published with. Xakview stores the string form.
enum class VoltraVisibility {
    Private = 0,
    Unlisted,
    Public
};

// The exact reason a session cannot start. Surfaced verbatim in the UI.
enum class VoltraBlockReason {
    None = 0,
    UnsupportedPlatform,
    NoCaptureSource,
    NoFreeDiskSpace,
    EncoderUnavailable,
    EncoderInitFailed,
    CameraUnavailable,
    MicrophoneUnavailable,
    OutputPathNotWritable,
    SessionAlreadyRunning
};

// ============================================================================
// Geometry and device descriptors
// ============================================================================

struct VoltraDisplayInfo
{
    int index = -1;              // stable index into the enumerated list
    QString name;                // e.g. "\\.\DISPLAY1"
    QString friendlyName;        // e.g. "Generic PnP Monitor"
    QRect geometry;              // virtual-desktop coordinates, DIPs
    QSize nativePixelSize;       // panel resolution
    int refreshRate = 60;        // Hz, from EnumDisplaySettingsEx
    bool isPrimary = false;
    // Windows 10 1803+ hardware protection. We ask D3D11 for
    // IGraphicsCaptureItemInterop only for whole-monitor capture; DXGI
    // duplication cannot see protected surfaces and we say so in the UI.
    bool protectedContentLikely = false;
};

struct VoltraWindowInfo
{
    quintptr handle = 0;         // HWND
    QString title;
    QString processName;
    QRect geometry;              // extended frame bounds
    bool minimized = false;
    bool cloaked = false;        // UWP / DWM cloaked, capture would be black
};

struct VoltraCameraInfo
{
    QString id;                  // QMediaDevices::videoInput id / DirectShow moniker
    QString humanName;
    QString description;
    QSize preferredResolution;
    bool isDefault = false;
    bool supportsNativeFramerate = false;
};

struct VoltraAudioInputInfo
{
    QString id;
    QString humanName;
    bool isDefault = false;
    bool supportsSystemLoopback = false; // WASAPI loopback devices do
};

// ============================================================================
// Encoder configuration
// ============================================================================

struct VoltraVideoSettings
{
    int width = 1920;
    int height = 1080;
    int frameRate = 30;              // 24 / 30 / 60
    VoltraFramePacing pacing = VoltraFramePacing::Constant;
    int videoBitrateKbps = 6000;     // driven by the quality slider, for real
    int keyFrameIntervalSeconds = 2;
    int codecBitrateMode = 0;        // 0 = constant, 1 = variable, 2 = quality
    bool hardwareAcceleration = true;
    QString encoderName;             // resolved hardware encoder, e.g. "H264 MFT"

    int audioSampleRate = 48000;
    int audioChannels = 2;
    int audioBitrateKbps = 192;

    bool isValid(QString *reason = nullptr) const;
    static VoltraVideoSettings fromPreset(const QString &preset);
    QVariantMap toVariantMap() const;
};

// ============================================================================
// Annotation
// ============================================================================

struct VoltraStrokePoint
{
    qreal x = 0.0;   // normalised 0..1 against the output frame
    qreal y = 0.0;
    qreal pressure = 1.0;
    qint64 timeUs = 0;  // when the point was laid down, session clock
};

struct VoltraAnnotation
{
    VoltraAnnotateTool tool = VoltraAnnotateTool::Pen;
    QColor color = QColor(0xE8, 0x3A, 0xF8);
    int widthPx = 4;
    int fontSizePx = 28;
    QString text;
    QVector<VoltraStrokePoint> points;
    qint64 createdUs = 0;
    qint64 endUs = 0;         // when the tool was lifted
    qint64 createdFrame = 0;  // which captured frame it landed on
    bool visible = true;
    QVariantMap toVariantMap() const;
    static VoltraAnnotation fromVariantMap(const QVariantMap &map);
};

struct VoltraWatermark
{
    bool enabled = false;
    QString imagePath;         // optional logo, empty means text only
    QString text;
    QColor color = QColor(0xFF, 0xFF, 0xFF, 0xCC);
    int cornerIndex = 1;       // 0 tl, 1 tr, 2 bl, 3 br
    int marginPx = 24;
    int opacityPercent = 70;
    qint64 startUs = 0;        // watermark can be time limited
    qint64 endUs = -1;
};

// ============================================================================
// Camera picture-in-picture
// ============================================================================

struct VoltraPipConfig
{
    bool enabled = false;      // off by default, as specified
    QString cameraId;
    int xPercent = 78;         // position in percent of output size
    int yPercent = 78;
    int widthPercent = 24;
    int cornerSnap = 1;        // 0 tl, 1 tr, 2 bl, 3 br, -1 free
    bool mirrored = true;      // mirror a front-facing camera by default
    bool roundedCorners = true;
    int shapeIndex = 0;        // 0 rounded rect, 1 circle, 2 squircle
    int borderWidthPx = 3;
    QColor borderColor = QColor(0x62, 0x44, 0xD3);
    // Virtual background for the camera cut-out only.
    int backgroundMode = 0;    // 0 none, 1 blur, 2 solid, 3 learned subtraction
    QColor solidColor = QColor(0x0C, 0x10, 0x19);
    int blurRadius = 12;
    QVariantMap toVariantMap() const;
    static VoltraPipConfig fromVariantMap(const QVariantMap &map);
};

// ============================================================================
// Timeline
// ============================================================================

struct VoltraChapter
{
    QString id;
    QString title;
    qint64 timeUs = 0;
    qreal score = 0.0;         // highlight score, 0..1
    bool fromDetector = false; // true when the heuristic created it
    QVariantMap toVariantMap() const;
    static VoltraChapter fromVariantMap(const QVariantMap &map);
};

struct VoltraHighlight
{
    qint64 startUs = 0;
    qint64 endUs = 0;
    qreal score = 0.0;
    qreal motionEnergy = 0.0;
    qreal audioEnergy = 0.0;
    QVariantMap toVariantMap() const;
    static VoltraHighlight fromVariantMap(const QVariantMap &map);
};

struct VoltraRecordedSegment
{
    int index = 0;
    qint64 startUs = 0;
    qint64 endUs = 0;
    QVariantMap toVariantMap() const;
};

// ============================================================================
// Analysis samples the timeline keeps for real highlight detection
// ============================================================================

struct VoltraMotionSample
{
    qint64 timeUs = 0;
    float motionEnergy = 0.0f;   // mean absolute frame difference, 0..1
    float audioRms = 0.0f;       // mixed bus RMS, 0..1
    float sceneCut = 0.0f;       // 1.0 when a hard cut was detected
};

// ============================================================================
// Recording / project descriptors
// ============================================================================

struct VoltraRecordingInfo
{
    QString id;
    QString title;
    QString masterPath;      // the MP4 the encoder wrote
    QString thumbnailPath;   // poster frame JPEG/PNG
    QString audioOnlyPath;   // AAC/MP3 track, empty until exported
    qint64 durationUs = 0;
    qint64 fileSizeBytes = 0;
    int width = 0;
    int height = 0;
    int frameRate = 0;
    qint64 createdMs = 0;
    qint64 inPointUs = 0;
    qint64 outPointUs = 0;
    QString visibility = QStringLiteral("private");
    QString publishedXakviewId;
    QString publishedYouTubeId;
    QVariantMap toVariantMap() const;
    static VoltraRecordingInfo fromVariantMap(const QVariantMap &map);
};

struct VoltraPreflight
{
    bool ok = true;
    qint64 freeBytes = 0;
    qint64 requiredBytes = 0;
    VoltraBlockReason block = VoltraBlockReason::None;
    QString message;
    QStringList warnings;
    QVariantMap toVariantMap() const;
};

// ============================================================================
// Inline helpers
// ============================================================================

inline QString voltraSourceKindLabel(VoltraSourceKind kind)
{
    switch (kind) {
    case VoltraSourceKind::WholeDisplay: return QStringLiteral("Whole display");
    case VoltraSourceKind::Window:       return QStringLiteral("Application window");
    case VoltraSourceKind::Region:       return QStringLiteral("Region");
    case VoltraSourceKind::Unknown:      break;
    }
    return QStringLiteral("Unknown source");
}

inline QString voltraCaptureBackendLabel(VoltraCaptureBackend backend)
{
    switch (backend) {
    case VoltraCaptureBackend::DxgiDesktopDuplication:
        return QStringLiteral("DXGI Desktop Duplication (GPU)");
    case VoltraCaptureBackend::BitBltWindow:
        return QStringLiteral("GDI BitBlt (CPU, slower)");
    case VoltraCaptureBackend::Unsupported:
        return QStringLiteral("Not available on this platform");
    case VoltraCaptureBackend::None:
        break;
    }
    return QStringLiteral("Not started");
}

inline QString voltraStateLabel(VoltraSessionState state)
{
    switch (state) {
    case VoltraSessionState::Idle:        return QStringLiteral("Ready");
    case VoltraSessionState::Preflight:   return QStringLiteral("Preflight checks");
    case VoltraSessionState::Countdown:   return QStringLiteral("Starting soon");
    case VoltraSessionState::Recording:   return QStringLiteral("Recording");
    case VoltraSessionState::Paused:      return QStringLiteral("Paused");
    case VoltraSessionState::Finalising:  return QStringLiteral("Finishing file");
    case VoltraSessionState::Exporting:   return QStringLiteral("Exporting");
    case VoltraSessionState::Failed:      return QStringLiteral("Failed");
    }
    return QStringLiteral("Ready");
}

inline QString voltraVisibilityWire(VoltraVisibility visibility)
{
    switch (visibility) {
    case VoltraVisibility::Public:    return QStringLiteral("public");
    case VoltraVisibility::Unlisted:  return QStringLiteral("unlisted");
    case VoltraVisibility::Private:   break;
    }
    return QStringLiteral("private");
}

inline bool voltraVisibilityFromWire(const QString &wire, VoltraVisibility *out)
{
    const QString normalised = wire.trimmed().toLower();
    if (normalised == QLatin1String("public")) {
        *out = VoltraVisibility::Public;
        return true;
    }
    if (normalised == QLatin1String("unlisted")) {
        *out = VoltraVisibility::Unlisted;
        return true;
    }
    *out = VoltraVisibility::Private;
    return normalised == QLatin1String("private");
}

#endif // VOLTRACLIP_TYPES_H
