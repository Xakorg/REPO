#include "SettingsEngine.h"
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QFile>
#include <QDebug>

namespace Xakcode {
namespace Settings {

SettingsEngine::SettingsEngine(QObject *parent)
    : QObject(parent)
    , m_settings(QSettings::UserScope, "Xakteir", "Xakcode")
    , m_themeId(m_settings.value("appearance/theme", "xakcode-dark").toString())
    , m_fontSize(m_settings.value("editor/fontSize", 14).toInt())
    , m_tabSize(m_settings.value("editor/tabSize", 4).toInt())
    , m_wrapLines(m_settings.value("editor/wrap", false).toBool())
    , m_showMinimap(m_settings.value("editor/minimap", true).toBool())
    , m_showLineNumbers(m_settings.value("editor/lineNumbers", true).toBool())
    , m_projectName(m_settings.value("workspace/projectName", "Xakcode Project").toString())
    , m_entryPoint(m_settings.value("workspace/entryPoint", "src/app/code/page.tsx").toString())
    , m_defaultAiModel(m_settings.value("ai/model", "gemini-2.5-flash").toString())
    , m_netAllowList(m_settings.value("network/allowList").toStringList())
    , m_lastWorkspace(m_settings.value("workspace/last", QString()).toString())
    , m_persistSessions(m_settings.value("sessions/persist", true).toBool())
    , m_maxAiSteps(m_settings.value("ai/maxSteps", 10).toInt())
    , m_hasAiKey(!m_settings.value("ai/apiKey").toString().isEmpty())
{
    if (m_netAllowList.isEmpty()) {
        m_netAllowList = QStringList()
                << "localhost:*"
                << "127.0.0.1:*"
                << "generativelanguage.googleapis.com:*"
                << "*.voltraos.local";
        m_settings.setValue("network/allowList", m_netAllowList);
    }
    if (m_fontSize < 8) {
        m_fontSize = 14;
    }
    if (m_tabSize < 1) {
        m_tabSize = 4;
    }
    if (m_maxAiSteps < 1) {
        m_maxAiSteps = 10;
    }
}

SettingsEngine::~SettingsEngine()
{
    persist();
}

QString SettingsEngine::themeId() const
{
    return m_themeId;
}

void SettingsEngine::setThemeId(const QString &id)
{
    if (m_themeId == id) {
        return;
    }
    m_themeId = id;
    m_settings.setValue("appearance/theme", m_themeId);
    emit themeIdChanged();
    emit settingsChanged();
}

int SettingsEngine::fontSize() const
{
    return m_fontSize;
}

void SettingsEngine::setFontSize(int size)
{
    if (size < 8) {
        size = 8;
    }
    if (m_fontSize == size) {
        return;
    }
    m_fontSize = size;
    m_settings.setValue("editor/fontSize", m_fontSize);
    emit fontSizeChanged();
    emit settingsChanged();
}

int SettingsEngine::tabSize() const
{
    return m_tabSize;
}

void SettingsEngine::setTabSize(int size)
{
    if (size < 1) {
        size = 1;
    }
    if (m_tabSize == size) {
        return;
    }
    m_tabSize = size;
    m_settings.setValue("editor/tabSize", m_tabSize);
    emit tabSizeChanged();
    emit settingsChanged();
}

bool SettingsEngine::wrapLines() const
{
    return m_wrapLines;
}

void SettingsEngine::setWrapLines(bool wrap)
{
    if (m_wrapLines == wrap) {
        return;
    }
    m_wrapLines = wrap;
    m_settings.setValue("editor/wrap", m_wrapLines);
    emit wrapLinesChanged();
    emit settingsChanged();
}

bool SettingsEngine::showMinimap() const
{
    return m_showMinimap;
}

void SettingsEngine::setShowMinimap(bool show)
{
    if (m_showMinimap == show) {
        return;
    }
    m_showMinimap = show;
    m_settings.setValue("editor/minimap", m_showMinimap);
    emit showMinimapChanged();
    emit settingsChanged();
}

bool SettingsEngine::showLineNumbers() const
{
    return m_showLineNumbers;
}

void SettingsEngine::setShowLineNumbers(bool show)
{
    if (m_showLineNumbers == show) {
        return;
    }
    m_showLineNumbers = show;
    m_settings.setValue("editor/lineNumbers", m_showLineNumbers);
    emit showLineNumbersChanged();
    emit settingsChanged();
}

QString SettingsEngine::projectName() const
{
    return m_projectName;
}

void SettingsEngine::setProjectName(const QString &name)
{
    if (m_projectName == name) {
        return;
    }
    m_projectName = name;
    m_settings.setValue("workspace/projectName", m_projectName);
    emit projectNameChanged();
    emit settingsChanged();
}

QString SettingsEngine::entryPoint() const
{
    return m_entryPoint;
}

void SettingsEngine::setEntryPoint(const QString &entry)
{
    if (m_entryPoint == entry) {
        return;
    }
    m_entryPoint = entry;
    m_settings.setValue("workspace/entryPoint", m_entryPoint);
    emit entryPointChanged();
    emit settingsChanged();
}

QString SettingsEngine::defaultAiModel() const
{
    return m_defaultAiModel;
}

void SettingsEngine::setDefaultAiModel(const QString &model)
{
    if (m_defaultAiModel == model) {
        return;
    }
    m_defaultAiModel = model;
    m_settings.setValue("ai/model", m_defaultAiModel);
    emit defaultAiModelChanged();
    emit settingsChanged();
}

QStringList SettingsEngine::netAllowList() const
{
    return m_netAllowList;
}

QString SettingsEngine::lastWorkspace() const
{
    return m_lastWorkspace;
}

void SettingsEngine::setLastWorkspace(const QString &path)
{
    if (m_lastWorkspace == path) {
        return;
    }
    m_lastWorkspace = path;
    m_settings.setValue("workspace/last", m_lastWorkspace);
    emit lastWorkspaceChanged();
    emit settingsChanged();
}

bool SettingsEngine::persistSessions() const
{
    return m_persistSessions;
}

void SettingsEngine::setPersistSessions(bool persist)
{
    if (m_persistSessions == persist) {
        return;
    }
    m_persistSessions = persist;
    m_settings.setValue("sessions/persist", m_persistSessions);
    emit persistSessionsChanged();
    emit settingsChanged();
}

int SettingsEngine::maxAiSteps() const
{
    return m_maxAiSteps;
}

void SettingsEngine::setMaxAiSteps(int steps)
{
    if (steps < 1) {
        steps = 1;
    }
    if (m_maxAiSteps == steps) {
        return;
    }
    m_maxAiSteps = steps;
    m_settings.setValue("ai/maxSteps", m_maxAiSteps);
    emit maxAiStepsChanged();
    emit settingsChanged();
}

QVariantMap SettingsEngine::allSettings() const
{
    QVariantMap m;
    m.insert("appearance/theme", m_themeId);
    m.insert("editor/fontSize", m_fontSize);
    m.insert("editor/tabSize", m_tabSize);
    m.insert("editor/wrap", m_wrapLines);
    m.insert("editor/minimap", m_showMinimap);
    m.insert("editor/lineNumbers", m_showLineNumbers);
    m.insert("workspace/projectName", m_projectName);
    m.insert("workspace/entryPoint", m_entryPoint);
    m.insert("workspace/last", m_lastWorkspace);
    m.insert("ai/model", m_defaultAiModel);
    m.insert("ai/maxSteps", m_maxAiSteps);
    m.insert("network/allowList", QVariant(m_netAllowList));
    m.insert("sessions/persist", m_persistSessions);
    m.insert("ai/keyConfigured", m_hasAiKey);
    return m;
}

QVariant SettingsEngine::get(const QString &key, const QVariant &def) const
{
    QVariantMap all = allSettings();
    if (all.contains(key)) {
        return all.value(key);
    }
    return def;
}

void SettingsEngine::set(const QString &key, const QVariant &value)
{
    if (key == "appearance/theme") setThemeId(value.toString());
    else if (key == "editor/fontSize") setFontSize(value.toInt());
    else if (key == "editor/tabSize") setTabSize(value.toInt());
    else if (key == "editor/wrap") setWrapLines(value.toBool());
    else if (key == "editor/minimap") setShowMinimap(value.toBool());
    else if (key == "editor/lineNumbers") setShowLineNumbers(value.toBool());
    else if (key == "workspace/projectName") setProjectName(value.toString());
    else if (key == "workspace/entryPoint") setEntryPoint(value.toString());
    else if (key == "workspace/last") setLastWorkspace(value.toString());
    else if (key == "ai/model") setDefaultAiModel(value.toString());
    else if (key == "ai/maxSteps") setMaxAiSteps(value.toInt());
    else if (key == "sessions/persist") setPersistSessions(value.toBool());
    else {
        m_settings.setValue(key, value);
        emit settingsChanged();
    }
}

void SettingsEngine::reset(const QString &key)
{
    m_settings.remove(key);
    m_themeId = m_settings.value("appearance/theme", "xakcode-dark").toString();
    m_fontSize = m_settings.value("editor/fontSize", 14).toInt();
    m_tabSize = m_settings.value("editor/tabSize", 4).toInt();
    m_wrapLines = m_settings.value("editor/wrap", false).toBool();
    m_showMinimap = m_settings.value("editor/minimap", true).toBool();
    m_showLineNumbers = m_settings.value("editor/lineNumbers", true).toBool();
    m_maxAiSteps = m_settings.value("ai/maxSteps", 10).toInt();
    emit settingsChanged();
    emit themeIdChanged();
    emit fontSizeChanged();
    emit tabSizeChanged();
    emit wrapLinesChanged();
    emit showMinimapChanged();
    emit showLineNumbersChanged();
    emit maxAiStepsChanged();
}

void SettingsEngine::resetAll()
{
    m_settings.clear();
    m_themeId = "xakcode-dark";
    m_fontSize = 14;
    m_tabSize = 4;
    m_wrapLines = false;
    m_showMinimap = true;
    m_showLineNumbers = true;
    m_projectName = "Xakcode Project";
    m_entryPoint = "src/app/code/page.tsx";
    m_defaultAiModel = "gemini-2.5-flash";
    m_persistSessions = true;
    m_maxAiSteps = 10;
    m_hasAiKey = false;
    emit settingsChanged();
    emit themeIdChanged();
    emit fontSizeChanged();
    emit tabSizeChanged();
    emit wrapLinesChanged();
    emit showMinimapChanged();
    emit showLineNumbersChanged();
    emit projectNameChanged();
    emit entryPointChanged();
    emit defaultAiModelChanged();
    emit persistSessionsChanged();
    emit maxAiStepsChanged();
    persist();
}

QVariantMap SettingsEngine::theme(const QString &id) const
{
    ThemeDefinition def = themeById(id.isEmpty() ? m_themeId : id);
    QVariantMap m;
    m.insert("id", def.id);
    m.insert("name", def.name);
    m.insert("background", def.background);
    m.insert("foreground", def.foreground);
    m.insert("accent", def.accent);
    m.insert("syntaxKeyword", def.syntaxKeyword);
    m.insert("syntaxString", def.syntaxString);
    m.insert("syntaxComment", def.syntaxComment);
    m.insert("syntaxFunction", def.syntaxFunction);
    m.insert("syntaxType", def.syntaxType);
    m.insert("syntaxNumber", def.syntaxNumber);
    m.insert("lineHighlight", def.lineHighlight);
    m.insert("selection", def.selection);
    return m;
}

QStringList SettingsEngine::themes() const
{
    QStringList list;
    list << "xakcode-dark" << "xakcode-light" << "xakcode-contrast" << "xakcode-ocean";
    return list;
}

QVariantMap SettingsEngine::defaults() const
{
    QVariantMap m;
    m.insert("appearance/theme", "xakcode-dark");
    m.insert("editor/fontSize", 14);
    m.insert("editor/tabSize", 4);
    m.insert("editor/wrap", false);
    m.insert("editor/minimap", true);
    m.insert("editor/lineNumbers", true);
    m.insert("workspace/projectName", "Xakcode Project");
    m.insert("workspace/entryPoint", "src/app/code/page.tsx");
    m.insert("ai/model", "gemini-2.5-flash");
    m.insert("ai/maxSteps", 10);
    m.insert("sessions/persist", true);
    return m;
}

void SettingsEngine::importConfig(const QString &json)
{
    QJsonDocument doc = QJsonDocument::fromJson(json.toUtf8());
    if (!doc.isObject()) {
        return;
    }
    QJsonObject obj = doc.object();
    for (auto it = obj.begin(); it != obj.end(); ++it) {
        m_settings.setValue(it.key(), it.value().toVariant());
    }
    m_themeId = m_settings.value("appearance/theme", "xakcode-dark").toString();
    m_fontSize = m_settings.value("editor/fontSize", 14).toInt();
    m_tabSize = m_settings.value("editor/tabSize", 4).toInt();
    m_wrapLines = m_settings.value("editor/wrap", false).toBool();
    m_showMinimap = m_settings.value("editor/minimap", true).toBool();
    m_showLineNumbers = m_settings.value("editor/lineNumbers", true).toBool();
    m_maxAiSteps = m_settings.value("ai/maxSteps", 10).toInt();
    m_hasAiKey = !m_settings.value("ai/apiKey").toString().isEmpty();
    emit settingsChanged();
    emit themeIdChanged();
    emit fontSizeChanged();
    emit tabSizeChanged();
    emit wrapLinesChanged();
    emit showMinimapChanged();
    emit showLineNumbersChanged();
    emit maxAiStepsChanged();
}

QString SettingsEngine::exportConfig() const
{
    QVariantMap all = allSettings();
    QJsonObject obj;
    for (auto it = all.begin(); it != all.end(); ++it) {
        obj.insert(it.key(), QJsonValue::fromVariant(it.value()));
    }
    return QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Indented));
}

