#include "EditorEngine.h"
#include <QFile>
#include <QFileInfo>
#include <QTextStream>
#include <QRegularExpression>
#include <QDebug>
#include <QDateTime>

namespace Xakcode {
namespace Editor {

EditorEngine::EditorEngine(QObject *parent)
    : QObject(parent)
    , m_dirty(false)
    , m_tabSize(4)
    , m_insertSpaces(true)
{
    m_cursor.line = 1;
    m_cursor.column = 1;
    m_cursor.offset = 0;
    m_selection.start = 0;
    m_selection.end = 0;
}

EditorEngine::~EditorEngine()
{
}

QString EditorEngine::path() const
{
    return m_path;
}

void EditorEngine::setPath(const QString &path)
{
    if (m_path == path) {
        return;
    }
    m_path = path;
    m_language = detectLanguage(path);
    emit pathChanged();
    emit languageChanged();
}

QString EditorEngine::content() const
{
    return m_content;
}

QString EditorEngine::language() const
{
    return m_language;
}

bool EditorEngine::dirty() const
{
    return m_dirty;
}

bool EditorEngine::canUndo() const
{
    return !m_undo.isEmpty();
}

bool EditorEngine::canRedo() const
{
    return !m_redo.isEmpty();
}

int EditorEngine::lineCount() const
{
    if (m_content.isEmpty()) {
        return 1;
    }
    return m_content.count('\n') + 1;
}

int EditorEngine::tabSize() const
{
    return m_tabSize;
}

void EditorEngine::setTabSize(int size)
{
    if (size <= 0 || m_tabSize == size) {
        return;
    }
    m_tabSize = size;
    emit tabSizeChanged();
}

bool EditorEngine::insertSpaces() const
{
    return m_insertSpaces;
}

void EditorEngine::setInsertSpaces(bool insert)
{
    if (m_insertSpaces == insert) {
        return;
    }
    m_insertSpaces = insert;
    emit insertSpacesChanged();
}

bool EditorEngine::open(const QString &path)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly | QIODevice::Text)) {
        emit error(QString("Cannot open %1").arg(path));
        return false;
    }
    QTextStream in(&file);
    in.setCodec("UTF-8");
    setPath(path);
    m_content = in.readAll();
    m_dirty = false;
    m_undo.clear();
    m_redo.clear();
    emit contentChanged();
    emit dirtyChanged();
    emit undoAvailableChanged();
    emit redoAvailableChanged();
    emit opened(path);
    return true;
}

bool EditorEngine::save()
{
    if (m_path.isEmpty()) {
        emit error("No path set");
        return false;
    }
    QFile file(m_path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Text)) {
        emit error(QString("Cannot write %1").arg(m_path));
        return false;
    }
    QTextStream out(&file);
    out.setCodec("UTF-8");
    out << m_content;
    m_dirty = false;
    emit dirtyChanged();
    emit saved(m_path);
    return true;
}

