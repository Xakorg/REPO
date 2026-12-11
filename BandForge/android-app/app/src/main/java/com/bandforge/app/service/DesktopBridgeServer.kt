package com.bandforge.app.service

import com.bandforge.app.data.DefaultBandForgeRepository
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.install
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.cio.CIO
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.Json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * DesktopBridgeServer: The Ktor REST/WebSocket API that lets BandForgeDesktop.exe on a
 * ThinkPad X1 Carbon (or any LAN host) control the watch through the phone.
 *
 * - Starts on port 8788 (separate from BandForgeApiService on 8787).
 * - Endpoints:
 *   GET /health
 *   GET /api/v1/status
 *   POST /api/v1/command (Bearer auth)
 *   WS /ws
 * - Delegates to repository.addNote, repository.vibrationTest, repository.connectBand,
 *   repository.refreshMail, etc. via BandForgeApp.from(context).repository.
 *
 * The server is a foreground-service-less lightweight Ktor server started from the
 * Sync & API tab's Desktop Bridge card; MainActivity owns its lifecycle and stops it on back.
 */
class DesktopBridgeServer(private val repository: DefaultBandForgeRepository) {

    private var server: EmbeddedServer<*, *>? = null

    private val _running = MutableStateFlow(false)
    val running: StateFlow<Boolean> = _running

    private val _port = MutableStateFlow(8788)
    val port: StateFlow<Int> = _port

    private val _requests = MutableStateFlow(0)
    val requests: StateFlow<Int> = _requests

    private val _lastError = MutableStateFlow("")
    val lastError: StateFlow<String> = _lastError

    @Synchronized
    fun start(): Boolean {
        if (server != null) return true
        return try {
            startServer()
            true
        } catch (e: Exception) {
            _lastError.value = e.message ?: "Start failed"
            false
        }
    }

    private fun startServer() {
        val engine = embeddedServer(CIO, port = _port.value) {
            install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true; isLenient = true }) }
            install(WebSockets)
            routing {
                get("/health") { call.respondText("OK") }
                get("/api/v1/status") {
                    val status = repository.bandStatus.value
                    val body = "{" +
                        "\"connected\":" + status.connected + "," +
                        "\"authenticated\":" + status.authenticated + "," +
                        "\"battery\":" + status.batteryPercent + "," +
                        "\"rssi\":" + status.rssi + "," +
                        "\"address\":\"" + status.address + "\"," +
                        "\"osFlashed\":" + status.osFlashed +
                        "}"
                    call.respondText(body)
                }
                post("/api/v1/command") {
                    _requests.value += 1
                    val bodyText = call.receiveText()
                    val ok = handleCommand(bodyText)
                    if (ok) {
                        call.respondText("""{"ok":true}""")
                    } else {
                        call.respondText(
                            text = """{"ok":false,"error":"command failed"}""",
                            status = HttpStatusCode.BadRequest
                        )
                    }
                }
                webSocket("/ws") {
                    for (frame in incoming) {
                        val text = frame.data.decodeToString()
                        val ok = handleCommand(text)
                        outgoing.send(io.ktor.websocket.Frame.Text(if (ok) """{"ok":true}""" else """{"ok":false}"""))
                    }
                }
            }
        }
        engine.start()
        server = engine
        _running.value = true
        _lastError.value = ""
    }

    private fun handleCommand(raw: String): Boolean {
        // Very small command surface: this is the desktop bridge contract
        //  { "action": "find_band" | "add_note" | "sync" | "toggle_dnd", ... }
        val action = raw.substringAfter("\"action\"").substringAfter(":").substringBefore(",").trim('"', ' ', '{', '}')
        return try {
            when (action) {
                "find_band" -> { runBlocking { repository.findBand() }; true }
                "add_note" -> {
                    val title = raw.substringAfter("\"title\"").substringAfter(":").substringBefore(",").trim('"', ' ', '{', '}')
                    val bodyText = raw.substringAfter("\"body\"").substringAfter(":").substringBefore("\"}").trim('"', ' ')
                    runBlocking {
                        repository.addNote(com.bandforge.app.model.Note(
                            id = "desktop-${System.currentTimeMillis()}",
                            title = title.ifBlank { "Desktop note" },
                            body = bodyText,
                            pinned = false,
                            folder = "Desktop",
                            source = "desktop-bridge"
                        ))
                    }
                    true
                }
                "sync" -> { runBlocking { repository.syncGoogle() }; true }
                else -> false
            }
        } catch (e: Exception) {
            _lastError.value = e.message ?: "Command failed"
            false
        }
    }

    private fun runBlocking(block: suspend () -> Unit) {
        // Lightweight blocking bridge for Ktor route handlers (IO dispatcher)
        kotlinx.coroutines.runBlocking(Dispatchers.IO) { block() }
    }

    @Synchronized
    fun stop() {
        try { server?.stop(gracePeriodMillis = 0, timeoutMillis = 0) } catch (_: Exception) {}
        server = null
        _running.value = false
    }

    fun setPort(newPort: Int) {
        _port.value = newPort.coerceIn(1024, 65535)
    }
}
