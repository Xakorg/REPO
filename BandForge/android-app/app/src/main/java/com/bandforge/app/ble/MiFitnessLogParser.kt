package com.bandforge.app.ble

import com.bandforge.app.model.WatchDevice
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream

/**
 * Extracts every paired Xiaomi device (name + MAC + 16-byte auth key) from the log bundle Mi
 * Fitness produces when the logo is tapped ten times in Profile -> About.
 *
 * The export is not a stable API, so the parser is deliberately permissive:
 *  - plain text, JSON lines, `.log` and `.txt` payloads are scanned as UTF-8 / UTF-16,
 *  - `.zip` archives are opened and every text entry is scanned (nested archives included),
 *  - keys are accepted under authKey/auth_key/beaconKey/token/key labels with optional
 *    separators, and every MAC within 700 characters is associated with the nearest key,
 *  - if the export keeps a single key table and many MACs, the single key is applied to all.
 */
class MiFitnessLogParser {

    fun parse(raw: ByteArray, fileName: String = ""): List<WatchDevice> {
        require(raw.isNotEmpty()) { "Log file is empty" }
        val text = extractText(raw, depth = 0)
        val devices = LinkedHashMap<String, WatchDevice>()
        val macMatches = MAC_REGEX.findAll(text).toList()
        for (match in macMatches) {
            val mac = normalizeMac(match.value) ?: continue
            val start = (match.range.first - WINDOW).coerceAtLeast(0)
            val end = (match.range.last + WINDOW).coerceAtMost(text.length)
            val window = text.substring(start, end)
            val key = KEY_REGEX.find(window)?.groupValues?.get(1)?.let(::normalizeAuthKey) ?: continue
            val name = NAME_REGEX.find(window)?.groupValues?.get(1)?.trim()
                ?.replace(Regex("\\s+"), " ")
                ?.take(40)
                ?.ifBlank { null }
                ?: "Mi Band 8"
            if (!devices.containsKey(mac)) {
                devices[mac] = WatchDevice(name = name, macAddress = mac, authKeyHex = key)
            }
        }
        if (devices.isEmpty()) {
            val uniqueKeys = KEY_REGEX.findAll(text)
                .mapNotNull { normalizeAuthKey(it.groupValues[1]) }
                .distinct()
                .toList()
            if (uniqueKeys.size == 1 && macMatches.isNotEmpty()) {
                for (match in macMatches) {
                    val mac = normalizeMac(match.value) ?: continue
                    if (!devices.containsKey(mac)) {
                        devices[mac] = WatchDevice(
                            name = "Mi Band 8",
                            macAddress = mac,
                            authKeyHex = uniqueKeys.first()
                        )
                    }
                }
            }
        }
        if (devices.isEmpty()) {
            // Pasted xiaomi-cloud-tokens-extractor output uses explicit
            // TOKEN:/MAC: labels that may sit further apart than the window above.
            for (device in parseTokenExtractor(text)) {
                devices.putIfAbsent(device.macAddress, device)
            }
        }
        if (devices.isEmpty()) {
            throw IllegalArgumentException(
                "No paired band with a 16-byte auth key found in ${fileName.ifBlank { "the selected file" }}"
            )
        }
        return devices.values.toList()
    }

    /**
     * Parses pasted `xiaomi-cloud-tokens-extractor` output:
     * `TOKEN:\s*([0-9a-fA-F]{32})` and `MAC:\s*([0-9a-fA-F:]{17})`.
     * Each MAC is paired with the nearest token in the surrounding text; a
     * lone token is applied to every bare MAC.
     */
    fun parseTokenExtractor(text: String): List<WatchDevice> {
        val tokens = TOKEN_REGEX.findAll(text)
            .mapNotNull { normalizeAuthKey(it.groupValues[1]) }
            .toList()
        if (tokens.isEmpty()) return emptyList()
        val devices = LinkedHashMap<String, WatchDevice>()
        val macMatches = MAC_LABEL_REGEX.findAll(text).toList()
        for (match in macMatches) {
            val mac = normalizeMac(match.groupValues[1]) ?: continue
            val start = (match.range.first - WINDOW).coerceAtLeast(0)
            val end = (match.range.last + WINDOW).coerceAtMost(text.length)
            val window = text.substring(start, end)
            val key = TOKEN_REGEX.find(window)?.groupValues?.get(1)?.let(::normalizeAuthKey)
                ?: tokens.singleOrNull()
                ?: continue
            if (!devices.containsKey(mac)) {
                devices[mac] = WatchDevice(name = "Mi Band 8", macAddress = mac, authKeyHex = key)
            }
        }
        return devices.values.toList()
    }

