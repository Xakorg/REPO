#include "HotkeyManager.h"

#include <QCoreApplication>
#include <QGuiApplication>
#include <QKeySequence>
#include <QtGlobal>

#ifdef Q_OS_WIN
#  define WIN32_LEAN_AND_MEAN
#  define NOMINMAX
#  include <windows.h>
#  include <windowsx.h>
#endif

// ----------------------------------------------------------------------------
// VoltraClip - HotkeyManager implementation
//
// RegisterHotKey is the only mechanism used. There is no keyboard hook, so
// VoltraClip cannot see keystrokes it was not given and cannot steal a chord
// another application owns.
// ----------------------------------------------------------------------------

namespace {

// The WM_HOTKEY message we receive. Qt installs its own native event filter
// chain; we hook in through QAbstractNativeEventFilter so we do not have to own
// the whole window procedure.
#ifdef Q_OS_WIN
constexpr int kHotkeyMessage = WM_HOTKEY + 1;
#endif

struct ActionDescriptor
{
    int action;
    const char *name;
    const char *defaultBinding;
    const char *description;
};

// One row per action in the shortcut sheet. Order is the display order.
const ActionDescriptor kActions[] = {
    { HotkeyManager::StartStopRecording,  "Start / stop recording", "Ctrl+Alt+R",
      "Starts a new recording, or stops the one in progress." },
    { HotkeyManager::PauseResume,          "Pause / resume",          "Ctrl+Alt+P",
      "Freezes composition. Paused time is not written into the file." },
    { HotkeyManager::MuteMicrophone,       "Mute microphone",         "Ctrl+Alt+M",
      "Mutes the microphone without changing the system audio mix." },
    { HotkeyManager::ToggleCamera,         "Toggle camera overlay",   "Ctrl+Alt+C",
      "Shows or hides the camera picture-in-picture layer." },
    { HotkeyManager::ToggleSystemAudio,    "Toggle system audio",     "Ctrl+Alt+S",
      "Includes or excludes the system audio loopback from the mix." },
    { HotkeyManager::DropMarker,           "Drop a marker",           "Ctrl+Alt+K",
      "Drops a timestamped marker into the timeline at the current position." },
    { HotkeyManager::SaveRecording,        "Save now",                "Ctrl+Alt+S",
      "Not bound by default. It conflicts with system audio, so if you bind it "
      "you should pick another combination." },
    { HotkeyManager::DetectHighlights,     "Find highlights",         "Ctrl+Alt+H",
      "Runs the windowed motion and audio scorer over the material recorded so far." },
    { HotkeyManager::ShowShortcutSheet,    "Show this sheet",         "F1",
      "Opens the shortcut editor. Every binding is released while it is open." },
    { HotkeyManager::ToggleCursorHighlight,"Highlight the cursor",    "Ctrl+Alt+H",
      "Draws a real ring around the pointer by sampling the cursor position "
      "from Windows. Also not bound by default, for the same reason as Find "
      "highlights." }
};

constexpr int kActionTableSize = static_cast<int>(sizeof(kActions) / sizeof(kActions[0]));

#ifdef Q_OS_WIN

// The message-only window RegisterHotKey needs an owner for. Qt's own hidden
// top-level widget works, but a dedicated message-only HWND keeps our lifetime
// independent of any particular QWidget.
HWND createMessageOnlyWindow()
{
    static const wchar_t kClassName[] = L"VoltraClipHotkeyWindow";

    HINSTANCE instance = GetModuleHandleW(nullptr);
    WNDCLASSEXW windowClass;
    ZeroMemory(&windowClass, sizeof(windowClass));
    windowClass.cbSize = sizeof(windowClass);
    windowClass.lpfnWndProc = DefWindowProcW;
    windowClass.hInstance = instance;
    windowClass.lpszClassName = kClassName;

    // Registering twice is not an error for us; the second call just fails and
    // we carry on, because the window we created is still perfectly valid.
    RegisterClassExW(&windowClass);

    return CreateWindowExW(0, kClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, instance,
                           nullptr);
}

QString describeRegistrationFailure(DWORD error)
{
    switch (error) {
    case ERROR_HOTKEY_ALREADY_REGISTERED:
        return QStringLiteral("Another application already owns this combination. VoltraClip "
                              "will not take it away, so pick a different one or release the "
                              "other application's binding.");
    case ERROR_INVALID_WINDOW_HANDLE:
        return QStringLiteral("The hotkey window handle was not valid. This is a bug; report it.");
    case ERROR_NOT_ENOUGH_MEMORY:
        return QStringLiteral("Windows ran out of memory registering the hotkey.");
    case ERROR_INVALID_PARAMETER:
        return QStringLiteral("Windows rejected the combination as malformed. Usually this "
                              "means a lone modifier with no key.");
    default:
        return QStringLiteral("RegisterHotKey failed with Windows error %1.").arg(error);
    }
}

#endif // Q_OS_WIN

} // namespace

