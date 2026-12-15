package com.bandforge.app

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.ui.AddWatchScreen
import com.bandforge.app.ui.DevicePickerScreen
import com.bandforge.app.ui.OnboardingScreen
import com.bandforge.app.ui.WorkspaceScreen
import com.bandforge.app.ui.theme.BandForgeTheme
import kotlinx.coroutines.launch

/**
 * Single-activity host.
 *
 * Flow: onboarding (when required) -> device picker -> per-watch workspace.
 * The top back arrow in the workspace returns to the picker; system back does the same.
 * Deep link bandforge://install refreshes the BandForge Store catalogue.
 * Physical keyboards locked to the band relay straight to the watch draft.
 */
class MainActivity : ComponentActivity() {

    private val repository: DefaultBandForgeRepository by lazy {
        (application as BandForgeApp).repository
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            BandForgeTheme {
                BandForgeRoot(repository)
            }
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    /* dispatchKeyEvent is @RestrictTo(LIBRARY_GROUP_PREFIX) in androidx.activity, but
     * overriding it is the documented Activity contract and the only way to see every
     * KeyEvent (down + up) before Compose consumes it for the keyboard relay. */
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        val relay = repository.keyboardRelay
        if (relay.boundDevice() != -1 && relay.handleKeyEvent(event)) {
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun handleIntent(intent: Intent) {
        if (intent.action == Intent.ACTION_VIEW) {
            intent.data?.let { uri ->
                if (uri.scheme == "bandforge" && uri.host == "install") {
                    lifecycleScope.launch { repository.refreshStore() }
                }
            }
        }
    }
}

@Composable
fun BandForgeRoot(repository: DefaultBandForgeRepository) {
    val onboarding by repository.onboarding.collectAsState()
    val devices by repository.devices.collectAsState()
    var selected by remember { mutableStateOf<WatchDevice?>(null) }
    var adding by remember { mutableStateOf(false) }

    androidx.compose.foundation.layout.Box(
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
    ) {
        when {
            onboarding.required -> OnboardingScreen(
                repository = repository,
                onFinished = { selected = null; adding = false }
            )
            selected != null -> {
                BackHandler { selected = null }
                WorkspaceScreen(repository = repository, onBackToDevices = { selected = null })
            }
            adding -> {
                BackHandler { adding = false }
                AddWatchScreen(
                    repository = repository,
                    onBack = { adding = false },
                    onPaired = { mac ->
                        adding = false
                        selected = devices.firstOrNull { it.macAddress.equals(mac, ignoreCase = true) }
                            ?: devices.firstOrNull()
                    }
                )
            }
            else -> DevicePickerScreen(
                repository = repository,
                onOpenWatch = { device -> selected = device },
                onAddWatch = { adding = true }
            )
        }
    }
}
