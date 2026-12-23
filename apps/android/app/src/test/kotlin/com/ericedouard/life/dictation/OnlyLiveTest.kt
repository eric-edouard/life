package com.ericedouard.life.dictation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OnlyLiveTest {
    private fun LiveWatch.looks(vararg open: Int, read: Long = 0, isLifeOpen: Boolean = false) = open.map { look(read, it, isLifeOpen) }

    @Test fun `a microphone on for three looks with nothing read ends the hearing`() {
        assertEquals(listOf(false, false, true), LiveWatch(before = 0).looks(1, 1, 1))
        assertFalse("a moment is not enough", LiveWatch(before = 0).looks(1, 1, 0, 1, 1).any { it })
        assertFalse("it was on before", LiveWatch(before = 1).looks(1, 1, 1, 1).any { it })
        assertFalse("it reads the recording", LiveWatch(before = 0).looks(1, 1, 1, 1, read = 4_096).any { it })
    }

    /** He dictates a title, then at once into the next field, while the phone still warms up for the title. */
    @Test fun `two fields in a row never judge the recognizer`() {
        val watch = LiveWatch(before = 0)
        assertFalse(watch.looks(1, 1, 1, 1, isLifeOpen = true).any { it })
        assertTrue(watch.isBlind)
        assertFalse("nor once that microphone closed, while Android still lists it", watch.looks(1, 1, 1, 1).any { it })
    }

    @Test fun `two different recordings settle it, the same one tried again doesn't`() {
        val first = OnlyLive.after(null, "build", recording = 7)
        assertFalse(OnlyLive.isKnown(first, "build"))
        assertEquals(first, OnlyLive.after(first, "build", recording = 7))
        val second = OnlyLive.after(first, "build", recording = 8)
        assertTrue(OnlyLive.isKnown(second, "build"))
        assertTrue(OnlyLive.isKnown(OnlyLive.after(second, "build", recording = 9), "build"))
        assertFalse(OnlyLive.isKnown(null, "build"))
    }

    @Test fun `another build of Android starts over`() {
        assertFalse(OnlyLive.isKnown("build", "later"))
        assertFalse(OnlyLive.isKnown(OnlyLive.after("build", "later", recording = 8), "later"))
        assertFalse(OnlyLive.isKnown(OnlyLive.after("build 7", "later", recording = 8), "later"))
    }
}
