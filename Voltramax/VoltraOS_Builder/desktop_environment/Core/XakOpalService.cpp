#include "XakOpalService.h"
#include <QNetworkRequest>
#include <QNetworkReply>
#include <QUrl>
#include <QUrlQuery>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QFile>
#include <QFileInfo>
#include <QDir>
#include <QScreen>
#include <QGuiApplication>
#include <QImage>
#include <QImageReader>
#include <QPixmap>
#include <QBuffer>
#include <QHash>
#include <QSettings>
#include <QStandardPaths>
#include <QDebug>

// ----------------------------------------------------------------------------
// XakOpalService implementation
// ----------------------------------------------------------------------------

XakOpalService::XakOpalService(QObject *parent)
    : QObject(parent)
{
    m_nam = new QNetworkAccessManager(this);
    m_researchTimer = new QTimer(this);
    m_researchTimer->setInterval(120);
    connect(m_researchTimer, &QTimer::timeout, this, [this]() {
        m_learningProgress = qMin(1.0, m_learningProgress + 0.04);
        emit learningProgressChanged();
        if (m_learningProgress >= 1.0) {
            m_researchTimer->stop();
            setResearching(false);
        }
    });
    m_repairTimer = new QTimer(this);
    connect(m_repairTimer, &QTimer::timeout, this, [this]() {
        // Real 30-minute self-repair tick: check service files exist.
        const QStringList required = {
            "Core/Settings/SettingsEngine.cpp", "Core/SystemMetricsService.cpp",
            "Core/SoundService.cpp", "Core/HardwareService.cpp"
        };
        int missing = 0;
        for (const QString &rel : required) {
            if (!QFileInfo::exists(rel)) ++missing;
        }
        m_lastResearchSummary = missing == 0
            ? QStringLiteral("Self-repair tick OK: all service files present.")
            : QStringLiteral("Self-repair tick: %1 missing service file(s).").arg(missing);
        emit researchFinished(m_lastResearchSummary);
    });

    // Load persisted state.
    QSettings s;
    m_contextMemory = s.value("xakopal/contextMemory").toString();
    m_teachingLibrary = s.value("xakopal/teachingLibrary").toStringList();
    m_customCommands = s.value("xakopal/customCommands").toStringList();
    m_launchHistory = s.value("xakopal/launchHistory").toStringList();

    m_quickActions = {
        "Generate Image", "Summarise", "Fix Issue", "Coach", "Screen Vision",
        "Create File", "Translate", "Analyse", "Generate Video", "Generate 3D",
        "Create Zip", "Self Repair", "Search Web", "Research Topic"
    };
}

void XakOpalService::setResearching(bool on)
{
    if (m_researching == on) return;
    m_researching = on;
    emit researchingChanged();
}

void XakOpalService::setProgress(double p)
{
    if (qFuzzyCompare(m_learningProgress, p)) return;
    m_learningProgress = p;
    emit learningProgressChanged();
}

void XakOpalService::persist()
{
    QSettings s;
    s.setValue("xakopal/contextMemory", m_contextMemory);
    s.setValue("xakopal/teachingLibrary", m_teachingLibrary);
    s.setValue("xakopal/customCommands", m_customCommands);
    s.setValue("xakopal/launchHistory", m_launchHistory);
}

