package com.ericedouard.life.thread

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.thread.ThreadTimeline.Line
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale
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
        // Sending holds position so streaming never auto-follows, even if he scrolls up and back while still short.
        state = state.jumped(Jump.Target.Sent)
        assertFalse(state.keepsBottom)
        state = state.dragged().seen(isAtBottom = false).rested()
        state = state.seen(isAtBottom = true, holdsAnswerRoom = true)
        assertFalse(state.keepsBottom)
        assertFalse(state.jumped(Jump.Target.Bottom, holdsAnswerRoom = true).keepsBottom)
        // Once the answer fills the screen (no room left), going to the real bottom follows the end again.
        state = state.seen(isAtBottom = true, holdsAnswerRoom = false)
        assertTrue(state.keepsBottom)
        assertEquals(ThreadScrollState.Mode.Reading, state.jumped(Jump.Target.Row("a")).mode)
    }

    @Test fun answerRoomHeightRule() {
        val v = 600
        val p = 68
        val gap = 28
        val thinking = 20
        // 1-line bubble (48), 10-line bubble (260), taller-than-screen bubble (720): thinking line starts at the same y.
        for (bubbleH in listOf(48, 260, 720)) {
            val e = 1000 + bubbleH
            val natural = e + gap + thinking
            val h = ThreadAnswerRoom.contentHeight(natural, e, v, p)
            val visibleTop = (h - v).coerceAtLeast(0)
            assertEquals(p, e - visibleTop)
            assertEquals(p + gap, (e + gap) - visibleTop)
            assertTrue(ThreadAnswerRoom.hasRoom(natural, e, v, p))
        }
        // Answer shorter, equal, and taller than the room.
        val e = 1048
        val fullRoom = e + v - p
        assertEquals(fullRoom, ThreadAnswerRoom.contentHeight(fullRoom - 100, e, v, p))
        assertTrue(ThreadAnswerRoom.hasRoom(fullRoom - 100, e, v, p))
        assertEquals(fullRoom, ThreadAnswerRoom.contentHeight(fullRoom, e, v, p))
        assertFalse(ThreadAnswerRoom.hasRoom(fullRoom, e, v, p))
        assertEquals(fullRoom + 250, ThreadAnswerRoom.contentHeight(fullRoom + 250, e, v, p))
        assertFalse(ThreadAnswerRoom.hasRoom(fullRoom + 250, e, v, p))
        // Second snug bubble moves E down and keeps the same start below it.
        val e2 = e + 12 + 48
        val h2 = ThreadAnswerRoom.contentHeight(e2 + gap + thinking, e2, v, p)
        assertEquals(p, e2 - (h2 - v))
        // Keyboard shrinks viewport: answer fits -> bubble end stays at P; answer taller -> natural height wins.
        val vKey = 300
        val shortNatural = e + 120
        val hFit = ThreadAnswerRoom.contentHeight(shortNatural, e, vKey, p)
        assertEquals(p, e - (hFit - vKey))
        val tallNatural = e + 400
        assertEquals(tallNatural, ThreadAnswerRoom.contentHeight(tallNatural, e, vKey, p))
        assertFalse(ThreadAnswerRoom.hasRoom(tallNatural, e, vKey, p))
        // No owner bubble: no room.
        assertEquals(420, ThreadAnswerRoom.contentHeight(420, null, v, p))
        assertFalse(ThreadAnswerRoom.hasRoom(420, null, v, p))
        // Trailing-item form matches whole-content form for same item and subsequent items.
        assertEquals(570, ThreadAnswerRoom.itemHeight(naturalItemHeight = 98, belowBubbleInLastItem = 48, belowBubbleBeforeLast = 0, viewportHeight = 600, sentEndInset = 68, bottomEdge = 12))
        assertEquals(420, ThreadAnswerRoom.itemHeight(naturalItemHeight = 80, belowBubbleInLastItem = 80, belowBubbleBeforeLast = 100, viewportHeight = 600, sentEndInset = 68, bottomEdge = 12))
        assertEquals(450, ThreadAnswerRoom.itemHeight(naturalItemHeight = 450, belowBubbleInLastItem = 450, belowBubbleBeforeLast = 100, viewportHeight = 600, sentEndInset = 68, bottomEdge = 12))
    }

    @Test fun wordsAreOfferedForAnEmptyFieldAlone() {
        assertEquals("Book it", Composer.offered("  Book it ", ""))
        assertNull(Composer.offered("Book it", "H"))
        assertNull(Composer.offered("  ", ""))
    }

    @Test fun aDayIsSaidInWordsWhenItIsNear() {
        fun name(day: Int) = dayName(LocalDate.of(2026, 3, day), LocalDate.of(2026, 3, 5), "EEEE, MMMM d", Locale.US)
        assertEquals(listOf("Today", "Yesterday", "Tuesday, March 3"), listOf(5, 4, 3).map(::name))
    }

    /** His words stand alone until something of Life's does: what draws nothing takes no room. */
    @Test fun whatStandsUnderHisWords() {
        fun shows(phase: ThreadEntry.Phase, isWorking: Boolean = false, live: LiveAnswer? = null, handed: List<Handed> = emptyList()): Boolean {
            val entry = turn(1, "2026-03-01T10:00:00Z", handed = handed).copy(phase = phase, answer = null)
            return Line.Turn(entry, null, entry, null).showsLife(live, isWorking)
        }
        assertFalse(shows(ThreadEntry.Phase.Sending))
        assertFalse(shows(ThreadEntry.Phase.Waiting))
        assertFalse(shows(ThreadEntry.Phase.Answered))
        assertFalse(shows(ThreadEntry.Phase.Sending, live = LiveAnswer()))
        assertTrue(shows(ThreadEntry.Phase.Sending, isWorking = true))
        assertTrue(shows(ThreadEntry.Phase.Sending, live = LiveAnswer().apply { draw(MainSessionLine.Words("Hi")) }))
        assertTrue(shows(ThreadEntry.Phase.Sending, live = LiveAnswer().apply { connection = LiveAnswer.Stage.Reconnecting }))
        assertTrue(shows(ThreadEntry.Phase.Failed))
        assertTrue(shows(ThreadEntry.Phase.Answered, handed = listOf(Handed("research", running = true))))
        // It came back as a reply of its own.
        assertFalse(shows(ThreadEntry.Phase.Answered, handed = listOf(Handed("research", activity = "reported"))))
        assertFalse(Line.Turn(turn(1, "2026-03-01T10:00:00Z"), null, null, null).showsLife(null, false))
    }

    @Test fun workHandedOverSaysWhatIsLeft() {
        val since = Instant.parse("2026-03-01T10:00:00Z")
        val work = Handed("research", running = true, since = since, estimateMs = 600_000)
        fun left(minutes: Long) = work.left(since.plusSeconds(minutes * 60))
        assertEquals(Handed.Left(0f, "About 10 min"), left(0))
        assertEquals(Handed.Left(0.5f, "About 5 min left"), left(5))
        // Past its estimate it is still not done.
        assertEquals(Handed.Left(0.9f, "About 1 min left"), left(30))
        assertNull(work.copy(running = false).left(since))
        assertNull(work.copy(estimateMs = null).left(since))
    }

    @Test fun wordsNotSentOutliveTheApp() {
        val records = MemoryRecords()
        FieldWords(records).run {
            of("").setTextAndPlaceCursorAtEnd("Tell Kit")
            of("dec_1").setTextAndPlaceCursorAtEnd(" ")
            keep()
        }
        FieldWords(records).run {
            assertEquals("Tell Kit", of("").text.toString())
            assertEquals("", of("dec_1").text.toString())
            of("").clearText()
            keep()
        }
        val again = FieldWords(records)
        assertEquals("", again.of("").text.toString())
        again.of("").setTextAndPlaceCursorAtEnd("More")
        again.keep()
        // Another pairing: nothing he wrote to the last one is left.
        again.clear()
        assertEquals("", again.of("").text.toString())
        assertEquals("", FieldWords(records).of("").text.toString())
    }

    /** "Edit and ask again" with words already in the field: both stay, and a second tap adds nothing. */
    @Test fun wordsPutInTheFieldNeverReplaceHis() {
        val field = TextFieldState()
        repeat(2) { field.add("Book the plumber") }
        assertEquals("Book the plumber", field.text.toString())
        field.setTextAndPlaceCursorAtEnd("Tell Kit")
        repeat(2) { field.add("Book the plumber") }
        assertEquals("Tell Kit\n\nBook the plumber", field.text.toString())
    }

    @Test fun blockLoadingShowsUntilBlockStepOrNonWhitespaceWords() {
        val parsed = MainSessionLine.parse("""{"kind":"block_loading","type":"visual"}""")
        assertEquals(MainSessionLine.BlockLoading("visual"), parsed)
        assertNull(MainSessionLine.parse("""{"kind":"block_loading","type":""}"""))
        val live = LiveAnswer()
        live.draw(MainSessionLine.Step("Drawing", "chart"))
        live.draw(parsed!!)
        assertEquals("visual", live.loadingBlock)
        assertNull(live.step)
        // Whitespace-only chunks keep the loading slot steady.
        live.draw(MainSessionLine.Words(" \n "))
        assertEquals("visual", live.loadingBlock)
        // Non-whitespace fallback words clear the loading slot.
        live.draw(MainSessionLine.Words("Plain fallback."))
        assertNull(live.loadingBlock)
        // A new tool step clears it too.
        live.draw(parsed)
        live.draw(MainSessionLine.Step("Checking", "calendar"))
        assertNull(live.loadingBlock)
        // And the block itself clears it.
        live.draw(parsed)
        live.draw(MainSessionLine.Block)
        assertNull(live.loadingBlock)
    }
}
