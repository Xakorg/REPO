package com.bandforge.app.data

import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.BandOutbox
import com.bandforge.app.model.CalendarDay
import com.bandforge.app.model.CalendarEvent
import com.bandforge.app.model.ChatThread
import com.bandforge.app.model.MailThread
import com.bandforge.app.model.Note
import com.bandforge.app.model.NoteDraft
import com.bandforge.app.model.NotificationMode
import com.bandforge.app.model.NotificationRule
import com.bandforge.app.model.RemoteCommand
import com.bandforge.app.model.RemoteDevice
import com.bandforge.app.model.ReplyDraft
import com.bandforge.app.model.TaskItem
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.model.WebhookConfig
import com.bandforge.app.model.WebhookMethod
import com.bandforge.app.model.AutomationRule
import com.bandforge.app.model.WeatherNow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * All persistence is JSON documents stored in DataStore. Parsing is defensive: a corrupted
 * document degrades to the supplied default instead of crashing the companion.
 */
object BandForgeJson {

    val parser: Json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    /* ------------------------------------------------------------------ primitives */

    private fun JsonObject.text(key: String, fallback: String = ""): String =
        (this[key] as? JsonPrimitive)?.content ?: fallback

    private fun JsonObject.int(key: String, fallback: Int = 0): Int =
        (this[key] as? JsonPrimitive)?.content?.toIntOrNull() ?: fallback

    private fun JsonObject.long(key: String, fallback: Long = 0L): Long =
        (this[key] as? JsonPrimitive)?.content?.toLongOrNull() ?: fallback

    private fun JsonObject.float(key: String, fallback: Float = 0f): Float =
        (this[key] as? JsonPrimitive)?.content?.toFloatOrNull() ?: fallback

    private fun JsonObject.double(key: String, fallback: Double = 0.0): Double =
        (this[key] as? JsonPrimitive)?.content?.toDoubleOrNull() ?: fallback

    private fun JsonObject.bool(key: String, fallback: Boolean = false): Boolean =
        (this[key] as? JsonPrimitive)?.content?.toBooleanStrictOrNull() ?: fallback

    private fun JsonObject.objectOrNull(key: String): JsonObject? =
        (this[key] as? JsonObject)

    private fun JsonObject.arrayOrEmpty(key: String): JsonArray =
        (this[key] as? JsonArray) ?: JsonArray(emptyList())

    private fun parseObject(text: String): JsonObject? =
        runCatching { parser.parseToJsonElement(text).jsonObject }.getOrNull()

    /* ------------------------------------------------------------------ settings */

    private fun webhookJson(config: WebhookConfig): JsonObject = buildJsonObject {
        put("gesture", config.gesture)
        put("method", config.method)
        put("url", config.url)
        put("body", config.body)
        put("brokerUrl", config.brokerUrl)
        put("topic", config.topic)
        put("enabled", config.enabled)
    }

    private fun webhookFrom(json: JsonObject): WebhookConfig = WebhookConfig(
        gesture = json.text("gesture", "single"),
        method = json.text("method", WebhookMethod.POST),
        url = json.text("url"),
        body = json.text("body", "{\"gesture\":\"%s\"}"),
        brokerUrl = json.text("brokerUrl"),
        topic = json.text("topic"),
        enabled = json.bool("enabled", true)
    )

    private fun remoteJson(device: RemoteDevice): JsonObject = buildJsonObject {
        put("type", device.type)
        put("name", device.name)
        put("address", device.address)
        put("host", device.host)
        put("port", device.port)
    }

    private fun remoteFrom(json: JsonObject): RemoteDevice = RemoteDevice(
        type = json.text("type"),
        name = json.text("name"),
        address = json.text("address"),
        host = json.text("host"),
        port = json.int("port")
    )

