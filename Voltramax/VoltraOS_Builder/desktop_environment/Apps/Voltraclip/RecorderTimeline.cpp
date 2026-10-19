#include "RecorderTimeline.h"

#include <QImage>
#include <QtMath>

// ----------------------------------------------------------------------------
// VoltraClip - RecorderTimeline implementation
//
// Analysis runs on a 2 Hz grid. Storing one sample per frame for a two hour
// recording would be 216000 samples of no use; the windowed scorer only needs
// enough resolution to place a six second window, which 2 Hz provides with a
// third of a second to spare.
// ----------------------------------------------------------------------------

namespace {

// Analysis cadence.
constexpr qint64 kAnalysisIntervalUs = 500000;      // 2 Hz

// Highlight scoring window and step.
constexpr qint64 kWindowUs = 6000000;               // 6 seconds
constexpr qint64 kStepUs = 500000;                  // 0.5 seconds

// Below this the timeline refuses to guess.
constexpr qint64 kMinimumAnalysableUs = 12000000;    // 12 seconds

// Weights. Motion matters slightly more than audio because a silent but
// visually busy moment is usually more interesting than the reverse.
constexpr double kMotionWeight = 0.55;
constexpr double kAudioWeight = 0.45;
constexpr double kSceneCutBonus = 0.18;
constexpr double kDeadAirPenalty = 0.35;

// Two highlights closer together than this are the same moment.
constexpr qint64 kMergeWindowUs = 4000000;

// A scene cut needs this much luma change to count. Below it we are looking at
// a window move, not a cut.
constexpr double kSceneCutThreshold = 0.28;

qint64 medianOf(QVector<double> values)
{
    if (values.isEmpty())
        return 0;
    std::sort(values.begin(), values.end());
    return values.at(values.size() / 2);
}

double medianOfDouble(QVector<double> values)
{
    if (values.isEmpty())
        return 0.0;
    std::sort(values.begin(), values.end());
    return values.at(values.size() / 2);
}

// Mean absolute difference over a 32x18 luma grid. Sampling at that density is
// roughly a thousand times cheaper than a full-resolution subtraction and, for
// motion detection, indistinguishable.
double frameDifference(const QImage &a, const QImage &b)
{
    if (a.isNull() || b.isNull() || a.size() != b.size())
        return 0.0;

    constexpr int kGridW = 32;
    constexpr int kGridH = 18;

    double total = 0.0;
    int samples = 0;
    for (int gy = 0; gy < kGridH; ++gy) {
        const int y = a.height() * (gy + 1) / (kGridH + 1);
        const uchar *lineA = a.constScanLine(qBound(0, y, a.height() - 1));
        const uchar *lineB = b.constScanLine(qBound(0, y, b.height() - 1));
        for (int gx = 0; gx < kGridW; ++gx) {
            const int x = a.width() * (gx + 1) / (kGridW + 1);
            const int lumaA = qGray(lineA[x * a.bytesPerPixel()]);
            const int lumaB = qGray(lineB[x * b.bytesPerPixel()]);
            total += std::fabs(static_cast<double>(lumaA) - lumaB);
            ++samples;
        }
    }
    if (samples == 0)
        return 0.0;
    return qBound(0.0, total / samples / 255.0, 1.0);
}

// A 16-bucket histogram of the same grid. Comparing two histograms with the
// chi-square distance is a cheap, well-understood scene-cut test.
struct GridHistogram
{
    qint64 buckets[16] = { 0 };
    qint64 total = 0;

    void add(int luma)
    {
        const int index = qBound(0, luma * 16 / 256, 15);
        ++buckets[index];
        ++total;
    }

    double chiSquareDistance(const GridHistogram &other) const
    {
        const qint64 n = total + other.total;
        if (n == 0)
            return 0.0;
        double distance = 0.0;
        for (int i = 0; i < 16; ++i) {
            const double expected = static_cast<double>(buckets[i] + other.buckets[i]) / 2.0;
            if (expected < 1.0)
                continue;
            const double da = buckets[i] - expected;
            const double db = other.buckets[i] - expected;
            distance += (da * da + db * db) / expected;
        }
        return qBound(0.0, distance / 16.0, 1.0);
    }
};

GridHistogram histogramOf(const QImage &image)
{
    GridHistogram histogram;
    if (image.isNull())
        return histogram;
    constexpr int kGridW = 32;
    constexpr int kGridH = 18;
    for (int gy = 0; gy < kGridH; ++gy) {
        const int y = image.height() * (gy + 1) / (kGridH + 1);
        const uchar *line = image.constScanLine(qBound(0, y, image.height() - 1));
        for (int gx = 0; gx < kGridW; ++gx) {
            const int x = image.width() * (gx + 1) / (kGridW + 1);
            histogram.add(qGray(line[x * image.bytesPerPixel()]));
        }
    }
    return histogram;
}

} // namespace

