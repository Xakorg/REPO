package com.bandforge.app.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Keyboard
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Tv
import androidx.compose.material.icons.filled.ScreenShare
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.filled.Webhook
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bandforge.app.audio.DualAudioRouter
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.model.AutomationRule
import com.bandforge.app.model.Gesture
import com.bandforge.app.model.InkPoint
import com.bandforge.app.model.InkStroke
import com.bandforge.app.model.RemoteDevice
import com.bandforge.app.model.RemoteTarget
import com.bandforge.app.model.RuleAction
import com.bandforge.app.model.RuleTrigger
import com.bandforge.app.model.WebhookConfig
import com.bandforge.app.model.WebhookMethod
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.EmptyState
import com.bandforge.app.ui.components.FilterPill
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.LabeledSlider
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.ToggleRow
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch

@Composable
fun AutomateScreen(repository: DefaultBandForgeRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by repository.settings.collectAsState()
    val typing by repository.typing.collectAsState()
    val audio by repository.audio.collectAsState()
    val tracks by repository.tracks.collectAsState()
    val rules by repository.rules.collectAsState()
    val snapshot by repository.screenSnapshot.collectAsState()
    val mirror by repository.screenMirror.collectAsState()

    var status by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var strokes by remember { mutableStateOf<List<List<InkPoint>>>(emptyList()) }
    var currentStroke by remember { mutableStateOf<List<InkPoint>>(emptyList()) }
    var scribbleResult by remember { mutableStateOf("") }
    var devices by remember { mutableStateOf(loadInputDevices()) }
    var remoteTarget by remember { mutableStateOf(RemoteTarget.PC) }
    var remoteCommand by remember { mutableStateOf("power") }
    var remotes by remember { mutableStateOf<List<RemoteDevice>>(emptyList()) }
    var webhookGesture by remember { mutableStateOf(Gesture.SINGLE) }
    var webhookUrl by remember { mutableStateOf("") }
    var webhookMethod by remember { mutableStateOf(WebhookMethod.POST) }
    var webhookBody by remember { mutableStateOf("{\"gesture\":\"%s\"}") }
    var ruleName by remember { mutableStateOf("") }
    var ruleTrigger by remember { mutableStateOf(RuleTrigger.KEYWORD) }
    var ruleMatch by remember { mutableStateOf("") }
    var ruleAction by remember { mutableStateOf(RuleAction.NOTIFY) }
    var rulePayload by remember { mutableStateOf("") }
    var headVol by remember { mutableStateOf(70f) }
    var speakerVol by remember { mutableStateOf(50f) }
    val audioRouter = remember { DualAudioRouter(context) }

    fun run(msg: String, block: suspend () -> Result<Unit>) {
        scope.launch {
            status = msg + "..."
            val r = block()
            status = r.fold(onSuccess = { msg + " done" }, onFailure = { msg + " failed: " + (it.message ?: "error") })
        }
    }

    Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Dual-user keyboard relay", subtitle = "Physical keyboard streams to the wrist while the phone keeps SwiftKey")
                KeyValueRow("Bound device", if (typing.keyboardDeviceId == -1) "None" else typing.keyboardLabel + " (" + typing.keyboardDeviceId + ")")
                KeyValueRow("Live draft", typing.liveText.ifBlank { "No live text yet" })
                KeyValueRow("Frames sent", typing.sentFrames.toString())
                Text(text = "Hardware input devices on this phone:", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                if (devices.isEmpty()) EmptyState("No hardware keyboards found. Plug in USB-C or pair a Bluetooth keyboard, then rescan.")
                devices.forEach { device ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                        Text(text = device.name + " (id " + device.id + ")", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        ActionButton(text = "Lock to band", icon = Icons.Filled.Keyboard, filled = false, onClick = {
                            run("Keyboard lock") { repository.setKeyboardLock(device.id, device.name) }
                        })
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Rescan devices", filled = false, onClick = { devices = loadInputDevices(); status = "Found " + devices.size + " keyboard(s)" })
                    ActionButton(text = "Unlock keyboard", filled = false, onClick = { run("Keyboard unlock") { repository.clearKeyboardLock(); Result.success(Unit) } })
                }
                OutlinedTextField(value = draft, onValueChange = { draft = it }, label = { Text("Type a draft to push to the watch") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
                ActionButton(text = "Push draft to watch", enabled = draft.isNotBlank(), onClick = {
                    run("Draft pushed") { repository.pushTypedDraft(WatchInputSanitizer.sanitizeDraft(draft)) }
                })
                if (status.isNotBlank()) Text(text = status, style = MaterialTheme.typography.bodySmall, color = Mint)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Scribble pad", subtitle = "Draw with a finger, recognises on-device with ML Kit")
                Box(modifier = Modifier.fillMaxWidth().height(160.dp).background(DimSurface).pointerInput(Unit) {
                    detectDragGestures(
                        onDragStart = { offset -> currentStroke = listOf(InkPoint(offset.x, offset.y, System.currentTimeMillis())) },
                        onDrag = { change, _ -> change.consume(); currentStroke = currentStroke + InkPoint(change.position.x, change.position.y, System.currentTimeMillis()) },
                        onDragEnd = { if (currentStroke.isNotEmpty()) { strokes = strokes + listOf(currentStroke); currentStroke = emptyList() } }
                    )
                }) {
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        val all = if (currentStroke.isEmpty()) strokes else strokes + listOf(currentStroke)
                        all.forEach { stroke ->
                            if (stroke.size > 1) {
                                val path = Path()
                                path.moveTo(stroke.first().x, stroke.first().y)
                                stroke.drop(1).forEach { path.lineTo(it.x, it.y) }
                                drawPath(path = path, color = Color(0xFF34D399), style = Stroke(width = 4f))
                            }
                        }
                    }
                }
                Text(text = typing.scribbleStatus + if (typing.scribble.isNotBlank()) " • " + typing.scribble else "", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                if (scribbleResult.isNotBlank()) Text(text = "Recognised: " + scribbleResult, style = MaterialTheme.typography.bodyMedium, color = Mint)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Recognise scribble", filled = true, enabled = strokes.isNotEmpty(), onClick = {
                        scope.launch {
                            status = "Recognising..."
                            val ink = strokes.map { InkStroke(it) }
                            val r = repository.recognizeScribble(ink)
                            scribbleResult = r.getOrElse { "" }
                            status = r.fold(onSuccess = { "Scribble recognised" }, onFailure = { "Scribble failed: " + (it.message ?: "error") })
                        }
                    })
                    ActionButton(text = "Clear scribble", filled = false, onClick = { strokes = emptyList(); currentStroke = emptyList(); scribbleResult = "" })
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Audio router", subtitle = if (audio.routedToBluetooth) "Routed to Bluetooth headphones" else "Routed to speaker")
                KeyValueRow("Now playing", audio.title.ifBlank { "Nothing playing" })
                KeyValueRow("Artist", audio.artist)
                KeyValueRow("Position", if (audio.trackCount == 0) "0 of 0" else (audio.trackIndex + 1).toString() + " of " + audio.trackCount)
                LabeledSlider(label = "Headphone volume", value = headVol.coerceIn(0f, 100f), range = 0f..100f, onValueChange = { headVol = it }, valueLabel = headVol.toInt().toString() + "%")
                LabeledSlider(label = "Speaker volume", value = speakerVol.coerceIn(0f, 100f), range = 0f..100f, onValueChange = { speakerVol = it }, valueLabel = speakerVol.toInt().toString() + "%")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Apply volumes", icon = Icons.Filled.MusicNote, onClick = { run("Volumes applied") { repository.setAudioVolume(headVol / 100f, speakerVol / 100f) } })
                    ActionButton(text = "Refresh route", filled = false, onClick = { audioRouter.refreshRoute(); status = "Audio route refreshed" })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Load playlist", icon = Icons.Filled.MusicNote, filled = false, onClick = { run("Playlist loaded") { repository.loadPlaylist().map { } } })
                    ActionButton(text = if (audio.playing) "Pause" else "Play / resume", icon = Icons.Filled.PlayArrow, filled = false, onClick = { run("Playback toggled") { repository.togglePlayback() } })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Previous", icon = Icons.Filled.SkipPrevious, filled = false, onClick = { run("Previous track") { repository.skipTrack(-1) } })
                    ActionButton(text = "Next", icon = Icons.Filled.SkipNext, filled = false, onClick = { run("Next track") { repository.skipTrack(1) } })
                }
                if (tracks.isEmpty()) EmptyState("No tracks loaded. Tap Load playlist to read on-device media.")
                tracks.take(8).forEach { track ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = track.title, style = MaterialTheme.typography.bodyMedium)
                            Text(text = track.artist, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                        }
                        ActionButton(text = "Play", filled = false, onClick = { run("Playing " + track.title) { repository.playMusic(track) } })
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                ActionButton(text = "Band camera shutter", icon = Icons.Filled.PhotoCamera, filled = false, onClick = {
                    scope.launch {
                        status = "Requesting photo..."
                        val r = repository.captureRemotePhoto()
                        status = r.fold(onSuccess = { "Photo requested: " + it }, onFailure = { "Photo failed: " + (it.message ?: "error") })
                    }
                })
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Remotes", subtitle = "LG TV, Apple TV and PC deck (ThinkPad, PS4 and Smart Home via webhook)")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    RemoteTarget.ALL.forEach { target ->
                        FilterPill(text = if (target == RemoteTarget.PC) "PC deck" else target, selected = remoteTarget == target, onClick = { remoteTarget = target })
                    }
                }
                Text(text = "PC deck covers the ThinkPad X1 Carbon desktop bridge. PS4 and Smart Home hubs are reached through the webhook below because the band speaks to the phone, not directly to the console.", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                ActionButton(text = "Scan for remotes", icon = Icons.Filled.Tv, onClick = {
                    scope.launch { status = "Scanning remotes..."; val found = repository.scanRemotes(); remotes = found; status = "Found " + found.size + " remote(s)" }
                })
                if (remotes.isEmpty()) EmptyState("No remotes scanned yet this session.")
                remotes.forEach { device ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = device.name, style = MaterialTheme.typography.bodyMedium)
                            Text(text = device.type + " • " + device.host + ":" + device.port, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                        }
                        ActionButton(text = "Pair", filled = false, onClick = {
                            scope.launch {
                                val ok = repository.pairRemote(device)
                                status = if (ok) "Paired " + device.name else "Pair failed for " + device.name
                            }
                        })
                    }
                }
                settings.pairedRemotes.forEach { device ->
                    Text(text = "Paired: " + device.name + " (" + device.type + ")", style = MaterialTheme.typography.bodySmall, color = Mint)
                }
                OutlinedTextField(value = remoteCommand, onValueChange = { remoteCommand = it }, label = { Text("Command (power, volume_up, play)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                ActionButton(text = "Send " + remoteCommand + " to " + remoteTarget, icon = Icons.Filled.Send, enabled = remoteCommand.isNotBlank(), onClick = {
                    run("Remote command sent") { repository.sendRemoteCommand(remoteTarget, WatchInputSanitizer.sanitizeDraft(remoteCommand)) }
                })
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Gesture webhooks", subtitle = "Single, double, triple and long gestures from the band")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Gesture.ALL.forEach { g -> FilterPill(text = g, selected = webhookGesture == g, onClick = { webhookGesture = g }) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    WebhookMethod.ALL.forEach { m -> FilterPill(text = m, selected = webhookMethod == m, onClick = { webhookMethod = m }) }
                }
                OutlinedTextField(value = webhookUrl, onValueChange = { webhookUrl = it }, label = { Text("Webhook URL") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(value = webhookBody, onValueChange = { webhookBody = it }, label = { Text("Body template with %s") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Save webhook", icon = Icons.Filled.Webhook, onClick = {
                        val cfg = WebhookConfig(gesture = webhookGesture, method = webhookMethod, url = webhookUrl.trim(), body = webhookBody, enabled = true)
                        run("Webhook saved") { repository.saveWebhook(cfg) }
                    })
                    ActionButton(text = "Test webhook", filled = false, onClick = { run("Webhook test") { repository.testWebhook(webhookGesture) } })
                }
                settings.webhooks.forEach { cfg ->
                    Text(text = cfg.gesture + " • " + cfg.method + " • " + cfg.url.ifBlank { "no URL" } + if (cfg.enabled) " • on" else " • off", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Automation rules", subtitle = "${rules.size} rule(s)")
                OutlinedTextField(value = ruleName, onValueChange = { ruleName = it }, label = { Text("Rule name") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    RuleTrigger.ALL.forEach { t -> FilterPill(text = t, selected = ruleTrigger == t, onClick = { ruleTrigger = t }) }
                }
                OutlinedTextField(value = ruleMatch, onValueChange = { ruleMatch = it }, label = { Text("Match (keyword, HR value or gesture)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    RuleAction.ALL.forEach { a -> FilterPill(text = a, selected = ruleAction == a, onClick = { ruleAction = a }) }
                }
                OutlinedTextField(value = rulePayload, onValueChange = { rulePayload = it }, label = { Text("Action payload") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                ActionButton(text = "Save rule", enabled = ruleName.isNotBlank(), onClick = {
                    val rule = AutomationRule(id = "rule-" + System.currentTimeMillis(), name = WatchInputSanitizer.sanitizeTitle(ruleName), trigger = ruleTrigger, match = WatchInputSanitizer.sanitizeDraft(ruleMatch), action = ruleAction, payload = WatchInputSanitizer.sanitizeDraft(rulePayload), enabled = true)
                    run("Rule saved") { repository.saveRule(rule) }
                    ruleName = ""; ruleMatch = ""; rulePayload = ""
                })
                if (rules.isEmpty()) EmptyState("No rules yet. Add one above.")
                rules.forEach { rule ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = rule.name, style = MaterialTheme.typography.bodyMedium)
                            Text(text = rule.trigger + " '" + rule.match + "' -> " + rule.action + " '" + rule.payload + "'", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                        }
                        ActionButton(text = "Delete", icon = Icons.Filled.Delete, filled = false, onClick = { run("Rule deleted") { repository.deleteRule(rule.id) } })
                    }
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Screen mirror", subtitle = "Accessibility snapshot of the phone screen")
                ToggleRow(title = "Screen mirror", description = "When on, the accessibility service publishes screen text snapshots that the band can show.", checked = mirror || settings.screenMirror, onCheckedChange = { enabled -> run("Mirror toggled") { repository.setScreenMirror(enabled) } })
                Text(text = snapshot.ifBlank { "No snapshot yet. Grant the BandForge accessibility service, then mirror will publish." }, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                ActionButton(text = "Open accessibility settings", icon = Icons.Filled.ScreenShare, filled = false, onClick = {
                    runCatching { context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }.onFailure { status = "Could not open settings: " + (it.message ?: "error") }
                })
            }
        }
    }
}

private data class HwKeyboard(val id: Int, val name: String)

private fun loadInputDevices(): List<HwKeyboard> {
    val ids = android.view.InputDevice.getDeviceIds().toList()
    return ids.mapNotNull { id ->
        val device = android.view.InputDevice.getDevice(id) ?: return@mapNotNull null
        val isKeyboard = (device.sources and android.view.InputDevice.SOURCE_KEYBOARD) != 0 ||
            (device.sources and android.view.InputDevice.SOURCE_DPAD) != 0
        if (isKeyboard && !device.isVirtual) HwKeyboard(device.id, device.name) else null
    }
}
