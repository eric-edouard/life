package com.ericedouard.life.shell

import androidx.compose.runtime.Composable
import androidx.compose.runtime.snapshots.Snapshot
import com.ericedouard.life.answers.CardAnswer
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.App
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import com.ericedouard.life.nextReadMillis
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `TabbedPagesTests` and `LaunchTabTests`, for what Android has: every page pushed, no modal. */
class TabbedPagesTest {
    private data class Fake(val name: String, override val tab: Tab? = null) : Page {
        @Composable override fun Content(app: App) = Unit
    }

    private val chat = Fake("chat", Tab.Messaging)
    private val pages = TabbedPages()
    private fun open(tab: Tab) = pages.stack(tab).mapNotNull { (it.page as Fake?)?.name }

    @Test fun aNewPageCanAskAndTheThreadAnswerStaysAsideUntilReopened() {
        val edits = DraftEditStore()
        val pages = TabbedPages(onTopChanged = { edits.closeAnswer() })
        val answer = CardAnswer("dec_call", "v1", "called", "Called", "Call the shop", null)
        edits.openAnswer(answer)
        edits.setAnswerWords(answer.target, "Left a message")
        pages.open(Fake("profile"))
        assertEquals(null, edits.answer)
        pages.back()
        assertEquals(null, edits.answer)
        edits.openAnswer(answer)
        assertEquals("Left a message", edits.answerWords(answer.target))
    }

    @Test fun waitingForAPageEndsHoweverHeLeavesIt() = runBlocking {
        val asked = Fake("asked")
        for (leave in listOf<() -> Unit>({ pages.back() }, { pages.tap(Tab.Search) }, { pages.open(chat) }, { pages.closeAll() })) {
            val waiting = launch(start = CoroutineStart.UNDISPATCHED) { pages.openUntilLeft(asked) }
            Snapshot.sendApplyNotifications()
            yield()
            assertEquals(asked, pages.top.page)
            assertTrue(waiting.isActive)
            leave()
            Snapshot.sendApplyNotifications()
            withTimeout(1_000) { waiting.join() }
            pages.closeAll()
            pages.tap(Tab.Life)
        }
    }

    @Test fun searchFocusIsOnlyAReselectionAtRoot() {
        assertEquals(listOf(Tab.Life, Tab.Messaging, Tab.Search), Tab.entries.toList())
        pages.open(chat)
        assertEquals(TabReselectAction.None, pages.tap(Tab.Search))
        assertEquals(TabReselectAction.FocusSearch, pages.tap(Tab.Search))
        pages.open(Fake("project"))
        pages.tap(Tab.Messaging)
        assertEquals(listOf("project"), open(Tab.Search))
        assertEquals(chat, pages.top.page)
        pages.tap(Tab.Search)
        assertEquals(TabReselectAction.PoppedOverlays, pages.tap(Tab.Search))
        pages.back()
        assertEquals(Tab.Life, pages.selected)
        assertEquals(listOf("chat"), open(Tab.Messaging))
    }

    @Test fun eachTabKeepsItsOwnPagesAndEveryClosePathDropsWhatItNames() {
        pages.open(Fake("card"))
        pages.open(chat)
        assertEquals(Tab.Messaging, pages.selected)
        assertEquals(listOf("card"), open(Tab.Life))
        // A page opened from the chat is Messaging's.
        pages.open(Fake("file"))
        assertEquals(listOf("chat", "file"), open(Tab.Messaging))
        // A link into Life keeps Messaging's pages and replaces Life's.
        pages.replace(Fake("linked"))
        assertEquals(Tab.Life, pages.selected)
        assertEquals(listOf("linked"), open(Tab.Life))
        assertEquals(listOf("chat", "file"), open(Tab.Messaging))
        pages.closeAll()
        assertEquals(Tab.Life, pages.selected)
        Tab.entries.forEach { assertEquals(emptyList<String>(), open(it)) }
    }

    /** Paired again from Settings: the last pairing's pages close, Settings says how it goes. */
    @Test fun aPageKeptIsOpenedAgainOnlyIfItWasOpen() {
        val settings = Fake("settings")
        pages.open(Fake("card"))
        pages.closeAll(kept = settings)
        assertEquals(emptyList<String>(), open(Tab.Life))
        pages.tap(Tab.Messaging)
        pages.open(settings)
        pages.open(chat)
        pages.closeAll(kept = settings)
        assertEquals(listOf("settings"), open(Tab.Life))
        assertEquals(Tab.Life, pages.selected)
        assertEquals(emptyList<String>(), open(Tab.Messaging))
    }