    /** Live validation for a directly typed 32-hex-character auth key. */
    fun isValidAuthKey(raw: String): Boolean = normalizeAuthKey(raw) != null

    /** Accepts 32 hex characters with optional ':', '-', ' ' separators. */
    fun normalizeAuthKey(raw: String): String? {
        var cleaned = raw.trim()
        if (cleaned.startsWith("0x") || cleaned.startsWith("0X")) cleaned = cleaned.substring(2)
        cleaned = cleaned.replace(":", "").replace("-", "").replace(" ", "")
        if (cleaned.length != 32) return null
        if (!cleaned.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
        if (cleaned.all { it == '0' }) return null
        return cleaned.lowercase()
    }

    fun normalizeMac(raw: String): String? {
        val cleaned = raw.trim().uppercase().replace("-", ":")
        return if (MAC_EXACT.matches(cleaned)) cleaned else null
    }

    private fun extractText(raw: ByteArray, depth: Int): String {
        if (isZip(raw)) {
            if (depth > 2) return ""
            return try {
                ZipInputStream(ByteArrayInputStream(raw)).use { zip ->
                    val builder = StringBuilder()
                    var entry = zip.nextEntry
                    var processed = 0L
                    while (entry != null && processed < MAX_TOTAL_BYTES) {
                        if (!entry.isDirectory) {
                            val content = readEntry(zip)
                            if (content.isNotEmpty() && looksTextual(content)) {
                                builder.append('\n').append(decode(content))
                                processed += content.size
                            }
                        }
                        zip.closeEntry()
                        entry = zip.nextEntry
                    }
                    builder.toString()
                }
            } catch (error: Exception) {
                throw IllegalArgumentException("Could not read zip archive: ${error.message}", error)
            }
        }
        return decode(if (raw.size > MAX_TOTAL_BYTES) raw.copyOf(MAX_TOTAL_BYTES.toInt()) else raw)
    }

    private fun readEntry(zip: ZipInputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val read = zip.read(buffer)
            if (read <= 0) break
            out.write(buffer, 0, read)
            if (out.size() > MAX_ENTRY_BYTES) break
        }
        return out.toByteArray()
    }

    private fun looksTextual(bytes: ByteArray): Boolean {
        val sample = bytes.take(512)
        if (sample.isEmpty()) return false
        val nulls = sample.count { it == 0.toByte() }
        if (nulls > sample.size / 4) return true // UTF-16 text is full of NULs
        val printable = sample.count { it.toInt() in 0x09..0x7E }
        return printable >= sample.size / 2
    }

    private fun decode(bytes: ByteArray): String {
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) {
            return String(bytes, Charsets.UTF_16LE)
        }
        val utf8 = String(bytes, Charsets.UTF_8)
        val nullRatio = if (utf8.isEmpty()) 0f else utf8.count { it == '\u0000' }.toFloat() / utf8.length
        return if (nullRatio > 0.1f) String(bytes, Charsets.UTF_16LE) else utf8
    }

    private fun isZip(bytes: ByteArray): Boolean =
        bytes.size > 4 &&
            bytes[0] == 0x50.toByte() &&
            bytes[1] == 0x4B.toByte() &&
            (bytes[2] == 0x03.toByte() || bytes[2] == 0x05.toByte())

    companion object {
        private const val WINDOW = 700
        private const val MAX_ENTRY_BYTES = 4 * 1024 * 1024
        private const val MAX_TOTAL_BYTES = 12L * 1024 * 1024

        private val MAC_EXACT = Regex("^[0-9A-F]{2}(:[0-9A-F]{2}){5}$")
        private val MAC_REGEX = Regex("(?i)\\b([0-9a-f]{2}([:\\-][0-9a-f]{2}){5})\\b")
        private val KEY_REGEX = Regex(
            "(?i)\\\"?\\s*(?:auth[_-]?key|authkey|beacon[_-]?key|token|key)\\s*\\\"?\\s*[:=]\\s*\\\"?((?:[0-9a-f]{2}[ :\\-]?){16})(?![0-9a-fA-F])"
        )
        private val TOKEN_REGEX = Regex("(?i)\\bTOKEN:\\s*([0-9a-fA-F]{32})\\b")
        private val MAC_LABEL_REGEX = Regex("(?i)\\bMAC:\\s*([0-9a-fA-F:]{17})\\b")
        private val NAME_REGEX = Regex(
            "(?i)\"(?:deviceName|device_name|name|model|alias)\"\\s*:\\s*\"([^\"]{2,40})\""
        )
    }
}
