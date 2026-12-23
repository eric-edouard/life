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
        val id = ranges.open(at, "his")
        assertTrue(ranges.isDictating)
        assertTrue("not sent while the microphone is on", ranges.waiting("his").isEmpty())
        ranges.close(id, at, after = 5_000)
        assertFalse(ranges.isDictating)
        val range = ranges.waiting("his").single()
        assertEquals(id, range.id)
        assertEquals("2026-12-23T09:59:58Z" to "2026-12-23T10:00:07Z", range.startedAt to range.endedAt)
        ranges.drop(id)
        assertTrue(QuietRanges(prefs).waiting("his").isEmpty())
    }

    @Test fun `a crash leaves out the longest it can have been`() {
        ranges.open(at, "his")
        val again = QuietRanges(prefs)
        assertFalse(again.isDictating)
        assertEquals("2026-12-23T10:10:02Z", again.waiting("his").single().endedAt)
    }

    @Test fun `it goes to the computer it was made under, or the first one paired`() {
        ranges.close(ranges.open(at, "his"), at, 1_000)
        ranges.close(ranges.open(at, null), at, 1_000)
        assertEquals(2, ranges.waiting("his").size)
        assertEquals(listOf<String?>(null), ranges.waiting("another").map { it.voice })
    }

    @Test fun `one that can't be kept opens no microphone`() {
        prefs.isFull = true
        assertThrows(IllegalStateException::class.java) { ranges.open(at, "his") }
        assertFalse(ranges.isDictating)
    }

    @Test fun `it never ends before it starts, nor after the longest`() {
        ranges.close(ranges.open(at, "his"), at, after = -4)
        ranges.close(ranges.open(at, "his"), at, after = 9_000_000)
        assertEquals(listOf("2026-12-23T10:00:02Z", "2026-12-23T10:10:02Z"), ranges.waiting("his").map { it.endedAt })
    }
}
