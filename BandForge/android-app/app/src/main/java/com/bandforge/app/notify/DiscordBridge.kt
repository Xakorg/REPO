package com.bandforge.app.notify

import com.bandforge.app.model.ChatThread
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import java.time.OffsetDateTime
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Discord bridge. Webhooks cover both notification fan-out and direct replies without a bot;
 * when a bot token is configured the bridge can also read a channel and send as the bot.
 */
class DiscordBridge(private val http: HttpClient) {

    suspend fun sendWebhook(webhookUrl: String, content: String): Result<Unit> {
        if (webhookUrl.isBlank()) {
            return Result.failure(IllegalArgumentException("Discord webhook URL is not configured"))
        }
        return runCatching {
            val payload = buildJsonObject {
                put("content", content.take(1900))
                put("username", "BandForge")
            }.toString()
            val response = http.post(webhookUrl) {
                contentType(ContentType.Application.Json)
                setBody(payload)
            }
            if (response.status.value !in 200..299) {
                error("Discord webhook returned ${response.status.value}: ${response.bodyAsText().take(200)}")
            }
        }
    }

    suspend fun fetchMessages(
        botToken: String,
        channelId: String,
        limit: Int = 15
    ): Result<List<ChatThread>> {
        if (botToken.isBlank() || channelId.isBlank()) {
            return Result.failure(IllegalArgumentException("Discord bot token and channel id required"))
        }
        return runCatching {
            val response = http.get("$API_BASE/channels/$channelId/messages?limit=$limit") {
                header(HttpHeaders.Authorization, "Bot $botToken")
            }
            if (response.status.value !in 200..299) {
                error("Discord returned ${response.status.value}")
            }
            val text = response.bodyAsText()
            val array = Json.parseToJsonElement(text).jsonArray
            array.map { element ->
                val message = element.jsonObject
                val author = message["author"]?.jsonObject?.get("username")?.jsonPrimitive?.content
                    ?: "discord"
                val timestamp = message["timestamp"]?.jsonPrimitive?.content.orEmpty()
                ChatThread(
                    id = message["id"]?.jsonPrimitive?.content.orEmpty(),
                    platform = "discord",
                    space = channelId,
                    author = author,
                    title = "Discord",
                    body = message["content"]?.jsonPrimitive?.content.orEmpty(),
                    updatedAtMs = parseTimestamp(timestamp)
                )
            }
        }
    }

    suspend fun sendMessage(
        botToken: String,
        channelId: String,
        content: String
    ): Result<Unit> {
        if (botToken.isBlank() || channelId.isBlank()) {
            return Result.failure(IllegalArgumentException("Discord bot token and channel id required"))
        }
        return runCatching {
            val payload = buildJsonObject { put("content", content.take(1900)) }.toString()
            val response = http.post("$API_BASE/channels/$channelId/messages") {
                header(HttpHeaders.Authorization, "Bot $botToken")
                contentType(ContentType.Application.Json)
                setBody(payload)
            }
            if (response.status.value !in 200..299) {
                error("Discord returned ${response.status.value}")
            }
        }
    }

    private fun parseTimestamp(raw: String): Long =
        runCatching { OffsetDateTime.parse(raw).toInstant().toEpochMilli() }.getOrDefault(0L)

    companion object {
        private const val API_BASE = "https://discord.com/api/v10"
    }
}