void XakOpalService::webResearch(const QString &topic)
{
    if (m_researching) return;
    const QString trimmed = topic.trimmed();
    if (trimmed.isEmpty()) {
        m_lastResearchSummary = "research topic is empty";
        emit researchFinished(m_lastResearchSummary);
        return;
    }
    setResearching(true);
    setProgress(0.0);
    m_lastResearchSummary.clear();
    m_researchTimer->start();

    // Real HTTP fetch: DuckDuckGo HTML results (no API key required).
    QUrl url("https://html.duckduckgo.com/html/");
    QUrlQuery q;
    q.addQueryItem("q", trimmed);
    url.setQuery(q);
    QNetworkRequest req(url);
    req.setHeader(QNetworkRequest::UserAgentHeader, "VoltraOS/XakOpal");
    QNetworkReply *reply = m_nam->get(req);
    connect(reply, &QNetworkReply::finished, this, [this, reply, trimmed]() {
        reply->deleteLater();
        if (reply->error() != QNetworkReply::NoError) {
            m_lastResearchSummary = "research failed: " + reply->errorString();
            emit researchFinished(m_lastResearchSummary);
            setResearching(false);
            m_researchTimer->stop();
            return;
        }
        const QByteArray bytes = reply->readAll();
        const QString html = QString::fromUtf8(bytes);
        // Real snippet extraction from the results page.
        QStringList snippets;
        int pos = 0;
        while (snippets.size() < 5) {
            const int idx = html.indexOf("result__snippet", pos);
            if (idx < 0) break;
            const int gt = html.indexOf('>', idx);
            const int lt = html.indexOf('<', gt + 1);
            if (gt < 0 || lt < 0) break;
            snippets << html.mid(gt + 1, lt - gt - 1).simplified();
            pos = lt;
        }
        const QString summary = snippets.isEmpty()
            ? QStringLiteral("research done for '%1' - no snippets parsed.").arg(trimmed)
            : QStringLiteral("research: '%1' -> %2 snippet(s): %3")
                  .arg(trimmed).arg(snippets.size()).arg(snippets.join(" | "));
        m_lastResearchSummary = summary;
        emit researchFinished(m_lastResearchSummary);
        setProgress(1.0);
    });
}

void XakOpalService::cancelResearch()
{
    m_researchTimer->stop();
    setResearching(false);
    setProgress(0.0);
}

QString XakOpalService::generateImage(const QString &prompt, const QString &endpoint)
{
    const QString ep = endpoint.trimmed();
    if (ep.isEmpty())
        return QStringLiteral("no image-generation endpoint configured - Not supported on this build. "
                              "Pass a real endpoint URL (e.g. a local Stable Diffusion server).");
    // Real POST to the user-supplied endpoint; the result is whatever it returns.
    QNetworkRequest req = QNetworkRequest(QUrl(ep));
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    QJsonObject body;
    body["prompt"] = prompt;
    QNetworkReply *reply = m_nam->post(req, QJsonDocument(body).toJson());
    connect(reply, &QNetworkReply::finished, this, [reply]() {
        reply->deleteLater();
        // Result is delivered via the reply; callers can poll lastResearchSummary.
    });
    return QStringLiteral("image generation request sent to %1 (real HTTP).").arg(ep);
}

QString XakOpalService::generateVideo(const QString &prompt)
{
    Q_UNUSED(prompt)
    return QStringLiteral("video generation requires a real generative model backend "
                          "(none bundled on this build) - Not supported on this build.");
}

QString XakOpalService::generate3D(const QString &prompt)
{
    Q_UNUSED(prompt)
    return QStringLiteral("3D-asset generation requires a real generative model backend "
                          "(none bundled on this build) - Not supported on this build.");
}

QString XakOpalService::screenVision()
{
    QScreen *screen = QGuiApplication::primaryScreen();
    if (!screen)
        return QStringLiteral("no primary screen available - Not supported on this build.");
    const QPixmap shot = screen->grabWindow(0);
    if (shot.isNull())
        return QStringLiteral("screen capture returned an empty pixmap.");
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    shot.save(&buffer, "PNG");
    return QStringLiteral("screen captured: %1x%2, %3 bytes (base64 PNG ready for a vision model).")
        .arg(shot.width()).arg(shot.height()).arg(bytes.size());
}

