package com.bandforge.app.model

/**
 * Shared data models for BandForge: the Mi Band 8 container constants, the watch
 * payload types, and every state/domain object the Compose UI, BLE engine,
 * patcher, and repository exchange.
 *
 * These types used to live in core/Contracts.kt; they now live in their own
 * package so the ui, ble, compiler, and data packages depend on plain models
 * and only the [com.bandforge.app.core.BandForgeRepository] interface stays
 * in core. Field names on [BinSpec] come in two spellings: the canonical
 * camelCase names and the legacy UPPER_SNAKE aliases the patcher, validator,
 * and tests already use. Both spellings are the same constants.
 */

/** Authoritative constants for the Xiaomi Band 8 Vela container. */
object BinSpec {
    /** Exact container size in bytes. */
    const val exactSize: Int = 638121

    /** Little-endian magic at offset 0. */
    const val magic: Int = 0x1234A55A

    /** Start of the rewritable JavaScript slot. */
    const val jsOffset: Int = 0x2CF56

    /** JavaScript slot capacity in bytes. */
    const val maxJsBytes: Int = 10087

    /** End of the JavaScript slot == start of the 3-byte trailer (0x2F6BD). */
    const val jsEnd: Int = jsOffset + maxJsBytes

    /** Padding byte filling the unused JS slot (space, 0x20). */
    const val padByte: Byte = 0x20

    // Legacy UPPER_SNAKE aliases (same values, kept for existing callers).
    const val SIZE: Int = exactSize
    const val MAGIC: Int = magic
    const val JS_OFFSET: Int = jsOffset
    const val JS_SLOT: Int = maxJsBytes
    const val JS_END: Int = jsEnd
    const val TRAILER_OFFSET: Int = jsEnd
    const val PREVIEW_OFFSET: Int = 0x8C04C
    const val MAX_CONTAINER_BYTES: Int = 2 * 1024 * 1024
    const val PAD: Byte = padByte

    /** The 3 trailer bytes at [jsEnd]; never modified by the patcher. */
    val TRAILER: ByteArray = byteArrayOf(0x44, 0x1E, 0x00)
}

/**
 * The seven JSON array tokens compiled into bandforge_os.bin. Every token is immediately
 * followed by an empty array literal so the Android patcher can replace token + "[]" with a
 * JSON array without touching the rest of the bundle.
 */
object WatchTokens {
    const val GMAIL = "BANDFORGE_GMAIL_JSON"
    const val CHAT = "BANDFORGE_CHAT_JSON"
    const val TASKS = "BANDFORGE_TASKS_JSON"
    const val NOTES = "BANDFORGE_NOTES_JSON"
    const val CALENDAR = "BANDFORGE_CAL_JSON"
    const val MUSIC = "BANDFORGE_MUSIC_JSON"

    /**
     * Store payload token. Defined for store listings, but deliberately NOT part
     * of [ALL]: the shipped bandforge_os.js carries DRAFT as its seventh token,
     * and the patcher/validator count exactly the tokens present in the binary.
     */
    const val STORE = "BANDFORGE_STORE_JSON"

    const val DRAFT = "BANDFORGE_DRAFT_JSON"

    val ALL: List<String> = listOf(GMAIL, CHAT, TASKS, NOTES, CALENDAR, MUSIC, DRAFT)

    /** Bundled BandForge OS template supplied with the APK. */
    const val OS_ASSET: String = "bandforge_os.bin"

    fun marker(token: String): String = "/*$token*/[]"
}

/** Firestore store_item.type values (v1.0: exactly two). */
object ItemType {
    const val WATCHFACE = "watchface"
    const val OS_APP = "app"
    val ALL: List<String> = listOf(WATCHFACE, OS_APP)

    fun label(type: String): String = when (type) {
        WATCHFACE -> "Watchface (.bin)"
        OS_APP -> "BandForge OS App"
        else -> type
    }
}

object RemoteTarget {
    const val LG = "LG"
    const val APPLE = "ATV"
    const val PC = "PC"
    val ALL: List<String> = listOf(LG, APPLE, PC)
}

object Gesture {
    const val SINGLE = "single"
    const val DOUBLE = "double"
    const val TRIPLE = "triple"
    const val LONG = "long"
    val ALL: List<String> = listOf(SINGLE, DOUBLE, TRIPLE, LONG)
}

object WebhookMethod {
    const val GET = "GET"
    const val POST = "POST"
    const val MQTT = "MQTT"
    val ALL: List<String> = listOf(GET, POST, MQTT)
}

object RuleTrigger {
    const val GESTURE = "gesture"
    const val KEYWORD = "keyword"
    const val HR_ZONE = "hr_zone"
    const val OUTBOX = "outbox"
    const val NAP_DONE = "nap_done"
    val ALL: List<String> = listOf(GESTURE, KEYWORD, HR_ZONE, OUTBOX, NAP_DONE)
}

