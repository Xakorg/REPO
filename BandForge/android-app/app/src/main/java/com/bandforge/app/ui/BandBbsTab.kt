package com.bandforge.app.ui

import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.service.BandBbsDownloader
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.SectionHeader
import com.bandforge.app.ui.theme.Mint
import kotlinx.coroutines.launch

private const val BAND_BBS_URL = "https://www.bandbbs.cn/forums/mb8/"

@Composable
fun BandBbsTab(repository: DefaultBandForgeRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var lastDownload by remember { mutableStateOf("") }
    var webView by remember { mutableStateOf<WebView?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(bottom = 16.dp)
    ) {
        BandForgeCard(padding = 16.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionHeader(
                    title = "BandBBS",
                    subtitle = "bandbbs.cn/forums/mb8/ • built-in browser with download interceptor"
                )
                Text(
                    text = "Browse the forum below. Links that end in .bin or .zip are caught by the interceptor, validated for the Mi Band 8 container (magic, size, trailer), then flashed over BLE in one tap.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                if (lastDownload.isNotBlank()) {
                    Text(text = "Last download: $lastDownload", style = MaterialTheme.typography.bodySmall, color = Mint)
                }
                if (message.isNotBlank()) {
                    Text(text = message, style = MaterialTheme.typography.bodySmall, color = Mint)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = "Reload",
                        onClick = { webView?.reload() },
                        filled = false
                    )
                    ActionButton(
                        text = "Open BandBBS",
                        onClick = { webView?.loadUrl(BAND_BBS_URL) },
                        filled = false
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        BandForgeCard(padding = 8.dp) {
            AndroidView(
                factory = { ctx ->
                    WebView(ctx).apply {
                        webViewClient = WebViewClient()
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.userAgentString = "Mozilla/5.0 (Linux; Android 13; BandForge) AppleWebKit/537.36"
                        CookieManager.getInstance().setAcceptCookie(true)
                        setDownloadListener(object : DownloadListener {
                            override fun onDownloadStart(
                                url: String?,
                                userAgent: String?,
                                contentDisposition: String?,
                                mimetype: String?,
                                contentLength: Long
                            ) {
                                val target = url ?: return
                                val lower = target.lowercase()
                                val isBin = lower.endsWith(".bin") || mimetype?.contains("octet-stream") == true
                                val isZip = lower.endsWith(".zip") || mimetype?.contains("zip") == true
                                if (!isBin && !isZip) {
                                    message = "Ignored non-container download: $target"
                                    return
                                }
                                scope.launch {
                                    busy = true
                                    message = "Intercepted download: $target"
                                    val cookie = CookieManager.getInstance().getCookie(target).orEmpty()
                                    val ua = userAgent ?: settings.userAgentString
                                    val result = runCatching {
                                        BandBbsDownloader().fetchContainer(target, ua, cookie)
                                    }
                                    val bytes = result.getOrNull()
                                    if (bytes != null) {
                                        val problems = MiBand8Support.validate(bytes)
                                        if (problems.isEmpty()) {
                                            lastDownload = target.substringAfterLast("/")
                                            val flash = repository.flashBandBin(bytes) { }
                                            message = flash.fold(
                                                onSuccess = { "Flashed $lastDownload over BLE" },
                                                onFailure = { it.message ?: "Flash failed" }
                                            )
                                        } else {
                                            message = "Rejected (invalid Band 8 container): ${problems.joinToString("; ")}"
                                        }
                                    } else {
                                        message = result.exceptionOrNull()?.message ?: "Download failed"
                                    }
                                    busy = false
                                }
                            }
                        })
                        loadUrl(BAND_BBS_URL)
                        webView = this
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .height(420.dp)
            )
        }
    }
}
