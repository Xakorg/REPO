#ifndef STORE_ENGINE_H
#define STORE_ENGINE_H

#include <QObject>
#include <QByteArray>
#include <QStringList>
#include <QVariantList>

class QProcess;

class StoreEngine : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QVariantList applications READ applications NOTIFY catalogChanged)
    Q_PROPERTY(bool flatpakAvailable READ flatpakAvailable CONSTANT)
    Q_PROPERTY(bool flathubConfigured READ flathubConfigured NOTIFY catalogChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY operationChanged)
    Q_PROPERTY(QString statusMessage READ statusMessage NOTIFY operationChanged)

public:
    explicit StoreEngine(QObject *parent = nullptr);
    QVariantList applications() const { return m_applications; }
    bool flatpakAvailable() const { return m_flatpakAvailable; }
    bool flathubConfigured() const { return m_flathubConfigured; }
    bool busy() const { return m_busy; }
    QString statusMessage() const { return m_statusMessage; }

    Q_INVOKABLE void refresh();
    Q_INVOKABLE void addFlathub();
    Q_INVOKABLE void install(const QString &applicationId);

signals:
    void catalogChanged();
    void operationChanged();

private:
    bool commandAvailable(const QString &command) const;
    QString runCommand(const QString &program, const QStringList &arguments) const;
    void loadRemoteCatalog();
    bool parseCatalog(const QByteArray &json);
    void startOperation(const QString &program, const QStringList &arguments,
                        const QString &status, const QString &operation);
    void setStatus(const QString &message);

    QProcess *m_process;
    QProcess *m_catalogProcess;
    bool m_flatpakAvailable = false;
    bool m_flathubConfigured = false;
    bool m_busy = false;
    QString m_operation;
    QString m_statusMessage;
    QVariantList m_applications;
};

#endif // STORE_ENGINE_H
