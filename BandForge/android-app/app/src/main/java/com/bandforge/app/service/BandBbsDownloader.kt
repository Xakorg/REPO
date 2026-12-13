package com.bandforge.app.service

import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.model.BinSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream

/**
 * Downloads watchface/mini-app containers from BandBBS (`bandbbs.cn/forums/mb8/`).
 *
 * - `fetchContainer(url, userAgent, cookie)` performs an `HttpURLConnection` GET
 *   re-using the Chromium `CookieManager` cookie for the site.
 * - `.zip` archives are extracted in-memory via `ZipInputStream`; every `.bin` entry is
 *   validated with `MiBand8Support.validate` and capped at `BinSpec.MAX_CONTAINER_BYTES`.
 * - The first valid `.bin` is returned so a single tap downloads, validates, and hands off
 *   to `repository.flashBandBin`.
 */
class BandBbsDownloader {

    private val MAX_TOTAL = MiBand8Support.EXTERNAL_MAX_BYTES

    /**
     * Downloads a container (.bin or .zip containing .bin) from BandBBS.
     *
     * @param userAgent value sent in the `User-Agent` header (required by BandBBS).
     * @param cookie     cookie obtained via `CookieManager.getInstance().getCookie(url)`.
     */
    suspend fun fetchContainer(url: String, userAgent: String, cookie: String): ByteArray =
        withContext(Dispatchers.IO) {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15_000
                readTimeout = 45_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", userAgent)
                setRequestProperty("Accept", "*/*")
                if (cookie.isNotBlank()) setRequestProperty("Cookie", cookie)
            }

            val body = runCatching {
                connection.inputStream.use { readFullyBytes(it) }
            }.getOrDefault(null)

            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("BandBBS request failed: HTTP ${connection.responseCode}")
            }
            if (body == null || body.isEmpty()) {
                throw IllegalStateException("BandBBS returned an empty response")
            }

            val contentType = connection.contentType ?: ""
            if (contentType.contains("zip") || url.endsWith(".zip", ignoreCase = true)) {
                extractFirstValidBin(body)
            } else {
                validateSingle(body)
            }
        }

    private fun extractFirstValidBin(bytes: ByteArray): ByteArray {
        val zipInput = ZipInputStream(bytes.inputStream())
        try {
            var entry: ZipEntry? = zipInput.nextEntry
            while (entry != null) {
                if (!entry.isDirectory && entry.name.endsWith(".bin", ignoreCase = true)) {
                    val candidate = readFullyBytes(zipInput)
                    if (candidate.size <= MAX_TOTAL && MiBand8Support.validateExternal(candidate).isEmpty()) {
                        return candidate
                    }
                }
                entry = zipInput.nextEntry
            }
        } finally {
            zipInput.close()
        }
        throw IllegalStateException("No valid Band 8 .bin container found inside the zip")
    }

    private fun validateSingle(bytes: ByteArray): ByteArray {
        if (bytes.size > MAX_TOTAL) {
            throw IllegalStateException("Container exceeds ${BinSpec.MAX_CONTAINER_BYTES} byte cap")
        }
        val problems = MiBand8Support.validateExternal(bytes)
        if (problems.isNotEmpty()) {
            throw IllegalStateException("BandBBS .bin rejected: ${problems.joinToString("; ")}")
        }
        return bytes
    }

    private fun readFullyBytes(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var read = input.read(buffer)
        while (read != -1) {
            out.write(buffer, 0, read)
            read = input.read(buffer)
        }
        out.flush()
        return out.toByteArray()
    }
}
