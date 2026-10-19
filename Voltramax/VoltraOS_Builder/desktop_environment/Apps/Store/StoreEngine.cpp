#include "StoreEngine.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QProcess>
#include <QRegularExpression>
#include <QSet>
#include <QStandardPaths>
#include <algorithm>

namespace {
QString normalizedKey(QString key)
{
    key.remove(QRegularExpression(QStringLiteral("[^A-Za-z0-9]")));
    return key.toLower();
}

QString valueFor(const QJsonObject &object, const QStringList &keys)
{
    for (auto it = object.begin(); it != object.end(); ++it) {
        const QString actualKey = normalizedKey(it.key());
        for (const QString &key : keys) {
            if (actualKey == normalizedKey(key))
                return it.value().toString().trimmed();
        }
    }
    return {};
}

QString appNameFromId(QString appId)
{
    const qsizetype dot = appId.lastIndexOf(QLatin1Char('.'));
    QString name = dot >= 0 ? appId.mid(dot + 1) : appId;
    name.replace(QLatin1Char('_'), QLatin1Char(' '));
    return name;
}
}

StoreEngine::StoreEngine(QObject *parent)
    : QObject(parent), m_process(new QProcess(this)), m_catalogProcess(new QProcess(this))
{
    m_flatpakAvailable = commandAvailable(QStringLiteral("flatpak"));

    connect(m_process, &QProcess::finished, this, [this](int exitCode, QProcess::ExitStatus exitStatus) {
        const QString output = QString::fromLocal8Bit(m_process->readAll()).trimmed();
        const QString completedOperation = m_operation;
        m_operation.clear();
        m_busy = false;
        if (exitStatus != QProcess::NormalExit || exitCode != 0) {
            setStatus(output.isEmpty() ? QStringLiteral("The Flatpak operation failed. Check your connection and try again.") : output);
            return;
        }
        if (completedOperation == QLatin1String("add-remote")) {
            m_flathubConfigured = true;
            emit catalogChanged();
            refresh();
            return;
        }
        setStatus(QStringLiteral("Installation completed."));
        emit operationChanged();
        refresh();
    });

    connect(m_catalogProcess, &QProcess::finished, this, [this](int exitCode, QProcess::ExitStatus exitStatus) {
        const QByteArray output = m_catalogProcess->readAllStandardOutput();
        const QString error = QString::fromLocal8Bit(m_catalogProcess->readAllStandardError()).trimmed();
        m_busy = false;
        if (exitStatus != QProcess::NormalExit || exitCode != 0) {
            m_applications.clear();
            emit catalogChanged();
            setStatus(error.isEmpty() ? QStringLiteral("Could not load the Flathub catalog.") : error);
            return;
        }
        const bool parsed = parseCatalog(output);
        if (parsed)
            m_statusMessage = QStringLiteral("Loaded %1 apps from Flathub.").arg(m_applications.size());
        emit catalogChanged();
        emit operationChanged();
    });

    refresh();
}

bool StoreEngine::commandAvailable(const QString &command) const
{
    return !QStandardPaths::findExecutable(command).isEmpty();
}

QString StoreEngine::runCommand(const QString &program, const QStringList &arguments) const
{
    QProcess process;
    process.start(program, arguments);
    if (!process.waitForStarted(2000) || !process.waitForFinished(10000)
        || process.exitStatus() != QProcess::NormalExit || process.exitCode() != 0)
        return {};
    return QString::fromLocal8Bit(process.readAllStandardOutput()).trimmed();
}

void StoreEngine::setStatus(const QString &message)
{
    m_statusMessage = message;
    emit operationChanged();
}

void StoreEngine::refresh()
{
    if (m_busy)
        return;
    m_applications.clear();
    if (!m_flatpakAvailable) {
        m_flathubConfigured = false;
        setStatus(QStringLiteral("Flatpak is not installed on this system."));
        emit catalogChanged();
        return;
    }

    const QString remotes = runCommand(QStringLiteral("flatpak"), {QStringLiteral("--user"), QStringLiteral("remotes"), QStringLiteral("--columns=name")});
    m_flathubConfigured = remotes.split(QLatin1Char('\n'), Qt::SkipEmptyParts).contains(QStringLiteral("flathub"));
    emit catalogChanged();
    if (!m_flathubConfigured) {
        setStatus(QStringLiteral("Connect Flathub to browse and install its full app catalog."));
        return;
    }
    loadRemoteCatalog();
}

void StoreEngine::addFlathub()
{
    if (!m_flatpakAvailable || m_busy || m_flathubConfigured)
        return;
    startOperation(QStringLiteral("flatpak"),
        {QStringLiteral("--user"), QStringLiteral("remote-add"), QStringLiteral("--if-not-exists"),
         QStringLiteral("flathub"), QStringLiteral("https://dl.flathub.org/repo/flathub.flatpakrepo")},
        QStringLiteral("Adding Flathub for this user…"), QStringLiteral("add-remote"));
}

void StoreEngine::loadRemoteCatalog()
{
    if (m_busy)
        return;
    m_busy = true;
    m_statusMessage = QStringLiteral("Loading the full Flathub catalog…");
    emit operationChanged();
    m_catalogProcess->setProcessChannelMode(QProcess::SeparateChannels);
    m_catalogProcess->start(QStringLiteral("flatpak"), {
        QStringLiteral("--user"), QStringLiteral("remote-ls"), QStringLiteral("--app"), QStringLiteral("--json"),
        QStringLiteral("--columns=application,name,description,version,branch,origin"), QStringLiteral("flathub")
    });
    if (!m_catalogProcess->waitForStarted(2000)) {
        m_busy = false;
        setStatus(QStringLiteral("Could not start Flatpak: %1").arg(m_catalogProcess->errorString()));
    }
}

