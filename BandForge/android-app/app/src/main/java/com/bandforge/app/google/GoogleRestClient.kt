package com.bandforge.app.google

import io.ktor.client.HttpClient
import io.ktor.client.request.accept
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.content.TextContent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class GoogleApiException(val status: Int, message: String) : Exception(message)

/**
 * Thin authenticated REST client for the Google APIs used by the companion. The OAuth access
 * token is supplied by Google Sign-In (see MainActivity) and stored in SecureStore; requests are
 * plain JSON so nothing depends on generated client libraries.
 */
class GoogleRestClient(private val http: HttpClient) {

    @Volatile
    var accessToken: String = ""

    val authorized: Boolean get() = accessToken.isNotBlank()

    suspend fun get(url: String, bearer: String = accessToken): JsonElement {
        val response = http.get(url) { authorize(bearer) }
        return parse(response.status.value, response.bodyAsText())
    }

    suspend fun getObject(url: String, bearer: String = accessToken): JsonObject =
        get(url, bearer).jsonObject

    suspend fun getText(url: String, bearer: String = accessToken): String {
        val response = http.get(url) {
            authorize(bearer)
            accept(ContentType.Application.Json)
        }
        return checked(response.status.value, response.bodyAsText())
    }

    suspend fun postJson(url: String, body: String, bearer: String = accessToken): JsonElement {
        val response = http.post(url) {
            authorize(bearer)
            setBody(TextContent(body, ContentType.Application.Json))
        }
        return parse(response.status.value, response.bodyAsText())
    }

    suspend fun postRaw(
        url: String,
        body: String,
        contentType: ContentType,
        bearer: String = accessToken
    ): String {
        val response = http.post(url) {
            authorize(bearer)
            setBody(TextContent(body, contentType))
        }
        return checked(response.status.value, response.bodyAsText())
    }

    suspend fun patchJson(url: String, body: String, bearer: String = accessToken): JsonElement {
        val response = http.patch(url) {
            authorize(bearer)
            setBody(TextContent(body, ContentType.Application.Json))
        }
        return parse(response.status.value, response.bodyAsText())
    }

    suspend fun putRaw(
        url: String,
        body: String,
        contentType: ContentType,
        bearer: String = accessToken
    ): JsonElement {
        val response = http.put(url) {
            authorize(bearer)
            setBody(TextContent(body, contentType))
        }
        return parse(response.status.value, response.bodyAsText())
    }

    suspend fun delete(url: String, bearer: String = accessToken) {
        val response = http.delete(url) { authorize(bearer) }
        if (response.status.value !in 200..299 && response.status.value != 204) {
            throw GoogleApiException(response.status.value, response.bodyAsText().take(400))
        }
    }

    fun io.ktor.client.request.HttpRequestBuilder.authorize(bearer: String) {
        header(HttpHeaders.Authorization, "Bearer $bearer")
        accept(ContentType.Application.Json)
    }

    private fun parse(status: Int, body: String): JsonElement {
        checked(status, body)
        if (body.isBlank()) return JsonObject(emptyMap())
        return runCatching { Json.parseToJsonElement(body) }.getOrElse {
            throw GoogleApiException(status, "Response was not JSON: ${body.take(200)}")
        }
    }

    private fun checked(status: Int, body: String): String {
        if (status !in 200..299) {
            val detail = runCatching {
                val error = Json.parseToJsonElement(body).jsonObject["error"]?.jsonObject
                error?.get("message")?.jsonPrimitive?.content
            }.getOrNull()
            throw GoogleApiException(status, detail ?: body.take(400))
        }
        return body
    }
}

/** Small helpers shared by the Google repositories. */
internal fun JsonObject.str(key: String, fallback: String = ""): String =
    (this[key] as? JsonPrimitive)?.content ?: fallback

internal fun JsonObject.objOrNull(key: String): JsonObject? = this[key] as? JsonObject