void SettingsEngine::setAiApiKey(const QString &key)
{
    if (key.trimmed().isEmpty()) {
        m_settings.remove("ai/apiKey");
        m_hasAiKey = false;
    } else {
        m_settings.setValue("ai/apiKey", key.trimmed());
        m_hasAiKey = true;
    }
    emit settingsChanged();
}

bool SettingsEngine::hasAiApiKey() const
{
    return m_hasAiKey;
}

ThemeDefinition SettingsEngine::themeById(const QString &id) const
{
    ThemeDefinition def;
    def.id = id;
    if (id == "xakcode-light") {
        def.name = "Xakcode Light";
        def.background = "#f5f6f8";
        def.foreground = "#1f232b";
        def.accent = "#2563eb";
        def.syntaxKeyword = "#7c3aed";
        def.syntaxString = "#059669";
        def.syntaxComment = "#6b7280";
        def.syntaxFunction = "#2563eb";
        def.syntaxType = "#b45309";
        def.syntaxNumber = "#dc2626";
        def.lineHighlight = "#e6e8ee";
        def.selection = "#c7d4f0";
    } else if (id == "xakcode-contrast") {
        def.name = "Xakcode High Contrast";
        def.background = "#000000";
        def.foreground = "#ffffff";
        def.accent = "#ffd400";
        def.syntaxKeyword = "#ff9d00";
        def.syntaxString = "#39ff14";
        def.syntaxComment = "#b0b0b0";
        def.syntaxFunction = "#00e5ff";
        def.syntaxType = "#ff7ab0";
        def.syntaxNumber = "#ff5500";
        def.lineHighlight = "#1a1a1a";
        def.selection = "#3a3a3a";
    } else if (id == "xakcode-ocean") {
        def.name = "Xakcode Ocean";
        def.background = "#0d1b2a";
        def.foreground = "#dee7f2";
        def.accent = "#4cc9f0";
        def.syntaxKeyword = "#f72585";
        def.syntaxString = "#06d6a0";
        def.syntaxComment = "#5c6b7a";
        def.syntaxFunction = "#4cc9f0";
        def.syntaxType = "#ffd166";
        def.syntaxNumber = "#ef8354";
        def.lineHighlight = "#16283c";
        def.selection = "#1f3a52";
    } else {
        def.id = "xakcode-dark";
        def.name = "Xakcode Dark";
        def.background = "#0d1117";
        def.foreground = "#d7dbe2";
        def.accent = "#3b82f6";
        def.syntaxKeyword = "#c678dd";
        def.syntaxString = "#98c379";
        def.syntaxComment = "#5c6370";
        def.syntaxFunction = "#61afef";
        def.syntaxType = "#e5c07b";
        def.syntaxNumber = "#d19a66";
        def.lineHighlight = "#151b24";
        def.selection = "#24344d";
    }
    return def;
}

void SettingsEngine::persist()
{
    m_settings.sync();
}

} // namespace Settings
} // namespace Xakcode