    fun settingsToJson(settings: BandForgeSettings): String = buildJsonObject {
        put("paused", settings.paused)
        put("hrZoneAlert", settings.hrZoneAlert)
        put("restingHr", settings.restingHr)
        put("napMinutes", settings.napMinutes)
        put("dndSync", settings.dndSync)
        put("calendarSync", settings.calendarSync)
        put("weatherSync", settings.weatherSync)
        put("keepSync", settings.keepSync)
        put("screenMirror", settings.screenMirror)
        put("stickyNotesEnabled", settings.stickyNotesEnabled)
        put("stickyRespawnMs", settings.stickyRespawnMs)
        putJsonArray("vibrationPattern") { settings.vibrationPattern.forEach { add(it) } }
        putJsonArray("keywords") { settings.keywords.forEach { add(it) } }
        putJsonArray("webhooks") { settings.webhooks.forEach { add(webhookJson(it)) } }
        putJsonArray("pairedRemotes") { settings.pairedRemotes.forEach { add(remoteJson(it)) } }
        put("discordWebhookUrl", settings.discordWebhookUrl)
        put("discordChannelId", settings.discordChannelId)
        put("apiEnabled", settings.apiEnabled)
        put("apiPort", settings.apiPort)
        put("hourlySync", settings.hourlySync)
        put("notificationsEnabled", settings.notificationsEnabled)
        put("allAppsByDefault", settings.allAppsByDefault)
        put("notificationVibration", settings.notificationVibration)
        put("callsToBand", settings.callsToBand)
        put("quickSmsReplies", settings.quickSmsReplies)
        putJsonArray("notificationRules") { settings.notificationRules.forEach { add(notificationRuleJson(it)) } }
        putJsonArray("disabledWatchApps") { settings.disabledWatchApps.forEach { add(it) } }
        put("watchAppsNeedUpload", settings.watchAppsNeedUpload)
    }.toString()

    fun settingsFromJson(text: String): BandForgeSettings {
        val json = parseObject(text) ?: return BandForgeSettings()
        val defaults = BandForgeSettings()
        val vibration = json.arrayOrEmpty("vibrationPattern")
            .mapNotNull { (it as? JsonPrimitive)?.content?.toLongOrNull() }
        val keywords = json.arrayOrEmpty("keywords")
            .mapNotNull { (it as? JsonPrimitive)?.content }
        val webhooks = json.arrayOrEmpty("webhooks")
            .mapNotNull { (it as? JsonObject)?.let(::webhookFrom) }
        val remotes = json.arrayOrEmpty("pairedRemotes")
            .mapNotNull { (it as? JsonObject)?.let(::remoteFrom) }
        return BandForgeSettings(
            paused = json.bool("paused"),
            hrZoneAlert = json.int("hrZoneAlert", defaults.hrZoneAlert),
            restingHr = json.int("restingHr", defaults.restingHr),
            napMinutes = json.int("napMinutes", defaults.napMinutes),
            dndSync = json.bool("dndSync"),
            calendarSync = json.bool("calendarSync", true),
            weatherSync = json.bool("weatherSync", true),
            keepSync = json.bool("keepSync", true),
            screenMirror = json.bool("screenMirror"),
            stickyNotesEnabled = json.bool("stickyNotesEnabled", true),
            stickyRespawnMs = json.int("stickyRespawnMs", 100),
            vibrationPattern = vibration.ifEmpty { defaults.vibrationPattern },
            keywords = keywords.ifEmpty { defaults.keywords },
            webhooks = if (webhooks.size == 4) webhooks else defaults.webhooks,
            pairedRemotes = remotes,
            discordWebhookUrl = json.text("discordWebhookUrl"),
            discordChannelId = json.text("discordChannelId"),
            apiEnabled = json.bool("apiEnabled"),
            apiPort = json.int("apiPort", 8787),
            hourlySync = json.bool("hourlySync", true),
            notificationsEnabled = json.bool("notificationsEnabled", true),
            allAppsByDefault = json.bool("allAppsByDefault", true),
            notificationVibration = json.bool("notificationVibration", true),
            callsToBand = json.bool("callsToBand", true),
            quickSmsReplies = json.bool("quickSmsReplies", false),
            notificationRules = json.arrayOrEmpty("notificationRules")
                .mapNotNull { (it as? JsonObject)?.let(::notificationRuleFrom) },
            disabledWatchApps = json.arrayOrEmpty("disabledWatchApps")
                .mapNotNull { (it as? JsonPrimitive)?.content },
            watchAppsNeedUpload = json.bool("watchAppsNeedUpload", false)
        )
    }

