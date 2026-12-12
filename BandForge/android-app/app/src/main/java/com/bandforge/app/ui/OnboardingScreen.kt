package com.bandforge.app.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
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
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.Bluetooth
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.service.NearbyBand
import com.bandforge.app.service.NearbyBandScanner
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.CenteredHeadline
import com.bandforge.app.ui.components.GlowEmblem
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.CardSurface
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Gold
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextPrimary
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch

@Composable
fun OnboardingScreen(
    repository: com.bandforge.app.data.DefaultBandForgeRepository,
    onFinished: () -> Unit
) {
    val onboardingState by repository.onboarding.collectAsState()
    var step by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(onboardingState.step) {
        if (onboardingState.step > step) step = onboardingState.step
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        when (step) {
            0 -> WelcomeStep(onNext = { step = 1 })
            1 -> HighlightStep(onNext = { step = 2 })
            2 -> PairBandStep(
                repository = repository,
                onNext = { step = 3 },
                onBack = { step = 1 }
            )
            3 -> GoogleStep(
                repository = repository,
                onFinished = {
                    scope.launch { repository.completeOnboarding() }
                    onFinished()
                },
                onSkip = {
                    scope.launch { repository.completeOnboarding() }
                    onFinished()
                },
                onBack = { step = 2 }
            )
            else -> Unit
        }
    }
}

