package com.bandforge.app

import android.app.Application
import android.content.Context
import com.bandforge.app.data.DefaultBandForgeRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren

/**
 * Application entry point. Owns the process-wide [CoroutineScope] and the singleton
 * [DefaultBandForgeRepository] so every hot StateFlow exists before the UI subscribes.
 */
class BandForgeApp : Application() {

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val repository: DefaultBandForgeRepository by lazy {
        DefaultBandForgeRepository(this, appScope)
    }

    override fun onCreate() {
        super.onCreate()
        // Touch the lazy so the BLE auto-install callback is registered at startup.
        repository
    }

    override fun onTerminate() {
        appScope.coroutineContext.cancelChildren()
        super.onTerminate()
    }

    companion object {
        fun from(context: Context): BandForgeApp =
            context.applicationContext as BandForgeApp
    }
}
