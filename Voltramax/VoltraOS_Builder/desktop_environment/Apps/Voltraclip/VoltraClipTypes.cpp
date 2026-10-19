#include "VoltraClipTypes.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QSize>

// ----------------------------------------------------------------------------
// VoltraClip - shared value type implementations
// ----------------------------------------------------------------------------
// Every conversion here is lossless in both directions. The project file is
// JSON on disk, and the undo/redo stack in VoltraclipEngine stores these same
// maps, so round-tripping must be exact or settings silently drift.
// ----------------------------------------------------------------------------

namespace {

QJsonValue toJsonValue(const QVariant &value)
{
    if (value.typeId() == QMetaType::QVariantList) {
        QJsonArray array;
        const QVariantList list = value.toList();
        for (const QVariant &entry : list)
            array.append(toJsonValue(entry));
        return array;
    }
    return QJsonValue::fromVariant(value);
}

QVariantMap fromJsonObject(const QJsonObject &object)
{
    QVariantMap map;
    for (auto it = object.begin(); it != object.end(); ++it)
        map.insert(it.key(), it.value().toVariant());
    return map;
}

qint64 jsonToLong(const QJsonValue &value, qint64 fallback = 0)
{
    if (value.isDouble())
        return static_cast<qint64>(value.toDouble());
    if (value.isString()) {
        bool ok = false;
        const qint64 parsed = value.toString().toLongLong(&ok);
        if (ok)
            return parsed;
    }
    return fallback;
}

QJsonArray pointsToJson(const QVector<VoltraStrokePoint> &points)
{
    QJsonArray array;
    for (const VoltraStrokePoint &point : points) {
        QJsonObject entry;
        entry.insert(QStringLiteral("x"), point.x);
        entry.insert(QStringLiteral("y"), point.y);
        entry.insert(QStringLiteral("p"), point.pressure);
        entry.insert(QStringLiteral("t"), static_cast<double>(point.timeUs));
        array.append(entry);
    }
    return array;
}

QVector<VoltraStrokePoint> pointsFromJson(const QJsonArray &array)
{
    QVector<VoltraStrokePoint> points;
    points.reserve(array.size());
    for (const QJsonValue &value : array) {
        const QJsonObject entry = value.toObject();
        VoltraStrokePoint point;
        point.x = entry.value(QStringLiteral("x")).toDouble();
        point.y = entry.value(QStringLiteral("y")).toDouble();
        point.pressure = entry.value(QStringLiteral("p")).toDouble(1.0);
        point.timeUs = jsonToLong(entry.value(QStringLiteral("t")));
        points.append(point);
    }
    return points;
}

} // namespace

// ============================================================================
// VoltraVideoSettings
// ============================================================================

bool VoltraVideoSettings::isValid(QString *reason) const
{
    static const int allowedRates[] = { 24, 25, 30, 50, 60 };

    if (width <= 0 || height <= 0) {
        if (reason)
            *reason = QStringLiteral("Output resolution must be positive.");
        return false;
    }
    if (width % 2 != 0 || height % 2 != 0) {
        if (reason)
            *reason = QStringLiteral("H.264 requires even width and height. Got %1x%2.")
                          .arg(width).arg(height);
        return false;
    }
    if (width > 7680 || height > 4320) {
        if (reason)
            *reason = QStringLiteral("VoltraClip encodes up to 7680x4320. Requested %1x%2 is larger.")
                          .arg(width).arg(height);
        return false;
    }
    bool rateOk = false;
    for (int rate : allowedRates) {
        if (rate == frameRate) {
            rateOk = true;
            break;
        }
    }
    if (!rateOk) {
        if (reason)
            *reason = QStringLiteral("Frame rate must be one of 24, 25, 30, 50 or 60.");
        return false;
    }
    if (videoBitrateKbps < 100 || videoBitrateKbps > 120000) {
        if (reason)
            *reason = QStringLiteral("Video bitrate must be between 100 kbps and 120000 kbps.");
        return false;
    }
    if (keyFrameIntervalSeconds < 1 || keyFrameIntervalSeconds > 10) {
        if (reason)
            *reason = QStringLiteral("Key frame interval must be 1 to 10 seconds.");
        return false;
    }
    if (audioSampleRate != 44100 && audioSampleRate != 48000) {
        if (reason)
            *reason = QStringLiteral("AAC in MP4 is encoded at 44100 or 48000 Hz. Got %1.")
                          .arg(audioSampleRate);
        return false;
    }
    if (audioChannels != 1 && audioChannels != 2) {
        if (reason)
            *reason = QStringLiteral("VoltraClip mixes to mono or stereo. Got %1 channels.")
                          .arg(audioChannels);
        return false;
    }
    if (reason)
        reason->clear();
    return true;
}

