package com.bandforge.app.service

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * A mini-app offered by the BandForge OS catalog. The byte budget is the slice of the
 * 10,087-byte JavaScript slot the app is designed to occupy; the live meter in the Apps tab
 * reads the real packed size from MiBand8Support instead of trusting these numbers.
 */
data class BandForgeMiniApp(
    val id: String,
    val name: String,
    val description: String,
    val slotBudgetBytes: Int,
    val bundledInBdfos: Boolean
)

/**
 * Persisted catalog choices owned by the Apps tab.
 *
 * Pinning is a phone-side preference: it decides which mini-apps the user wants installed and
 * is included in backups through BandForgePreferences only when the OS packer learns to read it.
 * Until then the Apps tab reports that honestly and never claims a pin rewrote the watch slot.
 * Full-Watch Replacement Mode is also persisted here; the workspace applies it on connect by
 * re-flashing the bundled BDFOS so watch faces and local bins are overwritten by BandForge OS.
 */
class AppCatalogStore(context: Context) {

    private val prefs = context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private val _pinned = MutableStateFlow(loadPinned())
    val pinned: StateFlow<Set<String>> = _pinned.asStateFlow()

    private val _replacementMode = MutableStateFlow(prefs.getBoolean(KEY_REPLACEMENT, false))
    val replacementMode: StateFlow<Boolean> = _replacementMode.asStateFlow()

    fun isPinned(id: String): Boolean = _pinned.value.contains(id)

    /** @return the new pinned state. */
    fun togglePin(id: String): Boolean {
        val next = _pinned.value.toMutableSet()
        val pinnedNow = if (next.contains(id)) {
            next.remove(id)
            false
        } else {
            next.add(id)
            true
        }
        _pinned.value = next
        prefs.edit().putStringSet(KEY_PINNED, next).apply()
        return pinnedNow
    }

    fun setPinned(id: String, pinned: Boolean) {
        val next = _pinned.value.toMutableSet()
        if (pinned) next.add(id) else next.remove(id)
        _pinned.value = next
        prefs.edit().putStringSet(KEY_PINNED, next).apply()
    }

    fun setReplacementMode(enabled: Boolean) {
        _replacementMode.value = enabled
        prefs.edit().putBoolean(KEY_REPLACEMENT, enabled).apply()
    }

    private fun loadPinned(): Set<String> =
        prefs.getStringSet(KEY_PINNED, emptySet())?.toSet() ?: emptySet()

    companion object {
        private const val PREFS_NAME = "bandforge_app_catalog"
        private const val KEY_PINNED = "pinned_ids"
        private const val KEY_REPLACEMENT = "full_watch_replacement"

        /** The seven offline mini-apps named in the product brief. */
        val CATALOG: List<BandForgeMiniApp> = listOf(
            BandForgeMiniApp(
                id = "notes",
                name = "BandForge Notes",
                description = "Pinned notes and outbox drafts",
                slotBudgetBytes = 940,
                bundledInBdfos = true
            ),
            BandForgeMiniApp(
                id = "islam",
                name = "BandForge Islam + Full Quran",
                description = "Salah cards and the 114-surah offline bundle",
                slotBudgetBytes = 3120,
                bundledInBdfos = false
            ),
            BandForgeMiniApp(
                id = "weather",
                name = "BandForge Weather",
                description = "Open-Meteo current conditions",
                slotBudgetBytes = 620,
                bundledInBdfos = true
            ),
            BandForgeMiniApp(
                id = "football",
                name = "BandForge Football",
                description = "Fixture and score cards",
                slotBudgetBytes = 780,
                bundledInBdfos = false
            ),
            BandForgeMiniApp(
                id = "tasks",
                name = "BandForge Tasks",
                description = "Google Tasks with watch-side completion",
                slotBudgetBytes = 860,
                bundledInBdfos = true
            ),
            BandForgeMiniApp(
                id = "calendar",
                name = "BandForge Calendar",
                description = "Three-level Google Calendar sync",
                slotBudgetBytes = 940,
                bundledInBdfos = true
            ),
            BandForgeMiniApp(
                id = "games",
                name = "BandForge Games Arcade",
                description = "Clicker and jump mini-games",
                slotBudgetBytes = 1240,
                bundledInBdfos = false
            )
        )
    }
}