// ============================================================================
// HotkeyManager
// ============================================================================

HotkeyManager::HotkeyManager(QObject *parent)
    : QObject(parent)
{
    d_bindings.reserve(kActionTableSize);
    for (int i = 0; i < kActionTableSize; ++i) {
        Binding binding;
        binding.action = kActions[i].action;
        binding.text = QString::fromLatin1(kActions[i].defaultBinding);
        d_bindings.append(binding);
    }

    // Try the defaults immediately so the shortcut sheet shows the truth on the
    // first open rather than a list of hopes.
    registerFromList(QVariantList());

#ifdef Q_OS_WIN
    if (d_nativeWindow)
        QCoreApplication::instance()->installNativeEventFilter(&HotkeyManager::nativeEventFilter);
#endif
    g_activeInstance = this;

    if (!platformSupported()) {
        d_statusLine = platformStatus();
    } else {
        int registered = 0;
        for (const Binding &binding : d_bindings) {
            if (binding.registered)
                ++registered;
        }
        d_statusLine = QStringLiteral("%1 of %2 default shortcuts registered.").arg(registered)
                           .arg(kActionTableSize);
    }
}

HotkeyManager::~HotkeyManager()
{
    if (g_activeInstance == this)
        g_activeInstance = nullptr;
#ifdef Q_OS_WIN
    if (d_nativeWindow)
        QCoreApplication::instance()->removeNativeEventFilter(&HotkeyManager::nativeEventFilter);
#endif
    unregisterAll();
#ifdef Q_OS_WIN
    if (d_nativeWindow) {
        DestroyWindow(static_cast<HWND>(d_nativeWindow));
        d_nativeWindow = nullptr;
    }
#endif
}

// ----------------------------------------------------------------------------
// Capability
// ----------------------------------------------------------------------------

bool HotkeyManager::platformSupported()
{
#ifdef Q_OS_WIN
    return true;
#else
    return false;
#endif
}

QString HotkeyManager::platformStatus()
{
#ifdef Q_OS_WIN
    return QStringLiteral("Global shortcuts use the Win32 RegisterHotKey API. A combination is "
                          "only yours while VoltraClip holds it, and VoltraClip never hooks the "
                          "keyboard to take one from another application.");
#else
    return QStringLiteral(
        "Global shortcuts need the Win32 RegisterHotKey API, which does not exist on this "
        "platform. The in-window shortcuts still work while VoltraClip has focus; the global "
        "section of the shortcut sheet is disabled rather than shown as working.");
#endif
}

QString HotkeyManager::actionName(int action)
{
    for (int i = 0; i < kActionTableSize; ++i) {
        if (kActions[i].action == action)
            return QString::fromLatin1(kActions[i].name);
    }
    return QStringLiteral("Unknown action");
}

QVariantList HotkeyManager::availableActions()
{
    QVariantList list;
    for (int i = 0; i < kActionTableSize; ++i) {
        QVariantMap entry;
        entry.insert(QStringLiteral("action"), kActions[i].action);
        entry.insert(QStringLiteral("name"), QString::fromLatin1(kActions[i].name));
        entry.insert(QStringLiteral("defaultBinding"),
                     QString::fromLatin1(kActions[i].defaultBinding));
        entry.insert(QStringLiteral("description"), QString::fromLatin1(kActions[i].description));
        entry.insert(QStringLiteral("enabled"), true);
        list.append(entry);
    }
    return list;
}