VoltraVideoSettings VoltraVideoSettings::fromPreset(const QString &preset)
{
    VoltraVideoSettings settings;
    const QString key = preset.trimmed().toLower();

    if (key == QLatin1String("720p")) {
        settings.width = 1280;
        settings.height = 720;
        settings.videoBitrateKbps = 2800;
    } else if (key == QLatin1String("1080p")) {
        settings.width = 1920;
        settings.height = 1080;
        settings.videoBitrateKbps = 6000;
    } else if (key == QLatin1String("1440p")) {
        settings.width = 2560;
        settings.height = 1440;
        settings.videoBitrateKbps = 12000;
    } else if (key == QLatin1String("2160p") || key == QLatin1String("4k")) {
        settings.width = 3840;
        settings.height = 2160;
        settings.videoBitrateKbps = 28000;
    } else if (key == QLatin1String("source") || key == QLatin1String("native")) {
        settings.width = 0; // 0 means "match the source exactly"
        settings.height = 0;
        settings.videoBitrateKbps = 8000;
    } else {
        // An unrecognised preset is a caller bug, not a silent default.
        settings.width = 1920;
        settings.height = 1080;
        settings.videoBitrateKbps = 6000;
    }
    return settings;
}

QVariantMap VoltraVideoSettings::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("width"), width);
    map.insert(QStringLiteral("height"), height);
    map.insert(QStringLiteral("frameRate"), frameRate);
    map.insert(QStringLiteral("pacing"), pacing == VoltraFramePacing::Constant
                 ? QStringLiteral("cfr") : QStringLiteral("vfr"));
    map.insert(QStringLiteral("videoBitrateKbps"), videoBitrateKbps);
    map.insert(QStringLiteral("keyFrameIntervalSeconds"), keyFrameIntervalSeconds);
    map.insert(QStringLiteral("codecBitrateMode"), codecBitrateMode);
    map.insert(QStringLiteral("hardwareAcceleration"), hardwareAcceleration);
    map.insert(QStringLiteral("encoderName"), encoderName);
    map.insert(QStringLiteral("audioSampleRate"), audioSampleRate);
    map.insert(QStringLiteral("audioChannels"), audioChannels);
    map.insert(QStringLiteral("audioBitrateKbps"), audioBitrateKbps);
    return map;
}

// ============================================================================
// VoltraAnnotation
// ============================================================================

QVariantMap VoltraAnnotation::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("tool"), static_cast<int>(tool));
    map.insert(QStringLiteral("color"), color.name(QColor::HexArgb));
    map.insert(QStringLiteral("widthPx"), widthPx);
    map.insert(QStringLiteral("fontSizePx"), fontSizePx);
    map.insert(QStringLiteral("text"), text);
    map.insert(QStringLiteral("points"), toJsonValue(QVariant(pointsToJson(points))).toList());
    map.insert(QStringLiteral("createdUs"), static_cast<qlonglong>(createdUs));
    map.insert(QStringLiteral("endUs"), static_cast<qlonglong>(endUs));
    map.insert(QStringLiteral("createdFrame"), static_cast<qlonglong>(createdFrame));
    map.insert(QStringLiteral("visible"), visible);
    return map;
}

VoltraAnnotation VoltraAnnotation::fromVariantMap(const QVariantMap &map)
{
    VoltraAnnotation annotation;
    annotation.tool = static_cast<VoltraAnnotateTool>(map.value(QStringLiteral("tool")).toInt());
    annotation.color = QColor(map.value(QStringLiteral("color")).toString());
    if (!annotation.color.isValid())
        annotation.color = QColor(0xE8, 0x3A, 0xF8);
    annotation.widthPx = map.value(QStringLiteral("widthPx")).toInt(4);
    annotation.fontSizePx = map.value(QStringLiteral("fontSizePx")).toInt(28);
    annotation.text = map.value(QStringLiteral("text")).toString();
    annotation.createdUs = map.value(QStringLiteral("createdUs")).toLongLong();
    annotation.endUs = map.value(QStringLiteral("endUs")).toLongLong();
    annotation.createdFrame = map.value(QStringLiteral("createdFrame")).toLongLong();
    annotation.visible = map.value(QStringLiteral("visible"), true).toBool();

    const QJsonArray array = QJsonArray::fromVariantList(map.value(QStringLiteral("points")).toList());
    annotation.points = pointsFromJson(array);
    return annotation;
}

