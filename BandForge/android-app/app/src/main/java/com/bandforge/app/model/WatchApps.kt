package com.bandforge.app.model

/**
 * BFOS app catalog as the phone sees it.
 *
 * The watch ships nine launcher applets inside the signed OS; the phone decides
 * which of them receive data and which of them may drive phone-side actions.
 * [relay] marks applets that need the phone nearby, the rest work offline.
 */
object WatchApps {

    const val MAIL: String = "mail"
    const val CHAT: String = "chat"
    const val TASKS: String = "tasks"
    const val NOTES: String = "notes"
    const val CALENDAR: String = "calendar"
    const val MUSIC: String = "music"
    const val REMOTE: String = "remote"
    const val ARCADE: String = "arcade"
    const val SYNC: String = "sync"
    const val NOTIFICATIONS: String = "notifications"

    /** One launcher applet plus what switching it off actually changes. */
    data class Info(
        val id: String,
        val name: String,
        val description: String,
        val relay: Boolean,
        val canToggle: Boolean
    )

    val ALL: List<Info> = listOf(
        Info(MAIL, "Mail", "Gmail inbox packed for offline reading", relay = false, canToggle = true),
        Info(TASKS, "Tasks", "Offline to-do list with filters", relay = false, canToggle = true),
        Info(NOTES, "Notes", "Pinned notes and folders, fully offline", relay = false, canToggle = true),
        Info(CALENDAR, "Calendar", "Week and month events packed from Google", relay = false, canToggle = true),
        Info(ARCADE, "Arcade", "Four games bundled in the OS", relay = false, canToggle = false),
        Info(SYNC, "Sync", "Base32 outbox transfer utility", relay = false, canToggle = false),
        Info(CHAT, "Chat", "Google Chat and Discord feeds with replies", relay = true, canToggle = true),
        Info(MUSIC, "Music", "Phone library, playback and volume control", relay = true, canToggle = true),
        Info(REMOTE, "Remote", "TV and PC commands over the phone", relay = true, canToggle = true)
    )

    /** True when the phone should feed this applet and act on its requests. */
    fun isEnabled(settings: BandForgeSettings, id: String): Boolean =
        id !in settings.disabledWatchApps
}
