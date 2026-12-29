package com.ericedouard.life.answers

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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

    @Test fun anAnswerWithNoPlanEndsOnSilence() = runBlocking {
        val silenced = book.perform("obs_1", tap = "tap-1") { emit ->
            emit(ActionEvent.Started)
            passSilence()
            until { !runningNow() }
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

    /** A silenced attempt still holds the card until its call closes, then a newer answer can run. */
    @Test fun aSilencedAnswerHoldsCardUntilItsCallClosesThenAllowsNewerAnswer() = runBlocking {
        val firstEnds = CompletableDeferred<Unit>()
        val first = async { book.performAnswer(send, "obs_1", "tap-1") { it(ActionEvent.Started); firstEnds.await() } }
        until { runningNow() }
        passSilence()
        until { !runningNow() }
        val refused = book.performAnswer(later, "obs_1", "tap-2") { fail("a second answer ran while first call was still open") }
        assertEquals(ActionState.Failed(ActionFailure.noAnswer), refused.outcome)
        assertEquals(send, book.runningAnswer("obs_1"))
        firstEnds.complete(Unit)
        assertEquals(ActionRuns.Run(ActionState.Failed(ActionFailure.noAnswer), isSilenced = true), first.await())
        assertNull(book.runningAnswer("obs_1"))
        val second = book.performAnswer(later, "obs_1", "tap-2") { it(ActionEvent.Started); it(success) }
        assertEquals(ActionRuns.Run(recorded), second)
        assertNull(book.runningAnswer("obs_1"))
    }

    /** A1/A2: Over 20 s of silence after a plan arrived stays running, then `confirmed` turns solid and green. */
    @Test fun silenceOverTwentySecondsAfterPlanAppliesConfirmed() = runBlocking {
        val slowSend = AnswerRequest("obs_slow", listOf("send"))
        val sentProof = ActionProof.Answered(decoded("""{"ref":"obs_slow","kind":"agent question","send":{"state":"sent"}}"""))
        val run = book.performAnswer(slowSend, "obs_slow", "tap-slow") { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Planned(listOf("handed", "confirmed"), 120.0, time))
            until { (book["obs_slow"] as? ActionState.Running)?.limit != null }
            time = time.plusSeconds(25)
            delay(15)
            assertTrue(book["obs_slow"]!!.isRunning && book.isStillWorking("obs_slow"))
            emit(ActionEvent.Passed("confirmed", time, mapOf("part" to "1", "of" to "1")))
            emit(ActionEvent.Succeeded(sentProof))
        }
        assertFalse(run.isSilenced)
        assertEquals(DraftDelivery.Sent, DraftDelivery.of(book["obs_slow"]!!))
    }

    /** A1/A2: Past the server limit, the open call still holds the card and applies a late `confirmed`. */
    @Test fun pastServerLimitHoldsCardAndAppliesLateConfirmed() = runBlocking {
        val lateSend = AnswerRequest("obs_late", listOf("send"))
        val lateLater = AnswerRequest.later("obs_late")
        val sentProof = ActionProof.Answered(decoded("""{"ref":"obs_late","kind":"agent question","send":{"state":"sent"}}"""))
        val release = CompletableDeferred<Unit>()
        val first = async {
            book.performAnswer(lateSend, "obs_late", "tap-late") { emit ->
                emit(ActionEvent.Started)
                emit(ActionEvent.Planned(listOf("handed", "confirmed"), 30.0, time))
                release.await()
                emit(ActionEvent.Passed("confirmed", time, mapOf("part" to "1", "of" to "1")))
                emit(ActionEvent.Succeeded(sentProof))
            }
        }
        until { (book["obs_late"] as? ActionState.Running)?.limit != null }
        time = time.plusSeconds(31)
        until { book["obs_late"]?.isRunning == false }
        book.performAnswer(lateLater, "obs_late", "tap-second") { fail("second answer must not start while call is open") }
        assertEquals(lateSend, book.runningAnswer("obs_late"))
        release.complete(Unit)
        val run = first.await()
        assertEquals(DraftDelivery.Sent, DraftDelivery.of(run.outcome))
        assertEquals(DraftDelivery.Sent, DraftDelivery.of(book["obs_late"]!!))
    }

    /** Android's own: a run cancelled midway ends as a dropped connection, never running for ever nor shown as done. */
    @Test fun aRunCancelledMidwayEndsAsDropped() = runBlocking {
        val run = launch { book.performAnswer(send, "obs_1", "tap-1") { it(ActionEvent.Started); awaitCancellation() } }
        until { runningNow() }
        run.cancel()
        run.join()
        val failure = (book["obs_1"] as ActionState.Failed).failure
        assertTrue(failure.isSameTap)
        assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(book["obs_1"]!!))
        assertNull(book.runningAnswer("obs_1"))
    }

    /** Finding 6: a plan without `limitSeconds` keeps the 20 s silence guard so a quiet stream never hangs forever. */
    @Test fun planWithoutLimitStillEndsAfterSilenceGuard() {
        val b = ActionBook<String>("a")
        b.begin("obs_nolimit", t0)
        b.apply(ActionEvent.Planned(listOf("recorded", "confirmed"), null, t0.plusSeconds(1)), "obs_nolimit", "a", t0.plusSeconds(1))
        assertFalse(b.endIfSilent("obs_nolimit", t0.plusSeconds(20)))
        assertTrue(b.endIfSilent("obs_nolimit", t0.plusSeconds(21)))
        assertFalse(b["obs_nolimit"]!!.isRunning)
    }

    /** Finding 2: all parts confirmed while the call is still open turns the bar `Done` immediately. */
    @Test fun allPartsConfirmedWhileRunningIsDone() {
        val state = ActionState.Running().applying(ActionEvent.Passed("confirmed", t0, mapOf("part" to "4", "of" to "4")))
        assertEquals(DraftBarState.Done, DraftBarState.of(state, tapped = "send", send = "send", isRedrafting = false))
    }

    /** Findings 1 & 3: `cardAnswer` persists after completion until `forgetAnswer`/`startOver`, and `trackRemainder`
     * keeps earlier confirmed bubbles solid across a remainder send and a second stop inside the remainder. */
    @Test fun cardAnswerPersistsAfterCompletionAndTracksRemainderOffset() = runBlocking {
        book.performAnswer(send, "obs_1", "tap-1") { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Failed(ActionFailure("Lost", isRetryAllowed = false, mayHaveHappened = true)))
        }
        assertNull(book.runningAnswer("obs_1"))
        assertEquals(send, book.cardAnswer("obs_1")?.request)
        assertEquals(
            DraftBarState.MayHaveGone,
            DraftBarState.of(book["obs_1"]!!, tapped = book.cardAnswer("obs_1")?.request?.options?.firstOrNull(), send = "send", isRedrafting = false),
        )

        book.forget("obs_1")
        book.forgetAnswer("obs_1")
        assertNull(book.cardAnswer("obs_1"))

        val rem1 = AnswerRequest("obs_rem1", listOf("send"), "v2")
        book.performAnswer(rem1, "obs_rem1", "tap-2", rootRef = "obs_1", rootVersion = "v1", priorConfirmed = 2) { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Passed("confirmed", time, mapOf("part" to "1", "of" to "2")))
            emit(
                ActionEvent.Failed(
                    ActionFailure(
                        "1 of 2 sent. Offline.",
                        isRetryAllowed = true,
                        stopped = AnswerResult.Stopped(1, 2, "obs_rem2", "v3", "Offline"),
                    ),
                ),
            )
        }
        val tracked = book.cardAnswer("obs_1", version = "v1")!!
        assertEquals("obs_rem1", tracked.activeRef)
        assertEquals(2, tracked.priorConfirmed)
        assertNull(book.cardAnswer("obs_1", version = "v2"))
        val delivery = DraftDelivery.of(book["obs_rem1"]!!).offset(tracked.priorConfirmed)
        assertEquals(DraftDelivery.PartlySent(3, 4), delivery)
        assertTrue(!delivery.isDrafted(0) && !delivery.isDrafted(1) && !delivery.isDrafted(2) && delivery.isDrafted(3))

        book.startOver("b")
        assertNull(book.cardAnswer("obs_1"))
    }

    /** Finding 2: `cardAnswers` belongs to `(ref, version)` and a fresh open read begun AFTER the answer finished
     * drops finished answers (Later returned, undo elsewhere, new version) while preserving running answers, reads
     * begun before finish, and "may have gone" for the same version. */
    @Test fun cardAnswerVersionScopingAndFreshReadReconciliation() = runBlocking {
        val sendV1 = AnswerRequest("obs_v", listOf("send"), "v1")
        // 1. v1 partly sent -> v2 opens clean with Send.
        book.performAnswer(sendV1, "obs_v", "t1") { emit ->
            emit(ActionEvent.Started)
            emit(
                ActionEvent.Failed(
                    ActionFailure(
                        "2 of 4 sent. Lena wrote since.",
                        isRetryAllowed = true,
                        stopped = AnswerResult.Stopped(2, 4, "obs_v_rem", "v1r", "Lena wrote since"),
                    ),
                ),
            )
        }
        assertNotNull(book.cardAnswer("obs_v", "v1"))
        assertNull(book.cardAnswer("obs_v", "v2"))
        val beforeFinish = time
        time = time.plusSeconds(2)
        book.reconcileOpenCards(listOf("obs_v" to "v2"), beforeFinish) { it }
        assertNotNull(book.cardAnswer("obs_v", "v1"))
        book.reconcileOpenCards(listOf("obs_v" to "v2"), time) { it }
        assertNull(book.cardAnswer("obs_v", "v1"))

        // 2. v1 may-have-gone -> v1 stays blocked even after a fresh read, while v2 can send cleanly.
        book.performAnswer(sendV1, "obs_v", "t2") { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Failed(ActionFailure("Lost", isRetryAllowed = false, mayHaveHappened = true)))
        }
        val beforeMayHaveGone = time
        time = time.plusSeconds(2)
        book.reconcileOpenCards(listOf("obs_v" to "v1"), time) { it }
        assertNotNull(book.cardAnswer("obs_v", "v1"))
        assertNull(book.cardAnswer("obs_v", "v2"))
        book.reconcileOpenCards(listOf("obs_v" to "v2"), beforeMayHaveGone) { it }
        assertNotNull(book.cardAnswer("obs_v", "v1"))
        book.reconcileOpenCards(listOf("obs_v" to "v2"), time) { it }
        assertNull(book.cardAnswer("obs_v", "v1"))

        // 3. Later returns with its buttons; undo elsewhere reopens cleanly and does not auto-close.
        val later = AnswerRequest.later("obs_later")
        book.performAnswer(later, "obs_later", "t3") { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Succeeded(ActionProof.Recorded))
        }
        assertNotNull(book.cardAnswer("obs_later", "v1"))
        val beforeLater = time
        time = time.plusSeconds(2)
        book.reconcileOpenCards(listOf("obs_later" to "v1"), beforeLater) { it }
        assertNotNull(book.cardAnswer("obs_later", "v1"))
        book.reconcileOpenCards(listOf("obs_later" to "v1"), time) { it }
        assertNull(book.cardAnswer("obs_later", "v1"))
        assertNull(book["obs_later"])

        // 4. Undo elsewhere on a succeeded answer clears both book and cardAnswers.
        val confirm = AnswerRequest("obs_undo", listOf("confirm"), "v1")
        book.performAnswer(confirm, "obs_undo", "t4") { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Succeeded(ActionProof.Recorded))
        }
        time = time.plusSeconds(2)
        book.reconcileOpenCards(listOf("obs_undo" to "v1"), time) { it }
        assertNull(book.cardAnswer("obs_undo", "v1"))
        assertNull(book["obs_undo"])
    }
}
