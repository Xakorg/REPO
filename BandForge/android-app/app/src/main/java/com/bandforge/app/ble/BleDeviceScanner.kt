package com.bandforge.app.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** One discovered (or bonded) band shown by the pairing / scan UI. */
data class ScannedBand(
    val name: String,
    val macAddress: String,
    val rssi: Int,
    val bonded: Boolean,
    val isMiBand8: Boolean,
    val lastSeenMs: Long = 0L
) {
    val displayName: String get() = name.ifBlank { "Mi Band 8" }
    val signalBars: Int
        get() = when {
            rssi >= -60 -> 4
            rssi >= -70 -> 3
            rssi >= -80 -> 2
            rssi >= -90 -> 1
            else -> 0
        }
}

/**
 * Live Mi Band 8 discovery: bonded devices are seeded immediately, then a
 * LOW_LATENCY LE scan streams neighbours in. Results are deduped by MAC,
 * filtered to Mi Band 8 advertisements (name or 0xFE95 service) unless the
 * "show all" toggle is on, and carry live RSSI. Every failure path surfaces
 * through [statusMessage] / the returned [Result]; nothing is swallowed.
 */
class BleDeviceScanner(private val context: Context) {

    private val adapter: BluetoothAdapter? =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    private val main = Handler(Looper.getMainLooper())
    private val found = LinkedHashMap<String, ScannedBand>()
    private var showAll = false

    private val _devices = MutableStateFlow<List<ScannedBand>>(emptyList())
    val devices: StateFlow<List<ScannedBand>> = _devices.asStateFlow()

    private val _scanning = MutableStateFlow(false)
    val scanning: StateFlow<Boolean> = _scanning.asStateFlow()

    private val _statusMessage = MutableStateFlow("")
    val statusMessage: StateFlow<String> = _statusMessage.asStateFlow()

    private val stopRunnable = Runnable { stop() }

    private val callback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) = handleResult(result)

        override fun onBatchScanResults(results: MutableList<ScanResult>) {
            results.forEach { handleResult(it) }
        }

        override fun onScanFailed(errorCode: Int) {
            _scanning.value = false
            _statusMessage.value = "Bluetooth scan failed (code $errorCode). Move closer and retry."
        }
    }

    @SuppressLint("MissingPermission")
    fun start(showAllDevices: Boolean = false): Result<Unit> {
        val problem = BlePermissionHelper.readinessProblem(context)
        if (problem != null) {
            _statusMessage.value = problem
            return Result.failure(IllegalStateException(problem))
        }
        val bluetooth = adapter ?: return Result.failure(
            IllegalStateException("This device has no Bluetooth adapter").also {
                _statusMessage.value = it.message ?: "No Bluetooth adapter"
            }
        )
        showAll = showAllDevices
        seedBonded()
        if (_scanning.value) return Result.success(Unit)
        val scanner = bluetooth.bluetoothLeScanner
        if (scanner == null) {
            _statusMessage.value = "Bluetooth LE scanner unavailable on this device"
            return Result.failure(IllegalStateException("Bluetooth LE scanner unavailable"))
        }
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        return try {
            scanner.startScan(null, settings, callback)
            _scanning.value = true
            _statusMessage.value = "Scanning for Mi Band 8 watches..."
            main.removeCallbacks(stopRunnable)
            main.postDelayed(stopRunnable, SCAN_WINDOW_MS)
            Result.success(Unit)
        } catch (error: SecurityException) {
            _statusMessage.value = "Bluetooth permission was revoked during scan"
            Result.failure(error)
        } catch (error: Exception) {
            _statusMessage.value = "Bluetooth scan failed: ${error.message}"
            Result.failure(error)
        }
    }

    @SuppressLint("MissingPermission")
    fun stop() {
        main.removeCallbacks(stopRunnable)
        if (!_scanning.value) return
        _scanning.value = false
        runCatching { adapter?.bluetoothLeScanner?.stopScan(callback) }
            .onFailure { _statusMessage.value = "Stop scan failed: ${it.message}" }
        if (_devices.value.isEmpty()) {
            _statusMessage.value = "No Mi Band 8 found. Wake the band and retry."
        } else {
            _statusMessage.value = "Scan finished: ${_devices.value.size} device(s)"
        }
    }

    fun release() {
        stop()
        found.clear()
        _devices.value = emptyList()
    }

    /** Direct-by-MAC handle for a sleeping/display-off band. */
    @SuppressLint("MissingPermission")
    fun remoteDevice(macAddress: String): BluetoothDevice? {
        val bluetooth = adapter ?: return null
        return runCatching { bluetooth.getRemoteDevice(macAddress.trim().uppercase()) }
            .getOrElse { error ->
                _statusMessage.value = "Invalid band MAC $macAddress: ${error.message}"
                null
            }
    }

    @SuppressLint("MissingPermission")
    fun bondedDevices(): List<ScannedBand> {
        val bluetooth = adapter ?: return emptyList()
        val bonded = runCatching { bluetooth.bondedDevices.orEmpty() }.getOrElse {
            _statusMessage.value = "Bonded devices unavailable: ${it.message}"
            emptySet()
        }
        return bonded.mapNotNull { device ->
            val mac = device.address?.uppercase() ?: return@mapNotNull null
            val name = runCatching { device.name.orEmpty() }.getOrDefault("")
            ScannedBand(
                name = name,
                macAddress = mac,
                rssi = BONDED_RSSI,
                bonded = true,
                isMiBand8 = isMiBand8Name(name),
                lastSeenMs = System.currentTimeMillis()
            )
        }
    }

    @SuppressLint("MissingPermission")
    private fun seedBonded() {
        found.clear()
        for (band in bondedDevices()) {
            if (showAll || band.isMiBand8) found[band.macAddress] = band
        }
        publish()
    }

    @SuppressLint("MissingPermission")
    private fun handleResult(result: ScanResult) {
        if (!_scanning.value) return
        val mac = result.device.address?.uppercase() ?: return
        val name = runCatching { result.device.name.orEmpty() }.getOrDefault("")
        val isBand = isMiBand8Name(name) || advertisesMiService(result)
        if (!showAll && !isBand) return
        val previous = found[mac]
        found[mac] = ScannedBand(
            name = name.ifBlank { previous?.name.orEmpty() },
            macAddress = mac,
            rssi = result.rssi,
            bonded = previous?.bonded ?: runCatching {
                result.device.bondState == BluetoothDevice.BOND_BONDED
            }.getOrDefault(false),
            isMiBand8 = isBand || (previous?.isMiBand8 == true),
            lastSeenMs = System.currentTimeMillis()
        )
        publish()
    }

    @SuppressLint("MissingPermission")
    private fun advertisesMiService(result: ScanResult): Boolean {
        val record = result.scanRecord ?: return false
        if (record.serviceUuids.orEmpty().any { it.uuid == MiWearProtocol.SERVICE }) return true
        return record.serviceData.orEmpty().keys.any { it == MiWearProtocol.SERVICE }
    }

    private fun publish() {
        _devices.update { found.values.sortedByDescending { it.signalBars } }
    }

    companion object {
        private const val SCAN_WINDOW_MS = 20_000L
        private const val BONDED_RSSI = -55

        fun isMiBand8Name(name: String): Boolean {
            val upper = name.uppercase()
            return upper.contains("XIAOMI SMART BAND 8") ||
                upper.contains("MI BAND 8") ||
                upper == "M66" ||
                upper.startsWith("M66")
        }
    }
}
