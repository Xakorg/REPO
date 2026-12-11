package com.bandforge.app.service

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/**
 * One nearby Bluetooth LE device as the pairing flow presents it.
 */
data class NearbyBand(
    val name: String,
    val address: String,
    val rssi: Int,
    val bonded: Boolean
) {
    /** 1..4 bars derived from RSSI, used by the live MAC picker. */
    val signalBars: Int
        get() = when {
            rssi >= -60 -> 4
            rssi >= -70 -> 3
            rssi >= -80 -> 2
            else -> 1
        }

    val displayName: String
        get() = name.ifBlank { "Mi Band 8" }
}

/**
 * Real BLE discovery for the onboarding / add-watch MAC picker.
 *
 * Wraps [BluetoothAdapter.getBluetoothLeScanner] and seeds the list with already-bonded
 * devices so a band paired by Mi Fitness shows up even when it is not advertising right now.
 * The scanner never asks for permissions itself: the Compose layer requests
 * BLUETOOTH_SCAN / BLUETOOTH_CONNECT (or ACCESS_FINE_LOCATION below API 31) first and calls
 * [hasScanPermission] to decide whether to start.
 */
class NearbyBandScanner(private val context: Context) {

    interface Listener {
        fun onBand(band: NearbyBand)
        fun onStatus(message: String)
        fun onFinished()
    }

    private val adapter: BluetoothAdapter? =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    private val main = Handler(Looper.getMainLooper())
    private val found = LinkedHashMap<String, NearbyBand>()
    private var listener: Listener? = null
    private var scanning = false
    private val timeout = Runnable { stop() }

    private val callback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            handleResult(result)
        }

        override fun onBatchScanResults(results: MutableList<ScanResult>) {
            results.forEach { handleResult(it) }
        }

        override fun onScanFailed(errorCode: Int) {
            scanning = false
            listener?.onStatus("Bluetooth scan failed (code $errorCode). Move closer and retry.")
            listener?.onFinished()
        }
    }

    fun bluetoothEnabled(): Boolean = adapter?.isEnabled == true

    fun hasScanPermission(): Boolean {
        val permission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Manifest.permission.BLUETOOTH_SCAN
        } else {
            Manifest.permission.ACCESS_FINE_LOCATION
        }
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

    @SuppressLint("MissingPermission")
    fun start(listener: Listener) {
        this.listener = listener
        if (!hasScanPermission()) {
            listener.onStatus("Bluetooth scan permission is not granted")
            listener.onFinished()
            return
        }
        val bluetooth = adapter
        if (bluetooth == null) {
            listener.onStatus("This phone has no Bluetooth adapter")
            listener.onFinished()
            return
        }
        if (!bluetooth.isEnabled) {
            listener.onStatus("Bluetooth is turned off")
            listener.onFinished()
            return
        }
        if (scanning) return
        found.clear()
        scanning = true

        runCatching {
            bluetooth.bondedDevices.orEmpty().forEach { device ->
                val name = device.name.orEmpty()
                if (name.isNotBlank()) {
                    val band = NearbyBand(name, device.address, -55, true)
                    found[band.address] = band
                    listener.onBand(band)
                }
            }
        }.onFailure { listener.onStatus("Bonded devices unavailable: ${it.message}") }

        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        try {
            bluetooth.bluetoothLeScanner?.startScan(null, settings, callback)
            listener.onStatus("Scanning for nearby watches and keyboards. Tap your band when it appears.")
            main.removeCallbacks(timeout)
            main.postDelayed(timeout, SCAN_WINDOW_MS)
        } catch (error: SecurityException) {
            scanning = false
            listener.onStatus("Bluetooth permission was revoked")
            listener.onFinished()
        }
    }

    @SuppressLint("MissingPermission")
    fun stop() {
        main.removeCallbacks(timeout)
        if (!scanning) return
        scanning = false
        runCatching { adapter?.bluetoothLeScanner?.stopScan(callback) }
        listener?.onFinished()
    }

    fun release() {
        stop()
        listener = null
    }

    @SuppressLint("MissingPermission")
    private fun handleResult(result: ScanResult) {
        if (!scanning) return
        val address = result.device.address ?: return
        val name = runCatching { result.device.name.orEmpty() }.getOrDefault("")
        val existing = found[address]
        if (existing != null && existing.name.isNotBlank() && name.isBlank()) {
            found[address] = existing.copy(rssi = result.rssi)
        } else {
            found[address] = NearbyBand(
                name = name.ifBlank { existing?.name.orEmpty() },
                address = address,
                rssi = result.rssi,
                bonded = runCatching { result.device.bondState == android.bluetooth.BluetoothDevice.BOND_BONDED }
                    .getOrDefault(false)
            )
        }
        found[address]?.let { listener?.onBand(it) }
    }

    companion object {
        private const val SCAN_WINDOW_MS = 15_000L
    }
}
