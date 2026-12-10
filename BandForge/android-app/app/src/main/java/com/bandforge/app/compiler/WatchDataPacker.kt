package com.bandforge.app.compiler

import com.bandforge.app.model.CalendarDay
import com.bandforge.app.model.ChatThread
import com.bandforge.app.model.MailThread
import com.bandforge.app.model.MusicTrack
import com.bandforge.app.model.Note
import com.bandforge.app.model.TaskItem
import com.bandforge.app.model.WatchTokens
import com.bandforge.app.input.WatchInputSanitizer
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Everything the watch needs, already fetched from the phone side.
 *
 * The seven arrays match the v1.0 BDFOS readers:
 *  - Gmail   [id, sender, subject, snippet, body]
 *  - Chat    [[gchat threads], [discord threads]] with [id, author, title, body]
 *  - Tasks   [id, list, title, due, "0"|"1"]
 *  - Notes   [[gnotes nodes], [offline nodes]] with [id, parent, "F"|"N", name, body]
 *  - Cal     [dateKey, label, [[HH:mm, title, location], ...]] x 28 days
 *  - Music   [[title, artist], ...]
 *  - Draft   [typed draft, ...]
 */
data class WatchData(
    val mail: List<MailThread> = emptyList(),
    val chat: List<ChatThread> = emptyList(),
    val tasks: List<TaskItem> = emptyList(),
    val notes: List<Note> = emptyList(),
    val calendar: List<CalendarDay> = emptyList(),
    val music: List<MusicTrack> = emptyList(),
    val drafts: List<String> = emptyList()
) {
    val isEmpty: Boolean
        get() = mail.isEmpty() && chat.isEmpty() && tasks.isEmpty() && notes.isEmpty() &&
            calendar.isEmpty() && music.isEmpty() && drafts.isEmpty()
}

/**
 * Builds sanitized ASCII JSON arrays and trims the oldest records until the patched JS slot fits
 * in 10,087 bytes. Trimming order is mail -> chat -> tasks -> notes -> calendar events -> music
 * -> drafts, so the small, high-value lists survive longest.
 */
class WatchDataPacker {

    fun payloads(data: WatchData): Map<String, String> = linkedMapOf(
        WatchTokens.GMAIL to mailArray(data.mail),
        WatchTokens.CHAT to chatArray(data.chat),
        WatchTokens.TASKS to taskArray(data.tasks),
        WatchTokens.NOTES to noteArray(data.notes),
        WatchTokens.CALENDAR to calendarArray(data.calendar),
        WatchTokens.MUSIC to musicArray(data.music),
        WatchTokens.DRAFT to draftArray(data.drafts)
    )

    fun pack(base: ByteArray, data: WatchData): BinSlotPatcher.PatchResult {
        val mail = data.mail.toMutableList()
        val chat = data.chat.toMutableList()
        val tasks = data.tasks.toMutableList()
        val notes = data.notes.toMutableList()
        val days = data.calendar.toMutableList()
        val music = data.music.toMutableList()
        val drafts = data.drafts.toMutableList()

        while (true) {
            val candidate = WatchData(
                mail = mail.toList(),
                chat = chat.toList(),
                tasks = tasks.toList(),
                notes = notes.toList(),
                calendar = days.toList(),
                music = music.toList(),
                drafts = drafts.toList()
            )
            val payloads = payloads(candidate)
            try {
                return BinSlotPatcher.patch(base, payloads)
            } catch (capacity: SlotCapacityException) {
                val dropped = when {
                    mail.isNotEmpty() -> {
                        mail.removeAt(mail.lastIndex)
                        true
                    }
                    chat.isNotEmpty() -> {
                        chat.removeAt(chat.lastIndex)
                        true
                    }
                    tasks.isNotEmpty() -> {
                        tasks.removeAt(tasks.lastIndex)
                        true
                    }
                    notes.isNotEmpty() -> {
                        notes.removeAt(notes.lastIndex)
                        true
                    }
                    days.any { it.events.isNotEmpty() } -> {
                        val index = days.indexOfLast { it.events.isNotEmpty() }
                        days[index] = days[index].copy(events = days[index].events.dropLast(1))
                        true
                    }
                    music.isNotEmpty() -> {
                        music.removeAt(music.lastIndex)
                        true
                    }
                    drafts.isNotEmpty() -> {
                        drafts.removeAt(drafts.lastIndex)
                        true
                    }
                    else -> false
                }
                if (!dropped) throw capacity
            }
        }
    }

    fun payloadsForContainer(base: ByteArray, data: WatchData): Map<String, String> =
        pack(base, data).payloads

    /* ------------------------------------------------------------------ arrays */

    private fun mailArray(items: List<MailThread>): String =
        items.sortedByDescending { it.receivedAtMs }
            .take(MAX_MAIL)
            .joinToString(separator = ",", prefix = "[", postfix = "]") { thread ->
                "[" + json(thread.id, 32, false) + "," +
                    json(thread.sender, 28, false) + "," +
                    json(thread.subject, 60, false) + "," +
                    json(thread.snippet, 80, false) + "," +
                    json(thread.body, 420, true) + "]"
            }

    private fun chatArray(items: List<ChatThread>): String {
        val gchat = items.filter { !it.platform.equals("discord", ignoreCase = true) }
            .sortedByDescending { it.updatedAtMs }
            .take(MAX_CHAT_PER_FEED)
        val discord = items.filter { it.platform.equals("discord", ignoreCase = true) }
            .sortedByDescending { it.updatedAtMs }
            .take(MAX_CHAT_PER_FEED)
        return "[" + threadArray(gchat) + "," + threadArray(discord) + "]"
    }