    private fun notificationRuleJson(rule: NotificationRule): JsonObject = buildJsonObject {
        put("packageName", rule.packageName)
        put("mode", rule.mode.name)
    }

    private fun notificationRuleFrom(json: JsonObject): NotificationRule = NotificationRule(
        packageName = json.text("packageName"),
        mode = runCatching {
            NotificationMode.valueOf(json.text("mode", NotificationMode.ALL.name))
        }.getOrDefault(NotificationMode.ALL)
    )

    /* ------------------------------------------------------------------ device */

    fun deviceToJson(device: WatchDevice): String = buildJsonObject {
        put("name", device.name)
        put("macAddress", device.macAddress)
        put("model", device.model)
        put("source", device.source)
    }.toString()

    fun deviceFromJson(text: String): WatchDevice? {
        val json = parseObject(text) ?: return null
        val mac = json.text("macAddress")
        if (mac.isBlank()) return null
        return WatchDevice(
            name = json.text("name", "Mi Band 8"),
            macAddress = mac,
            authKeyHex = "",
            model = json.text("model", "Mi Band 8"),
            source = json.text("source", "log")
        )
    }

    /* ------------------------------------------------------------------ notes */

    private fun noteJson(note: Note): JsonObject = buildJsonObject {
        put("id", note.id)
        put("title", note.title)
        put("body", note.body)
        put("pinned", note.pinned)
        put("folder", note.folder)
        put("source", note.source)
        put("updatedAtMs", note.updatedAtMs)
    }

    private fun noteFrom(json: JsonObject): Note = Note(
        id = json.text("id"),
        title = json.text("title"),
        body = json.text("body"),
        pinned = json.bool("pinned"),
        folder = json.text("folder"),
        source = json.text("source", "offline"),
        updatedAtMs = json.long("updatedAtMs")
    )

    fun notesToJson(notes: List<Note>): String =
        JsonArray(notes.map(::noteJson)).toString()