// ============================================================================
// RecorderTimeline::Impl
// ============================================================================

class RecorderTimeline::Impl
{
public:
    // ---- session -----------------------------------------------------------
    bool active = false;
    qint64 startUs = 0;
    qint64 lastContentUs = 0;
    int frameRate = 30;
    QVector<VoltraRecordedSegment> segments;
    qint64 pausedTotalUs = 0;

    // ---- trim --------------------------------------------------------------
    qint64 inPointUs = 0;
    qint64 outPointUs = -1;   // -1 means "to the end"

    // ---- analysis ----------------------------------------------------------
    QVector<VoltraMotionSample> samples;
    QImage previousFrame;
    GridHistogram previousHistogram;
    qint64 lastSampleUs = -1;
    qreal meanMotion = 0.0;
    QString analysisStatus = QStringLiteral("Nothing analysed yet.");
    QVector<VoltraHighlight> highlights;

    // ---- chapters ----------------------------------------------------------
    QVector<VoltraChapter> chapters;
    int chapterCounter = 0;

    qint64 contentDurationUs() const
    {
        if (segments.isEmpty())
            return lastContentUs;
        return segments.last().endUs - segments.first().startUs;
    }

    qint64 effectiveOutUs() const
    {
        return outPointUs < 0 ? contentDurationUs() : qMin(outPointUs, contentDurationUs());
    }
};

// ============================================================================
// RecorderTimeline
// ============================================================================

RecorderTimeline::RecorderTimeline(QObject *parent)
    : QObject(parent)
    , d(new Impl)
{
}

RecorderTimeline::~RecorderTimeline()
{
    delete d;
}

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

void RecorderTimeline::beginSession(qint64 startTimeUs)
{
    d->active = true;
    d->startUs = startTimeUs;
    d->lastContentUs = 0;
    d->pausedTotalUs = 0;
    d->segments.clear();
    d->samples.clear();
    d->highlights.clear();
    d->chapters.clear();
    d->chapterCounter = 0;
    d->previousFrame = QImage();
    d->lastSampleUs = -1;
    d->inPointUs = 0;
    d->outPointUs = -1;
    d->meanMotion = 0.0;
    d->analysisStatus = QStringLiteral("Recording has not produced enough material to analyse yet.");

    VoltraRecordedSegment first;
    first.index = 0;
    first.startUs = 0;
    first.endUs = 0;
    d->segments.append(first);

    emit timelineChanged();
    emit trimChanged();
    emit analysisChanged();
    emit chaptersChanged();
}

void RecorderTimeline::endSession()
{
    if (!d->active)
        return;
    if (!d->segments.isEmpty())
        d->segments.last().endUs = qMax(d->segments.last().endUs, d->lastContentUs);
    d->active = false;
    d->previousFrame = QImage();
    emit timelineChanged();
}

bool RecorderTimeline::sessionActive() const { return d->active; }

void RecorderTimeline::markPause(qint64 timeUs)
{
    if (!d->active || d->segments.isEmpty())
        return;
    d->segments.last().endUs = qMax(d->segments.last().endUs, d->lastContentUs);
    emit timelineChanged();
    Q_UNUSED(timeUs);
}

void RecorderTimeline::markResume(qint64 timeUs)
{
    if (!d->active)
        return;
    // A resume continues the same content timeline. The gap between segments is
    // not padded: paused frames are never composed, so the output has no hole.
    VoltraRecordedSegment next;
    next.index = d->segments.size();
    next.startUs = d->segments.isEmpty() ? 0 : d->segments.last().endUs;
    next.endUs = next.startUs;
    d->segments.append(next);
    Q_UNUSED(timeUs);
    emit timelineChanged();
}

// ---------------------------------------------------------------------------
// Analysis input
// ---------------------------------------------------------------------------

