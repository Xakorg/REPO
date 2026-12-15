package com.bandforge.app.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Watch
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.AccentPill
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch

/**
 * Account holds identity, backup and the advanced surfaces (settings, automations)
 * so the bottom bar stays five tabs wide.
 *
 * Google sign-in here is the real OAuth flow that unlocks Gmail, Chat, Tasks,
 * Calendar and Keep. Backup uses the same JSON export/import the desktop bridge
 * consumes, so a restored phone reproduces the watch payload exactly.
 */
@Composable
fun AccountScreen(
    repository: DefaultBandForgeRepository,
    onOpenSettings: () -> Unit,
    onOpenAutomate: () -> Unit,
    onManageDevices: () -> Unit
) {
    val google by repository.googleStatus.collectAsState()
    val status by repository.bandStatus.collectAsState()
    val backup by repository.backup.collectAsState()
    val scope = rememberCoroutineScope()
    var statusLine by remember { mutableStateOf("") }

    val exportLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                statusLine = "Writing backup..."
                val result = repository.writeBackup(uri)
                statusLine = result.fold(
                    onSuccess = { "Backup written to $it" },
                    onFailure = { "Backup failed: " + (it.message ?: "error") }
                )
            }
        }
    }
    val importLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                statusLine = "Importing backup..."
                val result = repository.importBackupFrom(uri)
                statusLine = result.fold(
                    onSuccess = { "Imported backup ($it items)" },
                    onFailure = { "Import failed: " + (it.message ?: "error") }
                )
            }
        }
    }

    val signedIn = google.email.isNotBlank()
    val initials = google.email
        .substringBefore('@')
        .take(2)
        .uppercase()
        .ifBlank { "BF" }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    modifier = Modifier.size(56.dp),
                    shape = CircleShape,
                    color = Emerald.copy(alpha = 0.16f),
                    border = BorderStroke(1.dp, Emerald.copy(alpha = 0.45f))
                ) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text(
                            text = initials,
                            style = MaterialTheme.typography.titleMedium,
                            color = Mint,
                            textAlign = TextAlign.Center
                        )
                    }
                }
                Spacer(modifier = Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (signedIn) google.email.substringBefore('@') else "BandForge User",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Text(
                        text = if (signedIn) google.email else "No Google account linked yet",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    AccentPill(
                        text = if (signedIn) "SIGNED IN" else "LOCAL MODE",
                        color = if (signedIn) Mint else TextSecondary
                    )
                }
            }
        }

        GoogleSignInCard(repository = repository)

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(
                    title = "Cloud backup",
                    subtitle = when {
                        backup.lastExportMs > 0L -> "Last backup " + relativeDay(backup.lastExportMs)
                        else -> "No backup yet this install"
                    }
                )
                Text(
                    text = "Exports settings, app rules, devices, notes, tasks and the exact watch payload. Import it on a new phone to rebuild the same workspace.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = "Back up now",
                        icon = Icons.Filled.CloudUpload,
                        onClick = { exportLauncher.launch("bandforge-backup.json") }
                    )
                    ActionButton(
                        text = "Restore",
                        icon = Icons.Filled.Download,
                        filled = false,
                        onClick = { importLauncher.launch(arrayOf("application/json", "*/*")) }
                    )
                }
                if (statusLine.isNotBlank()) {
                    Text(text = statusLine, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                SectionHeader(
                    title = "My devices",
                    subtitle = "Paired watch and its live link"
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Surface(
                        modifier = Modifier.size(44.dp),
                        shape = RoundedCornerShape(14.dp),
                        color = DimSurface,
                        border = BorderStroke(1.dp, CardBorder)
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Watch,
                            contentDescription = null,
                            tint = Mint,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = status.deviceName.ifBlank { "Mi Band 8" },
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = if (status.connected) {
                                "Connected • ${status.batteryPercent}% battery"
                            } else {
                                "Not connected"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                    AccentPill(
                        text = if (status.connected) "ACTIVE" else "IDLE",
                        color = if (status.connected) Mint else TextSecondary
                    )
                }
                KeyValueRow("Firmware", status.firmware.ifBlank { "Unknown" })
                KeyValueRow("OS flashed", if (status.osFlashed) "BandForge OS" else "Stock / not yet")
                ActionButton(
                    text = "Manage devices",
                    filled = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onManageDevices
                )
            }
        }

        BandForgeCard(padding = 4.dp) {
            Column {
                MenuRow(
                    icon = Icons.Filled.Settings,
                    title = "Settings & sync",
                    subtitle = "Weather, calendar, Keep, API server, backup",
                    onClick = onOpenSettings
                )
                HorizontalDivider(color = CardBorder)
                MenuRow(
                    icon = Icons.Filled.AutoAwesome,
                    title = "Automations",
                    subtitle = "Gestures, webhooks, keywords and MQTT",
                    onClick = onOpenAutomate
                )
            }
        }
    }
}

@Composable
private fun MenuRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(imageVector = icon, contentDescription = null, tint = Mint)
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(text = subtitle, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        }
        Icon(Icons.Filled.ChevronRight, contentDescription = null, tint = TextSecondary)
    }
}

private fun relativeDay(atMs: Long): String {
    val delta = (System.currentTimeMillis() - atMs).coerceAtLeast(0L)
    return when {
        delta < 60_000L -> "just now"
        delta < 3_600_000L -> "${delta / 60_000L}m ago"
        delta < 86_400_000L -> "${delta / 3_600_000L}h ago"
        else -> "${delta / 86_400_000L}d ago"
    }
}
