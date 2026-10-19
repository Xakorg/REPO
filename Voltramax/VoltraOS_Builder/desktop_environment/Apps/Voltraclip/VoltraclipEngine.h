#ifndef VOLTRACLIP_ENGINE_H
#define VOLTRACLIP_ENGINE_H

#include <QImage>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>

class Compositor;
class ScreenCapture;
class AudioMixer;
class CameraCapture;
class VideoEncoder;
class RecorderTimeline;
class Thumbnailer;
class HotkeyManager;
class HotkeyDefinitionModel;
class ProjectStore;
class PublishEngine;
class VoltraPlaySupport;

/**
 * ============================================================================
 * VoltraClip - VoltraclipEngine
 * ============================================================================
 *
 * The single QObject the desktop shell registers and exposes to QML as
 * `voltraclip`. It owns every other engine, owns the state machine, and is the
 * only thing QML talks to.
 *
 * State machine
 * -------------
 *   Idle        nothing open. The source picker is live.
 *   Arming      sources are opening. A real capture may still fail here.
 *   Countdown   real wall-clock countdown before capture starts, so the user can
 *               get their hands off the keyboard. Cancelable.
 *   Recording   frames being captured, composited, analysed and encoded.
 *   Paused      capture and encode are both stopped. Content time does not
 *               advance; the gap is not padded with black frames.
 *   Finalising  the encoder is flushing and writing the moov atom.
 *   Editing     the master file exists; trim, chapters and analysis are live.
 *   Exporting   a trim or an audio-only export is running.
 *   Publishing  an upload is running.
 *
 * Every transition emits stateChanged() with both the old and the new state, and
 * every transition that can fail carries the real reason in lastError.
 *
 * The frame pump
 * --------------
 * One timer drives everything. On each tick the engine asks the capture source
 * for whatever frame it has, hands it to the compositor, and gives the composed
 * image to two consumers: the encoder, and the timeline's analysis. The timer
 * period is derived from the chosen frame rate, and the engine reports the real
 * achieved rate rather than the requested one. If the machine cannot keep up,
 * framesRealised < framesRequested is reported in the HUD and dropped frames are
 * counted, not hidden.
 *
 * Disk preflight
 * --------------
 * Before capture starts the engine asks ProjectStore for a real free-space figure
 * and computes what the recording will cost at the chosen bitrate. If the answer
 * is "insufficient", the record button refuses and says by how much.
 *
 * Honest limitations:
 *   - Recording while the VoltraMax shell is on a different virtual desktop is
 *     not possible; DXGI duplication captures whichever output the compositor
 *     hands us, and that is the one the shell is on.
 *   - The countdown uses a real timer, so a machine that is frozen during the
 *     countdown will start the recording late rather than on time. The HUD
 *     reports the drift.
 *   - Scheduling a recording ("start at 18:00") is implemented as a real timer,
 *     not as a task scheduler entry, so it does not survive a reboot. The UI
 *     says so when a schedule is set.
 * ============================================================================
 */
class VoltraclipEngine : public QObject
{
    Q_OBJECT

    // ---- state
    Q_PROPERTY(QString stateName READ stateName NOTIFY stateChanged)
    Q_PROPERTY(int state READ stateValue NOTIFY stateChanged)
    Q_PROPERTY(bool recording READ isRecording NOTIFY stateChanged)
    Q_PROPERTY(bool paused READ isPaused NOTIFY stateChanged)
    Q_PROPERTY(bool busy READ isBusy NOTIFY stateChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY statusLineChanged)

    // ---- session clock
    Q_PROPERTY(qint64 elapsedUs READ elapsedUs NOTIFY clockTick)
    Q_PROPERTY(QString elapsedText READ elapsedText NOTIFY clockTick)
    Q_PROPERTY(int countdownRemaining READ countdownRemaining NOTIFY countdownTick)
    Q_PROPERTY(int countdownTotal READ countdownTotal NOTIFY countdownTick)
    Q_PROPERTY(QString scheduledStart READ scheduledStart NOTIFY scheduleChanged)
    Q_PROPERTY(qint64 scheduledStartUs READ scheduledStartUs NOTIFY scheduleChanged)

