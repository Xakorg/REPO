#ifndef VOLTRACLIP_HOTKEYMANAGER_H
#define VOLTRACLIP_HOTKEYMANAGER_H

#include <QAbstractListModel>
#include <QHash>
#include <QObject>
#include <QStringList>
#include <QVariantList>
#include <QVector>

/**
 * ============================================================================
 * VoltraClip - HotkeyManager
 * ============================================================================
 *
 * Real global hotkeys through Win32 RegisterHotKey, with honest conflict
 * reporting and an honest answer about handhelds.
 *
 * How it works
 * ------------
 * Each action (start/stop recording, pause, mute, toggle camera, marker, save,
 * highlight detection) has a slot. Registering a combination calls
 * RegisterHotKey with a hidden message-only window created by Qt. The WM_HOTKEY
 * message arrives on the thread that registered it, so a native event filter
 * translates it back into a Qt signal.
 *
 * The model
 * ---------
 * HotkeyDefinitionModel is a QAbstractListModel so the shortcut sheet is a
 * proper ListView rather than a stack of Repeaters. It knows which slots are
 * taken by this app and which are simply unavailable.
 *
 * Conflicts
 * ---------
 * RegisterHotKey fails with ERROR_HOTKEY_ALREADY_REGISTERED when another
 * application holds the combination. That is a real fact about the machine, so
 * VoltraClip reports it rather than silently swallowing it:
 *
 *   - model.setData(index, "Ctrl+Alt+K") runs the registration immediately and
 *     marks the row conflicted if the OS refused it.
 *   - If the user changed a combination to the same value on two actions, the
 *     second one is refused by VoltraClip itself, with a message naming the
 *     action that already owns it.
 *
 * Deliberate behaviours
 * ---------------------
 *   - A hotkey that is already registered by another app is never "taken over".
 *     Hooking the keyboard to steal it would be a security decision, not a
 *     feature.
 *   - Windows reserves Ctrl+Alt+Delete at the kernel level. RegisterHotKey cannot
 *     get it and we do not pretend otherwise.
 *   - MOD_WIN combinations can be swallowed by the shell on some builds. We still
 *     allow them, and the status line notes that the shell may eat it.
 *
 * Handheld honesty
 * ----------------
 * VoltraPlay handhelds have no global hotkey facility reachable from a
 * sandboxed app: the shell owns the input pipeline and the app sees only its
 * own window. VoltraPlaySupport::hotkeyCeiling() reports that, and the UI hides
 * the global-hotkey section on a handheld rather than showing a list of bindings
 * that will never fire. See VoltraPlaySupport.h.
 * ============================================================================
 */
class HotkeyManager : public QObject
{
    Q_OBJECT

    Q_PROPERTY(bool platformSupported READ platformSupported CONSTANT)
    Q_PROPERTY(QString platformStatus READ platformStatus CONSTANT)
    Q_PROPERTY(int registeredCount READ registeredCount NOTIFY registryChanged)
    Q_PROPERTY(bool recorderActive READ recorderActive NOTIFY recorderActiveChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorOccurred)
    Q_PROPERTY(QVariantList shortcuts READ shortcutList NOTIFY registryChanged)
    Q_PROPERTY(QString statusLine READ statusLine NOTIFY registryChanged)
    Q_PROPERTY(bool suspendAllOnIdle READ suspendAllOnIdle WRITE setSuspendAllOnIdle NOTIFY
                   registryChanged)

public:
    // Action identifiers. These are the strings stored in the project file, so
    // they are part of the on-disk format and must stay stable.
    enum Action {
        StartStopRecording = 0,
        PauseResume,
        MuteMicrophone,
        ToggleCamera,
        ToggleSystemAudio,
        DropMarker,
        SaveRecording,
        DetectHighlights,
        ShowShortcutSheet,
        ToggleCursorHighlight,
        ActionCount
    };
    Q_ENUM(Action)

    // Modifier flags.
    enum Modifier {
        NoModifier = 0x0000,
        ShiftModifier = 0x0001,
        ControlModifier = 0x0002,
        AltModifier = 0x0004,
        MetaModifier = 0x0008,       // the Windows key
        NumpadModifier = 0x0010
    };
    Q_ENUM(Modifier)

    explicit HotkeyManager(QObject *parent = nullptr);
    ~HotkeyManager() override;

