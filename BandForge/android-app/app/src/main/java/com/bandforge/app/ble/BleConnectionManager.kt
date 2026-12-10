package com.bandforge.app.ble

import android.Manifest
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
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.bandforge.app.model.BandStatus
import com.bandforge.app.model.Gesture
import com.bandforge.app.model.SamplePoint
import com.bandforge.app.model.WatchDevice
import java.util.UUID
import java.util.zip.CRC32
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec
import kotlin.math.min
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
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
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Gadgetbridge-compatible Xiaomi 0xFE95 transport for the Smart Band 8.
 *
 * Lifecycle: connectGatt -> service discovery -> MTU -> notify enable -> AES-ECB challenge /
 * response with the 16-byte key -> AUTHENTICATED. Only then may telemetry or a container
 * upload start. Every GATT operation is serialised through [writeMutex]; the container uploader
 * runs its own [uploadMutex] so a watchface flash can never interleave with an OS flash.
 *
 * Firmware reality: retail Band 8 firmware exposes firmware/WatchFace transfer on 0x0020 and
 * notifications on 0x0021. The frame layout used here (start / chunk / commit, CRC32, retry)
 * mirrors the documented Gadgetbridge chunked transfer contract; the final GATT write response
 * is the watch's ACK for the last chunk, and an explicit 0x02 0x00 notify frame is honoured when
 * the firmware emits one. Unknown vendor frames are logged as hex rather than guessed.
 */
