package com.ericedouard.life.thread

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.connector.parseThread
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import java.io.File
import java.time.Instant
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

private fun entry(id: Int, answer: String? = null, error: String? = null, words: String? = "words $id", follows: Int? = null) =
    WireEntry(id, Instant.parse("2026-01-01T00:00:00Z"), words = words, answer = answer, error = error, follows = follows)

private val card = RequestThreadItem("dec_a", state = RequestThreadItem.State.NEEDS_YOU)

private fun page(vararg entries: WireEntry) = ThreadPage(entries.toList(), listOf(card))

class ToldTest {
    private fun textsOf(told: Told, page: ThreadPage) = told.newsOf(page).map { it.text }

    @Test fun `a first look is the baseline and later looks tell only what is new`() {
        val first = page(entry(1, "one"), entry(2))
        val told = Told.of(first)
        assertEquals(emptyList<String>(), textsOf(told, first))

        // Entry 2 got its answer, entry 3 ended on an error, entry 4 is still open.
        val second = page(entry(1, "one"), entry(2, "two"), entry(3, error = "why"), entry(4))
        assertEquals(listOf("two", "why"), textsOf(told, second))
        assertEquals(emptyList<String>(), textsOf(told.after(second), second))
    }

    @Test fun `an ask answered after a later one is still told`() {
        val told = Told.of(page(entry(10))).after(page(entry(10), entry(11, "eleven")))
        assertEquals(listOf("ten"), textsOf(told, page(entry(10, "ten"), entry(11, "eleven"))))
    }

    @Test fun `an answer that comes after an error is told, in its place`() {
        val failed = page(entry(1, error = "Life did not answer."))
        val told = Told().after(failed)
        val news = told.newsOf(page(entry(1, "one")))
        assertEquals(listOf("one"), news.map { it.text })
        assertEquals(Told().newsOf(failed).single().tag, news.single().tag)
    }

    @Test fun `blank words are no news and leave the real answer to be told`() {
        val blank = page(entry(1, ""))
        assertEquals(emptyList<String>(), textsOf(Told(), blank))
        assertEquals(listOf("one"), textsOf(Told().after(blank), page(entry(1, "one"))))
    }

    @Test fun `a late reply to his ask is told, a card and an agent's own notice are not`() {
        val late = entry(3, "late", words = null, follows = 1)
        val notice = entry(4, error = "An agent stopped.", words = null)
        assertEquals(listOf("late"), textsOf(Told(), page(late, notice)))
    }

    @Test fun `a late reply as Life sends it is told`() {
        val read = LifeAPI.parseThread(File("../../../fixtures/wire/life/read_life_conversation_late_reply.json").readText())
        assertEquals(true, "The plumber comes Thursday." in textsOf(Told(), read))
    }
}

class ToldStoreTest {
    private val life = FakeLife()
    private val shade = linkedMapOf<String, String>()
    private val notices = object : ThreadNotices {
        override fun post(news: Told.News) { shade[news.tag] = news.text }
        override fun clear() = shade.clear()
    }
    private val prefs = FakePreferences()
    private val pairing = PairingStore(prefs, FlipSeal(), left = notices::clear)
    private val told = ToldStore(prefs, pairing, notices)

    @After fun stop() = life.close()

    private fun pair(id: String) = pairing.save(life.pair().copy(pairingId = id))

    @Test fun `what the service reads is notified once, and the screen takes it down`() {
        pair("A")
        told.notify("A", page(entry(1, "one"), entry(2)))
        assertEquals(emptyMap<String, String>(), shade)
        val next = page(entry(1, "one"), entry(2, "two"))
        told.notify("A", next)
        assertEquals(listOf("two"), shade.values.toList())
        told.shown("A", next)
        told.notify("A", next)
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `new tokens keep what he was told and its notification`() {
        pair("A")
        told.notify("A", page(entry(1)))
        told.notify("A", page(entry(1, "one")))
        pairing.swap("A", pairing.load())
        assertEquals(listOf("one"), shade.values.toList())
        shade.clear()
        told.notify("A", page(entry(1, "one")))
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `pairing again starts over, and nothing of the last pairing is told`() {
        pair("A")
        told.notify("A", page(entry(1)))
        pair("B")
        told.notify("B", page(entry(1, "from before")))
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `pairing again takes the old notifications down and a late page of the old pairing counts for nothing`() {
        pair("A")
        told.notify("A", page(entry(90)))
        told.notify("A", page(entry(90, "old")))
        pair("B")
        assertEquals(emptyMap<String, String>(), shade)

        told.notify("A", page(entry(90, "old"), entry(91, "old too")))
        told.notify("B", page(entry(1)))
        told.notify("A", page(entry(92, "old again")))
        assertEquals(emptyMap<String, String>(), shade)
        told.notify("B", page(entry(1, "new")))
        assertEquals(listOf("new"), shade.values.toList())
    }
}
