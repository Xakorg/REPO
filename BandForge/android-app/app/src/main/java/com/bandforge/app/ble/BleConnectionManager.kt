package com.bandforge.app.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.os.Build
import android.util.Log
import com.bandforge.app.model.BandStatus
import com.bandforge.app.model.FlashPhase
import com.bandforge.app.model.FlashProgress
import com.bandforge.app.model.SamplePoint
import com.bandforge.app.model.WatchDevice
import java.security.SecureRandom
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/** Human-readable connection state surfaced to the UI (exact spec strings). */
data class ConnectionUiState(
    val message: String = "",
    val mac: String = "",
    val connected: Boolean = false,
    val authenticated: Boolean = false,
    val batteryPercent: Int = 0,
    val error: String = ""
)

/**
 * Gadgetbridge-derived Xiaomi MiWear (Vela / miwear.watch.m66gl) transport
 * for the Smart Band 8 on the 0xFE95 service: protobuf commands framed per
 * XiaomiCharacteristic (single / chunked, AES-CCM with 32-bit tag), the
 * HMAC-SHA256 "miwear-auth" handshake from XiaomiAuthService, and the
 * watchface mass-data upload from XiaomiDataUploadService /
 * XiaomiWatchfaceService (install-start, MD5/size request, CRC32-framed
 * parts over the data-upload characteristic with per-part ACK flow control).
 * Every GATT write is serialised through [writeMutex].
 */
