package com.bandforge.app.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.bandforge.app.model.AutomationRule
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.BandOutbox
import com.bandforge.app.model.CalendarDay
import com.bandforge.app.model.ChatThread
import com.bandforge.app.model.MailThread
import com.bandforge.app.model.Note
import com.bandforge.app.model.TaskItem
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.model.WeatherNow
import java.security.SecureRandom
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.bandForgeDataStore: DataStore<Preferences> by preferencesDataStore(name = "bandforge")

/**
 * Single DataStore for every non-secret document. Auth keys and OAuth tokens live in
 * [SecureStore] (Android Keystore backed); this store never receives them.
 */
class BandForgePreferences(private val context: Context) {

    private object Keys {
        val SETTINGS = stringPreferencesKey("settings_json")
        val DEVICE = stringPreferencesKey("device_json")
        val NOTES = stringPreferencesKey("notes_json")
        val OUTBOX = stringPreferencesKey("outbox_json")
        val RULES = stringPreferencesKey("rules_json")
        val MAIL = stringPreferencesKey("mail_json")
        val CHAT = stringPreferencesKey("chat_json")
        val TASKS = stringPreferencesKey("tasks_json")
        val CALENDAR = stringPreferencesKey("calendar_json")
        val WEATHER = stringPreferencesKey("weather_json")
        val GOOGLE_EMAIL = stringPreferencesKey("google_email")
        val API_KEY = stringPreferencesKey("api_key")
        val API_ENABLED = booleanPreferencesKey("api_enabled")
        val API_PORT = intPreferencesKey("api_port")
        val LAST_SYNC = longPreferencesKey("last_sync")
        val KEYBOARD_ID = intPreferencesKey("keyboard_id")
        val KEYBOARD_LABEL = stringPreferencesKey("keyboard_label")
        val TYPING_DRAFT = stringPreferencesKey("typing_draft")
        val BACKUP_LAST = longPreferencesKey("backup_last")
        val BACKUP_EXPORTED = longPreferencesKey("backup_exported")
        val BACKUP_IMPORTED = longPreferencesKey("backup_imported")
    }

    private val store: DataStore<Preferences> get() = context.bandForgeDataStore

    val settingsFlow: Flow<BandForgeSettings> =
        store.data.map { prefs ->
            prefs[Keys.SETTINGS]?.let(BandForgeJson::settingsFromJson) ?: BandForgeSettings()
        }

    val deviceFlow: Flow<WatchDevice?> =
        store.data.map { prefs ->
            prefs[Keys.DEVICE]?.let(BandForgeJson::deviceFromJson)
        }

    val notesFlow: Flow<List<Note>> =
        store.data.map { prefs -> prefs[Keys.NOTES]?.let(BandForgeJson::notesFromJson) ?: emptyList() }

    val outboxFlow: Flow<BandOutbox> =
        store.data.map { prefs ->
            prefs[Keys.OUTBOX]?.let(BandForgeJson::outboxFromJson) ?: BandOutbox()
        }

    val rulesFlow: Flow<List<AutomationRule>> =
        store.data.map { prefs -> prefs[Keys.RULES]?.let(BandForgeJson::rulesFromJson) ?: emptyList() }

    val mailFlow: Flow<List<MailThread>> =
        store.data.map { prefs -> prefs[Keys.MAIL]?.let(BandForgeJson::mailFromJson) ?: emptyList() }

    val chatFlow: Flow<List<ChatThread>> =
        store.data.map { prefs -> prefs[Keys.CHAT]?.let(BandForgeJson::chatFromJson) ?: emptyList() }

    val tasksFlow: Flow<List<TaskItem>> =
        store.data.map { prefs -> prefs[Keys.TASKS]?.let(BandForgeJson::tasksFromJson) ?: emptyList() }

    val calendarFlow: Flow<List<CalendarDay>> =
        store.data.map { prefs ->
            prefs[Keys.CALENDAR]?.let(BandForgeJson::calendarFromJson) ?: emptyList()
        }

    val weatherFlow: Flow<WeatherNow?> =
        store.data.map { prefs -> prefs[Keys.WEATHER]?.let(BandForgeJson::weatherFromJson) }