void RecorderTimeline::submitFrameAnalysis(const QImage &frame, qint64 timeUs)
{
    if (!d->active || frame.isNull())
        return;

    d->lastContentUs = qMax(d->lastContentUs, timeUs);
    if (!d->segments.isEmpty())
        d->segments.last().endUs = d->lastContentUs;

    const bool due = d->lastSampleUs < 0
                     || (timeUs - d->lastSampleUs) >= kAnalysisIntervalUs;

    const double difference = frameDifference(d->previousFrame, frame);
    const GridHistogram histogram = histogramOf(frame);
    const double histogramDistance = d->previousFrame.isNull()
        ? 0.0
        : d->previousHistogram.chiSquareDistance(histogram);

    if (due) {
        VoltraMotionSample sample;
        sample.timeUs = timeUs;
        sample.motionEnergy = static_cast<float>(difference);
        sample.audioRms = static_cast<float>(d->samples.isEmpty()
                                                 ? 0.0
                                                 : d->samples.last().audioRms);
        sample.sceneCut = histogramDistance >= kSceneCutThreshold ? 1.0f : 0.0f;
        d->samples.append(sample);
        d->lastSampleUs = timeUs;
        emit analysisChanged();
    }

    d->previousFrame = frame.scaled(160, 90, Qt::IgnoreAspectRatio, Qt::FastTransformation);
    d->previousHistogram = histogram;
}

void RecorderTimeline::submitAudioLevel(double rms, qint64 timeUs)
{
    if (!d->active)
        return;
    // Attach the level to the most recent frame sample. When audio arrives
    // before the first frame sample, buffer it on a synthetic one so a recording
    // that starts with speech is not judged as silent.
    if (d->samples.isEmpty() || (timeUs - d->samples.last().timeUs) > kAnalysisIntervalUs * 2) {
        VoltraMotionSample sample;
        sample.timeUs = timeUs;
        sample.motionEnergy = 0.0f;
        sample.audioRms = static_cast<float>(qBound(0.0, rms, 1.0));
        sample.sceneCut = 0.0f;
        d->samples.append(sample);
        emit analysisChanged();
        return;
    }
    d->samples.last().audioRms = static_cast<float>(qBound(0.0, rms, 1.0));
}

// ---------------------------------------------------------------------------
// Trim
// ---------------------------------------------------------------------------

qint64 RecorderTimeline::inPointUs() const { return d->inPointUs; }

qint64 RecorderTimeline::outPointUs() const { return d->effectiveOutUs(); }

double RecorderTimeline::inPercent() const
{
    const qint64 total = qMax<qint64>(1, d->contentDurationUs());
    return qBound(0.0, static_cast<double>(d->inPointUs) / static_cast<double>(total), 1.0);
}

double RecorderTimeline::outPercent() const
{
    const qint64 total = qMax<qint64>(1, d->contentDurationUs());
    return qBound(0.0, static_cast<double>(d->effectiveOutUs()) / static_cast<double>(total), 1.0);
}

qint64 RecorderTimeline::selectionDurationUs() const
{
    return qMax<qint64>(0, d->effectiveOutUs() - d->inPointUs);
}

bool RecorderTimeline::trimmed() const
{
    return d->inPointUs > 0 || d->outPointUs >= 0;
}

void RecorderTimeline::setInPointUs(qint64 timeUs)
{
    const qint64 clamped = qBound<qint64>(0, timeUs, qMax<qint64>(0, d->effectiveOutUs() - 1000));
    if (d->inPointUs == clamped)
        return;
    d->inPointUs = clamped;
    emit trimChanged();
}

void RecorderTimeline::setOutPointUs(qint64 timeUs)
{
    const qint64 total = d->contentDurationUs();
    const qint64 clamped = timeUs < 0
                               ? -1
                               : qBound(d->inPointUs + 1000, timeUs, total);
    if (d->outPointUs == clamped)
        return;
    d->outPointUs = clamped;
    emit trimChanged();
}

void RecorderTimeline::setInPercent(double percent)
{
    const qint64 total = d->contentDurationUs();
    setInPointUs(static_cast<qint64>(qBound(0.0, percent, 1.0) * total));
}

void RecorderTimeline::setOutPercent(double percent)
{
    const qint64 total = d->contentDurationUs();
    setOutPointUs(static_cast<qint64>(qBound(0.0, percent, 1.0) * total));
}

