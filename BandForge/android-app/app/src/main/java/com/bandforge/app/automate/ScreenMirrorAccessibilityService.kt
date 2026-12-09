package com.bandforge.app.automate

import android.accessibilityservice.AccessibilityService
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.bandforge.app.BandForgeApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Accessibility service that mirrors the phone UI text to the band. The user enables it in
 * Settings -> Accessibility -> BandForge Screen Mirror. Captured text is pushed into the
 * repository's [com.bandforge.app.data.DefaultBandForgeRepository.screenSnapshot] so the BDFOS
 * screen-mirror app can render it.
 */
class ScreenMirrorAccessibilityService : AccessibilityService() {

    companion object {
        const val TAG = "ScreenMirrorService"
        const val PREFS = "bandforge_accessibility"
        const val KEY_ENABLED = "screen_mirror"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var mirroring = false

    override fun onServiceConnected() {
        super.onServiceConnected()
        mirroring = true
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, true).apply()
        Log.i(TAG, "Screen mirror accessibility service connected")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (!mirroring) return
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> {
                val text = extractText(event.source) ?: event.text.joinToString(" ").trim()
                if (text.isNotBlank()) {
                    scope.launch {
                        BandForgeApp.from(applicationContext).repository.screenSnapshot.update {
                            text.take(500)
                        }
                    }
                }
            }
        }
    }

    override fun onInterrupt() {
        Log.i(TAG, "Accessibility service interrupted")
    }

    override fun onDestroy() {
        mirroring = false
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, false).apply()
        scope.cancel()
        super.onDestroy()
        Log.i(TAG, "Screen mirror accessibility service destroyed")
    }

    private fun extractText(root: AccessibilityNodeInfo?): String? {
        val node = root ?: return null
        val builder = StringBuilder()
        extractTextRecursive(node, builder, 0)
        return builder.toString().trim().ifBlank { null }
    }

    private fun extractTextRecursive(node: AccessibilityNodeInfo, builder: StringBuilder, depth: Int) {
        if (depth > 10) return
        node.text?.let { builder.append(it).append(' ') }
        for (index in 0 until node.childCount) {
            node.getChild(index)?.let { extractTextRecursive(it, builder, depth + 1) }
        }
    }
}
