package com.ericedouard.life.answers

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.Instant

/** The iPhone's `ActionRunsTests`. */
class ActionRunsTest {
    private var time = Instant.EPOCH
    private val traces = mutableListOf<ActionRuns.Trace<String>>()
    private val book = ActionRuns("a", { time }, traces::add, beat = { delay(2) })
    private val send = AnswerRequest("obs_1", listOf("send"))
    private val later = AnswerRequest.later("obs_1")
    private val laterDone = ActionProof.Answered(decoded("""{"ref":"obs_1","kind":"agent question","changed":{"answer":"later"}}"""))
    private val success = ActionEvent.Succeeded(ActionProof.Recorded)

    private fun passSilence() { time = time.plus(MacSilence.NO_ANSWER_AFTER).plusSeconds(1) }
    private suspend fun until(what: () -> Boolean) { while (!what()) delay(1) }
    private fun runningNow() = book["obs_1"]?.isRunning == true

    @Test fun anActionAppliesItsEventsInOrderAndIsTracedOnce() = runBlocking {
        var succeeded = 0
        val run = book.perform("matter:m1", succeeded = { succeeded += 1 }) { emit ->
            emit(ActionEvent.Started)
            assertFalse(book.perform("matter:m1") { fail("a second tap ran") }.isSilenced)
            emit(success)
        }
        assertEquals(ActionRuns.Run(recorded), run)
        assertEquals(1, succeeded)
        assertEquals(recorded, book["matter:m1"])
        assertEquals(listOf("matter:m1"), traces.map { it.key })
    }

    @Test fun anAnswerEndsOnTheMacsSilenceAndItsLateEventsApplyNothing() = runBlocking {
        val silenced = book.perform("obs_1", tap = "tap-1") { emit ->
            emit(ActionEvent.Started)
            passSilence()
            until { !runningNow() }
            emit(success)
        }
        assertTrue(silenced.isSilenced)
        assertEquals(MacSilence.NO_ANSWER, (book["obs_1"] as ActionState.Failed).failure.reason)
        assertEquals(silenced.outcome, book["obs_1"])
        assertEquals(listOf("tap-1"), traces.map { it.tap })
        // An action with no tap never ends on silence.
        val quiet = book.perform("matter:m1") { emit ->
            emit(ActionEvent.Started)
            passSilence()
            delay(20)
            emit(success)
        }
        assertEquals(ActionRuns.Run(recorded), quiet)
        assertEquals(recorded, book["matter:m1"])
    }

    @Test fun theRunningAnswerIsKnownWhileItRunsWithinItsPairing() = runBlocking {
        book.performAnswer(send, "obs_1", "tap-1") { emit ->
            emit(ActionEvent.Started)
            assertEquals(send, book.runningAnswer("obs_1"))
            emit(success)
        }
        assertNull(book.runningAnswer("obs_1"))
        book.performAnswer(send, "obs_1", "tap-2") { emit ->
            emit(ActionEvent.Started)
            book.startOver("b")
            emit(success)
        }
        assertEquals("b", book.pairing)
        assertNull(book["obs_1"])
        assertNull(book.runningAnswer("obs_1"))
        // The run begun under the earlier pairing traces nothing at its end.
        assertEquals(listOf("tap-1"), traces.map { it.tap })
    }

    @Test fun aSecondAnswerOnARunningCardIsIgnored() = runBlocking {
        book.performAnswer(send, "obs_1", "tap-1") { emit ->
            emit(ActionEvent.Started)
            val again = book.performAnswer(later, "obs_1", "tap-2") { fail("a second answer ran") }
            assertTrue(!again.isSilenced && again.outcome.isRunning)
            assertEquals(send, book.runningAnswer("obs_1"))
            emit(success)
        }
        assertNull(book.runningAnswer("obs_1"))
    }

    @Test fun aSilencedAnswersLateEndLeavesANewerAnswerRunning() = runBlocking {
        val (firstEnds, secondEnds) = CompletableDeferred<Unit>() to CompletableDeferred<Unit>()
        val first = async { book.performAnswer(send, "obs_1", "tap-1") { it(ActionEvent.Started); firstEnds.await() } }
        until { runningNow() }
        passSilence()
        until { !runningNow() }
        val second = async { book.performAnswer(later, "obs_1", "tap-2") { it(ActionEvent.Started); secondEnds.await(); it(success) } }
        until { book.runningAnswer("obs_1") == later }
        firstEnds.complete(Unit)
        assertEquals(ActionRuns.Run(ActionState.Failed(ActionFailure.noAnswer), isSilenced = true), first.await())
        assertEquals(later, book.runningAnswer("obs_1"))
        secondEnds.complete(Unit)
        assertEquals(ActionRuns.Run(recorded), second.await())
        assertNull(book.runningAnswer("obs_1"))
    }

    /** A late completion after the silence keeps its own outcome even after a retry on the same key succeeded. */
    @Test fun aSilencedImmediateSendFinishingAfterARetrySucceededKeepsItsOwnOutcome() = runBlocking {
        val firstEnds = CompletableDeferred<Unit>()
        val first = async {
            book.performAnswer(send, "obs_1", "tap-1") { it(ActionEvent.Started); firstEnds.await(); it(ActionEvent.Succeeded(laterDone)) }
        }
        until { runningNow() }
        passSilence()
        until { !runningNow() }
        val retry = book.performAnswer(later, "obs_1", "tap-2") { it(ActionEvent.Started); it(ActionEvent.Succeeded(laterDone)) }
        assertEquals(ActionRuns.Run(ActionState.Succeeded(laterDone)), retry)
        firstEnds.complete(Unit)
        val silenced = first.await()
        assertEquals(ActionRuns.Run(ActionState.Failed(ActionFailure.noAnswer), isSilenced = true), silenced)
        assertFalse(silenced.outcome.isConfirmed(isSend = true))
    }

    /** So a flush neither counts it as sent nor drops the answer it holds. */
    @Test fun aSilencedQueuedFlushFinishingAfterARetrySucceededKeepsItsOwnOutcome() = runBlocking {
        val queue = AnswerQueue(MemoryRecords()) { time }
        queue.add(send, "tap-1", "a")
        val flushEnds = CompletableDeferred<Unit>()
        val flush = launch {
            queue.flush("a") { entry ->
                book.performAnswer(entry.request, "obs_1", entry.key) { it(ActionEvent.Started); flushEnds.await() }.outcome
            }
        }
        until { runningNow() }
        passSilence()
        until { !runningNow() }
        book.performAnswer(later, "obs_1", "tap-3") { it(ActionEvent.Started); it(ActionEvent.Succeeded(laterDone)) }
        flushEnds.complete(Unit)
        flush.join()
        assertNull(queue.caughtUp.value)
        assertTrue(queue.holds("obs_1"))
    }

    /** Android's own: a run cancelled midway ends as a dropped connection, never running for ever nor shown as done. */
    @Test fun aRunCancelledMidwayEndsAsDropped() = runBlocking {
        val run = launch { book.performAnswer(send, "obs_1", "tap-1") { it(ActionEvent.Started); awaitCancellation() } }
        until { runningNow() }
        run.cancel()
        run.join()
        val failure = (book["obs_1"] as ActionState.Failed).failure
        assertTrue(failure.isSameTap)
        assertEquals(DraftDelivery.MayHaveGone, DraftDelivery.of(book["obs_1"]!!))
        assertNull(book.runningAnswer("obs_1"))
    }
}
