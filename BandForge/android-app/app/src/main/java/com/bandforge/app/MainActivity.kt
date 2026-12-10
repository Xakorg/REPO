package com.bandforge.app

import android.content.Intent
import android.view.InputDevice
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.bandforge.app.model.AutomationRule
import com.bandforge.app.model.Gesture
import com.bandforge.app.model.InkPoint
import com.bandforge.app.model.InkStroke
import com.bandforge.app.model.ItemType
import com.bandforge.app.model.Note
import com.bandforge.app.model.RemoteDevice
import com.bandforge.app.model.RemoteTarget
import com.bandforge.app.model.RuleAction
import com.bandforge.app.model.RuleTrigger
import com.bandforge.app.model.WebhookConfig
import com.bandforge.app.model.WebhookMethod
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.AccentPill
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.BulletRow
import com.bandforge.app.ui.components.ConnectionCard
import com.bandforge.app.ui.components.EmptyState
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.components.OnboardingBanner
import com.bandforge.app.ui.components.LabeledSlider
import com.bandforge.app.ui.components.ProgressRow
import com.bandforge.app.ui.components.QuickStats
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.SignalRadar
import com.bandforge.app.ui.components.Sparkline
import com.bandforge.app.ui.components.ShortcutsRow
import com.bandforge.app.ui.theme.BandForgeTheme
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextPrimary
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Single-activity host. A Material 3 [Scaffold] renders a [NavHost] as content and a
 * five-tab [NavigationBar] as the bottom bar: Home, Faces & OS, Notify & Mail, Automate,
 * Sync & API.
 */
class MainActivity : ComponentActivity() {

    private val repository: DefaultBandForgeRepository by lazy {
        (application as BandForgeApp).repository
    }

    private val pickLogLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { handleLogUri(it) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            BandForgeTheme {
                BandForgeRoot(repository, pickLogLauncher)
            }
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    /**
     * When a physical keyboard is locked to the band, its keystrokes are mirrored as the
     * live draft instead of editing the phone UI.
     */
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
                    lifecycleScopeLaunch {
                        repository.refreshStore()
                    }
                }
            }
        }
    }

    private fun handleLogUri(uri: Uri) {
        lifecycleScopeLaunch {
            // Sequential suspend calls in the coroutine: no suspend call is
            // nested inside a non-suspend onSuccess lambda.
            val first = repository.parseWatchLog(uri).getOrNull()?.firstOrNull()
                ?: return@lifecycleScopeLaunch
            if (repository.pairWatch(first).isSuccess) {
                repository.completeOnboarding()
            }
        }
    }

    private fun lifecycleScopeLaunch(block: suspend () -> Unit) {
        lifecycleScope.launch { block() }
    }
}

/** The five primary destinations. */
enum class Destination(val route: String, val label: String, val icon: ImageVector) {
    HOME("home", "Home", Icons.Filled.Home),
    FACES("faces", "Faces & OS", Icons.Filled.Layers),
    NOTIFY("notify", "Notify & Mail", Icons.Filled.Mail),
    AUTOMATE("automate", "Automate", Icons.Filled.AutoAwesome),
    SYNC("sync", "Sync & API", Icons.Filled.Sync)
}

@Composable
fun BandForgeRoot(
    repository: DefaultBandForgeRepository,
    pickLogLauncher: ActivityResultLauncher<Array<String>>
) {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: Destination.HOME.route

    Scaffold(
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceVariant) {
                Destination.values().forEach { destination ->
                    NavigationBarItem(
                        selected = currentRoute == destination.route,
                        onClick = {
                            if (currentRoute != destination.route) {
                                navController.navigate(destination.route) {
                                    popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            }
                        },
                        icon = { Icon(destination.icon, contentDescription = destination.label) },
                        label = { Text(destination.label) }
                    )
                }
            }
        }
    ) { innerPadding ->
        NavHost(
            navController = navController,
            startDestination = Destination.HOME.route,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            composable(Destination.HOME.route) {
                HomeScreen(
                    repository = repository,
                    pickLogLauncher = pickLogLauncher,
                    onNavigate = { dest ->
                        navController.navigate(dest.route) {
                            popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                            launchSingleTop = true
                            restoreState = true
                        }
                    }
                )
            }
            composable(Destination.FACES.route) {
                FacesOsScreen(repository)
            }
            composable(Destination.NOTIFY.route) {
                NotifyMailScreen(repository)
            }
            composable(Destination.AUTOMATE.route) {
                AutomateScreen(repository)
            }
            composable(Destination.SYNC.route) {
                SyncApiScreen(repository)
            }
        }
    }
}

/* ====================================================================== Home */

