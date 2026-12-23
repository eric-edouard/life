package com.ericedouard.life.pendant

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkKeeperTest {
    private var opened = 0
    private var closed = 0
    private val pauses = mutableListOf<Long>()
    private val states = mutableListOf<LinkState>()

    /** Serves each link in turn with the next of `turns`; stopped once they are all done. */
    private fun hold(vararg turns: suspend (settled: () -> Unit) -> Unit) = runBlocking {
        val left = ArrayDeque(turns.toList())
        val keeper = LinkKeeper(
            open = { opened++; AutoCloseable { closed++ } },
            serve = { _, settled -> left.removeFirst()(settled) },
            report = { states += it },
            pause = { pauses += it; if (left.isEmpty()) throw Stopped() },
        )
        runCatching { keeper.hold() }.exceptionOrNull().let { assertTrue("$it", it is Stopped) }
        assertEquals("every link is let go of", opened, closed)
    }

    @Test fun aServedLinkIsLetGoOfUntilTheNextCopy() {
        hold({ it() }, { it() })
        assertEquals(List(2) { LinkKeeper.COPY_EVERY_MILLIS }, pauses)
        assertEquals(listOf(LinkState.Waiting, LinkState.LetGo, LinkState.Waiting, LinkState.LetGo), states)
    }

    /** At the edge of range every link copies, then drops. */
    @Test fun aLinkThatCopiesThenDropsWaitsLongerEachTime() {
        hold({ it(); throw LinkLost() }, { it(); throw LinkLost() }, { it(); throw LinkLost() })
        assertEquals(listOf(2_000L, 4_000L, 8_000L), pauses)
    }

    @Test fun aLinkThatHeldIsOpenedAgainAtOnce() {
        hold({ throw LinkLost() }, { it(); throw LinkLost() }, { it(); it(); throw LinkLost() })
        assertEquals(listOf(2_000L, 4_000L, 2_000L), pauses)
    }

    @Test fun failuresInARowWaitLongerUpToACopysPause() {
        hold(*Array<suspend (() -> Unit) -> Unit>(12) { { throw LinkLost() } })
        assertEquals(listOf(2_000L, 4_000L, 8_000L), pauses.take(3))
        assertEquals(LinkKeeper.COPY_EVERY_MILLIS, pauses.last())
    }

    @Test fun anOmiThatDoesNotAnswerIsAFailureNotAStop() {
        hold({ withTimeout(1) { delay(1_000) } }, { it() })
        assertEquals(listOf(LinkKeeper.RETRY_MILLIS, LinkKeeper.COPY_EVERY_MILLIS), pauses)
    }

    private class Stopped : Error()
}
