package com.bandforge.app.ble

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * MiWear notification payloads, wire-compatible with Gadgetbridge's
 * `xiaomi.proto` / `XiaomiNotificationService`.
 *
 * Framing:
 * ```
 * Command { 1: type=7, 2: subtype, 9: Notification }
 * Notification {
 *     3: notification2 { 1: notification3 { ... } }
 *     4: dismiss { 1: repeated notificationId { 1: id, 2: package, 4: key } }
 *    12: notificationReply { 1: unknown1, 2: message, 3: unknown3, 4: number }
 *    13: notificationReplyStatus
 * }
 * Notification3 {
 *     1: package, 2: appName, 3: title, 4: unknown4 (always ""),
 *     5: body, 6: timestamp "yyyyMMdd'T'HHmmss", 7: id, 8: isCall,
 *    11: repliesAllowed, 12: key, 13: openOnPhone
 * }
 * ```
 *
 * A ringing call is the same send command with [CALL_PACKAGE], id 0 and
 * `isCall = true`; [stopCallCommand] clears it with the dismiss subtype.
 */
object MiWearNotification {

    /** Command.type for every notification operation. */
    const val TYPE: Int = 7

    /** Command payload field that carries the Notification message. */
    const val PAYLOAD_FIELD: Int = 9

    const val SUBTYPE_SEND: Int = 0
    const val SUBTYPE_DISMISS: Int = 1
    const val SUBTYPE_CALL_REJECT: Int = 2
    const val SUBTYPE_CALL_IGNORE: Int = 5
    const val SUBTYPE_OPEN_ON_PHONE: Int = 8

    /**
     * Watch -> phone quick-reply action for a ringing call: reject it and send an
     * SMS. The reply is `Notification.notificationReply { message, number }`;
     * Gadgetbridge calls this CMD_CALL_REPLY_SEND.
     */
    const val SUBTYPE_CALL_REPLY: Int = 13

    /** Phone -> watch ack for [SUBTYPE_CALL_REPLY], status 0 success / 1 failure. */
    const val SUBTYPE_CALL_REPLY_STATUS: Int = 14

    /** Package/app name the firmware expects for a ringing phone call. */
    const val CALL_PACKAGE: String = "phone"
    const val CALL_ID: Int = 0

    /** One notification as the band receives it. */
    data class Payload(
        val packageName: String,
        val appName: String,
        val title: String,
        val body: String,
        val id: Int,
        val isCall: Boolean = false,
        val repliesAllowed: Boolean = false,
        val key: String = "",
        val openOnPhone: Boolean = false,
        val timestamp: String = timestamp()
    )

    /** Firmware timestamp format: local time, seconds precision, no epoch. */
    fun timestamp(at: Long = System.currentTimeMillis()): String =
        SimpleDateFormat("yyyyMMdd'T'HHmmss", Locale.US).format(Date(at))

    /** Full command that makes the band show [payload]. */
    fun sendCommand(payload: Payload): ByteArray {
        val notification3 = MiWearProto.Writer()
            .stringField(1, payload.packageName)
            .stringField(2, payload.appName)
        if (payload.title.isNotEmpty()) notification3.stringField(3, payload.title)
        // unknown4 is serialized explicitly as an empty string, exactly like Gadgetbridge.
        notification3.stringField(4, "")
        if (payload.body.isNotEmpty()) notification3.stringField(5, payload.body)
        notification3.stringField(6, payload.timestamp)
        notification3.uint32Field(7, payload.id)
        if (payload.isCall) {
            notification3.boolField(8, true)
            notification3.boolField(11, payload.repliesAllowed)
        }
        if (payload.key.isNotEmpty()) {
            notification3.stringField(12, payload.key)
            notification3.boolField(13, payload.openOnPhone)
        }
        val notification2 = MiWearProto.Writer()
            .embeddedField(1, notification3.toByteArray())
            .toByteArray()
        val notification = MiWearProto.Writer()
            .embeddedField(3, notification2)
            .toByteArray()
        return MiWearProto.command(TYPE, SUBTYPE_SEND, PAYLOAD_FIELD, notification)
    }

    /** Clears one notification from the band shade. */
    fun dismissCommand(id: Int, packageName: String, key: String = ""): ByteArray {
        val notificationId = MiWearProto.Writer().uint32Field(1, id)
        if (packageName.isNotEmpty()) notificationId.stringField(2, packageName)
        if (key.isNotEmpty()) notificationId.stringField(4, key)
        val dismiss = MiWearProto.Writer()
            .embeddedField(1, notificationId.toByteArray())
            .toByteArray()
        val notification = MiWearProto.Writer()
            .embeddedField(4, dismiss)
            .toByteArray()
        return MiWearProto.command(TYPE, SUBTYPE_DISMISS, PAYLOAD_FIELD, notification)
    }

    /**
     * Makes the band ring with the incoming-call UI. [repliesAllowed] tells the
     * firmware to offer quick SMS replies; only enable it when the phone holds
     * SMS permission and the user opted in.
     */
    fun callCommand(callerName: String, number: String, repliesAllowed: Boolean = false): ByteArray =
        sendCommand(
            Payload(
                packageName = CALL_PACKAGE,
                appName = CALL_PACKAGE,
                title = callerName.ifBlank { "?" },
                body = number.ifBlank { "?" },
                id = CALL_ID,
                isCall = true,
                repliesAllowed = repliesAllowed
            )
        )

    /** Stops the ringing call UI (dismiss with the call identity). */
    fun stopCallCommand(): ByteArray = dismissCommand(CALL_ID, CALL_PACKAGE)

    /**
     * Acknowledges a band-side call SMS reply (subtype 13) with
     * `Notification.notificationReplyStatus`: 0 success, 1 failure.
     */
    fun replyStatusCommand(success: Boolean): ByteArray {
        val notification = MiWearProto.Writer()
            .uint32Field(13, if (success) 0 else 1)
            .toByteArray()
        return MiWearProto.command(TYPE, SUBTYPE_CALL_REPLY_STATUS, PAYLOAD_FIELD, notification)
    }

    /** Watch -> phone call SMS reply payload: the sender's number and the text. */
    data class CallReply(val number: String, val message: String)

    /**
     * Parses the `Notification` fields of a subtype-13 command
     * (`Notification.notificationReply { 2: message, 4: number }`).
     * Returns null when either half is blank so the caller can ack a failure.
     */
    fun parseCallReply(notification: List<MiWearProto.Field>?): CallReply? {
        val reply = notification?.let { MiWearProto.embedded(it, 12) } ?: return null
        val message = MiWearProto.text(reply, 2)?.trim().orEmpty()
        val number = MiWearProto.text(reply, 4)?.trim().orEmpty()
        if (message.isEmpty() || number.isEmpty()) return null
        return CallReply(number, message)
    }
}
