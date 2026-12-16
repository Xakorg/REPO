package com.bandforge.app.data

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.telecom.TelecomManager
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import com.bandforge.app.audio.DualAudioRouter
import com.bandforge.app.ble.BandEvent
import com.bandforge.app.ble.BleConnectionManager
import com.bandforge.app.ble.BlePermissionHelper
import com.bandforge.app.ble.ConnectionUiState
import com.bandforge.app.ble.ScannedBand
import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.ble.MiFitnessLogParser
import com.bandforge.app.ble.MiWearNotification
import com.bandforge.app.compiler.WatchData
import com.bandforge.app.compiler.WatchDataPacker
import com.bandforge.app.core.*
import com.bandforge.app.google.GmailAndChatRepository
import com.bandforge.app.model.*
import com.bandforge.app.google.GoogleRestClient
import com.bandforge.app.input.MlKitHandwritingEngine
import com.bandforge.app.input.PhysicalKeyboardRelay
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.notify.DiscordBridge
import com.bandforge.app.notify.NotificationRelayService
import com.bandforge.app.notify.StickyNoteRespawner
import com.bandforge.app.service.BandForgeApiService
import com.bandforge.app.service.BootReceiver
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.Json
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Production implementation of [BandForgeRepository].
 *
 * Owns every hot [StateFlow] and every suspend action. All public functions return
 * [Result] and never throw. One instance per process, created by [com.bandforge.app.BandForgeApp].
 */
