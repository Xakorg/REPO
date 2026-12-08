package com.bandforge.app.core

import android.net.Uri
import kotlinx.coroutines.flow.StateFlow

/**
 * Shared contract between the Compose UI (ui/**) and the engine layer
 * (data/**, ble/**, compiler/**, google/**, automate/**, store/**).
 *
 * Neither side may edit this file. The UI depends only on [BandForgeRepository];
 * DefaultBandForgeRepository(context) is the single production implementation.
 */

/** Authoritative constants for the Band 8 Vela container. */
object BinSpec {
    const val MAGIC: Int = 0x1234A55A
    const val SIZE: Int = 638121
    const val JS_OFFSET: Int = 0x2CF56
    const val JS_SLOT: Int = 10087
    const val TRAILER_OFFSET: Int = 0x2F6BD
    val TRAILER: ByteArray = byteArrayOf(0x44, 0x1E, 0x00)
    const val PREVIEW_OFFSET: Int = 0x8C04C
    const val PAD: Byte = 0x20
}

object ItemType {
    const val WATCHFACE = "watchface"
    const val OS_APP = "bandforge_os_app"
    val ALL = listOf(WATCHFACE, OS_APP)
}

object RemoteTarget {
    const val LG = "LG"
    const val APPLE = "ATV"
    const val PC = "PC"
    val ALL = listOf(LG, APPLE, PC)
}

object Gesture {
    const val SINGLE = "single"
    const val DOUBLE = "double"
    const val TRIPLE = "triple"
    const val LONG = "long"
    val ALL = listOf(SINGLE, DOUBLE, TRIPLE, LONG)
}

data class BandStatus(
    val connected: Boolean = false,
    val paused: Boolean = false,
    val batteryPercent: Int = 0,
    val rssi: Int = 0,
    val firmware: String = "",
    val address: String = ""
)

data class SamplePoint(val timestampMs: Long, val value: Int)

data class WebhookConfig(
    val gesture: String,
    val method: String = "POST",
    val url: String = "",
    val body: String = "{\"gesture\":\"%s\"}"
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
    val tasksConnected: Boolean = false,
    val lastSyncMs: Long = 0L,
    val error: String = ""
)

data class Note(
    val id: String,
    val title: String,
    val body: String,
    val pinned: Boolean = false,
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
    val url: String = ""
)

data class BandForgeSettings(
    val paused: Boolean = false,
    val hrZoneAlert: Int = 150,
    val napAlarm: Boolean = false,
    val napAlarmMinutes: Int = 20,
    val dndSync: Boolean = false,
    val calendarSync: Boolean = false,
    val weatherSync: Boolean = true,
    val screenMirror: Boolean = false,
    val stickyNotesEnabled: Boolean = true,
    val vibrationPattern: List<Long> = listOf(0L, 120L, 80L, 120L),
    val keywords: List<String> = listOf("urgent", "asap"),
    val webhooks: List<WebhookConfig> = listOf(
        WebhookConfig(Gesture.SINGLE),
        WebhookConfig(Gesture.DOUBLE),
        WebhookConfig(Gesture.TRIPLE),
        WebhookConfig(Gesture.LONG)
    ),
    val pairedRemotes: List<RemoteDevice> = emptyList(),
    val apiEnabled: Boolean = false,
    val apiPort: Int = 8787,
    val apiKey: String = ""
)

/**
 * One facade for everything the UI can do. All Flows are hot StateFlows owned by
 * the repository; all suspend calls return Result and never throw.
 */
interface BandForgeRepository {
    val bandStatus: StateFlow<BandStatus>
    val heartRate: StateFlow<List<SamplePoint>>
    val steps: StateFlow<List<SamplePoint>>
    val settings: StateFlow<BandForgeSettings>
    val storeItems: StateFlow<List<StoreItem>>
    val googleStatus: StateFlow<GoogleStatus>
    val notes: StateFlow<List<Note>>
    val outbox: StateFlow<BandOutbox>
    val weather: StateFlow<WeatherNow?>
    val apiState: StateFlow<ApiServerState>
    val logs: StateFlow<List<String>>

    /* ---- band ---- */
    suspend fun connectBand(): Result<BandStatus>
    suspend fun disconnectBand()
    suspend fun disconnectForMiFitness(): Result<Unit>
    suspend fun findBand(): Result<Unit>
    suspend fun vibrationTest(pattern: List<Long>): Result<Unit>
    suspend fun saveSettings(settings: BandForgeSettings): Result<Unit>

    /* ---- store + flashing ---- */
    suspend fun refreshStore(): Result<List<StoreItem>>
    suspend fun downloadAndFlash(item: StoreItem, onProgress: (Float) -> Unit): Result<Unit>
    suspend fun flashLocalBin(uri: Uri, onProgress: (Float) -> Unit): Result<Unit>

    /* ---- Google / band data ---- */
    suspend fun signInGoogle(accessToken: String, email: String): Result<GoogleStatus>
    suspend fun signOutGoogle()
    suspend fun syncGoogle(): Result<GoogleStatus>
    suspend fun buildBandBin(): Result<ByteArray>
    suspend fun flashBandBin(bytes: ByteArray, onProgress: (Float) -> Unit): Result<Unit>
    suspend fun drainOutbox(code: String): Result<Int>

    /* ---- notes ---- */
    suspend fun addNote(note: Note): Result<Unit>
    suspend fun deleteNote(id: String): Result<Unit>
    suspend fun togglePin(id: String): Result<Unit>

    /* ---- automation ---- */
    suspend fun saveWebhook(config: WebhookConfig): Result<Unit>
    suspend fun scanRemotes(): List<RemoteDevice>
    suspend fun pairRemote(device: RemoteDevice): Boolean
    suspend fun refreshWeather(): Result<WeatherNow>
    suspend fun setApiServer(enabled: Boolean): Result<ApiServerState>
    suspend fun exportBackup(): Result<String>
}
