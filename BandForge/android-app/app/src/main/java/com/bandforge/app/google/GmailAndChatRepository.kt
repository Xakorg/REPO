package com.bandforge.app.google

import android.util.Base64
import com.bandforge.app.model.ChatThread
import com.bandforge.app.model.MailThread
import com.bandforge.app.notify.DiscordBridge
import java.net.URLEncoder
import java.time.OffsetDateTime
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Gmail reader/replier plus the two strictly separate chat feeds (Google Chat and Discord).
 */
class GmailAndChatRepository(
    private val api: GoogleRestClient,
    private val discord: DiscordBridge
) {

    /* ------------------------------------------------------------------ Gmail */

    suspend fun fetchMail(limit: Int = 15): List<MailThread> {
        val query = URLEncoder.encode("in:inbox", "UTF-8")
        val listing = api.getObject("$GMAIL_BASE/messages?maxResults=$limit&q=$query")
        val messages = listing["messages"]?.jsonArray ?: JsonArray(emptyList())
        val threads = ArrayList<MailThread>(messages.size)
        for (element in messages) {
            val messageId = (element as? JsonObject)?.str("id") ?: continue
            if (messageId.isBlank()) continue
            val detail = runCatching {
                api.getObject("$GMAIL_BASE/messages/$messageId?format=full")
            }.getOrNull() ?: continue
            threads.add(parseMessage(detail))
        }
        return threads
    }

    suspend fun sendReply(messageId: String, body: String): String {
        val metadata = api.getObject(
            "$GMAIL_BASE/messages/$messageId?format=metadata" +
                "&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID"
        )
        val payload = metadata.objOrNull("payload")
        val headers = payload?.get("headers")?.jsonArray ?: JsonArray(emptyList())
        val from = headerValue(headers, "From").ifBlank { "me" }
        val subject = headerValue(headers, "Subject")
        val originalId = headerValue(headers, "Message-ID")
        val threadId = metadata.str("threadId")
        val subjectLine = if (subject.startsWith("Re:", ignoreCase = true)) subject else "Re: $subject"
        val raw = buildString {
            append("To: ").append(from).append("\r\n")
            append("Subject: ").append(subjectLine).append("\r\n")
            if (originalId.isNotBlank()) {
                append("In-Reply-To: ").append(originalId).append("\r\n")
                append("References: ").append(originalId).append("\r\n")
            }
            append("MIME-Version: 1.0\r\n")
            append("Content-Type: text/plain; charset=\"UTF-8\"\r\n")
            append("\r\n")
            append(body)
        }
        val encoded = Base64.encodeToString(
            raw.toByteArray(Charsets.UTF_8),
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
        val payloadJson = buildJsonObject {
            put("raw", encoded)
            if (threadId.isNotBlank()) put("threadId", threadId)
        }.toString()
        val sent = api.postJson("$GMAIL_BASE/messages/send", payloadJson).jsonObject
        return sent.str("id")
    }

    private fun parseMessage(message: JsonObject): MailThread {
        val payload = message.objOrNull("payload")
        val headers = payload?.get("headers")?.jsonArray ?: JsonArray(emptyList())
        val labels = message["labelIds"]?.jsonArray
            ?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }
            ?: emptyList()
        val snippet = message.str("snippet")
        val body = extractBody(payload)?.takeIf { it.isNotBlank() } ?: snippet
        return MailThread(
            id = message.str("id"),
            sender = headerValue(headers, "From"),
            subject = headerValue(headers, "Subject").ifBlank { "(no subject)" },
            snippet = snippet,
            body = body,
            unread = labels.contains("UNREAD"),
            receivedAtMs = message.str("internalDate").toLongOrNull() ?: 0L
        )
    }

    private fun extractBody(payload: JsonObject?): String? {
        if (payload == null) return null
        val mimeType = payload.str("mimeType")
        val data = payload.objOrNull("body")?.str("data")
        if (!data.isNullOrBlank()) {
            val decoded = runCatching {
                String(
                    Base64.decode(data, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING),
                    Charsets.UTF_8
                )
            }.getOrNull().orEmpty()
            return if (mimeType.startsWith("text/html")) stripHtml(decoded) else decoded
        }
        val parts = payload["parts"]?.jsonArray ?: return null
        val plain = parts.mapNotNull { it as? JsonObject }
            .firstOrNull { it.str("mimeType").startsWith("text/plain") }
        plain?.let { part -> extractBody(part)?.let { return it } }
        for (part in parts) {
            val objectPart = part as? JsonObject ?: continue
            extractBody(objectPart)?.let { return it }
        }
        return null
    }

    private fun headerValue(headers: JsonArray, name: String): String {
        for (element in headers) {
            val header = element as? JsonObject ?: continue
            if (header.str("name").equals(name, ignoreCase = true)) {
                return header.str("value")
            }
        }
        return ""
    }

    private fun stripHtml(html: String): String = html
        .replace(Regex("(?is)<(script|style).*?</\\1>"), " ")
        .replace(Regex("(?i)<br\\s*/?>"), "\n")
        .replace(Regex("(?i)</p>"), "\n")
        .replace(Regex("<[^>]+>"), " ")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace(Regex("[ \\t]{2,}"), " ")
        .trim()

    /* ------------------------------------------------------------------ Google Chat */

    suspend fun fetchChat(limitPerSpace: Int = 4): List<ChatThread> {
        val spaces = runCatching { api.getObject("$CHAT_BASE/spaces?pageSize=10") }.getOrNull()
            ?: return emptyList()
        val spaceList = spaces["spaces"]?.jsonArray ?: JsonArray(emptyList())
        val threads = ArrayList<ChatThread>()
        for (element in spaceList.take(5)) {
            val space = element as? JsonObject ?: continue
            val spaceName = space.str("name")
            if (spaceName.isBlank()) continue
            val title = space.str("displayName").ifBlank { spaceName }
            val messages = runCatching {
                api.getObject("$CHAT_BASE/$spaceName/messages?pageSize=$limitPerSpace")
            }.getOrNull() ?: continue
            val messageList = messages["messages"]?.jsonArray ?: JsonArray(emptyList())
            for (messageElement in messageList) {
                val message = messageElement as? JsonObject ?: continue
                val id = message.str("name")
                if (id.isBlank()) continue
                threads.add(
                    ChatThread(
                        id = id,
                        platform = "gchat",
                        space = spaceName,
                        author = message.objOrNull("sender")?.str("displayName").orEmpty()
                            .ifBlank { "Google Chat" },
                        title = title,
                        body = message.str("text"),
                        updatedAtMs = parseTimestamp(message.str("createTime"))
                    )
                )
            }
        }
        return threads.sortedByDescending { it.updatedAtMs }
    }

    suspend fun sendChat(space: String, text: String): Unit {
        val payload = buildJsonObject { put("text", text) }.toString()
        api.postJson("$CHAT_BASE/$space/messages", payload)
        Unit
    }

    /* ------------------------------------------------------------------ Discord */

    suspend fun sendDiscordWebhook(webhookUrl: String, text: String): Unit {
        discord.sendWebhook(webhookUrl, text).getOrThrow()
    }

    suspend fun fetchDiscord(botToken: String, channelId: String): List<ChatThread> =
        discord.fetchMessages(botToken, channelId).getOrDefault(emptyList())

    suspend fun sendDiscordMessage(botToken: String, channelId: String, text: String): Unit {
        discord.sendMessage(botToken, channelId, text).getOrThrow()
    }

    private fun parseTimestamp(raw: String): Long =
        runCatching { OffsetDateTime.parse(raw).toInstant().toEpochMilli() }.getOrDefault(0L)

    companion object {
        private const val GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"
        private const val CHAT_BASE = "https://chat.googleapis.com/v1"
    }
}