    fun notesFromJson(text: String): List<Note> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::noteFrom) }
    }.getOrDefault(emptyList())

    /* ------------------------------------------------------------------ outbox */

    fun outboxToJson(outbox: BandOutbox): String = buildJsonObject {
        putJsonArray("replies") {
            outbox.replies.forEach {
                add(buildJsonObject {
                    put("messageId", it.messageId)
                    put("text", it.text)
                    put("createdAtMs", it.createdAtMs)
                })
            }
        }
        putJsonArray("completedTaskIds") { outbox.completedTaskIds.forEach { add(it) } }
        putJsonArray("remoteCommands") {
            outbox.remoteCommands.forEach {
                add(buildJsonObject {
                    put("target", it.target)
                    put("command", it.command)
                    put("createdAtMs", it.createdAtMs)
                })
            }
        }
        putJsonArray("noteDrafts") {
            outbox.noteDrafts.forEach {
                add(buildJsonObject {
                    put("title", it.title)
                    put("body", it.body)
                    put("createdAtMs", it.createdAtMs)
                })
            }
        }
    }.toString()

    fun outboxFromJson(text: String): BandOutbox {
        val json = parseObject(text) ?: return BandOutbox()
        val replies = json.arrayOrEmpty("replies").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            ReplyDraft(o.text("messageId"), o.text("text"), o.long("createdAtMs"))
        }
        val completed = json.arrayOrEmpty("completedTaskIds")
            .mapNotNull { (it as? JsonPrimitive)?.content }
        val commands = json.arrayOrEmpty("remoteCommands").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            RemoteCommand(o.text("target"), o.text("command"), o.long("createdAtMs"))
        }
        val drafts = json.arrayOrEmpty("noteDrafts").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            NoteDraft(o.text("title"), o.text("body"), o.long("createdAtMs"))
        }
        return BandOutbox(replies, completed, commands, drafts)
    }

    /* ------------------------------------------------------------------ rules */

    private fun ruleJson(rule: AutomationRule): JsonObject = buildJsonObject {
        put("id", rule.id)
        put("name", rule.name)
        put("trigger", rule.trigger)
        put("match", rule.match)
        put("action", rule.action)
        put("payload", rule.payload)
        put("enabled", rule.enabled)
    }

    private fun ruleFrom(json: JsonObject): AutomationRule = AutomationRule(
        id = json.text("id"),
        name = json.text("name"),
        trigger = json.text("trigger"),
        match = json.text("match"),
        action = json.text("action"),
        payload = json.text("payload"),
        enabled = json.bool("enabled", true)
    )

    fun rulesToJson(rules: List<AutomationRule>): String =
        JsonArray(rules.map(::ruleJson)).toString()

    fun rulesFromJson(text: String): List<AutomationRule> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::ruleFrom) }
    }.getOrDefault(emptyList())

    /* ------------------------------------------------------------------ mail + chat */

    private fun mailJson(thread: MailThread): JsonObject = buildJsonObject {
        put("id", thread.id)
        put("sender", thread.sender)
        put("subject", thread.subject)
        put("snippet", thread.snippet)
        put("body", thread.body)
        put("unread", thread.unread)
        put("receivedAtMs", thread.receivedAtMs)
    }

    private fun mailFrom(json: JsonObject): MailThread = MailThread(
        id = json.text("id"),
        sender = json.text("sender"),
        subject = json.text("subject"),
        snippet = json.text("snippet"),
        body = json.text("body"),
        unread = json.bool("unread"),
        receivedAtMs = json.long("receivedAtMs")
    )

    fun mailToJson(threads: List<MailThread>): String = JsonArray(threads.map(::mailJson)).toString()

    fun mailFromJson(text: String): List<MailThread> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::mailFrom) }
    }.getOrDefault(emptyList())

    private fun chatJson(thread: ChatThread): JsonObject = buildJsonObject {
        put("id", thread.id)
        put("platform", thread.platform)
        put("space", thread.space)
        put("author", thread.author)
        put("title", thread.title)
        put("body", thread.body)
        put("updatedAtMs", thread.updatedAtMs)
    }

    private fun chatFrom(json: JsonObject): ChatThread = ChatThread(
        id = json.text("id"),
        platform = json.text("platform", "gchat"),
        space = json.text("space"),
        author = json.text("author"),
        title = json.text("title"),
        body = json.text("body"),
        updatedAtMs = json.long("updatedAtMs")
    )

    fun chatToJson(threads: List<ChatThread>): String = JsonArray(threads.map(::chatJson)).toString()

    fun chatFromJson(text: String): List<ChatThread> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::chatFrom) }
    }.getOrDefault(emptyList())

    /* ------------------------------------------------------------------ tasks */

    private fun taskJson(task: TaskItem): JsonObject = buildJsonObject {
        put("id", task.id)
        put("listId", task.listId)
        put("listName", task.listName)
        put("title", task.title)
        put("due", task.due)
        put("completed", task.completed)
    }

    private fun taskFrom(json: JsonObject): TaskItem = TaskItem(
        id = json.text("id"),
        listId = json.text("listId"),
        listName = json.text("listName", "Tasks"),
        title = json.text("title"),
        due = json.text("due"),
        completed = json.bool("completed")
    )

    fun tasksToJson(tasks: List<TaskItem>): String = JsonArray(tasks.map(::taskJson)).toString()

    fun tasksFromJson(text: String): List<TaskItem> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::taskFrom) }
    }.getOrDefault(emptyList())

    /* ------------------------------------------------------------------ calendar */

    private fun eventJson(event: CalendarEvent): JsonObject = buildJsonObject {
        put("id", event.id)
        put("title", event.title)
        put("startMs", event.startMs)
        put("endMs", event.endMs)
        put("location", event.location)
        put("allDay", event.allDay)
    }

    private fun eventFrom(json: JsonObject): CalendarEvent = CalendarEvent(
        id = json.text("id"),
        title = json.text("title"),
        startMs = json.long("startMs"),
        endMs = json.long("endMs"),
        location = json.text("location"),
        allDay = json.bool("allDay")
    )

    private fun dayJson(day: CalendarDay): JsonObject = buildJsonObject {
        put("dateKey", day.dateKey)
        put("label", day.label)
        putJsonArray("events") { day.events.forEach { add(eventJson(it)) } }
    }

    private fun dayFrom(json: JsonObject): CalendarDay = CalendarDay(
        dateKey = json.text("dateKey"),
        label = json.text("label"),
        events = json.arrayOrEmpty("events").mapNotNull { (it as? JsonObject)?.let(::eventFrom) }
    )

    fun calendarToJson(days: List<CalendarDay>): String =
        JsonArray(days.map(::dayJson)).toString()

    fun calendarFromJson(text: String): List<CalendarDay> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonObject)?.let(::dayFrom) }
    }.getOrDefault(emptyList())

    /* ------------------------------------------------------------------ weather */

    fun weatherToJson(weather: WeatherNow): String = buildJsonObject {
        put("temperatureC", weather.temperatureC)
        put("windKph", weather.windKph)
        put("weatherCode", weather.weatherCode)
        put("updatedAtMs", weather.updatedAtMs)
        put("place", weather.place)
    }.toString()

    fun weatherFromJson(text: String): WeatherNow? {
        val json = parseObject(text) ?: return null
        return WeatherNow(
            temperatureC = json.double("temperatureC"),
            windKph = json.double("windKph"),
            weatherCode = json.int("weatherCode"),
            updatedAtMs = json.long("updatedAtMs"),
            place = json.text("place", "Dublin")
        )
    }

    /* ------------------------------------------------------------------ backup */

    fun backupToJson(
        settings: BandForgeSettings,
        notes: List<Note>,
        outbox: BandOutbox,
        rules: List<AutomationRule>
    ): String = buildJsonObject {
        put("format", "bandforge-backup-1")
        put("exportedAtMs", System.currentTimeMillis())
        put("settings", parser.parseToJsonElement(settingsToJson(settings)))
        put("notes", parser.parseToJsonElement(notesToJson(notes)))
        put("outbox", parser.parseToJsonElement(outboxToJson(outbox)))
        put("rules", parser.parseToJsonElement(rulesToJson(rules)))
    }.toString()

    fun backupFieldText(payload: String, field: String): String? {
        val json = parseObject(payload) ?: return null
        return json[field]?.toString()
    }

    fun backupContainsSettings(payload: String): Boolean =
        parseObject(payload)?.containsKey("settings") == true

    /** Exposed for the backup restore path: returns JSON fragments wrapped as documents. */
    fun encodeTextElement(text: String): JsonElement = JsonPrimitive(text)

    fun arrayToJson(items: List<String>): String =
        buildJsonArray { items.forEach { add(it) } }.toString()

    fun arrayFromJson(text: String): List<String> = runCatching {
        parser.parseToJsonElement(text).jsonArray.mapNotNull { (it as? JsonPrimitive)?.content }
    }.getOrDefault(emptyList())
}