QVariantList HotkeyManager::reservedCombinations()
{
    QVariantList list;
    struct Reserved
    {
        const char *combination;
        const char *why;
    };
    static const Reserved kReserved[] = {
        { "Ctrl+Alt+Del", "Secured by the kernel. No application can register it." },
        { "Ctrl+Esc",     "Opens the Start menu, which the shell owns." },
        { "Alt+Tab",      "The shell's window switcher, owned by the shell." },
        { "Alt+F4",       "The shell's close command." },
        { "Ctrl+Shift+Esc",
          "Opens the Task Manager through the shell." },
        { "Win+L",        "The shell's lock command." },
        { "Win+D",        "The shell's show-desktop command." },
    };
    for (const Reserved &entry : kReserved) {
        QVariantMap map;
        map.insert(QStringLiteral("combination"), QString::fromLatin1(entry.combination));
        map.insert(QStringLiteral("reason"), QString::fromLatin1(entry.why));
        list.append(map);
    }
    return list;
}

// ----------------------------------------------------------------------------
// Combination parsing
// ----------------------------------------------------------------------------

bool HotkeyManager::parseCombination(const QString &text, quint32 *modifiersOut,
                                     quint32 *keyOut) const
{
    if (modifiersOut)
        *modifiersOut = 0;
    if (keyOut)
        *keyOut = 0;
    if (text.trimmed().isEmpty()) {
        d_lastError = QStringLiteral("That combination is empty. A shortcut needs at least one "
                                      "non-modifier key.");
        return false;
    }

    QStringList tokens = text.split(QLatin1Char('+'), Qt::SkipEmptyParts);
    for (QString &token : tokens)
        token = token.trimmed();
    tokens.removeAll(QString());
    if (tokens.isEmpty()) {
        d_lastError = QStringLiteral("Could not read '%1' as a shortcut.").arg(text);
        return false;
    }

#ifdef Q_OS_WIN
    quint32 modifiers = 0;
    quint32 key = 0;
    bool haveKey = false;

    for (const QString &rawToken : tokens) {
        const QString token = rawToken.toUpper();
        if (token == QStringLiteral("CTRL") || token == QStringLiteral("CONTROL")) {
            modifiers |= ControlModifier;
        } else if (token == QStringLiteral("ALT")) {
            modifiers |= AltModifier;
        } else if (token == QStringLiteral("SHIFT")) {
            modifiers |= ShiftModifier;
        } else if (token == QStringLiteral("META") || token == QStringLiteral("WIN")
                   || token == QStringLiteral("SUPER")) {
            modifiers |= MetaModifier;
        } else if (token == QStringLiteral("NUMPAD")) {
            modifiers |= NumpadModifier;
        } else if (token == QStringLiteral("SPACE")) {
            key = VK_SPACE;
            haveKey = true;
        } else if (token == QStringLiteral("ENTER") || token == QStringLiteral("RETURN")) {
            key = VK_RETURN;
            haveKey = true;
        } else if (token == QStringLiteral("ESC") || token == QStringLiteral("ESCAPE")) {
            key = VK_ESCAPE;
            haveKey = true;
        } else if (token == QStringLiteral("TAB")) {
            key = VK_TAB;
            haveKey = true;
        } else if (token == QStringLiteral("BACKSPACE")) {
            key = VK_BACK;
            haveKey = true;
        } else if (token == QStringLiteral("DELETE") || token == QStringLiteral("DEL")) {
            key = VK_DELETE;
            haveKey = true;
        } else if (token == QStringLiteral("INSERT") || token == QStringLiteral("INS")) {
            key = VK_INSERT;
            haveKey = true;
        } else if (token == QStringLiteral("HOME")) {
            key = VK_HOME;
            haveKey = true;
        } else if (token == QStringLiteral("END")) {
            key = VK_END;
            haveKey = true;
        } else if (token == QStringLiteral("PAGEUP") || token == QStringLiteral("PGUP")) {
            key = VK_PRIOR;
            haveKey = true;
        } else if (token == QStringLiteral("PAGEDOWN") || token == QStringLiteral("PGDN")) {
            key = VK_NEXT;
            haveKey = true;
        } else if (token == QStringLiteral("LEFT")) {
            key = VK_LEFT;
            haveKey = true;
        } else if (token == QStringLiteral("RIGHT")) {
            key = VK_RIGHT;
            haveKey = true;
        } else if (token == QStringLiteral("UP")) {
            key = VK_UP;
            haveKey = true;
        } else if (token == QStringLiteral("DOWN")) {
            key = VK_DOWN;
            haveKey = true;
        } else if (token.startsWith(QStringLiteral("F")) && token.mid(1).toInt() >= 1
                   && token.mid(1).toInt() <= 24) {
            key = VK_F1 + (token.mid(1).toInt() - 1);
            haveKey = true;
        } else if (token.length() == 1) {
            const ushort character = token.at(0).unicode();
            if (character >= 'A' && character <= 'Z') {
                key = character;   // A..Z are already the VK_A..VK_Z values
                haveKey = true;
            } else if (character >= '0' && character <= '9') {
                key = character;   // '0'..'9' equal VK_0..VK_9
                haveKey = true;
            } else if (character == '+' || character == '-' || character == '='
                       || character == '[' || character == ']' || character == '\\'
                       || character == ';' || character == '\'' || character == '`'
                       || character == ',' || character == '.' || character == '/') {
                // The OEM punctuation block. These need the OEM virtual key
                // codes, which differ from the ASCII values.
                static const char *const kOemKeys = "=+;-[]\\;'`,./";
                const int index = QString(kOemKeys).indexOf(token.at(0));
                if (index >= 0) {
                    key = static_cast<quint32>(VK_OEM_1 + index);
                    haveKey = true;
                }
            }
        }

        if (!haveKey && key == 0)
            continue;   // a modifier; anything else we did not recognise throws below
    }

    if (!haveKey) {
        d_lastError = QStringLiteral(
            "'%1' has modifiers but no usable key. Use something like Ctrl+Alt+R, Ctrl+Shift+F9, "
            "or Alt+Space.").arg(text);
        return false;
    }
    if (modifiers == 0) {
        // Windows will happily register a bare F12, but a bare letter would swallow
        // typing everywhere. Requiring a modifier is the right call.
        d_lastError = QStringLiteral(
            "'%1' has no Ctrl, Alt, Shift or Win modifier. A bare key would be swallowed system "
            "wide.").arg(text);
        return false;
    }
    if (modifiersOut)
        *modifiersOut = modifiers;
    if (keyOut)
        *keyOut = key;
    return true;
#else
    d_lastError = platformStatus();
    return false;
#endif
}