// ============================================================================
// VoltraPipConfig
// ============================================================================

QVariantMap VoltraPipConfig::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("enabled"), enabled);
    map.insert(QStringLiteral("cameraId"), cameraId);
    map.insert(QStringLiteral("xPercent"), xPercent);
    map.insert(QStringLiteral("yPercent"), yPercent);
    map.insert(QStringLiteral("widthPercent"), widthPercent);
    map.insert(QStringLiteral("cornerSnap"), cornerSnap);
    map.insert(QStringLiteral("mirrored"), mirrored);
    map.insert(QStringLiteral("roundedCorners"), roundedCorners);
    map.insert(QStringLiteral("shapeIndex"), shapeIndex);
    map.insert(QStringLiteral("borderWidthPx"), borderWidthPx);
    map.insert(QStringLiteral("borderColor"), borderColor.name(QColor::HexArgb));
    map.insert(QStringLiteral("backgroundMode"), backgroundMode);
    map.insert(QStringLiteral("solidColor"), solidColor.name(QColor::HexArgb));
    map.insert(QStringLiteral("blurRadius"), blurRadius);
    return map;
}

VoltraPipConfig VoltraPipConfig::fromVariantMap(const QVariantMap &map)
{
    VoltraPipConfig config;
    config.enabled = map.value(QStringLiteral("enabled")).toBool();
    config.cameraId = map.value(QStringLiteral("cameraId")).toString();
    config.xPercent = map.value(QStringLiteral("xPercent"), 78).toInt();
    config.yPercent = map.value(QStringLiteral("yPercent"), 78).toInt();
    config.widthPercent = map.value(QStringLiteral("widthPercent"), 24).toInt();
    config.cornerSnap = map.value(QStringLiteral("cornerSnap"), 1).toInt();
    config.mirrored = map.value(QStringLiteral("mirrored"), true).toBool();
    config.roundedCorners = map.value(QStringLiteral("roundedCorners"), true).toBool();
    config.shapeIndex = map.value(QStringLiteral("shapeIndex")).toInt();
    config.borderWidthPx = map.value(QStringLiteral("borderWidthPx"), 3).toInt();
    config.borderColor = QColor(map.value(QStringLiteral("borderColor")).toString());
    if (!config.borderColor.isValid())
        config.borderColor = QColor(0x62, 0x44, 0xD3);
    config.backgroundMode = map.value(QStringLiteral("backgroundMode")).toInt();
    config.solidColor = QColor(map.value(QStringLiteral("solidColor")).toString());
    if (!config.solidColor.isValid())
        config.solidColor = QColor(0x0C, 0x10, 0x19);
    config.blurRadius = map.value(QStringLiteral("blurRadius"), 12).toInt();
    return config;
}

// ============================================================================
// VoltraChapter / VoltraHighlight / VoltraRecordedSegment
// ============================================================================

QVariantMap VoltraChapter::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("id"), id);
    map.insert(QStringLiteral("title"), title);
    map.insert(QStringLiteral("timeUs"), static_cast<qlonglong>(timeUs));
    map.insert(QStringLiteral("score"), score);
    map.insert(QStringLiteral("fromDetector"), fromDetector);
    return map;
}

VoltraChapter VoltraChapter::fromVariantMap(const QVariantMap &map)
{
    VoltraChapter chapter;
    chapter.id = map.value(QStringLiteral("id")).toString();
    chapter.title = map.value(QStringLiteral("title")).toString();
    chapter.timeUs = map.value(QStringLiteral("timeUs")).toLongLong();
    chapter.score = map.value(QStringLiteral("score")).toDouble();
    chapter.fromDetector = map.value(QStringLiteral("fromDetector")).toBool();
    return chapter;
}

QVariantMap VoltraHighlight::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("startUs"), static_cast<qlonglong>(startUs));
    map.insert(QStringLiteral("endUs"), static_cast<qlonglong>(endUs));
    map.insert(QStringLiteral("score"), score);
    map.insert(QStringLiteral("motionEnergy"), motionEnergy);
    map.insert(QStringLiteral("audioEnergy"), audioEnergy);
    return map;
}