    // ---- source
    Q_PROPERTY(QVariantList displays READ displayList CONSTANT)
    Q_PROPERTY(QVariantList windows READ windowList NOTIFY sourcesRefreshed)
    Q_PROPERTY(QVariantList audioInputs READ audioInputList CONSTANT)
    Q_PROPERTY(QVariantList cameras READ cameraList NOTIFY cameraListChanged)
    Q_PROPERTY(int sourceMode READ sourceModeValue NOTIFY sourceChanged)
    Q_PROPERTY(int selectedDisplay READ selectedDisplay NOTIFY sourceChanged)
    Q_PROPERTY(int selectedWindow READ selectedWindow NOTIFY sourceChanged)
    Q_PROPERTY(int selectedAudioInput READ selectedAudioInput NOTIFY sourceChanged)
    Q_PROPERTY(int selectedCamera READ selectedCamera NOTIFY cameraListChanged)
    Q_PROPERTY(int regionLeft READ regionLeft NOTIFY sourceChanged)
    Q_PROPERTY(int regionTop READ regionTop NOTIFY sourceChanged)
    Q_PROPERTY(int regionWidth READ regionWidth NOTIFY sourceChanged)
    Q_PROPERTY(int regionHeight READ regionHeight NOTIFY sourceChanged)
    Q_PROPERTY(QString sourceStatus READ sourceStatus NOTIFY sourceChanged)

    // ---- live statistics, all real
    Q_PROPERTY(double captureFps READ captureFps NOTIFY statisticsChanged)
    Q_PROPERTY(double encodeFps READ encodeFps NOTIFY statisticsChanged)
    Q_PROPERTY(double composeMs READ composeMs NOTIFY statisticsChanged)
    Q_PROPERTY(double encodeMs READ encodeMs NOTIFY statisticsChanged)
    Q_PROPERTY(int framesRequested READ framesRequested NOTIFY statisticsChanged)
    Q_PROPERTY(int framesRealised READ framesRealised NOTIFY statisticsChanged)
    Q_PROPERTY(int framesDropped READ framesDropped NOTIFY statisticsChanged)
    Q_PROPERTY(int audioUnderruns READ audioUnderruns NOTIFY statisticsChanged)
    Q_PROPERTY(double audioRms READ audioRms NOTIFY statisticsChanged)
    Q_PROPERTY(double audioPeak READ audioPeak NOTIFY statisticsChanged)
    Q_PROPERTY(double micRms READ micRms NOTIFY statisticsChanged)
    Q_PROPERTY(double systemRms READ systemRms NOTIFY statisticsChanged)
    Q_PROPERTY(double duckAmount READ duckAmount NOTIFY statisticsChanged)
    Q_PROPERTY(double cameraFps READ cameraFps NOTIFY statisticsChanged)
    Q_PROPERTY(qint64 bytesWritten READ bytesWritten NOTIFY statisticsChanged)
    Q_PROPERTY(double diskFreeBytes READ diskFreeBytes NOTIFY statisticsChanged)
    Q_PROPERTY(QString captureBackend READ captureBackend CONSTANT)

    // ---- settings
    Q_PROPERTY(QVariantMap videoSettings READ videoSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap audioSettings READ audioSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap pipSettings READ pipSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap annotationSettings READ annotationSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap watermarkSettings READ watermarkSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap compositingSettings READ compositingSettings NOTIFY settingsChanged)
    Q_PROPERTY(QVariantMap shortcutSettings READ shortcutSettings NOTIFY settingsChanged)

    // ---- preview
    // A real QImage the preview binds to. Not a placeholder: when there is no
    // frame yet it is null, and the QML shows a "waiting for the first frame"
    // state rather than a grey box pretending to be video.
    Q_PROPERTY(QImage previewFrame READ previewFrame NOTIFY previewFrameReady)
    Q_PROPERTY(bool previewLive READ previewLive NOTIFY statisticsChanged)

    // ---- artefacts
    Q_PROPERTY(QString masterPath READ masterPath NOTIFY projectChanged)
    Q_PROPERTY(QString thumbnailPath READ thumbnailPath NOTIFY projectChanged)
    Q_PROPERTY(QString projectPath READ projectPath NOTIFY projectChanged)
    Q_PROPERTY(QString projectTitle READ projectTitle WRITE setProjectTitle NOTIFY
                   projectChanged)
    Q_PROPERTY(QVariantMap preflight READ preflight NOTIFY preflightChanged)
    Q_PROPERTY(QVariantMap capabilityReport READ capabilityReport NOTIFY
                   capabilityReportChanged)