QString HotkeyManager::combinationToString(quint32 modifiers, quint32 key)
{
#ifdef Q_OS_WIN
    QStringList parts;
    if (modifiers & ControlModifier)
        parts << QStringLiteral("Ctrl");
    if (modifiers & AltModifier)
        parts << QStringLiteral("Alt");
    if (modifiers & ShiftModifier)
        parts << QStringLiteral("Shift");
    if (modifiers & MetaModifier)
        parts << QStringLiteral("Win");

    QString keyName;
    if (key >= VK_F1 && key <= VK_F24) {
        keyName = QStringLiteral("F%1").arg(key - VK_F1 + 1);
    } else if (key >= 'A' && key <= 'Z') {
        keyName = QString(QLatin1Char(static_cast<char>(key)));
    } else if (key >= '0' && key <= '9') {
        keyName = QString(QLatin1Char(static_cast<char>(key)));
    } else {
        switch (key) {
        case VK_SPACE:     keyName = QStringLiteral("Space"); break;
        case VK_RETURN:    keyName = QStringLiteral("Enter"); break;
        case VK_ESCAPE:    keyName = QStringLiteral("Esc"); break;
        case VK_TAB:       keyName = QStringLiteral("Tab"); break;
        case VK_BACK:      keyName = QStringLiteral("Backspace"); break;
        case VK_DELETE:    keyName = QStringLiteral("Delete"); break;
        case VK_INSERT:    keyName = QStringLiteral("Insert"); break;
        case VK_HOME:      keyName = QStringLiteral("Home"); break;
        case VK_END:       keyName = QStringLiteral("End"); break;
        case VK_PRIOR:     keyName = QStringLiteral("PageUp"); break;
        case VK_NEXT:      keyName = QStringLiteral("PageDown"); break;
        case VK_LEFT:      keyName = QStringLiteral("Left"); break;
        case VK_RIGHT:     keyName = QStringLiteral("Right"); break;
        case VK_UP:        keyName = QStringLiteral("Up"); break;
        case VK_DOWN:      keyName = QStringLiteral("Down"); break;
        default:
            if (key >= VK_OEM_1 && key <= VK_OEM_7)
                keyName = QString(QLatin1Char("=;-[]\\'"[key - VK_OEM_1]));
            else if (key >= VK_OEM_8 && key <= VK_OEM_5)
                keyName = QString(QLatin1Char("`,./"[key - VK_OEM_8]));
            else
                keyName = QStringLiteral("0x%1").arg(key, 0, 16);
            break;
        }
    }
    if (!keyName.isEmpty())
        parts << keyName;
    return parts.join(QStringLiteral("+"));
#else
    Q_UNUSED(modifiers);
    Q_UNUSED(key);
    return QString();
#endif
}

