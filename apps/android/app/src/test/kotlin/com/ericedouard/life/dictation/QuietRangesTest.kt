package com.ericedouard.life.dictation

import com.ericedouard.life.FakePreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class QuietRangesTest {
    private val prefs = FakePreferences()
    private val ranges = QuietRanges(prefs)
    /** 2026-12-23T10:00:00Z. */
    private val at = 1_798_020_000_000L

    @Test fun `it is kept as long as it may last, then cut to what was recorded`() {
        val id = ranges.open(at)
        assertTrue(ranges.isDictating)
        assertTrue("not sent while the microphone is on", ranges.waiting("his").isEmpty())
        ranges.close(id, at, after = 5_000)
        assertFalse(ranges.isDictating)
        val range = ranges.waiting("his").single()
        assertEquals(id, range.id)
        assertEquals("2026-12-23T09:59:58Z" to "2026-12-23T10:00:07Z", range.startedAt to range.endedAt)
        ranges.drop(id)
        assertTrue(QuietRanges(prefs).waiting("his").isEmpty())
        assertFalse(QuietRanges(prefs).isHeld("his"))
    }

    @Test fun `a crash leaves out the longest it can have been`() {
        ranges.open(at)
        val again = QuietRanges(prefs)
        assertFalse(again.isDictating)
        assertEquals("2026-12-23T10:10:02Z", again.waiting("his").single().endedAt)
    }

    @Test fun `whatever computer is paired is told, a new one again`() {
        val id = ranges.open(at)
        assertTrue("the microphone is on", ranges.isHeld("his"))
        ranges.close(id, at, 1_000)
        assertTrue("not told yet", ranges.isHeld("his"))
        ranges.told(id, "his")
        assertFalse(ranges.isHeld("his"))
        val again = QuietRanges(prefs)
        assertTrue("over a restart too", again.waiting("his").isEmpty())
        assertEquals("the pendant may still hold its copy", id, again.waiting("another").single().id)
        assertTrue(again.isHeld("another"))
    }

    @Test fun `one told goes after a month, one nobody was told of never does`() {
        val told = ranges.open(at)
        ranges.close(told, at, 1_000)
        ranges.told(told, "his")
        val untold = ranges.open(at + 60_000)
        ranges.close(untold, at + 60_000, 1_000)
        val late = ranges.open(at + 40 * 86_400_000L)
        ranges.close(late, at + 40 * 86_400_000L, 1_000)
        assertEquals(listOf(untold, late), QuietRanges(prefs).waiting("another").map { it.id })
    }

    @Test fun `one that can't be kept opens no microphone`() {
        prefs.isFull = true
        assertThrows(IllegalStateException::class.java) { ranges.open(at) }
        assertFalse(ranges.isDictating)
    }

    @Test fun `it never ends before it starts, nor after the longest`() {
        ranges.close(ranges.open(at), at, after = -4)
        ranges.close(ranges.open(at), at, after = 9_000_000)
        assertEquals(listOf("2026-12-23T10:00:02Z", "2026-12-23T10:10:02Z"), ranges.waiting("his").map { it.endedAt })
    }
}