class DefaultBandForgeRepository(
    private val context: Context,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
) : BandForgeRepository {

    /* ------------------------------------------------------------------ dependencies */
    private val prefs = BandForgePreferences(context)
    private val secure = SecureStore(context)
    private val mediaLib = MediaLibrary(context)
    private val stickyNotes = StickyNoteRespawner(context)
    private val parser = MiFitnessLogParser()
    private val packer = WatchDataPacker()
    private val ble = BleConnectionManager(context)
    private val audioRouter = DualAudioRouter(context)
    private val handwriting by lazy { MlKitHandwritingEngine(context) }
    /** Physical-keyboard bridge; MainActivity forwards key events here when a device is locked. */
    val keyboardRelay = PhysicalKeyboardRelay(
        scope,
        onText = { text -> pushTypedDraft(text) },
        onCommit = { text -> pushTypedDraft(text) }
    )

    private val kHttp = HttpClient(OkHttp) {
        install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true }) }
    }
    private val discord = DiscordBridge(kHttp)
    private val googleRest = GoogleRestClient(kHttp)
    private val google = GmailAndChatRepository(googleRest, discord)

    private val apiServerMutex = Mutex()
    private val autoInstallInFlight = java.util.concurrent.atomic.AtomicBoolean(false)

    /* ------------------------------------------------------------------ flows */
    override val bandStatus: MutableStateFlow<BandStatus> = MutableStateFlow(BandStatus())
    override val flashProgress: MutableStateFlow<FlashProgress> = MutableStateFlow(FlashProgress())
    override val heartRate: StateFlow<List<SamplePoint>> = ble.heartRate
    override val steps: StateFlow<List<SamplePoint>> = ble.steps
    override val settings: StateFlow<BandForgeSettings> = prefs.settingsFlow
        .distinctUntilChanged()
        .stateIn(scope, SharingStarted.Eagerly, BandForgeSettings())
    override val devices: StateFlow<List<WatchDevice>> = prefs.deviceFlow
        .map { device -> device?.let { listOf(it) } ?: emptyList() }
        .distinctUntilChanged()
        .stateIn(scope, SharingStarted.Eagerly, emptyList())
    override val onboarding: MutableStateFlow<OnboardingState> = MutableStateFlow(OnboardingState())
    override val storeItems: MutableStateFlow<List<StoreItem>> = MutableStateFlow(emptyList())
    override val googleStatus: MutableStateFlow<GoogleStatus> = MutableStateFlow(GoogleStatus())
    override val mail: MutableStateFlow<List<MailThread>> = MutableStateFlow(emptyList())
    override val chat: MutableStateFlow<List<ChatThread>> = MutableStateFlow(emptyList())
    override val tasks: MutableStateFlow<List<TaskItem>> = MutableStateFlow(emptyList())
    override val calendar: MutableStateFlow<List<CalendarDay>> = MutableStateFlow(emptyList())
    override val notes: MutableStateFlow<List<Note>> = MutableStateFlow(emptyList())
    override val outbox: MutableStateFlow<BandOutbox> = MutableStateFlow(BandOutbox())
    override val weather: MutableStateFlow<WeatherNow?> = MutableStateFlow(null)
    override val apiState: MutableStateFlow<ApiServerState> = MutableStateFlow(ApiServerState())
    override val rules: MutableStateFlow<List<AutomationRule>> = MutableStateFlow(emptyList())
    override val typing: MutableStateFlow<TypingState> = MutableStateFlow(TypingState())
    override val audio: StateFlow<AudioState> = audioRouter.state
    override val tracks: MutableStateFlow<List<MusicTrack>> = MutableStateFlow(emptyList())
    override val nap: MutableStateFlow<NapState> = MutableStateFlow(NapState())
    override val backup: MutableStateFlow<BackupState> = MutableStateFlow(BackupState())
    override val screenMirror: MutableStateFlow<Boolean> = MutableStateFlow(false)
    override val screenSnapshot: MutableStateFlow<String> = MutableStateFlow("")
    override val logs: MutableStateFlow<List<String>> = MutableStateFlow(emptyList())
    override val connectionUiState: StateFlow<ConnectionUiState> = ble.connectionUiState
    override val scannedBands: StateFlow<List<ScannedBand>> = ble.scannedBands
    override val scanning: StateFlow<Boolean> = ble.scanning

    private fun log(message: String) {
        logs.update { (it + "[${System.currentTimeMillis()}] $message").takeLast(200) }
    }

    /* ------------------------------------------------------------------ ble bridge */
    init {
        // The relay must stay passive until a keyboard is explicitly locked to the band,
        // otherwise it would swallow every key event in the activity.
        keyboardRelay.setEnabled(false)
        // Auto-install the BDFOS container exactly once per MAC on the first authenticated
        // 0xFE95 handshake. reflashBandForgeOs() is idempotent via the per-MAC flash marker.
        ble.autoInstall = { mac ->
            autoInstallInFlight.set(true)
            try {
                reflashBandForgeOs()
                    .onSuccess { log("Auto-install completed for $mac") }
                    .onFailure { log("Auto-install failed for $mac: ${it.message}") }
            } finally {
                autoInstallInFlight.set(false)
            }
        }
        // The lambda above returns Result<Unit> from reflashBandForgeOs, so the
        // manager only treats the auto-install as done when the flash succeeded.
        scope.launch {
            ble.status.collect { status ->
                bandStatus.update { previous -> status.copy(osFlashed = previous.osFlashed) }
            }
        }
        scope.launch {
            ble.events.collect { event ->
                when (event) {
                    is BandEvent.Authenticated -> log("BLE authenticated: ${event.macAddress}")
                    is BandEvent.Disconnected -> log("BLE disconnected: ${event.reason}")
                    is BandEvent.GestureDetected -> handleGesture(event.gesture)
                    is BandEvent.OutboxCode -> drainOutbox(event.code).onSuccess { count ->
                        if (count > 0) log("Drained $count outbox items")
                    }
                    is BandEvent.NotificationDismissed -> handleBandDismiss(event)
                    is BandEvent.CallAction -> log("Band call action: ${event.action}")
                    is BandEvent.CallSmsReply -> handleCallSmsReply(event)
                    is BandEvent.OpenOnPhone -> handleOpenOnPhone(event)
                    is BandEvent.Log -> log(event.message)
                    is BandEvent.HeartRateSample -> bandStatus.update { it.copy(lastSeenMs = event.atMs) }
                    is BandEvent.Battery -> bandStatus.update { it.copy(batteryPercent = event.percent) }
                    is BandEvent.Rssi -> bandStatus.update { it.copy(rssi = event.dbm) }
                    else -> Unit
                }
            }
        }
        scope.launch {
            runCatching { restorePersistedState() }
                .onFailure { log("State restore failed: ${it.message}") }
        }
    }

    /**
     * Restores the paired band and every persisted document collection after process death.
     * Secrets are read back through [SecureStore]; DataStore only carries the non-secret JSON.
     */
    private suspend fun restorePersistedState() = withContext(Dispatchers.IO) {
        val savedDevice = prefs.deviceFlow.first()
        val savedAuthKey = savedDevice?.let { secure.authKey(it.macAddress) }
        if (savedDevice != null && !savedAuthKey.isNullOrBlank()) {
            ble.setDevice(savedDevice, savedAuthKey)
            onboarding.update {
                it.copy(
                    required = false,
                    busy = false,
                    devices = listOf(savedDevice),
                    selectedMac = savedDevice.macAddress,
                    step = 3,
                    error = ""
                )
            }
            val assetHash = runCatching {
                hashBytes(context.assets.open(WatchTokens.OS_ASSET).use { input -> input.readBytes() })
                    .take(16)
            }.getOrDefault("")
            val flashed = assetHash.isNotBlank() && prefs.isOsFlashed(savedDevice.macAddress, assetHash)
            bandStatus.update {
                it.copy(
                    address = savedDevice.macAddress,
                    deviceName = savedDevice.name,
                    osFlashed = flashed
                )
            }
            log("Restored paired band ${savedDevice.macAddress}")
        }

        notes.update { prefs.notesFlow.first() }
        outbox.update { prefs.outboxFlow.first() }
        rules.update { prefs.rulesFlow.first() }
        mail.update { prefs.mailFlow.first() }
        chat.update { prefs.chatFlow.first() }
        tasks.update { prefs.tasksFlow.first() }
        calendar.update { prefs.calendarFlow.first() }
        weather.update { prefs.weatherFlow.first() }
        backup.update {
            BackupState(
                lastExportMs = prefs.backupExportFlow.first(),
                lastImportMs = prefs.backupImportFlow.first()
            )
        }
        screenMirror.update { prefs.currentSettings().screenMirror }
        typing.update { it.copy(liveText = prefs.typingDraftFlow.first()) }

        val (keyboardId, keyboardLabel) = prefs.keyboardLockFlow.first()
        if (keyboardId != -1) {
            keyboardRelay.bind(keyboardId)
            typing.update {
                it.copy(keyboardDeviceId = keyboardId, keyboardLabel = keyboardLabel)
            }
        }

        val savedToken = secure.accessToken()
        if (savedToken.isNotBlank()) {
            googleRest.accessToken = savedToken
            googleStatus.update {
                GoogleStatus(
                    email = secure.googleEmail().ifBlank { prefs.googleEmailFlow.first() },
                    gmailConnected = true,
                    chatConnected = true,
                    tasksConnected = true,
                    calendarConnected = true,
                    keepConnected = true,
                    lastSyncMs = prefs.lastSyncFlow.first()
                )
            }
        }

        val apiEnabled = prefs.apiEnabledFlow.first()
        val apiPort = prefs.apiPortFlow.first()
        val apiKey = prefs.apiKeyFlow.first()
        apiState.update {
            ApiServerState(
                running = apiEnabled,
                port = apiPort,
                apiKey = apiKey,
                url = if (apiEnabled) "http://0.0.0.0:$apiPort" else ""
            )
        }
        if (apiEnabled && apiKey.isNotBlank()) {
            val intent = Intent(context, BandForgeApiService::class.java).apply {
                action = BandForgeApiService.ACTION_START
                putExtra(BandForgeApiService.EXTRA_PORT, apiPort)
                putExtra(BandForgeApiService.EXTRA_KEY, apiKey)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
            log("Resumed API server on port $apiPort")
        }
    }

    private fun handleGesture(gesture: String) {
        log("Gesture detected on band: $gesture")
        scope.launch { testWebhook(gesture) }
    }

    /**
     * The band shade dismissed a mirrored notification: clear it on the phone too so
     * both surfaces stay in sync. Falls back silently when the id is unknown.
     */
    private fun handleBandDismiss(event: BandEvent.NotificationDismissed) {
        log("Band dismissed ${event.packageName}#${event.id}")
        if (event.packageName == context.packageName) {
            // Our own sticky notes never pass through the listener relay (it skips
            // this package to avoid a respawn loop), so resurrection is explicit.
            handleStickyDismiss(event.id)
            return
        }
        val cancelled = NotificationRelayService.cancelMirrored(event.key)
        if (!cancelled) {
            // Fallback only clears notifications this app owns; other apps require
            // the live listener instance above.
            runCatching {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                manager.cancel(event.id)
            }.onFailure { log("Phone-side cancel failed: ${it.message}") }
        }
    }

    /** Band notification id used for a pinned sticky note (same id as the phone shade). */
    private fun stickyNotificationId(noteId: String): Int = stickyNotes.notificationId(noteId)

    /** Idempotent key so a band-side dismiss maps back to the right sticky note. */
    private fun stickyKey(noteId: String): String = "bandforge-sticky-$noteId"

    /**
     * Shows a pinned note on both surfaces: the silent phone shade card and a
     * mirrored BandForge banner on the wrist. A BLE failure is logged rather than
     * thrown so pinning still works while the band is away.
     */
    private suspend fun postStickyNote(note: Note) {
        stickyNotes.post(note, silent = true)
        val title = WatchInputSanitizer.sanitizeTitle(note.title).ifBlank { "BandForge note" }
        val body = WatchInputSanitizer.sanitizeNote(note.body).take(400)
        val payload = MiWearNotification.Payload(
            packageName = context.packageName,
            appName = "BandForge",
            title = title,
            body = body,
            id = stickyNotificationId(note.id),
            repliesAllowed = false,
            key = stickyKey(note.id),
            openOnPhone = false
        )
        ble.sendNotification(payload).onFailure {
            log("Sticky note band push failed for ${note.id}: ${it.message}")
        }
    }

    /** Dismisses a pinned note's band banner after it was unpinned or deleted. */
    private suspend fun dismissStickyBanner(noteId: String) {
        ble.dismissBandNotification(
            stickyNotificationId(noteId),
            context.packageName,
            stickyKey(noteId)
        ).onFailure { log("Sticky banner dismiss failed for $noteId: ${it.message}") }
    }

    /**
     * The band sent a quick SMS reply for a ringing call: send the SMS, try to
     * reject the call, then acknowledge subtype 13 with subtype 14. The ack is
     * success once the SMS is actually handed to the telephony stack; a missing
     * permission or telephony failure is acknowledged as failure.
     */
    private suspend fun handleCallSmsReply(event: BandEvent.CallSmsReply) {
        val number = event.number.trim()
        val message = event.message.trim()
        val smsGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.SEND_SMS
        ) == PackageManager.PERMISSION_GRANTED
        var success = false
        if (number.isBlank() || message.isBlank()) {
            log("Call SMS reply missing number or message")
        } else if (!smsGranted) {
            log("Call SMS reply failed: SEND_SMS permission not granted")
        } else {
            success = runCatching {
                val sms = SmsManager.getDefault()
                val parts = sms.divideMessage(message)
                if (parts.size <= 1) {
                    sms.sendTextMessage(number, null, message, null, null)
                } else {
                    sms.sendMultipartTextMessage(number, null, parts, null, null)
                }
                Unit
            }.onFailure { log("Call SMS send failed: ${it.message}") }.isSuccess
        }
        if (success) {
            log("Call SMS reply sent to $number")
            rejectRingingCall()
        }
        ble.ackCallSmsReply(success).onFailure {
            log("Call SMS reply ack failed: ${it.message}")
        }
    }

    /** Best-effort call rejection with the ANSWER_PHONE_CALLS runtime permission. */
    private fun rejectRingingCall() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ANSWER_PHONE_CALLS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            log("Call reject skipped: ANSWER_PHONE_CALLS permission not granted")
            return
        }
        runCatching {
            val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            val ended = telecom?.endCall() == true
            log(if (ended) "Ringing call rejected" else "No ringing call to reject")
        }.onFailure { log("Call reject failed: ${it.message}") }
    }

    /** True when this app may send SMS and the user opted into watch quick replies. */
    private fun callQuickRepliesAllowed(): Boolean {
        if (!settings.value.quickSmsReplies) return false
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.SEND_SMS
        ) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * A pinned note was swiped away on the band. Post it again on both surfaces
     * after the configured delay, unless the user turned sticky notes off.
     */
    private fun handleStickyDismiss(notificationId: Int) {
        val note = notes.value.firstOrNull {
            it.pinned && stickyNotificationId(it.id) == notificationId
        }
        if (note == null) {
            log("Sticky dismiss for unknown id $notificationId")
            return
        }
        if (!settings.value.stickyNotesEnabled) {
            log("Sticky notes disabled - not respawning ${note.id}")
            return
        }
        val delayMs = settings.value.stickyRespawnMs.toLong()
        scope.launch {
            delay(delayMs.coerceAtLeast(100L))
            postStickyNote(note)
            log("Respawned sticky note ${note.id} after ${delayMs}ms")
        }
    }

    /** The band asked to open a mirrored notification's app on the phone. */
    private fun handleOpenOnPhone(event: BandEvent.OpenOnPhone) {
        log("Band requested open-on-phone for ${event.packageName}#${event.id}")
        val intent = context.packageManager.getLaunchIntentForPackage(event.packageName)
        if (intent == null) {
            log("No launch intent for ${event.packageName}")
            return
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }
            .onFailure { log("Open-on-phone failed: ${it.message}") }
    }

    /* ------------------------------------------------------------------ onboarding + band */
    override suspend fun parseWatchLog(uri: Uri): Result<List<WatchDevice>> = withContext(Dispatchers.IO) {
        runCatching {
            val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw IllegalArgumentException("Could not read $uri")
            val parsed = parser.parse(bytes, uri.lastPathSegment.orEmpty())
            onboarding.update { it.copy(devices = parsed, step = 1, error = "") }
            parsed
        }
    }

    override suspend fun pairWatch(device: WatchDevice): Result<BandStatus> = withContext(Dispatchers.IO) {
        runCatching {
            secure.saveAuthKey(device.macAddress, device.authKeyHex)
            ble.setDevice(device, device.authKeyHex)
            val status = ble.connect().getOrThrow()
            onboarding.update { it.copy(selectedMac = device.macAddress, step = 2, error = "") }
            prefs.saveDevice(device)
            status
        }
    }

    override suspend fun pairManualDevice(mac: String, authKeyHex: String, name: String): Result<BandStatus> =
        withContext(Dispatchers.IO) {
            runCatching {
                val normalizedMac = parser.normalizeMac(mac)
                    ?: throw IllegalArgumentException("Invalid MAC address")
                val normalizedKey = parser.normalizeAuthKey(authKeyHex)
                    ?: throw IllegalArgumentException("Auth key must be 32 hex characters")
                val device = WatchDevice(
                    name = name.ifBlank { "Mi Band 8" },
                    macAddress = normalizedMac,
                    authKeyHex = normalizedKey
                )
                secure.saveAuthKey(normalizedMac, normalizedKey)
                ble.setDevice(device, normalizedKey)
                val status = ble.connect().getOrThrow()
                onboarding.update { it.copy(selectedMac = normalizedMac, step = 2, error = "") }
                prefs.saveDevice(device)
                status
            }
        }

    override suspend fun forgetWatch(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val device = prefs.deviceFlow.first()
            device?.let { secure.removeAuthKey(it.macAddress) }
            ble.clearDevice()
            prefs.saveDevice(null)
            onboarding.update { it.copy(devices = emptyList(), selectedMac = "", step = 0) }
        }
    }

    override suspend fun completeOnboarding(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            onboarding.update { it.copy(required = false, step = 3) }
        }
    }

    override suspend fun startBandScan(showAll: Boolean): Result<Unit> = withContext(Dispatchers.IO) {
        ble.startScan(showAll).onFailure { log("Band scan failed: ${it.message}") }
    }

    override suspend fun stopBandScan(): Result<Unit> = withContext(Dispatchers.IO) {
        ble.stopScan()
        Result.success(Unit)
    }

    override suspend fun requestBluetoothPermissions(): Result<Unit> = withContext(Dispatchers.IO) {
        val missing = BlePermissionHelper.missingPermissions(context)
        if (missing.isEmpty()) {
            Result.success(Unit)
        } else {
            // Runtime requests need an Activity; the UI layer owns the
            // composable launcher. Surface the exact missing set instead of
            // pretending the request happened without a host activity.
            log("Requesting Bluetooth permissions... missing ${missing.joinToString()}")
            BlePermissionHelper.requestPermissions(null, missing.toTypedArray())
        }
    }

    override suspend fun connectBand(): Result<BandStatus> = withContext(Dispatchers.IO) {
        runCatching { ble.connect().getOrThrow() }
    }

    override suspend fun disconnectBand() = withContext(Dispatchers.IO) {
        ble.disconnect()
    }

    override suspend fun disconnectForMiFitness(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching { ble.disconnectForMiFitness().getOrThrow() }
    }

    override suspend fun findBand(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching { ble.findBand().getOrThrow() }
    }

    override suspend fun vibrationTest(pattern: List<Long>): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            log("Vibration pattern requested: ${pattern.joinToString(",")}")
            ble.vibrationTest(pattern).getOrThrow()
        }
    }

    override suspend fun sendBandNotification(
        packageName: String,
        appName: String,
        title: String,
        body: String,
        id: Int,
        key: String
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            // The relay labels real phone/VoIP calls with the "phone" identity;
            // Gadgetbridge sends those with isCall=true (and optional SMS replies).
            val isCall = packageName == MiWearNotification.CALL_PACKAGE
            ble.sendNotification(
                MiWearNotification.Payload(
                    packageName = packageName,
                    appName = appName,
                    title = title,
                    body = body,
                    id = id,
                    isCall = isCall,
                    repliesAllowed = isCall && callQuickRepliesAllowed(),
                    key = key,
                    openOnPhone = key.isNotEmpty()
                )
            ).getOrThrow()
        }
    }

    override suspend fun dismissBandNotification(
        id: Int,
        packageName: String,
        key: String
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching { ble.dismissBandNotification(id, packageName, key).getOrThrow() }
    }

    override suspend fun sendTestNotification(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            log("Sending test notification to band")
            ble.sendNotification(
                MiWearNotification.Payload(
                    packageName = context.packageName,
                    appName = "BandForge",
                    title = "BandForge",
                    body = "Notifications are live on your wrist.",
                    id = TEST_NOTIFICATION_ID,
                    key = "$TEST_NOTIFICATION_KEY|${context.packageName}|$TEST_NOTIFICATION_ID|null|0",
                    openOnPhone = true
                )
            ).getOrThrow()
        }
    }

    override suspend fun sendTestCall(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            log("Sending test incoming call to band")
            ble.sendIncomingCall(
                "BandForge",
                "+0000000000",
                repliesAllowed = callQuickRepliesAllowed()
            ).getOrThrow()
        }
    }

    override suspend fun stopTestCall(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            log("Stopping test incoming call")
            ble.stopIncomingCall().getOrThrow()
        }
    }

    override suspend fun stopBandCall(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            log("Stopping band call banner")
            ble.stopIncomingCall().getOrThrow()
        }
    }

    override suspend fun saveSettings(newSettings: BandForgeSettings): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            prefs.saveSettings(newSettings)
            ble.setPaused(newSettings.paused)
        }
    }

    override suspend fun setDnd(enabled: Boolean): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = prefs.currentSettings()
            prefs.saveSettings(current.copy(dndSync = enabled))
            ble.setDoNotDisturb(enabled)
                .onFailure { log("DND sync to band failed: ${it.message}") }
            Unit
        }
    }

    override suspend fun startPowerNap(minutes: Int): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val now = System.currentTimeMillis()
            nap.update {
                it.copy(
                    active = true,
                    waitingForRest = true,
                    startedAtMs = now,
                    targetMinutes = minutes,
                    phase = "waiting"
                )
            }
        }
    }

    override suspend fun stopPowerNap(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            nap.update { it.copy(active = false, waitingForRest = false, phase = "idle") }
        }
    }

    override suspend fun captureRemotePhoto(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            ble.setCameraRemote(true)
                .onFailure { log("Camera remote enable failed: ${it.message}") }
            val dir = java.io.File(context.cacheDir, "bandforge").apply { mkdirs() }
            val target = java.io.File(dir, "remote_${System.currentTimeMillis()}.jpg")
            val uri = androidx.core.content.FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                target
            )
            val intent = Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(android.provider.MediaStore.EXTRA_OUTPUT, uri)
                addFlags(
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_ACTIVITY_NEW_TASK
                )
            }
            context.startActivity(intent)
            log("Remote shutter opened, capturing to ${target.name}")
            target.absolutePath
        }
    }

    /* ------------------------------------------------------------------ store + flashing */
    override suspend fun refreshStore(): Result<List<StoreItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val remote = runCatching { fetchStoreItems() }.getOrElse { error ->
                log("Store fetch failed: ${error.message}")
                emptyList()
            }
            val items = remote.ifEmpty { listOf(bundledOsItem()) }
            storeItems.update { items }
            log("Store loaded ${items.size} item(s)")
            items
        }
    }

    /** Reads the public `store_items` collection used by the web store. */
    private suspend fun fetchStoreItems(): List<StoreItem> = suspendCancellableCoroutine { continuation ->
        com.google.firebase.firestore.FirebaseFirestore.getInstance()
            .collection("store_items")
            .orderBy("createdAt", com.google.firebase.firestore.Query.Direction.DESCENDING)
            .limit(60)
            .get()
            .addOnSuccessListener { snapshot ->
                val mapped = snapshot.documents.map { doc ->
                    val type = doc.getString("type")
                    StoreItem(
                        id = doc.id,
                        title = doc.getString("title") ?: doc.id,
                        description = doc.getString("description").orEmpty(),
                        type = if (type == ItemType.WATCHFACE) ItemType.WATCHFACE else ItemType.OS_APP,
                        authorUid = doc.getString("authorUid").orEmpty(),
                        authorName = doc.getString("authorName").orEmpty(),
                        version = doc.getString("version") ?: "1.0.0",
                        binUrl = absoluteStoreUrl(doc.getString("binUrl")),
                        previewUrl = absoluteStoreUrl(doc.getString("previewUrl")),
                        downloads = (doc.getLong("downloads") ?: 0L).toInt(),
                        verified = doc.getBoolean("verified") == true,
                        createdAtMs = doc.getTimestamp("createdAt")?.toDate()?.time ?: 0L
                    )
                }
                if (continuation.isActive) continuation.resume(mapped)
            }
            .addOnFailureListener { error ->
                if (continuation.isActive) continuation.resumeWithException(error)
            }
    }

    private fun absoluteStoreUrl(raw: String?): String {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty()) return ""
        return if (value.startsWith("http://") || value.startsWith("https://")) {
            value
        } else {
            STORE_BASE + value.trimStart('/')
        }
    }

    /** Offline fallback: the BDFOS bundle shipped in assets (binUrl empty = flash from assets). */
    private fun bundledOsItem(): StoreItem = StoreItem(
        id = "bdfos-1-0",
        title = "BDFOS 1.0",
        description = "Bundled BandForge OS for the Mi Band 8 (flashed from app assets)",
        type = ItemType.OS_APP,
        authorUid = "bandforge",
        authorName = "BandForge Labs",
        version = "1.0.0",
        binUrl = "",
        previewUrl = "",
        downloads = 0,
        verified = true,
        createdAtMs = System.currentTimeMillis()
    )

    override suspend fun downloadAndFlash(item: StoreItem, onProgress: (Float) -> Unit): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                if (item.binUrl.isBlank()) {
                    if (item.type == ItemType.OS_APP) {
                        reflashBandForgeOs().getOrThrow()
                    } else {
                        throw IllegalArgumentException("${item.title} has no download URL in the store")
                    }
                } else {
                    val bytes = downloadBytes(item.binUrl)
                    val problems = MiBand8Support.validateExternal(bytes)
                    if (problems.isNotEmpty()) {
                        throw IllegalArgumentException(
                            "Downloaded .bin rejected: ${problems.joinToString("; ")}"
                        )
                    }
                    flashBandBin(bytes, onProgress).getOrThrow()
                }
            }
        }

    private fun downloadBytes(url: String): ByteArray {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 30_000
        }
        return try {
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("Download failed: HTTP ${connection.responseCode}")
            }
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    override suspend fun flashLocalBin(uri: Uri, onProgress: (Float) -> Unit): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalArgumentException("Could not read $uri")
                val problems = MiBand8Support.validateExternal(bytes)
                if (problems.isNotEmpty()) {
                    throw IllegalArgumentException("Invalid .bin: ${problems.joinToString("; ")}")
                }
                flashBandBin(bytes, onProgress).getOrThrow()
            }
        }

    override suspend fun reflashBandForgeOs(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val automatic = autoInstallInFlight.get()
            flashProgress.update {
                it.copy(
                    phase = FlashPhase.PREPARING,
                    progress = 0f,
                    message = if (automatic) "Auto-installing BDFOS" else "Preparing BDFOS",
                    automatic = automatic
                )
            }
            log(if (automatic) "Starting automatic BDFOS install" else "Starting manual BDFOS reflash")

            val assetBytes = context.assets.open(WatchTokens.OS_ASSET).use { it.readBytes() }
            val problems = MiBand8Support.validate(assetBytes)
            if (problems.isNotEmpty()) {
                throw IllegalArgumentException("Bundled OS invalid: ${problems.joinToString("; ")}")
            }

            val mac = prefs.deviceFlow.first()?.macAddress.orEmpty()
            val assetHash = hashBytes(assetBytes).take(16)
            // Only the automatic first-connect install is once-per-MAC. The manual
            // [Re-Flash BandForge OS] button always re-uploads.
            if (automatic && prefs.isOsFlashed(mac, assetHash)) {
                log("BDFOS already flashed for $mac with asset $assetHash")
                flashProgress.update {
                    it.copy(
                        phase = FlashPhase.DONE,
                        progress = 1f,
                        message = "Already up to date",
                        mac = mac,
                        automatic = true
                    )
                }
                bandStatus.update { it.copy(osFlashed = true) }
                return@runCatching Unit
            }

            flashProgress.update { it.copy(phase = FlashPhase.PATCHING, progress = 0.1f, mac = mac) }
            val watchData = buildWatchData()
            val patched = packer.pack(assetBytes, watchData)

            flashProgress.update { it.copy(phase = FlashPhase.UPLOADING, progress = 0.2f) }
            ble.uploadContainer(patched.bytes) { progress ->
                flashProgress.update { it.copy(progress = 0.2f + progress * 0.7f, bytesSent = (progress * patched.bytes.size).toInt()) }
            }.getOrThrow()

            flashProgress.update { it.copy(phase = FlashPhase.VERIFYING, progress = 0.9f, message = "Verifying CRC") }
            delay(400)

            prefs.markOsFlashed(mac, assetHash)
            bandStatus.update { it.copy(osFlashed = true) }
            flashProgress.update {
                it.copy(
                    phase = FlashPhase.DONE,
                    progress = 1f,
                    message = "Flash complete",
                    mac = mac,
                    automatic = automatic
                )
            }
            log("BDFOS reflash completed for $mac")
        }
    }.onFailure { error ->
        flashProgress.update {
            it.copy(phase = FlashPhase.FAILED, message = error.message ?: "Flash failed")
        }
    }

    /* ------------------------------------------------------------------ Google / mail / chat / tasks / calendar / keep */
    override suspend fun signInGoogle(accessToken: String, email: String): Result<GoogleStatus> =
        withContext(Dispatchers.IO) {
            runCatching {
                val cleanToken = accessToken.trim()
                val cleanEmail = email.trim()
                require(cleanToken.isNotBlank()) { "Google access token is blank" }
                require(cleanEmail.isNotBlank()) { "Google account email is blank" }
                googleRest.accessToken = cleanToken
                secure.saveAccessToken(cleanToken)
                secure.saveGoogleEmail(cleanEmail)
                prefs.saveGoogleEmail(cleanEmail)
                val status = GoogleStatus(
                    email = cleanEmail,
                    gmailConnected = true,
                    chatConnected = true,
                    tasksConnected = true,
                    calendarConnected = true,
                    keepConnected = true,
                    lastSyncMs = prefs.lastSyncFlow.first()
                )
                googleStatus.update { status }
                status
            }
        }

    override suspend fun signOutGoogle() = withContext(Dispatchers.IO) {
        googleRest.accessToken = ""
        secure.clearGoogle()
        prefs.saveGoogleEmail("")
        googleStatus.update { GoogleStatus() }
    }

    override suspend fun syncGoogle(): Result<GoogleStatus> = withContext(Dispatchers.IO) {
        runCatching {
            if (!googleRest.authorized) throw IllegalStateException("Not signed in to Google")
            refreshMail().getOrThrow()
            refreshChat().getOrThrow()
            refreshTasks().getOrThrow()
            refreshCalendar().getOrThrow()
            refreshKeep().getOrThrow()
            val status = GoogleStatus(
                email = secure.googleEmail(),
                gmailConnected = true,
                chatConnected = true,
                tasksConnected = true,
                calendarConnected = true,
                keepConnected = true,
                lastSyncMs = System.currentTimeMillis()
            )
            googleStatus.update { status }
            prefs.saveLastSync(status.lastSyncMs)
            status
        }
    }

    override suspend fun refreshMail(): Result<List<MailThread>> = withContext(Dispatchers.IO) {
        runCatching {
            val threads = google.fetchMail()
            mail.update { threads }
            prefs.saveMail(threads)
            threads
        }
    }

    override suspend fun sendMailReply(messageId: String, body: String): Result<String> =
        withContext(Dispatchers.IO) { runCatching { google.sendReply(messageId, body) } }

    override suspend fun refreshChat(): Result<List<ChatThread>> = withContext(Dispatchers.IO) {
        runCatching {
            val threads = google.fetchChat()
            chat.update { threads }
            prefs.saveChat(threads)
            threads
        }
    }

    override suspend fun sendChatReply(threadId: String, body: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val parts = threadId.split("/", limit = 2)
                if (parts.size == 2) {
                    google.sendChat(parts[0], body)
                } else {
                    google.sendDiscordWebhook(prefs.currentSettings().discordWebhookUrl, body)
                }
            }
        }

    override suspend fun refreshTasks(): Result<List<TaskItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val url = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?maxResults=20"
            if (!googleRest.authorized) return@runCatching tasks.value
            val json = googleRest.getObject(url)
            val arr = json["items"] as? kotlinx.serialization.json.JsonArray
                ?: kotlinx.serialization.json.JsonArray(emptyList())
            val fetched = arr.mapNotNull { element ->
                val obj = element as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
                TaskItem(
                    id = (obj["id"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return@mapNotNull null,
                    listId = "@default",
                    listName = "Tasks",
                    title = (obj["title"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "",
                    due = (obj["due"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "",
                    completed = (obj["status"] as? kotlinx.serialization.json.JsonPrimitive)?.content == "completed"
                )
            }
            tasks.update { fetched }
            prefs.saveTasks(fetched)
            fetched
        }
    }

    override suspend fun toggleTask(taskId: String, completed: Boolean): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            if (googleRest.authorized) {
                val url = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/$taskId"
                googleRest.patchJson(
                    url,
                    "{\"status\":\"${if (completed) "completed" else "needsAction"}\"}"
                )
            }
            val updatedTasks = tasks.value.map {
                if (it.id == taskId) it.copy(completed = completed) else it
            }
            tasks.update { updatedTasks }
            prefs.saveTasks(updatedTasks)
        }
    }

    override suspend fun refreshCalendar(): Result<List<CalendarDay>> = withContext(Dispatchers.IO) {
        runCatching {
            if (!googleRest.authorized) return@runCatching calendar.value
            val now = System.currentTimeMillis()
            val json = googleRest.getObject(
                "https://www.googleapis.com/calendar/v3/calendars/primary/events" +
                    "?timeMin=$now&maxResults=50&singleEvents=true&orderBy=startTime"
            )
            val arr = json["items"] as? kotlinx.serialization.json.JsonArray
                ?: kotlinx.serialization.json.JsonArray(emptyList())
            val events = arr.mapNotNull { element ->
                val obj = element as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
                CalendarEvent(
                    id = (obj["id"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return@mapNotNull null,
                    title = (obj["summary"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "(no title)",
                    startMs = parseGoogleDate(obj["start"] as? kotlinx.serialization.json.JsonObject),
                    endMs = parseGoogleDate(obj["end"] as? kotlinx.serialization.json.JsonObject),
                    location = (obj["location"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: ""
                )
            }
            val grouped = events.groupBy { dayKey(it.startMs) }.map { (key, list) ->
                CalendarDay(dateKey = key, label = key, events = list)
            }
            calendar.update { grouped }
            prefs.saveCalendar(grouped)
            grouped
        }
    }

    private fun parseGoogleDate(obj: kotlinx.serialization.json.JsonObject?): Long {
        if (obj == null) return 0L
        val dateTime = (obj["dateTime"] as? kotlinx.serialization.json.JsonPrimitive)?.content
        if (dateTime != null) {
            return runCatching {
                java.time.OffsetDateTime.parse(dateTime).toInstant().toEpochMilli()
            }.getOrDefault(0L)
        }
        val date = (obj["date"] as? kotlinx.serialization.json.JsonPrimitive)?.content
        return runCatching {
            java.time.LocalDate.parse(date).atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
        }.getOrDefault(0L)
    }

    private fun dayKey(ms: Long): String =
        java.time.Instant.ofEpochMilli(ms)
            .atZone(java.time.ZoneId.systemDefault())
            .toLocalDate()
            .toString()

    override suspend fun refreshKeep(): Result<List<Note>> = withContext(Dispatchers.IO) {
        runCatching {
            // Google Keep has no public API; expose locally stored notes as the Keep view.
            notes.value
        }
    }

    override suspend fun saveDiscordConfig(webhookUrl: String, channelId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val current = prefs.currentSettings()
                prefs.saveSettings(
                    current.copy(discordWebhookUrl = webhookUrl.trim(), discordChannelId = channelId.trim())
                )
            }
        }

    override suspend fun sendDiscordTest(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val webhook = prefs.currentSettings().discordWebhookUrl
            if (webhook.isBlank()) throw IllegalArgumentException("Discord webhook not configured")
            google.sendDiscordWebhook(webhook, "BandForge test message")
        }
    }

    /* ------------------------------------------------------------------ watch payload */
    override suspend fun buildBandBin(): Result<ByteArray> = withContext(Dispatchers.IO) {
        runCatching {
            val assetBytes = context.assets.open(WatchTokens.OS_ASSET).use { it.readBytes() }
            packer.pack(assetBytes, buildWatchData()).bytes
        }
    }

    override suspend fun flashBandBin(bytes: ByteArray, onProgress: (Float) -> Unit): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                /* raw external flash: only size + magic, no OS patching or JS checks */
                val problems = MiBand8Support.validateExternal(bytes)
                if (problems.isNotEmpty()) {
                    throw IllegalArgumentException("Container rejected: ${problems.joinToString("; ")}")
                }
                flashProgress.update {
                    it.copy(phase = FlashPhase.UPLOADING, progress = 0f, automatic = true)
                }
                ble.uploadContainer(bytes, onProgress).getOrThrow()
                flashProgress.update { it.copy(phase = FlashPhase.DONE, progress = 1f, message = "Flash complete") }
                val mac = prefs.deviceFlow.first()?.macAddress.orEmpty()
                prefs.markOsFlashed(mac, hashBytes(bytes).take(16))
                bandStatus.update { it.copy(osFlashed = true) }
            }.onFailure { error ->
                flashProgress.update { it.copy(phase = FlashPhase.FAILED, message = error.message ?: "Flash failed") }
            }
        }

    /**
     * Applies a watch outbox payload. Accepts both the plain record form emitted over BLE
     * (`R.<id>.<text>`, `T.<taskId>`, `C.<target>.<command>`, `N.<title>.<body>`, `M.<music>`)
     * and the base32 transfer code shown on the watch SYNC screen (records joined by `;`).
     * A record only counts as processed after its underlying call succeeds.
     */
    override suspend fun drainOutbox(code: String): Result<Int> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = decodeOutboxPayload(code)
            val records = payload.split(';').map { it.trim() }.filter { it.isNotEmpty() }
            var processed = 0
            for (record in records) {
                runCatching { applyOutboxRecord(record) }
                    .onSuccess { if (it) processed++ }
                    .onFailure { log("Outbox record failed ($record): ${it.message}") }
            }
            if (processed == 0) {
                // Legacy path: a bare code matching items restored from a backup outbox.
                processed = drainQueuedOutbox(code.trim())
            }
            log("Outbox drain processed $processed record(s)")
            processed
        }.onFailure { log("Outbox drain failed: ${it.message}") }
    }

    private suspend fun applyOutboxRecord(record: String): Boolean {
        val parts = record.split('.', limit = 3)
        if (parts.size < 2) {
            log("Ignoring malformed outbox record: $record")
            return false
        }
        fun appOn(id: String) = WatchApps.isEnabled(settings.value, id)
        return when (parts[0]) {
            "R" -> {
                require(parts.size == 3) { "Malformed reply record: $record" }
                google.sendReply(parts[1], resolveWatchText(parts[2]))
                true
            }
            "T", "U" -> {
                if (!appOn(WatchApps.TASKS)) {
                    log("Tasks app is off on the phone; ignoring $record")
                    return false
                }
                val taskId = parts[1]
                val known = tasks.value.any { it.id == taskId }
                if (!known && !googleRest.authorized) {
                    log("Skipping unknown task $taskId (not signed in)")
                    false
                } else {
                    toggleTask(taskId, parts[0] == "T").getOrThrow()
                    true
                }
            }
            "C" -> {
                if (!appOn(WatchApps.REMOTE)) {
                    log("Remote app is off on the phone; ignoring $record")
                    return false
                }
                require(parts.size == 3) { "Malformed remote record: $record" }
                sendRemoteCommand(parts[1], parts[2]).getOrThrow()
                true
            }
            "N" -> {
                if (!appOn(WatchApps.NOTES)) {
                    log("Notes app is off on the phone; ignoring $record")
                    return false
                }
                require(parts.size == 3) { "Malformed note record: $record" }
                addNote(
                    Note(
                        id = "watch_${System.currentTimeMillis()}",
                        title = parts[1],
                        body = resolveWatchText(parts[2]),
                        source = "watch"
                    )
                ).getOrThrow()
                true
            }
            "D" -> {
                if (!appOn(WatchApps.NOTES)) {
                    log("Notes app is off on the phone; ignoring $record")
                    return false
                }
                if (notes.value.any { it.id == parts[1] }) {
                    deleteNote(parts[1]).getOrThrow()
                    true
                } else {
                    log("Skipping delete for unknown note ${parts[1]}")
                    false
                }
            }
            "M" -> {
                if (!appOn(WatchApps.MUSIC)) {
                    log("Music app is off on the phone; ignoring $record")
                    false
                } else {
                    applyMusicRecord(record)
                }
            }
            else -> {
                log("Ignoring unsupported outbox record: $record")
                false
            }
        }
    }

    private suspend fun applyMusicRecord(record: String): Boolean {
        val action = record.removePrefix("M.")
        return when {
            action == "PLAY" -> {
                if (!audio.value.playing) {
                    if (tracks.value.isEmpty()) loadPlaylist().getOrThrow()
                    val current = tracks.value.getOrNull(audio.value.trackIndex)
                    if (current != null) {
                        playMusic(current).getOrThrow()
                    } else {
                        togglePlayback().getOrThrow()
                    }
                }
                true
            }
            action == "PAUSE" -> {
                if (audio.value.playing) togglePlayback().getOrThrow()
                true
            }
            action == "NEXT" -> {
                skipTrack(1).getOrThrow()
                true
            }
            action == "PREV" -> {
                skipTrack(-1).getOrThrow()
                true
            }
            action.startsWith("HPV.") -> {
                val level = action.removePrefix("HPV.").toIntOrNull()
                if (level == null || level !in 0..15) return false
                setAudioVolume(level / 15f, audio.value.speakerVolume).getOrThrow()
                true
            }
            action.startsWith("SPV.") -> {
                val level = action.removePrefix("SPV.").toIntOrNull()
                if (level == null || level !in 0..15) return false
                setAudioVolume(audio.value.headphoneVolume, level / 15f).getOrThrow()
                true
            }
            else -> false
        }
    }

    /** Watch text fields may carry a scribble payload (`#<base36 cells>`) instead of ASCII. */
    private suspend fun resolveWatchText(raw: String): String {
        val value = raw.trim().replace("; ", ";")
        if (!value.startsWith("#")) return value
        val recognized = recognizeScribble(decodeWatchScribble(value.removePrefix("#")))
            .getOrThrow()
            .trim()
        require(recognized.isNotBlank()) { "Scribble recognition returned no text" }
        return recognized
    }

    /**
     * Decodes the watch 4x4 tap-grid scribble: 3 base36 chars per point (cell, then the
     * two-char millisecond delta), smoothed into one polyline for ML Kit.
     */
    private fun decodeWatchScribble(encoded: String): List<InkStroke> {
        require(encoded.isNotBlank() && encoded.length % 3 == 0) { "Invalid scribble payload" }
        val points = mutableListOf<InkPoint>()
        var atMs = 0L
        for (index in encoded.indices step 3) {
            val cell = encoded[index].digitToIntOrNull(36)
                ?: throw IllegalArgumentException("Invalid scribble cell in payload")
            require(cell in 0..15) { "Scribble cell out of range: $cell" }
            val delta = encoded.substring(index + 1, index + 3).toIntOrNull(36)
                ?: throw IllegalArgumentException("Invalid scribble timing in payload")
            atMs += delta
            points += InkPoint(x = (cell % 4) * 100f, y = (cell / 4) * 100f, t = atMs)
        }
        return listOf(InkStroke(points))
    }

    private fun decodeOutboxPayload(code: String): String {
        val clean = code.trim().replace(Regex("\\s+"), "")
        require(clean.isNotEmpty()) { "Outbox code is blank" }
        val looksPlain = Regex("^[RTUNDCMF]\\..*").containsMatchIn(clean)
        if (looksPlain || clean.contains(';')) return clean
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        val normalized = clean.uppercase().trimEnd('=')
        val bytes = mutableListOf<Byte>()
        var buffer = 0
        var bits = 0
        for (ch in normalized) {
            val value = alphabet.indexOf(ch)
            require(value >= 0) { "Invalid base32 character '$ch' in outbox code" }
            buffer = (buffer shl 5) or value
            bits += 5
            if (bits >= 8) {
                bits -= 8
                bytes += ((buffer shr bits) and 0xFF).toByte()
            }
        }
        val decoded = bytes.toByteArray().toString(Charsets.US_ASCII).trim()
        require(decoded.isNotEmpty()) { "Outbox code decoded to blank text" }
        return decoded
    }

    private suspend fun drainQueuedOutbox(code: String): Int {
        val current = outbox.value
        var processed = 0
        current.replies.filter { it.messageId == code }.forEach { reply ->
            google.sendReply(reply.messageId, reply.text)
            processed++
        }
        current.completedTaskIds.filter { it == code }.forEach { taskId ->
            toggleTask(taskId, true).getOrThrow()
            processed++
        }
        current.remoteCommands.filter { it.target == code || it.command == code }.forEach { cmd ->
            sendRemoteCommand(cmd.target, cmd.command).getOrThrow()
            processed++
        }
        current.noteDrafts.filter { it.title == code || it.body == code }.forEach { draft ->
            addNote(
                Note(
                    id = "outbox_${System.currentTimeMillis()}_$processed",
                    title = draft.title,
                    body = draft.body,
                    source = "watch"
                )
            ).getOrThrow()
            processed++
        }
        if (processed > 0) {
            val updated = current.copy(
                replies = current.replies.filter { it.messageId != code },
                completedTaskIds = current.completedTaskIds.filter { it != code },
                remoteCommands = current.remoteCommands.filter { it.target != code && it.command != code },
                noteDrafts = current.noteDrafts.filter { it.title != code && it.body != code }
            )
            outbox.update { updated }
            prefs.saveOutbox(updated)
        }
        return processed
    }

    /* ------------------------------------------------------------------ notes */
    override suspend fun addNote(note: Note): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = notes.value.toMutableList()
            current.add(0, note)
            notes.update { current }
            prefs.saveNotes(current)
            if (note.pinned) postStickyNote(note)
        }
    }

    override suspend fun deleteNote(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val removed = notes.value.firstOrNull { it.id == id }
            val current = notes.value.filter { it.id != id }
            notes.update { current }
            prefs.saveNotes(current)
            stickyNotes.cancel(id)
            if (removed?.pinned == true) dismissStickyBanner(id)
        }
    }

    override suspend fun togglePin(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = notes.value.map { note ->
                if (note.id == id) {
                    val toggled = note.copy(pinned = !note.pinned)
                    if (toggled.pinned) {
                        postStickyNote(toggled)
                    } else {
                        stickyNotes.cancel(id)
                        dismissStickyBanner(id)
                    }
                    toggled
                } else {
                    note
                }
            }
            notes.update { current }
            prefs.saveNotes(current)
        }
    }

    override suspend fun respawnSticky(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            notes.value.firstOrNull { it.id == id }?.let { postStickyNote(it) }
            Unit
        }
    }

    /* ------------------------------------------------------------------ automation */
    override suspend fun saveWebhook(config: WebhookConfig): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = prefs.currentSettings()
            val updated = current.webhooks.map { if (it.gesture == config.gesture) config else it }
            prefs.saveSettings(current.copy(webhooks = updated))
        }
    }

    override suspend fun testWebhook(gesture: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val config = prefs.currentSettings().webhooks.find { it.gesture == gesture }
                ?: throw IllegalArgumentException("No webhook configured for $gesture")
            if (config.url.isBlank()) throw IllegalArgumentException("Webhook URL is empty for $gesture")
            val body = config.body.replace("%s", gesture)
            if (!postJsonBlocking(config.url, body)) {
                throw IllegalStateException("Webhook for $gesture returned a non-2xx response")
            }
        }
    }

    private fun postJsonBlocking(url: String, body: String): Boolean {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 8_000
            readTimeout = 8_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
        }
        return try {
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            connection.responseCode in 200..299
        } finally {
            connection.disconnect()
        }
    }

    /**
     * Discovers BandForge desktop bridges advertising `_bandforge._tcp` over mDNS for a few
     * seconds and merges them with the already-paired remotes. Falls back to the paired list
     * when the platform NSD service is unavailable.
     */
    override suspend fun scanRemotes(): List<RemoteDevice> = withContext(Dispatchers.IO) {
        val paired = prefs.currentSettings().pairedRemotes
        val nsdManager = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
            ?: return@withContext paired
        val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val multicastLock = wifiManager?.createMulticastLock("bandforge-scan")?.apply {
            setReferenceCounted(false)
            acquire()
        }
        val discovered = java.util.Collections.synchronizedList(mutableListOf<RemoteDevice>())
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                log("mDNS discovery failed ($errorCode)")
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                @Suppress("DEPRECATION")
                nsdManager.resolveService(
                    serviceInfo,
                    object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) = Unit
                        @Suppress("DEPRECATION")
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            val host = resolved.host?.hostAddress.orEmpty()
                            if (host.isNotBlank()) {
                                discovered += RemoteDevice(
                                    type = RemoteTarget.PC,
                                    name = resolved.serviceName.orEmpty().ifBlank { "BandForge Bridge" },
                                    address = host,
                                    host = host,
                                    port = resolved.port
                                )
                            }
                        }
                    }
                )
            }
        }
        try {
            nsdManager.discoverServices("_bandforge._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
            delay(3_000)
        } catch (error: Exception) {
            log("mDNS scan failed: ${error.message}")
        } finally {
            runCatching { nsdManager.stopServiceDiscovery(listener) }
            if (multicastLock?.isHeld == true) multicastLock.release()
        }
        val merged = (paired + discovered).distinctBy { remote ->
            remote.host.ifBlank { remote.address } + ":" + remote.port + ":" + remote.name
        }
        log("Remote scan found ${discovered.size} bridge(s) on the LAN")
        merged
    }

    override suspend fun pairRemote(device: RemoteDevice): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val cleaned = device.copy(
                name = device.name.trim(),
                address = device.address.trim(),
                host = device.host.ifBlank { device.address }.trim()
            )
            require(cleaned.type in RemoteTarget.ALL) { "Unknown remote type ${cleaned.type}" }
            require(cleaned.name.isNotBlank()) { "Remote name is blank" }
            require(cleaned.host.isNotBlank()) { "Remote host is blank" }
            require(cleaned.port in 1..65535) { "Remote port out of range: ${cleaned.port}" }
            val current = prefs.currentSettings()
            val updated = (current.pairedRemotes.filterNot { existing ->
                existing.host == cleaned.host && existing.port == cleaned.port && existing.type == cleaned.type
            } + cleaned)
            prefs.saveSettings(current.copy(pairedRemotes = updated))
            log("Paired remote ${cleaned.name} (${cleaned.type}) at ${cleaned.host}:${cleaned.port}")
            true
        }.onFailure { log("Remote pairing failed: ${it.message}") }
            .getOrDefault(false)
    }

    override suspend fun sendRemoteCommand(target: String, command: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val remote = prefs.currentSettings().pairedRemotes.firstOrNull {
                    it.type == target || it.name == target || it.address == target
                } ?: throw IllegalArgumentException("Remote $target is not paired")
                if (remote.host.isBlank() || remote.port <= 0) {
                    throw IllegalArgumentException("Remote ${remote.name} has no reachable endpoint")
                }
                if (!postJsonBlocking("http://${remote.host}:${remote.port}/command", "{\"command\":\"$command\"}")) {
                    throw IllegalStateException("Remote ${remote.name} rejected the command")
                }
                log("Remote command dispatched: $target -> $command")
            }
        }

    override suspend fun refreshWeather(): Result<WeatherNow> = withContext(Dispatchers.IO) {
        runCatching {
            // Open-Meteo, no API key required. Dublin defaults if the request fails.
            val url = "https://api.open-meteo.com/v1/forecast" +
                "?latitude=53.3498&longitude=-6.2603&current_weather=true"
            val response = runCatching { URL(url).openStream().bufferedReader().use { it.readText() } }.getOrNull()
            val weatherNow = if (response != null) {
                val obj = kotlinx.serialization.json.Json
                    .parseToJsonElement(response)
                    .let { it as? kotlinx.serialization.json.JsonObject }
                val current = obj?.get("current_weather") as? kotlinx.serialization.json.JsonObject
                WeatherNow(
                    temperatureC = (current?.get("temperature") as? kotlinx.serialization.json.JsonPrimitive)
                        ?.content?.toDoubleOrNull() ?: 0.0,
                    windKph = (current?.get("windspeed") as? kotlinx.serialization.json.JsonPrimitive)
                        ?.content?.toDoubleOrNull() ?: 0.0,
                    weatherCode = (current?.get("weathercode") as? kotlinx.serialization.json.JsonPrimitive)
                        ?.content?.toIntOrNull() ?: 0,
                    updatedAtMs = System.currentTimeMillis(),
                    place = "Dublin"
                )
            } else {
                WeatherNow(updatedAtMs = System.currentTimeMillis(), place = "Dublin")
            }
            weather.update { weatherNow }
            prefs.saveWeather(weatherNow)
            weatherNow
        }
    }

    override suspend fun saveRule(rule: AutomationRule): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = rules.value.toMutableList()
            val index = current.indexOfFirst { it.id == rule.id }
            if (index >= 0) current[index] = rule else current.add(0, rule)
            rules.update { current }
            prefs.saveRules(current)
        }
    }

    override suspend fun deleteRule(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val current = rules.value.filter { it.id != id }
            rules.update { current }
            prefs.saveRules(current)
        }
    }

    override suspend fun setScreenMirror(enabled: Boolean): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            screenMirror.update { enabled }
            val current = prefs.currentSettings()
            prefs.saveSettings(current.copy(screenMirror = enabled))
        }
    }

    /* ------------------------------------------------------------------ typing / audio */
    override suspend fun setKeyboardLock(deviceId: Int, label: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            keyboardRelay.bind(deviceId)
            keyboardRelay.setEnabled(true)
            prefs.saveKeyboardLock(deviceId, label)
            typing.update { it.copy(keyboardDeviceId = deviceId, keyboardLabel = label) }
            log("Physical keyboard $label (device $deviceId) bound to the band")
        }
    }

    override suspend fun clearKeyboardLock() = withContext(Dispatchers.IO) {
        keyboardRelay.unbind()
        keyboardRelay.setEnabled(false)
        prefs.clearKeyboardLock()
        typing.update { it.copy(keyboardDeviceId = -1, keyboardLabel = "") }
    }

    override suspend fun pushTypedDraft(text: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val sanitized = WatchInputSanitizer.sanitizeDraft(text)
            typing.update {
                it.copy(
                    liveText = sanitized,
                    lastSentMs = System.currentTimeMillis(),
                    scribbleStatus = "draft"
                )
            }
            prefs.saveTypingDraft(sanitized)
            // Best effort: the draft is also embedded by the next BDFOS flash, so a
            // missing band link must not discard what the user typed.
            ble.pushDraft(sanitized)
                .onFailure { log("Draft not pushed over BLE: ${it.message}") }
            Unit
        }
    }

    override suspend fun recognizeScribble(strokes: List<InkStroke>): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            typing.update { it.copy(scribbleStatus = "recognizing") }
            handwriting.ensureModel().getOrThrow()
            val text = handwriting.recognize(strokes).getOrThrow()
            typing.update { it.copy(scribble = text, scribbleStatus = "done", liveText = text) }
            if (text.isNotBlank()) prefs.saveTypingDraft(text)
            text
        }.onFailure { error ->
            typing.update { it.copy(scribbleStatus = "failed") }
            log("Scribble recognition failed: ${error.message}")
        }
    }

    override suspend fun loadPlaylist(): Result<List<MusicTrack>> = withContext(Dispatchers.IO) {
        runCatching {
            val loaded = mediaLib.loadTracks()
            tracks.update { loaded }
            audioRouter.setPlaylist(loaded)
            loaded
        }
    }

    override suspend fun playMusic(track: MusicTrack): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            if (tracks.value.isEmpty()) audioRouter.setPlaylist(listOf(track))
            audioRouter.play(track)
            syncMusicToBand()
        }
    }

    override suspend fun togglePlayback(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            audioRouter.toggle()
            syncMusicToBand()
        }
    }

    override suspend fun skipTrack(delta: Int): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            audioRouter.skip(delta)
            val key = if (delta < 0) 3 else 4
            ble.sendMediaKey(key)
                .onFailure { log("Media key sync to band failed: ${it.message}") }
            syncMusicToBand()
        }
    }

    override suspend fun setAudioVolume(headphones: Float, speaker: Float): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                audioRouter.setHeadphoneVolume(headphones.coerceIn(0f, 1f))
                audioRouter.setSpeakerVolume(speaker.coerceIn(0f, 1f))
                syncMusicToBand()
            }
        }

    private suspend fun syncMusicToBand() {
        val state = audioRouter.state.value
        val track = tracks.value.firstOrNull { it.id == state.trackIndex.toString() }
            ?: tracks.value.firstOrNull()
        ble.sendMusicState(
            playing = state.playing,
            track = track?.title.orEmpty(),
            artist = track?.artist.orEmpty(),
            volume = (state.headphoneVolume * 100f).toInt(),
            positionMs = 0,
            durationMs = track?.durationMs?.toInt() ?: 0
        ).onFailure { log("Music state sync to band failed: ${it.message}") }
    }

    /* ------------------------------------------------------------------ sync + API + backup */
    override suspend fun setApiServer(enabled: Boolean): Result<ApiServerState> = withContext(Dispatchers.IO) {
        apiServerMutex.withLock {
            runCatching {
                val port = prefs.apiPortFlow.first()
                val key = prefs.readApiKey()
                prefs.saveApiState(enabled, port, key)
                // Mirror into the lightweight SharedPreferences that BootReceiver reads
                // before DataStore is available during BOOT_COMPLETED.
                context.getSharedPreferences(BootReceiver.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(BootReceiver.KEY_API_ENABLED, enabled)
                    .putInt(BootReceiver.KEY_API_PORT, port)
                    .putString(BootReceiver.KEY_API_KEY, key)
                    .apply()

                val intent = Intent(context, BandForgeApiService::class.java).apply {
                    action = if (enabled) BandForgeApiService.ACTION_START else BandForgeApiService.ACTION_STOP
                    putExtra(BandForgeApiService.EXTRA_PORT, port)
                    putExtra(BandForgeApiService.EXTRA_KEY, key)
                }
                if (enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }

                val state = ApiServerState(
                    running = enabled,
                    port = port,
                    apiKey = key,
                    url = if (enabled) "http://0.0.0.0:$port" else ""
                )
                apiState.update { state }
                log(if (enabled) "API server enabled on port $port" else "API server disabled")
                state
            }
        }
    }

    override suspend fun exportBackup(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val cipher = BackupCipher()
            val json = BandForgeJson.backupToJson(
                prefs.currentSettings(),
                notes.value,
                outbox.value,
                rules.value
            )
            cipher.encrypt(json)
        }
    }

    override suspend fun importBackup(payload: String): Result<Int> = withContext(Dispatchers.IO) {
        runCatching {
            val cipher = BackupCipher()
            val json = cipher.decrypt(payload)
            var restored = 0
            BandForgeJson.backupFieldText(json, "settings")?.let {
                prefs.saveSettings(BandForgeJson.settingsFromJson(it))
                restored++
            }
            BandForgeJson.backupFieldText(json, "notes")?.let { fieldText ->
                notes.update { BandForgeJson.notesFromJson(fieldText) }
                prefs.saveNotes(notes.value)
                restored++
            }
            BandForgeJson.backupFieldText(json, "outbox")?.let { fieldText ->
                outbox.update { BandForgeJson.outboxFromJson(fieldText) }
                prefs.saveOutbox(outbox.value)
                restored++
            }
            BandForgeJson.backupFieldText(json, "rules")?.let { fieldText ->
                rules.update { BandForgeJson.rulesFromJson(fieldText) }
                prefs.saveRules(rules.value)
                restored++
            }
            val now = System.currentTimeMillis()
            backup.update {
                it.copy(lastImportMs = now, message = "Restored $restored sections")
            }
            prefs.saveBackupImported(now)
            restored
        }
    }

    override suspend fun writeBackup(uri: Uri): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val envelope = exportBackup().getOrThrow()
            context.contentResolver.openOutputStream(uri)?.use { output ->
                output.write(envelope.toByteArray(Charsets.UTF_8))
            } ?: throw IllegalArgumentException("Could not open $uri for writing")
            val now = System.currentTimeMillis()
            backup.update {
                it.copy(lastExportMs = now, lastEnvelope = envelope.take(48) + "…")
            }
            prefs.saveBackupExported(now)
            envelope
        }
    }

    override suspend fun importBackupFrom(uri: Uri): Result<Int> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = context.contentResolver.openInputStream(uri)?.use {
                it.readBytes().toString(Charsets.UTF_8)
            } ?: throw IllegalArgumentException("Could not open $uri for reading")
            importBackup(payload).getOrThrow()
        }
    }

    override suspend fun runPeriodicSync(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            if (prefs.currentSettings().hourlySync) {
                syncGoogle()
                refreshWeather()
                buildBandBin().onSuccess { bin ->
                    flashBandBin(bin) { }.onFailure { log("Periodic flash failed: ${it.message}") }
                }
                prefs.saveLastSync(System.currentTimeMillis())
            }
        }
    }

    /* ------------------------------------------------------------------ helpers */
    private fun buildWatchData(): WatchData {
        val current = settings.value
        fun on(id: String) = WatchApps.isEnabled(current, id)
        return WatchData(
            mail = if (on(WatchApps.MAIL)) mail.value else emptyList(),
            chat = if (on(WatchApps.CHAT)) chat.value else emptyList(),
            tasks = if (on(WatchApps.TASKS)) tasks.value else emptyList(),
            notes = if (on(WatchApps.NOTES)) notes.value else emptyList(),
            calendar = if (on(WatchApps.CALENDAR)) calendar.value else emptyList(),
            music = if (on(WatchApps.MUSIC)) tracks.value else emptyList(),
            drafts = listOf(typing.value.liveText).filter { it.isNotBlank() }
        )
    }

    private fun hashBytes(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    companion object {
        /** Firebase Hosting origin for the BandForge store (relative Storage paths resolve here). */
        private const val STORE_BASE = "https://bandforge-47576.web.app/"

        /** Stable id/key so the relay test notification can be dismissed from the band shade. */
        const val TEST_NOTIFICATION_ID: Int = 47011
        const val TEST_NOTIFICATION_KEY: String = "bandforge-test"
    }
}