void RecorderTimeline::resetTrim()
{
    d->inPointUs = 0;
    d->outPointUs = -1;
    emit trimChanged();
    emit statusMessage(QStringLiteral("Trim cleared."));
}

void RecorderTimeline::nudgeInPoint(int frames)
{
    const qint64 step = 1000000LL / qMax(1, d->frameRate);
    setInPointUs(d->inPointUs + step * frames);
}

void RecorderTimeline::nudgeOutPoint(int frames)
{
    const qint64 step = 1000000LL / qMax(1, d->frameRate);
    setOutPointUs((d->outPointUs < 0 ? d->contentDurationUs() : d->outPointUs) + step * frames);
}

QVariantMap RecorderTimeline::trimReport() const
{
    QVariantMap map;
    const qint64 content = d->contentDurationUs();
    const qint64 selection = selectionDurationUs();
    map.insert(QStringLiteral("inUs"), static_cast<qlonglong>(d->inPointUs));
    map.insert(QStringLiteral("outUs"), static_cast<qlonglong>(d->effectiveOutUs()));
    map.insert(QStringLiteral("selectionUs"), static_cast<qlonglong>(selection));
    map.insert(QStringLiteral("contentUs"), static_cast<qlonglong>(content));
    map.insert(QStringLiteral("removedUs"), static_cast<qlonglong>(qMax<qint64>(0, content - selection)));
    map.insert(QStringLiteral("trimmed"), trimmed());
    map.insert(QStringLiteral("segmentCount"), d->segments.size());
    map.insert(QStringLiteral("explanation"),
               QStringLiteral("A trim re-encodes the selected range through Media Foundation. It is "
                              "not a metadata edit, so it costs a full pass over %1 seconds of "
                              "video.")
                   .arg(selection / 1000000.0, 0, 'f', 1));
    return map;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

void RecorderTimeline::analyseHighlights()
{
    d->highlights.clear();
    d->meanMotion = 0.0;

    if (d->samples.size() < 2) {
        d->analysisStatus = QStringLiteral("Not enough analysis samples were collected. Record for "
                                           "a few more seconds and try again.");
        emit analysisChanged();
        emit statusMessage(d->analysisStatus);
        return;
    }

    const qint64 span = d->samples.last().timeUs - d->samples.first().timeUs;
    if (span < kMinimumAnalysableUs) {
        d->analysisStatus = QStringLiteral(
                                "Only %1 seconds of material. Highlight detection needs at least "
                                "12 seconds to have anything to compare against.")
                                .arg(span / 1000000.0, 0, 'f', 1);
        emit analysisChanged();
        emit statusMessage(d->analysisStatus);
        return;
    }

    // Session-relative reference values. Using the session's own median rather
    // than a fixed constant is what lets this work on a still desktop and on a
    // fast action game without retuning.
    QVector<double> motionValues;
    QVector<double> audioValues;
    motionValues.reserve(d->samples.size());
    audioValues.reserve(d->samples.size());
    for (const VoltraMotionSample &sample : d->samples) {
        motionValues.append(sample.motionEnergy);
        audioValues.append(sample.audioRms);
    }
    const double motionMedian = medianOfDouble(motionValues);
    const double audioMedian = medianOfDouble(audioValues);

    double motionSum = 0.0;
    for (double value : motionValues)
        motionSum += value;
    d->meanMotion = motionValues.isEmpty() ? 0.0
                                            : motionSum / static_cast<double>(motionValues.size());

    // A hard cut is a scene change, which is what a chapter should hang on.
    QVector<VoltraHighlight> candidates;
    for (qint64 windowStart = d->samples.first().timeUs;
         windowStart + kWindowUs <= d->samples.last().timeUs + kAnalysisIntervalUs;
         windowStart += kStepUs) {

        double motionTotal = 0.0;
        double audioTotal = 0.0;
        int count = 0;
        int cuts = 0;
        for (const VoltraMotionSample &sample : d->samples) {
            if (sample.timeUs < windowStart || sample.timeUs >= windowStart + kWindowUs)
                continue;
            motionTotal += sample.motionEnergy;
            audioTotal += sample.audioRms;
            if (sample.sceneCut > 0.5f)
                ++cuts;
            ++count;
        }
        if (count < 4)
            continue;

        const double meanMotion = motionTotal / count;
        const double meanAudio = audioTotal / count;

        // Normalise against the session's own median, with a small absolute
        // floor so a session where nothing moves does not divide by zero.
        const double motionRatio = meanMotion / qMax(0.0015, motionMedian);
        const double audioRatio = meanAudio / qMax(0.0015, audioMedian);

        double score = kMotionWeight * qBound(0.0, motionRatio, 3.0) / 3.0
                       + kAudioWeight * qBound(0.0, audioRatio, 3.0) / 3.0;
        score = qBound(0.0, score * 2.0, 1.0);

        if (cuts > 0)
            score = qBound(0.0, score + kSceneCutBonus * qMin(1.0, cuts / 3.0), 1.0);

        // Dead air: both signals near the floor for the whole window.
        if (motionRatio < 0.35 && audioRatio < 0.35)
            score = qBound(0.0, score - kDeadAirPenalty, 1.0);

        VoltraHighlight highlight;
        highlight.startUs = windowStart;
        highlight.endUs = windowStart + kWindowUs;
        highlight.score = score;
        highlight.motionEnergy = meanMotion;
        highlight.audioEnergy = meanAudio;
        candidates.append(highlight);
    }

    // Keep the strongest windows, dropping any that overlap one already kept.
    std::sort(candidates.begin(), candidates.end(),
              [](const VoltraHighlight &a, const VoltraHighlight &b) {
                  return a.score > b.score;
              });
    for (const VoltraHighlight &candidate : candidates) {
        if (candidate.score < 0.18)
            break;
        bool overlaps = false;
        for (const VoltraHighlight &kept : d->highlights) {
            if (candidate.startUs < kept.endUs && kept.startUs < candidate.endUs) {
                overlaps = true;
                break;
            }
        }
        if (overlaps)
            continue;
        d->highlights.append(candidate);
        if (d->highlights.size() >= 12)
            break;
    }

    std::sort(d->highlights.begin(), d->highlights.end(),
              [](const VoltraHighlight &a, const VoltraHighlight &b) {
                  return a.startUs < b.startUs;
              });

    if (d->highlights.isEmpty()) {
        d->analysisStatus = QStringLiteral(
            "Analysed %1 windows across %2 seconds and found nothing that stood out against the "
            "rest of this recording. That is a real answer, not a failure: a static screen with "
            "steady talking has no highlights.")
                                .arg(candidates.size())
                                .arg(span / 1000000.0, 0, 'f', 1);
    } else {
        d->analysisStatus = QStringLiteral(
                                "Found %1 highlights across %2 seconds, scored against this "
                                "session's own median motion (%3) and audio (%4).")
                                .arg(d->highlights.size())
                                .arg(span / 1000000.0, 0, 'f', 1)
                                .arg(motionMedian, 0, 'f', 4)
                                .arg(audioMedian, 0, 'f', 4);
    }
    emit analysisChanged();
    emit statusMessage(d->analysisStatus);
}

void RecorderTimeline::clearAnalysis()
{
    d->highlights.clear();
    d->samples.clear();
    d->previousFrame = QImage();
    d->lastSampleUs = -1;
    d->analysisStatus = QStringLiteral("Analysis cleared.");
    emit analysisChanged();
}

QVariantList RecorderTimeline::highlightList() const
{
    QVariantList list;
    for (const VoltraHighlight &highlight : d->highlights)
        list.append(highlight.toVariantMap());
    return list;
}

QVariantList RecorderTimeline::segmentList() const
{
    QVariantList list;
    for (const VoltraRecordedSegment &segment : d->segments)
        list.append(segment.toVariantMap());
    return list;
}

int RecorderTimeline::analysisSampleCount() const { return d->samples.size(); }
int RecorderTimeline::highlightCount() const { return d->highlights.size(); }
QString RecorderTimeline::analysisStatus() const { return d->analysisStatus; }
double RecorderTimeline::meanMotionEnergy() const { return d->meanMotion; }

QStringList RecorderTimeline::suggestedTitles() const
{
    // Titles derived from where the action is, phrased so they are obviously
    // placeholders the user should rewrite before publishing.
    QStringList titles;
    titles << QStringLiteral("Opening");
    if (d->highlights.size() > 0)
        titles << QStringLiteral("Main highlight");
    if (d->highlights.size() > 1)
        titles << QStringLiteral("Second highlight");
    if (d->highlights.size() > 2)
        titles << QStringLiteral("Third highlight");
    titles << QStringLiteral("Outro");
    return titles;
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

QVariantList RecorderTimeline::chapterList() const
{
    QVariantList list;
    for (const VoltraChapter &chapter : d->chapters)
        list.append(chapter.toVariantMap());
    return list;
}

void RecorderTimeline::addChapter(const QString &title, qint64 timeUs)
{
    VoltraChapter chapter;
    chapter.id = QStringLiteral("ch-%1").arg(++d->chapterCounter);
    chapter.title = title.isEmpty() ? QStringLiteral("Chapter %1").arg(d->chapterCounter) : title;
    chapter.timeUs = qBound<qint64>(0, timeUs, d->contentDurationUs());
    chapter.fromDetector = false;
    d->chapters.append(chapter);
    std::sort(d->chapters.begin(), d->chapters.end(),
              [](const VoltraChapter &a, const VoltraChapter &b) { return a.timeUs < b.timeUs; });
    emit chaptersChanged();
}

void RecorderTimeline::addChapterAtPercent(double percent, const QString &title)
{
    addChapter(title, static_cast<qint64>(qBound(0.0, percent, 1.0) * d->contentDurationUs()));
}

void RecorderTimeline::updateChapter(int index, const QString &title, qint64 timeUs)
{
    if (index < 0 || index >= d->chapters.size())
        return;
    if (!title.isEmpty())
        d->chapters[index].title = title;
    d->chapters[index].timeUs = qBound<qint64>(0, timeUs, d->contentDurationUs());
    std::sort(d->chapters.begin(), d->chapters.end(),
              [](const VoltraChapter &a, const VoltraChapter &b) { return a.timeUs < b.timeUs; });
    emit chaptersChanged();
}

void RecorderTimeline::removeChapter(int index)
{
    if (index < 0 || index >= d->chapters.size())
        return;
    d->chapters.remove(index);
    emit chaptersChanged();
}

void RecorderTimeline::promoteHighlightsToChapters(int maxChapters)
{
    if (d->highlights.isEmpty()) {
        emit statusMessage(QStringLiteral("Run Find highlights first; there is nothing to promote."));
        return;
    }
    const int limit = maxChapters > 0 ? maxChapters : d->highlights.size();
    QStringList titles = suggestedTitles();
    int added = 0;
    for (const VoltraHighlight &highlight : d->highlights) {
        if (added >= limit)
            break;
        VoltraChapter chapter;
        chapter.id = QStringLiteral("ch-%1").arg(++d->chapterCounter);
        chapter.title = titles.value(added, QStringLiteral("Highlight %1").arg(added + 1));
        chapter.timeUs = highlight.startUs;
        chapter.score = highlight.score;
        chapter.fromDetector = true;
        d->chapters.append(chapter);
        ++added;
    }
    std::sort(d->chapters.begin(), d->chapters.end(),
              [](const VoltraChapter &a, const VoltraChapter &b) { return a.timeUs < b.timeUs; });
    emit chaptersChanged();
    emit statusMessage(QStringLiteral("Added %1 chapters from the detected highlights.").arg(added));
}

void RecorderTimeline::clearChapters()
{
    d->chapters.clear();
    emit chaptersChanged();
}

QString RecorderTimeline::chaptersAsYouTubeDescription() const
{
    if (d->chapters.isEmpty())
        return {};
    QStringList lines;
    for (const VoltraChapter &chapter : d->chapters) {
        const qint64 totalMs = chapter.timeUs / 1000;
        const qint64 hours = totalMs / 3600000;
        const qint64 minutes = (totalMs / 60000) % 60;
        const qint64 seconds = (totalMs / 1000) % 60;
        lines.append(QStringLiteral("%1:%2:%3 %4")
                         .arg(hours, 2, 10, QLatin1Char('0'))
                         .arg(minutes, 2, 10, QLatin1Char('0'))
                         .arg(seconds, 2, 10, QLatin1Char('0'))
                         .arg(chapter.title));
    }
    return lines.join(QLatin1Char('\n'));
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

qint64 RecorderTimeline::sessionDurationUs() const { return d->lastContentUs; }
qint64 RecorderTimeline::contentDurationUs() const { return d->contentDurationUs(); }
int RecorderTimeline::frameRate() const { return d->frameRate; }

void RecorderTimeline::setFrameRate(int frameRate)
{
    d->frameRate = qBound(1, frameRate, 240);
}

QVariantMap RecorderTimeline::toVariantMap() const
{
    QVariantMap map;
    map.insert(QStringLiteral("startUs"), static_cast<qlonglong>(d->startUs));
    map.insert(QStringLiteral("lastContentUs"), static_cast<qlonglong>(d->lastContentUs));
    map.insert(QStringLiteral("frameRate"), d->frameRate);
    map.insert(QStringLiteral("inPointUs"), static_cast<qlonglong>(d->inPointUs));
    map.insert(QStringLiteral("outPointUs"), static_cast<qlonglong>(d->outPointUs));

    QVariantList segments;
    for (const VoltraRecordedSegment &segment : d->segments)
        segments.append(segment.toVariantMap());
    map.insert(QStringLiteral("segments"), segments);

    QVariantList samples;
    for (const VoltraMotionSample &sample : d->samples) {
        QVariantMap entry;
        entry.insert(QStringLiteral("t"), static_cast<qlonglong>(sample.timeUs));
        entry.insert(QStringLiteral("m"), static_cast<double>(sample.motionEnergy));
        entry.insert(QStringLiteral("a"), static_cast<double>(sample.audioRms));
        entry.insert(QStringLiteral("c"), static_cast<double>(sample.sceneCut));
        samples.append(entry);
    }
    map.insert(QStringLiteral("samples"), samples);

    QVariantList highlights;
    for (const VoltraHighlight &highlight : d->highlights)
        highlights.append(highlight.toVariantMap());
    map.insert(QStringLiteral("highlights"), highlights);

    QVariantList chapters;
    for (const VoltraChapter &chapter : d->chapters)
        chapters.append(chapter.toVariantMap());
    map.insert(QStringLiteral("chapters"), chapters);

    map.insert(QStringLiteral("analysisStatus"), d->analysisStatus);
    map.insert(QStringLiteral("meanMotion"), d->meanMotion);
    return map;
}

void RecorderTimeline::fromVariantMap(const QVariantMap &state)
{
    d->startUs = state.value(QStringLiteral("startUs")).toLongLong();
    d->lastContentUs = state.value(QStringLiteral("lastContentUs")).toLongLong();
    d->frameRate = qBound(1, state.value(QStringLiteral("frameRate"), 30).toInt(), 240);
    d->inPointUs = state.value(QStringLiteral("inPointUs")).toLongLong();
    d->outPointUs = state.value(QStringLiteral("outPointUs"), -1).toLongLong();

    d->segments.clear();
    const QVariantList segments = state.value(QStringLiteral("segments")).toList();
    for (const QVariant &entry : segments) {
        const QVariantMap map = entry.toMap();
        VoltraRecordedSegment segment;
        segment.index = map.value(QStringLiteral("index")).toInt();
        segment.startUs = map.value(QStringLiteral("startUs")).toLongLong();
        segment.endUs = map.value(QStringLiteral("endUs")).toLongLong();
        d->segments.append(segment);
    }

    d->samples.clear();
    const QVariantList samples = state.value(QStringLiteral("samples")).toList();
    for (const QVariant &entry : samples) {
        const QVariantMap map = entry.toMap();
        VoltraMotionSample sample;
        sample.timeUs = map.value(QStringLiteral("t")).toLongLong();
        sample.motionEnergy = static_cast<float>(map.value(QStringLiteral("m")).toDouble());
        sample.audioRms = static_cast<float>(map.value(QStringLiteral("a")).toDouble());
        sample.sceneCut = static_cast<float>(map.value(QStringLiteral("c")).toDouble());
        d->samples.append(sample);
    }
    if (!d->samples.isEmpty())
        d->lastSampleUs = d->samples.last().timeUs;

    d->highlights.clear();
    const QVariantList highlights = state.value(QStringLiteral("highlights")).toList();
    for (const QVariant &entry : highlights)
        d->highlights.append(VoltraHighlight::fromVariantMap(entry.toMap()));

    d->chapters.clear();
    const QVariantList chapters = state.value(QStringLiteral("chapters")).toList();
    for (const QVariant &entry : chapters)
        d->chapters.append(VoltraChapter::fromVariantMap(entry.toMap()));

    d->analysisStatus = state.value(QStringLiteral("analysisStatus"),
                                    QStringLiteral("Restored from the project file.")).toString();
    d->meanMotion = state.value(QStringLiteral("meanMotion")).toDouble();

    emit timelineChanged();
    emit trimChanged();
    emit analysisChanged();
    emit chaptersChanged();
}