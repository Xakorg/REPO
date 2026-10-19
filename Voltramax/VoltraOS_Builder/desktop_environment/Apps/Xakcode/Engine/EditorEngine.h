#ifndef XAKCODE_EDITOR_ENGINE_H
#define XAKCODE_EDITOR_ENGINE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <QList>
#include <QMap>

namespace Xakcode {
namespace Editor {

struct Cursor {
    int line;
    int column;
    int offset;
};

struct Selection {
    int start;
    int end;
};

struct Diagnostic {
    int line;
    int column;
    int endLine;
    int endColumn;
    int severity;
    QString code;
    QString message;
    QString source;
};

struct UndoEntry {
    QString content;
    Cursor cursor;
    Selection selection;
    QString label;
    qint64 timestamp;
};

class EditorEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString path READ path WRITE setPath NOTIFY pathChanged)
    Q_PROPERTY(QString content READ content NOTIFY contentChanged)
    Q_PROPERTY(QString language READ language NOTIFY languageChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY dirtyChanged)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY undoAvailableChanged)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY redoAvailableChanged)
    Q_PROPERTY(int lineCount READ lineCount NOTIFY contentChanged)
    Q_PROPERTY(int tabSize READ tabSize WRITE setTabSize NOTIFY tabSizeChanged)
    Q_PROPERTY(bool insertSpaces READ insertSpaces WRITE setInsertSpaces NOTIFY insertSpacesChanged)

public:
    explicit EditorEngine(QObject *parent = nullptr);
    ~EditorEngine() override;

    QString path() const;
    void setPath(const QString &path);
    QString content() const;
    QString language() const;
    bool dirty() const;
    bool canUndo() const;
    bool canRedo() const;
    int lineCount() const;
    int tabSize() const;
    void setTabSize(int size);
    bool insertSpaces() const;
    void setInsertSpaces(bool insert);

    Q_INVOKABLE bool open(const QString &path);
    Q_INVOKABLE bool save();
    Q_INVOKABLE void close();
    Q_INVOKABLE void setContent(const QString &content);
    Q_INVOKABLE void insertText(int line, int column, const QString &text);
    Q_INVOKABLE void deleteRange(int startLine, int startCol, int endLine, int endCol);
    Q_INVOKABLE void replaceRange(int startLine, int startCol, int endLine, int endCol, const QString &text);
    Q_INVOKABLE QString lineAt(int line) const;
    Q_INVOKABLE QStringList allLines() const;
    Q_INVOKABLE void indent(int line, bool outdent = false);
    Q_INVOKABLE void toggleComment(int startLine, int endLine);
    Q_INVOKABLE void moveLine(int from, int to);
    Q_INVOKABLE void duplicateLine(int line);
    Q_INVOKABLE void deleteLine(int line);
    Q_INVOKABLE int findNext(const QString &needle, int fromOffset) const;
    Q_INVOKABLE QVariantList findAll(const QString &needle) const;
    Q_INVOKABLE QVariantList replaceAll(const QString &needle, const QString &replacement);
    Q_INVOKABLE void undo();
    Q_INVOKABLE void redo();
    Q_INVOKABLE void pushUndo(const QString &label);
    Q_INVOKABLE QVariantList outline() const;
    Q_INVOKABLE QVariantList diagnostics() const;
    Q_INVOKABLE void setDiagnostics(const QVariantList &diagnostics);
    Q_INVOKABLE QString wordAt(int offset) const;
    Q_INVOKABLE int offsetForLine(int line) const;
    Q_INVOKABLE QVariantMap lineColumnForOffset(int offset) const;
    Q_INVOKABLE void setCursor(int line, int column, int offset);
    Q_INVOKABLE QVariantMap getCursor() const;
    Q_INVOKABLE void setSelection(int start, int end);
    Q_INVOKABLE QVariantMap getSelection() const;
    Q_INVOKABLE QString selectedText() const;
    Q_INVOKABLE int indentationAt(int line) const;
    Q_INVOKABLE bool isDirty() const;

signals:
    void pathChanged();
    void contentChanged();
    void languageChanged();
    void dirtyChanged();
    void undoAvailableChanged();
    void redoAvailableChanged();
    void tabSizeChanged();
    void insertSpacesChanged();
    void cursorChanged(int line, int column, int offset);
    void selectionChanged(int start, int end);
    void diagnosticsChanged();
    void saved(const QString &path);
    void opened(const QString &path);
    void error(const QString &message);

private:
    QString detectLanguage(const QString &path) const;
    void rebuildFromContent(const QString &content);
    QString m_path;
    QString m_content;
    QString m_language;
    bool m_dirty;
    Cursor m_cursor;
    Selection m_selection;
    QList<UndoEntry> m_undo;
    QList<UndoEntry> m_redo;
    QList<Diagnostic> m_diagnostics;
    int m_tabSize;
    bool m_insertSpaces;
};

} // namespace Editor
} // namespace Xakcode

#endif // XAKCODE_EDITOR_ENGINE_H