    private fun threadArray(items: List<ChatThread>): String =
        items.joinToString(separator = ",", prefix = "[", postfix = "]") { thread ->
            "[" + json(thread.id, 36, false) + "," +
                json(thread.author, 28, false) + "," +
                json(thread.title, 40, false) + "," +
                json(thread.body, 240, true) + "]"
        }

    private fun taskArray(items: List<TaskItem>): String =
        items.take(MAX_TASKS).joinToString(separator = ",", prefix = "[", postfix = "]") { task ->
            "[" + json(task.id, 32, false) + "," +
                json(task.listName.ifBlank { "Tasks" }, 20, false) + "," +
                json(task.title, 48, false) + "," +
                json(task.due, 8, false) + "," +
                "\"" + (if (task.completed) "1" else "0") + "\"]"
        }

    private fun noteArray(items: List<Note>): String {
        val gnotes = noteTree(items.filter { it.source.equals("gnotes", ignoreCase = true) })
        val offline = noteTree(items.filter { !it.source.equals("gnotes", ignoreCase = true) })
        return "[" + gnotes + "," + offline + "]"
    }

    private fun noteTree(items: List<Note>): String {
        val selected = items.take(MAX_NOTES)
        if (selected.isEmpty()) return "[]"
        val folderIds = LinkedHashMap<String, String>()
        val nodes = ArrayList<String>()
        var folderCounter = 0
        var noteCounter = 0

        fun ensureFolder(path: String): String {
            folderIds[path]?.let { return it }
            val parentPath = path.substringBeforeLast('/', "")
            val parentId = if (parentPath.isBlank()) "-1" else "\"" + ensureFolder(parentPath) + "\""
            val id = "f" + folderCounter
            folderCounter++
            folderIds[path] = id
            val name = path.substringAfterLast('/')
            nodes.add(
                "[" + json(id, 16, false) + "," + parentId + ",\"F\"," +
                    json(name, 40, false) + ",\"\"]"
            )
            return id
        }

        for (note in selected) {
            val folder = note.folder.trim().trim('/').replace(Regex("/+"), "/")
            val parentId = if (folder.isBlank()) "-1" else "\"" + ensureFolder(folder) + "\""
            val id = "n" + noteCounter
            noteCounter++
            nodes.add(
                "[" + json(id, 16, false) + "," + parentId + ",\"N\"," +
                    json(note.title, 40, false) + "," +
                    json(note.body, 600, true) + "]"
            )
        }
        return nodes.joinToString(separator = ",", prefix = "[", postfix = "]")
    }

    private fun calendarArray(days: List<CalendarDay>): String {
        if (days.none { it.events.isNotEmpty() }) return "[]"
        val byDate = days.associateBy { it.dateKey }
        val today = LocalDate.now()
        val timeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.US)
        val entries = ArrayList<String>(CALENDAR_DAYS)
        for (offset in 0 until CALENDAR_DAYS) {
            val date = today.plusDays(offset.toLong())
            val day = byDate[date.toString()] ?: CalendarDay(
                dateKey = date.toString(),
                label = dayLabel(date)
            )
            val events = day.events.take(MAX_EVENTS_PER_DAY).map { event ->
                val time = Instant.ofEpochMilli(event.startMs)
                    .atZone(ZoneId.systemDefault())
                    .toLocalTime()
                    .format(timeFormatter)
                "[" + json(time, 5, false) + "," +
                    json(event.title, 28, false) + "," +
                    json(event.location, 20, false) + "]"
            }
            entries.add(
                "[" + json(day.dateKey, 10, false) + "," +
                    json(day.label, 10, false) + ",[" +
                    events.joinToString(",") + "]]"
            )
        }
        return "[" + entries.joinToString(",") + "]"
    }

    private fun dayLabel(date: LocalDate): String =
        date.dayOfWeek.name.take(3) + " " + date.dayOfMonth

    private fun musicArray(items: List<MusicTrack>): String =
        items.take(MAX_MUSIC).joinToString(separator = ",", prefix = "[", postfix = "]") { track ->
            "[" + json(track.title, 40, false) + "," + json(track.artist, 30, false) + "]"
        }

    private fun draftArray(drafts: List<String>): String =
        drafts.take(MAX_DRAFTS).joinToString(separator = ",", prefix = "[", postfix = "]") {
            json(it, 160, false)
        }

    /* ------------------------------------------------------------------ JSON */

    private fun json(value: String, max: Int, multiline: Boolean): String {
        val clean = if (multiline) {
            WatchInputSanitizer.normalizeMultiline(value)
        } else {
            WatchInputSanitizer.normalizeLine(value)
        }.take(max)
        val builder = StringBuilder(clean.length + 2)
        builder.append('"')
        for (char in clean) {
            when (char) {
                '"' -> builder.append("\\\"")
                '\\' -> builder.append("\\\\")
                '\n' -> builder.append("\\n")
                else -> builder.append(char)
            }
        }
        builder.append('"')
        return builder.toString()
    }

    companion object {
        const val MAX_MAIL = 15
        const val MAX_CHAT_PER_FEED = 15
        const val MAX_TASKS = 20
        const val MAX_NOTES = 12
        const val MAX_MUSIC = 20
        const val MAX_DRAFTS = 3
        const val MAX_EVENTS_PER_DAY = 8
        const val CALENDAR_DAYS = 28
    }
}