    val googleEmailFlow: Flow<String> =
        store.data.map { prefs -> prefs[Keys.GOOGLE_EMAIL] ?: "" }

    val apiEnabledFlow: Flow<Boolean> =
        store.data.map { prefs -> prefs[Keys.API_ENABLED] ?: false }

    val apiPortFlow: Flow<Int> =
        store.data.map { prefs -> prefs[Keys.API_PORT] ?: 8787 }

    val lastSyncFlow: Flow<Long> =
        store.data.map { prefs -> prefs[Keys.LAST_SYNC] ?: 0L }

    val keyboardLockFlow: Flow<Pair<Int, String>> =
        store.data.map { prefs ->
            (prefs[Keys.KEYBOARD_ID] ?: -1) to (prefs[Keys.KEYBOARD_LABEL] ?: "")
        }

    val backupLastFlow: Flow<Long> =
        store.data.map { prefs -> prefs[Keys.BACKUP_LAST] ?: 0L }

    val typingDraftFlow: Flow<String> =
        store.data.map { prefs -> prefs[Keys.TYPING_DRAFT] ?: "" }

    val apiKeyFlow: Flow<String> =
        store.data.map { prefs -> prefs[Keys.API_KEY] ?: "" }

    val backupExportFlow: Flow<Long> =
        store.data.map { prefs -> prefs[Keys.BACKUP_EXPORTED] ?: 0L }

    val backupImportFlow: Flow<Long> =
        store.data.map { prefs -> prefs[Keys.BACKUP_IMPORTED] ?: 0L }

    suspend fun currentSettings(): BandForgeSettings = settingsFlow.first()

    suspend fun saveSettings(settings: BandForgeSettings) {
        store.edit { prefs -> prefs[Keys.SETTINGS] = BandForgeJson.settingsToJson(settings) }
    }

    suspend fun saveDevice(device: WatchDevice?) {
        store.edit { prefs ->
            if (device == null) prefs.remove(Keys.DEVICE)
            else prefs[Keys.DEVICE] = BandForgeJson.deviceToJson(device)
        }
    }

    suspend fun saveNotes(notes: List<Note>) {
        store.edit { prefs -> prefs[Keys.NOTES] = BandForgeJson.notesToJson(notes) }
    }

    suspend fun saveOutbox(outbox: BandOutbox) {
        store.edit { prefs -> prefs[Keys.OUTBOX] = BandForgeJson.outboxToJson(outbox) }
    }

    suspend fun saveRules(rules: List<AutomationRule>) {
        store.edit { prefs -> prefs[Keys.RULES] = BandForgeJson.rulesToJson(rules) }
    }

    suspend fun saveMail(threads: List<MailThread>) {
        store.edit { prefs -> prefs[Keys.MAIL] = BandForgeJson.mailToJson(threads) }
    }

    suspend fun saveChat(threads: List<ChatThread>) {
        store.edit { prefs -> prefs[Keys.CHAT] = BandForgeJson.chatToJson(threads) }
    }

    suspend fun saveTasks(tasks: List<TaskItem>) {
        store.edit { prefs -> prefs[Keys.TASKS] = BandForgeJson.tasksToJson(tasks) }
    }

    suspend fun saveCalendar(days: List<CalendarDay>) {
        store.edit { prefs -> prefs[Keys.CALENDAR] = BandForgeJson.calendarToJson(days) }
    }

    suspend fun saveWeather(weather: WeatherNow) {
        store.edit { prefs -> prefs[Keys.WEATHER] = BandForgeJson.weatherToJson(weather) }
    }

    suspend fun saveGoogleEmail(email: String) {
        store.edit { prefs -> prefs[Keys.GOOGLE_EMAIL] = email }
    }

    suspend fun saveLastSync(timestampMs: Long) {
        store.edit { prefs -> prefs[Keys.LAST_SYNC] = timestampMs }
    }

    suspend fun saveBackupTimestamp(timestampMs: Long) {
        store.edit { prefs -> prefs[Keys.BACKUP_LAST] = timestampMs }
    }