@Composable
private fun WelcomeStep(onNext: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 32.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        GlowEmblem()
        Spacer(modifier = Modifier.height(32.dp))
        CenteredHeadline(
            title = "Welcome to BandForge",
            subtitle = "Turn your Mi Band 8 into a full BandForge OS watch with Google sync, offline Quran, and one-tap watchfaces. No cloud server required."
        )
        Spacer(modifier = Modifier.height(48.dp))
        Button(
            onClick = onNext,
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = Emerald,
                contentColor = Color(0xFF04120D)
            ),
            shape = RoundedCornerShape(16.dp)
        ) {
            Text(
                text = "Get Started",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )
            Spacer(modifier = Modifier.width(8.dp))
            Icon(
                imageVector = Icons.Filled.ArrowForward,
                contentDescription = null,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@Composable
private fun HighlightStep(onNext: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 24.dp)
    ) {
        CenteredHeadline(
            title = "What BandForge does",
            subtitle = "Three things your band gets the moment you pair it. Swipe to preview."
        )
        Spacer(modifier = Modifier.height(24.dp))

        val pagerState = rememberPagerState(pageCount = { 3 })
        HorizontalPager(
            state = pagerState,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
        ) { page ->
            HighlightCard(page = page)
        }

        Spacer(modifier = Modifier.height(16.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically
        ) {
            repeat(3) { index ->
                val selected = pagerState.currentPage == index
                Box(
                    modifier = Modifier
                        .padding(horizontal = 4.dp)
                        .size(if (selected) 10.dp else 7.dp)
                        .background(
                            if (selected) Mint else CardBorder,
                            CircleShape
                        )
                )
            }
        }
        Spacer(modifier = Modifier.height(24.dp))
        Button(
            onClick = onNext,
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = Emerald,
                contentColor = Color(0xFF04120D)
            ),
            shape = RoundedCornerShape(16.dp)
        ) {
            Text(
                text = "Continue",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )
            Spacer(modifier = Modifier.width(8.dp))
            Icon(
                imageVector = Icons.Filled.ArrowForward,
                contentDescription = null,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@Composable
private fun HighlightCard(page: Int) {
    val (title, subtitle, bullets) = when (page) {
        0 -> Triple(
            "Offline BFOS + Full Quran",
            "BandForge OS lives on the watch. The complete 114-surah Quran and Salah times are cached offline, so the band works with no internet.",
            listOf("Pinned notes pushed to the wrist", "Salah alerts for Dublin, Madinah and Makkah", "114-surah offline bundle, verified token-by-token")
        )
        1 -> Triple(
            "Every watchface source",
            "BandForge Store, AmazfitWatchFaces and BandBBS all feed the same 1-tap download + BLE flash. Valid containers only.",
            listOf("BandForge Store from Firestore", "AmazfitWatchFaces Smart_Band_8 catalogue", "BandBBS WebView download interceptor for .bin and .zip")
        )
        else -> Triple(
            "Dual-user typing + PC deck",
            "A physical USB-C / Bluetooth keyboard streams ASCII to the wrist in under 50 ms while another person keeps typing on the phone screen with SwiftKey. Audio, remotes and the desktop bridge ride along.",
            listOf("Device-ID isolated keyboard relay", "Bluetooth-headphone audio router", "ThinkPad PC deck via DesktopBridgeServer")
        )
    }
    BandForgeCard(padding = 20.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(text = title, style = MaterialTheme.typography.titleLarge, color = TextPrimary)
            Text(text = subtitle, style = MaterialTheme.typography.bodyMedium, color = TextSecondary)
            bullets.forEach { bullet ->
                Row(verticalAlignment = Alignment.Top) {
                    Icon(
                        imageVector = Icons.Filled.CheckCircle,
                        contentDescription = null,
                        tint = Mint,
                        modifier = Modifier.size(16.dp).padding(top = 2.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = bullet, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                }
            }
        }
    }
}

@Composable
fun BandPairingPanel(
    repository: com.bandforge.app.data.DefaultBandForgeRepository,
    onPaired: (String) -> Unit,
    autoAdvance: Boolean = true
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var bands by remember { mutableStateOf<List<NearbyBand>>(emptyList()) }
    var status by remember { mutableStateOf("Tap Rescan to search for your band.") }
    var scanning by remember { mutableStateOf(false) }
    var permissionDenied by remember { mutableStateOf(false) }
    var selectedMac by remember { mutableStateOf<String?>(null) }
    var authKey by remember { mutableStateOf("") }
    var pairing by remember { mutableStateOf(false) }
    var pairError by remember { mutableStateOf("") }
    var manualMac by remember { mutableStateOf("") }
    var manualKey by remember { mutableStateOf("") }
    var manualBusy by remember { mutableStateOf(false) }
    var manualError by remember { mutableStateOf("") }

    val scanner = remember { NearbyBandScanner(context) }

    fun hasPermission(level: Int): Boolean {
        val permission = if (level == 0) {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
                Manifest.permission.BLUETOOTH_SCAN
            } else {
                Manifest.permission.ACCESS_FINE_LOCATION
            }
        } else {
            Manifest.permission.BLUETOOTH_CONNECT
        }
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val granted = grants.values.all { it }
        permissionDenied = !granted
        if (granted) {
            status = "Permission granted. Scanning..."
            startScan(scanner, setScanned = { bands = it }, setStatus = { status = it }, setScanning = { scanning = it })
        } else {
            status = "Bluetooth permission declined. Enter the MAC and auth key below."
        }
    }

    fun requestPermissions() {
        val perms = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }
        permissionLauncher.launch(perms)
    }

    fun startScanNow() {
        if (!hasPermission(0) || android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S && !hasPermission(1)) {
            requestPermissions()
            return
        }
        startScan(scanner, setScanned = { bands = it }, setStatus = { status = it }, setScanning = { scanning = it })
    }

    DisposableEffect(Unit) {
        onDispose { scanner.release() }
    }

    LaunchedEffect(Unit) {
        if (hasPermission(0)) {
            startScan(scanner, setScanned = { bands = it }, setStatus = { status = it }, setScanning = { scanning = it })
        } else {
            status = "Bluetooth permission needed to discover your band. Tap Rescan to allow."
        }
    }

    var logBusy by remember { mutableStateOf(false) }
    var logError by remember { mutableStateOf("") }
    val logLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            scope.launch {
                logBusy = true
                logError = ""
                val result = repository.parseWatchLog(uri)
                val first = result.getOrNull()?.firstOrNull()
                if (first != null) {
                    authKey = first.authKeyHex
                    manualMac = first.macAddress
                    manualKey = first.authKeyHex
                    selectedMac = first.macAddress
                    status = "Imported ${first.name} (${first.macAddress}) from log. Tap Connect & Authenticate."
                    result.onSuccess { devices ->
                        status = "Found ${devices.size} device(s) in log. Tap your band to connect."
                    }
                } else {
                    logError = result.exceptionOrNull()?.message ?: "No device found in log"
                }
                logBusy = false
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(imageVector = Icons.Filled.Bluetooth, contentDescription = null, tint = Mint, modifier = Modifier.size(20.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text(text = "Live Bluetooth scan", style = MaterialTheme.typography.titleMedium, color = TextPrimary, modifier = Modifier.weight(1f))
            ActionButton(
                text = if (scanning) "Scanning..." else "Rescan",
                onClick = { startScanNow() },
                icon = Icons.Filled.Refresh,
                filled = false,
                enabled = !scanning
            )
        }
        Text(text = status, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        if (permissionDenied) {
            Text(
                text = "Bluetooth permissions were declined. You can still pair manually below.",
                style = MaterialTheme.typography.bodySmall,
                color = Crimson
            )
        }

        if (bands.isEmpty()) {
            BandForgeCard(padding = 16.dp) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    if (scanning) CircularProgressIndicator(color = Emerald, modifier = Modifier.size(28.dp))
                    else Icon(imageVector = Icons.Filled.Search, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(28.dp))
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = if (scanning) "Looking for Mi Band 8..." else "No bands discovered yet",
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextPrimary
                    )
                    Text(
                        text = "Wake the band and keep it nearby. Tap Rescan to search again.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                bands.forEach { band ->
                    val selected = selectedMac == band.address
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                selectedMac = band.address
                                manualMac = band.address
                                if (band.name.isNotBlank()) {
                                    status = "Selected ${band.name} (${band.address}). Paste the 32-char auth key below."
                                }
                                status = "Selected $band. Paste the 32-char auth key below."
                            },
                        shape = RoundedCornerShape(16.dp),
                        color = if (selected) DimSurface else CardSurface,
                        border = androidx.compose.foundation.BorderStroke(1.dp, if (selected) Emerald else CardBorder)
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = band.displayName,
                                    style = MaterialTheme.typography.titleSmall,
                                    color = TextPrimary
                                )
                                Text(
                                    text = band.address,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = TextSecondary
                                )
                                if (band.bonded) {
                                    Text(text = "Paired via Bluetooth", style = MaterialTheme.typography.labelSmall, color = Gold)
                                }
                            }
                            SignalBars(bars = band.signalBars)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "${band.rssi} dBm",
                                style = MaterialTheme.typography.labelMedium,
                                color = Mint
                            )
                        }
                    }
                }
            }
        }

        if (selectedMac != null) {
            BandForgeCard(padding = 16.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text = "Auth key for $selectedMac", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                    OutlinedTextField(
                        value = authKey,
                        onValueChange = { authKey = it.filter { c -> c.isLetterOrDigit() }.take(32) },
                        label = { Text("32-char hex auth key") },
                        modifier = Modifier.fillMaxWidth(),
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        isError = authKey.isNotEmpty() && authKey.length != 32
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val valid = authKey.length == 32 && authKey.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = if (valid) Emerald.copy(alpha = 0.15f) else DimSurface,
                            border = androidx.compose.foundation.BorderStroke(1.dp, if (valid) Emerald else CardBorder)
                        ) {
                            Text(
                                text = if (valid) "Valid 32/32 hex" else "${authKey.length}/32 hex",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (valid) Emerald else TextSecondary,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                        }
                        Spacer(modifier = Modifier.weight(1f))
                        ActionButton(
                            text = "Paste from Clipboard",
                            onClick = {
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                val clip = cm.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
                                if (clip.isNotBlank()) {
                                    authKey = clip.trim().take(32)
                                }
                            },
                            filled = false
                        )
                    }
                    if (pairError.isNotBlank()) {
                        Text(text = pairError, style = MaterialTheme.typography.bodySmall, color = Crimson)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ActionButton(
                            text = "Import Mi Fitness Log",
                            onClick = { logLauncher.launch(arrayOf("*/*")) },
                            icon = Icons.Filled.FolderOpen,
                            filled = false,
                            enabled = !logBusy
                        )
                        Button(
                            onClick = {
                                scope.launch {
                                    pairing = true
                                    pairError = ""
                                    val mac = selectedMac ?: ""
                                    val result = repository.pairManualDevice(mac, authKey, "Mi Band 8")
                                    pairing = false
                                    if (result.isSuccess) {
                                        onPaired(mac)
                                    } else {
                                        pairError = result.exceptionOrNull()?.message ?: "Pairing failed"
                                    }
                                }
                            },
                            enabled = authKey.length == 32 && !pairing,
                            colors = ButtonDefaults.buttonColors(containerColor = Emerald, contentColor = Color(0xFF04120D)),
                            shape = RoundedCornerShape(12.dp)
                        ) {
                            Text(text = if (pairing) "Connecting..." else "Connect & Authenticate")
                        }
                    }
                    if (logBusy) {
                        Text(text = "Reading log...", style = MaterialTheme.typography.bodySmall, color = Mint)
                    }
                    if (logError.isNotBlank()) {
                        Text(text = logError, style = MaterialTheme.typography.bodySmall, color = Crimson)
                    }
                }
            }
        }

        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = "Manual entry", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                OutlinedTextField(
                    value = manualMac,
                    onValueChange = { manualMac = it },
                    label = { Text("MAC address") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                OutlinedTextField(
                    value = manualKey,
                    onValueChange = { manualKey = it.filter { c -> c.isLetterOrDigit() }.take(32) },
                    label = { Text("Auth key (32 hex)") },
                    modifier = Modifier.fillMaxWidth(),
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true
                )
                if (manualError.isNotBlank()) {
                    Text(text = manualError, style = MaterialTheme.typography.bodySmall, color = Crimson)
                }
                ActionButton(
                    text = if (manualBusy) "Pairing..." else "Connect & Authenticate",
                    onClick = {
                        scope.launch {
                            manualBusy = true
                            manualError = ""
                            val result = repository.pairManualDevice(manualMac, manualKey, "Mi Band 8")
                            manualBusy = false
                            if (result.isSuccess) {
                                onPaired(manualMac)
                            } else {
                                manualError = result.exceptionOrNull()?.message ?: "Pairing failed"
                            }
                        }
                    },
                    enabled = manualMac.isNotBlank() && manualKey.length == 32 && !manualBusy
                )
            }
        }
    }
}