    // ---- capability ------------------------------------------------------
    static bool platformSupported();
    static QString platformStatus();
    static QString actionName(int action);
    static QVariantList availableActions();
    // A human-readable list of combinations Windows will never give an
    // application, so the recorder can grey them out before the user tries.
    static QVariantList reservedCombinations();

    // ---- registration ----------------------------------------------------
    // Resolves "Ctrl+Shift+R" to modifiers and a virtual key. Returns false and
    // sets lastError() on an unknown token.
    Q_INVOKABLE bool parseCombination(const QString &text, quint32 *modifiersOut,
                                      quint32 *keyOut) const;
    Q_INVOKABLE static QString combinationToString(quint32 modifiers, quint32 key);

    Q_INVOKABLE bool registerAction(int action, const QString &combination);
    Q_INVOKABLE bool unregisterAction(int action);
    Q_INVOKABLE void unregisterAll();
    // Registers every action from a {action, combination} list, e.g. restored
    // from a project file. Reports how many failed.
    Q_INVOKABLE int registerFromList(const QVariantList &bindings);

    Q_INVOKABLE QString bindingFor(int action) const;
    Q_INVOKABLE QVariantList shortcutList() const;
    QVariantList toVariantList() const;
    void fromVariantList(const QVariantList &bindings);

    // While the shortcut sheet is open we unregister everything so a chord the
    // user is pressing to type a new combination does not fire an action
    // underneath. This flag says whether that is currently the case.
    Q_PROPERTY(bool capturing READ capturing NOTIFY capturingChanged)
    Q_INVOKABLE void setCapturing(bool capturing);
    bool capturing() const { return d_capturing; }

    int registeredCount() const;
    QString lastError() const;
    QString statusLine() const;
    QVariantMap statistics() const;

    // The recorder flips this so a stop hotkey means "stop" and a start hotkey
    // means "start". Without it the single start/stop chord would be ambiguous
    // in the UI.
    void setRecorderActive(bool active);
    bool recorderActive() const { return d_recorderActive; }

    bool suspendAllOnIdle() const;
    void setSuspendAllOnIdle(bool suspend);

    // Fired from the native event filter.
    bool handleNativeMessage(quint32 message, quint64 wParam, quint64 lParam);

signals:
    void actionTriggered(int action);
    void registryChanged();
    void capturingChanged();
    void recorderActiveChanged();
    void errorOccurred(const QString &message);
    void statusMessage(const QString &message);

private:
    struct Binding
    {
        int action = -1;
        QString text;
        quint32 modifiers = 0;
        quint32 key = 0;
        bool registered = false;
        QString failureReason;
    };

    static bool nativeEventFilter(void *message, unsigned long *result);
    bool nativeFilter(void *message, unsigned long *result);

    bool registerBinding(Binding *binding);
    void releaseBinding(Binding *binding);
    void applySuspendState();

    Binding *bindingForAction(int action);

    QVector<Binding> d_bindings;
    bool d_capturing = false;
    bool d_suspended = false;
    bool d_suspendAllOnIdle = true;
    bool d_recorderActive = false;
    QString d_lastError;
    QString d_statusLine;
    void *d_nativeWindow = nullptr;
};

// ============================================================================
// HotkeyDefinitionModel
// ============================================================================

/**
 * List model over the action table. Roles:
 *   action      int
 *   name        string, translated-ish display name
 *   binding     string, current combination or empty
 *   registered  bool
 *   conflicted  bool
 *   reason      string, why the registration failed
 *   available   bool, false when the platform cannot do global hotkeys at all
 */
class HotkeyDefinitionModel : public QAbstractListModel
{
    Q_OBJECT
    Q_PROPERTY(int actionCount READ actionCount CONSTANT)

public:
    enum Roles {
        ActionRole = Qt::UserRole + 1,
        NameRole,
        BindingRole,
        RegisteredRole,
        ConflictedRole,
        ReasonRole,
        AvailableRole
    };

    explicit HotkeyDefinitionModel(HotkeyManager *manager, QObject *parent = nullptr);
    ~HotkeyDefinitionModel() override;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role) const override;
    bool setData(const QModelIndex &index, const QVariant &value, int role) override;
    Qt::ItemFlags flags(const QModelIndex &index) const override;

    int actionCount() const;
    Q_INVOKABLE QVariantMap get(int row) const;

private slots:
    void onRegistryChanged();

private:
    HotkeyManager *m_manager = nullptr;
};

#endif // VOLTRACLIP_HOTKEYMANAGER_H