    suspend fun saveBackupExported(timestampMs: Long) {
        store.edit { prefs ->
            prefs[Keys.BACKUP_EXPORTED] = timestampMs
            prefs[Keys.BACKUP_LAST] = timestampMs
        }
    }

    suspend fun saveBackupImported(timestampMs: Long) {
        store.edit { prefs ->
            prefs[Keys.BACKUP_IMPORTED] = timestampMs
            prefs[Keys.BACKUP_LAST] = timestampMs
        }
    }

    suspend fun saveTypingDraft(draft: String) {
        store.edit { prefs -> prefs[Keys.TYPING_DRAFT] = draft }
    }

    suspend fun saveKeyboardLock(deviceId: Int, label: String) {
        store.edit { prefs ->
            prefs[Keys.KEYBOARD_ID] = deviceId
            prefs[Keys.KEYBOARD_LABEL] = label
        }
    }

    suspend fun clearKeyboardLock() {
        store.edit { prefs ->
            prefs.remove(Keys.KEYBOARD_ID)
            prefs.remove(Keys.KEYBOARD_LABEL)
        }
    }

    suspend fun readApiKey(): String {
        val existing = store.data.first()[Keys.API_KEY].orEmpty()
        if (existing.isNotBlank()) return existing
        val generated = generateApiKey()
        store.edit { prefs -> prefs[Keys.API_KEY] = generated }
        mirrorBootState(enabled = store.data.first()[Keys.API_ENABLED] ?: false, port = store.data.first()[Keys.API_PORT] ?: 8787, key = generated)
        return generated
    }

    /** Per-MAC BDFOS flash flag, scoped to an asset hash so a rebuilt OS reinstalls once. */
    suspend fun isOsFlashed(macAddress: String, assetHash: String): Boolean {
        val key = booleanPreferencesKey(flashKey(macAddress, assetHash))
        return store.data.first()[key] ?: false
    }

    suspend fun markOsFlashed(macAddress: String, assetHash: String) {
        val key = booleanPreferencesKey(flashKey(macAddress, assetHash))
        store.edit { prefs -> prefs[key] = true }
    }

    fun osFlashedFlow(macAddress: String, assetHash: String): Flow<Boolean> {
        val key = booleanPreferencesKey(flashKey(macAddress, assetHash))
        return store.data.map { prefs -> prefs[key] ?: false }
    }

    private fun flashKey(macAddress: String, assetHash: String): String =
        OS_FLASH_PREFIX + normalizeMac(macAddress) + "_" + assetHash.lowercase().take(16)

    private fun normalizeMac(macAddress: String): String =
        macAddress.lowercase().replace(":", "").replace("-", "")

    suspend fun saveApiState(enabled: Boolean, port: Int, key: String) {
        store.edit { prefs ->
            prefs[Keys.API_ENABLED] = enabled
            prefs[Keys.API_PORT] = port
            prefs[Keys.API_KEY] = key
        }
        mirrorBootState(enabled, port, key)
    }

    /**
     * BootReceiver cannot suspend on DataStore before the process is fully up, so the API
     * configuration is mirrored into a tiny plain pref file. It contains no auth key.
     */
    private fun mirrorBootState(enabled: Boolean, port: Int, key: String) {
        context.getSharedPreferences(BOOT_PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(BOOT_API_ENABLED, enabled)
            .putInt(BOOT_API_PORT, port)
            .putString(BOOT_API_KEY, key)
            .apply()
    }

    companion object {
        const val BOOT_PREFS = "bandforge_boot"
        const val BOOT_API_ENABLED = "api_enabled"
        const val BOOT_API_PORT = "api_port"
        const val BOOT_API_KEY = "api_key"
        const val OS_FLASH_PREFIX = "bdf_flashed_"

        fun generateApiKey(): String {
            val bytes = ByteArray(24)
            SecureRandom().nextBytes(bytes)
            val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
            val builder = StringBuilder("BF-")
            for (byte in bytes) {
                builder.append(alphabet[(byte.toInt() and 0xFF) % alphabet.length])
            }
            return builder.toString()
        }
    }
}
