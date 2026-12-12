package com.bandforge.app.compiler

import com.bandforge.app.ble.MiBand8Support
import com.bandforge.app.model.BinSpec
import com.bandforge.app.model.WatchTokens

/** Raised when sanitized watch data no longer fits in the 10,087-byte JS slot. */
class SlotCapacityException(message: String) : IllegalArgumentException(message)

/**
 * Byte-accurate Kotlin port of the BandForge OS slot patcher.
 *
 * The container keeps seven literal markers, each immediately followed by an empty array:
 *
 *     var GA=/*BANDFORGE_GMAIL_JSON*/[],GC=/*BANDFORGE_CHAT_JSON*/[], ...
 *
 * [patch] replaces only the `[]` payload after each marker, never the marker itself, and never a
 * byte outside 0x2CF56..0x2F6BD. Because the seven declarations sit on the first line, the
 * Base85/LZSS loader that follows is shifted inside the rewritten slot buffer and is asserted
 * byte-identical after patching. The remainder of the slot is padded with 0x20. Both layouts
 * keep their exact size: the shipped bundle stays exactly 638,121 bytes, and an Islam container
 * keeps its 638,121-byte base prefix plus the appended BFQ1 section byte-for-byte (the patcher
 * copies the whole base and writes only the JS slot, so the appended section is preserved). The
 * result is asserted identical to the base outside the slot, with magic 0x1234A55A and
 * trailer 44 1E 00 intact.
 *
 * The function is pure (no Android APIs), so it is exercised by a plain JVM unit test.
 */
object BinSlotPatcher {

    data class PatchResult(
        val bytes: ByteArray,
        val usedJsBytes: Int,
        val payloadBytes: Int,
        val payloads: Map<String, String>
    )

    fun emptyPayloads(): Map<String, String> = WatchTokens.ALL.associateWith { "[]" }

    fun patch(base: ByteArray, payloads: Map<String, String> = emptyMap()): PatchResult {
        val problems = MiBand8Support.validate(base)
        if (problems.isNotEmpty()) {
            throw IllegalArgumentException(
                "Base container rejected: " + problems.joinToString("; ")
            )
        }

        val slot = base.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_END)
        /* the unused tail is 0x20 padding; measure only the live code */
        var text = String(slot, Charsets.ISO_8859_1).trimEnd(' ')
        val effective = LinkedHashMap<String, String>()
        var payloadBytes = 0

        for (token in WatchTokens.ALL) {
            val marker = "/*" + token + "*/"
            val markerIndex = text.indexOf(marker)
            if (markerIndex < 0) {
                throw IllegalArgumentException("Marker $token is missing from the JS slot")
            }
            if (text.indexOf(marker, markerIndex + marker.length) >= 0) {
                throw IllegalArgumentException("Marker $token appears more than once")
            }
            val payloadStart = markerIndex + marker.length
            if (!text.regionMatches(payloadStart, "[]", 0, 2)) {
                throw IllegalArgumentException("Marker $token is not followed by an empty array")
            }
            val payload = sanitizePayload(token, payloads[token] ?: "[]")
            effective[token] = payload
            payloadBytes += payload.length
            text = text.substring(0, payloadStart) + payload + text.substring(payloadStart + 2)
        }

        val encoded = text.toByteArray(Charsets.ISO_8859_1)
        if (encoded.size > BinSpec.JS_SLOT) {
            throw SlotCapacityException(
                "JS payload is ${encoded.size} bytes, over the ${BinSpec.JS_SLOT}-byte slot; drop watch records"
            )
        }
        if (encoded.any { it < 0x20 }) {
            throw IllegalArgumentException("JS payload contains control bytes")
        }

        /* the packed Base85 loader must survive splicing untouched */
        val original = String(slot, Charsets.ISO_8859_1).trimEnd(' ')
        val patchedText = String(encoded, Charsets.ISO_8859_1)
        val baseLoaderAt = original.indexOf(LOADER)
        val patchedLoaderAt = patchedText.indexOf(LOADER)
        if (baseLoaderAt < 0 || patchedLoaderAt < 0 || !original.regionMatches(baseLoaderAt, patchedText, patchedLoaderAt, original.length - baseLoaderAt)) {
            throw IllegalStateException("JS patch corrupted the packed loader")
        }

        val patched = base.copyOf()
        encoded.copyInto(patched, BinSpec.JS_OFFSET)
        for (index in encoded.size until BinSpec.JS_SLOT) {
            patched[BinSpec.JS_OFFSET + index] = BinSpec.PAD
        }

        verify(base, patched)
        return PatchResult(
            bytes = patched,
            usedJsBytes = usedBytes(patched),
            payloadBytes = payloadBytes,
            payloads = effective
        )
    }

    fun markerCount(bytes: ByteArray): Int {
        if (bytes.size < BinSpec.JS_END) return 0
        val text = String(
            bytes.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_END),
            Charsets.ISO_8859_1
        )
        return WatchTokens.ALL.count { text.contains("/*$it*/[]") }
    }

    private fun sanitizePayload(token: String, raw: String): String {
        val payload = raw.trim()
        if (payload.length < 2 || !payload.startsWith("[") || !payload.endsWith("]")) {
            throw IllegalArgumentException("Payload for $token is not a JSON array")
        }
        if (payload.any { it.code < 0x20 || it.code > 0x7E }) {
            throw IllegalArgumentException("Payload for $token is not printable ASCII")
        }
        if (payload.contains("/*")) {
            throw IllegalArgumentException("Payload for $token contains a comment marker")
        }
        return payload
    }

    private fun verify(base: ByteArray, patched: ByteArray) {
        if (patched.size != base.size) {
            throw IllegalStateException("Patched container changed size from ${base.size} to ${patched.size}")
        }
        if (patched.size > BASE_SIZE_LIMIT) {
            throw IllegalStateException("Patched container exceeds the partition ceiling")
        }
        for (index in base.indices) {
            val insideSlot = index in BinSpec.JS_OFFSET until BinSpec.JS_END
            if (!insideSlot && base[index] != patched[index]) {
                throw IllegalStateException("Patch modified byte $index outside the JS slot")
            }
        }
        val problems = MiBand8Support.validate(patched)
        if (problems.isNotEmpty()) {
            throw IllegalStateException(
                "Patched container failed validation: " + problems.joinToString("; ")
            )
        }
        for (index in BinSpec.TRAILER.indices) {
            if (patched[BinSpec.TRAILER_OFFSET + index] != BinSpec.TRAILER[index]) {
                throw IllegalStateException("Patch disturbed the JS trailer")
            }
        }
    }

    private const val BASE_SIZE_LIMIT: Int = MiBand8Support.BFQ_PARTITION_CEILING
    private const val LOADER: String = "eval(L(\""

    private fun usedBytes(bytes: ByteArray): Int {
        var last = -1
        for (index in BinSpec.JS_OFFSET until BinSpec.JS_END) {
            if (bytes[index] != BinSpec.PAD) last = index
        }
        return last - BinSpec.JS_OFFSET + 1
    }
}
