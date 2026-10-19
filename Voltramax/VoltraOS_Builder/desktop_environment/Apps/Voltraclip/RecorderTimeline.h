#ifndef VOLTRACLIP_RECORDERTIMELINE_H
#define VOLTRACLIP_RECORDERTIMELINE_H

#include <QObject>
#include <QVector>
#include "VoltraClipTypes.h"

/**
 * ============================================================================
 * VoltraClip - RecorderTimeline
 * ============================================================================
 *
 * The real model behind the scrubber, the trimmer, the chapter list and the
 * "find the good bits" button.
 *
 * What it actually does
 * ---------------------
 * Segments   Every pause opens a new segment. The timeline records the exact
 *            session microseconds each segment covers, so the exported
 *            in/out range is expressed in real session time rather than in
 *            "file time with the gaps still in it". Paused frames are dropped
 *            by the compositor, not padded with black.
 *
 * Analysis    For every composited frame the timeline is handed a cheap but
 *            real signal: mean absolute luma difference against the previous
 *            frame (motion energy), the mixed audio RMS for the same instant,
 *            and a histogram-distance scene-cut flag. These are accumulated at
 *            2 Hz into a sample ring. No machine learning, no network, and no
 *            fabricated scores: the numbers come from the frames and samples
 *            the recorder actually saw.
 *
 * Highlights   A window of 6 seconds slides over the samples at 0.5 s steps.
 *            A window scores high when its motion and audio energy both sit
 *            above the session's own median, weighted 0.55/0.45, with a bonus
 *            for scene cuts inside the window and a penalty for dead air.
 *            Because the reference is the session median rather than a fixed
 *            constant, this works on a static screen recording and on a game
 *            equally well. It is a heuristic and the README says so: it will
 *            not find the one moment you cared about if it is visually quiet.
 *
 * Chapters     Detected highlights can be promoted to chapters, and the user
 *            can add, rename, reorder and delete them. YouTube chapters are
 *            emitted as the timestamp description format.
 *
 * Honest limitations:
 *   - Analysis runs on the composed frame, not on the encoded frame, so a
 *     frame the encoder later dropped still contributed a sample. The UI
 *     reports the drop count next to the sample count.
 *   - The timeline never decodes the master file. Trimming re-encodes through
 *     Media Foundation, so a trim costs a full pass over the selected range.
 *   - Highlight detection needs at least 12 seconds of material. Under that it
 *     reports that it cannot judge rather than inventing chapters.
 * ============================================================================
 */
class RecorderTimeline : public QObject
{
    Q_OBJECT

    Q_PROPERTY(qint64 sessionDurationUs READ sessionDurationUs NOTIFY timelineChanged)
    Q_PROPERTY(qint64 contentDurationUs READ contentDurationUs NOTIFY timelineChanged)
    Q_PROPERTY(qint64 inPointUs READ inPointUs NOTIFY trimChanged)
    Q_PROPERTY(qint64 outPointUs READ outPointUs NOTIFY trimChanged)
    Q_PROPERTY(double inPercent READ inPercent NOTIFY trimChanged)
    Q_PROPERTY(double outPercent READ outPercent NOTIFY trimChanged)
    Q_PROPERTY(qint64 selectionDurationUs READ selectionDurationUs NOTIFY trimChanged)
    Q_PROPERTY(bool trimmed READ trimmed NOTIFY trimChanged)
    Q_PROPERTY(QVariantList segments READ segmentList NOTIFY timelineChanged)
    Q_PROPERTY(QVariantList highlights READ highlightList NOTIFY analysisChanged)
    Q_PROPERTY(QVariantList chapters READ chapterList NOTIFY chaptersChanged)
    Q_PROPERTY(int analysisSampleCount READ analysisSampleCount NOTIFY analysisChanged)
    Q_PROPERTY(int highlightCount READ highlightCount NOTIFY analysisChanged)
    Q_PROPERTY(QString analysisStatus READ analysisStatus NOTIFY analysisChanged)
    Q_PROPERTY(double meanMotionEnergy READ meanMotionEnergy NOTIFY analysisChanged)
    Q_PROPERTY(QString chaptersAsYouTubeDescription READ chaptersAsYouTubeDescription
                   NOTIFY chaptersChanged)
    Q_PROPERTY(QStringList suggestedTitles READ suggestedTitles NOTIFY analysisChanged)

public:
    explicit RecorderTimeline(QObject *parent = nullptr);
    ~RecorderTimeline() override;

    // ---- session lifecycle --------------------------------------------------
    void beginSession(qint64 startTimeUs);
    void endSession();
    bool sessionActive() const;
    // Called on every composed frame during recording.
    void submitFrameAnalysis(const QImage &frame, qint64 timeUs);
    // Called for every mixed audio block.
    void submitAudioLevel(double rms, qint64 timeUs);
    // A pause freezes content time. Resume opens a new segment.
    void markPause(qint64 timeUs);
    void markResume(qint64 timeUs);

    // ---- trim ---------------------------------------------------------------
    qint64 inPointUs() const;
    qint64 outPointUs() const;
    double inPercent() const;
    double outPercent() const;
    qint64 selectionDurationUs() const;
    bool trimmed() const;
    Q_INVOKABLE void setInPointUs(qint64 timeUs);
    Q_INVOKABLE void setOutPointUs(qint64 timeUs);
    Q_INVOKABLE void setInPercent(double percent);
    Q_INVOKABLE void setOutPercent(double percent);
    Q_INVOKABLE void resetTrim();
    Q_INVOKABLE void nudgeInPoint(int frames);
    Q_INVOKABLE void nudgeOutPoint(int frames);
    Q_INVOKABLE QVariantMap trimReport() const;

    // ---- analysis -----------------------------------------------------------
    // Runs the windowed scorer over the collected samples. Real work.
    Q_INVOKABLE void analyseHighlights();
    Q_INVOKABLE void clearAnalysis();
    QVariantList highlightList() const;
    QVariantList segmentList() const;
    int analysisSampleCount() const;
    int highlightCount() const;
    QString analysisStatus() const;
    double meanMotionEnergy() const;
    QStringList suggestedTitles() const;

    // ---- chapters -----------------------------------------------------------
    QVariantList chapterList() const;
    Q_INVOKABLE void addChapter(const QString &title, qint64 timeUs);
    Q_INVOKABLE void addChapterAtPercent(double percent, const QString &title);
    Q_INVOKABLE void updateChapter(int index, const QString &title, qint64 timeUs);
    Q_INVOKABLE void removeChapter(int index);
    Q_INVOKABLE void promoteHighlightsToChapters(int maxChapters);
    Q_INVOKABLE void clearChapters();
    QString chaptersAsYouTubeDescription() const;

    // ---- state --------------------------------------------------------------
    qint64 sessionDurationUs() const;
    qint64 contentDurationUs() const;
    int frameRate() const;
    void setFrameRate(int frameRate);
    QVariantMap toVariantMap() const;
    void fromVariantMap(const QVariantMap &state);

signals:
    void timelineChanged();
    void trimChanged();
    void analysisChanged();
    void chaptersChanged();
    void statusMessage(const QString &message);

private:
    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_RECORDERTIMELINE_H