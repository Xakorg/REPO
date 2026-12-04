#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include "../platform/VoltraSystem.h"

// ==========================================================================
// VoltraLock — the standalone lock host.
//
// Same contract as every other VoltraOS host: the platform backend is
// registered as `System` (primary) with `OOBE` as the compat alias, and the
// stage itself is loaded from qrc:/LockScreen.qml. What makes this binary
// different is what it links: the SAPI voice and Qt Multimedia feature
// defines are on here, so the wake-word listener, the microphone meter and
// speech synthesis in VoltraSystem compile in for real.
//
// On unlock the stage tries qrc:/Desktop.qml (absent from this qrc on
// purpose — this binary carries no desktop) and closes itself instead, so
// handing off to the full VoltraOS.exe session is the desktop host's job.
// ==========================================================================
int main(int argc, char *argv[])
{
#if QT_VERSION < QT_VERSION_CHECK(6, 0, 0)
    QCoreApplication::setAttribute(Qt::AA_EnableHighDpiScaling);
#endif

    QGuiApplication app(argc, argv);

    // Pin the controls style; the lock stage draws its own glass but uses
    // TextField/Switch/Slider/ComboBox from the standard controls.
    QQuickStyle::setStyle("Basic");

    // The shared platform backend — one instance per process, exposed under
    // both names so lock QML written against either one works unchanged.
    VoltraSystem system;

    QQmlApplicationEngine engine;

    engine.rootContext()->setContextProperty("System", &system);
    engine.rootContext()->setContextProperty("OOBE", &system);

    const QUrl url(QStringLiteral("qrc:/LockScreen.qml"));
    QObject::connect(&engine, &QQmlApplicationEngine::objectCreated,
                     &app, [url](QObject *obj, const QUrl &objUrl) {
        if (!obj && url == objUrl)
            QCoreApplication::exit(-1);
    }, Qt::QueuedConnection);
    engine.load(url);

    return app.exec();
}