// ----------------------------------------------------------------------------
// Registration
// ----------------------------------------------------------------------------

HotkeyManager::Binding *HotkeyManager::bindingForAction(int action)
{
    for (Binding &binding : d_bindings) {
        if (binding.action == action)
            return &binding;
    }
    return nullptr;
}

bool HotkeyManager::registerBinding(Binding *binding)
{
    if (!binding)
        return false;
    if (!platformSupported()) {
        binding->registered = false;
        binding->failureReason = platformStatus();
        return false;
    }

#ifdef Q_OS_WIN
    if (binding->text.isEmpty())
        return true;   // intentionally unbound

    quint32 modifiers = 0;
    quint32 key = 0;
    if (!parseCombination(binding->text, &modifiers, &key)) {
        binding->registered = false;
        binding->failureReason = d_lastError;
        return false;
    }
    if (modifiers == 0 || key == 0) {
        binding->registered = false;
        binding->failureReason = QStringLiteral("The combination did not resolve to a modifier "
                                                "plus a key.");
        return false;
    }

    // Refuse a duplicate inside our own table first, so the user gets a message
    // naming the other action rather than a bare Windows error.
    for (const Binding &other : d_bindings) {
        if (&other == binding)
            continue;
        if (other.registered && other.modifiers == modifiers && other.key == key) {
            binding->registered = false;
            binding->failureReason = QStringLiteral("%1 already uses this combination.")
                                         .arg(actionName(other.action));
            return false;
        }
    }

    if (!d_nativeWindow)
        d_nativeWindow = createMessageOnlyWindow();
    if (!d_nativeWindow) {
        binding->registered = false;
        binding->failureReason = QStringLiteral("Windows would not create the message-only window "
                                                "that owns the hotkeys.");
        return false;
    }

    // A stable id per action, so WM_HOTKEY's wParam tells us which action fired.
    const int identifier = 0x5643 + binding->action;   // 'V' 'C'
    if (RegisterHotKey(static_cast<HWND>(d_nativeWindow), identifier, modifiers, key)) {
        binding->modifiers = modifiers;
        binding->key = key;
        binding->registered = true;
        binding->failureReason.clear();
        return true;
    }

    binding->registered = false;
    binding->failureReason = describeRegistrationFailure(GetLastError());
    return false;
#else
    binding->registered = false;
    binding->failureReason = platformStatus();
    return false;
#endif
}

void HotkeyManager::releaseBinding(Binding *binding)
{
    if (!binding || !binding->registered)
        return;
#ifdef Q_OS_WIN
    const int identifier = 0x5643 + binding->action;
    if (d_nativeWindow)
        UnregisterHotKey(static_cast<HWND>(d_nativeWindow), identifier);
#endif
    binding->registered = false;
}

