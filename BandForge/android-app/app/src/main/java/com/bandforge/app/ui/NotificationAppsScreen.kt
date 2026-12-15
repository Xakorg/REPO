package com.bandforge.app.ui

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.NotificationMode
import com.bandforge.app.model.NotificationRule
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.FilterPill
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Per-app notification rules.
 *
 * Every installed launcher app is listed, because the relay default is ON for all
 * apps. Tapping a mode chip cycles Allow -> Silent -> Block; Silent still shows the
 * banner but skips the extra Vibration Studio buzz, Block never reaches the band.
 *
 * A rule equal to the current default is removed instead of stored, so the rule
 * list only ever holds real overrides.
 */
@Composable
fun NotificationAppsScreen(repository: DefaultBandForgeRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by repository.settings.collectAsState()

    var apps by remember { mutableStateOf<List<InstalledApp>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var query by remember { mutableStateOf("") }
    var modeFilter by remember { mutableStateOf<NotificationMode?>(null) }
    var statusLine by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        apps = withContext(Dispatchers.IO) { loadLauncherApps(context) }
        loading = false
    }

    fun modeFor(pkg: String): NotificationMode =
        settings.notificationRules.firstOrNull { it.packageName == pkg }?.mode
            ?: defaultMode(settings)

    fun setMode(pkg: String, mode: NotificationMode) {
        scope.launch {
            val current = repository.settings.value
            val rules = current.notificationRules
                .filterNot { it.packageName == pkg }
                .toMutableList()
            if (mode != defaultMode(current)) {
                rules.add(NotificationRule(pkg, mode))
            }
            val saved = repository.saveSettings(
                current.copy(notificationRules = rules.sortedBy { it.packageName })
            )
            statusLine = saved.fold(
                onSuccess = { "Saved $pkg -> ${mode.name.lowercase()}" },
                onFailure = { "Save failed: " + (it.message ?: "error") }
            )
        }
    }

    val filtered = apps
        .filter { query.isBlank() || it.label.contains(query, ignoreCase = true) || it.packageName.contains(query, ignoreCase = true) }
        .filter { modeFilter == null || modeFor(it.packageName) == modeFilter }
    val allowed = apps.count { modeFor(it.packageName) == NotificationMode.ALL }
    val silent = apps.count { modeFor(it.packageName) == NotificationMode.SILENT }
    val blocked = apps.count { modeFor(it.packageName) == NotificationMode.BLOCK }

    Column(modifier = Modifier.fillMaxSize()) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SectionHeader(
                    title = "Notification apps",
                    subtitle = "$allowed allowed • $silent silent • $blocked blocked"
                )
                Text(
                    text = if (settings.allAppsByDefault) {
                        "Every app is allowed by default. Tap a mode chip to cycle Allow, Silent or Block."
                    } else {
                        "New apps are blocked by default. Allow the ones you want on your wrist."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
                if (statusLine.isNotBlank()) {
                    Text(text = statusLine, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
            }
        }

        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = { Text("Search apps") },
            singleLine = true,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp)
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterPill(text = "All", selected = modeFilter == null, onClick = { modeFilter = null })
            FilterPill(
                text = "Allow",
                selected = modeFilter == NotificationMode.ALL,
                onClick = { modeFilter = NotificationMode.ALL }
            )
            FilterPill(
                text = "Silent",
                selected = modeFilter == NotificationMode.SILENT,
                onClick = { modeFilter = NotificationMode.SILENT },
                accent = Gold
            )
            FilterPill(
                text = "Block",
                selected = modeFilter == NotificationMode.BLOCK,
                onClick = { modeFilter = NotificationMode.BLOCK },
                accent = Crimson
            )
        }

        if (loading) {
            Text(
                text = "Reading installed apps...",
                modifier = Modifier.padding(16.dp),
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
        } else if (filtered.isEmpty()) {
            Text(
                text = "No apps match that filter.",
                modifier = Modifier.padding(16.dp),
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                items(filtered, key = { it.packageName }) { app ->
                    AppRuleRow(
                        app = app,
                        mode = modeFor(app.packageName),
                        onChange = { next -> setMode(app.packageName, next) }
                    )
                }
            }
        }
    }
}

@Composable
private fun AppRuleRow(
    app: InstalledApp,
    mode: NotificationMode,
    onChange: (NotificationMode) -> Unit
) {
    val accent = when (mode) {
        NotificationMode.ALL -> Mint
        NotificationMode.SILENT -> Gold
        NotificationMode.BLOCK -> Crimson
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            modifier = Modifier.size(38.dp),
            shape = RoundedCornerShape(11.dp),
            color = accent.copy(alpha = 0.14f)
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = app.label.take(1).uppercase(),
                    style = MaterialTheme.typography.titleSmall,
                    color = accent
                )
            }
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = app.label,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = app.packageName,
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        FilterPill(
            text = when (mode) {
                NotificationMode.ALL -> "Allow"
                NotificationMode.SILENT -> "Silent"
                NotificationMode.BLOCK -> "Block"
            },
            selected = true,
            onClick = { onChange(nextMode(mode)) },
            accent = accent
        )
    }
}

private data class InstalledApp(val packageName: String, val label: String)

private fun loadLauncherApps(context: Context): List<InstalledApp> {
    val manager = context.packageManager
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val resolved = manager.queryIntentActivities(intent, 0)
    return resolved
        .mapNotNull { info -> info.activityInfo?.applicationInfo }
        .filter { it.packageName != context.packageName }
        .distinctBy { it.packageName }
        .map { info ->
            InstalledApp(
                packageName = info.packageName,
                label = manager.getApplicationLabel(info).toString()
            )
        }
        .sortedBy { it.label.lowercase() }
}

private fun defaultMode(settings: BandForgeSettings): NotificationMode =
    if (settings.allAppsByDefault) NotificationMode.ALL else NotificationMode.BLOCK

private fun nextMode(mode: NotificationMode): NotificationMode = when (mode) {
    NotificationMode.ALL -> NotificationMode.SILENT
    NotificationMode.SILENT -> NotificationMode.BLOCK
    NotificationMode.BLOCK -> NotificationMode.ALL
}
