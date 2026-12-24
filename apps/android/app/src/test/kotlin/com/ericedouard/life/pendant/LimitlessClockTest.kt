package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `TimelineTests` on when a page was recorded. */
class LimitlessClockTest {
    private val prefs = FakePreferences()
    private val store = PendantStore(prefs)
    private val clock = LimitlessClock(store) { RECORDED_AT + 86_400_000 }
    private val base = RECORDED_AT

    private fun openedAt(index: Long, own: Long?, boot: Long, uptime: Long?, band: Long = 0) =
        clock.openedAt(band + index, LimitlessPage(limitlessPage(index, own, boot, uptime)))

    @Test fun withoutASetClockItsOwnCountsWhenItCanBeTrue() {
        assertEquals(base, openedAt(1, base, boot = 4, uptime = 5))
        assertEquals("no uptime", base, openedAt(1, base, boot = 4, uptime = null))
        assertNull("never set: it equals the uptime", openedAt(2, 893, boot = 5, uptime = 893))
        assertNull(openedAt(2, null, boot = 5, uptime = 893))
    }

    @Test fun aPageIsTimedByAnAnchorInItsOwnStartOnly() {
        store.clockAnchors = listOf(ClockAnchor(page = 3, boot = 5, uptime = 60_000, openedAt = base + 60_000))
        assertEquals("before it", base + 893, openedAt(2, 893, boot = 5, uptime = 893))
        assertEquals("a wrong clock kept over the start", base + 893, openedAt(2, base - 86_400_000, boot = 5, uptime = 893))
        assertEquals("another start keeps its own clock", base - 9, openedAt(1, base - 9, boot = 4, uptime = 99_000))
        assertNull("a start number used again", openedAt(2, 70_000, boot = 5, uptime = 70_000))
        assertNull("another life", openedAt(2, 893, boot = 5, uptime = 893, band = Band.base(1)))
    }

    /** One date that can't be would have the server refuse its batch, first in line for good. */
    @Test fun aDateThatCannotBeIsLeftOut() {
        assertNull(openedAt(1, Long.MAX_VALUE, boot = 5, uptime = null))
        assertNull("days ahead", openedAt(1, base + 3 * 86_400_000L, boot = 4, uptime = 5))
        store.clockAnchors = listOf(ClockAnchor(page = 3, boot = 5, uptime = 60_000, openedAt = base + 60_000))
        assertEquals("a corrupt uptime: its own clock", base + 70_000, openedAt(4, base + 70_000, boot = 5, uptime = Long.MAX_VALUE / 2))
        assertNull(openedAt(4, 893, boot = 5, uptime = Long.MAX_VALUE / 2))
    }

    /** It would time nothing, and end the wait for one that does. */
    @Test fun aPageWithADateThatCannotBeIsNoAnchor() {
        fun anchor(openedAt: Long) = LimitlessClock.anchor(3, LimitlessPage(limitlessPage(3, openedAt, boot = 5, uptime = 60_000)), now = base)
        assertEquals(ClockAnchor(3, 5, 60_000, base), anchor(base))
        assertNull("days ahead", anchor(base + 3 * 86_400_000L))
        assertNull("never set", anchor(60_000))
    }

    @Test fun theLatestAnchorBeforeAPageTimesIt() {
        store.clockAnchors = listOf(ClockAnchor(3, 5, 60_000, base + 60_000), ClockAnchor(9, 5, 90_000, base + 90_500))
        assertEquals(base + 70_000, openedAt(5, null, boot = 5, uptime = 70_000))
        assertEquals(base + 100_500, openedAt(12, null, boot = 5, uptime = 100_000))
        assertEquals("kept over a restart", store.clockAnchors, PendantStore(prefs).clockAnchors)
    }

    @Test fun onlyTheStartItIsInNowIsWaitedFor() {
        store.pendantBoot = 5
        store.lifeOmi = "A"
        store.recorder = "a"
        val page = LimitlessPage(limitlessPage(2, 893, boot = 5, uptime = 893))
        assertTrue(clock.isAwaited(2, page))
        assertFalse("its flash was cleared since", clock.isAwaited(Band.base(4) + 2, page))
        assertFalse("an older start will get none", clock.isAwaited(2, LimitlessPage(limitlessPage(2, 893, boot = 4, uptime = 893))))
        store.recorder = null
        assertFalse("forgotten: it never comes", clock.isAwaited(2, page))
        store.recorder = "B"
        assertFalse("another took its place", clock.isAwaited(2, page))
        store.recorder = "A"
        store.clockAnchors = listOf(ClockAnchor(3, 5, 60_000, base + 60_000))
        assertFalse(clock.isAwaited(2, page))
    }

    /** The server found the numbers used: the pages move to another band, and stay timed. */
    @Test fun whatTimesThemFollowsPagesThatMove() {
        store.clockAnchors = listOf(ClockAnchor(3, 5, 60_000, base + 60_000))
        val band = store.rebandFrom(2)
        assertEquals(base + 893, openedAt(2, 893, boot = 5, uptime = 893, band = band))
    }
}
