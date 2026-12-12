package com.bandforge.app.compiler;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import com.bandforge.app.model.BinSpec;
import com.bandforge.app.model.WatchTokens;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

import org.junit.Test;

/**
 * Pure-JVM tests for the slot patcher. Written in Java because BandForge's static repository
 * audit requires every Kotlin file to live under app/src/main (package == directory); the
 * function under test itself is Kotlin and uses no Android API.
 */
public final class BinSlotPatcherTest {

    private static final String[] TOKENS = {
        "BANDFORGE_GMAIL_JSON",
        "BANDFORGE_CHAT_JSON",
        "BANDFORGE_TASKS_JSON",
        "BANDFORGE_NOTES_JSON",
        "BANDFORGE_CAL_JSON",
        "BANDFORGE_MUSIC_JSON",
        "BANDFORGE_DRAFT_JSON"
    };

    @Test
    public void patchesOnlyTheSlotPayloads() {
        byte[] base = syntheticContainer();
        Map<String, String> payloads = new LinkedHashMap<>();
        payloads.put(WatchTokens.GMAIL, "[[\"m1\",\"Ada\",\"Hello\",\"snippet\",\"line1\\nline2\"]]");
        payloads.put(WatchTokens.TASKS, "[[\"t1\",\"Tasks\",\"Ship it\",\"\",\"0\"]]");

        BinSlotPatcher.PatchResult result = BinSlotPatcher.INSTANCE.patch(base, payloads);
        byte[] patched = result.getBytes();

        assertEquals(BinSpec.SIZE, patched.length);
        assertEquals(0x1234A55A, readUint32Le(patched, 0));
        assertArrayEquals(
            new byte[] {0x44, 0x1E, 0x00},
            new byte[] {
                patched[BinSpec.TRAILER_OFFSET],
                patched[BinSpec.TRAILER_OFFSET + 1],
                patched[BinSpec.TRAILER_OFFSET + 2]
            }
        );

        for (int i = 0; i < base.length; i++) {
            boolean insideSlot = i >= BinSpec.JS_OFFSET && i < BinSpec.JS_END;
            if (!insideSlot) {
                assertEquals("byte " + i + " outside the slot changed", base[i], patched[i]);
            }
        }

        String slot = new String(
            patched, BinSpec.JS_OFFSET, BinSpec.JS_SLOT, StandardCharsets.ISO_8859_1
        );
        assertTrue(slot.contains("/*BANDFORGE_GMAIL_JSON*/[[\"m1\",\"Ada\""));
        assertTrue(slot.contains("/*BANDFORGE_TASKS_JSON*/[[\"t1\",\"Tasks\""));
        assertTrue(slot.contains("/*BANDFORGE_NOTES_JSON*/[]"));
        assertTrue(result.getUsedJsBytes() <= BinSpec.JS_SLOT);
        assertEquals(7, result.getPayloads().size());
    }

    @Test
    public void emptyPayloadsAreValidArrays() {
        BinSlotPatcher.PatchResult result =
            BinSlotPatcher.INSTANCE.patch(syntheticContainer(), BinSlotPatcher.INSTANCE.emptyPayloads());
        String slot = new String(
            result.getBytes(), BinSpec.JS_OFFSET, BinSpec.JS_SLOT, StandardCharsets.ISO_8859_1
        );
        for (String token : TOKENS) {
            assertTrue(slot.contains("/*" + token + "*/[]"));
        }
    }

    @Test
    public void rejectsPayloadThatOverflowsTheSlot() {
        StringBuilder huge = new StringBuilder("[");
        for (int i = 0; i < 12000; i++) {
            if (i > 0) huge.append(',');
            huge.append("\"x\"");
        }
        huge.append(']');
        Map<String, String> payloads = new LinkedHashMap<>();
        payloads.put(WatchTokens.GMAIL, huge.toString());

        assertThrows(
            SlotCapacityException.class,
            () -> BinSlotPatcher.INSTANCE.patch(syntheticContainer(), payloads)
        );
    }

    @Test
    public void rejectsNonAsciiPayload() {
        Map<String, String> payloads = new LinkedHashMap<>();
        payloads.put(WatchTokens.NOTES, "[[\"n1\",-1,\"N\",\"Caf\u00e9\",\"\"]]");
        assertThrows(
            IllegalArgumentException.class,
            () -> BinSlotPatcher.INSTANCE.patch(syntheticContainer(), payloads)
        );
    }

    @Test
    public void patchPreservesThePackedLoader() {
        byte[] base = syntheticContainer();
        Map<String, String> payloads = new LinkedHashMap<>();
        payloads.put(WatchTokens.CHAT, "[[[\"g1\",\"A\",\"B\",\"C\"]],[]]");
        byte[] patched = BinSlotPatcher.INSTANCE.patch(base, payloads).getBytes();

        String before = new String(base, BinSpec.JS_OFFSET, BinSpec.JS_SLOT, StandardCharsets.ISO_8859_1).trim();
        String after = new String(patched, BinSpec.JS_OFFSET, BinSpec.JS_SLOT, StandardCharsets.ISO_8859_1).trim();
        int loader = before.indexOf("eval(L(\"");
        assertTrue(loader > 0);
        assertEquals(before.substring(loader), after.substring(after.indexOf("eval(L(\"")));
    }

    @Test
    public void rejectsWrongMagic() {
        byte[] base = syntheticContainer();
        base[0] = 0x00;
        assertThrows(
            IllegalArgumentException.class,
            () -> BinSlotPatcher.INSTANCE.patch(base, BinSlotPatcher.INSTANCE.emptyPayloads())
        );
    }

    @Test
    public void rejectsWrongTrailer() {
        byte[] base = syntheticContainer();
        base[BinSpec.TRAILER_OFFSET] = 0x00;
        assertThrows(
            IllegalArgumentException.class,
            () -> BinSlotPatcher.INSTANCE.patch(base, BinSlotPatcher.INSTANCE.emptyPayloads())
        );
    }

    private static byte[] syntheticContainer() {
        byte[] bin = new byte[BinSpec.SIZE];
        java.util.Arrays.fill(bin, (byte) 0x20);
        bin[0] = 0x5A;
        bin[1] = (byte) 0xA5;
        bin[2] = 0x34;
        bin[3] = 0x12;
        bin[BinSpec.TRAILER_OFFSET] = 0x44;
        bin[BinSpec.TRAILER_OFFSET + 1] = 0x1E;
        bin[BinSpec.TRAILER_OFFSET + 2] = 0x00;
        StringBuilder js = new StringBuilder("var GA=");
        for (int i = 0; i < TOKENS.length; i++) {
            if (i > 0) js.append(',');
            js.append("/*").append(TOKENS[i]).append("*/[]");
        }
        js.append(';');
        /* the real slot keeps the packed Base85 loader after the data line */
        js.append("function L(s){return s}eval(L(\"QUJD\"));");
        byte[] encoded = js.toString().getBytes(StandardCharsets.ISO_8859_1);
        System.arraycopy(encoded, 0, bin, BinSpec.JS_OFFSET, encoded.length);
        return bin;
    }

    private static long readUint32Le(byte[] bytes, int offset) {
        return (bytes[offset] & 0xFFL)
            | ((bytes[offset + 1] & 0xFFL) << 8)
            | ((bytes[offset + 2] & 0xFFL) << 16)
            | ((bytes[offset + 3] & 0xFFL) << 24);
    }
}