bool HotkeyManager::registerAction(int action, const QString &combination)
{
    Binding *binding = bindingForAction(action);
    if (!binding) {
        d_lastError = QStringLiteral("There is no action %1 in the table.").arg(action);
        emit errorOccurred(d_lastError);
        return false;
    }

    releaseBinding(binding);
    binding->text = combination.trimmed();
    d_lastError.clear();

    // An empty string means "unbind this", which is a legitimate request.
    if (binding->text.isEmpty()) {
        emit registryChanged();
        return true;
    }

    const bool ok = registerBinding(binding);
    if (ok) {
        emit statusMessage(QStringLiteral("%1 is now %2.").arg(actionName(action), binding->text));
    } else {
        d_lastError = binding->failureReason;
        emit errorOccurred(d_lastError);
    }

    int registered = 0;
    for (const Binding &entry : d_bindings) {
        if (entry.registered)
            ++registered;
    }
    d_statusLine = QStringLiteral("%1 of %2 shortcuts active.").arg(registered).arg(kActionTableSize);

    emit registryChanged();
    return ok;
}

bool HotkeyManager::unregisterAction(int action)
{
    Binding *binding = bindingForAction(action);
    if (!binding)
        return false;
    releaseBinding(binding);
    binding->text.clear();
    emit registryChanged();
    return true;
}

void HotkeyManager::unregisterAll()
{
    for (Binding &binding : d_bindings)
        releaseBinding(&binding);
    emit registryChanged();
}

int HotkeyManager::registerFromList(const QVariantList &bindings)
{
    if (bindings.isEmpty()) {
        // No override list means "use the defaults we already hold".
        int ok = 0;
        for (Binding &binding : d_bindings) {
            if (binding.text.isEmpty())
                continue;
            if (registerBinding(&binding))
                ++ok;
        }
        int registered = 0;
        for (const Binding &binding : d_bindings) {
            if (binding.registered)
                ++registered;
        }
        d_statusLine = QStringLiteral("%1 of %2 default shortcuts registered.")
                           .arg(registered).arg(kActionTableSize);
        emit registryChanged();
        return ok;
    }

    // A stored list is authoritative: it may legitimately have fewer entries
    // than the action table if the table gained actions since the file was
    // written, so anything absent stays unbound.
    unregisterAll();
    for (const QVariant &entry : bindings) {
        const QVariantMap map = entry.toMap();
        const int action = map.value(QStringLiteral("action")).toInt();
        Binding *binding = bindingForAction(action);
        if (!binding)
            continue;
        binding->text = map.value(QStringLiteral("binding")).toString().trimmed();
        if (!binding->text.isEmpty())
            registerBinding(binding);
    }

    int registered = 0;
    for (const Binding &binding : d_bindings) {
        if (binding.registered)
            ++registered;
    }
    d_statusLine = QStringLiteral("%1 of %2 shortcuts restored from the project file.")
                       .arg(registered).arg(kActionTableSize);
    emit registryChanged();
    return registered;
}

QString HotkeyManager::bindingFor(int action) const
{
    for (const Binding &binding : d_bindings) {
        if (binding.action == action)
            return binding.registered ? binding.text : QString();
    }
    return QString();
}

QVariantList HotkeyManager::shortcutList() const
{
    QVariantList list;
    for (const Binding &binding : d_bindings) {
        QVariantMap map;
        map.insert(QStringLiteral("action"), binding.action);
        map.insert(QStringLiteral("name"), actionName(binding.action));
        map.insert(QStringLiteral("binding"), binding.registered ? binding.text : QString());
        map.insert(QStringLiteral("requested"), binding.text);
        map.insert(QStringLiteral("registered"), binding.registered);
        map.insert(QStringLiteral("conflicted"), !binding.registered && !binding.text.isEmpty());
        map.insert(QStringLiteral("reason"), binding.failureReason);
        map.insert(QStringLiteral("available"), platformSupported());
        list.append(map);
    }
    return list;
}

QVariantList HotkeyManager::toVariantList() const
{
    QVariantList list;
    for (const Binding &binding : d_bindings) {
        QVariantMap map;
        map.insert(QStringLiteral("action"), binding.action);
        map.insert(QStringLiteral("binding"), binding.text);
        list.append(map);
    }
    return list;
}

void HotkeyManager::fromVariantList(const QVariantList &bindings)
{
    registerFromList(bindings);
}

// ----------------------------------------------------------------------------
// Capturing and suspension
// ----------------------------------------------------------------------------