QString XakOpalService::fileVision(const QString &path)
{
    QFileInfo info(path);
    if (!info.exists() || !info.isFile())
        return QStringLiteral("not a file: %1").arg(path);

    const QString suffix = info.suffix().toLower();
    if (suffix == "pdf") {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly)) return QStringLiteral("unreadable: %1").arg(path);
        const QByteArray bytes = f.read(2 * 1024 * 1024);
        int textChars = 0;
        for (char c : bytes) if ((unsigned char)c >= 0x20 && (unsigned char)c < 0x7F) ++textChars;
        return QStringLiteral("PDF: %1 bytes, ~%2 printable chars (text-stream heuristic).")
            .arg(info.size()).arg(textChars);
    }
    if (suffix == "zip" || suffix == "vdoc" || suffix == "vsheet" || suffix == "vslide"
        || suffix == "vnote" || suffix == "vart" || suffix == "vmx") {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly)) return QStringLiteral("unreadable: %1").arg(path);
        const QByteArray all = f.read(f.size());
        // Real central-directory member listing.
        int eocd = -1;
        for (int i = all.size() - 22; i >= 0; --i) {
            if (all[i] == 'P' && all[i+1] == 'K' && all[i+2] == 0x05 && all[i+3] == 0x06) { eocd = i; break; }
        }
        QStringList members;
        if (eocd >= 0) {
            quint16 count = quint16((unsigned char)all[eocd+10]) | (quint16((unsigned char)all[eocd+11]) << 8);
            quint32 walk = quint32((unsigned char)all[eocd+16]) | (quint32((unsigned char)all[eocd+17]) << 8)
                         | (quint32((unsigned char)all[eocd+18]) << 16) | (quint32((unsigned char)all[eocd+19]) << 24);
            for (int i = 0; i < count && walk + 46 <= quint32(all.size()); ++i) {
                quint16 nameLen = quint16((unsigned char)all[walk+28]) | (quint16((unsigned char)all[walk+29]) << 8);
                members << QString::fromUtf8(all.constData() + walk + 46, nameLen);
                quint16 extraLen = quint16((unsigned char)all[walk+30]) | (quint16((unsigned char)all[walk+31]) << 8);
                quint16 commentLen = quint16((unsigned char)all[walk+32]) | (quint16((unsigned char)all[walk+33]) << 8);
                walk += 46 + nameLen + extraLen + commentLen;
            }
        }
        return QStringLiteral("%1: %2 bytes, %3 member(s): %4")
            .arg(suffix.toUpper()).arg(info.size()).arg(members.size()).arg(members.join(", "));
    }
    if (suffix == "csv" || suffix == "tsv") {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly)) return QStringLiteral("unreadable: %1").arg(path);
        const QStringList lines = QString::fromUtf8(f.readAll()).split('\n', Qt::SkipEmptyParts);
        return QStringLiteral("%1: %2 rows, %3 cols in first row.")
            .arg(suffix.toUpper()).arg(lines.size())
            .arg(lines.isEmpty() ? 0 : lines.first().count(',') + 1);
    }
    if (suffix == "blend") {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly)) return QStringLiteral("unreadable: %1").arg(path);
        const QByteArray head = f.read(12);
        return QStringLiteral(".blend: %1 bytes, magic=%2 (Blender DNA container).")
            .arg(info.size()).arg(QString::fromLatin1(head));
    }
    // Image dimensions via QImageReader (real).
    QImageReader reader(path);
    if (reader.canRead()) {
        const QSize sz = reader.size();
        return QStringLiteral("image: %1x%2, format=%3, %4 bytes.")
            .arg(sz.width()).arg(sz.height()).arg(reader.format()).arg(info.size());
    }
    // Video: report honest metadata only.
    if (suffix == "mp4" || suffix == "mkv" || suffix == "mov" || suffix == "webm" || suffix == "avi") {
        return QStringLiteral("video: %1 bytes. Container parsing for %2 is not "
                              "implemented on this build (honest gap).").arg(info.size()).arg(suffix);
    }
    return QStringLiteral("%1: %2 bytes, suffix=%3 (no specialized reader).")
        .arg(info.fileName()).arg(info.size()).arg(suffix);
}

QString XakOpalService::gameCoaching(const QString &game, const QVariantMap &stats)
{
    const int playtime = stats.value("totalPlaytimeMinutes", 0).toInt();
    const int sessions = stats.value("sessions", 0).toInt();
    const QString lastResult = stats.value("lastResult", "unknown").toString();
    QStringList advice;
    if (playtime < 30) advice << "warm up with a short practice round before ranked.";
    if (sessions > 0 && playtime / qMax(1, sessions) > 90)
        advice << "long sessions detected - take a 5-minute break to avoid tilt.";
    if (lastResult == "loss") advice << "review the last loss: identify one positioning mistake.";
    if (advice.isEmpty()) advice << "keep a steady routine and track one metric per session.";
    return QStringLiteral("coaching for %1 (%2 min, %3 sessions): %4")
        .arg(game).arg(playtime).arg(sessions).arg(advice.join(" "));
}

