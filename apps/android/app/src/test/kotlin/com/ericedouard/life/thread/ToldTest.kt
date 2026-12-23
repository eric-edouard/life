package com.ericedouard.life.thread

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.RequestForOwner
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.parseThread
import com.ericedouard.life.pairing.PairingStore
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

private fun entry(id: Int, answer: String? = null, error: String? = null) =
    ThreadItem.Entry(id, "2026-01-01T00:00:00Z", "words $id", answer, error)

private fun card(ref: String, state: String = "needs_you", group: String = "agent question") =
    ThreadItem.OwnerRequest(ref, "2026-01-01T00:00:00Z", state, card = RequestForOwner(group = group, title = "Card $ref"))

private fun page(vararg items: ThreadItem) = ThreadPage(items.toList(), null)

class ToldTest {
    private fun textsOf(told: Told, page: ThreadPage) = told.newsOf(page).map { it.text }

    @Test fun `a first look is the baseline and later looks tell only what is new`() {
        val first = page(entry(1, "one"), entry(2), card("a"))
        val told = Told.of(first)
        assertEquals(emptyList<String>(), textsOf(told, first))

        // Entry 2 got its answer, entry 3 ended on an error, entry 4 is still open, card b is new, card a is not.
        val second = page(entry(1, "one"), entry(2, "two"), entry(3, error = "why"), entry(4), card("a"), card("b"))
        assertEquals(listOf("two", "why", "Card b"), textsOf(told, second))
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

    @Test fun `only an open card an agent asks is told, again when it comes back`() {
        assertEquals(emptyList<String>(), textsOf(Told(), page(card("done", state = "answered"), card("check", group = "same person"))))
        val told = Told.of(page(card("a"))).after(page(card("a", state = "answered")))
        assertEquals(listOf("Card a"), textsOf(told, page(card("a"))))
    }

    @Test fun `a card as Life sends it is told`() {
        val read = LifeAPI.parseThread(File("../../../fixtures/wire/life/read_life_conversation_draft.json").readText())
        val open = read.items.filterIsInstance<ThreadItem.OwnerRequest>().filter { it.isAnswerable }
        assertEquals(open.map { Told.CARD + it.ref }, Told().newsOf(ThreadPage(open, null)).map { it.tag })
        assertEquals(true, open.isNotEmpty())
    }
}

class ToldStoreTest {
    private val life = FakeLife()
    private val shade = linkedMapOf<String, String>()
    private val notices = object : ThreadNotices {
        override fun post(news: Told.News) { shade[news.tag] = news.text }
        override fun clear(isGone: (String) -> Boolean) { shade.keys.removeAll(isGone) }
    }
    private val prefs = MemoryPreferences()
    private val pairing = PairingStore(prefs) { notices.clear { it.startsWith(Told.THREAD) } }
    private val told = ToldStore(prefs, pairing, notices)

    @After fun stop() = life.close()

    private fun pair(id: String) = pairing.save(life.pair().copy(pairingId = id))

    @Test fun `what the service reads is notified once, and the screen takes it down`() {
        pair("A")
        told.notify("A", page(entry(1, "one"), entry(2)))
        assertEquals(emptyMap<String, String>(), shade)
        val next = page(entry(1, "one"), entry(2, "two"), card("a"))
        told.notify("A", next)
        assertEquals(listOf("two", "Card a"), shade.values.toList())
        told.shown("A", next)
        told.notify("A", next)
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `a card answered elsewhere leaves the shade and an answer stays`() {
        pair("A")
        told.notify("A", page(entry(1)))
        told.notify("A", page(entry(1, "one"), card("a")))
        told.notify("A", page(entry(1, "one"), card("a", state = "answered")))
        assertEquals(listOf("one"), shade.values.toList())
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