@Composable
fun HomeScreen(
    repository: DefaultBandForgeRepository,
    pickLogLauncher: ActivityResultLauncher<Array<String>>,
    onNavigate: (Destination) -> Unit
) {
    val status by repository.bandStatus.collectAsState()
    val flash by repository.flashProgress.collectAsState()
    val onboarding by repository.onboarding.collectAsState()
    val settings by repository.settings.collectAsState()
    val heartRate by repository.heartRate.collectAsState()
    val steps by repository.steps.collectAsState()
    val nap by repository.nap.collectAsState()
    val logs by repository.logs.collectAsState()
    val scope = rememberCoroutineScope()
    var napMinutes by remember(settings.napMinutes) { mutableStateOf(settings.napMinutes.toFloat()) }
    var showManual by remember { mutableStateOf(false) }
    var manualMac by remember { mutableStateOf("") }
    var manualKey by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
    ) {
        if (onboarding.required) {
            OnboardingBanner(
                state = onboarding,
                onPickLog = { pickLogLauncher.launch(arrayOf("*/*")) },
                onManualPair = { showManual = !showManual }
            )
        }

        if (showManual) {
            BandForgeCard {
                SectionHeader("Manual pairing", "Enter the band MAC and 16-byte (32 hex) auth key")
                OutlinedTextField(
                    value = manualMac,
                    onValueChange = { manualMac = it },
                    label = { Text("MAC address (AA:BB:CC:DD:EE:FF)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = manualKey,
                    onValueChange = { manualKey = it },
                    label = { Text("Auth key (32 hex chars)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = "Pair",
                        onClick = {
                            scope.launch {
                                repository.pairManualDevice(manualMac, manualKey, "Mi Band 8")
                                    .onSuccess { repository.completeOnboarding() }
                            }
                        },
                        filled = true
                    )
                    ActionButton(
                        text = "Cancel",
                        onClick = { showManual = false },
                        filled = false
                    )
                }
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

        QuickStats(
            battery = status.batteryPercent,
            heartRate = heartRate.lastOrNull()?.value ?: 0,
            steps = steps.lastOrNull()?.value ?: 0
        )

        ShortcutsRow(
            onFaces = { onNavigate(Destination.FACES) },
            onNotify = { onNavigate(Destination.NOTIFY) },
            onAutomate = { onNavigate(Destination.AUTOMATE) },
            onSync = { onNavigate(Destination.SYNC) }
        )

        BandForgeCard {
            SectionHeader("Live telemetry", "Heart-rate and step samples streamed from the band")
            KeyValueRow("Signal", "${status.rssi} dBm", if (status.rssi > -70) Mint else Gold)
            Sparkline(
                values = heartRate.takeLast(48).map { it.value.toFloat() },
                modifier = Modifier.fillMaxWidth().height(56.dp),
                lineColor = Crimson
            )
            ProgressRow(
                label = "Heart-rate samples",
                progress = (heartRate.size / 120f).coerceIn(0f, 1f),
                accent = Crimson
            )
            Sparkline(
                values = steps.takeLast(48).map { it.value.toFloat() },
                modifier = Modifier.fillMaxWidth().height(56.dp),
                lineColor = Mint
            )
            ProgressRow(
                label = "Step samples",
                progress = (steps.size / 120f).coerceIn(0f, 1f),
                accent = Mint
            )
            SignalRadar(
                rssi = status.rssi,
                connected = status.connected,
                modifier = Modifier.fillMaxWidth().height(120.dp)
            )
            KeyValueRow("Last seen", if (status.lastSeenMs == 0L) "never" else "${status.lastSeenMs}")
            KeyValueRow("Paused", if (status.paused) "yes" else "no")
        }

        BandForgeCard {
            SectionHeader("Band controls", "Pause, do-not-disturb, heart-rate zone and power nap")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Pause band link", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Switch(
                    checked = settings.paused,
                    onCheckedChange = { scope.launch { repository.saveSettings(settings.copy(paused = it)) } }
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Sync do-not-disturb", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Switch(
                    checked = settings.dndSync,
                    onCheckedChange = { scope.launch { repository.setDnd(it) } }
                )
            }
            LabeledSlider(
                label = "HR zone alert",
                value = settings.hrZoneAlert.toFloat(),
                range = 100f..200f,
                onValueChange = { value ->
                    scope.launch {
                        repository.saveSettings(settings.copy(hrZoneAlert = value.roundToInt()))
                    }
                },
                valueLabel = "${settings.hrZoneAlert} bpm"
            )
            LabeledSlider(
                label = "Resting heart rate",
                value = settings.restingHr.toFloat(),
                range = 40f..120f,
                onValueChange = { value ->
                    scope.launch {
                        repository.saveSettings(settings.copy(restingHr = value.roundToInt()))
                    }
                },
                valueLabel = "${settings.restingHr} bpm"
            )
            LabeledSlider(
                label = "Power nap length",
                value = napMinutes,
                range = 5f..60f,
                onValueChange = { napMinutes = it },
                valueLabel = "${napMinutes.roundToInt()} min"
            )
            KeyValueRow("Nap phase", nap.phase)
            KeyValueRow("Nap heart rate", if (nap.heartRate > 0) "${nap.heartRate} bpm" else "—")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = if (nap.active) "Restart nap (${napMinutes.roundToInt()}m)" else "Start power nap",
                    onClick = { scope.launch { repository.startPowerNap(napMinutes.roundToInt()) } },
                    filled = true
                )
                ActionButton(
                    text = "Stop nap",
                    onClick = { scope.launch { repository.stopPowerNap() } },
                    filled = false,
                    enabled = nap.active
                )
            }
        }

        BandForgeCard {
            SectionHeader("Recent logs", "Newest entries from the band link")
            if (logs.isEmpty()) {
                EmptyState("No log entries yet.")
            } else {
                logs.takeLast(10).forEach { line ->
                    Text(
                        text = line,
                        style = MaterialTheme.typography.labelSmall,
                        color = TextSecondary,
                        modifier = Modifier.padding(vertical = 1.dp)
                    )
                }
            }
        }
    }
}

/* =================================================================== Faces & OS */

