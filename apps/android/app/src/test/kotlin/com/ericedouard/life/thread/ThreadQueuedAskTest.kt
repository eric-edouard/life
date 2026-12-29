package com.ericedouard.life.thread

import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.hold
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Regression tests for Gap 126: queued follow-ups persist across restarts, never overtake waiting asks, and send once. */
class ThreadQueuedAskTest {
    private val kit = ThreadKit()

    @After fun stop() = kit.close()

    private fun then(vararg asks: ThreadKit.Ask.() -> Unit) {
        kit.script.clear()
        kit.script.addAll(asks)
    }

    @Test fun queuedAskSurvivesRestartDoesNotOvertakeWaitingAndSendsOnce() = kit.run { _ ->
        val started = CountDownLatch(1)
        val gate = CountDownLatch(1)
        then({
            started.countDown()
            gate.hold()
            reply(4, "First answer.")
        })

        // Launch 1: first ask stays in flight; user queues a follow-up behind it, then closes the app.
        val job1 = Job()
        val thread1 = kit.model(CoroutineScope(coroutineContext + job1))
        thread1.ask("First question")
        until("first ask started") { started.count == 0L }
        until("first ask working") { thread1.isWorking }

        val queuedId = thread1.queueAsk("Follow-up after restart")!!
        val queuedKey = thread1.queuedAsks.single().key
        assertEquals(listOf(queuedId), thread1.queuedAsks.map { it.id })
        job1.cancel()
        gate.countDown()

        // Launch 2: fresh ThreadModel over the same persisted AnswerRecords restores the queued ask.
        kit.clock = ThreadKit.at(180)
        kit.calls.clear()
        then({ reply(4, "First answer.") }, { reply(5, "Second answer.") })
        val job2 = Job()
        try {
            val restarted = kit.model(CoroutineScope(coroutineContext + job2))
            // Load persisted phone state while Life is unreachable so the earlier ask stays unsettled.
            kit.isAway = true
            restarted.refresh()
            kit.isAway = false
            assertEquals(listOf(queuedId), restarted.queuedAsks.map { it.id })
            assertEquals(queuedKey, restarted.queuedAsks.single().key)

            // Before the earlier ask settles, draining must not overtake it.
            restarted.drainNextQueuedAskIfIdle()
            assertEquals(listOf(queuedId), restarted.queuedAsks.map { it.id })
            assertTrue(kit.asks.isEmpty())

            // Refresh settles/flushes the earlier ask first, then drains the queued follow-up once with its persisted key.
            restarted.refresh()
            until("queued ask sent and answered") {
                restarted.queuedAsks.isEmpty() &&
                    restarted.entries.any { it.words == "Follow-up after restart" && it.phase == Phase.Answered }
            }
            assertEquals(listOf("First question", "Follow-up after restart"), kit.asks.map { it.arguments["words"]!!.jsonPrimitive.content })
            assertEquals(queuedKey, kit.asks[1].key)
            // Life hears when he wrote it, not when it left.
            assertEquals(ThreadKit.at(0).toString(), kit.asks[1].arguments["wroteAt"]!!.jsonPrimitive.content)
        } finally {
            job2.cancel()
        }

        // Launch 3: another restart must not restore or resend the drained queued ask.
        val job3 = Job()
        try {
            val afterDrain = kit.model(CoroutineScope(coroutineContext + job3))
            afterDrain.refresh()
            assertTrue(afterDrain.queuedAsks.isEmpty())
        } finally {
            job3.cancel()
        }
    }

    @Test fun cancelAndEditUpdatePersistedQueue() = kit.run { _ ->
        val started = CountDownLatch(1)
        val gate = CountDownLatch(1)
        then({
            started.countDown()
            gate.hold()
            reply(4, "Done.")
        })
        val job1 = Job()
        val thread = kit.model(CoroutineScope(coroutineContext + job1))
        thread.ask("Busy")
        until("ask started") { started.count == 0L }
        until("busy") { thread.isWorking }

        val first = thread.queueAsk("Edit me")!!
        val second = thread.queueAsk("Drop me")!!
        assertEquals(2, thread.queuedAsks.size)

        val edited = thread.takeQueuedAskForEdit(first)
        assertEquals("Edit me", edited?.words)
        thread.cancelQueuedAsk(second)
        assertTrue(thread.queuedAsks.isEmpty())
        job1.cancel()
        gate.countDown()

        val job2 = Job()
        try {
            val restarted = kit.model(CoroutineScope(coroutineContext + job2))
            restarted.refresh()
            assertTrue(restarted.queuedAsks.isEmpty())
        } finally {
            job2.cancel()
        }
    }

    @Test fun threadBottomIndexAccountsForQueuedRows() {
        assertEquals(1, threadBottomIndex(lineCount = 0, hasPeopleRow = false, queuedCount = 1))
        assertEquals(2, threadBottomIndex(lineCount = 0, hasPeopleRow = false, queuedCount = 2))
        assertEquals(5, threadBottomIndex(lineCount = 3, hasPeopleRow = false, queuedCount = 2))
        assertEquals(6, threadBottomIndex(lineCount = 3, hasPeopleRow = true, queuedCount = 2))
    }
}
