package com.bandforge.app.input

import java.text.Normalizer

/**
 * The watch renders font 4163 and can only draw 0x20..0x7E. Every string that leaves the phone
 * (SwiftKey live draft, USB/BT keyboard relay, ML Kit scribble, notification body, note) is
 * folded here first:
 *  - NFD decomposed, combining marks dropped (e -> e, a -> a),
 *  - smart quotes / dashes / ellipsis / NBSP replaced with ASCII equivalents,
 *  - emoji and every code point outside 0x20..0x7E removed,
 *  - control characters folded to spaces, runs collapsed, buffer limits enforced.
 */
object WatchInputSanitizer {

    const val WATCH_LINE_WIDTH = 30
    const val MAX_DRAFT = 480
    const val MAX_NOTE = 600
    const val MAX_TITLE = 60
    const val MAX_KEYWORD = 24

    private val replacements: Map<Char, Char> = mapOf(
        '\u2018' to '\'', '\u2019' to '\'', '\u201A' to '\'', '\u201B' to '\'',
        '\u201C' to '"', '\u201D' to '"', '\u201E' to '"', '\u00AB' to '"', '\u00BB' to '"',
        '\u2013' to '-', '\u2014' to '-', '\u2212' to '-', '\u2026' to '.',
        '\u00A0' to ' ', '\u2022' to '*', '\u00B7' to '.', '\u20AC' to 'E', '\u00A3' to 'L',
        '\u00DF' to 's', '\u00C6' to 'A', '\u00E6' to 'a', '\u00D8' to 'O', '\u00F8' to 'o',
        '\u00C5' to 'A', '\u00E5' to 'a', '\u0141' to 'L', '\u0142' to 'l', '\u00D0' to 'D',
        '\u00F0' to 'd', '\u00DE' to 'T', '\u00FE' to 't'
    )

    fun normalizeLine(input: String): String = normalizeInternal(input, keepNewlines = false)

    fun normalizeMultiline(input: String): String = normalizeInternal(input, keepNewlines = true)

    fun sanitizeDraft(input: String): String = normalizeLine(input).take(MAX_DRAFT)

    fun sanitizeNote(input: String): String = normalizeMultiline(input).take(MAX_NOTE)

    fun sanitizeTitle(input: String): String = normalizeLine(input).take(MAX_TITLE)

    fun sanitizeKeyword(input: String): String =
        normalizeLine(input).uppercase().filter { it.isLetterOrDigit() || it == ' ' }.take(MAX_KEYWORD)

    fun isAscii(input: String): Boolean = input.all { it.code in 0x20..0x7E || it == '\n' }

    fun isPrintable(input: String): Boolean = input.all { it.code in 0x20..0x7E }

    /** Wraps a body into the 30-character rows the watch's LNS() helper produces. */
    fun toWatchLines(input: String, width: Int = WATCH_LINE_WIDTH): List<String> {
        val safeWidth = width.coerceAtLeast(8)
        val lines = ArrayList<String>()
        for (rawLine in sanitizeNote(input).replace("\r", "").split("\n")) {
            var line = rawLine
            while (line.length > safeWidth) {
                lines.add(line.substring(0, safeWidth))
                line = line.substring(safeWidth)
            }
            lines.add(line)
        }
        return lines
    }

    private fun normalizeInternal(input: String, keepNewlines: Boolean): String {
        if (input.isEmpty()) return ""
        val decomposed = Normalizer.normalize(input, Normalizer.Form.NFD)
        val builder = StringBuilder(decomposed.length)
        for (char in decomposed) {
            val type = Character.getType(char)
            if (type == Character.NON_SPACING_MARK.toInt() ||
                type == Character.COMBINING_SPACING_MARK.toInt() ||
                type == Character.ENCLOSING_MARK.toInt()
            ) {
                continue
            }
            val mapped = replacements[char] ?: char
            when {
                mapped == '\n' -> builder.append(if (keepNewlines) '\n' else ' ')
                mapped == '\r' || mapped == '\t' -> builder.append(' ')
                mapped.code in 0x20..0x7E -> builder.append(mapped)
                else -> Unit
            }
        }
        return if (keepNewlines) {
            builder.toString()
                .lines()
                .joinToString("\n") { it.replace(Regex(" {2,}"), " ").trimEnd() }
                .trim()
        } else {
            builder.toString().replace(Regex(" {2,}"), " ").trim()
        }
    }
}