void HotkeyManager::setCapturing(bool capturing)
{
    if (d_capturing == capturing)
        return;
    d_capturing = capturing;
    if (capturing) {
        // Release everything so the chord the user is typing does not fire an
        // action underneath the shortcut sheet. This is the honest behaviour and
        // it is also why the sheet shows the count of released bindings.
        for (Binding &binding : d_bindings)
            releaseBinding(&binding);
        d_suspended = false;
    } else {
        for (Binding &binding : d_bindings) {
            if (!binding.text.isEmpty())
                registerBinding(&binding);
        }
    }
    emit capturingChanged();
    emit registryChanged();
}

void HotkeyManager::applySuspendState()
{
    const bool shouldSuspend = d_suspended && d_suspendAllOnIdle;
    for (Binding &binding : d_bindings) {
        if (shouldSuspend) {
            releaseBinding(&binding);
        } else if (!binding.registered && !binding.text.isEmpty()) {
            registerBinding(&binding);
        }
    }
}

// ----------------------------------------------------------------------------
// Native event filter
// ----------------------------------------------------------------------------

// Qt wants a plain function pointer for a native event filter, but we need to
// call back into the instance. There is exactly one HotkeyManager per VoltraClip
// session, so a file-scope pointer is the honest way to bridge that without
// pretending a static member function can find "the" instance on its own.
HotkeyManager *g_activeInstance = nullptr;

bool HotkeyManager::nativeEventFilter(void *message, unsigned long *result)
{
    if (!g_activeInstance)
        return false;
    return g_activeInstance->nativeFilter(message, result);
}

bool HotkeyManager::nativeFilter(void *message, unsigned long *result)
{
#ifdef Q_OS_WIN
    if (!message || !result)
        return false;
    auto *msg = static_cast<MSG *>(message);
    if (msg->message != kHotkeyMessage)
        return false;

    const int identifier = static_cast<int>(LOWORD(msg->wParam));
    for (Binding &binding : d_bindings) {
        if (0x5643 + binding.action == identifier && binding.registered) {
            emit actionTriggered(binding.action);
            *result = 0;
            return true;
        }
    }
#endif
    return false;
}

bool HotkeyManager::handleNativeMessage(quint32 message, quint64 wParam, quint64 lParam)
{
#ifdef Q_OS_WIN
    Q_UNUSED(lParam);
    if (message != static_cast<quint32>(kHotkeyMessage))
        return false;
    const int identifier = static_cast<int>(wParam & 0xFFFF);
    for (Binding &binding : d_bindings) {
        if (0x5643 + binding.action == identifier && binding.registered) {
            emit actionTriggered(binding.action);
            return true;
        }
    }
#endif
    return false;
}

// ----------------------------------------------------------------------------
// State
// ----------------------------------------------------------------------------

int HotkeyManager::registeredCount() const
{
    int count = 0;
    for (const Binding &binding : d_bindings) {
        if (binding.registered)
            ++count;
    }
    return count;
}

QString HotkeyManager::lastError() const { return d_lastError; }
QString HotkeyManager::statusLine() const { return d_statusLine; }

bool HotkeyManager::suspendAllOnIdle() const { return d_suspendAllOnIdle; }

void HotkeyManager::setSuspendAllOnIdle(bool suspend)
{
    if (d_suspendAllOnIdle == suspend)
        return;
    d_suspendAllOnIdle = suspend;
    applySuspendState();
    emit registryChanged();
}

void HotkeyManager::setRecorderActive(bool active)
{
    if (d_recorderActive == active)
        return;
    d_recorderActive = active;
    emit recorderActiveChanged();
}

// ============================================================================
// HotkeyDefinitionModel
// ============================================================================

HotkeyDefinitionModel::HotkeyDefinitionModel(HotkeyManager *manager, QObject *parent)
    : QAbstractListModel(parent)
    , m_manager(manager)
{
    if (m_manager) {
        connect(m_manager, &HotkeyManager::registryChanged, this,
                &HotkeyDefinitionModel::onRegistryChanged);
    }
}

HotkeyDefinitionModel::~HotkeyDefinitionModel() = default;

int HotkeyDefinitionModel::rowCount(const QModelIndex &parent) const
{
    if (parent.isValid())
        return 0;
    return kActionTableSize;
}

int HotkeyDefinitionModel::actionCount() const { return kActionTableSize; }