object RuleAction {
    const val WEBHOOK = "webhook"
    const val REMOTE = "remote"
    const val VIBRATE = "vibrate"
    const val NOTIFY = "notify"
    const val MUSIC = "music"
    val ALL: List<String> = listOf(WEBHOOK, REMOTE, VIBRATE, NOTIFY, MUSIC)
}

data class BandStatus(
    val connected: Boolean = false,
    val paused: Boolean = false,
    val authenticated: Boolean = false,
    val batteryPercent: Int = 0,
    val rssi: Int = 0,
    val firmware: String = "",
    val address: String = "",
    val deviceName: String = "",
    val lastSeenMs: Long = 0L,
    val osFlashed: Boolean = false
)

/** Phases of the BDFOS patch + upload pipeline surfaced to the UI. */
object FlashPhase {
    const val IDLE = "idle"
    const val PREPARING = "preparing"
    const val PATCHING = "patching"
    const val UPLOADING = "uploading"
    const val VERIFYING = "verifying"
    const val DONE = "done"
    const val FAILED = "failed"
}

data class FlashProgress(
    val phase: String = FlashPhase.IDLE,
    val progress: Float = 0f,
    val message: String = "",
    val mac: String = "",
    val automatic: Boolean = false,
    val bytesSent: Int = 0,
    val totalBytes: Int = BinSpec.SIZE
) {
    val active: Boolean
        get() = phase == FlashPhase.PREPARING ||
            phase == FlashPhase.PATCHING ||
            phase == FlashPhase.UPLOADING ||
            phase == FlashPhase.VERIFYING

    val percentLabel: String
        get() = "${(progress.coerceIn(0f, 1f) * 100f).toInt()}%"
}

data class WatchDevice(
    val name: String,
    val macAddress: String,
    val authKeyHex: String,
    val model: String = "Mi Band 8",
    val source: String = "log"
)

data class OnboardingState(
    val required: Boolean = true,
    val busy: Boolean = false,
    val devices: List<WatchDevice> = emptyList(),
    val selectedMac: String = "",
    val logFileName: String = "",
    val error: String = "",
    val step: Int = 0
)

data class SamplePoint(val timestampMs: Long, val value: Int)

data class WebhookConfig(
    val gesture: String,
    val method: String = WebhookMethod.POST,
    val url: String = "",
    val body: String = "{\"gesture\":\"%s\"}",
    val brokerUrl: String = "",
    val topic: String = "",
    val enabled: Boolean = true
)

data class RemoteDevice(
    val type: String,
    val name: String,
    val address: String,
    val host: String = "",
    val port: Int = 0
)

data class StoreItem(
    val id: String,
    val title: String,
    val description: String,
    val type: String,
    val authorUid: String,
    val authorName: String,
    val version: String,
    val binUrl: String,
    val previewUrl: String,
    val downloads: Int,
    val verified: Boolean,
    val createdAtMs: Long
)

data class GoogleStatus(
    val email: String = "",
    val gmailConnected: Boolean = false,
    val chatConnected: Boolean = false,
    val tasksConnected: Boolean = false,
    val calendarConnected: Boolean = false,
    val keepConnected: Boolean = false,
    val discordConnected: Boolean = false,
    val lastSyncMs: Long = 0L,
    val error: String = ""
)

data class MailThread(
    val id: String,
    val sender: String,
    val subject: String,
    val snippet: String,
    val body: String,
    val unread: Boolean = false,
    val receivedAtMs: Long = 0L
)

data class ChatThread(
    val id: String,
    val platform: String,
    val space: String,
    val author: String,
    val title: String,
    val body: String,
    val updatedAtMs: Long = 0L
)

data class TaskItem(
    val id: String,
    val listId: String,
    val listName: String,
    val title: String,
    val due: String = "",
    val completed: Boolean = false
)

data class CalendarDay(
    val dateKey: String,
    val label: String,
    val events: List<CalendarEvent> = emptyList()
)

data class CalendarEvent(
    val id: String,
    val title: String,
    val startMs: Long,
    val endMs: Long,
    val location: String = "",
    val allDay: Boolean = false
)

data class MusicTrack(
    val id: String,
    val title: String,
    val artist: String,
    val album: String = "",
    val uri: String = "",
    val durationMs: Long = 0L
)

data class Note(
    val id: String,
    val title: String,
    val body: String,
    val pinned: Boolean = false,
    val folder: String = "",
    val source: String = "offline",
    val updatedAtMs: Long = 0L
)

data class ReplyDraft(val messageId: String, val text: String, val createdAtMs: Long)
data class RemoteCommand(val target: String, val command: String, val createdAtMs: Long)
data class NoteDraft(val title: String, val body: String, val createdAtMs: Long)