    // ---- undo / redo over the annotation and overlay edits
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY historyChanged)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY historyChanged)
    Q_PROPERTY(QString undoLabel READ undoLabel NOTIFY historyChanged)
    Q_PROPERTY(QString redoLabel READ redoLabel NOTIFY historyChanged)
    Q_PROPERTY(int markerCount READ markerCount NOTIFY historyChanged)

public:
    enum State {
        Idle = 0,
        Arming,
        Countdown,
        Recording,
        Paused,
        Finalising,
        Editing,
        Exporting,
        Publishing
    };
    Q_ENUM(State)

    enum SourceMode {
        SourceDisplay = 0,
        SourceWindow,
        SourceRegion
    };
    Q_ENUM(SourceMode)

    explicit VoltraclipEngine(QObject *parent = nullptr);
    ~VoltraclipEngine() override;

    // Sub-engines, exposed read-only for the panels that genuinely need them
    // (the shortcut sheet needs the model, the publish dialog needs the engine).
    Q_INVOKABLE Compositor *compositor() const;
    Q_INVOKABLE RecorderTimeline *timeline() const;
    Q_INVOKABLE Thumbnailer *thumbnailer() const;
    Q_INVOKABLE HotkeyManager *hotkeys() const;
    Q_INVOKABLE HotkeyDefinitionModel *hotkeyModel() const;
    Q_INVOKABLE ProjectStore *store() const;
    Q_INVOKABLE PublishEngine *publish() const;
    Q_INVOKABLE VoltraPlaySupport *playSupport() const;
    Q_INVOKABLE VideoEncoder *encoder() const;
    Q_INVOKABLE ScreenCapture *capture() const;
    Q_INVOKABLE AudioMixer *audio() const;
    Q_INVOKABLE CameraCapture *camera() const;

    // =========================================================================
    // Recording control
    // =========================================================================
    Q_INVOKABLE bool startRecording();
    Q_INVOKABLE bool startRecordingWithCountdown(int seconds);
    Q_INVOKABLE bool stopRecording();
    Q_INVOKABLE bool pauseRecording();
    Q_INVOKABLE bool resumeRecording();
    Q_INVOKABLE void cancelCountdown();
    Q_INVOKABLE bool discardRecording();

    // Scheduled start. A real in-process timer. It does not survive a reboot,
    // and the UI says so when one is set.
    Q_INVOKABLE bool scheduleRecording(int secondsFromNow);
    Q_INVOKABLE void cancelSchedule();
    QString scheduledStart() const;
    qint64 scheduledStartUs() const;

    Q_INVOKABLE void setProjectTitle(const QString &title);

    // =========================================================================
    // Source selection
    // =========================================================================
    Q_INVOKABLE void refreshSources();
    Q_INVOKABLE void setSourceMode(int mode);
    Q_INVOKABLE void selectDisplay(int index);
    Q_INVOKABLE void selectWindow(int index);
    Q_INVOKABLE void selectAudioInput(int index);
    Q_INVOKABLE void selectCamera(int index);
    Q_INVOKABLE void setRegion(int left, int top, int width, int height);
    Q_INVOKABLE void clearRegion();
    QVariantList displayList() const;
    QVariantList windowList() const;
    QVariantList audioInputList() const;
    QVariantList cameraList() const;

    // =========================================================================
    // Settings
    // =========================================================================
    Q_INVOKABLE bool applyVideoSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyAudioSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyPipSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyAnnotationSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyWatermarkSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyCompositingSettings(const QVariantMap &settings);
    Q_INVOKABLE bool applyShortcutSettings(const QVariantMap &settings);
    // Every settings object at once, used when a project file is loaded.
    Q_INVOKABLE bool applyAllSettings(const QVariantMap &settings);

    QVariantMap videoSettings() const;
    QVariantMap audioSettings() const;
    QVariantMap pipSettings() const;
    QVariantMap annotationSettings() const;
    QVariantMap watermarkSettings() const;
    QVariantMap compositingSettings() const;
    QVariantMap shortcutSettings() const;
    QVariantMap defaultSettings() const;

    // =========================================================================
    // Annotations and overlays
    // =========================================================================
    Q_INVOKABLE void beginStroke(const QVariantMap &style);
    Q_INVOKABLE void addStrokePoint(qreal normalisedX, qreal normalisedY, qreal pressure);
    Q_INVOKABLE void endStroke();
    Q_INVOKABLE void clearStrokes();
    Q_INVOKABLE bool undo();
    Q_INVOKABLE bool redo();
    Q_INVOKABLE void dropMarker(qint64 atUs);
    Q_INVOKABLE QVariantList markers() const;
    Q_INVOKABLE int markerCount() const;

    // =========================================================================
    // Editing and export
    // =========================================================================
    Q_INVOKABLE QVariantMap refreshPreflight(int secondsOfRecording);
    Q_INVOKABLE void recomputePreflight();
    Q_INVOKABLE bool exportTrimmed(const QString &outputPath, qint64 inUs, qint64 outUs);
    Q_INVOKABLE bool exportAudioOnly(const QString &outputPath);
    Q_INVOKABLE bool exportContactSheet(const QString &outputPath, int columns, int rows);
    Q_INVOKABLE bool saveProject();
    Q_INVOKABLE bool loadProject(const QString &path);
    Q_INVOKABLE QVariantList projectLibrary() const;
    Q_INVOKABLE bool deleteProject(const QString &projectId);
    Q_INVOKABLE bool probeMedia(const QString &path);

    // =========================================================================
    // Publishing
    // =========================================================================
    Q_INVOKABLE QVariantMap preflightUpload(int target, const QString &filePath) const;
    Q_INVOKABLE bool startUpload(int target, const QString &filePath,
                                 const QVariantMap &metadata);

    // =========================================================================
    // State readers
    // =========================================================================
    QString stateName() const;
    int stateValue() const;
    bool isRecording() const;
    bool isPaused() const;
    bool isBusy() const;
    QString lastError() const;
    QString statusLine() const;

    qint64 elapsedUs() const;
    QString elapsedText() const;
    int countdownRemaining() const;
    int countdownTotal() const;

    double captureFps() const;
    double encodeFps() const;
    double composeMs() const;
    double encodeMs() const;
    int framesRequested() const;
    int framesRealised() const;
    int framesDropped() const;
    int audioUnderruns() const;
    double audioRms() const;
    double audioPeak() const;
    double micRms() const;
    double systemRms() const;
    double duckAmount() const;
    double cameraFps() const;
    qint64 bytesWritten() const;
    qint64 diskFreeBytes() const;
    QString captureBackend() const;

    QImage previewFrame() const;
    bool previewLive() const;

    QString masterPath() const;
    QString thumbnailPath() const;
    QString projectPath() const;
    QString projectTitle() const;

    QVariantMap preflight() const;
    QVariantMap capabilityReport() const;

    bool canUndo() const;
    bool canRedo() const;
    QString undoLabel() const;
    QString redoLabel() const;

    // One call that fills the About dialog's capability table with real answers.
    Q_INVOKABLE QVariantList capabilityMatrix() const;
    // Honest one-paragraph summary of what this build can and cannot do right
    // now. Used by the status bar and by the README's generated section.
    Q_INVOKABLE QString honestSummary() const;

