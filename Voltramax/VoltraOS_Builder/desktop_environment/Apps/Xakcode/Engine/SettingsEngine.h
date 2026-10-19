#ifndef XAKCODE_SETTINGS_ENGINE_H
#define XAKCODE_SETTINGS_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariant>
#include <QVariantMap>
#include <QSettings>

namespace Xakcode {
namespace Settings {

struct ThemeDefinition {
    QString id;
    QString name;
    QString background;
    QString foreground;
    QString accent;
    QString syntaxKeyword;
    QString syntaxString;
    QString syntaxComment;
    QString syntaxFunction;
    QString syntaxType;
    QString syntaxNumber;
    QString lineHighlight;
    QString selection;
};

class SettingsEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString themeId READ themeId WRITE setThemeId NOTIFY themeIdChanged)
    Q_PROPERTY(int fontSize READ fontSize WRITE setFontSize NOTIFY fontSizeChanged)
    Q_PROPERTY(int tabSize READ tabSize WRITE setTabSize NOTIFY tabSizeChanged)
    Q_PROPERTY(bool wrapLines READ wrapLines WRITE setWrapLines NOTIFY wrapLinesChanged)
    Q_PROPERTY(bool showMinimap READ showMinimap WRITE setShowMinimap NOTIFY showMinimapChanged)
    Q_PROPERTY(bool showLineNumbers READ showLineNumbers WRITE setShowLineNumbers NOTIFY showLineNumbersChanged)
    Q_PROPERTY(QString projectName READ projectName WRITE setProjectName NOTIFY projectNameChanged)
    Q_PROPERTY(QString entryPoint READ entryPoint WRITE setEntryPoint NOTIFY entryPointChanged)
    Q_PROPERTY(QString defaultAiModel READ defaultAiModel WRITE setDefaultAiModel NOTIFY defaultAiModelChanged)
    Q_PROPERTY(QStringList netAllowList READ netAllowList NOTIFY netAllowListChanged)
    Q_PROPERTY(QString lastWorkspace READ lastWorkspace NOTIFY lastWorkspaceChanged)
    Q_PROPERTY(bool persistSessions READ persistSessions WRITE setPersistSessions NOTIFY persistSessionsChanged)
    Q_PROPERTY(int maxAiSteps READ maxAiSteps WRITE setMaxAiSteps NOTIFY maxAiStepsChanged)
    Q_PROPERTY(QVariantMap allSettings READ allSettings NOTIFY settingsChanged)

public:
    explicit SettingsEngine(QObject *parent = nullptr);
    ~SettingsEngine() override;

    QString themeId() const;
    void setThemeId(const QString &id);
    int fontSize() const;
    void setFontSize(int size);
    int tabSize() const;
    void setTabSize(int size);
    bool wrapLines() const;
    void setWrapLines(bool wrap);
    bool showMinimap() const;
    void setShowMinimap(bool show);
    bool showLineNumbers() const;
    void setShowLineNumbers(bool show);
    QString projectName() const;
    void setProjectName(const QString &name);
    QString entryPoint() const;
    void setEntryPoint(const QString &entry);
    QString defaultAiModel() const;
    void setDefaultAiModel(const QString &model);
    QStringList netAllowList() const;
    QString lastWorkspace() const;
    Q_INVOKABLE void setLastWorkspace(const QString &path);
    bool persistSessions() const;
    void setPersistSessions(bool persist);
    int maxAiSteps() const;
    void setMaxAiSteps(int steps);
    QVariantMap allSettings() const;

    Q_INVOKABLE QVariant get(const QString &key, const QVariant &def = QVariant()) const;
    Q_INVOKABLE void set(const QString &key, const QVariant &value);
    Q_INVOKABLE void reset(const QString &key);
    Q_INVOKABLE void resetAll();
    Q_INVOKABLE QVariantMap theme(const QString &id = QString()) const;
    Q_INVOKABLE QStringList themes() const;
    Q_INVOKABLE QVariantMap defaults() const;
    Q_INVOKABLE void importConfig(const QString &json);
    Q_INVOKABLE QString exportConfig() const;
    Q_INVOKABLE void setAiApiKey(const QString &key);
    Q_INVOKABLE bool hasAiApiKey() const;

signals:
    void settingsChanged();
    void themeIdChanged();
    void fontSizeChanged();
    void tabSizeChanged();
    void wrapLinesChanged();
    void showMinimapChanged();
    void showLineNumbersChanged();
    void projectNameChanged();
    void entryPointChanged();
    void defaultAiModelChanged();
    void netAllowListChanged();
    void lastWorkspaceChanged();
    void persistSessionsChanged();
    void maxAiStepsChanged();

private:
    ThemeDefinition themeById(const QString &id) const;
    void persist();
    QSettings m_settings;
    QString m_themeId;
    int m_fontSize;
    int m_tabSize;
    bool m_wrapLines;
    bool m_showMinimap;
    bool m_showLineNumbers;
    QString m_projectName;
    QString m_entryPoint;
    QString m_defaultAiModel;
    QStringList m_netAllowList;
    QString m_lastWorkspace;
    bool m_persistSessions;
    int m_maxAiSteps;
    bool m_hasAiKey;
};

} // namespace Settings
} // namespace Xakcode

#endif // XAKCODE_SETTINGS_ENGINE_H