void EditorEngine::close()
{
    m_path.clear();
    m_content.clear();
    m_dirty = false;
    m_undo.clear();
    m_redo.clear();
    emit pathChanged();
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::setContent(const QString &content)
{
    if (m_content == content) {
        return;
    }
    pushUndo("setContent");
    m_content = content;
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::insertText(int line, int column, const QString &text)
{
    int offset = offsetForLine(line) + (column - 1);
    if (offset < 0 || offset > m_content.length()) {
        return;
    }
    pushUndo("insert");
    m_content.insert(offset, text);
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::deleteRange(int startLine, int startCol, int endLine, int endCol)
{
    int start = offsetForLine(startLine) + (startCol - 1);
    int end = offsetForLine(endLine) + (endCol - 1);
    if (start < 0 || end < start || end > m_content.length()) {
        return;
    }
    pushUndo("delete");
    m_content.remove(start, end - start);
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::replaceRange(int startLine, int startCol, int endLine, int endCol, const QString &text)
{
    int start = offsetForLine(startLine) + (startCol - 1);
    int end = offsetForLine(endLine) + (endCol - 1);
    if (start < 0 || end < start || end > m_content.length()) {
        return;
    }
    pushUndo("replace");
    m_content.replace(start, end - start, text);
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

QString EditorEngine::lineAt(int line) const
{
    QStringList lines = m_content.split('\n');
    if (line < 1 || line > lines.size()) {
        return QString();
    }
    return lines.at(line - 1);
}

QStringList EditorEngine::allLines() const
{
    return m_content.split('\n');
}

void EditorEngine::indent(int line, bool outdent)
{
    QStringList lines = m_content.split('\n');
    if (line < 1 || line > lines.size()) {
        return;
    }
    QString prefix(m_tabSize, ' ');
    if (outdent) {
        QString &l = lines[line - 1];
        int remove = 0;
        while (remove < l.size() && remove < m_tabSize && l.at(remove) == ' ') {
            ++remove;
        }
        l.remove(0, remove);
    } else {
        lines[line - 1] = prefix + lines[line - 1];
    }
    pushUndo("indent");
    m_content = lines.join('\n');
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::toggleComment(int startLine, int endLine)
{
    QStringList lines = m_content.split('\n');
    QString marker = "#";
    if (m_language == "cpp" || m_language == "javascript" || m_language == "typescript" || m_language == "rust") {
        marker = "//";
    }
    bool allCommented = true;
    for (int i = startLine - 1; i <= endLine - 1 && i < lines.size(); ++i) {
        if (!lines.at(i).trimmed().startsWith(marker)) {
            allCommented = false;
            break;
        }
    }
    for (int i = startLine - 1; i <= endLine - 1 && i < lines.size(); ++i) {
        if (allCommented) {
            QString &l = lines[i];
            int idx = l.indexOf(marker);
            if (idx >= 0) {
                l.remove(idx, marker.length());
                if (idx < l.length() && l.at(idx) == ' ') {
                    l.remove(idx, 1);
                }
            }
        } else {
            lines[i] = marker + " " + lines[i];
        }
    }
    pushUndo("comment");
    m_content = lines.join('\n');
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::moveLine(int from, int to)
{
    QStringList lines = m_content.split('\n');
    if (from < 1 || from > lines.size() || to < 1 || to > lines.size() || from == to) {
        return;
    }
    pushUndo("moveLine");
    lines.move(from - 1, to - 1);
    m_content = lines.join('\n');
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::duplicateLine(int line)
{
    QStringList lines = m_content.split('\n');
    if (line < 1 || line > lines.size()) {
        return;
    }
    pushUndo("duplicateLine");
    lines.insert(line, lines.at(line - 1));
    m_content = lines.join('\n');
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

void EditorEngine::deleteLine(int line)
{
    QStringList lines = m_content.split('\n');
    if (line < 1 || line > lines.size()) {
        return;
    }
    pushUndo("deleteLine");
    lines.removeAt(line - 1);
    m_content = lines.join('\n');
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
}

int EditorEngine::findNext(const QString &needle, int fromOffset) const
{
    if (needle.isEmpty()) {
        return -1;
    }
    return m_content.indexOf(needle, fromOffset);
}

QVariantList EditorEngine::findAll(const QString &needle) const
{
    QVariantList list;
    if (needle.isEmpty()) {
        return list;
    }
    int index = 0;
    while ((index = m_content.indexOf(needle, index)) != -1) {
        list.append(index);
        index += needle.length();
    }
    return list;
}

QVariantList EditorEngine::replaceAll(const QString &needle, const QString &replacement)
{
    QVariantList list;
    if (needle.isEmpty()) {
        return list;
    }
    pushUndo("replaceAll");
    int count = 0;
    QString result;
    QString remaining = m_content;
    int index = 0;
    while ((index = remaining.indexOf(needle, 0)) != -1) {
        result += remaining.left(index) + replacement;
        remaining = remaining.mid(index + needle.length());
        ++count;
    }
    result += remaining;
    m_content = result;
    m_dirty = true;
    emit contentChanged();
    emit dirtyChanged();
    list.append(count);
    return list;
}

void EditorEngine::undo()
{
    if (m_undo.isEmpty()) {
        return;
    }
    UndoEntry entry = m_undo.takeLast();
    m_redo.append(entry);
    m_content = entry.content;
    emit contentChanged();
    emit undoAvailableChanged();
    emit redoAvailableChanged();
}

void EditorEngine::redo()
{
    if (m_redo.isEmpty()) {
        return;
    }
    UndoEntry entry = m_redo.takeLast();
    m_undo.append(entry);
    m_content = entry.content;
    emit contentChanged();
    emit undoAvailableChanged();
    emit redoAvailableChanged();
}

void EditorEngine::pushUndo(const QString &label)
{
    UndoEntry entry;
    entry.content = m_content;
    entry.cursor = m_cursor;
    entry.selection = m_selection;
    entry.label = label;
    entry.timestamp = QDateTime::currentMSecsSinceEpoch();
    m_undo.append(entry);
    if (m_undo.size() > 500) {
        m_undo.removeFirst();
    }
    m_redo.clear();
    emit undoAvailableChanged();
    emit redoAvailableChanged();
}

QVariantList EditorEngine::outline() const
{
    QVariantList list;
    QStringList lines = m_content.split('\n');
    QRegularExpression pattern("^(\\s*)(class|struct|function|def|fn|void|int|bool|QString|void\\s+\\w+)\\s+([A-Za-z_]\\w*)");
    for (int i = 0; i < lines.size(); ++i) {
        QRegularExpressionMatch m = pattern.match(lines.at(i));
        if (m.hasMatch()) {
            QVariantMap entry;
            entry.insert("name", m.captured(3));
            entry.insert("kind", m.captured(2));
            entry.insert("line", i + 1);
            entry.insert("indent", m.captured(1).length());
            list.append(entry);
        }
    }
    return list;
}

QVariantList EditorEngine::diagnostics() const
{
    QVariantList list;
    for (const auto &d : m_diagnostics) {
        QVariantMap m;
        m.insert("line", d.line);
        m.insert("column", d.column);
        m.insert("endLine", d.endLine);
        m.insert("endColumn", d.endColumn);
        m.insert("severity", d.severity);
        m.insert("code", d.code);
        m.insert("message", d.message);
        m.insert("source", d.source);
        list.append(m);
    }
    return list;
}

void EditorEngine::setDiagnostics(const QVariantList &diagnostics)
{
    m_diagnostics.clear();
    for (const auto &v : diagnostics) {
        QVariantMap m = v.toMap();
        Diagnostic d;
        d.line = m.value("line").toInt();
        d.column = m.value("column").toInt();
        d.endLine = m.value("endLine").toInt();
        d.endColumn = m.value("endColumn").toInt();
        d.severity = m.value("severity").toInt();
        d.code = m.value("code").toString();
        d.message = m.value("message").toString();
        d.source = m.value("source").toString();
        m_diagnostics.append(d);
    }
    emit diagnosticsChanged();
}

QString EditorEngine::wordAt(int offset) const
{
    if (offset < 0 || offset >= m_content.length()) {
        return QString();
    }
    QRegularExpression re("[A-Za-z_][A-Za-z0-9_]*");
    int start = offset;
    while (start > 0 && re.match(m_content.mid(start - 1, 1)).hasMatch()) {
        --start;
    }
    int end = offset;
    while (end < m_content.length() && re.match(m_content.mid(end, 1)).hasMatch()) {
        ++end;
    }
    return m_content.mid(start, end - start);
}

int EditorEngine::offsetForLine(int line) const
{
    if (line <= 1) {
        return 0;
    }
    int offset = 0;
    int current = 1;
    for (int i = 0; i < m_content.length(); ++i) {
        if (m_content.at(i) == '\n') {
            ++current;
            if (current == line) {
                return i + 1;
            }
        }
        ++offset;
    }
    return m_content.length();
}

QVariantMap EditorEngine::lineColumnForOffset(int offset) const
{
    QVariantMap m;
    int line = 1;
    int column = 1;
    int limit = qMin(offset, m_content.length());
    for (int i = 0; i < limit; ++i) {
        if (m_content.at(i) == '\n') {
            ++line;
            column = 1;
        } else {
            ++column;
        }
    }
    m.insert("line", line);
    m.insert("column", column);
    m.insert("offset", offset);
    return m;
}

void EditorEngine::setCursor(int line, int column, int offset)
{
    m_cursor.line = line;
    m_cursor.column = column;
    m_cursor.offset = offset;
    emit cursorChanged(line, column, offset);
}

QVariantMap EditorEngine::getCursor() const
{
    QVariantMap m;
    m.insert("line", m_cursor.line);
    m.insert("column", m_cursor.column);
    m.insert("offset", m_cursor.offset);
    return m;
}

void EditorEngine::setSelection(int start, int end)
{
    m_selection.start = start;
    m_selection.end = end;
    emit selectionChanged(start, end);
}

QVariantMap EditorEngine::getSelection() const
{
    QVariantMap m;
    m.insert("start", m_selection.start);
    m.insert("end", m_selection.end);
    return m;
}

QString EditorEngine::selectedText() const
{
    if (m_selection.end <= m_selection.start) {
        return QString();
    }
    return m_content.mid(m_selection.start, m_selection.end - m_selection.start);
}

int EditorEngine::indentationAt(int line) const
{
    QString l = lineAt(line);
    int count = 0;
    for (const QChar &c : l) {
        if (c == ' ') {
            ++count;
        } else if (c == '\t') {
            count += m_tabSize;
        } else {
            break;
        }
    }
    return count;
}

bool EditorEngine::isDirty() const
{
    return m_dirty;
}

QString EditorEngine::detectLanguage(const QString &path) const
{
    QString ext = QFileInfo(path).suffix().toLower();
    if (ext == "cpp" || ext == "cc" || ext == "h" || ext == "hpp") return "cpp";
    if (ext == "js" || ext == "mjs") return "javascript";
    if (ext == "ts" || ext == "tsx") return "typescript";
    if (ext == "qml") return "qml";
    if (ext == "py") return "python";
    if (ext == "rs") return "rust";
    if (ext == "go") return "go";
    if (ext == "json") return "json";
    if (ext == "md") return "markdown";
    if (ext == "css") return "css";
    if (ext == "html") return "html";
    if (ext == "sh") return "shell";
    if (ext == "yml" || ext == "yaml") return "yaml";
    if (ext == "cmake" || QFileInfo(path).fileName() == "CMakeLists.txt") return "cmake";
    return "plaintext";
}

void EditorEngine::rebuildFromContent(const QString &content)
{
    m_content = content;
    emit contentChanged();
}
}
}
