package com.bandforge.app.ble

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/**
 * Runtime-permission and Bluetooth-adapter gate for the MiWear stack.
 *
 * Android 12+ needs BLUETOOTH_SCAN / BLUETOOTH_CONNECT (plus
 * POST_NOTIFICATIONS for the flash progress notification); Android 11 and
 * below needs ACCESS_FINE_LOCATION for scanning. Nothing here swallows a
 * SecurityException: callers get an explicit missing-permission list or a
 * [Result] failure with a human-readable message they can surface in
 * [ConnectionUiState].
 */
object BlePermissionHelper {

    /** Permissions that must be requested at runtime on this Android version. */
    fun requiredPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.POST_NOTIFICATIONS
            )
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }

    /** Permissions required specifically before scanning / connecting GATT. */
    fun connectPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }

    fun missingPermissions(context: Context, permissions: Array<String> = requiredPermissions()): List<String> =
        permissions.filter {
            ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
        }

    fun hasAllPermissions(context: Context, permissions: Array<String> = requiredPermissions()): Boolean =
        missingPermissions(context, permissions).isEmpty()

    fun hasConnectPermissions(context: Context): Boolean =
        missingPermissions(context, connectPermissions()).isEmpty()

    /**
     * Requests [permissions] through [activity]. Returns immediately; the
     * result arrives through the platform permission callback. A missing
     * Activity (for example when only an application context is available)
     * is reported as a failure instead of being silently ignored, so the UI
     * can fall back to its own composable launcher.
     */
    fun requestPermissions(
        activity: Activity?,
        permissions: Array<String> = requiredPermissions(),
        requestCode: Int = REQUEST_CODE
    ): Result<Unit> {
        val missing = permissions.filter {
            activity == null ||
                ContextCompat.checkSelfPermission(activity, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) return Result.success(Unit)
        if (activity == null) {
            return Result.failure(
                IllegalStateException(
                    "Bluetooth permissions not granted (${missing.joinToString()}); " +
                        "request them from an Activity before connecting"
                )
            )
        }
        ActivityCompat.requestPermissions(activity, missing.toTypedArray(), requestCode)
        return Result.success(Unit)
    }

    fun bluetoothAdapter(context: Context): BluetoothAdapter? =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    fun isBluetoothEnabled(context: Context): Boolean = bluetoothAdapter(context)?.isEnabled == true

    fun hasBluetoothAdapter(context: Context): Boolean = bluetoothAdapter(context) != null

    /** Intent that opens system Bluetooth settings so the user can enable the radio. */
    fun enableBluetoothIntent(): Intent =
        Intent(Settings.ACTION_BLUETOOTH_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    /**
     * Gate result shared by the scanner and the connection manager.
     * Returns null when everything is ready, otherwise the exact,
     * user-facing problem.
     */
    fun readinessProblem(context: Context): String? {
        val adapter = bluetoothAdapter(context) ?: return "This device has no Bluetooth adapter"
        if (!adapter.isEnabled) return "Bluetooth is turned off"
        val missing = missingPermissions(context, connectPermissions())
        if (missing.isNotEmpty()) {
            return "Bluetooth permission not granted: ${missing.joinToString { shortName(it) }}"
        }
        return null
    }

    fun shortName(permission: String): String = permission.substringAfterLast('.')

    const val REQUEST_CODE: Int = 4701
}