@Composable
private fun PairBandStep(
    repository: com.bandforge.app.data.DefaultBandForgeRepository,
    onNext: () -> Unit,
    onBack: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        CenteredHeadline(
            title = "Pair Your Mi Band 8",
            subtitle = "Tap your band in the live list, paste its 32-char auth key, and BandForge will authenticate and flash the OS for you."
        )
        BandPairingPanel(
            repository = repository,
            onPaired = { onNext() },
            autoAdvance = true
        )
    }
}

@Composable
private fun GoogleStep(
    repository: com.bandforge.app.data.DefaultBandForgeRepository,
    onFinished: () -> Unit,
    onSkip: () -> Unit,
    onBack: () -> Unit
) {
    val flash by repository.flashProgress.collectAsState()
    val band by repository.bandStatus.collectAsState()
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        CenteredHeadline(
            title = "Connect your Google account",
            subtitle = "Gmail, Chat, Tasks, Calendar and Keep sync to the wrist. You can skip and connect later from Notify & Mail."
        )
        if (flash.active || band.osFlashed || flash.phase == "failed") {
            BandForgeCard(padding = 16.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = when {
                            flash.active -> "Installing BandForge OS on your band... ${flash.percentLabel}"
                            band.osFlashed -> "BandForge OS installed on your band"
                            else -> "BandForge OS flash failed: ${flash.message}"
                        },
                        style = MaterialTheme.typography.titleSmall,
                        color = TextPrimary
                    )
                    if (flash.active) {
                        LinearProgressIndicator(
                            progress = { flash.progress.coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth().height(6.dp),
                            color = Emerald
                        )
                    }
                    Text(
                        text = "This started automatically the moment your band authenticated - skipping Google sign-in does not stop it. You can re-flash anytime from Home with Install / Update BandForge OS.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            }
        }
        GoogleSignInCard(
            repository = repository,
            onSignedIn = onFinished
        )
        ActionButton(
            text = "Finish Setup",
            onClick = onFinished,
            icon = Icons.Filled.CheckCircle
        )
        Text(
            text = "Skip for now",
            style = MaterialTheme.typography.bodySmall,
            color = TextSecondary,
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onSkip)
                .padding(vertical = 8.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )
    }
}

@Composable
private fun SignalBars(bars: Int) {
    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        repeat(4) { index ->
            val active = index < bars
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .height((6 + index * 4).dp)
                    .background(if (active) Mint else CardBorder, RoundedCornerShape(2.dp))
            )
        }
    }
}

private fun startScan(
    scanner: NearbyBandScanner,
    setScanned: (List<NearbyBand>) -> Unit,
    setStatus: (String) -> Unit,
    setScanning: (Boolean) -> Unit
) {
    setScanning(true)
    val collected = mutableListOf<NearbyBand>()
    scanner.start(object : NearbyBandScanner.Listener {
        override fun onBand(band: NearbyBand) {
            val idx = collected.indexOfFirst { it.address == band.address }
            if (idx >= 0) collected[idx] = band else collected.add(band)
            setScanned(collected.toList())
        }
        override fun onStatus(message: String) {
            setStatus(message)
        }
        override fun onFinished() {
            setScanning(false)
        }
    })
}
