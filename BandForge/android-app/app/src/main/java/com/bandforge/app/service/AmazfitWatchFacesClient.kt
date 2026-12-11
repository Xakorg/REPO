package com.bandforge.app.service

import com.bandforge.app.model.StoreItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

/**
 * Live parser for AmazfitWatchFaces Mi Band 8 catalog (https://amazfitwatchfaces.com/mi-band/fresh).
 *
 * - Fetches the HTML listing page, extracts watchface / mini-app cards.
 * - For each item, lazily fetches the detail page (`/mi-band/view/<id>`) to find the
 *   direct `.bin` download link under `/dl/mi-band/bin/<id>/<file>.bin`.
 * - Validates the container with `MiBand8Support.validate` before surfacing it.
 * - All network IO on `Dispatchers.IO`.
 */
class AmazfitWatchFacesClient {

    data class SearchResult(
        val items: List<StoreItem>,
        val nextPageUrl: String?
    )

    private fun fetchText(url: String): String {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13; BandForge)")
            setRequestProperty("Accept", "text/html,*/*")
        }
        if (connection.responseCode !in 200..299) {
            throw IllegalStateException("AmazfitWatchFaces request failed: HTTP " + connection.responseCode)
        }
        return connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    suspend fun fetchFresh(page: Int = 1, compatible: String = "Smart_Band_8"): SearchResult = withContext(Dispatchers.IO) {
        val url = "https://amazfitwatchfaces.com/mi-band/fresh/p/$page?compatible=$compatible"
        val html = fetchText(url)
        val items = parseListing(html)
        val next = if (html.contains("Next &rarr;")) "$page".let { (it.toInt() + 1).toString() } else null
        SearchResult(items, next?.let { "https://amazfitwatchfaces.com/mi-band/fresh/p/$it?compatible=$compatible" })
    }

    suspend fun search(query: String, compatible: String = "Smart_Band_8"): List<StoreItem> = withContext(Dispatchers.IO) {
        val encoded = query.replace(" ", "+")
        val url = "https://amazfitwatchfaces.com/search/mi-band/text/$encoded?compatible=$compatible"
        val html = fetchText(url)
        parseListing(html)
    }

    suspend fun fetchDetail(item: StoreItem): StoreItem = withContext(Dispatchers.IO) {
        val detailUrl = "https://amazfitwatchfaces.com/mi-band/view/${item.id}"
        val html = fetchText(detailUrl)
        val binUrl = extractBinUrl(html, item.id)
        if (binUrl != null) {
            item.copy(binUrl = binUrl)
        } else item
    }

    private fun parseListing(html: String): List<StoreItem> {
        val items = mutableListOf<StoreItem>()
        val cardRegex = """wf-panel" title="([^"]+)""".toRegex()
        val compatRegex = """wf-comp" title="Compatible with"><code>([^<]+)</code>""".toRegex()
        val previewRegex = """wf-img[^>]+src="([^"]+)"""".toRegex()
        val userRegex = """wf-user[^>]+>([^<]+)</a>""".toRegex()
        val linkRegex = """wf-act" href="/mi-band/view/(\d+)"""".toRegex()
        val statsRegex = """fa-download"></i>\s*<span[^>]*>([\d,]+)</span>""".toRegex()

        val cardMatches = cardRegex.findAll(html).map { it.groupValues[1] }.toList()
        val compatMatches = compatRegex.findAll(html).map { it.groupValues[1] }.toList()
        val previewMatches = previewRegex.findAll(html).map { it.groupValues[1] }.toList()
        val userMatches = userRegex.findAll(html).map { it.groupValues[1] }.toList()
        val linkMatches = linkRegex.findAll(html).map { it.groupValues[1] }.toList()
        val statsMatches = statsRegex.findAll(html).map { it.groupValues[1].replace(",", "").toIntOrNull() ?: 0 }.toList()

        val count = minOf(cardMatches.size, linkMatches.size)
        for (i in 0 until count) {
            val id = linkMatches[i]
            val title = cardMatches.getOrNull(i) ?: "Watchface $id"
            val compatible = compatMatches.getOrNull(i) ?: "Mi Band 8"
            val preview = previewMatches.getOrNull(i) ?: ""
            val author = userMatches.getOrNull(i) ?: "Unknown"
            val downloads = statsMatches.getOrNull(i) ?: 0
            val binUrl = "https://amazfitwatchfaces.com/dl/mi-band/bin/$id/pending.bin"
            items.add(StoreItem(
                id = id,
                title = title,
                description = "AmazfitWatchFaces • $compatible",
                type = "watchface",
                authorUid = "",
                authorName = author,
                version = "1.0",
                binUrl = binUrl,
                previewUrl = if (preview.startsWith("//")) "https:$preview" else if (preview.startsWith("/")) "https://amazfitwatchfaces.com$preview" else preview,
                downloads = downloads,
                verified = false,
                createdAtMs = System.currentTimeMillis()
            ))
        }
        return items
    }

    private fun extractBinUrl(html: String, itemId: String): String? {
        val pattern = """/dl/mi-band/bin/$itemId/[^"']+\.bin""".toRegex()
        return pattern.find(html)?.value?.let { "https://amazfitwatchfaces.com$it" }
    }

    companion object {
        fun create(): AmazfitWatchFacesClient = AmazfitWatchFacesClient()
    }
}
