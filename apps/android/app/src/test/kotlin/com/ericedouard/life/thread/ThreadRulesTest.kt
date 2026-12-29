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
        state = state.seen(isAtBottom = true, holdsAnswerRoom = true, isWorking = true)
        assertFalse(state.keepsBottom)
        state = state.dragged().seen(isAtBottom = false, isWorking = true).rested()
        state = state.seen(isAtBottom = true, holdsAnswerRoom = true, isWorking = true)
        assertFalse(state.keepsBottom)
        assertFalse(state.jumped(Jump.Target.Bottom, holdsAnswerRoom = true).keepsBottom)
        // Once the answer fills the screen (no room left), going to the real bottom follows the end again.
        state = state.seen(isAtBottom = true, holdsAnswerRoom = false, isWorking = true)
        assertTrue(state.keepsBottom)
        // Fix #2: .sent -> settle with NO drag and NO geometry change returns to Bottom when at bottom (#2/#7).
        var settledAtBottom = ThreadScrollState().jumped(Jump.Target.Sent)
        assertFalse(settledAtBottom.keepsBottom)
        settledAtBottom = settledAtBottom.settled()
        assertTrue(settledAtBottom.keepsBottom)
        // Still working with no drag stays Reading.
        var stillWorking = ThreadScrollState().jumped(Jump.Target.Sent)
        stillWorking = stillWorking.seen(isAtBottom = true, holdsAnswerRoom = false, isWorking = true)
        assertFalse(stillWorking.keepsBottom)
        // Long settled answer (not at bottom) stays Reading even after settling.
        var longSettled = ThreadScrollState().jumped(Jump.Target.Sent)
            .seen(isAtBottom = false, holdsAnswerRoom = false, isWorking = true)
            .settled()
        assertFalse(longSettled.keepsBottom)
        assertEquals(ThreadScrollState.Mode.Reading, state.jumped(Jump.Target.Row("a")).mode)
    }

    @Test fun answerRoomHeightRule() {
        val v = 600
        val p = 68
        val edge = 12
        val gap = 28
        val thinking = 20
        // 1-line bubble (48), 10-line bubble (260), taller-than-screen bubble (720): thinking line starts at the same y.
        for (bubbleH in listOf(48, 260, 720)) {
            val below = gap + thinking
            val h = ThreadAnswerRoom.itemHeight(bubbleH + below, below, 0, v, p, edge)
            val itemTop = (v - edge) - h
            assertEquals(p, itemTop + bubbleH)
            assertEquals(p + gap, itemTop + bubbleH + gap)
        }
        // Answer shorter, equal, and taller than the room.
        val bubbleH = 48
        val maxBelow = v - edge - p // 520
        assertEquals(bubbleH + maxBelow, ThreadAnswerRoom.itemHeight(bubbleH + 100, 100, 0, v, p, edge))
        assertEquals(bubbleH + maxBelow, ThreadAnswerRoom.itemHeight(bubbleH + maxBelow, maxBelow, 0, v, p, edge))
        assertEquals(bubbleH + maxBelow + 250, ThreadAnswerRoom.itemHeight(bubbleH + maxBelow + 250, maxBelow + 250, 0, v, p, edge))
        // Keyboard shrinks viewport: answer fits -> bubble end stays at P; answer taller -> natural height wins.
        val vKey = 300
        val hFit = ThreadAnswerRoom.itemHeight(bubbleH + 120, 120, 0, vKey, p, edge)
        assertEquals(p, (vKey - edge) - hFit + bubbleH)
        assertEquals(bubbleH + 400, ThreadAnswerRoom.itemHeight(bubbleH + 400, 400, 0, vKey, p, edge))
        // Viewport <= 0: no room.
        assertEquals(420, ThreadAnswerRoom.itemHeight(420, 420, 0, 0, p, edge))
        // Keyed tracker with 2+ rows between owner bubble and last row: exact height, null if any tracked row is unmeasured.
        val tracker = AnswerRoomTracker().apply {
            recordOwnerBubbleHeight("t2", 50)
            recordRowHeight("t2", 130) // 80 px below bubble in row t2
            recordRowHeight("t3", 90)  // middle row t3
            recordRowHeight("t4", 110) // middle row t4
        }
        val tracked = listOf("t2", "t3", "t4")
        assertEquals(280, tracker.belowBubbleBeforeLast("t2", tracked))
        // Unmeasured middle row returns null (no phantom room).
        assertNull(tracker.belowBubbleBeforeLast("t2", listOf("t2", "t3", "missing")))
        // Remaining room = 600 - 12 - 68 - 280 - 80 = 160 -> last row height = 80 + 160 = 240.
        assertEquals(240, ThreadAnswerRoom.itemHeight(80, 80, tracker.belowBubbleBeforeLast("t2", tracked)!!, v, p, edge))
        // Once middle rows + last row fill the screen, room is 0.
        tracker.recordRowHeight("t4", 350)
        assertEquals(80, ThreadAnswerRoom.itemHeight(80, 80, tracker.belowBubbleBeforeLast("t2", tracked)!!, v, p, edge))
        // Queued asks after `lines` share the contiguous keyed space: owner at t1, trailing card at c2,
        // queued ask 0 at q0, queued ask 1 at q1 (holds room). Bubble end stays at P (no extra height).
        val queuedTracker = AnswerRoomTracker().apply {
            recordOwnerBubbleHeight("t1", 48)
            recordRowHeight("t1", 128) // 80 px below bubble in owner turn
            recordRowHeight("c2", 90)  // trailing card/notice line
            recordRowHeight("q0", 110) // queued ask 0 (including top gap)
        }
        val queued1Natural = 110
        val queued1Final = ThreadAnswerRoom.itemHeight(
            queued1Natural,
            queued1Natural,
            queuedTracker.belowBubbleBeforeLast("t1", listOf("t1", "c2", "q0"))!!,
            v,
            p,
            edge,
        )
        // Total height below owner bubble = 80 + 90 + 110 + queued1Final = v - edge - p = 520.
        assertEquals(520, 80 + 90 + 110 + queued1Final)
        assertEquals(240, queued1Final)
        // Once queued asks are cancelled, trackedKeys shrinks to ["t1"] without reading stale queued heights.
        val afterCancelFinal = ThreadAnswerRoom.itemHeight(
            90,
            90,
            queuedTracker.belowBubbleBeforeLast("t1", listOf("t1"))!!,
            v,
            p,
            edge,
        )
        assertEquals(520, 80 + afterCancelFinal)
    }

    @Test fun tallOwnerBubbleDoesNotMarkVisibleAnswerAsUnreadAbove() {
        // 10-line bubble (260 px) ends 68 px below top -> row.offset = -192; answer starts at -192 + 260 + 28 = +96.
        assertEquals(UnreadStart.Above, unreadStartOf(rowOffset = -192, answerOffsetInRow = 0, viewportBottom = 600, slack = 48))
        assertEquals(UnreadStart.OnScreen, unreadStartOf(rowOffset = -192, answerOffsetInRow = 288, viewportBottom = 600, slack = 48))
        // Scrolled down past the answer start (-400 + 288 = -112 < -48): counts as Above.
        assertEquals(UnreadStart.Above, unreadStartOf(rowOffset = -400, answerOffsetInRow = 288, viewportBottom = 600, slack = 48))
    }

    @Test fun answerRoomTrackerTimingAndStabilityAcrossStreamingAndKeyboard() {
        val tracker = AnswerRoomTracker().apply { ownerBubbleHeightPx = 50 }
        // Simulate 50 streamed chunks + 30 keyboard frames with 3 trailing rows: O(1) arithmetic, zero allocations/scroll reads.
        tracker.recordRowHeight(56, 130)
        tracker.recordRowHeight(57, 90)
        tracker.recordRowHeight(58, 110)
        val t0 = System.nanoTime()
        var lastH = 0
        for (chunk in 1..50) {
            val natural = 40 + chunk * 12
            lastH = ThreadAnswerRoom.itemHeight(natural, natural, tracker.belowBubbleBeforeLast(56, 59), 600, 68, 12)
        }
        assertEquals(640, lastH) // 40 + 600 = 640 exceeds remaining room
        for (step in 1..30) {
            val v = 700 - step * 10
            ThreadAnswerRoom.itemHeight(80, 80, tracker.belowBubbleBeforeLast(56, 59), v, 68, 12)
        }
        val elapsedMs = (System.nanoTime() - t0) / 1_000_000.0
        assertTrue("80 answer-room calculations took ${elapsedMs}ms (expected < 50ms)", elapsedMs < 50.0)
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