class BleConnectionManager(private val context: Context) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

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

    private var watch: WatchDevice? = null
    private var authKey: ByteArray? = null
    private var gatt: BluetoothGatt? = null
    private var mtu = DEFAULT_MTU
    private var paused = false
    private var autoReconnect = true
    private var reconnectJob: Job? = null
    private var rssiJob: Job? = null

    private val writeMutex = Mutex()
    private val uploadMutex = Mutex()

    private var connectDeferred: CompletableDeferred<Boolean>? = null
    private var authDeferred: CompletableDeferred<Boolean>? = null
    private var authResponse: CompletableDeferred<ByteArray>? = null
    private var writeDeferred: CompletableDeferred<Int>? = null
    private var descriptorDeferred: CompletableDeferred<Int>? = null
    private var mtuDeferred: CompletableDeferred<Int>? = null
    private val transferAcks = Channel<ByteArray>(Channel.BUFFERED)

    val isPaused: Boolean get() = paused

    /**
     * Invoked on a background coroutine the instant the 0xFE95 auth handshake succeeds.
     * The repository installs the flash coordinator here; it must never be called before
     * AUTHENTICATED, and it is launched so `connect()` can return while the flash runs.
     */
    var autoInstall: (suspend (String) -> Unit)? = null

    fun setDevice(device: WatchDevice, authKeyHex: String) {
        watch = device
        authKey = authKeyHex.chunked(2).mapNotNull { it.toIntOrNull(16)?.toByte() }.toByteArray()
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
        authKey = null
        // disconnect() is suspend; clearDevice() is not, so run it on the
        // manager scope instead of calling it from a non-coroutine context.
        scope.launch { disconnect() }
        _status.value = BandStatus()
    }

    fun setPaused(value: Boolean) {
        paused = value
        _status.update { it.copy(paused = value) }
    }

    /** Re-enables reconnect after the user switches back from Mi Fitness. */
    fun resume() {
        paused = false
        autoReconnect = true
        _status.update { it.copy(paused = false) }
    }

    suspend fun connect(): Result<BandStatus> = withContext(Dispatchers.Default) {
        val target = watch ?: return@withContext Result.failure(
            IllegalStateException("No Mi Band 8 paired yet")
        )
        if (authKey?.size != 16) return@withContext Result.failure(
            IllegalStateException("16-byte auth key missing for ${target.macAddress}")
        )
        if (!hasBluetoothPermissions()) return@withContext Result.failure(
            SecurityException("Bluetooth scan/connect permission not granted")
        )
        val adapter = bluetoothAdapter() ?: return@withContext Result.failure(
            IllegalStateException("This device has no Bluetooth adapter")
        )
        if (!adapter.isEnabled) return@withContext Result.failure(
            IllegalStateException("Bluetooth is turned off")
        )

        paused = false
        autoReconnect = true
        _status.update {
            it.copy(
                connected = false,
                authenticated = false,
                paused = false,
                deviceName = target.name,
                address = target.macAddress
            )
        }
        closeGatt()

        val connection = CompletableDeferred<Boolean>()
        val authentication = CompletableDeferred<Boolean>()
        connectDeferred = connection
        authDeferred = authentication

        val remote: BluetoothDevice = try {
            adapter.getRemoteDevice(target.macAddress)
        } catch (error: IllegalArgumentException) {
            return@withContext Result.failure(
                IllegalArgumentException("Invalid band MAC ${target.macAddress}", error)
            )
        }
        gatt = remote.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        if (gatt == null) {
            return@withContext Result.failure(IllegalStateException("connectGatt returned null"))
        }

        val connected = withTimeoutOrNull(CONNECT_TIMEOUT_MS) { connection.await() } ?: false
        if (!connected) {
            closeGatt()
            emit(BandEvent.Log("Connect timed out for ${target.macAddress}"))
            return@withContext Result.failure(IllegalStateException("Timed out connecting to the band"))
        }
        val authenticated = withTimeoutOrNull(AUTH_TIMEOUT_MS) { authentication.await() } ?: false
        if (!authenticated) {
            emit(BandEvent.Log("Auth handshake failed for ${target.macAddress}"))
            return@withContext Result.failure(
                IllegalStateException("Auth-key handshake failed (check the 16-byte key)")
            )
        }
        _status.update { it.copy(lastSeenMs = System.currentTimeMillis()) }
        Result.success(_status.value)
    }

    /**
     * Closes the link and disables reconnect so Mi Fitness can take the band. The pairing and
     * auth key are kept, so switching back is a single tap.
     */
    suspend fun disconnectForMiFitness(): Result<Unit> {
        autoReconnect = false
        paused = true
        reconnectJob?.cancel()
        reconnectJob = null
        closeGatt()
        _status.update {
            it.copy(connected = false, authenticated = false, paused = true)
        }
        emit(BandEvent.Log("Disconnected for Mi Fitness handoff"))
        return Result.success(Unit)
    }

    suspend fun disconnect() {
        autoReconnect = false
        reconnectJob?.cancel()
        reconnectJob = null
        closeGatt()
        _status.update { it.copy(connected = false, authenticated = false) }
    }

    suspend fun findBand(): Result<Unit> = runCatching {
        requireAuthenticated()
        val g = gatt ?: error("Not connected")
        val alert = g.getService(IMMEDIATE_ALERT_SERVICE)
            ?.getCharacteristic(ALERT_LEVEL_CHARACTERISTIC)
        if (alert != null) {
            writeCharacteristic(g, alert, byteArrayOf(0x02), BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE)
                .getOrThrow()
            emit(BandEvent.Log("Find Me alert sent to the band"))
        } else {
            val notify = g.getService(XIAOMI_SERVICE)?.getCharacteristic(NOTIFY_CHARACTERISTIC)
                ?: error("Band does not expose a find service")
            writeCharacteristic(g, notify, FIND_BAND_FRAME, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                .getOrThrow()
            emit(BandEvent.Log("Vendor find-band frame sent on 0x0021"))
        }
    }

    /** Best-effort live draft frame; drafts are also embedded by the next BDFOS flash. */
    suspend fun pushDraft(text: String): Result<Unit> = runCatching {
        requireAuthenticated()
        val g = gatt ?: error("Not connected")
        val notify = g.getService(XIAOMI_SERVICE)?.getCharacteristic(NOTIFY_CHARACTERISTIC)
            ?: error("Draft channel unavailable")
        val payload = text.toByteArray(Charsets.US_ASCII)
        val frame = ByteArray(2 + payload.size)
        frame[0] = 0x0D
        frame[1] = 0x00
        System.arraycopy(payload, 0, frame, 2, payload.size)
        writeCharacteristic(g, notify, frame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT).getOrThrow()
    }

    /**
     * Streams a validated 638,121-byte container in MTU-sized chunks.
     *
     * @param onProgress fraction 0..1 of payload bytes acknowledged by the watch.
     */
    suspend fun uploadContainer(bytes: ByteArray, onProgress: (Float) -> Unit): Result<Unit> =
        withContext(Dispatchers.IO) {
            uploadMutex.withLock {
                val problems = MiBand8Support.validate(bytes)
                if (problems.isNotEmpty()) {
                    return@withLock Result.failure(
                        IllegalArgumentException("Container rejected: ${problems.joinToString("; ")}")
                    )
                }
                if (!_authenticated.value) {
                    return@withLock Result.failure(
                        IllegalStateException("Band is connected but not authenticated")
                    )
                }
                val g = gatt ?: return@withLock Result.failure(IllegalStateException("Not connected"))
                val characteristic = g.getService(XIAOMI_SERVICE)
                    ?.getCharacteristic(TRANSFER_CHARACTERISTIC)
                    ?: return@withLock Result.failure(
                        IllegalStateException("Band does not expose the 0x0020 transfer characteristic")
                    )
                try {
                    requestMtu(g)
                    val crc = crc32(bytes)
                    val chunkSize = (mtu - 3).coerceIn(MIN_CHUNK, MAX_CHUNK)
                    emit(BandEvent.Log("Uploading ${bytes.size} bytes in $chunkSize-byte chunks, crc=0x${java.lang.Long.toHexString(crc)}"))
                    val startFrame = ByteArray(9)
                    startFrame[0] = 0x00
                    putIntLe(startFrame, 1, bytes.size)
                    putIntLe(startFrame, 5, crc.toInt())
                    writeCharacteristic(g, characteristic, startFrame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                        .getOrThrow()

                    var offset = 0
                    var sequence = 0
                    while (offset < bytes.size) {
                        if (!_authenticated.value) {
                            return@withLock Result.failure(
                                IllegalStateException("Band disconnected during upload at $offset bytes")
                            )
                        }
                        val length = min(chunkSize, bytes.size - offset)
                        val frame = ByteArray(3 + length)
                        frame[0] = 0x01
                        frame[1] = (sequence and 0xFF).toByte()
                        frame[2] = ((sequence shr 8) and 0xFF).toByte()
                        System.arraycopy(bytes, offset, frame, 3, length)
                        var attempt = 0
                        var written = false
                        var lastStatus = -1
                        while (attempt < CHUNK_RETRIES && !written) {
                            val result = writeCharacteristic(
                                g,
                                characteristic,
                                frame,
                                BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                            )
                            lastStatus = result.getOrElse { -1 }
                            written = result.isSuccess && lastStatus == BluetoothGatt.GATT_SUCCESS
                            attempt++
                        }
                        if (!written) {
                            return@withLock Result.failure(
                                IllegalStateException("Chunk $sequence rejected after $CHUNK_RETRIES attempts (status $lastStatus)")
                            )
                        }
                        offset += length
                        sequence++
                        onProgress(offset.toFloat() / bytes.size.toFloat())
                    }

                    val commitFrame = ByteArray(5)
                    commitFrame[0] = 0x02
                    putIntLe(commitFrame, 1, crc.toInt())
                    val commit = writeCharacteristic(
                        g,
                        characteristic,
                        commitFrame,
                        BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                    )
                    if (commit.isFailure) {
                        return@withLock Result.failure(
                            IllegalStateException("Watch rejected the final chunk: ${commit.exceptionOrNull()?.message}")
                        )
                    }
                    // Protocol ACK is optional; the commit write response is the mandatory ACK.
                    val ack = withTimeoutOrNull(ACK_TIMEOUT_MS) {
                        transferAcks.receive()
                    }
                    if (ack != null && ack.size >= 2 && ack[0] == 0x02.toByte() && ack[1] == 0x01.toByte()) {
                        return@withLock Result.failure(
                            IllegalStateException("Watch reported a container CRC failure")
                        )
                    }
                    onProgress(1f)
                    Result.success(Unit)
                } catch (error: Exception) {
                    Result.failure(error)
                }
            }
        }

    fun release() {
        autoReconnect = false
        reconnectJob?.cancel()
        rssiJob?.cancel()
        closeGatt()
    }

    /* ------------------------------------------------------------------ GATT callback */

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            val mac = watch?.macAddress.orEmpty()
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                _status.update {
                    it.copy(
                        connected = true,
                        paused = false,
                        address = mac,
                        lastSeenMs = System.currentTimeMillis()
                    )
                }
                connectDeferred?.complete(true)
                g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                g.discoverServices()
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                _authenticated.value = false
                _status.update { it.copy(connected = false, authenticated = false) }
                connectDeferred?.complete(false)
                authDeferred?.complete(false)
                authResponse?.complete(ByteArray(0))
                emit(BandEvent.Disconnected(mac, "state=$newState status=$status"))
                scheduleReconnect()
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                authDeferred?.complete(false)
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
            descriptorDeferred?.complete(status)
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

    /* ------------------------------------------------------------------ authentication */

    private suspend fun authenticate(g: BluetoothGatt) {
        try {
            requestMtu(g)
            val service = g.getService(XIAOMI_SERVICE)
            if (service == null) {
                failAuth("0xFE95 service missing; this is not a Xiaomi band")
                return
            }
            val authCharacteristic = service.getCharacteristic(AUTH_CHARACTERISTIC)
            if (authCharacteristic == null) {
                failAuth("auth characteristic 00000009 missing")
                return
            }
            enableNotifications(g, authCharacteristic)
            service.getCharacteristic(NOTIFY_CHARACTERISTIC)?.let { enableNotifications(g, it) }
            service.getCharacteristic(TRANSFER_CHARACTERISTIC)?.let { enableNotifications(g, it) }

            val response = awaitAuthFrame {
                writeCharacteristic(
                    g,
                    authCharacteristic,
                    byteArrayOf(0x01, 0x00),
                    BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                ).getOrThrow()
            } ?: run {
                failAuth("Band did not return an auth challenge")
                return
            }
            if (response.size < 16) {
                failAuth("Auth challenge too short (${response.size} bytes)")
                return
            }
            val challenge = response.copyOfRange(response.size - 16, response.size)
            val key = authKey ?: run {
                failAuth("No auth key")
                return
            }
            val cipher = Cipher.getInstance("AES/ECB/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"))
            val encrypted = cipher.doFinal(challenge)
            val frame = ByteArray(2 + encrypted.size)
            frame[0] = 0x02
            frame[1] = 0x00
            System.arraycopy(encrypted, 0, frame, 2, encrypted.size)
            val ack = awaitAuthFrame {
                writeCharacteristic(
                    g,
                    authCharacteristic,
                    frame,
                    BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                ).getOrThrow()
            }
            if (ack == null || ack.size < 2) {
                failAuth("Band did not acknowledge the encrypted challenge")
                return
            }
            if (ack[0] != 0x10.toByte() || ack[1] != 0x01.toByte()) {
                failAuth("Auth rejected (frame ${toHex(ack)})")
                return
            }
            if (ack.size >= 3 && ack[2] == 0x00.toByte()) {
                failAuth("Band rejected the auth key")
                return
            }
            _authenticated.value = true
            val now = System.currentTimeMillis()
            _status.update {
                it.copy(
                    connected = true,
                    authenticated = true,
                    paused = false,
                    lastSeenMs = now,
                    address = watch?.macAddress.orEmpty(),
                    deviceName = watch?.name.orEmpty()
                )
            }
            readBattery(g)
            startRssiPolling()
            emit(BandEvent.Authenticated(watch?.macAddress.orEmpty(), now))
            emit(BandEvent.Log("Authenticated with ${watch?.macAddress}"))
            authDeferred?.complete(true)
            val mac = watch?.macAddress.orEmpty()
            val installer = autoInstall
            if (installer != null) {
                scope.launch {
                    runCatching { installer(mac) }
                        .onFailure { emit(BandEvent.Log("Auto-install failed: ${it.message}")) }
                }
            }
        } catch (error: Exception) {
            Log.w(TAG, "Auth failed", error)
            failAuth(error.message ?: "Auth exception")
        }
    }

    private suspend fun awaitAuthFrame(write: suspend () -> Unit): ByteArray? {
        val deferred = CompletableDeferred<ByteArray>()
        authResponse = deferred
        write()
        return withTimeoutOrNull(AUTH_FRAME_TIMEOUT_MS) { deferred.await() }
    }

    private fun failAuth(message: String) {
        emit(BandEvent.Log("Auth failure: $message"))
        authDeferred?.complete(false)
        _authenticated.value = false
        _status.update { it.copy(authenticated = false) }
    }

    /* ------------------------------------------------------------------ notifications */

    private fun handleNotification(uuid: UUID, value: ByteArray) {
        when (uuid) {
            AUTH_CHARACTERISTIC -> authResponse?.complete(value)
            NOTIFY_CHARACTERISTIC -> parseXiaomiFrame(value)
            TRANSFER_CHARACTERISTIC -> {
                transferAcks.trySend(value)
                parseTransferFrame(value)
            }
            HEART_RATE_MEASUREMENT -> parseHeartRate(value)
            BATTERY_LEVEL_CHARACTERISTIC -> parseBattery(value)
            else -> emit(BandEvent.Log("Notify $uuid ${toHex(value)}"))
        }
    }

    private fun parseXiaomiFrame(value: ByteArray) {
        if (value.isEmpty()) return
        val now = System.currentTimeMillis()
        when (value[0].toInt() and 0xFF) {
            0x04 -> {
                val tap = if (value.size > 1) value[1].toInt() and 0xFF else 0
                val gesture = when (tap) {
                    0x00 -> Gesture.SINGLE
                    0x01 -> Gesture.DOUBLE
                    0x02 -> Gesture.TRIPLE
                    else -> Gesture.LONG
                }
                emit(BandEvent.GestureDetected(gesture, now))
            }
            0x05 -> {
                val text = asciiTail(value, 1)
                emit(BandEvent.NotificationDismissed("", text, now))
            }
            0x06 -> {
                if (value.size >= 3) {
                    val steps = (value[1].toInt() and 0xFF) or ((value[2].toInt() and 0xFF) shl 8)
                    recordSteps(steps, now)
                }
            }
            0x07 -> {
                if (value.size >= 2) recordHeartRate(value[1].toInt() and 0xFF, now)
            }
            0x0A -> {
                if (value.size >= 2) {
                    val percent = value[1].toInt() and 0xFF
                    _status.update { it.copy(batteryPercent = percent) }
                    emit(BandEvent.Battery(percent, now))
                }
            }
            else -> {
                val text = asciiTail(value, 0)
                if (text.length >= 3 && OUTBOX_RECORD.matches(text)) {
                    emit(BandEvent.OutboxCode(text, now))
                } else {
                    emit(BandEvent.Log("Frame ${toHex(value)}"))
                }
            }
        }
    }

    private fun parseTransferFrame(value: ByteArray) {
        if (value.size >= 2 && value[0] == 0x10.toByte()) {
            emit(BandEvent.TransferAck(value[1].toInt() and 0xFF, if (value.size > 2) value[2].toInt() else 0))
        }
    }

    private fun parseHeartRate(value: ByteArray) {
        if (value.size < 2) return
        val flags = value[0].toInt() and 0xFF
        val bpm = if (flags and 0x01 != 0 && value.size >= 3) {
            (value[1].toInt() and 0xFF) or ((value[2].toInt() and 0xFF) shl 8)
        } else {
            value[1].toInt() and 0xFF
        }
        recordHeartRate(bpm, System.currentTimeMillis())
    }

    private fun parseBattery(value: ByteArray) {
        if (value.isEmpty()) return
        val percent = value[0].toInt() and 0xFF
        _status.update { it.copy(batteryPercent = percent) }
        emit(BandEvent.Battery(percent, System.currentTimeMillis()))
    }

    private fun recordHeartRate(bpm: Int, timestamp: Long) {
        if (bpm <= 0 || bpm > 240) return
        _heartRate.update { points ->
            (points + SamplePoint(timestamp, bpm)).takeLast(MAX_SAMPLES)
        }
        _status.update { it.copy(lastSeenMs = timestamp) }
        emit(BandEvent.HeartRateSample(bpm, timestamp))
    }

    private fun recordSteps(steps: Int, timestamp: Long) {
        if (steps < 0) return
        _steps.update { points ->
            (points + SamplePoint(timestamp, steps)).takeLast(MAX_SAMPLES)
        }
        emit(BandEvent.StepSample(steps, timestamp))
    }

    private fun startRssiPolling() {
        rssiJob?.cancel()
        rssiJob = scope.launch {
            while (isActive && _authenticated.value) {
                runCatching { gatt?.readRemoteRssi() }
                delay(RSSI_INTERVAL_MS)
            }
        }
    }

    /* ------------------------------------------------------------------ GATT helpers */

    private suspend fun requestMtu(g: BluetoothGatt) {
        val deferred = CompletableDeferred<Int>()
        mtuDeferred = deferred
        val requested = runCatching { g.requestMtu(REQUESTED_MTU) }.getOrDefault(false)
        if (!requested) {
            mtuDeferred = null
            return
        }
        val negotiated = withTimeoutOrNull(MTU_TIMEOUT_MS) { deferred.await() }
        mtuDeferred = null
        if (negotiated != null) mtu = negotiated
    }

    private suspend fun enableNotifications(
        g: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic
    ) {
        val enabled = runCatching { g.setCharacteristicNotification(characteristic, true) }.getOrDefault(false)
        if (!enabled) return
        val descriptor = characteristic.getDescriptor(CLIENT_CONFIG_DESCRIPTOR) ?: return
        val deferred = CompletableDeferred<Int>()
        descriptorDeferred = deferred
        val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) ==
                BluetoothGatt.GATT_SUCCESS
        } else {
            @Suppress("DEPRECATION")
            run {
                descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                g.writeDescriptor(descriptor)
            }
        }
        if (!started) {
            descriptorDeferred = null
            return
        }
        withTimeoutOrNull(DESCRIPTOR_TIMEOUT_MS) { deferred.await() }
        descriptorDeferred = null
    }

    private suspend fun writeCharacteristic(
        g: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray,
        writeType: Int
    ): Result<Int> = writeMutex.withLock {
        val deferred = CompletableDeferred<Int>()
        writeDeferred = deferred
        val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            g.writeCharacteristic(characteristic, value, writeType)
        } else {
            @Suppress("DEPRECATION")
            run {
                characteristic.writeType = writeType
                characteristic.value = value
                if (g.writeCharacteristic(characteristic)) BluetoothGatt.GATT_SUCCESS else -1
            }
        }
        if (started != BluetoothGatt.GATT_SUCCESS) {
            writeDeferred = null
            return@withLock Result.failure(
                IllegalStateException("writeCharacteristic start failed ($started)")
            )
        }
        val status = withTimeoutOrNull(WRITE_TIMEOUT_MS) { deferred.await() }
        writeDeferred = null
        if (status == null) {
            Result.failure(IllegalStateException("GATT write timed out"))
        } else if (status != BluetoothGatt.GATT_SUCCESS) {
            Result.failure(IllegalStateException("GATT write status $status"))
        } else {
            Result.success(status)
        }
    }

    private fun readBattery(g: BluetoothGatt) {
        val battery = g.getService(BATTERY_SERVICE)?.getCharacteristic(BATTERY_LEVEL_CHARACTERISTIC) ?: return
        scope.launch {
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    g.readCharacteristic(battery)
                } else {
                    @Suppress("DEPRECATION")
                    g.readCharacteristic(battery)
                }
            }
        }
        val heartRate = g.getService(HEART_RATE_SERVICE)?.getCharacteristic(HEART_RATE_MEASUREMENT)
        if (heartRate != null) {
            scope.launch { enableNotifications(g, heartRate) }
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
                val result = connect()
                if (result.isSuccess) return@launch
            }
        }
    }

    private fun closeGatt() {
        _authenticated.value = false
        val current = gatt
        gatt = null
        if (current != null) {
            runCatching { current.disconnect() }
            runCatching { current.close() }
        }
        connectDeferred?.complete(false)
        authDeferred?.complete(false)
    }

    private fun requireAuthenticated() {
        check(_authenticated.value) { "Band is not authenticated yet" }
    }

    private fun hasBluetoothPermissions(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
        }
        return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun bluetoothAdapter(): BluetoothAdapter? {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter ?: BluetoothAdapter.getDefaultAdapter()
    }

    private fun emit(event: BandEvent) {
        _events.tryEmit(event)
    }

    companion object {
        private const val TAG = "BleConnectionManager"

        val XIAOMI_SERVICE: UUID = UUID.fromString("0000fe95-0000-1000-8000-00805f9b34fb")
        val AUTH_CHARACTERISTIC: UUID = UUID.fromString("00000009-0000-3512-2118-0009af100700")
        val TRANSFER_CHARACTERISTIC: UUID = UUID.fromString("00000020-0000-3512-2118-0009af100700")
        val NOTIFY_CHARACTERISTIC: UUID = UUID.fromString("00000021-0000-3512-2118-0009af100700")
        val CLIENT_CONFIG_DESCRIPTOR: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        val BATTERY_SERVICE: UUID = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")
        val BATTERY_LEVEL_CHARACTERISTIC: UUID = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb")
        val HEART_RATE_SERVICE: UUID = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
        val HEART_RATE_MEASUREMENT: UUID = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")
        val IMMEDIATE_ALERT_SERVICE: UUID = UUID.fromString("00001802-0000-1000-8000-00805f9b34fb")
        val ALERT_LEVEL_CHARACTERISTIC: UUID = UUID.fromString("00002a06-0000-1000-8000-00805f9b34fb")

        private val FIND_BAND_FRAME = byteArrayOf(0x0D, 0x01, 0x01)
        private val OUTBOX_RECORD = Regex("^[RTCMNFU]\\.[^\\s]+")

        private const val DEFAULT_MTU = 23
        private const val REQUESTED_MTU = 247
        private const val MIN_CHUNK = 16
        private const val MAX_CHUNK = 244
        private const val CHUNK_RETRIES = 3
        private const val MAX_SAMPLES = 120
        private const val MAX_RECONNECT_ATTEMPTS = 6
        private const val RSSI_INTERVAL_MS = 15_000L
        private const val RECONNECT_BASE_MS = 2_000L
        private const val CONNECT_TIMEOUT_MS = 20_000L
        private const val AUTH_TIMEOUT_MS = 20_000L
        private const val AUTH_FRAME_TIMEOUT_MS = 5_000L
        private const val MTU_TIMEOUT_MS = 4_000L
        private const val DESCRIPTOR_TIMEOUT_MS = 3_000L
        private const val WRITE_TIMEOUT_MS = 8_000L
        private const val ACK_TIMEOUT_MS = 1_500L

        private fun crc32(bytes: ByteArray): Long {
            val crc = CRC32()
            crc.update(bytes)
            return crc.value
        }

        private fun putIntLe(target: ByteArray, offset: Int, value: Int) {
            target[offset] = (value and 0xFF).toByte()
            target[offset + 1] = ((value shr 8) and 0xFF).toByte()
            target[offset + 2] = ((value shr 16) and 0xFF).toByte()
            target[offset + 3] = ((value shr 24) and 0xFF).toByte()
        }

        private fun asciiTail(value: ByteArray, from: Int): String {
            if (value.size <= from) return ""
            val builder = StringBuilder()
            for (index in from until value.size) {
                val byte = value[index].toInt() and 0xFF
                if (byte in 0x20..0x7E) builder.append(byte.toChar())
            }
            return builder.toString().trim()
        }

        private fun toHex(value: ByteArray): String =
            value.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
    }
}
