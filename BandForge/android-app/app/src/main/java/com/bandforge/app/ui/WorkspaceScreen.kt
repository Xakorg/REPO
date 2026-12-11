package com.bandforge.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.Sync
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
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.ScreenHeader
import com.bandforge.app.ui.theme.TextSecondary

enum class WorkspaceTab(val route: String, val label: String, val icon: ImageVector) {
    HOME("home", "Home", Icons.Filled.Home),
    APPS("apps", "Apps", Icons.Filled.Layers),
    NOTIFY("notify", "Notify & Mail", Icons.Filled.Mail),
    AUTOMATE("automate", "Automate", Icons.Filled.AutoAwesome),
    SYNC("sync", "Sync & API", Icons.Filled.Sync)
}

/**
 * WorkspaceScreen is the 5-tab shell shown after tapping a watch in the device picker.
 *
 * - Top-left back arrow returns to "Your Devices".
 * - Bottom NavigationBar: Home, Apps, Notify & Mail, Automate, Sync & API.
 * - Each tab is a full-screen composable hosted below the header, no nested NavHost
 *   required; tab state is a simple `remember` so configuration changes do not lose place.
 */
@Composable
fun WorkspaceScreen(
    repository: DefaultBandForgeRepository,
    onBackToDevices: () -> Unit
) {
    var currentTab by remember { mutableStateOf(WorkspaceTab.HOME) }

    Scaffold(
        topBar = {
            ScreenHeader(
                title = when (currentTab) {
                    WorkspaceTab.HOME -> "Home"
                    WorkspaceTab.APPS -> "Apps"
                    WorkspaceTab.NOTIFY -> "Notify & Mail"
                    WorkspaceTab.AUTOMATE -> "Automate"
                    WorkspaceTab.SYNC -> "Sync & API"
                },
                subtitle = "Mi Band 8 workspace",
                onBack = onBackToDevices
            )
        },
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceVariant) {
                WorkspaceTab.entries.forEach { tab ->
                    NavigationBarItem(
                        selected = currentTab == tab,
                        onClick = { currentTab = tab },
                        icon = { Icon(tab.icon, contentDescription = tab.label) },
                        label = { Text(tab.label, style = MaterialTheme.typography.labelSmall) },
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
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            when (currentTab) {
                WorkspaceTab.HOME -> HomeDashboardScreen(repository)
                WorkspaceTab.APPS -> AppsHubScreen(repository)
                WorkspaceTab.NOTIFY -> NotifyAndMailScreen(repository)
                WorkspaceTab.AUTOMATE -> AutomateScreen(repository)
                WorkspaceTab.SYNC -> SyncAndSettingsScreen(repository)
            }
        }
    }
}
