package com.bandforge.app.ui

import android.net.Uri
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.WebView
import android.webkit.WebViewClient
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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Pin
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import coil.compose.AsyncImage
import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.BinSpec
import com.bandforge.app.model.FlashProgress
import com.bandforge.app.model.ItemType
import com.bandforge.app.model.StoreItem
import com.bandforge.app.service.AmazfitWatchFacesClient
import com.bandforge.app.service.AppCatalogStore
import com.bandforge.app.service.BandBbsDownloader
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.FilterPill
import com.bandforge.app.ui.components.ProgressRow
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.components.ToggleRow
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

@Composable
fun AppsHubScreen(repository: DefaultBandForgeRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val catalogStore = remember { AppCatalogStore(context) }
    val pinned by catalogStore.pinned.collectAsState()
    val replacementMode by catalogStore.replacementMode.collectAsState()
    val storeItems by repository.storeItems.collectAsState()
    val flash by repository.flashProgress.collectAsState()
    val logs by repository.logs.collectAsState()

    var sourceTab by remember { mutableStateOf(0) } // 0 Store, 1 Amazfit, 2 BandBBS
    var storeFilter by remember { mutableStateOf("All") }
    var storeBusy by remember { mutableStateOf(false) }
    var storeMessage by remember { mutableStateOf("") }
    var storeProgress by remember { mutableStateOf<Float?>(null) }
    var binBusy by remember { mutableStateOf("") }
    var binProgress by remember { mutableStateOf<Float?>(null) }

    var amazBusy by remember { mutableStateOf(false) }
    var amazItems by remember { mutableStateOf<List<StoreItem>>(emptyList()) }
    var amazQuery by remember { mutableStateOf("") }
    var amazMessage by remember { mutableStateOf("") }
    var amazProgress by remember { mutableStateOf<Float?>(null) }
    var amazSelectedTab by remember { mutableStateOf(0) } // 0 Fresh, 1 Top

    val binLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                binBusy = "Flashing local .bin..."
                binProgress = 0f
                val result = repository.flashLocalBin(uri) { p -> binProgress = p }
                binBusy = if (result.isSuccess) "Local .bin flashed" else result.exceptionOrNull()?.message ?: "Flash failed"
                if (result.isSuccess) binProgress = 1f else binProgress = null
            }
        }
    }

    LaunchedEffect(Unit) {
        scope.launch { repository.refreshStore() }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item(key = "bdfos_hero") {
            BandForgeOsHeroCard(
                flash = flash,
                localBinBusy = binBusy,
                localBinProgress = binProgress,
                diagnosticLines = logs,
                onFlashOs = { scope.launch { repository.reflashBandForgeOs() } },
                onFlashLocal = { binLauncher.launch(arrayOf("*/*")) }
            )
        }

        item(key = "store_tabs") {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterPill(text = "BandForge Store", selected = sourceTab == 0, onClick = { sourceTab = 0 })
            FilterPill(text = "AmazfitWatchFaces", selected = sourceTab == 1, onClick = { sourceTab = 1; if (amazItems.isEmpty() && !amazBusy) scope.launch { amazBusy = true; val client = AmazfitWatchFacesClient.create(); val result = runCatching { client.fetchFresh(1, "Smart_Band_8").items }; amazBusy = false; result.onSuccess { amazItems = it; amazMessage = "Loaded ${it.size} item(s)" }.onFailure { amazMessage = it.message ?: "Load failed" } } })
            FilterPill(text = "BandBBS", selected = sourceTab == 2, onClick = { sourceTab = 2 })
        }

        when (sourceTab) {
            0 -> BandForgeStoreTab(
                items = storeItems,
                filter = storeFilter,
                onFilterChange = { storeFilter = it },
                busy = storeBusy,
                message = storeMessage,
                progress = storeProgress,
                flashActive = flash.active,
                onRefresh = {
                    scope.launch {
                        storeBusy = true
                        storeMessage = ""
                        val result = repository.refreshStore()
                        storeBusy = false
                        storeMessage = result.fold(
                            onSuccess = { "Loaded ${it.size} item(s)" },
                            onFailure = { it.message ?: "Refresh failed" }
                        )
                    }
                },
                onFlashLocal = {
                    binLauncher.launch(arrayOf("*/*"))
                },
                onFlashStore = { item ->
                    scope.launch {
                        storeBusy = true
                        storeMessage = ""
                        storeProgress = 0f
                        val result = repository.downloadAndFlash(item) { p -> storeProgress = p }
                        storeBusy = false
                        storeMessage = result.fold(
                            onSuccess = { "Flashed ${item.title}" },
                            onFailure = { it.message ?: "Flash failed" }
                        )
                        if (result.isFailure) storeProgress = null else storeProgress = 1f
                    }
                },
                localBinBusy = binBusy,
                localBinProgress = binProgress
            )
            1 -> AmazfitTab(
                repository = repository,
                busy = amazBusy,
                items = amazItems,
                query = amazQuery,
                onQueryChange = { amazQuery = it },
                message = amazMessage,
                selectedTab = amazSelectedTab,
                onTabChange = { tab ->
                    amazSelectedTab = tab
                    scope.launch {
                        amazBusy = true
                        amazMessage = ""
                        val client = AmazfitWatchFacesClient.create()
                        val result = if (tab == 0) {
                            runCatching { client.fetchFresh(1, "Smart_Band_8").items }
                        } else {
                            runCatching { client.fetchFresh(1, "Smart_Band_8").items }
                        }
                        amazBusy = false
                        result.onSuccess { amazItems = it; amazMessage = "Loaded ${it.size} item(s)" }
                            .onFailure { amazMessage = it.message ?: "Load failed" }
                    }
                },
                onSearch = {
                    scope.launch {
                        amazBusy = true
                        amazMessage = ""
                        val client = AmazfitWatchFacesClient.create()
                        val result = runCatching { if (amazQuery.isBlank()) client.fetchFresh(1, "Smart_Band_8").items else client.search(amazQuery, "Smart_Band_8") }
                        amazBusy = false
                        result.onSuccess { amazItems = it; amazMessage = "Found ${it.size} result(s)" }
                            .onFailure { amazMessage = it.message ?: "Search failed" }
                    }
                },
                onFlash = { item ->
                    scope.launch {
                        amazBusy = true
                        amazMessage = ""
                        amazProgress = 0f
                        val client = AmazfitWatchFacesClient.create()
                        val detail = runCatching { client.fetchDetail(item) }.getOrDefault(item)
                        val bytesResult = runCatching {
                            withContext(Dispatchers.IO) {
                                BandBbsDownloader().fetchContainer(detail.binUrl, "Mozilla/5.0", "")
                            }
                        }
                        val bytes = bytesResult.getOrNull()
                        if (bytes != null) {
                            val problems = MiBand8Support.validateExternal(bytes)
                            if (problems.isEmpty()) {
                                val flashResult = repository.flashBandBin(bytes) { p -> amazProgress = p }
                                amazMessage = flashResult.fold(
                                    onSuccess = { "Flashed ${detail.title}" },
                                    onFailure = { it.message ?: "Flash failed" }
                                )
                            } else {
                                amazMessage = ".bin rejected: ${problems.joinToString("; ")}"
                            }
                        } else {
                            amazMessage = bytesResult.exceptionOrNull()?.message ?: "Download failed"
                        }
                        amazBusy = false
                        if (bytes != null) amazProgress = 1f else amazProgress = null
                    }
                },
                progress = amazProgress
            )
            else -> BandBbsTab(repository)
                }
            }
        }

        item(key = "storage_meter") {
            StorageMeterBandForgeCard(repository, catalogStore)
        }
    }
}