    @Test fun aSecondTapOnTheTabHeIsOnClosesItsPages() {
        pages.open(Fake("card"))
        pages.tap(Tab.Messaging)
        assertEquals(listOf("card"), open(Tab.Life))
        pages.tap(Tab.Life)
        assertEquals(listOf("card"), open(Tab.Life))
        pages.tap(Tab.Life)
        assertEquals(emptyList<String>(), open(Tab.Life))
    }

    @Test fun backClosesThePageOnTopThenComesBackToLife() {
        pages.tap(Tab.Messaging)
        pages.open(Fake("card"))
        pages.back()
        assertEquals(Tab.Messaging, pages.selected)
        assertEquals(null, pages.top.page)
        pages.back()
        assertEquals(Tab.Life, pages.selected)
    }

    @Test fun aDoubleTapOpensAPageOnceAndTheSamePageOpenedLaterIsAnother() {
        pages.open(Fake("card"))
        val first = pages.top.id
        pages.open(Fake("card"))
        assertEquals(first, pages.top.id)
        pages.back()
        pages.open(Fake("card"))
        assertEquals(1, open(Tab.Life).size)
        assertEquals(false, first == pages.top.id)
    }

    @Test fun afterFiveMinutesAwayHeIsBackOnLifeUnlessALinkChoseATab() {
        pages.tap(Tab.Messaging)
        // Never away: nothing moves.
        pages.cameBack(0)
        assertEquals(Tab.Messaging, pages.selected)
        pages.wentAway(0)
        pages.cameBack(AWAY_LIMIT_MILLIS - 1)
        assertEquals(Tab.Messaging, pages.selected)
        pages.wentAway(0)
        pages.cameBack(AWAY_LIMIT_MILLIS)
        assertEquals(Tab.Life, pages.selected)
        // The system delivers a link before the app is back in front.
        pages.wentAway(0)
        pages.replace(chat)
        pages.cameBack(AWAY_LIMIT_MILLIS * 2)
        assertEquals(Tab.Messaging, pages.selected)
        // A tab he tapped before he left is no link.
        pages.tap(Tab.Messaging)
        pages.wentAway(0)
        pages.cameBack(AWAY_LIMIT_MILLIS * 2)
        assertEquals(Tab.Life, pages.selected)
    }

    /** What the thread shows counts as told only while he has it before him (`ToldStore`). */
    @Test fun onlyTheThreadItselfIsInFront() {
        assertEquals(true, pages.isThreadInFront)
        pages.open(Fake("card"))
        assertEquals(false, pages.isThreadInFront)
        pages.back()
        assertEquals(true, pages.isThreadInFront)
        pages.tap(Tab.Messaging)
        assertEquals(false, pages.isThreadInFront)
        pages.back()
        assertEquals(true, pages.isThreadInFront)
        pages.wentAway(0)
        assertEquals(false, pages.isThreadInFront)
        pages.cameBack(1)
        assertEquals(true, pages.isThreadInFront)
    }

    /** A tap on a notification: the thread, whatever he left open over it or beside it. */
    @Test fun theThreadsLinkBringsTheThreadInFront() {
        pages.open(Fake("card"))
        pages.open(chat)
        pages.wentAway(0)
        assertEquals(LinkAction.Screen(ScreenLink.Thread), LinkAction.of(ScreenLink.THREAD_LINK))
        pages.closeAll(Tab.Life)
        pages.cameBack(1)
        assertEquals(true, pages.isThreadInFront)
        assertEquals(listOf("chat"), open(Tab.Messaging))
    }

    @Test fun aBankCheckSpeedsUpSuccessfulForegroundReadsUntilItSettles() {
        assertEquals(5_000L, nextReadMillis(0, waitingForBank = true, following = true))
        assertEquals(5_000L, nextReadMillis(0, waitingForBank = true))
        assertEquals(1_000L, nextReadMillis(1, waitingForBank = true))
        assertEquals(10_000L, nextReadMillis(0, following = true))
        assertEquals(30_000L, nextReadMillis(0))
    }

    @Test fun aReadThatFailsIsTriedSoonerThenEveryThirtySeconds() =
        assertEquals(listOf(30L, 1, 2, 4, 8, 16, 30, 30), (0..7).map { nextReadMillis(it) / 1_000 })

    @Test fun onAWideWindowTheLastListStaysBesideThePageOverIt() {
        class Sheet(override val isList: Boolean) : Page {
            @androidx.compose.runtime.Composable override fun Content(app: com.ericedouard.life.App) {}
        }
        val pages = TabbedPages()
        fun beside() = listBeside(pages.stack(Tab.Life))
        assertEquals("the root alone", -1, beside())
        pages.open(Sheet(isList = true))
        assertEquals("the list itself opens beside the root", 0, beside())
        pages.open(Sheet(isList = false))
        assertEquals(1, beside())
        pages.open(Sheet(isList = false))
        assertEquals(1, beside())
    }
}
