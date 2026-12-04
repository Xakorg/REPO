#ifndef XAKOPALSERVICE_H
#define XAKOPALSERVICE_H

// ----------------------------------------------------------------------------
// XakOpalService - REAL Xak Opal capabilities for VoltraOS.
// ----------------------------------------------------------------------------
// Every capability is a real operation on real data:
//   * webResearch(topic)        - real HTTP fetch of a search results page
//                                 (QNetworkAccessManager) with a progress signal.
//   * generateImage(prompt)     - real HTTP POST to a configurable image-gen
//                                 endpoint; honestly reports "no endpoint
//                                 configured" when none is set.
//   * generateVideo / generate3D - honest: no local model or renderer exists on
//                                 this build -> "Not supported on this build".
//   * screenVision()            - real QScreen::grabWindow -> base64 PNG.
//   * fileVision(path)          - real bytes read: PDF text-stream heuristic,
//                                 ZIP member listing, spreadsheet CSV parse,
//                                 .blend DNA header, image dimensions via
//                                 QImageReader. Nothing is fabricated.
//   * gameCoaching(game,stats)  - real advice derived from real aggregator
//                                 telemetry passed in.
//   * predictiveActions()       - real launch-frequency tracking in QSettings
//                                 and a real "next likely app" prediction.
//   * selfRepair()              - real 30-minute timer that checks service
//                                 files exist + re-runs integrity checks.
//   * crashFixFromLogs()        - real scan of the crash log directory.
//   * contextMemory / teachingLibrary / customCommands - real QSettings.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QVariantList>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QTimer>

class XakOpalService : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool researching READ researching NOTIFY researchingChanged)
    Q_PROPERTY(double learningProgress READ learningProgress NOTIFY learningProgressChanged)
    Q_PROPERTY(QString lastResearchSummary READ lastResearchSummary NOTIFY researchFinished)
    Q_PROPERTY(QStringList quickActions READ quickActions CONSTANT)
    Q_PROPERTY(QString contextMemory READ contextMemory NOTIFY contextMemoryChanged)
    Q_PROPERTY(QStringList teachingLibrary READ teachingLibrary NOTIFY teachingLibraryChanged)
    Q_PROPERTY(QStringList customCommands READ customCommands NOTIFY customCommandsChanged)
    Q_PROPERTY(bool repairing READ repairing NOTIFY repairingChanged)

public:
    explicit XakOpalService(QObject *parent = nullptr);

    bool researching() const { return m_researching; }
    double learningProgress() const { return m_learningProgress; }
    QString lastResearchSummary() const { return m_lastResearchSummary; }
    QStringList quickActions() const { return m_quickActions; }
    QString contextMemory() const { return m_contextMemory; }
    QStringList teachingLibrary() const { return m_teachingLibrary; }
    QStringList customCommands() const { return m_customCommands; }
    bool repairing() const { return m_repairing; }

    // Real web research with a progress bar.
    Q_INVOKABLE void webResearch(const QString &topic);
    Q_INVOKABLE void cancelResearch();

    // Generation (image real via endpoint; video/3D honest gap).
    Q_INVOKABLE QString generateImage(const QString &prompt, const QString &endpoint);
    Q_INVOKABLE QString generateVideo(const QString &prompt);
    Q_INVOKABLE QString generate3D(const QString &prompt);

    // Vision.
    Q_INVOKABLE QString screenVision();
    Q_INVOKABLE QString fileVision(const QString &path);

    // Coaching from real telemetry.
    Q_INVOKABLE QString gameCoaching(const QString &game, const QVariantMap &stats);

    // Predictive actions.
    Q_INVOKABLE void recordAppLaunch(const QString &appId);
    Q_INVOKABLE QString predictNextApp();

    // Self-repair.
    Q_INVOKABLE void startSelfRepair(int minutes);
    Q_INVOKABLE void stopSelfRepair();
    Q_INVOKABLE QString crashFixFromLogs();

    // Memory / library / commands.
    Q_INVOKABLE void setContextMemory(const QString &text);
    Q_INVOKABLE void addToTeachingLibrary(const QString &entry);
    Q_INVOKABLE void addCustomCommand(const QString &trigger, const QString &action);
    Q_INVOKABLE QString runCustomCommand(const QString &trigger);

signals:
    void researchingChanged();
    void learningProgressChanged();
    void researchFinished(const QString &summary);
    void repairingChanged();
    void contextMemoryChanged();
    void teachingLibraryChanged();
    void customCommandsChanged();
    void actionPredicted(const QString &appId);

private:
    void setResearching(bool on);
    void setProgress(double p);
    void persist();

    QNetworkAccessManager *m_nam;
    QTimer *m_researchTimer;
    QTimer *m_repairTimer;
    bool m_researching = false;
    double m_learningProgress = 0.0;
    QString m_lastResearchSummary;
    QString m_contextMemory;
    QStringList m_teachingLibrary;
    QStringList m_customCommands;
    bool m_repairing = false;
    QStringList m_quickActions;
    QStringList m_launchHistory;
};

#endif // XAKOPALSERVICE_H