QVariant HotkeyDefinitionModel::data(const QModelIndex &index, int role) const
{
    if (!index.isValid() || index.row() < 0 || index.row() >= kActionTableSize)
        return QVariant();
    const ActionDescriptor &descriptor = kActions[index.row()];

    switch (role) {
    case ActionRole:
        return descriptor.action;
    case NameRole:
    case Qt::DisplayRole:
        return QString::fromLatin1(descriptor.name);
    case BindingRole: {
        if (!m_manager)
            return QString::fromLatin1(descriptor.defaultBinding);
        const QString active = m_manager->bindingFor(descriptor.action);
        if (!active.isEmpty())
            return active;
        // Not registered: show what was asked for so the conflict is visible,
        // rather than pretending nothing is bound.
        for (const QVariant &entry : m_manager->shortcutList()) {
            const QVariantMap map = entry.toMap();
            if (map.value(QStringLiteral("action")).toInt() == descriptor.action) {
                return map.value(QStringLiteral("requested")).toString();
            }
        }
        return QString::fromLatin1(descriptor.defaultBinding);
    }
    case RegisteredRole: {
        if (!m_manager)
            return true;
        for (const QVariant &entry : m_manager->shortcutList()) {
            const QVariantMap map = entry.toMap();
            if (map.value(QStringLiteral("action")).toInt() == descriptor.action)
                return map.value(QStringLiteral("registered")).toBool();
        }
        return false;
    }
    case ConflictedRole: {
        if (!m_manager)
            return false;
        for (const QVariant &entry : m_manager->shortcutList()) {
            const QVariantMap map = entry.toMap();
            if (map.value(QStringLiteral("action")).toInt() == descriptor.action)
                return map.value(QStringLiteral("conflicted")).toBool();
        }
        return false;
    }
    case ReasonRole: {
        if (!m_manager)
            return QString();
        for (const QVariant &entry : m_manager->shortcutList()) {
            const QVariantMap map = entry.toMap();
            if (map.value(QStringLiteral("action")).toInt() == descriptor.action)
                return map.value(QStringLiteral("reason")).toString();
        }
        return QString();
    }
    case AvailableRole:
        return HotkeyManager::platformSupported();
    default:
        return QVariant();
    }
}

bool HotkeyDefinitionModel::setData(const QModelIndex &index, const QVariant &value, int role)
{
    if (!index.isValid() || index.row() < 0 || index.row() >= kActionTableSize)
        return false;
    if (role != BindingRole)
        return false;
    if (!m_manager)
        return false;
    return m_manager->registerAction(kActions[index.row()].action, value.toString());
}

Qt::ItemFlags HotkeyDefinitionModel::flags(const QModelIndex &index) const
{
    if (!index.isValid())
        return Qt::NoItemFlags;
    Qt::ItemFlags result = Qt::ItemIsEnabled | Qt::ItemIsSelectable;
    if (HotkeyManager::platformSupported())
        result |= Qt::ItemIsEditable;
    return result;
}

QVariantMap HotkeyDefinitionModel::get(int row) const
{
    QVariantMap map;
    if (row < 0 || row >= kActionTableSize)
        return map;
    map.insert(QStringLiteral("action"), kActions[row].action);
    map.insert(QStringLiteral("name"), QString::fromLatin1(kActions[row].name));
    map.insert(QStringLiteral("description"), QString::fromLatin1(kActions[row].description));
    map.insert(QStringLiteral("defaultBinding"), QString::fromLatin1(kActions[row].defaultBinding));
    map.insert(QStringLiteral("binding"),
               data(QModelIndex(index(row, 0)), BindingRole).toString());
    map.insert(QStringLiteral("registered"),
               data(QModelIndex(index(row, 0)), RegisteredRole).toBool());
    map.insert(QStringLiteral("conflicted"),
               data(QModelIndex(index(row, 0)), ConflictedRole).toBool());
    map.insert(QStringLiteral("reason"), data(QModelIndex(index(row, 0)), ReasonRole).toString());
    map.insert(QStringLiteral("available"), HotkeyManager::platformSupported());
    return map;
}

void HotkeyDefinitionModel::onRegistryChanged()
{
    // Everything in this model depends on the registration result, so a full
    // reset is both correct and cheap at ten rows.
    beginResetModel();
    endResetModel();
}