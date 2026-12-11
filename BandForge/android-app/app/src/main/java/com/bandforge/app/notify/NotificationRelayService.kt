package com.bandforge.app.notify

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.bandforge.app.BandForgeApp
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.model.Note
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * System NotificationListenerService declared in the manifest with
 * BIND_NOTIFICATION_LISTENER_SERVICE.
 *
 * Mirrors Discord and other chat notifications into BandForge notes so they appear
 * on the wrist, and plays the per-sender Vibration Studio pattern (or the default
 * buzz) through repository.vibrationTest. All text is sanitized to watch-safe
 * ASCII before it reaches the watch payload.
 */
class NotificationRelayService : NotificationListenerService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _mirrorState = MutableStateFlow("")
    val mirrorState: StateFlow<String> = _mirrorState.asStateFlow()

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        sbn ?: return
        val notification: Notification = sbn.notification ?: return
        val extras = notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
            ?: sbn.packageName
        val text = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()
            ?: return

        val sender = WatchInputSanitizer.sanitizeTitle(title)
        val body = WatchInputSanitizer.sanitizeNote(text)

        val isChatApp = sbn.packageName.contains("discord", ignoreCase = true) ||
            sbn.packageName.contains("whatsapp", ignoreCase = true) ||
            sbn.packageName.contains("telegram", ignoreCase = true) ||
            sbn.packageName.contains("slack", ignoreCase = true)

        if (!isChatApp) return

        val repository = (applicationContext as BandForgeApp).repository
        scope.launch {
            repository.addNote(
                Note(
                    id = "relay-" + sbn.id + "-" + System.currentTimeMillis(),
                    title = sender.ifBlank { "BandForge" },
                    body = body.take(500),
                    pinned = false,
                    folder = "Notifications",
                    source = "notification-relay"
                )
            )
            val store = VibrationStudioStore(applicationContext)
            val pattern = store.getPattern(sender).ifEmpty { listOf(0L, 120L, 80L, 120L) }
            repository.vibrationTest(pattern)
            _mirrorState.value = (sender + ": " + body).take(80)
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        // Sticky notes are managed by StickyNoteRespawner; nothing to do here.
    }
}
