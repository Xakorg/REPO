package com.bandforge.app.notify

import android.content.Context

/**
 * Per-sender vibration patterns for the Vibration Studio.
 *
 * Each sender maps to one pattern: durations in ms alternating pause and buzz,
 * for example [0, 120, 80, 120]. Patterns persist in SharedPreferences so they
 * survive restarts and are read by NotificationRelayService when a notification
 * from that sender arrives. A sender with no pattern triggers the default buzz.
 */
class VibrationStudioStore(context: Context) {

    private val prefs = context.applicationContext
        .getSharedPreferences("bandforge_vibration_studio", Context.MODE_PRIVATE)

    private val _patterns = mutableMapOf<String, List<Long>>()

    init {
        prefs.all.forEach { (key, value) ->
            if (key.startsWith(PREFIX) && value is String && value.isNotBlank()) {
                val pattern = value.split(",").mapNotNull { it.trim().toLongOrNull() }
                if (pattern.isNotEmpty()) _patterns[key.removePrefix(PREFIX)] = pattern
            }
        }
    }

    val patterns: Map<String, List<Long>>
        get() = _patterns.toMutableMap()

    fun setPattern(senderId: String, pattern: List<Long>) {
        _patterns[senderId] = pattern
        prefs.edit().putString(PREFIX + senderId, pattern.joinToString(",")).apply()
    }

    fun getPattern(senderId: String): List<Long> = _patterns.getOrDefault(senderId, emptyList())

    fun clearPattern(senderId: String) {
        _patterns.remove(senderId)
        prefs.edit().remove(PREFIX + senderId).apply()
    }

    companion object {
        const val CHANNEL_ID = "bandforge_vibration_studio"
        private const val PREFIX = "pattern_"
    }
}