bool StoreEngine::parseCatalog(const QByteArray &json)
{
    QJsonParseError parseError;
    const QJsonDocument document = QJsonDocument::fromJson(json, &parseError);
    if (parseError.error != QJsonParseError::NoError || document.isNull()) {
        m_applications.clear();
        setStatus(QStringLiteral("Flatpak returned an unreadable catalog. Update Flatpak to a version with JSON catalog output."));
        return false;
    }

    QJsonArray rows;
    QJsonArray columns;
    if (document.isArray()) {
        rows = document.array();
    } else {
        const QJsonObject root = document.object();
        for (const QString &key : {QStringLiteral("rows"), QStringLiteral("apps"), QStringLiteral("results"), QStringLiteral("data"), QStringLiteral("items")}) {
            if (root.value(key).isArray()) {
                rows = root.value(key).toArray();
                break;
            }
        }
        if (root.value(QStringLiteral("columns")).isArray())
            columns = root.value(QStringLiteral("columns")).toArray();
        if (rows.isEmpty() && root.value(QStringLiteral("entries")).isArray())
            rows = root.value(QStringLiteral("entries")).toArray();
        if (rows.isEmpty() && columns.isEmpty()) {
            for (const QJsonValue &value : root)
                if (value.isObject()) rows.append(value);
        }
    }

    QSet<QString> installedIds;
    for (const QStringList &scope : {QStringList{QStringLiteral("--user")}, QStringList{}}) {
        QStringList args = scope;
        args << QStringLiteral("list") << QStringLiteral("--app") << QStringLiteral("--columns=application");
        const QString installedOutput = runCommand(QStringLiteral("flatpak"), args);
        for (const QString &line : installedOutput.split(QLatin1Char('\n'), Qt::SkipEmptyParts)) {
            const QString id = line.trimmed();
            if (id.contains(QLatin1Char('.')))
                installedIds.insert(id);
        }
    }

    m_applications.clear();
    QSet<QString> seenIds;
    for (const QJsonValue &row : rows) {
        QJsonObject app;
        if (row.isObject()) {
            app = row.toObject();
        } else if (row.isArray()) {
            const QJsonArray values = row.toArray();
            for (qsizetype i = 0; i < values.size(); ++i) {
                const QString key = i < columns.size() ? columns.at(i).toString()
                    : QStringList{QStringLiteral("application"), QStringLiteral("name"), QStringLiteral("description"), QStringLiteral("version"), QStringLiteral("branch"), QStringLiteral("origin")}.value(i);
                if (!key.isEmpty()) app.insert(key, values.at(i));
            }
        }

        const QString appId = valueFor(app, {QStringLiteral("application"), QStringLiteral("application id"), QStringLiteral("app"), QStringLiteral("id")});
        if (appId.isEmpty() || seenIds.contains(appId))
            continue;
        seenIds.insert(appId);
        const QString name = valueFor(app, {QStringLiteral("name"), QStringLiteral("title")});
        QVariantMap item;
        item.insert(QStringLiteral("id"), appId);
        item.insert(QStringLiteral("name"), name.isEmpty() ? appNameFromId(appId) : name);
        item.insert(QStringLiteral("publisher"), valueFor(app, {QStringLiteral("origin"), QStringLiteral("remote")}));
        item.insert(QStringLiteral("description"), valueFor(app, {QStringLiteral("description"), QStringLiteral("summary"})));
        item.insert(QStringLiteral("version"), valueFor(app, {QStringLiteral("version")}));
        item.insert(QStringLiteral("branch"), valueFor(app, {QStringLiteral("branch")}));
        item.insert(QStringLiteral("installed"), installedIds.contains(appId));
        item.insert(QStringLiteral("icon"), (name.isEmpty() ? appNameFromId(appId) : name).left(1).toUpper());
        m_applications.append(item);
    }

    std::sort(m_applications.begin(), m_applications.end(), [](const QVariant &left, const QVariant &right) {
        return left.toMap().value(QStringLiteral("name")).toString().compare(
            right.toMap().value(QStringLiteral("name")).toString(), Qt::CaseInsensitive) < 0;
    });
    return true;
}

void StoreEngine::startOperation(const QString &program, const QStringList &arguments,
                                 const QString &status, const QString &operation)
{
    if (m_busy)
        return;
    m_busy = true;
    m_operation = operation;
    m_statusMessage = status;
    emit operationChanged();
    m_process->setProcessChannelMode(QProcess::MergedChannels);
    m_process->start(program, arguments);
    if (!m_process->waitForStarted(2000)) {
        m_busy = false;
        m_operation.clear();
        setStatus(QStringLiteral("Could not start %1: %2").arg(program, m_process->errorString()));
    }
}

void StoreEngine::install(const QString &applicationId)
{
    if (!m_flathubConfigured) {
        setStatus(QStringLiteral("Connect Flathub before installing apps."));
        return;
    }
    if (m_busy)
        return;
    const bool catalogContainsApp = std::any_of(m_applications.cbegin(), m_applications.cend(), [&applicationId](const QVariant &item) {
        return item.toMap().value(QStringLiteral("id")).toString() == applicationId;
    });
    if (!catalogContainsApp) {
        setStatus(QStringLiteral("That app is not in the current Flathub catalog."));
        return;
    }
    startOperation(QStringLiteral("flatpak"), {
        QStringLiteral("--user"), QStringLiteral("install"), QStringLiteral("--noninteractive"),
        QStringLiteral("flathub"), applicationId
    }, QStringLiteral("Installing %1…").arg(applicationId), QStringLiteral("install"));
}
