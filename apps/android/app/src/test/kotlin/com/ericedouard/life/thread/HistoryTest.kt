package com.ericedouard.life.thread

import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.at
import com.ericedouard.life.thread.ThreadKit.Companion.entry
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch

/** Life's record of the thread as the phone reads it (`PureChatTests`, `ThreadAdoptTests`): older pages, other
 * phones' asks, and what stays when Life cannot be reached. */
class HistoryTest {
    private val kit = ThreadKit()

    @After fun stop() = kit.close()

    private val ThreadModel.numbers get() = entries.map { it.entry }
    private fun JsonObject.cursor() = get("before")?.jsonPrimitive?.contentOrNull?.let { "$it#${get("beforeId")?.jsonPrimitive?.contentOrNull.orEmpty()}" }

    @Test fun olderPagesAreReadFromWhereTheLastOneEndedPastQuietDays() = kit.run { thread ->
        val asked = mutableListOf<String?>()
        var newest = pageOf(asked(50, "Newest", "a"), more = """"earlier":"d9","nextEntries":{"before":"c1","beforeId":50}""")
        val older = mapOf(
            "c1#50" to pageOf(asked(49, "Page 1b", "a"), more = """"earlier":"d9""""),
            "d9#" to pageOf(more = """"earlier":"d8""""),
            "d8#" to pageOf(more = """"earlier":"d7""""),
            "d7#" to pageOf(asked(30, "Older", "a"), more = """"earlier":null"""),
        )
        kit.page = { read -> read.cursor().let { asked += it; if (it == null) newest else older.getValue(it) } }
        thread.refresh()
        assertTrue(thread.hasEarlier)
        thread.loadEarlier()
        assertEquals(listOf(49, 50), thread.numbers)
        // A read of the newest page meanwhile never takes him back to its cursor.
        newest = pageOf(asked(50, "Newest", "a"), asked(51, "Fresh", "a"), more = """"earlier":"d10"""")
        thread.refresh()
        thread.loadEarlier()
        assertEquals(listOf(30, 49, 50, 51), thread.numbers)
        assertFalse(thread.hasEarlier)
        assertEquals(listOf(null, "c1#50", null, "d9#", "d8#", "d7#"), asked)
    }

    /** Regression late-reply-without-its-ask: an agent's daily report answers an ask days older than the newest page, and was
     * left out of the thread with no error. Its notification opens the row drawn. */
    @Test fun aLateReplyIsDrawnWhenItsAskIsNotLoaded() = kit.run { thread ->
        fun report(id: Int, answer: String) = entry(id, more = """"follows":5,"answer":"$answer"""")
        var newest = pageOf(asked(90, "Hello", "Hi."), report(91, "Report 2"), more = """"earlier":"p1"""")
        kit.page = { read ->
            when (read.cursor()) {
                null -> newest
                // A page of late replies alone is something to draw: paging stops on it.
                "p1#" -> pageOf(report(40, "Report 1"), more = """"earlier":"p2"""")
                else -> pageOf(asked(5, "Report daily", "I will."))
            }
        }
        val turns = { thread.timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>() }
        thread.refresh()
        assertEquals(listOf("Hi.", "Report 2"), turns().map { it.entry.answer })
        assertEquals(EntryLoadState.Found(turns().last().key), threadEntryLoadState(EntryToShow(91, thread.pagesRead), thread.timeline.lines, thread.pagesRead))
        thread.loadEarlier()
        assertEquals(listOf("Report 1", "Hi.", "Report 2"), turns().map { it.entry.answer })
        assertTrue(thread.hasEarlier)
        thread.loadEarlier()
        assertEquals(listOf("I will.", "Report 1", "Hi.", "Report 2"), turns().map { it.entry.answer })
        assertEquals(5, turns().last().origin?.entry)
        assertFalse(turns().last().hasQuestion)
        // Deleting the ask takes its replies along.
        newest = pageOf(asked(90, "Hello", "Hi."), report(91, "Report 2"), more = """"deleted":[{"id":5}]""")
        thread.refresh()
        assertEquals(listOf("Hi."), turns().map { it.entry.answer })
    }

    @Test fun tenQuietPagesStopThePullAndTheNextGoesOn() = kit.run { thread ->
        var pages = 0
        kit.page = { read ->
            if (read.cursor() == null) pageOf(asked(100, "New", "a"), more = """"earlier":"w1"""")
            else if (++pages <= 11) pageOf(more = """"earlier":"w${pages + 1}"""")
            else pageOf(asked(1, "Found", "a"))
        }
        thread.refresh()
        thread.loadEarlier()
        assertEquals(10, pages)
        assertTrue(thread.hasEarlier && !thread.isLoadingEarlier)
        thread.loadEarlier()
        assertEquals(listOf(1, 100), thread.numbers)
        assertFalse(thread.hasEarlier)
    }

    /** A week away: the new page touches nothing he read, so the older ones start over from it, and a page asked before
     * that is dropped. */
    @Test fun afterAGapTheOlderPagesStartOver() = kit.run { thread ->
        val (started, answer) = CountDownLatch(1) to CountDownLatch(1)
        var newest = pageOf(asked(20, "Last week", "a"), more = """"earlier":"d1"""")
        kit.page = { read ->
            when (read.cursor()) {
                null -> newest
                "d1#" -> pageOf(asked(19, "Before", "a"), more = """"earlier":"d0"""")
                "d0#" -> { started.countDown(); answer.await(); pageOf(asked(8, "Stale", "a"), more = """"earlier":"c9"""") }
                "d7#" -> pageOf(asked(60, "Between", "a"))
                else -> error("read twice")
            }
        }
        thread.refresh()
        thread.loadEarlier()
        val stale = launch { thread.loadEarlier() }
        until("the older page") { started.count == 0L }
        newest = pageOf(asked(99, "Today", "a"), more = """"earlier":"d7"""")
        thread.refresh()
        answer.countDown()
        stale.join()
        assertEquals(listOf(19, 20, 99), thread.numbers)
        thread.loadEarlier()
        assertEquals(listOf(19, 20, 60, 99), thread.numbers)
    }

    /** Asked on another phone: it shows here, is followed while Life works on it, and its answer takes its place. */
    @Test fun anotherPhonesAskShowsAndIsFollowed() = kit.run { thread ->
        kit.clock = at(5)
        kit.page = { pageOf(asked(4, "Look", more = """"askKey":"elsewhere","progress":{"verb":"Reading","what":"messages"}""")) }
        thread.refresh()
        val row = thread.working!!
        assertEquals("Reading", row.progress?.verb)
        assertTrue(thread.isFollowing && thread.isWorking && thread.canStop)
        thread.stop()
        until("Stop, by its own key") { kit.calls.any { it.key == "elsewhere" } }
        kit.page = { pageOf(asked(4, "Look", "First.")) }
        thread.refresh()
        assertEquals(row.id, thread.entries.single().id)
        assertFalse(thread.isFollowing || thread.isWorking || thread.canStop)
        // Another phone's answer is no news of this one's asks.
        assertEquals(0, thread.answersBegun + thread.answersLanded)
    }

    /** Followed no longer than ten minutes with no new step. */
    @Test fun aSilentAskIsLeftToTheNextRead() = kit.run { thread ->
        kit.clock = at(20)
        kit.page = { pageOf(asked(4, "Look")) }
        thread.refresh()
        assertFalse(thread.isFollowing)
        kit.page = { pageOf(asked(4, "Look", more = """"progress":{"verb":"Reading","what":"it","at":"${at(19)}"}""")) }
        thread.refresh()
        assertTrue(thread.isFollowing)
    }

    @Test fun whatIsSettledIsNeverUnderWayAgain() = kit.run { thread ->
        kit.page = { pageOf(asked(4, "Look", "Done.")) }
        thread.refresh()
        kit.page = { pageOf(asked(4, "Look"), asked(5, "More", "Yes.")) }
        thread.refresh()
        assertEquals(listOf(Phase.Answered, Phase.Answered), thread.entries.map { it.phase })
    }

    /** The app started with Life away: everything it read, older pages too, the newest 300. */
    @Test fun whatWasReadStaysThroughARestart() {
        fun messages(ids: IntRange, more: String = "") = pageOf(*ids.map { asked(it, "M$it", "a") }.toTypedArray(), more = more)
        kit.run { thread ->
            kit.page = { read ->
                if (read.cursor() == null) messages(400..450, more = """"earlier":"d1"""") else messages(1..399)
            }
            thread.refresh()
            thread.loadEarlier()
            assertEquals(450, thread.entries.size)
        }
        kit.isAway = true
        kit.run { thread ->
            assertFalse(thread.refresh())
            assertEquals((151..450).toList(), thread.numbers)
        }
    }

    /** Words said to the pendant land as his ask, and the thread goes to them; an old one never moves it. */
    @Test fun aNewSpokenAskIsWhereTheThreadGoes() = kit.run { thread ->
        kit.page = { pageOf(asked(1, "Old", "a", """"spoken":{}""")) }
        thread.refresh()
        assertNull(thread.jump)
        kit.page = { pageOf(asked(1, "Old", "a", """"spoken":{}"""), asked(2, "Hey Life", more = """"spoken":{}""")) }
        thread.refresh()
        assertEquals(Jump.Target.Sent, thread.jump?.target)
        thread.went(thread.jump!!)
        thread.refresh()
        assertNull(thread.jump)
    }

    @Test fun aSuggestionStandsOnItsOwnAnswerAlone() = kit.run { thread ->
        fun suggested(vararg entries: String) = pageOf(*entries, more = """"promptSuggestion":{"entry":4,"text":"Book it"}""")
        kit.page = { suggested(asked(4, "When?", "Tuesday.")) }
        thread.refresh()
        assertEquals("Book it", thread.offeredSuggestion)
        kit.page = { suggested(asked(4, "When?", "Tuesday."), asked(5, "And?", "No.")) }
        thread.refresh()
        assertNull(thread.offeredSuggestion)
    }
}
