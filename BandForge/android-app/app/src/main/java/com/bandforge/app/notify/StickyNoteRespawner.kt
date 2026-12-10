package com.bandforge.app.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.bandforge.app.model.Note
import com.bandforge.app.input.WatchInputSanitizer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Pinned wrist reminders that refuse to die.
 *
 * A pinned note is posted as a low-importance notification. When the band reports that the
 * notification was dismissed (button press -> NotificationDismissed BLE event), the repository
 * calls [respawnAfterDismiss]; 100 ms later the same note is posted again, silently, so the
 * reminder survives a swipe on the wrist without spamming sound.
 */
class StickyNoteRespawner(private val context: Context) {

    private val manager =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    init {
        createChannel()
    }

    fun post(note: Note, silent: Boolean = true) {
        val title = WatchInputSanitizer.sanitizeTitle(note.title).ifBlank { "BandForge note" }
        val body = WatchInputSanitizer.normalizeMultiline(note.body).take(240)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(silent)
            .setAutoCancel(true)
            .setOnlyAlertOnce(silent)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setOngoing(false)
            .build()
        runCatching { manager.notify(notificationId(note.id), notification) }
            .onFailure { Log.w(TAG, "Unable to post sticky note", it) }
    }

    fun cancel(noteId: String) {
        runCatching { manager.cancel(notificationId(noteId)) }
    }

    fun respawnAfterDismiss(note: Note, delayMs: Long, scope: CoroutineScope) {
        cancel(note.id)
        scope.launch {
            delay(delayMs.coerceAtLeast(100L))
            post(note, silent = true)
        }
    }

    fun notificationId(noteId: String): Int = noteId.hashCode() and 0x7FFFFFFF

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "BandForge sticky notes",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Auto-respawning reminders pinned to the band"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val TAG = "StickyNoteRespawner"
        const val CHANNEL_ID = "bandforge_sticky"
    }
}
