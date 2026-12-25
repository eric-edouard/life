package com.ericedouard.life.onboarding

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DayArcAndPastRangeTest {
    @Test fun dayArcEndpointsAndMidpointMatchCurve() {
        val start = DayArc.point(0.0, DayArc.BOX_WIDTH, DayArc.BOX_HEIGHT)
        val end = DayArc.point(1.0, DayArc.BOX_WIDTH, DayArc.BOX_HEIGHT)
        val mid = DayArc.point(0.5, DayArc.BOX_WIDTH, DayArc.BOX_HEIGHT)
        assertEquals(8f, start.x, 0.01f)
        assertEquals(72f, start.y, 0.01f)
        assertEquals(345f, end.x, 0.01f)
        assertEquals(72f, end.y, 0.01f)
        assertEquals(DayArc.BOX_WIDTH / 2f, mid.x, 0.01f)
        assertTrue("Arc peak rises above endpoints", mid.y < start.y)
    }

    @Test fun dayArcClampsAndFindsNearestIndex() {
        assertEquals(DayArc.point(0.0, 200f, 80f), DayArc.point(-0.5, 200f, 80f))
        assertEquals(DayArc.point(1.0, 200f, 80f), DayArc.point(1.8, 200f, 80f))
        assertEquals(0.0, DayArc.part(0, 0), 0.0001)
        assertEquals(0.5, DayArc.part(1, 3), 0.0001)
        assertEquals(0, DayArc.index(0f, DayArc.BOX_WIDTH, 4))
        assertEquals(3, DayArc.index(DayArc.BOX_WIDTH, DayArc.BOX_WIDTH, 4))
        assertEquals(2, DayArc.index(DayArc.point(DayArc.part(2, 5), 300f, DayArc.BOX_HEIGHT).x, 300f, 5))
    }

    @Test fun pastRangeWeeksHandlesDatesAndInvalidStrings() {
        val now = Instant.parse("2026-12-25T00:00:00Z")
        assertEquals(0, PastRange.weeks("not-a-date", now))
        assertEquals(1, PastRange.weeks("2026-12-25", now))
        assertEquals(1, PastRange.weeks("2026-12-24", now))
        assertEquals(2, PastRange.weeks("2026-12-11", now))
    }

    @Test fun pastRangeShortensAndFormatsWords() {
        assertEquals("1 year", PastRange.short("The last year"))
        assertEquals("3 months", PastRange.short("The last 3 months"))
        assertEquals("Less than an hour of reading.", PastRange.words(0.5, null))
        assertEquals("About 1 hour of reading.", PastRange.words(1.2, 0.0))
        assertEquals("About 5 hours of reading, less than $1.", PastRange.words(5.0, 0.4))
        assertEquals("About 3 days of reading, about $4.", PastRange.words(72.0, 3.1))
    }
}
