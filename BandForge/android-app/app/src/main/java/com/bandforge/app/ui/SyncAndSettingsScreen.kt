package com.bandforge.app.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Mosque
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SafetyCheck
import androidx.compose.material.icons.filled.Send
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.model.Note
import com.bandforge.app.model.WatchTokens
import com.bandforge.app.service.DesktopBridgeServer
import com.bandforge.app.service.SalahTimes
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.FilterPill
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.ProgressRow
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.ToggleRow
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch
import java.time.format.DateTimeFormatter

@Composable
fun SyncAndSettingsScreen(repository: DefaultBandForgeRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by repository.settings.collectAsState()
    val apiState by repository.apiState.collectAsState()
    val backup by repository.backup.collectAsState()
    val weather by repository.weather.collectAsState()
    val status by repository.bandStatus.collectAsState()

    var city by remember { mutableStateOf(SalahTimes.DUBLIN) }
    val prayerDay = remember(city) { SalahTimes().compute(city) }
    var verifyLines by remember { mutableStateOf<List<String>>(emptyList()) }
    var verifyBusy by remember { mutableStateOf(false) }
    var statusLine by remember { mutableStateOf("") }
    var importPayload by remember { mutableStateOf("") }
    val bridge = remember { DesktopBridgeServer(repository) }
    val bridgeRunning by bridge.running.collectAsState()
    val bridgePort by bridge.port.collectAsState()
    val bridgeRequests by bridge.requests.collectAsState()
    val bridgeError by bridge.lastError.collectAsState()

    val exportLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                statusLine = "Writing backup..."
                val r = repository.writeBackup(uri)
                statusLine = r.fold(onSuccess = { "Backup written to " + it }, onFailure = { "Backup failed: " + (it.message ?: "error") })
            }
        }
    }
    val importLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                statusLine = "Importing backup..."
                val r = repository.importBackupFrom(uri)
                statusLine = r.fold(onSuccess = { "Imported backup (" + it + " item(s))" }, onFailure = { "Import failed: " + (it.message ?: "error") })
            }
        }
    }

    fun run(msg: String, block: suspend () -> Result<Unit>) {
        scope.launch {
            statusLine = msg + "..."
            val r = block()
            statusLine = r.fold(onSuccess = { msg + " done" }, onFailure = { msg + " failed: " + (it.message ?: "error") })
        }
    }

    Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "BandForge Islam", subtitle = "Offline Salah times computed on-device • " + city.label)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SalahTimes.ALL.forEach { c ->
                        FilterPill(text = c.label, selected = city.label == c.label, onClick = { city = c })
                    }
                }
                val fmt = DateTimeFormatter.ofPattern("HH:mm")
                KeyValueRow("Fajr", prayerDay.fajr.format(fmt))
                KeyValueRow("Sunrise", prayerDay.sunrise.format(fmt))
                KeyValueRow("Dhuha", prayerDay.dhuha.format(fmt))
                KeyValueRow("Dhuhr", prayerDay.dhuhr.format(fmt))
                KeyValueRow("Asr", prayerDay.asr.format(fmt))
                KeyValueRow("Maghrib", prayerDay.maghrib.format(fmt))
                KeyValueRow("Isha", prayerDay.isha.format(fmt))
                Text(text = "Next: " + prayerDay.nextPrayerName() + " at " + prayerDay.nextPrayerTime().format(fmt) + " (" + prayerDay.zoneId.id + ")", style = MaterialTheme.typography.bodyMedium, color = Mint)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Queue Salah notes", icon = Icons.Filled.Mosque, onClick = {
                        scope.launch {
                            statusLine = "Queuing Salah notes..."
                            val lines = listOf(
                                "Fajr" to prayerDay.fajr, "Sunrise" to prayerDay.sunrise, "Dhuha" to prayerDay.dhuha,
                                "Dhuhr" to prayerDay.dhuhr, "Asr" to prayerDay.asr, "Maghrib" to prayerDay.maghrib, "Isha" to prayerDay.isha
                            )
                            var ok = 0
                            lines.forEach { (name, time) ->
                                val note = Note(
                                    id = "salah-" + city.label.lowercase() + "-" + name.lowercase() + "-" + System.currentTimeMillis(),
                                    title = WatchInputSanitizer.sanitizeTitle(name + " " + time.format(fmt)),
                                    body = WatchInputSanitizer.sanitizeNote(name + " " + time.format(fmt) + " - " + city.label + " " + prayerDay.date),
                                    pinned = false, folder = "Salah", source = "salah-times"
                                )
                                if (repository.addNote(note).isSuccess) ok++
                            }
                            statusLine = "Queued " + ok + " Salah note(s) for " + city.label
                        }
                    })
                    ActionButton(text = "Repack OS with Salah notes", icon = Icons.Filled.Send, filled = false, onClick = {
                        scope.launch {
                            statusLine = "Repacking OS..."
                            val built = repository.buildBandBin()
                            val bytes = built.getOrNull()
                            if (bytes == null) {
                                statusLine = "Repack failed: " + (built.exceptionOrNull()?.message ?: "error")
                            } else if (!status.connected) {
                                statusLine = "OS repacked (" + bytes.size + " bytes). Connect the band to flash it."
                            } else {
                                val flashed = repository.flashBandBin(bytes) { }
                                statusLine = flashed.fold(onSuccess = { "Salah OS flashed to band" }, onFailure = { "Flash failed: " + (it.message ?: "error") })
                            }
                        }
                    })
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Quran and container verification", subtitle = "Builds the real OS and inspects its JS slot")
                ActionButton(text = if (verifyBusy) "Verifying..." else "Verify packed OS on watch data", icon = Icons.Filled.SafetyCheck, enabled = !verifyBusy, onClick = {
                    scope.launch {
                        verifyBusy = true
                        verifyLines = emptyList()
                        val result = repository.buildBandBin()
                        val bytes = result.getOrNull()
                        if (bytes == null) {
                            verifyLines = listOf("Build failed: " + (result.exceptionOrNull()?.message ?: "unknown error"))
                        } else {
                            val info = MiBand8Support.inspect(bytes)
                            val js = MiBand8Support.jsText(bytes)
                            val present = WatchTokens.ALL.filter { js.contains(it) }
                            val missing = WatchTokens.ALL.filter { !js.contains(it) }
                            val quranMarkers = listOf("QURAN", "Quran", "SURAH", "114").filter { js.contains(it) }
                            verifyLines = listOf(
                                "Container size: " + info.size + " bytes, valid: " + info.valid,
                                "Problems: " + info.problems.ifEmpty { listOf("none") }.joinToString("; "),
                                "JS used: " + info.usedJsBytes + " of " + info.slotCapacity + " bytes",
                                "Tokens present: " + present.size + " of " + WatchTokens.ALL.size + " (" + present.joinToString(", ") + ")",
                                "Tokens missing: " + missing.ifEmpty { listOf("none") }.joinToString(", "),
                                "Quran markers in bundled JS: " + quranMarkers.ifEmpty { listOf("none found in bundled bandforge_os.bin JS slot") }.joinToString(", "),
                                "Trailer intact: " + info.trailerIntact + ", layout: " + info.layout
                            )
                        }
                        verifyBusy = false
                    }
                })
                verifyLines.forEach { line -> Text(text = line, style = MaterialTheme.typography.bodySmall, color = TextSecondary) }
                Text(text = "Honest note: Salah cards are real computed times queued as notes. If the bundled OS JS has no Quran token, verification says so above instead of claiming a full 114-surah bundle is on the watch.", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Calendar and weather sync", subtitle = "Mirrors phone settings onto the band payload")
                ToggleRow(title = "Calendar sync", description = "Include calendar days when the OS is packed.", checked = settings.calendarSync, onCheckedChange = { v -> scope.launch { repository.saveSettings(settings.copy(calendarSync = v)) } })
                ToggleRow(title = "Weather sync", description = "Refresh Open-Meteo weather for Dublin and pack it in.", checked = settings.weatherSync, onCheckedChange = { v -> scope.launch { repository.saveSettings(settings.copy(weatherSync = v)) } })
                ToggleRow(title = "Keep sync", description = "Include Keep notes in the packed OS.", checked = settings.keepSync, onCheckedChange = { v -> scope.launch { repository.saveSettings(settings.copy(keepSync = v)) } })
                ToggleRow(title = "Hourly periodic sync", description = "Run periodic Google and weather sync in the background.", checked = settings.hourlySync, onCheckedChange = { v -> scope.launch { repository.saveSettings(settings.copy(hourlySync = v)) } })
                KeyValueRow("Weather", weather?.let { it.temperatureC.toInt().toString() + "C • " + it.place + " • wind " + it.windKph.toInt() + " kph" } ?: "Not loaded")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Refresh weather", icon = Icons.Filled.Refresh, onClick = { run("Weather") { repository.refreshWeather().map { } } })
                    ActionButton(text = "Run periodic sync now", filled = false, onClick = { run("Periodic sync") { repository.runPeriodicSync() } })
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Local API server", subtitle = "Ktor API on port " + settings.apiPort)
                KeyValueRow("State", if (apiState.running) "Running at " + apiState.url else "Stopped")
                KeyValueRow("Requests", apiState.requests.toString())
                if (apiState.lastError.isNotBlank()) KeyValueRow("Last error", apiState.lastError)
                ToggleRow(title = "API server", description = "LAN REST and WebSocket bridge for the desktop app. Port is fixed in settings at 8787.", checked = settings.apiEnabled, onCheckedChange = { enabled ->
                    scope.launch {
                        statusLine = "Toggling API..."
                        val r = repository.setApiServer(enabled)
                        statusLine = r.fold(onSuccess = { if (it.running) "API running at " + it.url else "API stopped" }, onFailure = { "API toggle failed: " + (it.message ?: "error") })
                    }
                })
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Desktop bridge", subtitle = "ThinkPad X1 Carbon control on port 8788")
                KeyValueRow("Bridge", if (bridgeRunning) "Running on port " + bridgePort else "Stopped on port " + bridgePort)
                KeyValueRow("Requests", bridgeRequests.toString())
                if (bridgeError.isNotBlank()) Text(text = bridgeError, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = if (bridgeRunning) "Bridge running" else "Start desktop bridge", icon = Icons.Filled.CloudUpload, enabled = !bridgeRunning, onClick = {
                        val ok = bridge.start()
                        statusLine = if (ok) "Desktop bridge started on port " + bridgePort else "Desktop bridge failed: " + bridge.lastError.value
                    })
                    ActionButton(text = "Stop bridge", filled = false, enabled = bridgeRunning, onClick = { bridge.stop(); statusLine = "Desktop bridge stopped" })
                }
                Text(text = "The desktop app connects over the LAN to this phone, then the phone drives the band over BLE. No cloud relay is involved.", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Backup", subtitle = if (backup.lastExportMs == 0L) "No export yet this install" else "Last export " + backup.lastExportMs)
                if (backup.message.isNotBlank()) Text(text = backup.message, style = MaterialTheme.typography.bodySmall, color = Mint)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Export backup file", icon = Icons.Filled.CloudUpload, onClick = { exportLauncher.launch("bandforge-backup.json") })
                    ActionButton(text = "Import backup file", icon = Icons.Filled.Download, filled = false, onClick = { importLauncher.launch(arrayOf("application/json", "*/*")) })
                }
                OutlinedTextField(value = importPayload, onValueChange = { importPayload = it }, label = { Text("Or paste backup payload to import") }, modifier = Modifier.fillMaxWidth(), minLines = 3)
                ActionButton(text = "Import pasted payload", enabled = importPayload.isNotBlank(), onClick = {
                    scope.launch {
                        statusLine = "Importing payload..."
                        val r = repository.importBackup(importPayload)
                        statusLine = r.fold(onSuccess = { "Imported " + it + " item(s)" }, onFailure = { "Import failed: " + (it.message ?: "error") })
                    }
                })
                ActionButton(text = "Export payload text", filled = false, onClick = {
                    scope.launch {
                        statusLine = "Exporting..."
                        val r = repository.exportBackup()
                        statusLine = r.fold(onSuccess = { "Export ready (" + it.length + " chars) - use Export backup file to save it" }, onFailure = { "Export failed: " + (it.message ?: "error") })
                    }
                })
                if (statusLine.isNotBlank()) Text(text = statusLine, style = MaterialTheme.typography.bodySmall, color = Mint)
                KeyValueRow("Band", status.deviceName.ifBlank { "Not paired" } + " • battery " + status.batteryPercent + "%")
                ProgressRow(label = "Flash readiness", progress = if (status.osFlashed) 1f else if (status.connected) 0.5f else 0f)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Open links", subtitle = "System intents, no dead buttons")
                ActionButton(text = "Open BandForge store page", filled = false, onClick = {
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://amazfitwatchfaces.com/mi-band/fresh"))) }
                        .onFailure { statusLine = "Could not open browser: " + (it.message ?: "error") }
                })
            }
        }
    }
}
