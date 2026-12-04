#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include <QWindow>
#include <QPointer>
#include <QTimer>
#include "../platform/VoltraSystem.h"

// ==========================================================================
// VoltraOS — the combined host: Boot -> OOBE -> lock screen, one exe.
//
// One process, three stages, driven from here rather than by QML loading
// QML behind each other's backs:
//
//   stage 0  qrc:/BootScreen.qml          the 2800 ms power-on sequence,
//                                          which calls StageFlow.bootDone()
//                                          when
//                                          its animation is complete
//   stage 1  qrc:/VoltraOS/Setup/Main.qml  the OOBE — only on a first boot
//                                          (VoltraSystem::firstBoot reads the
//                                          persisted oobe/completed flag);
//                                          finished by VoltraSystem's
//                                          oobeFinished signal
//   stage 2  qrc:/LockScreen.qml           the lock stage — the permanent
//                                          resident from here on
//
// Each stage replaces the previous one: the new root is loaded first, then
// the old stage's window(s) are closed, so two full-screen windows never
// stack with a flicker and the app never sees zero windows mid-transition.
//
// Contract preserved from every other host: the platform backend is
// registered as `System` (primary) with `OOBE` as the compat alias. The
// OOBE's own onOobeFinished handler looks for qrc:/Desktop.qml — this binary
// intentionally carries no desktop ("just 3 stages for now"), logs the miss,
// and the stage machine below performs the real hand-off to the lock screen.
// ==========================================================================

// The single entry point QML has into the stage machine. Declared here (with
// AUTOMOC + the .moc include below) so the boot stage stays data-free: it
// announces "my animation finished", main.cpp decides what comes next.
class StageFlow : public QObject
{
    Q_OBJECT
public:
    explicit StageFlow(QObject *parent = nullptr) : QObject(parent) {}

    Q_INVOKABLE void bootDone() { emit advanceRequested(); }

signals:
    void advanceRequested();
};

#include "main.moc"

int main(int argc, char *argv[])
{
#if QT_VERSION < QT_VERSION_CHECK(6, 0, 0)
    QCoreApplication::setAttribute(Qt::AA_EnableHighDpiScaling);
#endif

    QGuiApplication app(argc, argv);

    // Pin the controls style; the lock stage draws its own glass and the OOBE
    // its daylight shell, but both use TextField/Switch/Slider from the
    // standard controls.
    QQuickStyle::setStyle("Basic");

    // The shared platform backend — one instance per process, exposed under
    // both names so screens written against either one work unchanged.
    VoltraSystem system;

    QQmlApplicationEngine engine;

    engine.rootContext()->setContextProperty("System", &system);
    engine.rootContext()->setContextProperty("OOBE", &system);

    // NB: the context name deliberately does NOT use "Flow" — QtQuick ships a
    // Flow layout type, and unqualified names in QML can resolve to the
    // imported type before the context property, which silently turned
    // Flow.bootDone() into a TypeError and pinned the boot stage forever.
    StageFlow flow;
    engine.rootContext()->setContextProperty("StageFlow", &flow);

    // 0 = boot, 1 = OOBE, 2 = lock screen.
    int stage = 0;

    // Load a stage over the current one: the new root goes up first, then the
    // previous stage's windows close on the next event-loop pass — no gap, no
    // stacked full-screen windows fighting for the top.
    auto showStage = [&](const char *url) {
        QList<QPointer<QWindow>> previous;
        const QList<QWindow *> live = QGuiApplication::allWindows();
        for (QWindow *w : live)
            previous.append(QPointer<QWindow>(w));

        const int before = engine.rootObjects().size();
        engine.load(QUrl(QString::fromLatin1(url)));
        if (engine.rootObjects().size() == before) {
            // The stage failed to compile or instantiate — same hard exit
            // every VoltraOS host uses rather than a half-painted screen.
            qFatal("[VoltraOS] stage failed to load: %s", url);
        }

        QTimer::singleShot(0, &app, [previous]() {
            for (const QPointer<QWindow> &w : previous)
                if (w) w->close();
        });
    };

    // Boot is done: OOBE only when this machine has never finished setup.
    QObject::connect(&flow, &StageFlow::advanceRequested, &app, [&]() {
        if (stage != 0)
            return;
        if (system.firstBoot()) {
            stage = 1;
            showStage("qrc:/VoltraOS/Setup/Main.qml");
        } else {
            stage = 2;
            showStage("qrc:/LockScreen.qml");
        }
    });

    // OOBE finished (finalizeOOBE/markSetupComplete -> oobeFinished): the
    // desktop stage does not exist in this binary, so the lock screen is the
    // hand-off target. Guarded so a stray signal can never double-load.
    QObject::connect(&system, &VoltraSystem::oobeFinished, &app, [&]() {
        if (stage != 1)
            return;
        stage = 2;
        showStage("qrc:/LockScreen.qml");
    });

    // Hard-fail only the boot stage here (it always exists); showStage does
    // the same for the later two.
    const QUrl bootUrl(QStringLiteral("qrc:/BootScreen.qml"));
    QObject::connect(&engine, &QQmlApplicationEngine::objectCreated,
                     &app, [bootUrl](QObject *obj, const QUrl &objUrl) {
        if (!obj && bootUrl == objUrl)
            QCoreApplication::exit(-1);
    }, Qt::QueuedConnection);

    showStage("qrc:/BootScreen.qml");

    return app.exec();
}
