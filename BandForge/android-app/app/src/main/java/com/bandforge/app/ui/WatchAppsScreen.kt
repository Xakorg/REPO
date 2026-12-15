package com.bandforge.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Storefront
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.WatchApps
import com.bandforge.app.ui.components.AccentPill
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Watch Apps is the phone -> BFOS control plane.
 *
 * Every toggle is batched locally; nothing is written until the single
 * "Apply to watch" tap. Data applets (Mail, Chat, Tasks, Notes, Calendar, Music)
 * change what the packer embeds, so applying repacks and uploads the OS once.
 * Relay-only changes (Notifications) take effect immediately without a flash.
 *
 * The launcher tiles themselves live inside the signed OS; switching an app off
 * empties its data and makes the phone ignore its requests, which is exactly what
 * the band sees today.
 */
@Composable
fun WatchAppsScreen(
    repository: DefaultBandForgeRepository,
    onOpenStore: () -> Unit
) {
    val settings by repository.settings.collectAsState()
    val status by repository.bandStatus.collectAsState()
    val mail by repository.mail.collectAsState()
    val chat by repository.chat.collectAsState()
    val tasks by repository.tasks.collectAsState()
    val notes by repository.notes.collectAsState()
    val calendar by repository.calendar.collectAsState()
    val tracks by repository.tracks.collectAsState()
    val scope = rememberCoroutineScope()

    var disabled by remember(settings.disabledWatchApps) {
        mutableStateOf(settings.disabledWatchApps.toSet())
    }
    var notificationsOn by remember(settings.notificationsEnabled) {
        mutableStateOf(settings.notificationsEnabled)
    }
    var busy by remember { mutableStateOf(false) }
    var statusLine by remember { mutableStateOf("") }

    val savedDisabled = settings.disabledWatchApps.toSet()
    val dataChanged = disabled != savedDisabled
    val notifyChanged = notificationsOn != settings.notificationsEnabled
    val uploadPending = settings.watchAppsNeedUpload
    val changeCount = (disabled - savedDisabled).size +
        (savedDisabled - disabled).size +
        if (notifyChanged) 1 else 0 +
        if (uploadPending) 1 else 0

    val systemApps = WatchApps.ALL.filter { !it.relay }
    val relayApps = WatchApps.ALL.filter { it.relay }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SectionHeader(
                    title = "Watch Apps",
                    subtitle = "BFOS runs on the band - this page feeds it and relays for it"
                )
                Text(
                    text = "System apps work offline. Relay apps need the phone nearby. " +
                        "Toggles batch up here, then one upload applies the whole set.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
            }
        }

        AppSection(
            title = "System apps",
            subtitle = "Work offline on the watch",
            accent = Mint,
            apps = systemApps,
            disabled = disabled,
            onToggle = { id, enabled ->
                disabled = if (enabled) disabled - id else disabled + id
            },
            statusFor = { id ->
                when (id) {
                    WatchApps.MAIL -> "${mail.size} messages packed"
                    WatchApps.CHAT -> "${chat.size} threads packed"
                    WatchApps.TASKS -> "${tasks.size} tasks packed"
                    WatchApps.NOTES -> "${notes.size} notes packed"
                    WatchApps.CALENDAR -> "${calendar.size} days packed"
                    WatchApps.MUSIC -> "${tracks.size} tracks packed"
                    WatchApps.ARCADE -> "4 games bundled - always available"
                    WatchApps.SYNC -> "Outbox transfer - always available"
                    else -> ""
                }
            }
        )

        AppSection(
            title = "Relay apps",
            subtitle = "Need the phone nearby",
            accent = Emerald,
            apps = relayApps,
            disabled = disabled,
            onToggle = { id, enabled ->
                disabled = if (enabled) disabled - id else disabled + id
            },
            statusFor = { id ->
                when (id) {
                    WatchApps.CHAT -> "${chat.size} threads synced"
                    WatchApps.MUSIC -> if (tracks.isEmpty()) "No playlist loaded yet" else "${tracks.size} tracks synced"
                    WatchApps.REMOTE -> "LG / ATV / PC commands over LAN"
                    else -> ""
                }
            }
        )

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(
                    title = "Notifications",
                    subtitle = "Call banners and every app you allow"
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "Relay notifications to the band",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "Applies instantly - no upload needed",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                    Switch(checked = notificationsOn, onCheckedChange = { notificationsOn = it })
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "Apply to watch",
                    subtitle = when {
                        changeCount == 0 -> "No changes yet - flip a toggle above"
                        uploadPending && changeCount == 1 -> "Saved app set waiting for one upload"
                        else -> "$changeCount change(s) waiting for one upload"
                    }
                )
                ActionButton(
                    text = when {
                        busy -> "Applying..."
                        changeCount == 0 -> "No changes"
                        else -> "Apply to watch ($changeCount)"
                    },
                    icon = Icons.Filled.CloudUpload,
                    enabled = changeCount > 0 && !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        scope.launch {
                            busy = true
                            statusLine = "Saving app configuration..."
                            val target = settings.copy(
                                disabledWatchApps = disabled.toList().sorted(),
                                notificationsEnabled = notificationsOn
                            )
                            val needsUpload = dataChanged || settings.watchAppsNeedUpload
                            if (!needsUpload) {
                                val saved = repository.saveSettings(
                                    target.copy(watchAppsNeedUpload = false)
                                )
                                busy = false
                                statusLine = if (saved.isSuccess) {
                                    "Saved - the notifications setting is live now."
                                } else {
                                    "Save failed: " + (saved.exceptionOrNull()?.message ?: "error")
                                }
                                return@launch
                            }
                            if (!status.connected) {
                                val saved = repository.saveSettings(
                                    target.copy(watchAppsNeedUpload = true)
                                )
                                busy = false
                                statusLine = if (saved.isSuccess) {
                                    "Saved. Connect the band, then tap Apply to send one upload."
                                } else {
                                    "Save failed: " + (saved.exceptionOrNull()?.message ?: "error")
                                }
                                return@launch
                            }
                            val saved = repository.saveSettings(
                                target.copy(watchAppsNeedUpload = false)
                            )
                            if (saved.isFailure) {
                                busy = false
                                statusLine = "Save failed: " +
                                    (saved.exceptionOrNull()?.message ?: "error")
                                return@launch
                            }
                            // Wait for the settings flow to carry the new gating
                            // before the packer reads it.
                            withTimeoutOrNull(3_000) {
                                repository.settings.first {
                                    it.disabledWatchApps == target.disabledWatchApps
                                }
                            }
                            statusLine = "Repacking BFOS with the new app set..."
                            val flashed = repository.reflashBandForgeOs()
                            busy = false
                            if (flashed.isFailure) {
                                repository.saveSettings(
                                    target.copy(watchAppsNeedUpload = true)
                                )
                                statusLine = "Upload failed: " +
                                    (flashed.exceptionOrNull()?.message ?: "error") +
                                    " - it stays queued for the next Apply."
                            } else {
                                statusLine = "Applied - your band now runs this app set."
                            }
                        }
                    }
                )
                if (statusLine.isNotBlank()) {
                    Text(text = statusLine, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
                Text(
                    text = "One upload per batch, exactly like applying a watchface. The band reboots into BFOS afterwards.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.Storefront, contentDescription = null, tint = Mint)
                    Spacer(modifier = Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "Watchfaces & store",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "BandForge Store, AmazfitWatchFaces, BandBBS and local .bin flashing",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                }
                ActionButton(
                    text = "Open watchface store",
                    icon = Icons.Filled.Storefront,
                    filled = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onOpenStore
                )
            }
        }
    }
}

