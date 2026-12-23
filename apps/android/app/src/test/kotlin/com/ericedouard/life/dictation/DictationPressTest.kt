package com.ericedouard.life.dictation

import com.ericedouard.life.dictation.DictationPress.Act
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `DictationPressTests`. */
class DictationPressTest {
    private val press = DictationPress(canSend = true)

    @Test fun `a tap starts a run and keeps it going, and the next tap stops it`() {
        assertEquals(Act.Start, press.press(0, isRunning = false))
        assertNull(press.release(100))
        assertNull(press.press(2000, isRunning = true))
        assertEquals(Act.Stop, press.release(2100))
    }

    @Test fun `a hold talks while held and letting go stops`() {
        assertEquals(Act.Start, press.press(0, isRunning = false))
        press.held(since = 0)
        assertTrue(press.isHolding)
        assertEquals(Act.Stop, press.release(1500))
        assertFalse(press.isDown || press.isHolding)
    }

    @Test fun `a late timer from an earlier touch never makes a hold`() {
        press.press(0, isRunning = false)
        press.release(100)
        press.press(200, isRunning = true)
        press.held(since = 0)
        assertFalse(press.isHolding)
    }

    @Test fun `a hold slid up past the mark sends, and back under it does not`() {
        press.press(0, isRunning = false)
        press.held(since = 0)
        press.move(50f)
        assertFalse(press.isArmed)
        press.move(60f)
        assertTrue(press.isArmed)
        press.move(50f)
        assertTrue("no chatter: it disarms under 44 only", press.isArmed)
        press.move(30f)
        assertFalse(press.isArmed)
        assertEquals(Act.Stop, press.release(1000))

        press.press(2000, isRunning = false)
        press.held(since = 2000)
        press.move(80f)
        assertEquals(Act.Send, press.release(3000))
    }

    @Test fun `only a hold with a Send arms`() {
        press.press(0, isRunning = true)
        press.move(90f)
        assertFalse("a flick is a tap, never a send", press.isArmed)

        val noSend = DictationPress(canSend = false)
        noSend.press(0, isRunning = false)
        noSend.held(since = 0)
        noSend.move(90f)
        assertFalse(noSend.isArmed)
        assertEquals(Act.Stop, noSend.release(1000))
    }

    @Test fun `the microphone follows the thumb, then resists`() {
        press.press(0, isRunning = false)
        press.move(40f)
        assertEquals(40f, press.lift)
        press.move(86f)
        assertEquals(66f, press.lift)
        press.move(-20f)
        assertEquals(0f, press.lift)
    }

    @Test fun `a touch the system takes drops the run it started and never stops another`() {
        press.press(0, isRunning = false)
        assertEquals(Act.Cancel, press.takenAway())
        press.press(1000, isRunning = true)
        assertEquals(Act.Stop, press.takenAway())
        press.press(2000, isRunning = false)
        press.held(since = 2000)
        assertEquals("what he said while holding lands", Act.Stop, press.takenAway())
        assertNull(press.takenAway())
        assertNull(press.release(3000))
    }
}