data class BandOutbox(
    val replies: List<ReplyDraft> = emptyList(),
    val completedTaskIds: List<String> = emptyList(),
    val remoteCommands: List<RemoteCommand> = emptyList(),
    val noteDrafts: List<NoteDraft> = emptyList()
) {
    val size: Int get() = replies.size + completedTaskIds.size + remoteCommands.size + noteDrafts.size
    val isEmpty: Boolean get() = size == 0
}

data class WeatherNow(
    val temperatureC: Double = 0.0,
    val windKph: Double = 0.0,
    val weatherCode: Int = 0,
    val updatedAtMs: Long = 0L,
    val place: String = "Dublin"
)

data class ApiServerState(
    val running: Boolean = false,
    val port: Int = 8787,
    val apiKey: String = "",
    val url: String = "",
    val requests: Int = 0,
    val lastError: String = ""
)

data class AutomationRule(
    val id: String,
    val name: String,
    val trigger: String,
    val match: String,
    val action: String,
    val payload: String,
    val enabled: Boolean = true
)

data class TypingState(
    val liveText: String = "",
    val lastSentMs: Long = 0L,
    val keyboardDeviceId: Int = -1,
    val keyboardLabel: String = "",
    val scribble: String = "",
    val scribbleStatus: String = "idle",
    val sentFrames: Int = 0
)

/**
 * Platform-independent snapshot of a hardware input device (mirrors the fields of
 * android.hardware.input.InputDevice the keyboard relay cares about). The UI keeps
 * using the platform class directly; this model is for the domain layer.
 */
data class InputDevice(
    val id: Int,
    val name: String,
    val descriptor: String = "",
    val isVirtual: Boolean = false,
    val isKeyboard: Boolean = false,
    val sources: Int = 0
)

data class AudioState(
    val headphoneVolume: Float = 0.7f,
    val speakerVolume: Float = 0.5f,
    val playing: Boolean = false,
    val title: String = "",
    val artist: String = "",
    val trackIndex: Int = 0,
    val trackCount: Int = 0,
    val routedToBluetooth: Boolean = false
)

data class NapState(
    val active: Boolean = false,
    val waitingForRest: Boolean = false,
    val startedAtMs: Long = 0L,
    val phase: String = "idle",
    val targetMinutes: Int = 20,
    val heartRate: Int = 0
)

data class BackupState(
    val lastExportMs: Long = 0L,
    val lastImportMs: Long = 0L,
    val lastEnvelope: String = "",
    val message: String = ""
)

data class InkPoint(val x: Float, val y: Float, val t: Long)
data class InkStroke(val points: List<InkPoint>)

data class BandForgeSettings(
    val paused: Boolean = false,
    val hrZoneAlert: Int = 150,
    val restingHr: Int = 68,
    val napMinutes: Int = 20,
    val dndSync: Boolean = false,
    val calendarSync: Boolean = true,
    val weatherSync: Boolean = true,
    val keepSync: Boolean = true,
    val screenMirror: Boolean = false,
    val stickyNotesEnabled: Boolean = true,
    val stickyRespawnMs: Int = 100,
    val vibrationPattern: List<Long> = listOf(0L, 120L, 80L, 120L),
    val keywords: List<String> = listOf("GOAL", "urgent", "outside"),
    val webhooks: List<WebhookConfig> = listOf(
        WebhookConfig(Gesture.SINGLE),
        WebhookConfig(Gesture.DOUBLE),
        WebhookConfig(Gesture.TRIPLE),
        WebhookConfig(Gesture.LONG)
    ),
    val pairedRemotes: List<RemoteDevice> = emptyList(),
    val discordWebhookUrl: String = "",
    val discordChannelId: String = "",
    val apiEnabled: Boolean = false,
    val apiPort: Int = 8787,
    val hourlySync: Boolean = true,
    val notificationsEnabled: Boolean = true,
    val allAppsByDefault: Boolean = true,
    val notificationVibration: Boolean = true,
    val callsToBand: Boolean = true,
    /** Offer watch quick SMS replies on calls and reject + send when the band asks. */
    val quickSmsReplies: Boolean = false,
    val notificationRules: List<NotificationRule> = emptyList(),
    /** BFOS app ids the phone must not feed or act on; empty means every app is live. */
    val disabledWatchApps: List<String> = emptyList(),
    /** True when app toggles were saved while the band was away and still need one upload. */
    val watchAppsNeedUpload: Boolean = false
)

/** How the relay treats notifications from one app. */
enum class NotificationMode {
    /** Show on the band and buzz. */
    ALL,

    /** Show on the band without the extra vibration pattern. */
    SILENT,

    /** Never send this app to the band. */
    BLOCK
}

/** One per-app override; apps without a rule follow [BandForgeSettings.allAppsByDefault]. */
data class NotificationRule(
    val packageName: String,
    val mode: NotificationMode = NotificationMode.ALL
)
