package com.ericedouard.life.thread

import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.Handed
import com.ericedouard.life.thread.ThreadTimeline.Line
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The thread's pure rules: its order and days, its scroll (`ThreadScrollTests`), its field (`ComposerAndAskScreenTests`). */
class ThreadRulesTest {
    private fun turn(entry: Int, at: String, words: String = "w", zone: String? = null, reply: Int? = null, handed: List<Handed> = emptyList()) =
        ThreadEntry("row-$entry", Instant.parse(at), ThreadEntry.Phase.Answered, zone, words, entry = entry, replyEntry = reply, answer = if (reply == null) "a$entry" else "", handed = handed)

    @Test fun aDayIsNamedWhereHeWas() {
        val lines = ThreadTimeline.of(
            listOf(
                turn(1, "2026-03-01T10:00:00Z"), turn(2, "2026-03-01T20:00:00Z"),
                // Already the 2nd there, though the 1st in the phone's zone.
                turn(3, "2026-03-01T21:00:00Z", zone = "Asia/Bangkok"), turn(4, "2026-03-02T09:00:00Z", zone = "not a zone"),
            ),
            emptyMap(), listOf(RequestThreadItem("dec_a", Instant.parse("2026-03-04T08:00:00Z"))), ZoneOffset.UTC,
        ).lines
        assertEquals(listOf(1, null, 2, null, 4).map { it?.let { day -> LocalDate.of(2026, 3, day) } }, lines.map { it.day })
        assertEquals(listOf("row-1", "row-2", "row-3", "row-4", "ask-dec_a"), lines.map { it.key })
    }

    @Test fun aLateReplyStandsWhereItCameAndASharedAnswerUnderTheLastQuestion() {
        val late = turn(9, "2026-03-01T12:00:00Z", words = "")
        val timeline = ThreadTimeline.of(
            listOf(
                turn(4, "2026-03-01T10:00:00Z", handed = listOf(Handed("research"))), turn(5, "2026-03-01T10:01:00Z", reply = 4, handed = listOf(Handed("reply"))),
                turn(6, "2026-03-01T13:00:00Z", words = ""), turn(7, "2026-03-01T14:00:00Z", reply = 3),
            ),
            mapOf(4 to listOf(late)), emptyList(), ZoneOffset.UTC,
        )
        val turns = timeline.lines.map { it as Line.Turn }
        assertEquals(listOf(4, 5, 9, 6, 7), turns.map { it.entry.entry })
        // An answer whose first question is not here stays with its own row.
        assertEquals(listOf(null, 4, 9, 6, 7), turns.map { it.response?.entry })
        assertEquals(listOf("research", "reply"), turns[1].response!!.handed.map { it.kind })
        assertEquals(4, turns[2].origin?.entry)
        assertEquals(listOf(true, true, false, false, true), turns.map { it.hasQuestion })
        assertEquals("row-7", timeline.latest)
    }

    @Test fun theScrollHasOneOwner() {
        // At the bottom, what grows keeps the bottom.
        var state = ThreadScrollState()
        assertTrue(state.keepsBottom)
        // Scrolled up, it stays where he reads, and back at the bottom it follows again.
        state = state.dragged().seen(isAtBottom = false).rested()
        assertEquals(ThreadScrollState.Mode.Reading, state.mode)
        assertFalse(state.keepsBottom)
        assertTrue(state.jumped(Jump.Target.Bottom).keepsBottom)
        // His ask is pinned, and neither a short answer nor a long one lets it go.
        state = state.jumped(Jump.Target.Pin("a"))
        for (atBottom in listOf(true, false)) state = state.seen(atBottom).rested()
        assertEquals("a", state.pinned("a"))
        assertFalse(state.keepsBottom)
        // The next ask takes the pin.
        state = state.jumped(Jump.Target.Pin("b"))
        assertNull(state.pinned("a"))
        assertEquals("b", state.pinned("b"))
        // Moved away by hand, it holds until he lets go.
        state = state.dragged().seen(isAtBottom = false)
        assertEquals("b", state.pinned("b"))
        state = state.rested()
        assertNull(state.pinned("b"))
        assertTrue(state.seen(isAtBottom = true).keepsBottom)
        assertEquals(ThreadScrollState.Mode.Reading, state.jumped(Jump.Target.Row("a")).mode)
    }

    @Test fun theKeyIsStopOnlyWhileLifeAnswersAnEmptyField() {
        assertEquals(Composer.Key.Stop, Composer.key(isWorking = true, ""))
        assertEquals(Composer.Key.Send, Composer.key(isWorking = true, "Skip Friday"))
        assertEquals(Composer.Key.SendOff, Composer.key(isWorking = true, "  "))
        assertEquals(Composer.Key.SendOff, Composer.key(isWorking = false, ""))
    }

    @Test fun aSpaceTypedFirstTakesTheWordsOffered() {
        assertEquals("Book it", Composer.offered("  Book it ", ""))
        assertNull(Composer.offered("Book it", "H"))
        assertNull(Composer.offered("  ", ""))
        assertEquals("Book it", Composer.accepted("", " ", " Book it "))
        for ((old, new) in listOf("" to "B", "B" to "B ", "B" to " ")) assertNull(Composer.accepted(old, new, "Book it"))
        assertNull(Composer.accepted("", " ", null))
    }
}
