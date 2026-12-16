package com.bandforge.app.ble

/**
 * Events emitted by [BleConnectionManager] after the Xiaomi 0xFE95 link is live.
 * Nothing in this package talks to the UI; the repository translates events into flows.
 */
sealed interface BandEvent {
    data class Authenticated(val macAddress: String, val atMs: Long) : BandEvent
    data class Disconnected(val macAddress: String, val reason: String) : BandEvent
    data class GestureDetected(val gesture: String, val atMs: Long) : BandEvent
    data class NotificationDismissed(
        val packageName: String,
        val key: String,
        val id: Int,
        val atMs: Long
    ) : BandEvent

    /** Band-side call UI action: the user rejected or ignored a ringing call. */
    data class CallAction(val action: String) : BandEvent {
        companion object {
            const val REJECT = "reject"
            const val IGNORE = "ignore"
        }
    }

    /** Band-side "open on phone" tap for a mirrored notification. */
    data class OpenOnPhone(val packageName: String, val id: Int) : BandEvent

    /**
     * Watch asked the phone to reject a ringing call with an SMS. The phone sends
     * the message, attempts to end the call, then answers with
     * [MiWearNotification.replyStatusCommand]: success once the SMS was handed to
     * telephony, failure when the message/number is missing or SMS is not allowed.
     */
    data class CallSmsReply(
        val number: String,
        val message: String,
        val atMs: Long
    ) : BandEvent

    data class OutboxCode(val code: String, val atMs: Long) : BandEvent
    data class HeartRateSample(val bpm: Int, val atMs: Long) : BandEvent
    data class StepSample(val steps: Int, val atMs: Long) : BandEvent
    data class Battery(val percent: Int, val atMs: Long) : BandEvent
    data class Rssi(val dbm: Int, val atMs: Long) : BandEvent
    data class TransferAck(val sequence: Int, val status: Int) : BandEvent
    data class Log(val message: String) : BandEvent
}
