package com.ericedouard.life.pendant

import org.junit.Assert.assertEquals
import org.junit.Test

class OmiNameTest {
    @Test fun twoOmisNearbyReadApart() {
        assertEquals("Omi (0A:01)", omiName("Omi", "AA:BB:CC:DD:0A:01"))
        assertEquals("Omi (0A:02)", omiName(null, "AA:BB:CC:DD:0A:02"))
        assertEquals("Omi (0A:03)", omiName(" ", "AA:BB:CC:DD:0A:03"))
    }
}
