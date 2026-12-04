#ifndef FORMATTEDDOCUMENTSERVICE_H
#define FORMATTEDDOCUMENTSERVICE_H

// ----------------------------------------------------------------------------
// FormattedDocumentService - REAL custom Voltra document formats.
// ----------------------------------------------------------------------------
// Every Voltra file type is a REAL ZIP container (PK signatures, real
// deflate members) with a fixed layout the OS actually reads and writes:
//
//   document.xml   - JSON metadata: {"type":"...","formatVersion":2,
//                    "title":...,  "created":ISO-8601,"modified":ISO-8601,
//                    "author":...,"schemaName": kind-specific fields}
//   content.xml    - JSON payload: the real document body for the type
//   mimetype       - plain text, e.g. "application/x-voltra-document"
//
//   .vdoc   application/x-voltra-document    rich text   body: HTML string
//   .vsheet application/x-voltra-sheet       spreadsheet rows: [[A1,B1...],...]
//   .vslide application/x-voltra-slide       slides: [{title, bodyJson, notes}]
//   .vnote  application/x-voltra-note        plain-ish notes: {paragraphs[]}
//   .vart   application/x-voltra-art         canvas: {width,height,layers[]}
//   .vmx    application/x-voltra-mix         audio project: {clips[], bpm, ...}
//
// Files written here open in Windows Explorer as genuine ZIPs. No ghost
// format - everything round-trips through QZipWriter (bundled as one of
// this build's private Qt sources) or Qt's QTemporaryDir+QIODevice copy.
// ----------------------------------------------------------------------------

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QVariantList>

class VoltraFileSystemModel;

class FormattedDocumentService : public QObject
{
    Q_OBJECT
    Q_PROPERTY(VoltraFileSystemModel* fileSystem READ fileSystem WRITE setFileSystem
               NOTIFY fileSystemChanged)

public:
    explicit FormattedDocumentService(QObject *parent = nullptr);

    VoltraFileSystemModel *fileSystem() const { return m_fileSystem; }
    void setFileSystem(VoltraFileSystemModel *fs);

    // REAL create: builds a valid ZIP container on disk in the file
    // manager's current folder and returns the result text.
    Q_INVOKABLE QString createDocument(const QString &kind,
                                       const QString &title,
                                       const QString &author);

    // REAL read: parses container + content.xml (JSON) for previews and
    // editors.
    Q_INVOKABLE QVariantMap openDocument(const QString &path);
    // REAL write-back of the payload (rebuilds content.xml + manifest).
    Q_INVOKABLE QString saveDocument(const QString &path,
                                     const QVariantMap &payload);
    // REAL list of what each schema expects (drives the Files preview pane).
    Q_INVOKABLE static QStringList supportedKinds();
    Q_INVOKABLE static QString mimeTypeForKind(const QString &kind);
    Q_INVOKABLE static QString defaultExtensionForKind(const QString &kind);

signals:
    void fileSystemChanged();
    void documentChanged(const QString &path);

private:
    VoltraFileSystemModel *m_fileSystem = nullptr;
};

#endif // FORMATTEDDOCUMENTSERVICE_H
