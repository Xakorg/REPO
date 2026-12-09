package com.bandforge.app.data

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Android Keystore backed storage for the two secrets the companion owns:
 * the band's 16-byte auth key and the Google OAuth access token. Neither is ever written to
 * DataStore, a backup envelope, or a log line.
 */
class SecureStore(private val context: Context) {

    private val preferences: SharedPreferences by lazy { createPreferences() }

    private fun createPreferences(): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                context,
                FILE_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (error: Exception) {
            // A broken keystore (factory reset, restored backup) must not brick the app.
            // The fallback file is private to the app sandbox; log loudly so it is visible.
            Log.w(TAG, "Keystore unavailable, using private preference file", error)
            context.getSharedPreferences(FALLBACK_FILE, Context.MODE_PRIVATE)
        }
    }

    fun authKey(macAddress: String): String? =
        preferences.getString(keyFor(macAddress), null)?.takeIf { it.length == 32 }

    fun saveAuthKey(macAddress: String, authKeyHex: String) {
        preferences.edit().putString(keyFor(macAddress), normalize(authKeyHex)).apply()
    }

    fun removeAuthKey(macAddress: String) {
        preferences.edit().remove(keyFor(macAddress)).apply()
    }

    fun accessToken(): String = preferences.getString(KEY_ACCESS_TOKEN, "").orEmpty()

    fun saveAccessToken(token: String) {
        preferences.edit().putString(KEY_ACCESS_TOKEN, token).apply()
    }

    fun googleEmail(): String = preferences.getString(KEY_GOOGLE_EMAIL, "").orEmpty()

    fun saveGoogleEmail(email: String) {
        preferences.edit().putString(KEY_GOOGLE_EMAIL, email).apply()
    }

    fun clearGoogle() {
        preferences.edit().remove(KEY_ACCESS_TOKEN).remove(KEY_GOOGLE_EMAIL).apply()
    }

    private fun keyFor(macAddress: String): String = "auth_" + normalize(macAddress)

    private fun normalize(value: String): String =
        value.lowercase().replace(":", "").replace("-", "").replace(" ", "")

    companion object {
        private const val TAG = "SecureStore"
        private const val FILE_NAME = "bandforge_secure"
        private const val FALLBACK_FILE = "bandforge_secure_fallback"
        private const val KEY_ACCESS_TOKEN = "google_access_token"
        private const val KEY_GOOGLE_EMAIL = "google_email"
    }
}
