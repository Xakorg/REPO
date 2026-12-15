package com.bandforge.app.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Golden-byte tests for the MiWear notification payloads.
 *
 * The expected bytes come from Gadgetbridge's xiaomi.proto layout
 * (Command{1:type, 2:subtype, 9:Notification}) and pin the exact wire
 * framing so a refactor cannot silently change what the band receives.
 */
class MiWearNotificationTest {

    private fun ByteArray.hex(): String = joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }

    @Test
    fun sendCommandMatchesTheDocumentedNotificationLayout() {
        val payload = MiWearNotification.Payload(
            packageName = "com.bandforge.app",
            appName = "BandForge",
            title = "Test",
            body = "Hello",
            id = 1,
            timestamp = "20261215T143022"
        )

        val expected = (
            "08 07 " + // Command.type = 7 (notification)
                "10 00 " + // Command.subtype = 0 (send)
                "4A 44 " + // Command.field 9, Notification, 68 bytes
                "1A 42 " + // Notification.notification2 (field 3), 66 bytes
                "0A 40 " + // Notification2.notification3 (field 1), 64 bytes
                "0A 11 63 6F 6D 2E 62 61 6E 64 66 6F 72 67 65 2E 61 70 70 " + // 1 package
                "12 09 42 61 6E 64 46 6F 72 67 65 " + // 2 appName "BandForge"
                "1A 04 54 65 73 74 " + // 3 title "Test"
                "22 00 " + // 4 unknown4 ""
                "2A 05 48 65 6C 6C 6F " + // 5 body "Hello"
                "32 0F 32 30 32 36 31 32 31 35 54 31 34 33 30 32 32 " + // 6 timestamp
                "38 01" // 7 id = 1
            )

        assertEquals(expected, MiWearNotification.sendCommand(payload).hex())
    }

    @Test
    fun incomingCallSetsTheCallFlagAndRepliesField() {
        val bytes = MiWearNotification.callCommand("Alex", "+15550100")

        val hex = bytes.hex()
        assertTrue("call packet keeps type 7", hex.startsWith("08 07 10 00 4A"))
        assertTrue("isCall flag (field 8 = 1) must be present", hex.contains("40 01"))
        assertTrue("repliesAllowed (field 11) must follow the call flag", hex.contains("58 00"))
        assertTrue("call identity uses the phone package", hex.contains("70 68 6F 6E 65"))
    }

    @Test
    fun dismissCommandTargetsTheNotificationIdAndPackage() {
        val bytes = MiWearNotification.dismissCommand(42, "com.bandforge.app")
        val hex = bytes.hex()

        assertTrue("dismiss uses subtype 1", hex.startsWith("08 07 10 01 4A"))
        assertTrue("Notification.dismiss is field 4", hex.contains("22"))
        assertTrue("NotificationId.id = 42 (0x2A)", hex.contains("08 2A"))
        assertTrue(
            "package string is embedded",
            hex.contains("12 11 63 6F 6D 2E 62 61 6E 64 66 6F 72 67 65 2E 61 70 70")
        )
    }

    @Test
    fun stopCallDismissesThePhoneIdentity() {
        val hex = MiWearNotification.stopCallCommand().hex()
        assertTrue(hex.startsWith("08 07 10 01 4A"))
        assertTrue("id 0 for calls", hex.contains("08 00"))
        assertTrue("phone package", hex.contains("12 05 70 68 6F 6E 65"))
    }

    @Test
    fun timestampUsesTheFirmwareFormat() {
        val stamp = MiWearNotification.timestamp()
        assertEquals(15, stamp.length)
        assertTrue("yyyyMMdd'T'HHmmss", Regex("\\d{8}T\\d{6}").matches(stamp))
    }
}