@Composable
fun FacesOsScreen(repository: DefaultBandForgeRepository) {
    val storeItems by repository.storeItems.collectAsState()
    val status by repository.bandStatus.collectAsState()
    val flash by repository.flashProgress.collectAsState()
    val scope = rememberCoroutineScope()
    val binPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { scope.launch { repository.flashLocalBin(it) { } } }
    }
    var query by remember { mutableStateOf("") }
    var typeFilter by remember { mutableStateOf("all") }
    var sortMode by remember { mutableStateOf("Title") }
    var flashingId by remember { mutableStateOf("") }
    var flashPct by remember { mutableStateOf(0f) }
    LaunchedEffect(Unit) {
        if (storeItems.isEmpty()) repository.refreshStore()
    }
    val visibleItems = storeItems
        .filter { item ->
            (typeFilter == "all" || item.type == typeFilter) &&
                (query.isBlank() ||
                    item.title.contains(query, ignoreCase = true) ||
                    item.description.contains(query, ignoreCase = true) ||
                    item.authorName.contains(query, ignoreCase = true) ||
                    item.version.contains(query, ignoreCase = true))
        }
        .sortedWith(
            when (sortMode) {
                "Newest" -> compareByDescending { it.createdAtMs }
                "Downloads" -> compareByDescending { it.downloads }
                else -> compareBy(String.CASE_INSENSITIVE_ORDER) { it.title }
            }
        )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
    ) {
        BandForgeCard {
            SectionHeader("BandForge OS", "Bundled container and flash state")
            KeyValueRow("OS flashed", if (status.osFlashed) "Yes" else "No", if (status.osFlashed) Mint else Gold)
            KeyValueRow("Variant", "Strict · 638,121 B · magic 0x1234A55A")
            KeyValueRow("JS slot", "10,087 B · 7 JSON tokens")
            if (flash.active) {
                ProgressRow(label = "Flash ${flash.phase}", progress = flash.progress, accent = Gold)
            } else if (flash.message.isNotBlank()) {
                KeyValueRow("Last flash", flash.message, TextSecondary)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Re-Flash BandForge OS",
                    onClick = { scope.launch { repository.reflashBandForgeOs() } },
                    filled = true
                )
                ActionButton(
                    text = "Flash local .bin",
                    onClick = { binPicker.launch(arrayOf("application/octet-stream", "application/zip", "*/*")) },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader(
                title = "Watchface & OS store",
                subtitle = "Verified containers from the BandForge store",
                trailing = { ActionButton(text = "Refresh", onClick = { scope.launch { repository.refreshStore() } }, filled = false) }
            )
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text("Search faces and apps") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "All",
                    onClick = { typeFilter = "all" },
                    filled = typeFilter == "all"
                )
                ItemType.ALL.forEach { type ->
                    ActionButton(
                        text = ItemType.label(type),
                        onClick = { typeFilter = type },
                        filled = typeFilter == type
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("Title", "Newest", "Downloads").forEach { mode ->
                    ActionButton(
                        text = mode,
                        onClick = { sortMode = mode },
                        filled = sortMode == mode
                    )
                }
            }
            KeyValueRow("Showing", "${visibleItems.size} of ${storeItems.size}")
            if (visibleItems.isEmpty()) {
                EmptyState("No store items match. Tap Refresh to fetch the catalogue.")
            } else {
                visibleItems.forEach { item ->
                    KeyValueRow("${item.title} v${item.version}", item.description, TextPrimary, maxLines = 3)
                    KeyValueRow(
                        "Author",
                        listOf(item.authorName, "${item.downloads} downloads").filter { it.isNotBlank() }.joinToString(" · ")
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            AccentPill(
                                if (item.type == ItemType.OS_APP) "OS App" else "Watchface",
                                Emerald
                            )
                            if (item.verified) AccentPill("Verified", Mint)
                        }
                        ActionButton(
                            text = if (flashingId == item.id) "Flashing…" else "Flash",
                            onClick = {
                                flashingId = item.id
                                flashPct = 0f
                                scope.launch {
                                    repository.downloadAndFlash(item) { pct -> flashPct = pct }
                                    flashingId = ""
                                }
                            },
                            filled = false,
                            enabled = flashingId.isEmpty()
                        )
                    }
                    if (flashingId == item.id) {
                        ProgressRow(label = "Flashing ${item.title}", progress = flashPct, accent = Gold)
                    }
                }
            }
        }
    }
}

/* ================================================================ Notify & Mail */

