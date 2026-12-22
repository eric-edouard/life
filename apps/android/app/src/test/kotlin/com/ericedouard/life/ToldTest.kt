package com.ericedouard.life

import com.ericedouard.life.connector.RequestForOwner
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import org.junit.Assert.assertEquals
import org.junit.Test

class ToldTest {
    private fun entry(id: Int, answer: String? = null, error: String? = null) =
        ThreadItem.Entry(id, "2026-01-01T00:00:00Z", "words $id", answer, error)

    private fun card(ref: String, state: String = "needs_you") =
        ThreadItem.OwnerRequest(ref, "2026-01-01T00:00:00Z", state, card = RequestForOwner(title = "Card $ref"))

    private fun page(vararg items: ThreadItem) = ThreadPage(items.toList(), null)

    @Test fun `a first look is the baseline and later looks tell only what is new`() {
        val first = page(entry(1, "one"), entry(2), card("a"))
        val told = Told.of(first)
        assertEquals(emptyList<Told.News>(), told.newsOf(first))

        // Entry 2 got its answer, entry 3 ended on an error, entry 4 is still open, card b is new, card a is not.
        val second = page(entry(1, "one"), entry(2, "two"), entry(3, error = "why"), entry(4), card("a"), card("b"))
        assertEquals(listOf("two", "why", "Card b"), told.newsOf(second).map { it.text })
        assertEquals(emptyList<Told.News>(), told.after(second).newsOf(second))
    }

    @Test fun `an older page never brings an answer back and an answered card is not told`() {
        val told = Told.of(page(entry(5, "five"))).after(page(entry(3, "three"), card("done", state = "answered")))
        assertEquals(5, told.entry)
        assertEquals(emptyList<Told.News>(), told.newsOf(page(entry(5, "five"), card("done", state = "answered"))))
    }
}