@Composable
private fun BandForgeOsHeroCard(
    flash: FlashProgress,
    localBinBusy: String,
    localBinProgress: Float?,
    diagnosticLines: List<String>,
    onFlashOs: () -> Unit,
    onFlashLocal: () -> Unit
) {
    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionHeader(
                title = "Flash BandForge OS (bandforge_os.bin)",
                subtitle = "1-tap install over BLE with live progress"
            )
            ActionButton(
                text = "Flash BandForge OS",
                onClick = onFlashOs,
                modifier = Modifier.fillMaxWidth(),
                icon = Icons.Filled.FlashOn,
                enabled = !flash.active
            )
            if (flash.active || flash.progress > 0f) {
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
            }
            com.bandforge.app.ui.components.BleDiagnosticsLog(lines = diagnosticLines)
            ActionButton(
                text = "Flash Local .bin File",
                onClick = onFlashLocal,
                modifier = Modifier.fillMaxWidth(),
                icon = Icons.Filled.FolderOpen,
                filled = false,
                enabled = !flash.active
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
        }
    }
}

@Composable
private fun StorageMeterBandForgeCard(
    repository: DefaultBandForgeRepository,
    catalogStore: AppCatalogStore
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pinned by catalogStore.pinned.collectAsState()
    val replacementMode by catalogStore.replacementMode.collectAsState()
    var usedBytes by remember { mutableStateOf(0) }
    var totalCapacity by remember { mutableStateOf(BinSpec.JS_SLOT) }
    var meterMessage by remember { mutableStateOf("") }
    var meterBusy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val result = repository.buildBandBin()
        val bytes = result.getOrNull()
        if (bytes != null) {
            val info = MiBand8Support.inspect(bytes)
            usedBytes = info.usedJsBytes
            totalCapacity = info.slotCapacity
        }
    }

    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionHeader(
                title = "BFOS Installed Apps & Storage Meter",
                subtitle = "Live JS-slot meter from the packed OS you will flash"
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(imageVector = Icons.Filled.Storage, contentDescription = null, tint = Mint)
                Spacer(modifier = Modifier.width(8.dp))
                val usedKb = String.format(Locale.US, "%.1f", usedBytes / 1024f)
                Text(
                    text = "$usedKb / 10.0 KB",
                    style = MaterialTheme.typography.titleMedium,
                    color = Mint
                )
                Spacer(modifier = Modifier.weight(1f))
                ActionButton(
                    text = "Re-measure",
                    onClick = {
                        scope.launch {
                            meterBusy = true
                            meterMessage = ""
                            val bytes = repository.buildBandBin().getOrNull()
                                ?: throw IllegalStateException("Could not build OS")
                            val info = MiBand8Support.inspect(bytes)
                            usedBytes = info.usedJsBytes
                            totalCapacity = info.slotCapacity
                            meterMessage = "Measured live from buildBandBin(): ${info.usedJsBytes} of ${info.slotCapacity} bytes used, ${info.tokenCount}/${WatchTokensCount} tokens"
                            meterBusy = false
                        }
                    },
                    icon = Icons.Filled.Refresh,
                    filled = false,
                    enabled = !meterBusy
                )
            }
            ProgressRow(label = "JS slot used", progress = if (totalCapacity > 0) usedBytes.toFloat() / totalCapacity.toFloat() else 0f, accent = Emerald)
            if (meterMessage.isNotBlank()) {
                Text(text = meterMessage, style = MaterialTheme.typography.bodySmall, color = Mint)
            }
            Text(
                text = "Pinning records your installed set on the phone. The packed OS already carries Notes, Weather, Tasks and Calendar; pinning Islam, Football and Games is tracked here and honest in the header - it does not rewrite the JS slot.",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )

            AppCatalogStore.CATALOG.forEach { app ->
                val isPinned = pinned.contains(app.id)
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { catalogStore.togglePin(app.id) },
                    shape = RoundedCornerShape(12.dp),
                    color = DimSurface,
                    border = BorderStroke(1.dp, CardBorder)
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = app.name, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
                            Text(
                                text = "${app.description} • ~${String.format(Locale.US, "%.1f", app.slotBudgetBytes / 1024f)} KB slot budget" + if (app.bundledInBdfos) " • in BDFOS" else " • tracked",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                        Text(
                            text = if (isPinned) "Pinned" else "Pin",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isPinned) Mint else TextSecondary
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Icon(
                            imageVector = if (isPinned) Icons.Filled.PushPin else Icons.Filled.Pin,
                            contentDescription = if (isPinned) "Unpin ${app.name}" else "Pin ${app.name}",
                            tint = if (isPinned) Mint else TextSecondary
                        )
                    }
                }
            }

            ToggleRow(
                title = "Full-Watch Replacement Mode",
                description = "Persisted on this phone. When on, connecting re-flashes the bundled BDFOS so the whole watch becomes BandForge OS.",
                checked = replacementMode,
                onCheckedChange = { enabled ->
                    catalogStore.setReplacementMode(enabled)
                    if (enabled) {
                        scope.launch { repository.reflashBandForgeOs() }
                    }
                }
            )
        }
    }
}

private const val WatchTokensCount = 7
