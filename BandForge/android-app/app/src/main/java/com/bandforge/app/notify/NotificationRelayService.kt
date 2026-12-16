package com.bandforge.app.notify

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.bandforge.app.BandForgeApp
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.Note
import com.bandforge.app.model.NotificationMode
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * System NotificationListenerService declared in the manifest with
 * BIND_NOTIFICATION_LISTENER_SERVICE.
 *
 * Every posted notification is evaluated against [BandForgeSettings]:
 *
 * - `notificationsEnabled = false` disables the relay completely.
 * - A [com.bandforge.app.model.NotificationRule] for the package wins; otherwise
 *   `allAppsByDefault` decides (default: every app is relayed, not just chat apps).
 * - [NotificationMode.SILENT] shows the banner without the extra Vibration Studio buzz.
 * - When the phone is in Do Not Disturb (and `dndSync` is on) banners are still
 *   mirrored, but the extra Vibration Studio buzz is skipped.
 * - Call notifications (category [Notification.CATEGORY_CALL], which covers the dialer
 *   and VoIP apps such as Discord, WhatsApp and Meet) become the band's ringing
 *   incoming-call UI when `callsToBand` is set.
 *
 * Text is sanitized to watch-safe ASCII, group summaries and duplicate updates are
 * skipped, and BandForge's own notifications are never mirrored (that would loop the
 * sticky-note respawner). Dismissing on the phone clears the band shade and vice versa.
 */
class NotificationRelayService : NotificationListenerService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _mirrorState = MutableStateFlow("")
    val mirrorState: StateFlow<String> = _mirrorState.asStateFlow()

    /** pkg:key:text -> last time it was relayed, so updates do not spam the band. */
    private val recent = LinkedHashMap<String, Long>()

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val posted = sbn ?: return
        val notification: Notification = posted.notification ?: return
        val repository = (applicationContext as BandForgeApp).repository
        val settings = repository.settings.value

        if (!settings.notificationsEnabled) return
        if (posted.packageName == packageName) return
        if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return

        val extras = notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
            ?: appLabel(posted.packageName)
        val rawBody = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_TITLE_BIG)?.toString()
            ?: ""

        val sender = WatchInputSanitizer.sanitizeTitle(title)
        val body = WatchInputSanitizer.sanitizeNote(rawBody)
        if (sender.isBlank() && body.isBlank()) return

        val isCall = notification.category == Notification.CATEGORY_CALL
        // Ongoing/media notifications are noise on a wrist: media controls live in
        // the Music app and foreground services keep their own UI on the phone.
        if (!isCall) {
            if (notification.flags and Notification.FLAG_ONGOING_EVENT != 0) return
            if (notification.flags and Notification.FLAG_FOREGROUND_SERVICE != 0) return
            if (notification.category == Notification.CATEGORY_TRANSPORT) return
        }

        scope.launch {
            if (isCall) {
                if (!settings.callsToBand) return@launch
                _mirrorState.value = "call: " + sender.take(60)
                repository.sendBandNotification(
                    packageName = "phone",
                    appName = "phone",
                    title = sender.ifBlank { "Incoming call" },
                    body = body.ifBlank { "Call" },
                    id = 0,
                    key = ""
                )
                return@launch
            }

            val mode = resolveMode(settings, posted.packageName)
            if (mode == NotificationMode.BLOCK) return@launch
            if (isDuplicate(posted)) return@launch
            // Phone Do Not Disturb keeps the banner on the wrist but silences it:
            // no extra Vibration Studio buzz is layered on top.
            val silenced = isPhoneSilenced(settings)

            val appName = appLabel(posted.packageName)
            _mirrorState.value = (sender + ": " + body).take(80)

            repository.sendBandNotification(
                packageName = posted.packageName,
                appName = appName,
                title = sender.ifBlank { appName },
                body = body.take(MAX_BODY),
                id = posted.id,
                key = posted.key.orEmpty()
            )

            if (mode == NotificationMode.ALL && settings.notificationVibration && !silenced) {
                // Only per-sender Vibration Studio patterns are added on top; the firmware
                // already buzzes for the notification itself, so the default pattern is skipped.
                val pattern = VibrationStudioStore(applicationContext).getPattern(sender)
                if (pattern.isNotEmpty()) repository.vibrationTest(pattern)
            }

            if (isChatApp(posted.packageName)) {
                repository.addNote(
                    Note(
                        id = "relay-" + posted.id + "-" + System.currentTimeMillis(),
                        title = sender.ifBlank { appName },
                        body = body.take(500),
                        pinned = false,
                        folder = "Notifications",
                        source = "notification-relay"
                    )
                )
            }
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        val removed = sbn ?: return
        if (removed.packageName == packageName) return
        val repository = (applicationContext as BandForgeApp).repository
        val wasCall = removed.notification?.category == Notification.CATEGORY_CALL
        scope.launch {
            if (wasCall) {
                // Answered, declined or missed: the band must stop ringing the
                // "phone" call identity, which is separate from the app's own id.
                repository.stopBandCall()
            }
            repository.dismissBandNotification(removed.id, removed.packageName, removed.key.orEmpty())
        }
    }

    private fun resolveMode(settings: BandForgeSettings, pkg: String): NotificationMode {
        settings.notificationRules.firstOrNull { it.packageName == pkg }?.let { return it.mode }
        return if (settings.allAppsByDefault) NotificationMode.ALL else NotificationMode.BLOCK
    }

    /** True when the phone itself is in a non-ALL interruption filter (Do Not Disturb). */
    private fun isPhoneSilenced(settings: BandForgeSettings): Boolean {
        if (!settings.dndSync) return false
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return false
        return manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
    }

    private fun isDuplicate(sbn: StatusBarNotification): Boolean {
        val extras = sbn.notification?.extras ?: return false
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        val stamp = sbn.notification?.`when` ?: System.currentTimeMillis()
        val fingerprint = "${sbn.packageName}:${sbn.id}:$text:$stamp"
        val now = System.currentTimeMillis()
        val previous = recent[fingerprint]
        recent.entries.removeAll { it.value < now - RECENT_WINDOW_MS }
        if (previous != null && now - previous < DUPLICATE_WINDOW_MS) return true
        recent[fingerprint] = now
        return false
    }

    private fun appLabel(pkg: String): String = runCatching {
        val info = packageManager.getApplicationInfo(pkg, 0)
        packageManager.getApplicationLabel(info).toString()
    }.getOrDefault(pkg.substringAfterLast('.'))

    private fun isChatApp(pkg: String): Boolean =
        pkg.contains("discord", ignoreCase = true) ||
            pkg.contains("whatsapp", ignoreCase = true) ||
            pkg.contains("telegram", ignoreCase = true) ||
            pkg.contains("slack", ignoreCase = true) ||
            pkg.contains("messaging", ignoreCase = true)

    companion object {
        private const val MAX_BODY = 400
        private const val DUPLICATE_WINDOW_MS = 1_500L
        private const val RECENT_WINDOW_MS = 60_000L

        @Volatile
        private var instance: NotificationRelayService? = null

        /**
         * Dismisses a mirrored notification on the phone by its StatusBarNotification
         * key. Only a bound listener may cancel another app's notification, so the
         * repository routes band dismissals through the live service.
         */
        fun cancelMirrored(key: String): Boolean {
            if (key.isBlank()) return false
            val service = instance ?: return false
            return runCatching {
                service.cancelNotification(key)
                true
            }.getOrDefault(false)
        }
    }

    override fun onListenerConnected() {
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        scope.cancel()
        super.onDestroy()
    }
}
