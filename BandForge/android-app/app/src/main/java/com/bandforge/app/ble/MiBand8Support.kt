package com.bandforge.app.ble

import com.bandforge.app.model.BinSpec
import com.bandforge.app.model.WatchTokens
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.CRC32
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Structural validator for the Xiaomi Band 8 Vela container, plus the
 * Gadgetbridge-derived MiWear protocol constants, AES-CCM and protobuf
 * helpers used by [BleConnectionManager].
 *
 * Two layouts are accepted:
 *  - LEGACY: exactly 638,121 bytes (stock-derived bundles, store watchfaces).
 *  - BFQ1: the same 638,121-byte base prefix byte-for-byte (magic, JS slot,
 *    trailer at 0x2F6BD untouched) followed by the self-describing BFQ1
 *    Quran resource section defined by watch-os/tools/bfformat.js
 *    (80-byte little-endian header, section CRC32 over [+80, end)).
 * Anything else is rejected with explicit problems. The patcher copies the
 * full file including the appended section and only rewrites the JS slot.
 */
object MiBand8Support {

    const val BASE_SIZE: Int = BinSpec.SIZE
    const val BFQ_PARTITION_CEILING: Int = 1_500_000
    const val BFQ_MAGIC: String = "BFQ1"
    const val BFQ_HEADER_BYTES: Int = 80
    const val BFQ_VERSION: Int = 1

    /** External watchface/mini-app sideload window (local .bin, BandBBS, AmazfitWatchFaces). */
    const val EXTERNAL_MIN_BYTES: Int = 1_024
    const val EXTERNAL_MAX_BYTES: Int = 2_000_000

    enum class Layout { LEGACY, BFQ1, INVALID }

    data class Bfq1Section(
        val name: String,
        val offset: Int,
        val length: Int,
        val rawLength: Int = -1
    ) {
        val end: Int get() = offset + length
    }

    data class Bfq1Header(
        val version: Int,
        val headerBytes: Int,
        val sectionBytes: Int,
        val crc32: Long,
        val atlasCells: Int,
        val atlasCellWidth: Int,
        val atlasCellHeight: Int,
        val flags: Int,
        val sections: List<Bfq1Section>
    )

    data class ContainerInfo(
        val size: Int,
        val magic: Long,
        val usedJsBytes: Int,
        val slotCapacity: Int,
        val tokenCount: Int,
        val trailerIntact: Boolean,
        val previewIntact: Boolean,
        val problems: List<String>,
        val layout: Layout = Layout.INVALID,
        val appendedBytes: Int = 0,
        val bfq1: Bfq1Header? = null
    ) {
        val valid: Boolean get() = problems.isEmpty()
        val hasTokens: Boolean get() = tokenCount == WatchTokens.ALL.size
    }

