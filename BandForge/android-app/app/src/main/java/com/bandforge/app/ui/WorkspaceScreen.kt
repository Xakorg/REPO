package com.bandforge.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.ScreenHeader
import com.bandforge.app.ui.theme.TextSecondary

/**
 * Bottom bar tabs, exactly the approved five: Home, Watch Apps, Notify,
 * Activity, Account. Watch Apps is its own tab because it is the BFOS control
 * plane, not a store shelf.
 */
enum class WorkspaceTab(val label: String, val icon: ImageVector) {
    HOME("Home", Icons.Filled.Home),
    APPS("Watch Apps", Icons.Filled.GridView),
    NOTIFY("Notify", Icons.Filled.Notifications),
    ACTIVITY("Activity", Icons.Filled.Favorite),
    ACCOUNT("Account", Icons.Filled.Person)
}

/**
 * Full-screen surfaces that live inside a tab but need the whole viewport
 * (the store grid, settings and automations). They share the same header with a
 * back arrow instead of pulling in a second navigation stack.
 */
private enum class WorkspaceOverlay(
    val title: String,
    val subtitle: String
) {
    STORE("Watchfaces & store", "BandForge Store, AmazfitWatchFaces, BandBBS"),
    NOTIFY_APPS("Notification apps", "Allow, silence or block any installed app"),
    SETTINGS("Settings & sync", "Weather, calendar, API server and backup"),
    AUTOMATE("Automations", "Gestures, webhooks, keywords and MQTT")
}

/**
 * WorkspaceScreen is the shell shown after tapping a watch in the device picker.
 *
 * - Top-left back arrow returns to "Your Devices", or closes an overlay first.
 * - Bottom NavigationBar hosts the five approved tabs.
 * - Overlays (store, settings, automations) replace the tab body and keep the bar
 *   so a tab tap always gets the user back to a primary surface.
 */
@Composable
fun WorkspaceScreen(
    repository: DefaultBandForgeRepository,
    onBackToDevices: () -> Unit
) {
    var currentTab by remember { mutableStateOf(WorkspaceTab.HOME) }
    var overlay by remember { mutableStateOf<WorkspaceOverlay?>(null) }

    Scaffold(
        topBar = {
            ScreenHeader(
                title = overlay?.title ?: currentTab.label,
                subtitle = overlay?.subtitle ?: "Mi Band 8 workspace",
                onBack = if (overlay != null) {
                    { overlay = null }
                } else {
                    onBackToDevices
                }
            )
        },
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceVariant) {
                WorkspaceTab.entries.forEach { tab ->
                    NavigationBarItem(
                        selected = currentTab == tab && overlay == null,
                        onClick = {
                            overlay = null
                            currentTab = tab
                        },
                        icon = { Icon(tab.icon, contentDescription = tab.label) },
                        label = {
                            Text(
                                text = tab.label,
                                style = MaterialTheme.typography.labelSmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.primary,
                            selectedTextColor = MaterialTheme.colorScheme.primary,
                            unselectedIconColor = TextSecondary,
                            unselectedTextColor = TextSecondary,
                            indicatorColor = MaterialTheme.colorScheme.primaryContainer
                        )
                    )
                }
            }
        }
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            when {
                overlay == WorkspaceOverlay.STORE -> AppsHubScreen(repository)
                overlay == WorkspaceOverlay.NOTIFY_APPS -> NotificationAppsScreen(repository)
                overlay == WorkspaceOverlay.SETTINGS -> SyncAndSettingsScreen(repository)
                overlay == WorkspaceOverlay.AUTOMATE -> AutomateScreen(repository)
                currentTab == WorkspaceTab.HOME -> HomeDashboardScreen(repository)
                currentTab == WorkspaceTab.APPS -> WatchAppsScreen(
                    repository = repository,
                    onOpenStore = { overlay = WorkspaceOverlay.STORE }
                )
                currentTab == WorkspaceTab.NOTIFY -> NotifyAndMailScreen(
                    repository = repository,
                    onOpenAppRules = { overlay = WorkspaceOverlay.NOTIFY_APPS }
                )
                currentTab == WorkspaceTab.ACTIVITY -> ActivityScreen(repository)
                else -> AccountScreen(
                    repository = repository,
                    onOpenSettings = { overlay = WorkspaceOverlay.SETTINGS },
                    onOpenAutomate = { overlay = WorkspaceOverlay.AUTOMATE },
                    onManageDevices = onBackToDevices
                )
            }
        }
    }
}
