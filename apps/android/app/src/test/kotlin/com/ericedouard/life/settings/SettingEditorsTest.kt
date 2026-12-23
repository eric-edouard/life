package com.ericedouard.life.settings

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SettingEditorsTest {
    @Test fun theDayHePicksIsTheDayWritten() {
        assertEquals("2026-03-29", dayOfMillis(millisOfDay("2026-03-29")!!))
        assertNull(millisOfDay(null))
        assertNull(millisOfDay("soon"))
    }

    @Test fun aNumberIsSentAsOneAndOtherWordsAsTyped() {
        assertEquals(JsonPrimitive(3), partOf("3.0", isNumber = true))
        assertEquals(JsonPrimitive(1), partOf("1.", isNumber = true))
        assertEquals(JsonPrimitive("a few"), partOf("a few", isNumber = true))
        assertEquals(JsonPrimitive("3"), partOf("3", isNumber = false))
    }
}
