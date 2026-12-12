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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BluetoothConnected
import androidx.compose.material.icons.filled.BrightnessAuto
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Radar
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.SamplePoint
import com.bandforge.app.ui.components.ActionTile
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.ConnectionCard
import com.bandforge.app.ui.components.LabeledSlider
import com.bandforge.app.ui.components.ProgressRow
import com.bandforge.app.ui.components.QuickStats
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.SignalRadar
import com.bandforge.app.ui.components.Sparkline
import com.bandforge.app.ui.components.StatusPill
import com.bandforge.app.ui.components.ToggleRow
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch

@Composable
fun HomeDashboardScreen(repository: DefaultBandForgeRepository) {
    val status by repository.bandStatus.collectAsState()
    val flash by repository.flashProgress.collectAsState()
    val logs by repository.logs.collectAsState()
    val heartRate by repository.heartRate.collectAsState()
    val steps by repository.steps.collectAsState()
    val settings by repository.settings.collectAsState()
    val nap by repository.nap.collectAsState()
    val weather by repository.weather.collectAsState()
    val scope = rememberCoroutineScope()

    var pendingHrZone by remember { mutableStateOf(settings.hrZoneAlert.toFloat()) }
    var pendingNapMinutes by remember { mutableStateOf(settings.napMinutes.toFloat()) }

    LaunchedEffect(settings.hrZoneAlert) { pendingHrZone = settings.hrZoneAlert.toFloat() }
    LaunchedEffect(settings.napMinutes) { pendingNapMinutes = settings.napMinutes.toFloat() }

    val currentHr = heartRate.lastOrNull()?.value ?: 0
    val currentSteps = steps.lastOrNull()?.value ?: 0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp)
    ) {
        // Hero Watch Card
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    SectionHeader(
                        title = status.deviceName.ifBlank { "Mi Band 8" },
                        subtitle = status.address.ifBlank { "Not paired" }
                    )
                    StatusPill(connected = status.connected, text = if (status.connected) "Connected" else "Disconnected")
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(text = "Battery ${status.batteryPercent}%", style = MaterialTheme.typography.bodyMedium, color = Mint)
                        Text(text = "RSSI ${status.rssi} dBm", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                        Text(
                            text = if (status.osFlashed) "BFOS active (BandForge OS flashed)" else "BFOS not active",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (status.osFlashed) Emerald else Gold
                        )
                        Text(
                            text = if (status.authenticated) "Authenticated" else "Not authenticated",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                    SignalRadar(
                        rssi = status.rssi,
                        connected = status.connected,
                        modifier = Modifier.width(96.dp).height(96.dp)
                    )
                }
                ToggleRow(
                    title = "Pause BandForge / Switch to Mi Fitness",
                    description = "When on, the band leaves BandForge alone and Mi Fitness can take over.",
                    checked = settings.paused,
                    onCheckedChange = { enabled ->
                        scope.launch {
                            repository.saveSettings(settings.copy(paused = enabled))
                            if (enabled) repository.disconnectForMiFitness()
                        }
                    }
                )
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "BandForge OS",
                    subtitle = if (status.osFlashed) "Installed on your band - update anytime in 1 tap" else "Not installed yet - flashes bandforge_os.bin over BLE in 1 tap"
                )
                com.bandforge.app.ui.components.ActionButton(
                    text = "Install / Update BandForge OS",
                    onClick = { scope.launch { repository.reflashBandForgeOs() } },
                    modifier = Modifier.fillMaxWidth(),
                    icon = Icons.Filled.FlashOn,
                    enabled = !flash.active
                )
                if (flash.active) {
                    LinearProgressIndicator(
                        progress = { flash.progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp),
                        color = Emerald
                    )
                    Text(
                        text = "${flash.percentLabel} • ${flash.phase} • ${flash.message}",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mint
                    )
                } else if (flash.phase == "done") {
                    Text(
                        text = "Last flash ${flash.percentLabel} • ${flash.message}",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mint
                    )
                }
                com.bandforge.app.ui.components.BleDiagnosticsLog(lines = logs)
            }
        }

        ConnectionCard(
            status = status,
            onConnect = { scope.launch { repository.connectBand() } },
            onDisconnect = { scope.launch { repository.disconnectBand() } },
            onFind = { scope.launch { repository.findBand() } },
            onVibrate = { scope.launch { repository.vibrationTest(settings.vibrationPattern) } },
            onReflash = { scope.launch { repository.reflashBandForgeOs() } },
            flashProgress = flash
        )

        // 2x2 Quick Hardware Action Grid
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                SectionHeader(title = "Quick actions", subtitle = "One-tap hardware controls")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionTile(
                        icon = Icons.Filled.Radar,
                        title = "Find Band",
                        subtitle = "Buzz the wrist",
                        accent = Mint,
                        modifier = Modifier.weight(1f),
                        onClick = { scope.launch { repository.findBand() } }
                    )
                    ActionTile(
                        icon = Icons.Filled.PhotoCamera,
                        title = "Band Shutter",
                        subtitle = "Trigger band camera capture",
                        accent = Emerald,
                        modifier = Modifier.weight(1f),
                        onClick = { scope.launch { repository.captureRemotePhoto() } }
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionTile(
                        icon = Icons.Filled.BrightnessAuto,
                        title = "DND Sync",
                        subtitle = if (settings.dndSync) "DND on" else "DND off",
                        accent = Gold,
                        active = settings.dndSync,
                        modifier = Modifier.weight(1f),
                        onClick = { scope.launch { repository.setDnd(!settings.dndSync) } }
                    )
                    ActionTile(
                        icon = Icons.Filled.WbSunny,
                        title = "Weather Sync",
                        subtitle = weather?.let { "${it.temperatureC.toInt()}C • ${it.place}" } ?: "Open-Meteo Dublin",
                        accent = Mint,
                        modifier = Modifier.weight(1f),
                        onClick = { scope.launch { repository.refreshWeather() } }
                    )
                }
            }
        }

        CameraCard(onPhotoCaptured = { /* shown in CameraCard status */ })

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                SectionHeader(title = "Heart rate & steps", subtitle = "Live from the band")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = "Heart rate", style = MaterialTheme.typography.labelSmall, color = TextSecondary)
                        Sparkline(
                            values = heartRate.map { it.value.toFloat() },
                            lineColor = Crimson
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = "Steps", style = MaterialTheme.typography.labelSmall, color = TextSecondary)
                        Sparkline(
                            values = steps.map { it.value.toFloat() },
                            lineColor = Gold
                        )
                    }
                }
                QuickStats(battery = status.batteryPercent, heartRate = currentHr, steps = currentSteps)

                LabeledSlider(
                    label = "HR Zone alert threshold",
                    value = pendingHrZone,
                    range = 80f..200f,
                    onValueChange = { pendingHrZone = it },
                    valueLabel = "${pendingHrZone.toInt()} BPM",
                    steps = 24
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    com.bandforge.app.ui.components.ActionButton(
                        text = "Save HR zone",
                        onClick = {
                            scope.launch {
                                repository.saveSettings(settings.copy(hrZoneAlert = pendingHrZone.toInt()))
                            }
                        },
                        filled = false
                    )
                }

                LabeledSlider(
                    label = "Power Nap smart alarm",
                    value = pendingNapMinutes,
                    range = 5f..60f,
                    onValueChange = { pendingNapMinutes = it },
                    valueLabel = "${pendingNapMinutes.toInt()} min",
                    steps = 11
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!nap.active) {
                        com.bandforge.app.ui.components.ActionButton(
                            text = "Start Power Nap",
                            onClick = {
                                scope.launch {
                                    repository.saveSettings(settings.copy(napMinutes = pendingNapMinutes.toInt()))
                                    repository.startPowerNap(pendingNapMinutes.toInt())
                                }
                            }
                        )
                    } else {
                        com.bandforge.app.ui.components.ActionButton(
                            text = "Stop Power Nap",
                            onClick = { scope.launch { repository.stopPowerNap() } },
                            filled = false
                        )
                        Text(
                            text = nap.phase,
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary,
                            modifier = Modifier.align(Alignment.CenterVertically)
                        )
                    }
                }
            }
        }
    }
}
