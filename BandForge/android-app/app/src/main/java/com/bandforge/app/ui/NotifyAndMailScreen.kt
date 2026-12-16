package com.bandforge.app.ui

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.NoteAdd
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Vibration
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.input.WatchInputSanitizer
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.Note
import com.bandforge.app.model.NotificationMode
import com.bandforge.app.notify.VibrationStudioStore
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.EmptyState
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.ToggleRow
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import androidx.core.app.NotificationManagerCompat
import kotlinx.coroutines.launch

@Composable
fun NotifyAndMailScreen(
    repository: DefaultBandForgeRepository,
    onOpenAppRules: () -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by repository.settings.collectAsState()
    val mail by repository.mail.collectAsState()
    val chat by repository.chat.collectAsState()
    val tasks by repository.tasks.collectAsState()
    val notes by repository.notes.collectAsState()
    val outbox by repository.outbox.collectAsState()

    var status by remember { mutableStateOf("") }
    var discordWebhook by remember { mutableStateOf(settings.discordWebhookUrl) }
    var discordChannel by remember { mutableStateOf(settings.discordChannelId) }
    LaunchedEffect(settings.discordWebhookUrl) { discordWebhook = settings.discordWebhookUrl }
    LaunchedEffect(settings.discordChannelId) { discordChannel = settings.discordChannelId }
    var mailReply by remember { mutableStateOf("") }
    var chatReply by remember { mutableStateOf("") }
    var selectedMailId by remember { mutableStateOf<String?>(null) }
    var selectedChatId by remember { mutableStateOf<String?>(null) }
    var noteTitle by remember { mutableStateOf("") }
    var noteBody by remember { mutableStateOf("") }
    var drainCode by remember { mutableStateOf("") }
    var vibSender by remember { mutableStateOf("") }
    var vibPatternText by remember { mutableStateOf("0,120,80,120") }
    var vibMessage by remember { mutableStateOf("") }
    val vibStore = remember { VibrationStudioStore(context) }

    fun run(msg: String, block: suspend () -> Result<Unit>) {
        scope.launch {
            status = msg + "..."
            val r = block()
            status = r.fold(onSuccess = { msg + " done" }, onFailure = { msg + " failed: " + (it.message ?: "error") })
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        GoogleSignInCard(repository = repository)

        BandNotificationCard(repository = repository, onStatus = { status = it })

        NotificationRulesCard(settings = settings, onOpen = onOpenAppRules)

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Google sync", subtitle = "Gmail, Chat, Tasks, Calendar and Keep")
                ActionButton(text = "Sync all Google services", icon = Icons.Filled.Refresh, onClick = {
                    scope.launch {
                        status = "Syncing Google..."
                        val r = repository.syncGoogle()
                        status = r.fold(onSuccess = { "Google sync done" }, onFailure = { "Google sync failed: " + (it.message ?: "error") })
                    }
                })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Refresh mail", icon = Icons.Filled.Mail, filled = false, onClick = { run("Mail refresh") { repository.refreshMail().map { } } })
                    ActionButton(text = "Refresh chat", icon = Icons.Filled.Send, filled = false, onClick = { run("Chat refresh") { repository.refreshChat().map { } } })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Refresh tasks", filled = false, onClick = { run("Tasks refresh") { repository.refreshTasks().map { } } })
                    ActionButton(text = "Refresh calendar", filled = false, onClick = { run("Calendar refresh") { repository.refreshCalendar().map { } } })
                    ActionButton(text = "Refresh Keep", filled = false, onClick = { run("Keep refresh") { repository.refreshKeep().map { } } })
                }
                if (status.isNotBlank()) Text(text = status, style = MaterialTheme.typography.bodySmall, color = Mint)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Gmail", subtitle = "${mail.size} thread(s)")
                if (mail.isEmpty()) EmptyState("No mail loaded. Sign in with Google and tap Sync all Google services.")
                mail.take(8).forEach { thread ->
                    Column(modifier = Modifier.fillMaxWidth().clickable { selectedMailId = thread.id }.padding(vertical = 4.dp)) {
                        Text(text = (if (thread.unread) "Unread: " else "") + thread.subject, style = MaterialTheme.typography.titleSmall)
                        Text(text = thread.sender + " - " + thread.snippet, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                    }
                }
                OutlinedTextField(value = mailReply, onValueChange = { mailReply = it }, label = { Text("Reply to selected mail") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
                ActionButton(text = "Send mail reply", icon = Icons.Filled.Send, enabled = selectedMailId != null && mailReply.isNotBlank(), onClick = {
                    val id = selectedMailId ?: return@ActionButton
                    run("Mail reply") { repository.sendMailReply(id, WatchInputSanitizer.sanitizeNote(mailReply)).map { } }
                })
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Google Chat", subtitle = "${chat.size} thread(s)")
                if (chat.isEmpty()) EmptyState("No chat threads loaded yet.")
                chat.take(8).forEach { thread ->
                    Column(modifier = Modifier.fillMaxWidth().clickable { selectedChatId = thread.id }.padding(vertical = 4.dp)) {
                        Text(text = thread.title.ifBlank { thread.space }, style = MaterialTheme.typography.titleSmall)
                        Text(text = thread.platform + " / " + thread.author + ": " + thread.body, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                    }
                }
                OutlinedTextField(value = chatReply, onValueChange = { chatReply = it }, label = { Text("Reply to selected chat") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
                ActionButton(text = "Send chat reply", icon = Icons.Filled.Send, enabled = selectedChatId != null && chatReply.isNotBlank(), onClick = {
                    val id = selectedChatId ?: return@ActionButton
                    run("Chat reply") { repository.sendChatReply(id, WatchInputSanitizer.sanitizeNote(chatReply)) }
                })
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Tasks", subtitle = "${tasks.size} task(s)")
                if (tasks.isEmpty()) EmptyState("No tasks loaded yet.")
                tasks.take(12).forEach { task ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Checkbox(checked = task.completed, onCheckedChange = { checked ->
                            run("Task update") { repository.toggleTask(task.id, checked) }
                        })
                        Text(text = task.title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                        Text(text = task.due, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                    }
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Discord bridge", subtitle = "Webhook and channel for wrist notifications")
                OutlinedTextField(value = discordWebhook, onValueChange = { discordWebhook = it }, label = { Text("Discord webhook URL") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(value = discordChannel, onValueChange = { discordChannel = it }, label = { Text("Channel ID") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Save Discord config", onClick = { run("Discord config") { repository.saveDiscordConfig(discordWebhook.trim(), discordChannel.trim()) } })
                    ActionButton(text = "Send Discord test", filled = false, onClick = { run("Discord test") { repository.sendDiscordTest() } })
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Vibration Studio", subtitle = "Per-sender patterns played on the band")
                Text(text = "Patterns are durations in ms, alternating pause and buzz, for example 0,120,80,120. Saved patterns are used by the notification relay when that sender posts.", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                OutlinedTextField(value = vibSender, onValueChange = { vibSender = it }, label = { Text("Sender name") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(value = vibPatternText, onValueChange = { vibPatternText = it }, label = { Text("Pattern ms, comma separated") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(text = "Save pattern", icon = Icons.Filled.Vibration, onClick = {
                        val pattern = vibPatternText.split(",").mapNotNull { it.trim().toLongOrNull() }
                        val sender = WatchInputSanitizer.sanitizeTitle(vibSender)
                        if (sender.isBlank() || pattern.isEmpty()) { vibMessage = "Enter a sender and at least one number." }
                        else { vibStore.setPattern(sender, pattern); vibMessage = "Saved pattern for " + sender }
                    })
                    ActionButton(text = "Play test", filled = false, onClick = {
                        val pattern = vibPatternText.split(",").mapNotNull { it.trim().toLongOrNull() }.ifEmpty { settings.vibrationPattern }
                        run("Vibration test") { repository.vibrationTest(pattern) }
                    })
                }
                if (vibMessage.isNotBlank()) Text(text = vibMessage, style = MaterialTheme.typography.bodySmall, color = Mint)
                Spacer(modifier = Modifier.height(4.dp))
                KeyValueRow("Saved senders", vibStore.patterns.keys.joinToString(", ").ifBlank { "None" })
                ActionButton(text = "Open notification access", filled = false, onClick = {
                    runCatching { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                        .onFailure { vibMessage = "Could not open settings: " + (it.message ?: "error") }
                })
                Text(text = "Notification relay mirrors Discord and chat notifications to notes on the wrist once notification access is granted.", style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Sticky notes", subtitle = "${notes.size} note(s) • outbox ${outbox.size} item(s)")
                OutlinedTextField(value = noteTitle, onValueChange = { noteTitle = it }, label = { Text("Note title") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(value = noteBody, onValueChange = { noteBody = it }, label = { Text("Note body") }, modifier = Modifier.fillMaxWidth(), minLines = 3)
                ActionButton(text = "Add sticky note", icon = Icons.Filled.NoteAdd, enabled = noteTitle.isNotBlank() || noteBody.isNotBlank(), onClick = {
                    val note = Note(id = "note-" + System.currentTimeMillis(), title = WatchInputSanitizer.sanitizeTitle(noteTitle.ifBlank { "Note" }), body = WatchInputSanitizer.sanitizeNote(noteBody), pinned = false, folder = "Sticky", source = "ui")
                    run("Note added") { repository.addNote(note) }
                    noteTitle = ""; noteBody = ""
                })
            }
        }

        notes.take(15).forEach { note ->
            BandForgeCard(padding = 12.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(text = note.title, style = MaterialTheme.typography.titleSmall)
                    Text(text = note.body, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                    Text(text = note.folder + " • " + note.source + (if (note.pinned) " • pinned" else ""), style = MaterialTheme.typography.labelSmall, color = Mint)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ActionButton(text = if (note.pinned) "Unpin" else "Pin", icon = Icons.Filled.PushPin, filled = false, onClick = { run("Pin toggle") { repository.togglePin(note.id) } })
                        ActionButton(text = "Respawn sticky", filled = false, onClick = { run("Sticky respawn") { repository.respawnSticky(note.id) } })
                        ActionButton(text = "Delete", icon = Icons.Filled.Delete, filled = false, onClick = { run("Note deleted") { repository.deleteNote(note.id) } })
                    }
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(title = "Outbox", subtitle = "Drain replies, completed tasks and drafts from the watch")
                Text(text = "Replies: " + outbox.replies.size + " • Tasks: " + outbox.completedTaskIds.size + " • Remote: " + outbox.remoteCommands.size + " • Drafts: " + outbox.noteDrafts.size, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                OutlinedTextField(value = drainCode, onValueChange = { drainCode = it }, label = { Text("Pairing / drain code") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                ActionButton(text = "Drain outbox", icon = Icons.Filled.Send, enabled = drainCode.isNotBlank(), onClick = {
                    scope.launch {
                        status = "Draining outbox..."
                        val r = repository.drainOutbox(WatchInputSanitizer.sanitizeDraft(drainCode))
                        status = r.fold(onSuccess = { "Drained " + it + " item(s)" }, onFailure = { "Drain failed: " + (it.message ?: "error") })
                    }
                })
            }
        }
    }
}

/**
 * Live notification-relay control: permission status, real send tests and the
 * settings the relay reads on every posted notification.
 */
@Composable
private fun BandNotificationCard(
    repository: DefaultBandForgeRepository,
    onStatus: (String) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by repository.settings.collectAsState()
    val lifecycleOwner = LocalLifecycleOwner.current
    var listenerEnabled by remember {
        mutableStateOf(
            NotificationManagerCompat.getEnabledListenerPackages(context)
                .contains(context.packageName)
        )
    }
    var notificationPermissionGranted by remember {
        mutableStateOf(hasNotificationRuntimePermission(context))
    }
    var smsPermissionGranted by remember {
        mutableStateOf(hasPermission(context, Manifest.permission.SEND_SMS))
    }
    var answerCallsGranted by remember {
        mutableStateOf(hasPermission(context, Manifest.permission.ANSWER_PHONE_CALLS))
    }
    var phoneDndOn by remember { mutableStateOf(isPhoneDndOn(context)) }

    // Settings and the notification-access toggle happen in system screens; refresh
    // the status rows whenever the user returns to this page.
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                listenerEnabled = NotificationManagerCompat.getEnabledListenerPackages(context)
                    .contains(context.packageName)
                notificationPermissionGranted = hasNotificationRuntimePermission(context)
                smsPermissionGranted = hasPermission(context, Manifest.permission.SEND_SMS)
                answerCallsGranted = hasPermission(context, Manifest.permission.ANSWER_PHONE_CALLS)
                phoneDndOn = isPhoneDndOn(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        notificationPermissionGranted = granted || hasNotificationRuntimePermission(context)
        onStatus(if (notificationPermissionGranted) "Notification permission granted" else "Notification permission denied")
    }
    val smsPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        smsPermissionGranted = hasPermission(context, Manifest.permission.SEND_SMS)
        answerCallsGranted = hasPermission(context, Manifest.permission.ANSWER_PHONE_CALLS)
        val smsGranted = grants[Manifest.permission.SEND_SMS] == true || smsPermissionGranted
        if (smsGranted) {
            scope.launch {
                repository.saveSettings(
                    repository.settings.value.copy(quickSmsReplies = true)
                )
            }
            onStatus("Quick SMS replies enabled")
        } else {
            onStatus("SMS permission denied - quick replies stay off")
        }
    }

    fun run(msg: String, block: suspend () -> Result<Unit>) {
        scope.launch {
            onStatus(msg + "...")
            val result = block()
            onStatus(
                result.fold(
                    onSuccess = { msg + " done" },
                    onFailure = { msg + " failed: " + (it.message ?: "error") }
                )
            )
        }
    }

    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionHeader(
                title = "Band notifications",
                subtitle = if (listenerEnabled) {
                    "Relay active - every app is sent by default"
                } else {
                    "Notification access is OFF - nothing can reach the band"
                }
            )
            KeyValueRow(
                "Notification access",
                if (listenerEnabled) "Granted" else "Not granted"
            )
            KeyValueRow(
                "App notifications",
                if (notificationPermissionGranted) "Allowed" else "Blocked on Android 13+"
            )
            KeyValueRow(
                "Phone Do Not Disturb",
                if (phoneDndOn) "On - banners still mirror, buzz skipped" else "Off",
                valueColor = if (phoneDndOn) Gold else TextSecondary
            )
            if (!listenerEnabled) {
                ActionButton(
                    text = "Grant notification access",
                    icon = Icons.Filled.Refresh,
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        }.onFailure { onStatus("Could not open settings: ${it.message ?: "error"}") }
                    }
                )
            }
            if (!notificationPermissionGranted) {
                ActionButton(
                    text = "Allow app notifications",
                    icon = Icons.Filled.Refresh,
                    filled = false,
                    onClick = {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else {
                            notificationPermissionGranted = true
                        }
                    }
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Test notification",
                    icon = Icons.Filled.Send,
                    onClick = { run("Test notification") { repository.sendTestNotification() } }
                )
                ActionButton(
                    text = "Test call",
                    icon = Icons.Filled.Vibration,
                    filled = false,
                    onClick = { run("Test call") { repository.sendTestCall() } }
                )
            }
            ActionButton(
                text = "Stop test call",
                filled = false,
                onClick = { run("Stop test call") { repository.stopTestCall() } }
            )
            ToggleRow(
                title = "Relay notifications",
                description = "Master switch for every app",
                checked = settings.notificationsEnabled,
                onCheckedChange = { enabled ->
                    run("Save relay switch") {
                        repository.saveSettings(settings.copy(notificationsEnabled = enabled))
                    }
                }
            )
            ToggleRow(
                title = "All apps by default",
                description = "Off = only apps with an explicit rule are relayed",
                checked = settings.allAppsByDefault,
                onCheckedChange = { enabled ->
                    run("Save default rule") {
                        repository.saveSettings(settings.copy(allAppsByDefault = enabled))
                    }
                }
            )
            ToggleRow(
                title = "Calls ring on the band",
                description = "Dialer, Discord, WhatsApp and Meet calls use the call UI",
                checked = settings.callsToBand,
                onCheckedChange = { enabled ->
                    run("Save call toggle") {
                        repository.saveSettings(settings.copy(callsToBand = enabled))
                    }
                }
            )
            ToggleRow(
                title = "Quick SMS replies on calls",
                description = "Offer reply-to-reject texts on the watch; needs SMS and call permissions",
                checked = settings.quickSmsReplies,
                onCheckedChange = { enabled ->
                    if (!enabled) {
                        run("Save SMS reply toggle") {
                            repository.saveSettings(settings.copy(quickSmsReplies = false))
                        }
                    } else if (smsPermissionGranted) {
                        run("Save SMS reply toggle") {
                            repository.saveSettings(settings.copy(quickSmsReplies = true))
                        }
                    } else {
                        val wanted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            arrayOf(
                                Manifest.permission.SEND_SMS,
                                Manifest.permission.ANSWER_PHONE_CALLS
                            )
                        } else {
                            arrayOf(Manifest.permission.SEND_SMS)
                        }
                        smsPermissionLauncher.launch(wanted)
                    }
                }
            )
            Text(
                text = "SMS permission: " + (if (smsPermissionGranted) "granted" else "not granted") +
                    " • Call rejection permission: " + (if (answerCallsGranted) "granted" else "not granted"),
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
            ToggleRow(
                title = "Sync DND to band",
                description = "Mirror the band's Do Not Disturb state and silence extra buzz while phone DND is on",
                checked = settings.dndSync,
                onCheckedChange = { enabled ->
                    run("Save DND sync") { repository.setDnd(enabled) }
                }
            )
            ToggleRow(
                title = "Extra vibration patterns",
                description = "Buzz the Vibration Studio pattern for matching senders",
                checked = settings.notificationVibration,
                onCheckedChange = { enabled ->
                    run("Save vibration toggle") {
                        repository.saveSettings(settings.copy(notificationVibration = enabled))
                    }
                }
            )
        }
    }
}

private fun hasPermission(context: Context, permission: String): Boolean =
    ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

private fun hasNotificationRuntimePermission(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        hasPermission(context, Manifest.permission.POST_NOTIFICATIONS)

private fun isPhoneDndOn(context: Context): Boolean {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return false
    return manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
}

/** Entry point to the full installed-app rule editor. */
@Composable
private fun NotificationRulesCard(
    settings: BandForgeSettings,
    onOpen: () -> Unit
) {
    val blocked = settings.notificationRules.count { it.mode == NotificationMode.BLOCK }
    val silent = settings.notificationRules.count { it.mode == NotificationMode.SILENT }
    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionHeader(
                title = "Per-app rules",
                subtitle = if (settings.allAppsByDefault) {
                    "All apps allowed by default"
                } else {
                    "New apps blocked by default"
                }
            )
            Text(
                text = "$blocked blocked • $silent silent • tune any installed app",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
            ActionButton(
                text = "Choose apps",
                icon = Icons.Filled.Tune,
                filled = false,
                onClick = onOpen
            )
        }
    }
}