class BleConnectionManager(private val context: Context) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val scanner = BleDeviceScanner(context)
    val scannedBands: StateFlow<List<ScannedBand>> = scanner.devices
    val scanning: StateFlow<Boolean> = scanner.scanning

    private val _status = MutableStateFlow(BandStatus())
    val status: StateFlow<BandStatus> = _status.asStateFlow()

    private val _authenticated = MutableStateFlow(false)
    val authenticated: StateFlow<Boolean> = _authenticated.asStateFlow()

    private val _heartRate = MutableStateFlow<List<SamplePoint>>(emptyList())
    val heartRate: StateFlow<List<SamplePoint>> = _heartRate.asStateFlow()

    private val _steps = MutableStateFlow<List<SamplePoint>>(emptyList())
    val steps: StateFlow<List<SamplePoint>> = _steps.asStateFlow()

    private val _events = MutableSharedFlow<BandEvent>(extraBufferCapacity = 128)
    val events: SharedFlow<BandEvent> = _events.asSharedFlow()

    private val _connectionUiState = MutableStateFlow(ConnectionUiState())
    val connectionUiState: StateFlow<ConnectionUiState> = _connectionUiState.asStateFlow()

    private val _flashProgress = MutableStateFlow(FlashProgress())
    val flashProgress: StateFlow<FlashProgress> = _flashProgress.asStateFlow()

    private var watch: WatchDevice? = null
    private var secretKey: ByteArray? = null
    private var gatt: BluetoothGatt? = null
    private var mtu = EXPECTED_MTU
    private var paused = false
    private var autoReconnect = true
    private var reconnectJob: Job? = null
    private var rssiJob: Job? = null
    private var lastGattStatus = 0

    private val writeMutex = Mutex()
    private val uploadMutex = Mutex()

    private val maxWrite: Int get() = (mtu - 3).coerceAtLeast(20)

    // Auth / encryption state (XiaomiAuthService).
    private var phoneNonce = ByteArray(16)
    private var encryptionKey = ByteArray(16)
    private var decryptionKey = ByteArray(16)
    private var encryptionNonceBase = ByteArray(4)
    private var decryptionNonceBase = ByteArray(4)
    private var encryptionInitialized = false

    private var connectDeferred: CompletableDeferred<Boolean>? = null
    private var authDeferred: CompletableDeferred<Boolean>? = null
    private var watchNonceDeferred: CompletableDeferred<ByteArray>? = null
    private var authOutcomeDeferred: CompletableDeferred<Boolean>? = null
    private var installStartDeferred: CompletableDeferred<Int>? = null
    private var uploadAckDeferred: CompletableDeferred<UploadAck>? = null
    private var writeDeferred: CompletableDeferred<Int>? = null
    private var descriptorDeferred: CompletableDeferred<Int>? = null
    private var pendingDescriptorCharacteristic: UUID? = null
    private var mtuDeferred: CompletableDeferred<Int>? = null

    private data class UploadAck(val chunkSize: Int?, val resumePosition: Int, val unknown2: Int)

    /** One XiaomiCharacteristic: outbound queue state + inbound reassembly. */
    private inner class Channel(
        val name: String,
        var characteristic: BluetoothGattCharacteristic?,
        val incrementNonce: Boolean
    ) {
        var encryptedIndex = 1
        var numChunks = 0
        val received = HashMap<Int, ByteArray>()
        var pendingAck: CompletableDeferred<Boolean>? = null
        var currentWire: ByteArray? = null
        val sendMutex = Mutex()
        var timeoutJob: Job? = null

        fun reset() {
            numChunks = 0
            encryptedIndex = 1
            received.clear()
            currentWire = null
            timeoutJob?.cancel()
        }
    }

    private val readChannel = Channel("command-read", null, incrementNonce = true)
    private val writeChannel = Channel("command-write", null, incrementNonce = true)
    private val activityChannel = Channel("activity", null, incrementNonce = true)
    private val uploadChannel = Channel("data-upload", null, incrementNonce = false)
    private val allChannels = listOf(readChannel, writeChannel, activityChannel, uploadChannel)

    val isPaused: Boolean get() = paused

    /**
     * Invoked on a background coroutine the instant the MiWear handshake
     * succeeds. The repository installs the flash coordinator here and must
     * return Result; the once-per-MAC marker is written by the repository
     * only after this returns success.
     */
    var autoInstall: (suspend (String) -> Result<Unit>)? = null

    fun setDevice(device: WatchDevice, authKeyHex: String) {
        watch = device
        secretKey = runCatching { MiBand8Support.authKeyBytes(authKeyHex) }.getOrElse {
            setUiState("Invalid 16-byte auth key for ${device.macAddress}", error = it.message ?: "invalid auth key")
            null
        }
        _status.update {
            it.copy(
                deviceName = device.name,
                address = device.macAddress,
                connected = false,
                authenticated = false,
                paused = false
            )
        }
    }

    fun clearDevice() {
        watch = null
        secretKey = null
        scope.launch { disconnect() }
        _status.value = BandStatus()
        setUiState("")
    }

    fun setPaused(value: Boolean) {
        paused = value
        _status.update { it.copy(paused = value) }
    }

    fun resume() {
        paused = false
        autoReconnect = true
        _status.update { it.copy(paused = false) }
    }

    fun startScan(showAll: Boolean = false): Result<Unit> = scanner.start(showAll)

    fun stopScan() = scanner.stop()

    suspend fun connect(): Result<BandStatus> {
        val target = watch ?: return Result.failure(IllegalStateException("No Mi Band 8 paired yet"))
        if (secretKey?.size != 16) {
            setUiState("Authenticating 16-byte Auth Key...", mac = target.macAddress,
                error = "16-byte auth key missing for ${target.macAddress}")
            return Result.failure(IllegalStateException("16-byte auth key missing for ${target.macAddress}"))
        }
        val problem = BlePermissionHelper.readinessProblem(context)
        if (problem != null) {
            val message = if (problem.contains("permission", ignoreCase = true)) {
                "Requesting Bluetooth permissions..."
            } else problem
            setUiState(message, mac = target.macAddress, error = problem)
            return Result.failure(
                if (problem.contains("permission", ignoreCase = true)) SecurityException(problem)
                else IllegalStateException(problem)
            )
        }
        val adapter = bluetoothAdapter()
            ?: return Result.failure(IllegalStateException("This device has no Bluetooth adapter"))
        paused = false
        autoReconnect = true
        encryptionInitialized = false
        allChannels.forEach { it.reset() }
        _status.update {
            it.copy(
                connected = false, authenticated = false, paused = false,
                deviceName = target.name, address = target.macAddress
            )
        }
        setUiState("Connecting to ${target.macAddress.uppercase()}...", mac = target.macAddress)
        closeGatt()

        val connection = CompletableDeferred<Boolean>()
        val authentication = CompletableDeferred<Boolean>()
        connectDeferred = connection
        authDeferred = authentication

        val remote: BluetoothDevice = try {
            adapter.getRemoteDevice(target.macAddress.trim().uppercase())
        } catch (error: IllegalArgumentException) {
            return Result.failure(IllegalArgumentException("Invalid band MAC ${target.macAddress}", error))
        } catch (error: SecurityException) {
            setUiState("Requesting Bluetooth permissions...", mac = target.macAddress, error = error.message ?: "permission revoked")
            return Result.failure(error)
        }
        val created = try {
            remote.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        } catch (error: SecurityException) {
            setUiState("Requesting Bluetooth permissions...", mac = target.macAddress, error = error.message ?: "permission revoked")
            return Result.failure(error)
        }
        if (created == null) {
            setUiState("GATT connect failed for ${target.macAddress}", mac = target.macAddress, error = "connectGatt returned null")
            return Result.failure(IllegalStateException("connectGatt returned null"))
        }
        gatt = created

        val connected = withTimeoutOrNull(CONNECT_TIMEOUT_MS) { connection.await() } ?: false
        if (!connected) {
            closeGatt()
            emit(BandEvent.Log("Connect timed out for ${target.macAddress}"))
            return Result.failure(IllegalStateException("Timed out connecting to the band"))
        }
        val authed = withTimeoutOrNull(AUTH_TIMEOUT_MS) { authentication.await() } ?: false
        if (!authed) {
            emit(BandEvent.Log("Auth handshake failed for ${target.macAddress}"))
            if (lastGattStatus == 133) {
                setUiState(GATT_133_MESSAGE, mac = target.macAddress, connected = true, error = GATT_133_MESSAGE)
            }
            closeGatt()
            return Result.failure(IllegalStateException("Auth-key handshake failed (check the 16-byte key)"))
        }
        _status.update { it.copy(lastSeenMs = System.currentTimeMillis()) }
        return Result.success(_status.value)
    }

    suspend fun disconnectForMiFitness(): Result<Unit> {
        autoReconnect = false
        paused = true
        reconnectJob?.cancel()
        reconnectJob = null
        rssiJob?.cancel()
        rssiJob = null
        scanner.stop()
        closeGatt()
        _status.update { it.copy(connected = false, authenticated = false, paused = true) }
        setUiState("Disconnected for Mi Fitness", mac = watch?.macAddress.orEmpty(), error = "")
        emit(BandEvent.Log("Disconnected for Mi Fitness handoff"))
        return Result.success(Unit)
    }

    suspend fun disconnect() {
        autoReconnect = false
        reconnectJob?.cancel()
        reconnectJob = null
        closeGatt()
        _status.update { it.copy(connected = false, authenticated = false) }
        setUiState("Disconnected", mac = watch?.macAddress.orEmpty(), error = "")
    }

    suspend fun findBand(): Result<Unit> {
        val system = MiWearProto.Writer().uint32Field(5, 0).toByteArray()
        val command = MiWearProto.command(2, 18, 4, system)
        return sendCommandBytes(command, "find watch").onSuccess {
            emit(BandEvent.Log("Find-band command sent"))
        }
    }

    suspend fun vibrationTest(pattern: List<Long>): Result<Unit> {
        val durations = pattern.filter { it > 0 }
        if (durations.isEmpty()) return Result.failure(IllegalArgumentException("Vibration pattern is empty"))
        val test = MiWearProto.Writer()
        var vibrate = if (pattern.firstOrNull() == 0L) 0 else 1
        for (ms in durations) {
            val segment = MiWearProto.Writer()
                .uint32Field(1, vibrate)
                .uint32Field(2, ms.coerceAtMost(10_000L).toInt())
                .toByteArray()
            test.embeddedField(1, segment)
            vibrate = 1 - vibrate
        }
        val system = MiWearProto.Writer().embeddedField(41, test.toByteArray()).toByteArray()
        return sendCommandBytes(MiWearProto.command(2, 59, 4, system), "vibration test")
    }

    suspend fun setDnd(enabled: Boolean) = setDoNotDisturb(enabled)

    suspend fun setDoNotDisturb(enabled: Boolean): Result<Unit> {
        val dnd = MiWearProto.Writer().uint32Field(1, if (enabled) 0 else 2).toByteArray()
        val system = MiWearProto.Writer().embeddedField(11, dnd).toByteArray()
        return sendCommandBytes(MiWearProto.command(2, 23, 4, system), "set dnd").onSuccess {
            emit(BandEvent.Log(if (enabled) "DND enabled on band" else "DND disabled on band"))
        }
    }

    suspend fun setCameraRemote(enabled: Boolean): Result<Unit> {
        val camera = MiWearProto.Writer().boolField(1, enabled).toByteArray()
        val system = MiWearProto.Writer().embeddedField(15, camera).toByteArray()
        return sendCommandBytes(MiWearProto.command(2, 8, 4, system), "set camera remote")
    }

    /** Live typing relay: the draft lands in the watch reply box (BandForge's own
     *  extension on type 7/subtype 13; watch-initiated subtype 13 is a call SMS
     *  reply, so the two never travel in the same direction). */
    suspend fun pushDraft(text: String): Result<Unit> {
        val reply = MiWearProto.Writer()
            .uint32Field(1, 1)
            .stringField(2, MiBand8Support.asciiSafe(text))
            .uint32Field(3, 1)
            .toByteArray()
        val notification = MiWearProto.Writer().embeddedField(12, reply).toByteArray()
        return sendCommandBytes(MiWearProto.command(7, 13, 9, notification), "typing relay")
    }

    /** Replies to a band call-SMS-reply request (type 7, subtype 14). */
    suspend fun ackCallSmsReply(success: Boolean): Result<Unit> =
        sendCommandBytes(MiWearNotification.replyStatusCommand(success), "call reply status")

    /** Shows a phone notification on the band (type 7, subtype 0). */
    suspend fun sendNotification(payload: MiWearNotification.Payload): Result<Unit> =
        sendCommandBytes(MiWearNotification.sendCommand(payload), "band notification")
            .onSuccess { emit(BandEvent.Log("Band notification sent: ${payload.appName}#${payload.id}")) }

    /** Clears one notification from the band shade (type 7, subtype 1). */
    suspend fun dismissBandNotification(
        id: Int,
        packageName: String,
        key: String = ""
    ): Result<Unit> =
        sendCommandBytes(MiWearNotification.dismissCommand(id, packageName, key), "dismiss band notification")

    /** Makes the band ring with the incoming-call UI; [repliesAllowed] offers SMS reply. */
    suspend fun sendIncomingCall(
        callerName: String,
        number: String,
        repliesAllowed: Boolean = false
    ): Result<Unit> =
        sendCommandBytes(
            MiWearNotification.callCommand(callerName, number, repliesAllowed),
            "incoming call"
        )
            .onSuccess { emit(BandEvent.Log("Incoming-call alert sent to band")) }

    /** Stops the ringing call UI on the band. */
    suspend fun stopIncomingCall(): Result<Unit> =
        sendCommandBytes(MiWearNotification.stopCallCommand(), "stop incoming call")

    suspend fun sendMusicState(
        playing: Boolean,
        track: String,
        artist: String,
        volume: Int,
        positionMs: Int,
        durationMs: Int
    ): Result<Unit> {
        val info = MiWearProto.Writer()
            .uint32Field(1, if (playing) 1 else 2)
            .uint32Field(2, volume.coerceIn(0, 100))
            .stringField(4, track)
            .stringField(5, artist)
            .uint32Field(6, positionMs.coerceAtLeast(0))
            .uint32Field(7, durationMs.coerceAtLeast(0))
            .toByteArray()
        val music = MiWearProto.Writer().embeddedField(1, info).toByteArray()
        return sendCommandBytes(MiWearProto.command(18, 1, 20, music), "music state")
    }

    /** Media key: 0 play, 1 pause, 3 previous, 4 next, 5 volume (volume 100 up / 0 down). */
    suspend fun sendMediaKey(key: Int, volume: Int = -1): Result<Unit> {
        val writer = MiWearProto.Writer().uint32Field(1, key)
        if (volume >= 0) writer.uint32Field(2, volume.coerceIn(0, 100))
        val music = MiWearProto.Writer().embeddedField(2, writer.toByteArray()).toByteArray()
        return sendCommandBytes(MiWearProto.command(18, 2, 20, music), "media key")
    }

    suspend fun requestBattery(): Result<Unit> =
        sendCommandBytes(MiWearProto.command(2, 1, -1, null), "battery request")

    suspend fun setRealtimeStats(enabled: Boolean): Result<Unit> =
        sendCommandBytes(MiWearProto.command(8, if (enabled) 45 else 46, -1, null), "realtime stats")

    fun release() {
        autoReconnect = false
        reconnectJob?.cancel()
        rssiJob?.cancel()
        scanner.release()
        closeGatt()
    }

    /**
     * Real MiWear watchface install: install-start (type 4/subtype 4) ->
     * wait installStatus 0 -> data-upload request with MD5/size (type
     * 22/subtype 0) -> wait DataUploadAck -> CRC32-framed payload parts over
     * the data-upload characteristic, each ACK-gated. Success is reported
     * only after every part is ACKed; both legacy 638,121-byte bundles and
     * BFOS containers (base prefix + BFQ1 section) upload whole.
     */
    suspend fun uploadContainer(bytes: ByteArray, onProgress: (Float) -> Unit): Result<Unit> =
        uploadMutex.withLock {
            /* callers flash either the strict BandForge OS or an opaque external
             * watchface; uploadContainer itself only enforces the loose contract */
            val problems = MiBand8Support.validateExternal(bytes)
            if (problems.isNotEmpty()) {
                return@withLock Result.failure(
                    IllegalArgumentException("Container rejected: ${problems.joinToString("; ")}")
                )
            }
            if (!_authenticated.value) {
                return@withLock Result.failure(IllegalStateException("Band is connected but not authenticated"))
            }
            if (uploadChannel.characteristic == null) {
                return@withLock Result.failure(
                    IllegalStateException("Band does not expose the data-upload characteristic")
                )
            }
            val watchfaceId = watchfaceIdOf(bytes)
                ?: return@withLock Result.failure(
                    IllegalStateException("Container has no numeric watchface id at 0x28")
                )
            val md5 = MiBand8Support.md5(bytes)
            diag("Install-start: watchfaceId=$watchfaceId size=${bytes.size} md5=${toHex(md5)}")
            val mac = watch?.macAddress.orEmpty()
            try {
                setFlash(FlashPhase.PREPARING, 0f, "Preparing watchface install", 0, bytes.size, mac)
                val installStart = MiWearProto.Writer()
                    .stringField(1, watchfaceId)
                    .uint32Field(2, bytes.size)
                    .toByteArray()
                val watchface = MiWearProto.Writer().embeddedField(6, installStart).toByteArray()
                val startDeferred = CompletableDeferred<Int>()
                installStartDeferred = startDeferred
                sendCommandBytes(MiWearProto.command(4, 4, 6, watchface), "watchface install start")
                    .getOrThrow()
                val status = withTimeoutOrNull(INSTALL_TIMEOUT_MS) { startDeferred.await() }
                installStartDeferred = null
                if (status == null) {
                    diag("Install-start timed out after ${INSTALL_TIMEOUT_MS}ms with no type=4/subtype=4 reply")
                    return@withLock Result.failure(
                        IllegalStateException("Watch did not answer the install-start command (see BLE diagnostics)")
                    )
                }
                if (status != 0) {
                    val named = MiBand8Support.miwearStatusName(status)
                    diag("Install-start rejected by watch: status=$status ($named)")
                    return@withLock Result.failure(
                        IllegalStateException("Watch rejected watchface install (status $status $named)")
                    )
                }
                diag("Install-start accepted; requesting MiWear data upload")

                setFlash(FlashPhase.UPLOADING, 0f, "Flashing bandforge_os.bin (0%)...", 0, bytes.size, mac)
                val uploadRequest = MiWearProto.Writer()
                    .uint32Field(1, TYPE_WATCHFACE)
                    .bytesField(2, md5)
                    .uint32Field(3, bytes.size)
                    .toByteArray()
                val dataUpload = MiWearProto.Writer().embeddedField(1, uploadRequest).toByteArray()
                val ackDeferred = CompletableDeferred<UploadAck>()
                uploadAckDeferred = ackDeferred
                sendCommandBytes(MiWearProto.command(22, 0, 24, dataUpload), "data upload request")
                    .getOrThrow()
                val ack = withTimeoutOrNull(UPLOAD_ACK_TIMEOUT_MS) { ackDeferred.await() }
                uploadAckDeferred = null
                if (ack == null) {
                    return@withLock Result.failure(IllegalStateException("Watch did not acknowledge the data upload"))
                }
                if (ack.unknown2 != 0 || ack.resumePosition != 0) {
                    return@withLock Result.failure(
                        IllegalStateException(
                            "Watch requested an unsupported resume (unknown2=${ack.unknown2}, resume=${ack.resumePosition})"
                        )
                    )
                }
                val chunkSize = (ack.chunkSize ?: DEFAULT_UPLOAD_CHUNK).coerceAtLeast(MIN_UPLOAD_PART)
                val partSize = chunkSize - UPLOAD_PART_HEADER
                val payload = uploadPayload(bytes, md5)
                val totalParts = (payload.size + partSize - 1) / partSize
                emit(BandEvent.Log("Uploading ${bytes.size} bytes in $totalParts parts of $partSize bytes"))
                var sentBytes = 0
                for (part in 1..totalParts) {
                    if (!_authenticated.value) {
                        return@withLock Result.failure(
                            IllegalStateException("Band disconnected during upload at part $part of $totalParts")
                        )
                    }
                    val from = (part - 1) * partSize
                    val to = minOf(from + partSize, payload.size)
                    val frame = ByteArray(UPLOAD_PART_HEADER + (to - from))
                    putU16Le(frame, 0, totalParts)
                    putU16Le(frame, 2, part)
                    System.arraycopy(payload, from, frame, UPLOAD_PART_HEADER, to - from)
                    var attempt = 0
                    var delivered = false
                    while (attempt < PART_ATTEMPTS && !delivered) {
                        delivered = sendPayload(uploadChannel, frame, encrypt = true, task = "upload part $part")
                            .isSuccess
                        attempt++
                    }
                    if (!delivered) {
                        return@withLock Result.failure(
                            IllegalStateException("Upload part $part of $totalParts was not ACKed")
                        )
                    }
                    sentBytes = to
                    val fraction = part.toFloat() / totalParts.toFloat()
                    onProgress(fraction)
                    val pct = (fraction * 100f).toInt()
                    setFlash(
                        FlashPhase.UPLOADING, fraction,
                        "Flashing bandforge_os.bin ($pct%)...",
                        sentBytes.coerceAtMost(bytes.size), bytes.size, mac
                    )
                }
                onProgress(1f)
                setFlash(FlashPhase.DONE, 1f, "Flash complete", bytes.size, bytes.size, mac)
                setConnectedUiMessage()
                Result.success(Unit)
            } catch (error: Exception) {
                setFlash(
                    FlashPhase.FAILED, _flashProgress.value.progress,
                    error.message ?: "Flash failed", _flashProgress.value.bytesSent, bytes.size, mac
                )
                Result.failure(error)
            }
        }

    private fun watchfaceIdOf(bytes: ByteArray): String? {
        if (bytes.size < 0x68) return null
        val builder = StringBuilder()
        var i = 0x28
        while (i < bytes.size && i < 0x68 && bytes[i] != 0.toByte()) {
            builder.append((bytes[i].toInt() and 0xFF).toChar())
            i++
        }
        val id = builder.toString()
        return id.takeIf { it.isNotEmpty() && it.all { ch -> ch.isDigit() } }
    }

    private fun uploadPayload(bytes: ByteArray, md5: ByteArray): ByteArray {
        // [0][type][md5 16][size LE32][container][crc32 LE32 of everything before]
        val head = ByteArray(2 + 16 + 4 + bytes.size)
        head[0] = 0
        head[1] = TYPE_WATCHFACE.toByte()
        System.arraycopy(md5, 0, head, 2, 16)
        head[18] = (bytes.size and 0xFF).toByte()
        head[19] = ((bytes.size shr 8) and 0xFF).toByte()
        head[20] = ((bytes.size shr 16) and 0xFF).toByte()
        head[21] = ((bytes.size shr 24) and 0xFF).toByte()
        System.arraycopy(bytes, 0, head, 22, bytes.size)
        val crc = MiBand8Support.crc32(head)
        val out = head.copyOf(head.size + 4)
        out[head.size] = (crc and 0xFF).toByte()
        out[head.size + 1] = ((crc shr 8) and 0xFF).toByte()
        out[head.size + 2] = ((crc shr 16) and 0xFF).toByte()
        out[head.size + 3] = ((crc shr 24) and 0xFF).toByte()
        return out
    }

    /* ---------------- GATT callback ---------------- */

    private val callback = object : BluetoothGattCallback() {
        /* GATT is only opened after BlePermissionHelper.readinessProblem() in connect();
         * the callback also wraps every platform call in runCatching, which catches any
         * SecurityException if the user revoked BLUETOOTH_CONNECT mid-connection. */
        @SuppressLint("MissingPermission")
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            val mac = watch?.macAddress.orEmpty()
            lastGattStatus = status
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                _status.update {
                    it.copy(
                        connected = true, paused = false, address = mac,
                        lastSeenMs = System.currentTimeMillis()
                    )
                }
                setUiState("Discovering MiWear GATT services...", mac = mac, connected = true)
                connectDeferred?.complete(true)
                runCatching { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }
                g.discoverServices()
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                _authenticated.value = false
                encryptionInitialized = false
                _status.update { it.copy(connected = false, authenticated = false) }
                connectDeferred?.complete(false)
                authDeferred?.complete(false)
                if (status == 133) {
                    setUiState(GATT_133_MESSAGE, mac = mac, error = GATT_133_MESSAGE)
                }
                emit(BandEvent.Disconnected(mac, "state=$newState status=$status"))
                scheduleReconnect()
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                authDeferred?.complete(false)
                setUiState(
                    "GATT Error $status: service discovery failed",
                    mac = watch?.macAddress.orEmpty(), connected = true,
                    error = "service discovery status $status"
                )
                emit(BandEvent.Log("Service discovery failed with status $status"))
                return
            }
            scope.launch { authenticate(g) }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtuValue: Int, status: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS) mtu = mtuValue
            mtuDeferred?.complete(if (status == BluetoothGatt.GATT_SUCCESS) mtuValue else mtu)
        }

        override fun onCharacteristicWrite(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            writeDeferred?.complete(status)
        }

        override fun onDescriptorWrite(
            g: BluetoothGatt,
            descriptor: BluetoothGattDescriptor,
            status: Int
        ) {
            diag(
                "CCCD write callback 0x${shortUuid(descriptor.characteristic.uuid)} " +
                    "status=$status uuid=${descriptor.uuid}"
            )
            if (descriptor.uuid == MiWearProtocol.CCCD &&
                pendingDescriptorCharacteristic == descriptor.characteristic.uuid
            ) {
                descriptorDeferred?.complete(status)
            }
        }

        override fun onReadRemoteRssi(g: BluetoothGatt, rssi: Int, status: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS) {
                _status.update { it.copy(rssi = rssi, lastSeenMs = System.currentTimeMillis()) }
                emit(BandEvent.Rssi(rssi, System.currentTimeMillis()))
            }
        }

        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic
        ) {
            @Suppress("DEPRECATION")
            handleNotification(characteristic.uuid, characteristic.value ?: ByteArray(0))
        }

        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            handleNotification(characteristic.uuid, value)
        }
    }

    /* ---------------- authentication (XiaomiAuthService) ---------------- */

    private suspend fun authenticate(g: BluetoothGatt) {
        try {
            diag("GATT services=${g.services?.size ?: 0}; requesting MTU 512")
            requestMtu(g)
            diag("MTU negotiated: $mtu")
            val service = g.getService(MiWearProtocol.SERVICE)
            if (service == null) {
                failAuth("0xFE95 service missing; this is not a Xiaomi band")
                return
            }
            resolveCharacteristic(service, MiWearProtocol.READ_CANDIDATES)?.let { readChannel.characteristic = it }
            resolveCharacteristic(service, MiWearProtocol.WRITE_CANDIDATES)?.let { writeChannel.characteristic = it }
            resolveCharacteristic(service, listOf(MiWearProtocol.ACTIVITY_DATA))?.let { activityChannel.characteristic = it }
            resolveCharacteristic(service, listOf(MiWearProtocol.DATA_UPLOAD))?.let { uploadChannel.characteristic = it }
            val readChar = readChannel.characteristic
            val writeChar = writeChannel.characteristic
            if (readChar == null || writeChar == null) {
                failAuth("MiWear command characteristics 0x0051/0x0052 missing")
                return
            }
            if (uploadChannel.characteristic == null) {
                emit(BandEvent.Log("Data-upload characteristic 0x0055 missing; flashing unavailable"))
            }
            gatt = g
            setUiState("Authenticating 16-byte Auth Key...", mac = watch?.macAddress.orEmpty(), connected = true)
            // Gadgetbridge order: MTU 512 -> notify(0052, 0051, 0053, 0055) ->
            // auth handshake. Every subscription must be confirmed by
            // onDescriptorWrite before the first auth packet is sent; a
            // silently failed 0051 subscription would strand every reply.
            val subscribeTargets = listOfNotNull(
                readChar, writeChar,
                activityChannel.characteristic, uploadChannel.characteristic
            )
            for (target in subscribeTargets) {
                if (!enableNotifications(g, target)) {
                    failAuth(
                        "Notification subscription failed for 0x${shortUuid(target.uuid)}; aborting before auth"
                    )
                    return
                }
            }
            diag("All MiWear notifications enabled; starting HMAC-SHA256 auth handshake")

            val key = secretKey ?: run {
                failAuth("No auth key")
                return
            }
            phoneNonce = ByteArray(16).also { SecureRandom().nextBytes(it) }
            encryptionInitialized = false
            val nonceDeferred = CompletableDeferred<ByteArray>()
            watchNonceDeferred = nonceDeferred
            val outcomeDeferred = CompletableDeferred<Boolean>()
            authOutcomeDeferred = outcomeDeferred
            val phoneNonceProto = MiWearProto.Writer().bytesField(1, phoneNonce).toByteArray()
            val auth = MiWearProto.Writer().embeddedField(30, phoneNonceProto).toByteArray()
            sendPayload(writeChannel, MiWearProto.command(1, 26, 3, auth), encrypt = false, task = "auth step 1")
                .getOrThrow()
            val watchNonce = withTimeoutOrNull(AUTH_FRAME_TIMEOUT_MS) { nonceDeferred.await() }
            watchNonceDeferred = null
            if (watchNonce == null || watchNonce.size != 16) {
                failAuth("Band did not return a watch nonce")
                return
            }
            diag("Auth: watch nonce received (${watchNonce.size}B); deriving HKDF session keys")
            val derived = MiWearCrypto.computeAuthStep3Hmac(key, phoneNonce, watchNonce)
            System.arraycopy(derived, 0, decryptionKey, 0, 16)
            System.arraycopy(derived, 16, encryptionKey, 0, 16)
            System.arraycopy(derived, 32, decryptionNonceBase, 0, 4)
            System.arraycopy(derived, 36, encryptionNonceBase, 0, 4)
            val expected = MiWearCrypto.hmacSha256(decryptionKey, watchNonce + phoneNonce)
            val watchHmac = pendingWatchHmac
            if (watchHmac == null || !expected.contentEquals(watchHmac)) {
                failAuth("Watch HMAC mismatch; check the 16-byte auth key")
                return
            }
            diag("Auth: watch HMAC verified - session keys established; sending auth step 3")
            val region = Locale.getDefault().language.uppercase(Locale.ROOT).take(2).padEnd(2, 'N')
            val deviceInfo = MiWearProto.Writer()
                .uint32Field(1, 0)
                .floatField(2, Build.VERSION.SDK_INT.toFloat())
                .stringField(3, asciiSafe(Build.MODEL ?: "Android"))
                .uint32Field(4, 224)
                .stringField(5, region)
                .toByteArray()
            val encryptedNonces = MiWearCrypto.hmacSha256(encryptionKey, phoneNonce + watchNonce)
            val encryptedInfo = MiWearCrypto.aesCcmEncrypt(
                encryptionKey,
                MiWearCrypto.packetNonce(encryptionNonceBase, 0),
                deviceInfo
            )
            val step3 = MiWearProto.Writer()
                .bytesField(1, encryptedNonces)
                .bytesField(2, encryptedInfo)
                .toByteArray()
            val authStep3 = MiWearProto.Writer().embeddedField(32, step3).toByteArray()
            sendPayload(writeChannel, MiWearProto.command(1, 27, 3, authStep3), encrypt = false, task = "auth step 3")
                .getOrThrow()
            val ok = withTimeoutOrNull(AUTH_FRAME_TIMEOUT_MS) { outcomeDeferred.await() } ?: false
            authOutcomeDeferred = null
            if (!ok) {
                failAuth("Band rejected the auth step 3 response")
                return
            }
            diag("Auth: session token accepted (subtype 27); encrypted channel ready")
            encryptionInitialized = true
            allChannels.forEach { it.reset() }
            onAuthenticated(g)
        } catch (error: Exception) {
            Log.w(TAG, "Auth failed", error)
            failAuth(error.message ?: "Auth exception")
        }
    }

    private var pendingWatchHmac: ByteArray? = null

    private fun resolveCharacteristic(
        service: android.bluetooth.BluetoothGattService,
        candidates: List<UUID>
    ): BluetoothGattCharacteristic? {
        for (uuid in candidates) {
            service.getCharacteristic(uuid)?.let { return it }
        }
        return null
    }

    private suspend fun onAuthenticated(g: BluetoothGatt) {
        val now = System.currentTimeMillis()
        _authenticated.value = true
        _status.update {
            it.copy(
                connected = true, authenticated = true, paused = false, lastSeenMs = now,
                address = watch?.macAddress.orEmpty(), deviceName = watch?.name.orEmpty()
            )
        }
        setConnectedUiMessage()
        emit(BandEvent.Authenticated(watch?.macAddress.orEmpty(), now))
        emit(BandEvent.Log("Authenticated with ${watch?.macAddress}"))
        authDeferred?.complete(true)
        // Auto-flash BandForge OS the instant the band authenticates. This is deliberately
        // independent of Google sign-in and onboarding state: skipping Google sign-in can
        // never block or cancel the install. The repository's once-per-MAC marker makes
        // repeated authentications idempotent.
        val mac = watch?.macAddress.orEmpty()
        val installer = autoInstall
        if (installer != null) {
            emit(BandEvent.Log("Auto-installing BandForge OS on $mac"))
            scope.launch {
                installer(mac)
                    .onFailure { emit(BandEvent.Log("Auto-install failed: ${it.message}")) }
            }
        }
        scope.launch {
            runCatching { requestBattery().getOrThrow() }
                .onFailure { emit(BandEvent.Log("Battery request failed: ${it.message}")) }
            runCatching { setRealtimeStats(true).getOrThrow() }
                .onFailure { emit(BandEvent.Log("Realtime stats request failed: ${it.message}")) }
        }
        startRssiPolling()
    }

    /**
     * Live BLE diagnostic line: written to Logcat under tag "BandForgeBLE"
     * and emitted as a [BandEvent.Log] so the on-screen diagnostic viewer
     * (last 10 lines) shows raw GATT/Protobuf activity instead of timing
     * out silently.
     */
    private fun diag(message: String) {
        Log.d(TAG, message)
        emit(BandEvent.Log(message))
    }

    private fun hexPreview(value: ByteArray, maxBytes: Int = 48): String {
        val shown = value.copyOfRange(0, minOf(value.size, maxBytes))
        val suffix = if (value.size > maxBytes) " …(${value.size}B total)" else ""
        return toHex(shown) + suffix
    }

    private fun shortUuid(uuid: UUID): String =
        uuid.toString().substring(4, 8).uppercase(Locale.ROOT)

    private fun failAuth(message: String) {
        emit(BandEvent.Log("Auth failure: $message"))
        setUiState(message, mac = watch?.macAddress.orEmpty(), connected = gatt != null, error = message)
        authDeferred?.complete(false)
        _authenticated.value = false
        _status.update { it.copy(authenticated = false) }
    }

    /* ---------------- MiWear framing (XiaomiCharacteristic) ---------------- */

    private suspend fun sendCommandBytes(bytes: ByteArray, task: String): Result<Unit> {
        if (writeChannel.characteristic == null) {
            return Result.failure(IllegalStateException("Command-write characteristic unavailable"))
        }
        return sendPayload(writeChannel, bytes, encrypt = encryptionInitialized, task = task)
    }

    private suspend fun sendPayload(
        channel: Channel,
        plain: ByteArray,
        encrypt: Boolean,
        task: String
    ): Result<Unit> {
        val g = gatt ?: return Result.failure(IllegalStateException("Not connected"))
        val characteristic = channel.characteristic
            ?: return Result.failure(IllegalStateException("${channel.name} characteristic unavailable"))
        return channel.sendMutex.withLock {
            runCatching {
                diag("TX-PACK ${channel.name} task=$task encrypt=$encrypt ${plain.size}B")
                val encrypted = if (encrypt) {
                    MiWearCrypto.aesCcmEncrypt(
                        encryptionKey,
                        MiWearCrypto.packetNonce(encryptionNonceBase, if (channel.incrementNonce) channel.encryptedIndex else 0),
                        plain
                    )
                } else plain
                val indexUsed = if (encrypt && channel.incrementNonce) channel.encryptedIndex++ else 0
                val chunkPayload = if (encrypt && channel.incrementNonce) {
                    u16Le(indexUsed) + encrypted
                } else encrypted
                val singleSize = 4 + (if (encrypt) 2 else 0) + encrypted.size
                val chunked = singleSize > maxWrite
                val ack = CompletableDeferred<Boolean>()
                channel.pendingAck = ack
                if (chunked) {
                    channel.currentWire = chunkPayload
                    val chunkSize = (maxWrite - 2).coerceAtLeast(16)
                    val numChunks = (chunkPayload.size + chunkSize - 1) / chunkSize
                    val start = ByteArray(6)
                    putU16Le(start, 0, 0)
                    start[2] = 0
                    start[3] = if (encrypt) 1.toByte() else 0.toByte()
                    putU16Le(start, 4, numChunks)
                    rawWrite(g, characteristic, start).getOrThrow()
                } else {
                    val frame = ArrayList<Byte>()
                    frame.addAll(u16Le(0).toList())
                    frame.add(2)
                    frame.add(if (encrypt) 1.toByte() else 2.toByte())
                    if (encrypt) frame.addAll(u16Le(indexUsed).toList())
                    frame.addAll(encrypted.toList())
                    rawWrite(g, characteristic, ByteArray(frame.size) { frame[it] }).getOrThrow()
                }
                val ok = withTimeoutOrNull(PACKET_ACK_TIMEOUT_MS) { ack.await() } ?: false
                channel.pendingAck = null
                if (!ok) throw IllegalStateException("$task was NACKed or timed out")
                Unit
            }
        }
    }

    private suspend fun sendAllChunks(channel: Channel) {
        val g = gatt ?: return
        val characteristic = channel.characteristic ?: return
        val payload = channel.currentWire ?: return
        val chunkSize = (maxWrite - 2).coerceAtLeast(16)
        var index = 0
        while (index * chunkSize < payload.size) {
            val from = index * chunkSize
            val to = minOf(from + chunkSize, payload.size)
            val frame = ByteArray(2 + (to - from))
            putU16Le(frame, 0, index + 1)
            System.arraycopy(payload, from, frame, 2, to - from)
            val result = rawWrite(g, characteristic, frame)
            if (result.isFailure) {
                emit(BandEvent.Log("Chunk $index write failed: ${result.exceptionOrNull()?.message}"))
                channel.pendingAck?.complete(false)
                return
            }
            index++
        }
    }

    private fun handleNotification(uuid: UUID, value: ByteArray) {
        diag("RX 0x${shortUuid(uuid)} ${value.size}B: ${hexPreview(value)}")
        when (uuid) {
            readChannel.characteristic?.uuid,
            writeChannel.characteristic?.uuid -> {
                val channel = if (uuid == writeChannel.characteristic?.uuid) writeChannel else readChannel
                onChannelBytes(channel, value)
            }
            activityChannel.characteristic?.uuid -> onChannelBytes(activityChannel, value)
            uploadChannel.characteristic?.uuid -> onChannelBytes(uploadChannel, value)
            BATTERY_LEVEL_CHARACTERISTIC -> parseBatteryLevel(value)
            HEART_RATE_MEASUREMENT -> parseHeartRate(value)
            else -> emit(BandEvent.Log("Notify $uuid ${toHex(value)}"))
        }
    }

    private fun onChannelBytes(channel: Channel, value: ByteArray) {
        if (value.size < 2) return
        val chunkId = u16At(value, 0)
        if (chunkId != 0) {
            if (channel.numChunks == 0 || chunkId > channel.numChunks) {
                emit(BandEvent.Log("Ignoring chunk $chunkId outside 1..${channel.numChunks}"))
                return
            }
            channel.received[chunkId] = value.copyOfRange(2, value.size)
            rescheduleMissingRequest(channel)
            if (channel.received.size == channel.numChunks) {
                channel.timeoutJob?.cancel()
                scope.launch { rawWriteBestEffort(channel, byteArrayOf(0, 0, 1, 0)) }
                val payload = reconstruct(channel)
                channel.numChunks = 0
                channel.received.clear()
                if (payload.isNotEmpty()) deliverPayload(channel, payload)
            }
            return
        }
        if (value.size < 3) return
        when (value[2].toInt() and 0xFF) {
            0 -> {
                if (value.size < 6) return
                val encFlag = value[3].toInt() and 0xFF
                if (encFlag !in 0..1) {
                    emit(BandEvent.Log("Chunked start has invalid encryption flag $encFlag"))
                    return
                }
                channel.numChunks = u16At(value, 4)
                channel.received.clear()
                scope.launch { rawWriteBestEffort(channel, byteArrayOf(0, 0, 1, 1)) }
            }
            1 -> {
                if (value.size < 4) return
                when (value[3].toInt() and 0xFF) {
                    0 -> channel.pendingAck?.complete(true)
                    1 -> scope.launch { sendAllChunks(channel) }
                    2 -> channel.pendingAck?.complete(false)
                    5 -> {
                        val missing = ArrayList<Int>()
                        var p = 4
                        while (p + 1 < value.size) {
                            missing.add(u16At(value, p))
                            p += 2
                        }
                        scope.launch { resendChunks(channel, missing) }
                    }
                    else -> emit(BandEvent.Log("Unknown chunk ack subtype ${value[3].toInt() and 0xFF}"))
                }
            }
            2 -> {
                scope.launch { rawWriteBestEffort(channel, PAYLOAD_ACK) }
                if (value.size < 4) return
                val encFlag = value[3].toInt() and 0xFF
                val body = value.copyOfRange(4, value.size)
                val plain = if (encFlag == 1) decryptPayload(body) else body
                if (plain != null) deliverPayload(channel, plain)
                else diag("Encrypted command failed its tag check (${body.size}B: ${hexPreview(body)})")
            }
            3 -> {
                if (value.size < 4) return
                channel.pendingAck?.complete(value[3].toInt() == 0)
            }
            else -> emit(BandEvent.Log("Unhandled MiWear frame ${toHex(value)}"))
        }
    }

    private suspend fun resendChunks(channel: Channel, missing: List<Int>) {
        val g = gatt ?: return
        val characteristic = channel.characteristic ?: return
        val payload = channel.currentWire ?: return
        val chunkSize = (maxWrite - 2).coerceAtLeast(16)
        val indices = if (missing.isEmpty()) {
            (0 until (payload.size + chunkSize - 1) / chunkSize).map { it + 1 }
        } else missing
        for (chunk in indices) {
            val from = (chunk - 1) * chunkSize
            if (from < 0 || from >= payload.size) continue
            val to = minOf(from + chunkSize, payload.size)
            val frame = ByteArray(2 + (to - from))
            putU16Le(frame, 0, chunk)
            System.arraycopy(payload, from, frame, 2, to - from)
            rawWrite(g, characteristic, frame)
        }
    }

    private fun reconstruct(channel: Channel): ByteArray {
        val out = ArrayList<Byte>()
        for (i in 1..channel.numChunks) {
            val part = channel.received[i] ?: return ByteArray(0)
            out.addAll(part.toList())
        }
        val joined = ByteArray(out.size) { out[it] }
        return decryptPayload(joined) ?: ByteArray(0)
    }

    private fun decryptPayload(ciphertext: ByteArray): ByteArray? {
        if (!encryptionInitialized) return ciphertext
        return MiWearCrypto.aesCcmDecrypt(
            decryptionKey,
            MiWearCrypto.packetNonce(decryptionNonceBase, 0),
            ciphertext
        )
    }

    private fun deliverPayload(channel: Channel, plain: ByteArray) {
        when (channel) {
            readChannel, writeChannel -> handleCommand(plain)
            activityChannel -> emit(BandEvent.Log("Activity data ${plain.size} bytes"))
            uploadChannel -> emit(BandEvent.Log("Data-upload inbound ${plain.size} bytes"))
        }
    }

    private fun rescheduleMissingRequest(channel: Channel) {
        channel.timeoutJob?.cancel()
        channel.timeoutJob = scope.launch {
            delay(CHUNK_TIMEOUT_MS)
            if (channel.numChunks > 0 && channel.received.size < channel.numChunks) {
                val missing = (1..channel.numChunks).filter { it !in channel.received }
                val frame = ArrayList<Byte>()
                frame.addAll(u16Le(0).toList())
                frame.add(1)
                frame.add(5)
                for (m in missing) frame.addAll(u16Le(m).toList())
                rawWriteBestEffort(channel, ByteArray(frame.size) { frame[it] })
            }
        }
    }

    private suspend fun rawWriteBestEffort(channel: Channel, value: ByteArray) {
        val g = gatt ?: return
        val characteristic = channel.characteristic ?: return
        rawWrite(g, characteristic, value)
            .onFailure { emit(BandEvent.Log("ACK write failed on ${channel.name}: ${it.message}")) }
    }

    /* ---------------- protobuf command handling ---------------- */

    private fun handleCommand(plain: ByteArray) {
        val fields = MiWearProto.parse(plain)
        val type = MiWearProto.varint(fields, 1)?.toInt() ?: run {
            emit(BandEvent.Log("Unparsed frame ${toHex(plain)}"))
            return
        }
        val subtype = MiWearProto.varint(fields, 2)?.toInt() ?: -1
        diag("RX cmd type=$type subtype=$subtype ${plain.size}B")
        when (type) {
            1 -> handleAuthCommand(fields, subtype)
            2 -> if (subtype == 1) handleBattery(fields)
            4 -> {
                val watchface = MiWearProto.embedded(fields, 6)
                if (subtype == 4) {
                    val status = watchface?.let { MiWearProto.varint(it, 5)?.toInt() } ?: -1
                    diag(
                        "RX watchface installStatus=$status " +
                            "(${MiBand8Support.miwearStatusName(status)})"
                    )
                    installStartDeferred?.complete(status)
                } else {
                    diag("RX watchface subtype=$subtype ack=${watchface?.let { MiWearProto.varint(it, 4) }}")
                }
            }
            8 -> if (subtype == 47) handleRealtimeStats(fields)
            18 -> if (subtype == 2) {
                val music = MiWearProto.embedded(fields, 20)
                val key = music?.let { MiWearProto.embedded(it, 2) }
                val keyValue = key?.let { MiWearProto.varint(it, 1)?.toInt() } ?: -1
                emit(BandEvent.Log("Watch media key $keyValue"))
            }
            22 -> if (subtype == 0) handleUploadAck(fields)
            7 -> {
                val notification = MiWearProto.embedded(fields, 9)
                when (subtype) {
                    MiWearNotification.SUBTYPE_DISMISS -> {
                        val dismissed = notification?.let { MiWearProto.embedded(it, 4) }
                            ?.let { MiWearProto.embedded(it, 1) }
                        val id = dismissed?.let { MiWearProto.varint(it, 1)?.toInt() } ?: -1
                        val packageName = dismissed?.let { MiWearProto.text(it, 2) }.orEmpty()
                        val key = dismissed?.let { MiWearProto.text(it, 4) }.orEmpty()
                        diag("RX band dismissed notification id=$id package=$packageName")
                        emit(BandEvent.NotificationDismissed(packageName, key, id, System.currentTimeMillis()))
                    }
                    MiWearNotification.SUBTYPE_CALL_REJECT ->
                        emit(BandEvent.CallAction(BandEvent.CallAction.REJECT))
                    MiWearNotification.SUBTYPE_CALL_IGNORE ->
                        emit(BandEvent.CallAction(BandEvent.CallAction.IGNORE))
                    MiWearNotification.SUBTYPE_OPEN_ON_PHONE -> {
                        // Notification.openOnPhone (field 2) is the NotificationId itself.
                        val opened = notification?.let { MiWearProto.embedded(it, 2) }
                        val id = opened?.let { MiWearProto.varint(it, 1)?.toInt() } ?: -1
                        val packageName = opened?.let { MiWearProto.text(it, 2) }.orEmpty()
                        emit(BandEvent.OpenOnPhone(packageName, id))
                    }
                    MiWearNotification.SUBTYPE_CALL_REPLY -> {
                        // Gadgetbridge CMD_CALL_REPLY_SEND: reject a ringing call with
                        // an SMS. Notification.notificationReply = {2: message, 4: number}.
                        val reply = MiWearNotification.parseCallReply(notification)
                        if (reply == null) {
                            emit(BandEvent.Log("Watch call SMS reply missing number or message"))
                            scope.launch {
                                sendCommandBytes(
                                    MiWearNotification.replyStatusCommand(false),
                                    "call reply status"
                                )
                            }
                        } else {
                            emit(
                                BandEvent.CallSmsReply(
                                    reply.number,
                                    reply.message,
                                    System.currentTimeMillis()
                                )
                            )
                        }
                    }
                    else -> emit(BandEvent.Log("Watch command type=7 subtype=$subtype"))
                }
            }
            else -> emit(BandEvent.Log("Command type=$type subtype=$subtype"))
        }
    }

    private fun handleAuthCommand(fields: List<FieldAlias>, subtype: Int) {
        val auth = MiWearProto.embedded(fields, 3)
        when (subtype) {
            26 -> {
                val watchNonce = auth?.let { MiWearProto.embedded(it, 31) }
                val nonce = watchNonce?.let { MiWearProto.bytes(it, 1) }
                pendingWatchHmac = watchNonce?.let { MiWearProto.bytes(it, 2) }
                if (nonce != null) watchNonceDeferred?.complete(nonce)
            }
            27 -> authOutcomeDeferred?.complete(true)
            5 -> {
                val status = auth?.let { MiWearProto.varint(it, 8)?.toInt() } ?: 0
                authOutcomeDeferred?.complete(status == 1)
            }
            else -> emit(BandEvent.Log("Unknown auth subtype $subtype"))
        }
    }

    private fun handleBattery(fields: List<FieldAlias>) {
        val system = MiWearProto.embedded(fields, 4) ?: return
        val power = MiWearProto.embedded(system, 2) ?: return
        val battery = MiWearProto.embedded(power, 1) ?: return
        val level = MiWearProto.varint(battery, 1)?.toInt() ?: return
        updateBattery(level)
    }

    private fun handleRealtimeStats(fields: List<FieldAlias>) {
        val health = MiWearProto.embedded(fields, 10) ?: return
        val stats = MiWearProto.embedded(health, 39) ?: return
        val now = System.currentTimeMillis()
        MiWearProto.varint(stats, 4)?.toInt()?.let { recordHeartRate(it, now) }
        MiWearProto.varint(stats, 1)?.toInt()?.let { steps ->
            _steps.update { (it + SamplePoint(now, steps)).takeLast(MAX_SAMPLES) }
            emit(BandEvent.StepSample(steps, now))
        }
    }

    private fun handleUploadAck(fields: List<FieldAlias>) {
        val dataUpload = MiWearProto.embedded(fields, 24) ?: return
        val ack = MiWearProto.embedded(dataUpload, 2) ?: return
        val parsed = UploadAck(
            chunkSize = MiWearProto.varint(ack, 5)?.toInt(),
            resumePosition = MiWearProto.varint(ack, 4)?.toInt() ?: 0,
            unknown2 = MiWearProto.varint(ack, 2)?.toInt() ?: 0
        )
        diag(
            "RX dataUploadAck unknown2=${parsed.unknown2} " +
                "resume=${parsed.resumePosition} chunkSize=${parsed.chunkSize}"
        )
        uploadAckDeferred?.complete(parsed)
    }

    private fun parseBatteryLevel(value: ByteArray) {
        if (value.isEmpty()) return
        updateBattery(value[0].toInt() and 0xFF)
    }

    private fun parseHeartRate(value: ByteArray) {
        if (value.size < 2) return
        val flags = value[0].toInt() and 0xFF
        val bpm = if (flags and 0x01 != 0 && value.size >= 3) {
            (value[1].toInt() and 0xFF) or ((value[2].toInt() and 0xFF) shl 8)
        } else value[1].toInt() and 0xFF
        recordHeartRate(bpm, System.currentTimeMillis())
    }

    private fun updateBattery(level: Int) {
        val percent = level.coerceIn(0, 100)
        _status.update { it.copy(batteryPercent = percent, lastSeenMs = System.currentTimeMillis()) }
        setConnectedUiMessage(percent)
        emit(BandEvent.Battery(percent, System.currentTimeMillis()))
    }

    private fun recordHeartRate(bpm: Int, timestamp: Long) {
        if (bpm <= 0 || bpm > 240) return
        _heartRate.update { (it + SamplePoint(timestamp, bpm)).takeLast(MAX_SAMPLES) }
        _status.update { it.copy(lastSeenMs = timestamp) }
        emit(BandEvent.HeartRateSample(bpm, timestamp))
    }

    @SuppressLint("MissingPermission")
    private fun startRssiPolling() {
        rssiJob?.cancel()
        rssiJob = scope.launch {
            while (isActive && _authenticated.value) {
                runCatching { gatt?.readRemoteRssi() }
                    .onFailure { emit(BandEvent.Log("RSSI read failed: ${it.message}")) }
                delay(RSSI_INTERVAL_MS)
            }
        }
    }

    /* ---------------- GATT helpers ---------------- */

    @SuppressLint("MissingPermission")
    private suspend fun requestMtu(g: BluetoothGatt) {
        val deferred = CompletableDeferred<Int>()
        mtuDeferred = deferred
        val requested = runCatching { g.requestMtu(512) }.getOrDefault(false)
        if (!requested) {
            mtuDeferred = null
            mtu = EXPECTED_MTU
            return
        }
        val negotiated = withTimeoutOrNull(MTU_TIMEOUT_MS) { deferred.await() }
        mtuDeferred = null
        mtu = negotiated ?: EXPECTED_MTU
    }

    /**
     * Subscribe to [characteristic] exactly like Gadgetbridge's builder
     * notify action: local notification on, CCCD (0x2902) written with
     * [BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE], and the
     * subscription only counts as done when onDescriptorWrite reports
     * GATT_SUCCESS for this characteristic. Returns false (with a diag
     * line) on any failure so callers never proceed half-subscribed.
     */
    @SuppressLint("MissingPermission")
    private suspend fun enableNotifications(
        g: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic
    ): Boolean {
        val label = shortUuid(characteristic.uuid)
        val enabled = runCatching { g.setCharacteristicNotification(characteristic, true) }.getOrDefault(false)
        if (!enabled) {
            diag("CCCD 0x$label setCharacteristicNotification=false")
            return false
        }
        val descriptor = characteristic.getDescriptor(MiWearProtocol.CCCD)
        if (descriptor == null) {
            diag("CCCD 0x$label missing 0x2902 descriptor")
            return false
        }
        diag("CCCD 0x$label writing ENABLE_NOTIFICATION_VALUE (01 00)")
        val deferred = CompletableDeferred<Int>()
        descriptorDeferred = deferred
        pendingDescriptorCharacteristic = characteristic.uuid
        val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching { g.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) }
                .getOrDefault(BluetoothGatt.GATT_FAILURE)
        } else {
            @Suppress("DEPRECATION")
            run {
                descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                if (runCatching { g.writeDescriptor(descriptor) }.getOrDefault(false)) {
                    BluetoothGatt.GATT_SUCCESS
                } else BluetoothGatt.GATT_FAILURE
            }
        }
        if (started != BluetoothGatt.GATT_SUCCESS) {
            descriptorDeferred = null
            pendingDescriptorCharacteristic = null
            diag("CCCD 0x$label descriptor write failed to start ($started)")
            return false
        }
        val status = withTimeoutOrNull(DESCRIPTOR_TIMEOUT_MS) { deferred.await() }
        descriptorDeferred = null
        pendingDescriptorCharacteristic = null
        diag("CCCD 0x$label subscribed, onDescriptorWrite status=${status ?: "timeout"}")
        return status == BluetoothGatt.GATT_SUCCESS
    }

    @SuppressLint("MissingPermission")
    private suspend fun rawWrite(
        g: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray
    ): Result<Int> = writeMutex.withLock {
        val deferred = CompletableDeferred<Int>()
        writeDeferred = deferred
        diag("TX 0x${shortUuid(characteristic.uuid)} ${value.size}B: ${hexPreview(value)}")
        val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching {
                g.writeCharacteristic(characteristic, value, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
            }.getOrDefault(BluetoothGatt.GATT_FAILURE)
        } else {
            @Suppress("DEPRECATION")
            run {
                characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                characteristic.value = value
                if (runCatching { g.writeCharacteristic(characteristic) }.getOrDefault(false)) {
                    BluetoothGatt.GATT_SUCCESS
                } else BluetoothGatt.GATT_FAILURE
            }
        }
        if (started != BluetoothGatt.GATT_SUCCESS) {
            writeDeferred = null
            return@withLock Result.failure(IllegalStateException("writeCharacteristic start failed ($started)"))
        }
        val status = withTimeoutOrNull(WRITE_TIMEOUT_MS) { deferred.await() }
        writeDeferred = null
        diag("TX result 0x${shortUuid(characteristic.uuid)} status=${status ?: "timeout"}")
        when {
            status == null -> Result.failure(IllegalStateException("GATT write timed out"))
            status != BluetoothGatt.GATT_SUCCESS -> Result.failure(IllegalStateException("GATT write status $status"))
            else -> Result.success(status)
        }
    }

    private fun scheduleReconnect() {
        if (!autoReconnect || paused || watch == null) return
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            repeat(MAX_RECONNECT_ATTEMPTS) { attempt ->
                if (!autoReconnect || paused) return@launch
                delay(RECONNECT_BASE_MS * (attempt + 1))
                emit(BandEvent.Log("Reconnect attempt ${attempt + 1}"))
                if (connect().isSuccess) return@launch
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun closeGatt() {
        _authenticated.value = false
        encryptionInitialized = false
        allChannels.forEach {
            it.pendingAck?.complete(false)
            it.pendingAck = null
            it.reset()
        }
        val current = gatt
        gatt = null
        if (current != null) {
            runCatching { current.disconnect() }
            runCatching { current.close() }
        }
        connectDeferred?.complete(false)
        authDeferred?.complete(false)
        watchNonceDeferred?.complete(ByteArray(0))
        authOutcomeDeferred?.complete(false)
        installStartDeferred?.complete(-1)
        uploadAckDeferred?.cancel()
    }

    private fun bluetoothAdapter(): BluetoothAdapter? =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
            ?: BluetoothAdapter.getDefaultAdapter()

    /* ---------------- state helpers ---------------- */

    private fun setUiState(
        message: String,
        mac: String = watch?.macAddress.orEmpty(),
        connected: Boolean = _status.value.connected,
        error: String = ""
    ) {
        _connectionUiState.update {
            it.copy(
                message = message, mac = mac, connected = connected,
                authenticated = _authenticated.value,
                batteryPercent = _status.value.batteryPercent,
                error = error
            )
        }
    }

    private fun setConnectedUiMessage(battery: Int = _status.value.batteryPercent) {
        val message = if (battery > 0) "Connected (Battery: $battery%)" else "Connected"
        _connectionUiState.update {
            it.copy(
                message = message, mac = watch?.macAddress.orEmpty(),
                connected = true, authenticated = true, batteryPercent = battery, error = ""
            )
        }
    }

    private fun setFlash(phase: String, progress: Float, message: String, sent: Int, total: Int, mac: String) {
        _flashProgress.update {
            it.copy(
                phase = phase, progress = progress.coerceIn(0f, 1f), message = message,
                mac = mac, bytesSent = sent, totalBytes = total
            )
        }
        _connectionUiState.update {
            it.copy(message = message, mac = mac, error = "")
        }
    }

    private fun emit(event: BandEvent) {
        _events.tryEmit(event)
    }

    private fun asciiSafe(text: String): String = MiBand8Support.asciiSafe(text)

    companion object {
        private const val TAG = "BandForgeBLE"

        val SERVICE: UUID = MiWearProtocol.SERVICE
        val COMMAND_READ: UUID = MiWearProtocol.COMMAND_READ
        val COMMAND_WRITE: UUID = MiWearProtocol.COMMAND_WRITE
        val ACTIVITY_DATA: UUID = MiWearProtocol.ACTIVITY_DATA
        val DATA_UPLOAD: UUID = MiWearProtocol.DATA_UPLOAD
        val CCCD: UUID = MiWearProtocol.CCCD
        val BATTERY_SERVICE: UUID = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")
        val BATTERY_LEVEL_CHARACTERISTIC: UUID = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb")
        val HEART_RATE_SERVICE: UUID = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
        val HEART_RATE_MEASUREMENT: UUID = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")

        const val GATT_133_MESSAGE: String =
            "GATT Error 133: Force-close Mi Fitness/Gadgetbridge and tap Retry"
        private const val TYPE_WATCHFACE = 16
        private const val DEFAULT_UPLOAD_CHUNK = 2048
        private const val MIN_UPLOAD_PART = 64
        private const val UPLOAD_PART_HEADER = 4
        private const val PART_ATTEMPTS = 3
        private const val EXPECTED_MTU = 247
        private const val MAX_SAMPLES = 120
        private const val MAX_RECONNECT_ATTEMPTS = 6
        private const val RSSI_INTERVAL_MS = 15_000L
        private const val RECONNECT_BASE_MS = 2_000L
        private const val CONNECT_TIMEOUT_MS = 20_000L
        private const val AUTH_TIMEOUT_MS = 25_000L
        private const val AUTH_FRAME_TIMEOUT_MS = 15_000L
        private const val INSTALL_TIMEOUT_MS = 30_000L
        private const val UPLOAD_ACK_TIMEOUT_MS = 30_000L
        private const val PACKET_ACK_TIMEOUT_MS = 15_000L
        private const val MTU_TIMEOUT_MS = 4_000L
        private const val DESCRIPTOR_TIMEOUT_MS = 3_000L
        private const val WRITE_TIMEOUT_MS = 8_000L
        private const val CHUNK_TIMEOUT_MS = 5_000L

        private val PAYLOAD_ACK = byteArrayOf(0, 0, 3, 0)

        private fun u16Le(value: Int): ByteArray = byteArrayOf(
            (value and 0xFF).toByte(), ((value shr 8) and 0xFF).toByte()
        )

        private fun putU16Le(target: ByteArray, offset: Int, value: Int) {
            target[offset] = (value and 0xFF).toByte()
            target[offset + 1] = ((value shr 8) and 0xFF).toByte()
        }

        private fun u16At(bytes: ByteArray, offset: Int): Int =
            (bytes[offset].toInt() and 0xFF) or ((bytes[offset + 1].toInt() and 0xFF) shl 8)

        private fun toHex(value: ByteArray): String =
            value.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
    }
}

/** Alias kept short for the protobuf field lists handled above. */
private typealias FieldAlias = MiWearProto.Field
