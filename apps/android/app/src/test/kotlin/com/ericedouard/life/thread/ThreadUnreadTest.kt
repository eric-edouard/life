package com.ericedouard.life.thread

import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.at
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.time.ZoneId
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ThreadUnreadTest {
    private fun said(minute: Long, answer: String? = null, answeredAfter: Long = 0, words: String = "", phase: Phase = Phase.Answered) =
        ThreadEntry("row-$minute", at(minute), phase, words = words, answer = answer, answeredAt = answer?.let { at(minute + answeredAfter) })

    private fun lines(vararg entries: ThreadEntry, cards: List<RequestThreadItem> = emptyList()) =
        ThreadTimeline.of(entries.toList(), emptyList(), cards, ZoneId.of("UTC")).lines

    @Test fun `unread starts at the oldest words Life said since he read`() {
        val thread = lines(said(0, "Good morning."), said(10, "Here is your day."), said(20, "The parcel came."))
        assertEquals(ThreadUnread("row-10", 1, at(10), 2), ThreadUnread.of(thread, at(0)))
        assertEquals(at(20), ThreadUnread.lifeLastSpokeAt(thread))
        assertNull(ThreadUnread.of(thread, at(20)))
    }

    @Test fun `an answer that came after he left is unread however old his ask`() =
        assertEquals("row-0", ThreadUnread.of(lines(said(0, "The 10:04.", answeredAfter = 15, words = "Which train?")), at(5))?.first)

    @Test fun `his own words and what has no answer are never unread`() {
        val thread = lines(said(1, words = "Still going", phase = Phase.Sending), said(2, words = "Failed", phase = Phase.Failed), said(3, "", words = "Reacted to"))
        assertNull(ThreadUnread.of(thread, at(0)))
        assertNull(ThreadUnread.lifeLastSpokeAt(thread))
    }

    @Test fun `only an open request standing on its own counts`() {
        val open = RequestThreadItem("dec_open", at(30), RequestThreadItem.State.NEEDS_YOU)
        val settled = RequestThreadItem("dec_settled", at(31), RequestThreadItem.State.SETTLED)
        assertEquals(1, ThreadUnread.of(lines(cards = listOf(open, settled)), at(0))?.count)
        assertNull(ThreadUnread.of(lines(said(0, "I drafted [a reply](life:dec_open)."), cards = listOf(open)), at(0)))
    }

    @Test fun `a request the answer above lists is drawn there alone`() {
        val cards = listOf("dec_1", "dec_2").map { RequestThreadItem(it, at(30), RequestThreadItem.State.NEEDS_YOU) }
        val listing = lines(said(0, "Two things:\n```life:items\n[\"life:dec_1\"]\n```"), cards = cards)
        assertEquals(listOf("row-0", "ask-dec_2"), listing.map { it.key })
        val replaced = RequestThreadItem("dec_1", at(29), RequestThreadItem.State.SETTLED, closed = RequestThreadItem.Closed(withdrawn = RequestThreadItem.Closed.Withdrawn(replacedBy = "dec_2")))
        val older = said(0, "One thing:\n```life:items\n[\"life:dec_1\"]\n```")
        assertEquals(false, lines(older, cards = listOf(replaced, cards[1])).any { it.key == "ask-dec_2" })
        assertEquals(true, lines(older, cards = listOf(cards[1])).any { it.key == "ask-dec_2" })
        val linking = lines(said(0, "See [this](life:dec_1)."), cards = cards)
        assertEquals(listOf("row-0", "ask-dec_1", "ask-dec_2"), linking.map { it.key })
    }

    @Test fun `a week away is read whole before any of it counts as read`() = ThreadKit().use { kit ->
        fun day(n: Long) = at(n * 24 * 60)
        kit.page = { read ->
            when (read["before"]?.jsonPrimitive?.contentOrNull) {
                null -> pageOf(asked(3, "Third", "c"), more = """"earlier":"${day(-3)}"""")
                day(-3).toString() -> pageOf(asked(2, "Second", "b"), more = """"earlier":"${at(-7 * 24 * 60 - 60)}"""")
                else -> pageOf(asked(1, "First", "a"), more = """"earlier":"${day(-9)}"""")
            }
        }
        kit.run { model ->
            model.refresh()
            model.hasRead(day(-7))
            repeat(2) {
                assertEquals(false, model.holdsAllUnread)
                model.hasRead(day(0))
                assertEquals(day(-7), model.readThrough)
                model.loadEarlier()
            }
            assertEquals(true, model.holdsAllUnread)
            model.hasRead(day(0))
            assertEquals(day(0), model.readThrough)
        }
    }

    @Test fun `what he read is kept on the phone, and sending reads the rest`() = ThreadKit().use { kit ->
        kit.page = { pageOf(asked(1, "Hello", "Good morning.")) }
        kit.script += { reply(2, "Done.") }
        kit.run { model ->
            model.refresh()
            until("the page") { model.entries.isNotEmpty() }
            assertNull(model.readThrough)
            model.hasRead(at(0))
            assertEquals(at(0), kit.model(this).also { it.refresh() }.readThrough)
            model.ask("Thanks")
            assertEquals(at(1), model.readThrough)
        }
    }
}
