package com.bandforge.app.core

import android.net.Uri
import com.bandforge.app.ble.ConnectionUiState
import com.bandforge.app.ble.ScannedBand
import com.bandforge.app.model.ApiServerState
import com.bandforge.app.model.AudioState
import com.bandforge.app.model.AutomationRule
import com.bandforge.app.model.BackupState
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.BandOutbox
import com.bandforge.app.model.BandStatus
import com.bandforge.app.model.CalendarDay
import com.bandforge.app.model.ChatThread
import com.bandforge.app.model.FlashProgress
import com.bandforge.app.model.GoogleStatus
import com.bandforge.app.model.InkStroke
import com.bandforge.app.model.MailThread
import com.bandforge.app.model.MusicTrack
import com.bandforge.app.model.NapState
import com.bandforge.app.model.Note
import com.bandforge.app.model.OnboardingState
import com.bandforge.app.model.RemoteDevice
import com.bandforge.app.model.SamplePoint
import com.bandforge.app.model.StoreItem
import com.bandforge.app.model.TaskItem
import com.bandforge.app.model.TypingState
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.model.WeatherNow
import com.bandforge.app.model.WebhookConfig
import kotlinx.coroutines.flow.StateFlow

/**
 * Shared contract between the Compose UI (the ui package) and the engine layer
 * (the data, ble, compiler, google, remote, notify, store, and service packages).
 *
 * The UI depends only on [BandForgeRepository]. DefaultBandForgeRepository(context) is the
 * single production implementation. Every flow is a hot StateFlow owned by the repository and
 * every suspend call returns a Result and never throws.
 *
 * All data models and constants live in com.bandforge.app.model (BandForgeModels.kt).
 */

/**
 * One facade for everything the UI can do.
 */
interface BandForgeRepository {
    val bandStatus: StateFlow<BandStatus>
    val flashProgress: StateFlow<FlashProgress>
    val heartRate: StateFlow<List<SamplePoint>>
    val steps: StateFlow<List<SamplePoint>>
    val settings: StateFlow<BandForgeSettings>
    val devices: StateFlow<List<WatchDevice>>
    val onboarding: StateFlow<OnboardingState>
    val storeItems: StateFlow<List<StoreItem>>
    val googleStatus: StateFlow<GoogleStatus>
    val mail: StateFlow<List<MailThread>>
    val chat: StateFlow<List<ChatThread>>
    val tasks: StateFlow<List<TaskItem>>
    val calendar: StateFlow<List<CalendarDay>>
    val notes: StateFlow<List<Note>>
    val outbox: StateFlow<BandOutbox>
    val weather: StateFlow<WeatherNow?>
    val apiState: StateFlow<ApiServerState>
    val rules: StateFlow<List<AutomationRule>>
    val typing: StateFlow<TypingState>
    val audio: StateFlow<AudioState>
    val tracks: StateFlow<List<MusicTrack>>
    val nap: StateFlow<NapState>
    val backup: StateFlow<BackupState>
    val screenMirror: StateFlow<Boolean>
    val screenSnapshot: StateFlow<String>
    val logs: StateFlow<List<String>>
    val connectionUiState: StateFlow<ConnectionUiState>
    val scannedBands: StateFlow<List<ScannedBand>>
    val scanning: StateFlow<Boolean>

    /* ---- onboarding + band ---- */
    suspend fun parseWatchLog(uri: Uri): Result<List<WatchDevice>>
    suspend fun pairWatch(device: WatchDevice): Result<BandStatus>
    suspend fun pairManualDevice(mac: String, authKeyHex: String, name: String): Result<BandStatus>
    suspend fun forgetWatch(): Result<Unit>
    suspend fun completeOnboarding(): Result<Unit>
    suspend fun startBandScan(showAll: Boolean): Result<Unit>
    suspend fun stopBandScan(): Result<Unit>
    suspend fun requestBluetoothPermissions(): Result<Unit>
    suspend fun connectBand(): Result<BandStatus>
    suspend fun disconnectBand()
    suspend fun disconnectForMiFitness(): Result<Unit>
    suspend fun findBand(): Result<Unit>
    suspend fun vibrationTest(pattern: List<Long>): Result<Unit>
    suspend fun sendBandNotification(
        packageName: String,
        appName: String,
        title: String,
        body: String,
        id: Int,
        key: String
    ): Result<Unit>
    suspend fun dismissBandNotification(id: Int, packageName: String, key: String): Result<Unit>
    suspend fun sendTestNotification(): Result<Unit>
    suspend fun sendTestCall(): Result<Unit>
    suspend fun stopTestCall(): Result<Unit>
    /** Stops a ringing call banner that came from a real phone notification. */
    suspend fun stopBandCall(): Result<Unit>
    suspend fun saveSettings(settings: BandForgeSettings): Result<Unit>
    suspend fun setDnd(enabled: Boolean): Result<Unit>
    suspend fun startPowerNap(minutes: Int): Result<Unit>
    suspend fun stopPowerNap(): Result<Unit>
    suspend fun captureRemotePhoto(): Result<String>