@Composable
private fun AppSection(
    title: String,
    subtitle: String,
    accent: Color,
    apps: List<WatchApps.Info>,
    disabled: Set<String>,
    onToggle: (String, Boolean) -> Unit,
    statusFor: (String) -> String
) {
    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            SectionHeader(title = title, subtitle = subtitle)
            Spacer(modifier = Modifier.height(4.dp))
            apps.forEachIndexed { index, app ->
                if (index > 0) {
                    HorizontalDivider(color = CardBorder)
                }
                WatchAppRow(
                    app = app,
                    enabled = app.id !in disabled,
                    accent = accent,
                    status = statusFor(app.id),
                    onToggle = { enabled -> onToggle(app.id, enabled) }
                )
            }
        }
    }
}

@Composable
private fun WatchAppRow(
    app: WatchApps.Info,
    enabled: Boolean,
    accent: Color,
    status: String,
    onToggle: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            modifier = Modifier.width(4.dp).height(34.dp),
            shape = RoundedCornerShape(50),
            color = if (enabled) accent else CardBorder
        ) {}
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = app.name,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface
                )
                if (!app.canToggle) {
                    Spacer(modifier = Modifier.width(8.dp))
                    AccentPill(text = "BUNDLED", color = TextSecondary)
                }
            }
            Text(
                text = if (enabled) app.description else "Off - the phone ignores this app",
                style = MaterialTheme.typography.bodySmall,
                color = if (enabled) TextSecondary else TextSecondary.copy(alpha = 0.75f)
            )
            if (status.isNotBlank() && enabled) {
                Text(
                    text = status,
                    style = MaterialTheme.typography.labelSmall,
                    color = accent
                )
            }
        }
        if (app.canToggle) {
            Switch(checked = enabled, onCheckedChange = onToggle)
        } else {
            Surface(shape = RoundedCornerShape(50), color = DimSurface) {
                Text(
                    text = "ON",
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelSmall,
                    color = Mint
                )
            }
        }
    }
}