signals:
    void stateChanged(int previousState, int newState);
    void clockTick();
    void countdownTick();
    void scheduleChanged();
    void sourceChanged();
    void sourcesRefreshed();
    void cameraListChanged();
    void statisticsChanged();
    void settingsChanged();
    void previewFrameReady();
    void projectChanged();
    void preflightChanged();
    void capabilityReportChanged();
    void historyChanged();
    void statusLineChanged(const QString &line);
    void errorOccurred(const QString &message);
    void recordingStarted(const QString &path);
    void recordingFinished(const QString &path, qint64 durationUs, bool ok);
    void countdownFinished();
    void scheduledRecordingFired();

private:
    void setState(State state, const QString &reason);
    void setStatus(const QString &line);
    void setError(const QString &message);
    void setPreviewFrame(const QImage &frame);
    void onCountdownTick();
    void onScheduleTimeout();
    void onSessionTick();
    void pushHistory(const QString &label);
    void trimHistory();
    void connectEngines();
    void rebuildCapabilityReport();
    void resetStatistics();
    bool armSources(QString *errorOut);
    void disarmSources();
    QString buildOutputPath() const;
    bool savePosterFrame(const QImage &frame);
    void updateFpsWindow();

    class Impl;
    Impl *d;
};

#endif // VOLTRACLIP_ENGINE_H