    /* ---- store + flashing ---- */
    suspend fun refreshStore(): Result<List<StoreItem>>
    suspend fun downloadAndFlash(item: StoreItem, onProgress: (Float) -> Unit): Result<Unit>
    suspend fun flashLocalBin(uri: Uri, onProgress: (Float) -> Unit): Result<Unit>
    suspend fun reflashBandForgeOs(): Result<Unit>

    /* ---- Google / mail / chat / tasks / calendar / keep ---- */
    suspend fun signInGoogle(accessToken: String, email: String): Result<GoogleStatus>
    suspend fun signOutGoogle()
    suspend fun syncGoogle(): Result<GoogleStatus>
    suspend fun refreshMail(): Result<List<MailThread>>
    suspend fun sendMailReply(messageId: String, body: String): Result<String>
    suspend fun refreshChat(): Result<List<ChatThread>>
    suspend fun sendChatReply(threadId: String, body: String): Result<Unit>
    suspend fun refreshTasks(): Result<List<TaskItem>>
    suspend fun toggleTask(taskId: String, completed: Boolean): Result<Unit>
    suspend fun refreshCalendar(): Result<List<CalendarDay>>
    suspend fun refreshKeep(): Result<List<Note>>
    suspend fun saveDiscordConfig(webhookUrl: String, channelId: String): Result<Unit>
    suspend fun sendDiscordTest(): Result<Unit>

    /* ---- watch payload ---- */
    suspend fun buildBandBin(): Result<ByteArray>
    suspend fun flashBandBin(bytes: ByteArray, onProgress: (Float) -> Unit): Result<Unit>
    suspend fun drainOutbox(code: String): Result<Int>

    /* ---- notes ---- */
    suspend fun addNote(note: Note): Result<Unit>
    suspend fun deleteNote(id: String): Result<Unit>
    suspend fun togglePin(id: String): Result<Unit>
    suspend fun respawnSticky(id: String): Result<Unit>

    /* ---- automation ---- */
    suspend fun saveWebhook(config: WebhookConfig): Result<Unit>
    suspend fun testWebhook(gesture: String): Result<Unit>
    suspend fun scanRemotes(): List<RemoteDevice>
    suspend fun pairRemote(device: RemoteDevice): Boolean
    suspend fun sendRemoteCommand(target: String, command: String): Result<Unit>
    suspend fun refreshWeather(): Result<WeatherNow>
    suspend fun saveRule(rule: AutomationRule): Result<Unit>
    suspend fun deleteRule(id: String): Result<Unit>
    suspend fun setScreenMirror(enabled: Boolean): Result<Unit>

    /* ---- typing / audio ---- */
    suspend fun setKeyboardLock(deviceId: Int, label: String): Result<Unit>
    suspend fun clearKeyboardLock()
    suspend fun pushTypedDraft(text: String): Result<Unit>
    suspend fun recognizeScribble(strokes: List<InkStroke>): Result<String>
    suspend fun loadPlaylist(): Result<List<MusicTrack>>
    suspend fun playMusic(track: MusicTrack): Result<Unit>
    suspend fun togglePlayback(): Result<Unit>
    suspend fun skipTrack(delta: Int): Result<Unit>
    suspend fun setAudioVolume(headphones: Float, speaker: Float): Result<Unit>

    /* ---- sync + API + backup ---- */
    suspend fun setApiServer(enabled: Boolean): Result<ApiServerState>
    suspend fun exportBackup(): Result<String>
    suspend fun importBackup(payload: String): Result<Int>
    suspend fun writeBackup(uri: Uri): Result<String>
    suspend fun importBackupFrom(uri: Uri): Result<Int>
    suspend fun runPeriodicSync(): Result<Unit>
}
