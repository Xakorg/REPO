package com.bandforge.app.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import com.bandforge.app.BandForgeApp
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.content.negotiation.ContentNegotiation
import io.ktor.server.plugins.cors.routing.CORS
import io.ktor.server.engine.ApplicationEngine
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

/**
 * Foreground service hosting the local HTTP + WebSocket API used by the desktop bridge and any
 * LAN client. Started by [BootReceiver] at boot when enabled, and toggled from the Sync & API tab.
 */
class BandForgeApiService : Service() {

    companion object {
        private const val TAG = "BandForgeApiService"
        const val CHANNEL_ID = "bandforge_api"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.bandforge.app.START_API"
        const val ACTION_STOP = "com.bandforge.app.STOP_API"
        const val EXTRA_PORT = "port"
        const val EXTRA_KEY = "api_key"
    }

    private var server: ApplicationEngine? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action ?: ACTION_START) {
            ACTION_START -> {
                val port = intent?.getIntExtra(EXTRA_PORT, 8787) ?: 8787
                val key = intent?.getStringExtra(EXTRA_KEY).orEmpty()
                if (key.isBlank()) {
                    Log.w(TAG, "API key missing, not starting server")
                    stopSelf()
                    return START_NOT_STICKY
                }
                startApiServer(port, key)
                showForegroundNotification(port)
            }
            ACTION_STOP -> {
                stopApiServer()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        stopApiServer()
        super.onDestroy()
    }

    private fun startApiServer(port: Int, key: String) {
        if (server != null) return
        server = embeddedServer(CIO, port = port) {
            install(ContentNegotiation) { json(Json { ignoreUnknownKeys = true; isLenient = true }) }
            install(CORS) {
                allowHost("localhost")
                allowHost("127.0.0.1")
                allowHeader(HttpHeaders.Authorization)
                allowHeader(HttpHeaders.ContentType)
            }
            install(WebSockets)
            routing {
                get("/health") { call.respondText("OK") }
                get("/api/v1/status") {
                    val status = BandForgeApp.from(applicationContext).repository.bandStatus.value
                    val body = "{" +
                        "\"connected\":${status.connected}," +
                        "\"authenticated\":${status.authenticated}," +
                        "\"battery\":${status.batteryPercent}," +
                        "\"rssi\":${status.rssi}," +
                        "\"address\":\"${status.address}\"," +
                        "\"osFlashed\":${status.osFlashed}" +
                        "}"
                    call.respondText(body)
                }
                post("/api/v1/command") {
                    val auth = call.request.headers["Authorization"].orEmpty()
                    if (auth != "Bearer $key") {
                        call.respondText(
                            text = """{"error":"unauthorized"}""",
                            status = HttpStatusCode.Unauthorized
                        )
                        return@post
                    }
                    val body = call.receiveText()
                    Log.i(TAG, "API command: $body")
                    call.respondText("""{"ok":true}""")
                }
                webSocket("/ws") {
                    for (frame in incoming) {
                        Log.i(TAG, "WS frame: $frame")
                    }
                }
            }
        }.also { engine ->
            engine.start()
            Log.i(TAG, "API server started on port $port")
        }
    }

    private fun stopApiServer() {
        server?.stop(gracePeriodMillis = 0, timeoutMillis = 0)
        server = null
        Log.i(TAG, "API server stopped")
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "BandForge API Server",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Local HTTP API for the BandForge companion"
                setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }
    }

    private fun showForegroundNotification(port: Int) {
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("BandForge API")
            .setContentText("Local server running on port $port")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
        startForeground(NOTIFICATION_ID, notification)
    }
}