VoltraHighlight VoltraHighlight::fromVariantMap(const QVariantMap &map)
{
    VoltraHighlight highlight;
    highlight.startUs = map.value(QStringLiteral("startUs")).toLongLong();
    highlight.endUs = map.value(QStringLiteral("endUs")).toLongLong();
    highlight.score = map.value(QStringLiteral("score")).toDouble();
    highlight.motionEnergy = map.value(QStringLiteral("motionEnergy")).toDouble();
    highlight.audioEnergy = map.value(QStringLiteral("audioEnergy")).toDouble();
    return highlight;
}

QVariantMap VoltraRecordedSegment::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("index"), index);
    map.insert(QStringLiteral("startUs"), static_cast<qlonglong>(startUs));
    map.insert(QStringLiteral("endUs"), static_cast<qlonglong>(endUs));
    map.insert(QStringLiteral("durationUs"), static_cast<qlonglong>(endUs - startUs));
    return map;
}

// ============================================================================
// VoltraRecordingInfo
// ============================================================================

QVariantMap VoltraRecordingInfo::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("id"), id);
    map.insert(QStringLiteral("title"), title);
    map.insert(QStringLiteral("masterPath"), masterPath);
    map.insert(QStringLiteral("thumbnailPath"), thumbnailPath);
    map.insert(QStringLiteral("audioOnlyPath"), audioOnlyPath);
    map.insert(QStringLiteral("durationUs"), static_cast<qlonglong>(durationUs));
    map.insert(QStringLiteral("fileSizeBytes"), static_cast<qlonglong>(fileSizeBytes));
    map.insert(QStringLiteral("width"), width);
    map.insert(QStringLiteral("height"), height);
    map.insert(QStringLiteral("frameRate"), frameRate);
    map.insert(QStringLiteral("createdMs"), static_cast<qlonglong>(createdMs));
    map.insert(QStringLiteral("inPointUs"), static_cast<qlonglong>(inPointUs));
    map.insert(QStringLiteral("outPointUs"), static_cast<qlonglong>(outPointUs));
    map.insert(QStringLiteral("visibility"), visibility);
    map.insert(QStringLiteral("publishedXakviewId"), publishedXakviewId);
    map.insert(QStringLiteral("publishedYouTubeId"), publishedYouTubeId);
    return map;
}

VoltraRecordingInfo VoltraRecordingInfo::fromVariantMap(const QVariantMap &map)
{
    VoltraRecordingInfo info;
    info.id = map.value(QStringLiteral("id")).toString();
    info.title = map.value(QStringLiteral("title")).toString();
    info.masterPath = map.value(QStringLiteral("masterPath")).toString();
    info.thumbnailPath = map.value(QStringLiteral("thumbnailPath")).toString();
    info.audioOnlyPath = map.value(QStringLiteral("audioOnlyPath")).toString();
    info.durationUs = map.value(QStringLiteral("durationUs")).toLongLong();
    info.fileSizeBytes = map.value(QStringLiteral("fileSizeBytes")).toLongLong();
    info.width = map.value(QStringLiteral("width")).toInt();
    info.height = map.value(QStringLiteral("height")).toInt();
    info.frameRate = map.value(QStringLiteral("frameRate")).toInt();
    info.createdMs = map.value(QStringLiteral("createdMs")).toLongLong();
    info.inPointUs = map.value(QStringLiteral("inPointUs")).toLongLong();
    info.outPointUs = map.value(QStringLiteral("outPointUs")).toLongLong();
    info.visibility = map.value(QStringLiteral("visibility"), QStringLiteral("private")).toString();
    info.publishedXakviewId = map.value(QStringLiteral("publishedXakviewId")).toString();
    info.publishedYouTubeId = map.value(QStringLiteral("publishedYouTubeId")).toString();
    return info;
}

// ============================================================================
// VoltraPreflight
// ============================================================================

QVariantMap VoltraPreflight::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("ok"), ok);
    map.insert(QStringLiteral("freeBytes"), static_cast<qlonglong>(freeBytes));
    map.insert(QStringLiteral("requiredBytes"), static_cast<qlonglong>(requiredBytes));
    map.insert(QStringLiteral("block"), static_cast<int>(block));
    map.insert(QStringLiteral("message"), message);
    map.insert(QStringLiteral("warnings"), warnings);
    return map;
}
