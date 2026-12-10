package com.bandforge.app.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.util.Log

/**
 * Receives BOOT_COMPLETED and MY_PACKAGE_REPLACED to restart the API server
 * if it was enabled before the reboot / update.
 *
 * Uses a tiny SharedPreferences mirror (written by BandForgePreferences) so it
 * can read the API config without suspending on DataStore before the process
 * is fully initialised.
 */
class BootReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "BootReceiver"
        const val PREFS_NAME = "bandforge_boot"
        const val KEY_API_ENABLED = "api_enabled"
        const val KEY_API_PORT = "api_port"
        const val KEY_API_KEY = "api_key"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            val prefs: SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val enabled = prefs.getBoolean(KEY_API_ENABLED, false)
            if (enabled) {
                val port = prefs.getInt(KEY_API_PORT, 8787)
                val key = prefs.getString(KEY_API_KEY, "") ?: ""
                if (key.isNotBlank()) {
                    Log.i(TAG, "Restarting API server on boot (port=$port)")
                    val serviceIntent = Intent(context, BandForgeApiService::class.java).apply {
                        this.action = BandForgeApiService.ACTION_START
                        putExtra(BandForgeApiService.EXTRA_PORT, port)
                        putExtra(BandForgeApiService.EXTRA_KEY, key)
                    }
                    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                        context.startForegroundService(serviceIntent)
                    } else {
                        context.startService(serviceIntent)
                    }
                } else {
                    Log.w(TAG, "API enabled but key missing, not starting server")
                }
            }
        }
    }
}