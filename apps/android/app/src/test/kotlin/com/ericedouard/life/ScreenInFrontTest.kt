package com.ericedouard.life

import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadTimeline.Line
import com.ericedouard.life.thread.threadRefsInView
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What a spoken ask names as on his screen: the thread's rows only with nothing over them, a page by its ref, else nothing. */
class ScreenInFrontTest {
    private val pages = TabbedPages(nowMillis = { 0L })
    private val replacedBy = mutableMapOf<String, String>()
    private fun screen() =
        screenInFrontOf(pages.top, pages.isInFront, latestCard = { replacedBy[it] ?: it }) { listOf("entry:4", "dec_a") }

    @Test fun aPageOverTheThreadNamesItselfAndNoRow() {
        assertEquals(AskedFrom(tab = "thread", visible = listOf("entry:4", "dec_a")), screen())
        pages.open(CardPage("dec_b"))
        assertEquals(AskedFrom(open = "dec_b", visible = listOf("dec_b")), screen())
        pages.open(MatterPage("matter_c"))
        assertEquals(AskedFrom(open = "matter_c"), screen())
        pages.closeAll(Tab.Messaging)
        assertNull("the chat list has no ref", screen())
    }

    @Test fun aReplacedCardNamesTheOneItsPageShowsNow() {
        pages.open(CardPage("dec_b"))
        replacedBy["dec_b"] = "dec_c"
        assertEquals(AskedFrom(open = "dec_c", visible = listOf("dec_c")), screen())
    }

    @Test fun aLockedPhoneOrAnotherAppNamesNothing() {
        pages.wentAway(1L)
        assertNull(screen())
        pages.cameBack(2L)
        assertEquals("thread", screen()?.tab)
    }

    @Test fun aTurnIsNamedOnceLifeNumberedItAndAHeaderNever() {
        fun turn(entry: Int?) = Line.Turn(
            ThreadEntry(id = "row-$entry", at = Instant.EPOCH, phase = ThreadEntry.Phase.Answered, words = "Ask", key = "k", entry = entry),
            null, null, null,
        )
        val lines = listOf(turn(7), turn(null), turn(9))
        assertEquals(listOf("entry:7", "entry:9"), threadRefsInView(lines, listOf(-1, 0, 1, 2, 3)))
    }
}
