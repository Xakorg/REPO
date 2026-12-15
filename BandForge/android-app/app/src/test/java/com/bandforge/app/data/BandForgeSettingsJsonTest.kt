package com.bandforge.app.data

import com.bandforge.app.model.BandForgeSettings
import com.bandforge.app.model.NotificationMode
import com.bandforge.app.model.NotificationRule
import com.bandforge.app.model.WatchApps
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Settings persistence covers the notification relay and the Watch Apps control
 * plane, because a lost rule silently changes what reaches the band.
 */
class BandForgeSettingsJsonTest {

    @Test
    fun defaultsRelayEveryAppAndRingCalls() {
        val settings = BandForgeSettings()
        assertTrue("relay starts on", settings.notificationsEnabled)
        assertTrue("every app is allowed by default", settings.allAppsByDefault)
        assertTrue("calls ring on the band", settings.callsToBand)
        assertTrue("no app starts disabled", settings.disabledWatchApps.isEmpty())
        assertFalse("nothing queued for upload", settings.watchAppsNeedUpload)
    }

    @Test
    fun settingsRoundTripKeepsNotificationRulesAndDisabledApps() {
        val original = BandForgeSettings(
            notificationsEnabled = true,
            callsToBand = false,
            notificationRules = listOf(
                NotificationRule("com.discord", NotificationMode.SILENT),
                NotificationRule("com.android.dialer", NotificationMode.BLOCK)
            ),
            disabledWatchApps = listOf(WatchApps.MUSIC, WatchApps.REMOTE),
            watchAppsNeedUpload = true
        )

        val restored = BandForgeJson.settingsFromJson(BandForgeJson.settingsToJson(original))

        assertEquals(2, restored.notificationRules.size)
        assertEquals(NotificationMode.SILENT, restored.notificationRules[0].mode)
        assertEquals("com.discord", restored.notificationRules[0].packageName)
        assertEquals(NotificationMode.BLOCK, restored.notificationRules[1].mode)
        assertEquals(listOf(WatchApps.MUSIC, WatchApps.REMOTE), restored.disabledWatchApps)
        assertTrue("queued upload survives a restart", restored.watchAppsNeedUpload)
        assertFalse(restored.callsToBand)
    }

    @Test
    fun corruptedDocumentFallsBackToDefaults() {
        val restored = BandForgeJson.settingsFromJson("{not json at all")
        assertTrue(restored.notificationsEnabled)
        assertTrue(restored.allAppsByDefault)
        assertTrue(restored.disabledWatchApps.isEmpty())
    }

    @Test
    fun watchAppEnabledHonoursTheDisabledList() {
        val settings = BandForgeSettings(disabledWatchApps = listOf(WatchApps.CHAT))
        assertFalse(WatchApps.isEnabled(settings, WatchApps.CHAT))
        assertTrue(WatchApps.isEnabled(settings, WatchApps.MAIL))
        assertTrue(WatchApps.isEnabled(settings, WatchApps.NOTIFICATIONS))
    }
}
