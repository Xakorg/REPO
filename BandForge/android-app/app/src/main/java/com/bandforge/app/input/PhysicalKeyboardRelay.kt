package com.bandforge.app.input

import android.view.KeyEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/**
 * Exclusive hardware-keyboard relay.
 *
 * Android delivers every physical key event to the focused view before the IME sees it. The
 * activity forwards `dispatchKeyEvent` here; events from virtual keyboards (SwiftKey,
 * `InputDevice.isVirtual == true`) are always returned untouched so someone else can keep
 * typing on the phone screen. When a specific `deviceId` is locked, events from every other
 * physical keyboard are ignored as well.
 *
 * Printable characters are accumulated into an ASCII draft and streamed through a conflated
 * channel (<= 1 pending frame) so the watch gets text without a GATT write per keystroke.
 * Enter commits the draft and asks the repository to deliver it.
 */
class PhysicalKeyboardRelay(
    scope: CoroutineScope,
    private val onText: suspend (String) -> Unit,
    private val onCommit: suspend (String) -> Unit
) {

    private val buffer = StringBuilder()
    private val updates = Channel<String>(Channel.CONFLATED)
    private val commits = Channel<String>(Channel.CONFLATED)

    @Volatile
    private var boundDeviceId: Int = -1

    @Volatile
    private var enabled: Boolean = true

    init {
        scope.launch {
            for (text in updates) {
                runCatching { onText(text) }
            }
        }
        scope.launch {
            for (text in commits) {
                runCatching { onCommit(text) }
            }
        }
    }

    fun bind(deviceId: Int) {
        boundDeviceId = deviceId
        enabled = true
    }

    fun unbind() {
        boundDeviceId = -1
        buffer.clear()
        updates.trySend("")
    }

    fun setEnabled(value: Boolean) {
        enabled = value
    }

    fun clear() {
        buffer.clear()
        updates.trySend("")
    }

    fun currentText(): String = buffer.toString()

    fun boundDevice(): Int = boundDeviceId

    /**
     * @return true when the event was consumed for the band and must not reach the phone UI.
     */
    fun handleKeyEvent(event: KeyEvent): Boolean {
        if (!enabled) return false
        val device = event.device
        if (device != null && device.isVirtual) return false
        if (boundDeviceId != -1 && event.deviceId != boundDeviceId) return false
        if (event.action != KeyEvent.ACTION_DOWN) return true
        if (event.isCtrlPressed || event.isAltPressed || event.isMetaPressed) return false

        when (event.keyCode) {
            KeyEvent.KEYCODE_DEL -> {
                if (buffer.isNotEmpty()) buffer.deleteCharAt(buffer.length - 1)
            }
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                val text = WatchInputSanitizer.sanitizeDraft(buffer.toString())
                updates.trySend(text)
                commits.trySend(text)
                return true
            }
            KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_TAB -> buffer.append(' ')
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> return false
            else -> {
                val unicode = event.unicodeChar
                if (unicode == 0) return true
                val char = unicode.toChar()
                if (char.code in 0x20..0x7E) buffer.append(char)
            }
        }
        val sanitized = WatchInputSanitizer.sanitizeDraft(buffer.toString())
        if (sanitized.length != buffer.length) {
            buffer.clear()
            buffer.append(sanitized)
        }
        updates.trySend(buffer.toString())
        return true
    }
}
