package com.bandforge.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.bandforge.app.model.ItemType
import com.bandforge.app.model.StoreItem
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.EmptyState
import com.bandforge.app.ui.components.FilterPill
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Mint

@Composable
fun BandForgeStoreTab(
    items: List<StoreItem>,
    filter: String,
    onFilterChange: (String) -> Unit,
    busy: Boolean,
    message: String,
    progress: Float?,
    flashActive: Boolean,
    onRefresh: () -> Unit,
    onFlashLocal: () -> Unit,
    onFlashStore: (StoreItem) -> Unit,
    localBinBusy: String,
    localBinProgress: Float?
) {
    var query by remember { mutableStateOf("") }
    val byCategory = when (filter) {
        "Watchfaces" -> items.filter { it.type == ItemType.WATCHFACE }
        "BFOS Apps" -> items.filter { it.type == ItemType.OS_APP }
        else -> items
    }
    val filtered = if (query.isBlank()) {
        byCategory
    } else {
        byCategory.filter {
            it.title.contains(query, ignoreCase = true) ||
                it.description.contains(query, ignoreCase = true) ||
                it.authorName.contains(query, ignoreCase = true)
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "BandForge Store",
                    subtitle = "Firebase Firestore bandforge-47576 • ${filtered.size} shown",
                    trailing = {
                        ActionButton(
                            text = "Refresh",
                            onClick = onRefresh,
                            icon = Icons.Filled.Refresh,
                            filled = false,
                            enabled = !busy
                        )
                    }
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterPill(text = "All", selected = filter == "All", onClick = { onFilterChange("All") })
                    FilterPill(text = "Watchfaces", selected = filter == "Watchfaces", onClick = { onFilterChange("Watchfaces") })
                    FilterPill(text = "BFOS Apps", selected = filter == "BFOS Apps", onClick = { onFilterChange("BFOS Apps") })
                }
                androidx.compose.material3.OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("Search the BandForge Store...") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                ActionButton(
                    text = "Flash Local .bin File",
                    onClick = onFlashLocal,
                    icon = Icons.Filled.FolderOpen
                )
                if (localBinBusy.isNotBlank()) {
                    Text(text = localBinBusy, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
                if (localBinProgress != null) {
                    LinearProgressIndicator(
                        progress = { localBinProgress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp),
                        color = Emerald
                    )
                }
                if (progress != null) {
                    LinearProgressIndicator(
                        progress = { progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp),
                        color = Emerald
                    )
                }
                if (flashActive) {
                    Text(text = "Flashing to band...", style = MaterialTheme.typography.bodySmall, color = Emerald)
                }
                if (message.isNotBlank()) {
                    Text(text = message, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (filtered.isEmpty()) {
                EmptyState(text = "No store items yet. Tap Refresh to load the live catalogue from Firestore.")
            }
            filtered.forEach { item ->
                StoreItemRow(item = item, busy = busy, onFlash = { onFlashStore(item) })
            }
        }
    }
}

@Composable
private fun StoreItemRow(item: StoreItem, busy: Boolean, onFlash: () -> Unit) {
    BandForgeCard(padding = 12.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (item.previewUrl.isNotBlank()) {
                AsyncImage(
                    model = item.previewUrl,
                    contentDescription = item.title,
                    modifier = Modifier.size(56.dp).padding(end = 12.dp)
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(text = item.title, style = MaterialTheme.typography.titleSmall)
                Text(
                    text = item.description.ifBlank { ItemType.label(item.type) },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2
                )
                Text(
                    text = "${item.authorName} • ${item.downloads} downloads • ${ItemType.label(item.type)}",
                    style = MaterialTheme.typography.labelSmall,
                    color = Mint
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            ActionButton(
                text = "Install",
                onClick = onFlash,
                icon = Icons.Filled.FlashOn,
                enabled = !busy
            )
        }
    }
}

@Composable
fun AmazfitTab(
    repository: com.bandforge.app.data.DefaultBandForgeRepository,
    busy: Boolean,
    items: List<StoreItem>,
    query: String,
    onQueryChange: (String) -> Unit,
    message: String,
    selectedTab: Int,
    onTabChange: (Int) -> Unit,
    onSearch: () -> Unit,
    onFlash: (StoreItem) -> Unit,
    progress: Float?
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "AmazfitWatchFaces",
                    subtitle = "Smart_Band_8 • live catalogue from amazfitwatchfaces.com"
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterPill(text = "Fresh", selected = selectedTab == 0, onClick = { onTabChange(0) })
                    FilterPill(text = "Top Downloaded", selected = selectedTab == 1, onClick = { onTabChange(1) })
                }
                androidx.compose.material3.OutlinedTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    label = { Text("Search watchfaces...") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = if (busy) "Loading..." else "Search",
                        onClick = onSearch,
                        icon = Icons.Filled.Download,
                        enabled = !busy
                    )
                    ActionButton(
                        text = "Refresh Fresh",
                        onClick = { onTabChange(0) },
                        icon = Icons.Filled.Refresh,
                        filled = false,
                        enabled = !busy
                    )
                }
                if (progress != null) {
                    LinearProgressIndicator(
                        progress = { progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp),
                        color = Emerald
                    )
                }
                if (message.isNotBlank()) {
                    Text(text = message, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (items.isEmpty()) {
                EmptyState(text = "No AmazfitWatchFaces items loaded. Tap Fresh or search to pull the live Smart_Band_8 list.")
            }
            items.forEach { item ->
                AmazfitItemRow(item = item, busy = busy, onFlash = { onFlash(item) })
            }
        }
    }
}

@Composable
private fun AmazfitItemRow(item: StoreItem, busy: Boolean, onFlash: () -> Unit) {
    BandForgeCard(padding = 12.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (item.previewUrl.isNotBlank()) {
                AsyncImage(
                    model = item.previewUrl,
                    contentDescription = item.title,
                    modifier = Modifier.size(48.dp).padding(end = 12.dp)
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(text = item.title, style = MaterialTheme.typography.titleSmall)
                Text(
                    text = "${item.authorName} • ${item.downloads} downloads",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = item.description,
                    style = MaterialTheme.typography.labelSmall,
                    color = Mint
                )
            }
            ActionButton(
                text = "Install",
                onClick = onFlash,
                icon = Icons.Filled.FlashOn,
                enabled = !busy
            )
        }
    }
}