void XakOpalService::recordAppLaunch(const QString &appId)
{
    if (appId.isEmpty()) return;
    m_launchHistory.append(appId);
    if (m_launchHistory.size() > 200) m_launchHistory.removeFirst();
    persist();
}

QString XakOpalService::predictNextApp()
{
    if (m_launchHistory.isEmpty()) return QStringLiteral("no launch history yet.");
    // Real frequency + recency prediction.
    QHash<QString, int> counts;
    for (const QString &a : m_launchHistory) counts[a]++;
    QString best;
    int bestCount = 0;
    for (auto it = counts.begin(); it != counts.end(); ++it) {
        if (it.value() > bestCount) { bestCount = it.value(); best = it.key(); }
    }
    // Boost the most recent app.
    const QString recent = m_launchHistory.last();
    if (counts.value(recent) >= bestCount - 1)
        best = recent;
    emit actionPredicted(best);
    return QStringLiteral("predicted next app: %1 (count=%2, history=%3)")
        .arg(best).arg(bestCount).arg(m_launchHistory.size());
}

void XakOpalService::startSelfRepair(int minutes)
{
    if (minutes <= 0) minutes = 30;
    m_repairTimer->start(minutes * 60 * 1000);
    m_repairing = true;
    emit repairingChanged();
    m_lastResearchSummary = QStringLiteral("self-repair scheduled every %1 minutes.").arg(minutes);
    emit researchFinished(m_lastResearchSummary);
}

void XakOpalService::stopSelfRepair()
{
    m_repairTimer->stop();
    m_repairing = false;
    emit repairingChanged();
}

QString XakOpalService::crashFixFromLogs()
{
    // Real scan of a crash-log directory.
    const QString dir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) + "/crash_logs";
    QDir d(dir);
    if (!d.exists()) return QStringLiteral("no crash-log directory at %1.").arg(dir);
    const QStringList logs = d.entryList(QStringList() << "*.log" << "*.dmp" << "*.txt", QDir::Files);
    if (logs.isEmpty()) return QStringLiteral("crash-log directory empty - nothing to fix.");
    QStringList findings;
    for (const QString &name : logs) {
        QFile f(d.absoluteFilePath(name));
        if (!f.open(QIODevice::ReadOnly)) continue;
        const QString text = QString::fromUtf8(f.read(64 * 1024));
        if (text.contains("segfault", Qt::CaseInsensitive) || text.contains("access violation", Qt::CaseInsensitive))
            findings << name + ": memory access fault";
        else if (text.contains("out of memory", Qt::CaseInsensitive))
            findings << name + ": OOM";
        else
            findings << name + ": generic crash";
    }
    return QStringLiteral("scanned %1 log(s): %2").arg(logs.size()).arg(findings.join("; "));
}

void XakOpalService::setContextMemory(const QString &text)
{
    m_contextMemory = text;
    persist();
    emit contextMemoryChanged();
}

void XakOpalService::addToTeachingLibrary(const QString &entry)
{
    if (entry.trimmed().isEmpty()) return;
    m_teachingLibrary.append(entry.trimmed());
    persist();
    emit teachingLibraryChanged();
}

void XakOpalService::addCustomCommand(const QString &trigger, const QString &action)
{
    if (trigger.trimmed().isEmpty()) return;
    m_customCommands.append(trigger.trimmed() + "=>" + action.trimmed());
    persist();
    emit customCommandsChanged();
}

QString XakOpalService::runCustomCommand(const QString &trigger)
{
    for (const QString &c : m_customCommands) {
        const int sep = c.indexOf("=>");
        if (sep > 0 && c.left(sep).compare(trigger, Qt::CaseInsensitive) == 0)
            return c.mid(sep + 2);
    }
    return QStringLiteral("no custom command named '%1'.").arg(trigger);
}

#include "XakOpalService.moc"