    fun validate(bytes: ByteArray): List<String> {
        val problems = ArrayList<String>()
        if (bytes.size < 4) {
            problems.add("file shorter than magic header")
            return problems
        }
        if (bytes.size > BFQ_PARTITION_CEILING) {
            problems.add("size ${bytes.size} exceeds the $BFQ_PARTITION_CEILING-byte partition ceiling")
        }
        if (readUInt32Le(bytes, 0) != (BinSpec.MAGIC.toLong() and 0xFFFFFFFFL)) {
            problems.add("magic ${java.lang.Long.toHexString(readUInt32Le(bytes, 0))} != 1234a55a")
            return problems
        }
        if (bytes.size < BASE_SIZE) {
            problems.add("size ${bytes.size} is shorter than the $BASE_SIZE-byte base prefix")
        }
        if (bytes.size < BinSpec.TRAILER_OFFSET + BinSpec.TRAILER.size) {
            problems.add("file shorter than JS trailer")
            return problems
        }
        for (index in BinSpec.TRAILER.indices) {
            val actual = bytes[BinSpec.TRAILER_OFFSET + index]
            val expected = BinSpec.TRAILER[index]
            if (actual != expected) {
                problems.add("JS trailer byte $index is ${hex(actual)} != ${hex(expected)}")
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
            val nulIndex = slot.indexOfFirst { it == 0.toByte() }
            if (nulIndex >= 0) {
                problems.add("JS slot contains a 0x00 byte at slot offset $nulIndex")
            }
            val used = usedBytes(slot)
            val badIndex = (0 until used).firstOrNull { slot[it].toInt() and 0xFF !in 0x20..0x7E }
            if (badIndex != null) {
                problems.add("JS slot byte $badIndex is not printable ASCII (${hex(slot[badIndex])})")
            }
            if (used > BinSpec.JS_SLOT) {
                problems.add("JS payload $used exceeds slot ${BinSpec.JS_SLOT}")
            }
        }
        if (BinSpec.PREVIEW_OFFSET >= BASE_SIZE.coerceAtMost(bytes.size)) {
            problems.add("preview table offset outside file")
        }
        when {
            bytes.size == BASE_SIZE -> Unit
            bytes.size > BASE_SIZE -> problems.addAll(bfq1Problems(bytes))
            else -> problems.add("size ${bytes.size} is neither legacy $BASE_SIZE nor a BFQ1 container")
        }
        return problems
    }

    fun isContainer(bytes: ByteArray): Boolean = validate(bytes).isEmpty()

    /**
     * Loose validator for third-party watchfaces and mini-apps (local .bin,
     * BandBBS, AmazfitWatchFaces). These containers are opaque payloads: the
     * only contract is the size window and the little-endian Mi Band 8 magic.
     *
     * BandForge OS JSON patching and the strict 0x20-0x7E JS-slot audit are
     * deliberately NOT applied here, so newlines (0x0A), carriage returns
     * (0x0D), tabs (0x09), NUL terminators and arbitrary watchface layouts
     * are flashed byte-for-byte.
     */
    fun validateExternal(bytes: ByteArray): List<String> {
        val problems = ArrayList<String>()
        if (bytes.size < EXTERNAL_MIN_BYTES) {
            problems.add("size ${bytes.size} is below the $EXTERNAL_MIN_BYTES-byte minimum")
        }
        if (bytes.size > EXTERNAL_MAX_BYTES) {
            problems.add("size ${bytes.size} exceeds the $EXTERNAL_MAX_BYTES-byte maximum")
        }
        if (bytes.size < 4) {
            problems.add("file shorter than magic header")
            return problems
        }
        val magic = readUInt32Le(bytes, 0)
        if (magic != (BinSpec.MAGIC.toLong() and 0xFFFFFFFFL)) {
            problems.add("magic ${java.lang.Long.toHexString(magic)} != 1234a55a")
        }
        return problems
    }

    fun isExternalContainer(bytes: ByteArray): Boolean = validateExternal(bytes).isEmpty()

    fun layoutOf(bytes: ByteArray): Layout = when {
        !isContainer(bytes) -> Layout.INVALID
        bytes.size == BASE_SIZE -> Layout.LEGACY
        else -> Layout.BFQ1
    }

    fun inspect(bytes: ByteArray): ContainerInfo {
        val problems = validate(bytes)
        val slot = if (bytes.size >= BinSpec.JS_OFFSET + BinSpec.JS_SLOT) {
            bytes.copyOfRange(BinSpec.JS_OFFSET, BinSpec.JS_OFFSET + BinSpec.JS_SLOT)
        } else {
            ByteArray(0)
        }
        val text = String(slot, Charsets.ISO_8859_1)
        val tokenCount = WatchTokens.ALL.count { text.contains("/*$it*/") }
        val bfq1 = if (bytes.size > BASE_SIZE) parseBfq1(bytes) else null
        return ContainerInfo(
            size = bytes.size,
            magic = if (bytes.size >= 4) readUInt32Le(bytes, 0) else 0L,
            usedJsBytes = usedBytes(slot),
            slotCapacity = BinSpec.JS_SLOT,
            tokenCount = tokenCount,
            trailerIntact = problems.none { it.startsWith("JS trailer") },
            previewIntact = BinSpec.PREVIEW_OFFSET < BASE_SIZE,
            problems = problems,
            layout = if (problems.isNotEmpty()) Layout.INVALID
            else if (bytes.size == BASE_SIZE) Layout.LEGACY else Layout.BFQ1,
            appendedBytes = maxOf(0, bytes.size - BASE_SIZE),
            bfq1 = bfq1
        )
    }

    /** Problems found in the appended section; empty when it is a valid BFQ1 layout. */
    fun bfq1Problems(bytes: ByteArray): List<String> {
        val problems = ArrayList<String>()
        if (bytes.size <= BASE_SIZE) {
            problems.add("no appended BFQ1 section (file is exactly the base)")
            return problems
        }
        val sectionBytes = bytes.size - BASE_SIZE
        if (sectionBytes < BFQ_HEADER_BYTES) {
            problems.add("appended section is $sectionBytes bytes, shorter than the $BFQ_HEADER_BYTES-byte BFQ1 header")
            return problems
        }
        val base = BASE_SIZE
        val magic = String(bytes, base, 4, Charsets.US_ASCII)
        if (magic != BFQ_MAGIC) {
            problems.add("appended section magic $magic != BFQ1")
            return problems
        }
        val version = readUInt16Le(bytes, base + 4)
        val headerBytes = readUInt16Le(bytes, base + 6)
        val declaredSectionBytes = readUInt32Le(bytes, base + 8)
        val declaredCrc = readUInt32Le(bytes, base + 12)
        val flags = readUInt16Le(bytes, base + 76)
        val reserved = readUInt16Le(bytes, base + 78)
        if (version != BFQ_VERSION) problems.add("BFQ1 version $version != $BFQ_VERSION")
        if (headerBytes != BFQ_HEADER_BYTES) problems.add("BFQ1 header bytes $headerBytes != $BFQ_HEADER_BYTES")
        if (declaredSectionBytes != sectionBytes.toLong()) {
            problems.add("BFQ1 section bytes $declaredSectionBytes != appended $sectionBytes")
        }
        if (reserved != 0) problems.add("BFQ1 reserved field is $reserved, expected 0")
        if (flags and FLAG_KNOWN_MASK.inv() != 0) {
            problems.add("BFQ1 flags 0x${flags.toString(16)} contain unknown bits")
        }
        if (declaredSectionBytes == sectionBytes.toLong()) {
            val actualCrc = crc32(bytes, base + BFQ_HEADER_BYTES, sectionBytes - BFQ_HEADER_BYTES)
            if (actualCrc != declaredCrc) {
                problems.add("BFQ1 section crc32 0x${actualCrc.toString(16)} != header 0x${declaredCrc.toString(16)}")
            }
        }
        val sections = bfq1Sections(bytes)
        for (section in sections) {
            if (section.offset < BFQ_HEADER_BYTES) {
                problems.add("BFQ1 section ${section.name} starts at ${section.offset} inside the header")
            }
            if (section.length <= 0) {
                problems.add("BFQ1 section ${section.name} has length ${section.length}")
            }
            if (section.offset.toLong() + section.length.toLong() > sectionBytes.toLong()) {
                problems.add("BFQ1 section ${section.name} range ${section.offset}..${section.end} exceeds section size $sectionBytes")
            }
            if (section.rawLength > 0) {
                val brotli = flags and FLAG_BROTLI != 0
                if (!brotli && section.rawLength != section.length) {
                    problems.add("BFQ1 section ${section.name} raw length ${section.rawLength} != stored length ${section.length} without brotli flag")
                }
                if (brotli && section.rawLength < section.length) {
                    problems.add("BFQ1 section ${section.name} raw length ${section.rawLength} smaller than stored length ${section.length}")
                }
            }
        }
        val ordered = sections.sortedBy { it.offset }
        for (i in 1 until ordered.size) {
            if (ordered[i].offset < ordered[i - 1].end) {
                problems.add("BFQ1 sections ${ordered[i - 1].name} and ${ordered[i].name} overlap")
            }
        }
        val cellPack = readUInt32Le(bytes, base + 32)
        val cellW = (cellPack shr 16).toInt()
        val cellH = (cellPack and 0xFFFFL).toInt()
        val cells = readUInt32Le(bytes, base + 28)
        val atlas = sections.first { it.name == "atlas" }
        if (atlas.rawLength != cellW * cellH * cells.toInt()) {
            problems.add("BFQ1 atlas raw length ${atlas.rawLength} != $cells cells of ${cellW}x$cellH")
        }
        return problems
    }

    /** Parses the BFQ1 header, or returns null when the header itself is malformed. */
    fun parseBfq1(bytes: ByteArray): Bfq1Header? {
        if (bytes.size <= BASE_SIZE + BFQ_HEADER_BYTES) return null
        val base = BASE_SIZE
        if (String(bytes, base, 4, Charsets.US_ASCII) != BFQ_MAGIC) return null
        val cellPack = readUInt32Le(bytes, base + 32)
        return Bfq1Header(
            version = readUInt16Le(bytes, base + 4),
            headerBytes = readUInt16Le(bytes, base + 6),
            sectionBytes = readUInt32Le(bytes, base + 8).toInt(),
            crc32 = readUInt32Le(bytes, base + 12),
            atlasCells = readUInt32Le(bytes, base + 28).toInt(),
            atlasCellWidth = (cellPack shr 16).toInt(),
            atlasCellHeight = (cellPack and 0xFFFFL).toInt(),
            flags = readUInt16Le(bytes, base + 76),
            sections = bfq1Sections(bytes)
        )
    }

    private fun bfq1Sections(bytes: ByteArray): List<Bfq1Section> {
        val base = BASE_SIZE
        fun u32(at: Int): Int = readUInt32Le(bytes, base + at).toInt()
        return listOf(
            Bfq1Section("atlas", u32(16), u32(20), u32(24)),
            Bfq1Section("lookup", u32(36), u32(40)),
            Bfq1Section("index", u32(44), u32(48)),
            Bfq1Section("arabic", u32(52), u32(56), u32(60)),
            Bfq1Section("english", u32(64), u32(68), u32(72))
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
        val state = if (info.valid) "valid ${info.layout.name.lowercase()}"
        else "invalid: " + info.problems.joinToString("; ")
        val appended = if (info.appendedBytes > 0) ", appended BFQ1 ${info.appendedBytes} bytes" else ""
        return "${info.size} bytes, magic 0x${java.lang.Long.toHexString(info.magic)}, " +
            "JS ${info.usedJsBytes}/${info.slotCapacity} bytes, " +
            "${info.tokenCount}/${WatchTokens.ALL.size} tokens$appended, $state"
    }

    fun crc32(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset): Long {
        val crc = CRC32()
        crc.update(bytes, offset, length)
        return crc.value
    }

    fun md5(bytes: ByteArray): ByteArray = MessageDigest.getInstance("MD5").digest(bytes)

    fun normalizeAuthKeyHex(raw: String): String? {
        var cleaned = raw.trim()
        if (cleaned.startsWith("0x") || cleaned.startsWith("0X")) cleaned = cleaned.substring(2)
        cleaned = cleaned.replace(":", "").replace("-", "").replace(" ", "")
        if (cleaned.length != 32) return null
        if (!cleaned.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
        if (cleaned.all { it == '0' }) return null
        return cleaned.lowercase()
    }

    fun authKeyBytes(authKeyHex: String): ByteArray {
        val normalized = normalizeAuthKeyHex(authKeyHex)
            ?: throw IllegalArgumentException("Auth key must be 32 hex characters")
        return ByteArray(16) { i -> normalized.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    }

    /** Pure printable ASCII for anything sent to the watch as text. */
    fun asciiSafe(text: String): String = buildString(text.length) {
        for (ch in text) append(if (ch.code in 0x20..0x7E) ch else ' ')
    }

    /**
     * Human-readable MiWear status names for diagnostics. Only the codes
     * documented by Gadgetbridge's XiaomiProto are named (watchface
     * installStatus: 0 = not installed yet, 2 = already installed); every
     * other code is reported verbatim so an unexpected watch status (busy,
     * no space, CRC failure, ...) is visible instead of guessed at.
     */
    fun miwearStatusName(code: Int): String = when (code) {
        0 -> "OK"
        2 -> "ALREADY_INSTALLED"
        else -> "UNKNOWN_$code"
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

    private fun readUInt16Le(bytes: ByteArray, offset: Int): Int =
        (bytes[offset].toInt() and 0xFF) or ((bytes[offset + 1].toInt() and 0xFF) shl 8)

    private fun hex(value: Byte): String = "0x%02X".format(value.toInt() and 0xFF)

    const val FLAG_ATLAS: Int = 1
    const val FLAG_BROTLI: Int = 2
    private const val FLAG_KNOWN_MASK: Int = 3 // FLAG_ATLAS (1) | FLAG_BROTLI (2)
}

/** Gadgetbridge XiaomiUuids for the FE95 (Mi Band 8 class, encrypted) set. */
object MiWearProtocol {
    val SERVICE: UUID = UUID.fromString("0000fe95-0000-1000-8000-00805f9b34fb")
    val COMMAND_READ: UUID = UUID.fromString("00000051-0000-1000-8000-00805f9b34fb")
    val COMMAND_WRITE: UUID = UUID.fromString("00000052-0000-1000-8000-00805f9b34fb")
    val ACTIVITY_DATA: UUID = UUID.fromString("00000053-0000-1000-8000-00805f9b34fb")
    val DATA_UPLOAD: UUID = UUID.fromString("00000055-0000-1000-8000-00805f9b34fb")
    val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    // Legacy aliases exposed by some firmware revisions.
    val LEGACY_COMMAND_READ: UUID = UUID.fromString("00000010-0000-3512-2118-0009af100700")
    val LEGACY_COMMAND_WRITE: UUID = UUID.fromString("00000017-0000-3512-2118-0009af100700")

    val READ_CANDIDATES: List<UUID> = listOf(COMMAND_READ, LEGACY_COMMAND_READ)
    val WRITE_CANDIDATES: List<UUID> = listOf(COMMAND_WRITE, LEGACY_COMMAND_WRITE)
}

/**
 * AES-CCM (32-bit tag) over AES/ECB and the Gadgetbridge HMAC-SHA256
 * "miwear-auth" key derivation. Android JCE has no guaranteed CCM provider,
 * so the mode is implemented directly per RFC 3610 with a 12-byte nonce.
 */
object MiWearCrypto {

    private const val TAG_BYTES: Int = 4

    fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    /** Port of XiaomiAuthService.computeAuthStep3Hmac. */
    fun computeAuthStep3Hmac(secretKey: ByteArray, phoneNonce: ByteArray, watchNonce: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(phoneNonce + watchNonce, "HmacSHA256"))
        val hmacKey = mac.doFinal(secretKey)
        mac.init(SecretKeySpec(hmacKey, "HmacSHA256"))
        val label = "miwear-auth".toByteArray(Charsets.US_ASCII)
        val output = ByteArray(64)
        var tmp = ByteArray(0)
        var counter = 1
        var written = 0
        while (written < output.size) {
            mac.update(tmp)
            mac.update(label)
            mac.update(counter.toByte())
            tmp = mac.doFinal()
            val take = minOf(tmp.size, output.size - written)
            System.arraycopy(tmp, 0, output, written, take)
            written += take
            counter++
        }
        return output
    }

    fun aesCcmEncrypt(key: ByteArray, nonce: ByteArray, plaintext: ByteArray): ByteArray {
        require(nonce.size == 12) { "CCM nonce must be 12 bytes" }
        val cipher = aesEcb(key)
        val tag = cbcMac(cipher, nonce, plaintext)
        val encrypted = ctrCrypt(cipher, nonce, plaintext)
        val s0 = block(cipher, counterBlock(nonce, 0))
        return encrypted + ByteArray(TAG_BYTES) { i -> (tag[i].toInt() xor s0[i].toInt()).toByte() }
    }

    /** Returns null when the 32-bit tag does not verify. */
    fun aesCcmDecrypt(key: ByteArray, nonce: ByteArray, ciphertext: ByteArray): ByteArray? {
        require(nonce.size == 12) { "CCM nonce must be 12 bytes" }
        if (ciphertext.size < TAG_BYTES) return null
        val cipher = aesEcb(key)
        val body = ciphertext.copyOfRange(0, ciphertext.size - TAG_BYTES)
        val givenTag = ciphertext.copyOfRange(ciphertext.size - TAG_BYTES, ciphertext.size)
        val plain = ctrCrypt(cipher, nonce, body)
        val expected = cbcMac(cipher, nonce, plain)
        val s0 = block(cipher, counterBlock(nonce, 0))
        // Compare unsigned bytes: Kotlin's Byte.toInt() sign-extends, so XOR-ing
        // the raw converted values makes a valid tag look wrong whenever the
        // sign bits do not cancel (this was the "failed its tag check" bug).
        var diff = 0
        for (i in 0 until TAG_BYTES) {
            val expectedByte = (expected[i].toInt() xor s0[i].toInt()) and 0xFF
            diff = diff or (expectedByte xor (givenTag[i].toInt() and 0xFF))
        }
        return if (diff == 0) plain else null
    }

    private fun aesEcb(key: ByteArray): Cipher {
        val cipher = Cipher.getInstance("AES/ECB/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"))
        return cipher
    }

    private fun block(cipher: Cipher, input: ByteArray): ByteArray = cipher.doFinal(input)

    private fun counterBlock(nonce: ByteArray, counter: Int): ByteArray {
        val out = ByteArray(16)
        out[0] = 2 // flags: L=3 counter bytes, no AAD
        System.arraycopy(nonce, 0, out, 1, 12)
        out[13] = ((counter shr 16) and 0xFF).toByte()
        out[14] = ((counter shr 8) and 0xFF).toByte()
        out[15] = (counter and 0xFF).toByte()
        return out
    }

    private fun cbcMac(cipher: Cipher, nonce: ByteArray, plaintext: ByteArray): ByteArray {
        val b0 = ByteArray(16)
        b0[0] = 0x0A // flags: tag 4 bytes, L=3, no AAD
        System.arraycopy(nonce, 0, b0, 1, 12)
        b0[13] = ((plaintext.size shr 16) and 0xFF).toByte()
        b0[14] = ((plaintext.size shr 8) and 0xFF).toByte()
        b0[15] = (plaintext.size and 0xFF).toByte()
        var state = block(cipher, b0)
        var offset = 0
        while (offset < plaintext.size) {
            val len = minOf(16, plaintext.size - offset)
            val chunk = ByteArray(16)
            System.arraycopy(plaintext, offset, chunk, 0, len)
            for (i in 0 until 16) chunk[i] = (chunk[i].toInt() xor state[i].toInt()).toByte()
            state = block(cipher, chunk)
            offset += len
        }
        return state
    }

    private fun ctrCrypt(cipher: Cipher, nonce: ByteArray, input: ByteArray): ByteArray {
        val out = ByteArray(input.size)
        var offset = 0
        var counter = 1
        while (offset < input.size) {
            val stream = block(cipher, counterBlock(nonce, counter))
            val len = minOf(16, input.size - offset)
            for (i in 0 until len) {
                out[offset + i] = (input[offset + i].toInt() xor stream[i].toInt()).toByte()
            }
            offset += len
            counter++
        }
        return out
    }

    /** Packet nonce layout used by XiaomiAuthService.encrypt/decrypt: base4 || u32le(0) || u32le(index). */
    fun packetNonce(base4: ByteArray, index: Int): ByteArray {
        val buffer = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
        buffer.put(base4.copyOfRange(0, 4))
        buffer.putInt(0)
        buffer.putInt(index)
        return buffer.array()
    }
}

/** Minimal protobuf writer/reader for the fields the MiWear protocol uses. */
object MiWearProto {

    class Writer {
        private val out = ArrayList<Byte>()

        fun varintField(field: Int, value: Long): Writer {
            tag(field, 0)
            varint(value)
            return this
        }

        fun uint32Field(field: Int, value: Int): Writer = varintField(field, value.toLong() and 0xFFFFFFFFL)

        fun boolField(field: Int, value: Boolean): Writer = varintField(field, if (value) 1L else 0L)

        fun bytesField(field: Int, value: ByteArray): Writer {
            tag(field, 2)
            varint(value.size.toLong())
            for (b in value) out.add(b)
            return this
        }

        fun stringField(field: Int, value: String): Writer =
            bytesField(field, MiBand8Support.asciiSafe(value).toByteArray(Charsets.US_ASCII))

        fun floatField(field: Int, value: Float): Writer {
            tag(field, 5)
            val bits = java.lang.Float.floatToIntBits(value)
            for (shift in 0..24 step 8) out.add(((bits shr shift) and 0xFF).toByte())
            return this
        }

        fun embeddedField(field: Int, value: ByteArray): Writer = bytesField(field, value)

        private fun tag(field: Int, wire: Int) = varint(((field shl 3) or wire).toLong())

        private fun varint(valueIn: Long) {
            var value = valueIn
            while (true) {
                if (value and 0x7FL.inv() == 0L) {
                    out.add(value.toByte())
                    return
                }
                out.add(((value and 0x7F) or 0x80).toByte())
                value = value ushr 7
            }
        }

        fun toByteArray(): ByteArray = ByteArray(out.size) { out[it] }
    }

    data class Field(val number: Int, val wireType: Int, val varint: Long, val bytes: ByteArray, val fixed32: Int)

    fun parse(message: ByteArray): List<Field> {
        val fields = ArrayList<Field>()
        var pos = 0
        fun readVarint(): Long {
            var result = 0L
            var shift = 0
            while (pos < message.size && shift < 64) {
                val b = message[pos].toInt() and 0xFF
                pos++
                result = result or ((b and 0x7F).toLong() shl shift)
                if (b and 0x80 == 0) return result
                shift += 7
            }
            return result
        }
        while (pos < message.size) {
            val tag = readVarint()
            val number = (tag shr 3).toInt()
            val wire = (tag and 7L).toInt()
            when (wire) {
                0 -> fields.add(Field(number, wire, readVarint(), ByteArray(0), 0))
                2 -> {
                    val len = readVarint().toInt()
                    if (len < 0 || pos + len > message.size) return fields
                    fields.add(Field(number, wire, 0L, message.copyOfRange(pos, pos + len), 0))
                    pos += len
                }
                5 -> {
                    if (pos + 4 > message.size) return fields
                    var bits = 0
                    for (i in 0 until 4) bits = bits or ((message[pos + i].toInt() and 0xFF) shl (8 * i))
                    pos += 4
                    fields.add(Field(number, wire, 0L, ByteArray(0), bits))
                }
                1 -> {
                    if (pos + 8 > message.size) return fields
                    pos += 8
                    fields.add(Field(number, wire, 0L, ByteArray(0), 0))
                }
                else -> return fields
            }
        }
        return fields
    }

    fun varint(fields: List<Field>, number: Int): Long? = fields.firstOrNull { it.number == number }?.varint

    fun bytes(fields: List<Field>, number: Int): ByteArray? = fields.firstOrNull { it.number == number }?.bytes

    fun embedded(fields: List<Field>, number: Int): List<Field>? =
        bytes(fields, number)?.let { parse(it) }

    fun text(fields: List<Field>, number: Int): String? =
        bytes(fields, number)?.let { String(it, Charsets.UTF_8) }

    /** Command{type, subtype?, payloadField?} with the payload embedded. */
    fun command(type: Int, subtype: Int, payloadField: Int, payload: ByteArray?): ByteArray {
        val writer = Writer().uint32Field(1, type)
        if (subtype >= 0) writer.uint32Field(2, subtype)
        if (payloadField > 0 && payload != null) writer.embeddedField(payloadField, payload)
        return writer.toByteArray()
    }
}