@Composable
fun NotifyMailScreen(repository: DefaultBandForgeRepository) {
    val mail by repository.mail.collectAsState()
    val chat by repository.chat.collectAsState()
    val tasks by repository.tasks.collectAsState()
    val notes by repository.notes.collectAsState()
    val google by repository.googleStatus.collectAsState()
    val settings by repository.settings.collectAsState()
    val scope = rememberCoroutineScope()

    var webhookUrl by remember(settings.discordWebhookUrl) { mutableStateOf(settings.discordWebhookUrl) }
    var channelId by remember(settings.discordChannelId) { mutableStateOf(settings.discordChannelId) }
    var noteTitle by remember { mutableStateOf("") }
    var noteBody by remember { mutableStateOf("") }
    var mailReplies by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var chatReplies by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var patternText by remember(settings.vibrationPattern) {
        mutableStateOf(settings.vibrationPattern.joinToString(","))
    }
    var keywordsText by remember(settings.keywords) {
        mutableStateOf(settings.keywords.joinToString(", "))
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
    ) {
        BandForgeCard {
            SectionHeader("Mail & Chat", "Gmail and Google Chat feeds synced to the band")
            KeyValueRow("Google account", if (google.email.isBlank()) "not signed in" else google.email)
            KeyValueRow("Gmail", if (google.gmailConnected) "connected" else "off")
            KeyValueRow("Google Chat", if (google.chatConnected) "connected" else "off")
            ActionButton(
                text = "Refresh mail & chat",
                onClick = {
                    scope.launch {
                        repository.refreshMail()
                        repository.refreshChat()
                    }
                },
                filled = false
            )
            if (mail.isEmpty()) EmptyState("No mail cached. Sign in under Sync & API and refresh.")
            mail.take(6).forEach { thread ->
                BulletRow("${thread.sender}: ${thread.subject}")
                if (thread.snippet.isNotBlank()) BulletRow(thread.snippet)
                OutlinedTextField(
                    value = mailReplies[thread.id] ?: "",
                    onValueChange = { mailReplies = mailReplies + (thread.id to it) },
                    label = { Text("Reply to ${thread.sender}") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                ActionButton(
                    text = "Send mail reply",
                    onClick = {
                        val body = mailReplies[thread.id].orEmpty()
                        scope.launch {
                            repository.sendMailReply(thread.id, body)
                                .onSuccess { mailReplies = mailReplies - thread.id }
                        }
                    },
                    filled = false,
                    enabled = !mailReplies[thread.id].isNullOrBlank()
                )
            }
            if (chat.isNotEmpty()) {
                SectionHeader("Chat threads", null)
                chat.take(6).forEach { thread ->
                    BulletRow("[${thread.platform}] ${thread.title}: ${thread.body}")
                    OutlinedTextField(
                        value = chatReplies[thread.id] ?: "",
                        onValueChange = { chatReplies = chatReplies + (thread.id to it) },
                        label = { Text("Reply in ${thread.title}") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    ActionButton(
                        text = "Send chat reply",
                        onClick = {
                            val body = chatReplies[thread.id].orEmpty()
                            scope.launch {
                                repository.sendChatReply(thread.id, body)
                                    .onSuccess { chatReplies = chatReplies - thread.id }
                            }
                        },
                        filled = false,
                        enabled = !chatReplies[thread.id].isNullOrBlank()
                    )
                }
            }
        }

        BandForgeCard {
            SectionHeader(
                title = "Google Tasks",
                subtitle = "Tick tasks off here or from the band outbox",
                trailing = {
                    ActionButton(
                        text = "Refresh tasks",
                        onClick = { scope.launch { repository.refreshTasks() } },
                        filled = false
                    )
                }
            )
            if (tasks.isEmpty()) {
                EmptyState("No tasks cached. Sign in under Sync & API and refresh.")
            } else {
                tasks.forEach { task ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = task.title,
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (task.completed) TextSecondary else TextPrimary
                            )
                            Text(
                                text = listOf(task.listName, task.due).filter { it.isNotBlank() }.joinToString(" · "),
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                        Switch(
                            checked = task.completed,
                            onCheckedChange = { done ->
                                scope.launch { repository.toggleTask(task.id, done) }
                            }
                        )
                    }
                }
            }
        }

        BandForgeCard {
            SectionHeader("Vibration & emergency keywords", "Pattern is comma-separated ms durations (pause, vibrate, pause, vibrate…)")
            OutlinedTextField(
                value = patternText,
                onValueChange = { patternText = it },
                label = { Text("Vibration pattern (ms)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = keywordsText,
                onValueChange = { keywordsText = it },
                label = { Text("Emergency keywords (comma-separated)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Save pattern & keywords",
                    onClick = {
                        val pattern = patternText.split(",").mapNotNull { it.trim().toLongOrNull() }
                        val words = keywordsText.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                        scope.launch {
                            repository.saveSettings(
                                settings.copy(
                                    vibrationPattern = pattern.ifEmpty { settings.vibrationPattern },
                                    keywords = words.ifEmpty { settings.keywords }
                                )
                            )
                        }
                    },
                    filled = true
                )
                ActionButton(
                    text = "Test vibration",
                    onClick = {
                        val pattern = patternText.split(",").mapNotNull { it.trim().toLongOrNull() }
                        scope.launch {
                            repository.vibrationTest(pattern.ifEmpty { settings.vibrationPattern })
                        }
                    },
                    filled = false
                )
            }
            if (settings.keywords.isNotEmpty()) {
                KeyValueRow("Active keywords", settings.keywords.joinToString(", "))
            }
        }

        BandForgeCard {
            SectionHeader("Discord bridge", "Webhook URL and channel id")
            OutlinedTextField(
                value = webhookUrl,
                onValueChange = { webhookUrl = it },
                label = { Text("Webhook URL") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = channelId,
                onValueChange = { channelId = it },
                label = { Text("Channel id") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Save Discord",
                    onClick = { scope.launch { repository.saveDiscordConfig(webhookUrl, channelId) } },
                    filled = true
                )
                ActionButton(
                    text = "Send test",
                    onClick = { scope.launch { repository.sendDiscordTest() } },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader("Sticky notes", "Pinned reminders that respawn on dismissal")
            OutlinedTextField(
                value = noteTitle,
                onValueChange = { noteTitle = it },
                label = { Text("Title") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = noteBody,
                onValueChange = { noteBody = it },
                label = { Text("Body") },
                modifier = Modifier.fillMaxWidth()
            )
            ActionButton(
                text = "Add pinned note",
                onClick = {
                    if (noteTitle.isNotBlank() || noteBody.isNotBlank()) {
                        scope.launch {
                            repository.addNote(
                                Note(
                                    id = "note_${System.currentTimeMillis()}",
                                    title = noteTitle.ifBlank { "BandForge note" },
                                    body = noteBody,
                                    pinned = true,
                                    source = "offline"
                                )
                            )
                            noteTitle = ""
                            noteBody = ""
                        }
                    }
                },
                filled = true
            )
            if (notes.isEmpty()) EmptyState("No notes yet.")
            notes.forEach { note ->
                KeyValueRow(note.title, note.body, TextPrimary, maxLines = 2)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = if (note.pinned) "Unpin" else "Pin",
                        onClick = { scope.launch { repository.togglePin(note.id) } },
                        filled = false
                    )
                    ActionButton(
                        text = "Respawn",
                        onClick = { scope.launch { repository.respawnSticky(note.id) } },
                        filled = false
                    )
                    ActionButton(
                        text = "Delete",
                        onClick = { scope.launch { repository.deleteNote(note.id) } },
                        filled = false
                    )
                }
            }
        }
    }
}

/* ==================================================================== Automate */

@Composable
fun AutomateScreen(repository: DefaultBandForgeRepository) {
    val settings by repository.settings.collectAsState()
    val rules by repository.rules.collectAsState()
    val mirror by repository.screenMirror.collectAsState()
    val snapshot by repository.screenSnapshot.collectAsState()
    val audio by repository.audio.collectAsState()
    val tracks by repository.tracks.collectAsState()
    val typing by repository.typing.collectAsState()
    val scope = rememberCoroutineScope()

    var selectedGesture by remember { mutableStateOf(Gesture.SINGLE) }
    var webhookMethod by remember { mutableStateOf(WebhookMethod.POST) }
    var webhookUrl by remember(settings.webhooks) {
        mutableStateOf(settings.webhooks.firstOrNull { it.gesture == Gesture.SINGLE }?.url ?: "")
    }
    var remoteType by remember { mutableStateOf(RemoteTarget.PC) }
    var remoteName by remember { mutableStateOf("") }
    var remoteHost by remember { mutableStateOf("") }
    var remotePort by remember { mutableStateOf("8791") }
    var scannedRemotes by remember { mutableStateOf<List<RemoteDevice>>(emptyList()) }
    var scanning by remember { mutableStateOf(false) }
    var ruleName by remember { mutableStateOf("") }
    var ruleTrigger by remember { mutableStateOf(RuleTrigger.GESTURE) }
    var ruleMatch by remember { mutableStateOf("") }
    var ruleAction by remember { mutableStateOf(RuleAction.WEBHOOK) }
    var rulePayload by remember { mutableStateOf("") }
    var ruleEnabled by remember { mutableStateOf(true) }
    var typingDraft by remember(typing.liveText) { mutableStateOf(typing.liveText) }
    var scribbleCells by remember { mutableStateOf<List<Int>>(emptyList()) }
    var photoPath by remember { mutableStateOf("") }
    val keyboardDevices = remember {
        InputDevice.getDeviceIds()
            .toList()
            .mapNotNull { id -> InputDevice.getDevice(id) }
            .filter { device -> (device.sources and InputDevice.SOURCE_KEYBOARD) != 0 }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
    ) {
        BandForgeCard {
            SectionHeader("Gesture webhooks", "HTTP POST fired on band gestures")
            settings.webhooks.forEach { hook ->
                KeyValueRow(
                    hook.gesture,
                    if (hook.url.isBlank()) "not configured" else hook.url,
                    if (hook.url.isBlank()) TextSecondary else Mint
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Gesture.ALL.forEach { gesture ->
                    ActionButton(
                        text = gesture,
                        onClick = {
                            selectedGesture = gesture
                            webhookUrl = settings.webhooks.firstOrNull { it.gesture == gesture }?.url ?: ""
                        },
                        filled = selectedGesture == gesture
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                WebhookMethod.ALL.forEach { method ->
                    ActionButton(
                        text = method,
                        onClick = { webhookMethod = method },
                        filled = webhookMethod == method
                    )
                }
            }
            OutlinedTextField(
                value = webhookUrl,
                onValueChange = { webhookUrl = it },
                label = {
                    Text(
                        if (webhookMethod == WebhookMethod.MQTT) "Broker URL for $selectedGesture"
                        else "Webhook URL for $selectedGesture"
                    )
                },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Save webhook",
                    onClick = {
                        scope.launch {
                            val existing = settings.webhooks.firstOrNull { it.gesture == selectedGesture }
                            repository.saveWebhook(
                                WebhookConfig(
                                    gesture = selectedGesture,
                                    method = webhookMethod,
                                    url = if (webhookMethod == WebhookMethod.MQTT) "" else webhookUrl.trim(),
                                    body = existing?.body ?: "{\"gesture\":\"%s\"}",
                                    brokerUrl = if (webhookMethod == WebhookMethod.MQTT) webhookUrl.trim() else "",
                                    topic = existing?.topic.orEmpty(),
                                    enabled = true
                                )
                            )
                        }
                    },
                    filled = true
                )
                ActionButton(
                    text = "Test",
                    onClick = { scope.launch { repository.testWebhook(selectedGesture) } },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader("Remotes", "Apple TV, LG TV and desktop agents")
            if (settings.pairedRemotes.isEmpty()) {
                EmptyState("No remotes paired yet.")
            }
            settings.pairedRemotes.forEach { remote ->
                KeyValueRow(
                    "${remote.name} (${remote.type})",
                    if (remote.host.isBlank()) remote.address else "${remote.host}:${remote.port}",
                    TextPrimary
                )
                ActionButton(
                    text = "Test ${remote.name}",
                    onClick = { scope.launch { repository.sendRemoteCommand(remote.name, "power") } },
                    filled = false
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RemoteTarget.ALL.forEach { target ->
                    ActionButton(
                        text = target,
                        onClick = { remoteType = target },
                        filled = remoteType == target
                    )
                }
            }
            if (scanning) {
                KeyValueRow("LAN scan", "Listening for bridges…")
            }
            scannedRemotes.forEach { remote ->
                KeyValueRow(
                    "Found: ${remote.name} (${remote.type})",
                    "${remote.host}:${remote.port}",
                    Mint
                )
                ActionButton(
                    text = "Pair ${remote.name}",
                    onClick = { scope.launch { repository.pairRemote(remote) } },
                    filled = false
                )
            }
            ActionButton(
                text = if (scanning) "Scanning…" else "Scan LAN for bridges",
                onClick = {
                    scanning = true
                    scope.launch {
                        scannedRemotes = repository.scanRemotes()
                        scanning = false
                    }
                },
                filled = false,
                enabled = !scanning
            )
            OutlinedTextField(
                value = remoteName,
                onValueChange = { remoteName = it },
                label = { Text("Remote name") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = remoteHost,
                    onValueChange = { remoteHost = it },
                    label = { Text("Host") },
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                OutlinedTextField(
                    value = remotePort,
                    onValueChange = { remotePort = it },
                    label = { Text("Port") },
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Pair remote",
                    onClick = {
                        scope.launch {
                            repository.pairRemote(
                                RemoteDevice(
                                    type = remoteType,
                                    name = remoteName.ifBlank { "Remote" },
                                    address = remoteHost.trim(),
                                    host = remoteHost.trim(),
                                    port = remotePort.toIntOrNull() ?: 0
                                )
                            )
                        }
                    },
                    filled = true
                )
                ActionButton(
                    text = "Send test",
                    onClick = { scope.launch { repository.sendRemoteCommand(remoteName, "power") } },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader("Automation rules", "Trigger → action bindings")
            if (rules.isEmpty()) {
                EmptyState("No rules defined yet.")
            }
            rules.forEach { rule ->
                KeyValueRow(rule.name, "${rule.trigger} → ${rule.action}", TextPrimary)
                ActionButton(
                    text = "Delete ${rule.name}",
                    onClick = { scope.launch { repository.deleteRule(rule.id) } },
                    filled = false
                )
            }
            OutlinedTextField(
                value = ruleName,
                onValueChange = { ruleName = it },
                label = { Text("Rule name") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RuleTrigger.ALL.forEach { trigger ->
                    ActionButton(
                        text = trigger,
                        onClick = { ruleTrigger = trigger },
                        filled = ruleTrigger == trigger
                    )
                }
            }
            OutlinedTextField(
                value = ruleMatch,
                onValueChange = { ruleMatch = it },
                label = { Text("Match (e.g. double, keyword, 140)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RuleAction.ALL.forEach { action ->
                    ActionButton(
                        text = action,
                        onClick = { ruleAction = action },
                        filled = ruleAction == action
                    )
                }
            }
            OutlinedTextField(
                value = rulePayload,
                onValueChange = { rulePayload = it },
                label = { Text("Payload") },
                modifier = Modifier.fillMaxWidth()
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Rule enabled", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Switch(checked = ruleEnabled, onCheckedChange = { ruleEnabled = it })
            }
            ActionButton(
                text = "Save rule",
                onClick = {
                    scope.launch {
                        repository.saveRule(
                            AutomationRule(
                                id = "rule_${System.currentTimeMillis()}",
                                name = ruleName.ifBlank { "BandForge rule" },
                                trigger = ruleTrigger,
                                match = ruleMatch.trim(),
                                action = ruleAction,
                                payload = rulePayload.trim(),
                                enabled = ruleEnabled
                            )
                        )
                        ruleName = ""
                        ruleMatch = ""
                        rulePayload = ""
                    }
                },
                filled = true,
                enabled = ruleName.isNotBlank()
            )
        }

        BandForgeCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Screen mirror", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                    Text(
                        "Stream phone UI to the band via the accessibility service",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
                Switch(
                    checked = mirror,
                    onCheckedChange = { scope.launch { repository.setScreenMirror(it) } }
                )
            }
            if (snapshot.isBlank()) {
                EmptyState("No mirrored screen yet. Enable the accessibility service to stream the phone UI here.")
            } else {
                KeyValueRow("Latest snapshot", snapshot, TextSecondary, maxLines = 8)
            }
        }

        BandForgeCard {
            SectionHeader("Music", "Phone playlist routed to band, headphones or speaker")
            KeyValueRow("Now playing", audio.title.ifBlank { "nothing loaded" })
            if (audio.artist.isNotBlank()) KeyValueRow("Artist", audio.artist)
            KeyValueRow(
                "Route",
                listOf(
                    if (audio.routedToBluetooth) "Bluetooth" else "phone output",
                    "${audio.trackIndex + 1}/${audio.trackCount}"
                ).joinToString(" · ")
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Load playlist",
                    onClick = { scope.launch { repository.loadPlaylist() } },
                    filled = true
                )
                ActionButton(
                    text = if (audio.playing) "Pause" else "Play",
                    onClick = { scope.launch { repository.togglePlayback() } },
                    filled = false
                )
                ActionButton(
                    text = "Prev",
                    onClick = { scope.launch { repository.skipTrack(-1) } },
                    filled = false
                )
                ActionButton(
                    text = "Next",
                    onClick = { scope.launch { repository.skipTrack(1) } },
                    filled = false
                )
            }
            LabeledSlider(
                label = "Headphones",
                value = audio.headphoneVolume,
                range = 0f..1f,
                onValueChange = { value -> scope.launch { repository.setAudioVolume(value, audio.speakerVolume) } },
                valueLabel = "${(audio.headphoneVolume * 100).roundToInt()}%"
            )
            LabeledSlider(
                label = "Speaker",
                value = audio.speakerVolume,
                range = 0f..1f,
                onValueChange = { value -> scope.launch { repository.setAudioVolume(audio.headphoneVolume, value) } },
                valueLabel = "${(audio.speakerVolume * 100).roundToInt()}%"
            )
            if (tracks.isEmpty()) {
                EmptyState("No tracks loaded. Tap Load playlist to scan phone audio.")
            } else {
                tracks.take(20).forEach { track ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(track.title, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                            if (track.artist.isNotBlank()) {
                                Text(track.artist, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                            }
                        }
                        ActionButton(
                            text = "Play",
                            onClick = { scope.launch { repository.playMusic(track) } },
                            filled = false
                        )
                    }
                }
            }
        }

        BandForgeCard {
            SectionHeader("Typing & scribble", "Drafts for the band, physical keyboard relay and handwriting")
            OutlinedTextField(
                value = typingDraft,
                onValueChange = { typingDraft = it },
                label = { Text("Draft to push to the band") },
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Push draft",
                    onClick = { scope.launch { repository.pushTypedDraft(typingDraft) } },
                    filled = true
                )
                ActionButton(
                    text = "Clear lock",
                    onClick = { scope.launch { repository.clearKeyboardLock() } },
                    filled = false,
                    enabled = typing.keyboardDeviceId != -1
                )
            }
            KeyValueRow(
                "Bound keyboard",
                if (typing.keyboardDeviceId == -1) "none" else "${typing.keyboardLabel} (device ${typing.keyboardDeviceId})"
            )
            KeyValueRow("Frames sent", "${typing.sentFrames}")
            if (keyboardDevices.isEmpty()) {
                EmptyState("No physical keyboards detected.")
            } else {
                keyboardDevices.forEach { device ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "${device.name} (${device.id})",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextPrimary,
                            modifier = Modifier.weight(1f)
                        )
                        ActionButton(
                            text = "Bind",
                            onClick = {
                                scope.launch { repository.setKeyboardLock(device.id, device.name) }
                            },
                            filled = false
                        )
                    }
                }
            }
            SectionHeader("Scribble pad", "Tap the 4×4 grid like the watch, then recognise")
            for (row in 0..3) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (col in 0..3) {
                        val cell = row * 4 + col
                        ActionButton(
                            text = "${cell + 1}",
                            onClick = { scribbleCells = scribbleCells + cell },
                            filled = scribbleCells.contains(cell),
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
            KeyValueRow("Strokes", "${scribbleCells.size} tap(s)")
            KeyValueRow("Recognition", "${typing.scribbleStatus}: ${typing.scribble}")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Recognise",
                    onClick = {
                        val points = scribbleCells.mapIndexed { index, cell ->
                            InkPoint(
                                x = (cell % 4) * 100f,
                                y = (cell / 4) * 100f,
                                t = index * 150L
                            )
                        }
                        scope.launch {
                            repository.recognizeScribble(listOf(InkStroke(points)))
                                .onSuccess { text -> if (text.isNotBlank()) typingDraft = text }
                        }
                    },
                    filled = true,
                    enabled = scribbleCells.isNotEmpty()
                )
                ActionButton(
                    text = "Clear pad",
                    onClick = { scribbleCells = emptyList() },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader("Remote shutter", "Open the phone camera from the band")
            ActionButton(
                text = "Capture photo",
                onClick = {
                    scope.launch {
                        repository.captureRemotePhoto().onSuccess { path -> photoPath = path }
                    }
                },
                filled = true
            )
            if (photoPath.isNotBlank()) {
                KeyValueRow("Last capture", photoPath, TextSecondary, maxLines = 3)
            }
        }
    }
}

/* =================================================================== Sync & API */

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SyncApiScreen(repository: DefaultBandForgeRepository) {
    val google by repository.googleStatus.collectAsState()
    val api by repository.apiState.collectAsState()
    val backup by repository.backup.collectAsState()
    val logs by repository.logs.collectAsState()
    val settings by repository.settings.collectAsState()
    val calendar by repository.calendar.collectAsState()
    val weather by repository.weather.collectAsState()
    val outbox by repository.outbox.collectAsState()
    val scope = rememberCoroutineScope()

    var outboxCode by remember { mutableStateOf("") }
    var outboxResult by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var email by remember { mutableStateOf(google.email) }
    var apiPort by remember(settings.apiPort) { mutableStateOf(settings.apiPort.toString()) }

    val backupCreator = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri -> uri?.let { scope.launch { repository.writeBackup(it) } } }

    val backupImporter = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let { scope.launch { repository.importBackupFrom(it) } } }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 8.dp)
    ) {
        BandForgeCard {
            SectionHeader("Google sync", "OAuth access token and account email")
            OutlinedTextField(
                value = email,
                onValueChange = { email = it },
                label = { Text("Email") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = token,
                onValueChange = { token = it },
                label = { Text("OAuth access token") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Sign in",
                    onClick = { scope.launch { repository.signInGoogle(token, email) } },
                    filled = true
                )
                ActionButton(
                    text = "Sync now",
                    onClick = { scope.launch { repository.syncGoogle() } },
                    filled = false
                )
                ActionButton(
                    text = "Sign out",
                    onClick = { scope.launch { repository.signOutGoogle() } },
                    filled = false
                )
            }
            KeyValueRow("Status", if (google.email.isBlank()) "signed out" else "signed in as ${google.email}")
            KeyValueRow("Last sync", if (google.lastSyncMs == 0L) "never" else "${google.lastSyncMs}")
        }

        BandForgeCard {
            SectionHeader("Local API server", "HTTP + WebSocket endpoint on this phone")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    if (api.running) "Running on port ${api.port}" else "Stopped",
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (api.running) Mint else TextSecondary
                )
                Switch(
                    checked = api.running,
                    onCheckedChange = { scope.launch { repository.setApiServer(it) } }
                )
            }
            KeyValueRow("URL", api.url.ifBlank { "—" })
            KeyValueRow("API token", api.apiKey.ifBlank { "generated on first enable" }, maxLines = 2)
            KeyValueRow("Hourly sync", if (settings.hourlySync) "enabled" else "disabled")
            OutlinedTextField(
                value = apiPort,
                onValueChange = { apiPort = it.filter { ch -> ch.isDigit() }.take(5) },
                label = { Text("Port") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            ActionButton(
                text = "Apply port",
                onClick = {
                    val parsed = apiPort.toIntOrNull()
                    if (parsed != null && parsed in 1024..65535) {
                        scope.launch {
                            repository.saveSettings(settings.copy(apiPort = parsed))
                            if (api.running) {
                                repository.setApiServer(false)
                                repository.setApiServer(true)
                            }
                        }
                    }
                },
                filled = false
            )
        }

        BandForgeCard {
            SectionHeader("Calendar & weather", "Synced days and Dublin conditions for the watch face")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Calendar sync", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Switch(
                    checked = settings.calendarSync,
                    onCheckedChange = { scope.launch { repository.saveSettings(settings.copy(calendarSync = it)) } }
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Weather sync", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Switch(
                    checked = settings.weatherSync,
                    onCheckedChange = { scope.launch { repository.saveSettings(settings.copy(weatherSync = it)) } }
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Refresh calendar",
                    onClick = { scope.launch { repository.refreshCalendar() } },
                    filled = false
                )
                ActionButton(
                    text = "Refresh weather",
                    onClick = { scope.launch { repository.refreshWeather() } },
                    filled = false
                )
            }
            val now = weather
            if (now == null) {
                EmptyState("No weather yet. Tap Refresh weather.")
            } else {
                KeyValueRow("Place", now.place)
                KeyValueRow("Temperature", "${now.temperatureC}°C")
                KeyValueRow("Wind", "${now.windKph} km/h")
                KeyValueRow("Weather code", "${now.weatherCode}")
                KeyValueRow("Updated", if (now.updatedAtMs == 0L) "never" else "${now.updatedAtMs}")
            }
            if (calendar.isEmpty()) {
                EmptyState("No calendar days cached. Tap Refresh calendar.")
            } else {
                calendar.take(7).forEach { day ->
                    KeyValueRow(day.label.ifBlank { day.dateKey }, "${day.events.size} event(s)", Mint)
                    day.events.take(4).forEach { event ->
                        BulletRow("${event.title} · ${event.startMs}")
                    }
                }
            }
        }

        BandForgeCard {
            SectionHeader("Band outbox", "Paste the base32 SYNC code from the watch to apply queued actions")
            KeyValueRow(
                "Queued",
                listOf(
                    "${outbox.replies.size} replies",
                    "${outbox.completedTaskIds.size} task updates",
                    "${outbox.remoteCommands.size} remote commands",
                    "${outbox.noteDrafts.size} note drafts"
                ).joinToString(" · ")
            )
            OutlinedTextField(
                value = outboxCode,
                onValueChange = { outboxCode = it },
                label = { Text("SYNC code from the watch") },
                modifier = Modifier.fillMaxWidth()
            )
            ActionButton(
                text = "Apply outbox code",
                onClick = {
                    scope.launch {
                        repository.drainOutbox(outboxCode)
                            .onSuccess { count -> outboxResult = "Applied $count record(s)" }
                            .onFailure { error -> outboxResult = "Failed: ${error.message}" }
                    }
                },
                filled = true,
                enabled = outboxCode.isNotBlank()
            )
            if (outboxResult.isNotBlank()) {
                KeyValueRow("Result", outboxResult, Mint)
            }
        }

        BandForgeCard {
            SectionHeader("Backup", "AES-GCM envelope protected by the Android Keystore")
            KeyValueRow("Last export", if (backup.lastExportMs == 0L) "never" else "${backup.lastExportMs}")
            KeyValueRow("Last import", if (backup.lastImportMs == 0L) "never" else "${backup.lastImportMs}")
            if (backup.message.isNotBlank()) KeyValueRow("Message", backup.message, TextSecondary)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Export backup",
                    onClick = { backupCreator.launch("bandforge-backup.bfbk") },
                    filled = true
                )
                ActionButton(
                    text = "Import backup",
                    onClick = { backupImporter.launch(arrayOf("application/json", "text/plain", "*/*")) },
                    filled = false
                )
            }
        }

        BandForgeCard {
            SectionHeader("Logs", "Newest last · ${logs.size} entries")
            if (logs.isEmpty()) {
                EmptyState("No log entries yet.")
            } else {
                logs.takeLast(40).forEach { line ->
                    Text(
                        text = line,
                        style = MaterialTheme.typography.labelSmall,
                        color = TextSecondary,
                        modifier = Modifier.padding(vertical = 1.dp)
                    )
                }
            }
        }
    }
}
