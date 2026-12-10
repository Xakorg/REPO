package com.bandforge.app.ble

import com.bandforge.app.model.BinSpec
import com.bandforge.app.model.WatchTokens

/**
 * Structural validator for the Xiaomi Band 8 Vela container.
 *
 * Every artifact (bundled BDFOS, store download, local .bin, backup) passes through here
 * before it is allowed anywhere near the BLE uploader. The checks mirror the web store and
 * desktop bridge: exact size, magic, untouched JS trailer, and a JS slot that stays inside
 * its 10,087-byte window.
 */
object MiBand8Support {

    data class ContainerInfo(
        val size: Int,
        val magic: Long,
        val usedJsBytes: Int,
        val slotCapacity: Int,
        val tokenCount: Int,
        val trailerIntact: Boolean,
        val previewIntact: Boolean,
        val problems: List<String>
    ) {
        val valid: Boolean get() = problems.isEmpty()
        val hasTokens: Boolean get() = tokenCount == WatchTokens.ALL.size
    }

    fun validate(bytes: ByteArray): List<String> {
        val problems = ArrayList<String>()
        if (bytes.size != BinSpec.SIZE) {
            problems.add("size ${bytes.size} != ${BinSpec.SIZE}")
        }
        if (bytes.size < 4) {
            problems.add("file shorter than magic header")
            return problems
        }
        if (readUInt32Le(bytes, 0) != (BinSpec.MAGIC.toLong() and 0xFFFFFFFFL)) {
            problems.add("magic ${java.lang.Long.toHexString(readUInt32Le(bytes, 0))} != 1234a55a")
        }
        if (bytes.size < BinSpec.TRAILER_OFFSET + BinSpec.TRAILER.size) {
            problems.add("file shorter than JS trailer")
            return problems
        }
        for (index in BinSpec.TRAILER.indices) {
            val actual = bytes[BinSpec.TRAILER_OFFSET + index]
            val expected = BinSpec.TRAILER[index]
            if (actual != expected) {
                problems.add(
                    "JS trailer byte $index is ${hex(actual)} != ${hex(expected)}"
                )
                break
            }
        }
        if (BinSpec.JS_OFFSET + BinSpec.JS_SLOT > bytes.size) {
            problems.add("JS slot window exceeds file size")
        } else {
            val slot = bytes.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_OFFSET + BinSpec.JS_SLOT)
            if (slot.all { it == BinSpec.PAD }) {
                problems.add("JS slot is entirely padding")
            }
            val used = usedBytes(slot)
            if (used > BinSpec.JS_SLOT) {
                problems.add("JS payload $used exceeds slot ${BinSpec.JS_SLOT}")
            }
        }
        if (BinSpec.PREVIEW_OFFSET >= bytes.size) {
            problems.add("preview table offset outside file")
        }
        return problems
    }

    fun isContainer(bytes: ByteArray): Boolean = validate(bytes).isEmpty()

    fun inspect(bytes: ByteArray): ContainerInfo {
        val problems = validate(bytes)
        val slot = if (bytes.size >= BinSpec.JS_OFFSET + BinSpec.JS_SLOT) {
            bytes.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_OFFSET + BinSpec.JS_SLOT)
        } else {
            ByteArray(0)
        }
        val text = String(slot, Charsets.ISO_8859_1)
        val tokenCount = WatchTokens.ALL.count { text.contains("/*$it*/") }
        val trailerIntact = problems.none { it.startsWith("JS trailer") }
        return ContainerInfo(
            size = bytes.size,
            magic = if (bytes.size >= 4) readUInt32Le(bytes, 0) else 0L,
            usedJsBytes = usedBytes(slot),
            slotCapacity = BinSpec.JS_SLOT,
            tokenCount = tokenCount,
            trailerIntact = trailerIntact,
            previewIntact = BinSpec.PREVIEW_OFFSET < bytes.size,
            problems = problems
        )
    }

    fun jsSlot(bytes: ByteArray): ByteArray {
        require(bytes.size >= BinSpec.JS_OFFSET + BinSpec.JS_SLOT) { "Container shorter than JS slot" }
        return bytes.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_OFFSET + BinSpec.JS_SLOT)
    }

    fun jsText(bytes: ByteArray): String = String(jsSlot(bytes), Charsets.ISO_8859_1)

    fun usedJsBytes(bytes: ByteArray): Int = usedBytes(jsSlot(bytes))

    fun containsTokens(bytes: ByteArray): Boolean {
        if (bytes.size < BinSpec.JS_OFFSET + BinSpec.JS_SLOT) return false
        val text = jsText(bytes)
        return WatchTokens.ALL.all { text.contains("/*$it*/") }
    }

    fun trailerIntact(bytes: ByteArray): Boolean {
        if (bytes.size < BinSpec.TRAILER_OFFSET + BinSpec.TRAILER.size) return false
        return BinSpec.TRAILER.indices.all { bytes[BinSpec.TRAILER_OFFSET + it] == BinSpec.TRAILER[it] }
    }

    fun magicValue(bytes: ByteArray): Long = if (bytes.size >= 4) readUInt32Le(bytes, 0) else 0L

    fun summarize(bytes: ByteArray): String {
        val info = inspect(bytes)
        val state = if (info.valid) "valid" else "invalid: " + info.problems.joinToString("; ")
        return "${info.size} bytes, magic 0x${java.lang.Long.toHexString(info.magic)}, " +
            "JS ${info.usedJsBytes}/${info.slotCapacity} bytes, " +
            "${info.tokenCount}/${WatchTokens.ALL.size} tokens, $state"
    }

    private fun usedBytes(slot: ByteArray): Int {
        var last = -1
        for (index in slot.indices) {
            if (slot[index] != BinSpec.PAD) last = index
        }
        return last + 1
    }

    private fun readUInt32Le(bytes: ByteArray, offset: Int): Long =
        (bytes[offset].toLong() and 0xFFL) or
            ((bytes[offset + 1].toLong() and 0xFFL) shl 8) or
            ((bytes[offset + 2].toLong() and 0xFFL) shl 16) or
            ((bytes[offset + 3].toLong() and 0xFFL) shl 24)

    private fun hex(value: Byte): String = "0x%02X".format(value.toInt() and 0xFF)
}
