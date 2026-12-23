package com.ericedouard.life.answers

import com.ericedouard.life.answers.AnswerQueue.Catchup
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's queue cases of `LifeActionsTests` and `ThreadRequestsTests`. */
class AnswerQueueTest {
    private val records = MemoryRecords()
    private fun queue(records: AnswerRecords = this.records) = AnswerQueue(records) { t0 }
    private fun AnswerQueue.refs() = entries.value.map { it.request.ref }
    private fun done(ref: String) = AnswerRequest(ref, listOf("done"))
    private fun AnswerQueue.add(vararg refs: String, pairing: String = "a") = refs.forEach { add(done(it), "k-$it", pairing) }
    private val notNow = ActionState.Failed(ActionFailure("Not now", isRetryAllowed = true))

    @Test fun aQueueHoldsOneAnswerPerAskInOrderAndAReplacementTakesItsPlace() {
        val queue = queue()
        queue.add(done("a"), "k1", "a")
        queue.add(done("b"), "k2", "a")
        queue.add(AnswerRequest.later("a"), "k3", "a")
        assertEquals(listOf("b", "a"), queue.refs())
        assertEquals(listOf("k2", "k3"), queue.entries.value.map { it.key })
        assertEquals(listOf("later"), queue["a"]!!.request.options)
        queue.cancel("b")
        assertTrue(queue.holds("a") && !queue.holds("b"))
    }

    @Test fun aQueueReplayedAfterACrashSendsEachAnswerOnceWithItsOwnKey() = runBlocking {
        queue().add("a", "b")
        // Kept on disk and read back, as a crash leaves it.
        val kept = queue()
        val sent = mutableListOf<String>()
        repeat(2) { kept.flush("a") { sent += it.key; recorded } }
        assertEquals(listOf("k-a", "k-b"), sent)
        assertTrue(kept.entries.value.isEmpty())
        assertTrue(queue().entries.value.isEmpty())
    }

    /** One for another Life is dropped unsent, one that failed with nothing done stays, and what went is said once. */
    @Test fun aFlushSendsEachKeptAnswerToItsLifeOnceAndSaysWhatWent() = runBlocking {
        val queue = queue()
        queue.add("a")
        queue.add("b", pairing = "b")
        queue.add("c")
        assertEquals(listOf("a", "b", "c"), queue().refs())
        val sent = mutableListOf<String>()
        queue.flush("a") { sent += it.request.ref; if (it.request.ref == "a") recorded else notNow }
        assertEquals(listOf("a", "c"), sent)
        assertEquals(listOf("c"), queue.refs())
        assertEquals(Catchup(sent = 1, dropped = 1), queue.caughtUp.value)
        assertEquals(listOf("c"), queue().refs())
        queue.saidCaughtUp()
        assertNull(queue.caughtUp.value)
    }

    @Test fun cancelingAQueuedAnswerRemovesItAndPersists() {
        val queue = queue()
        queue.add("a", "b")
        assertEquals(done("a"), queue["a"]?.request)
        queue.cancel("a")
        assertNull(queue["a"])
        assertEquals(listOf("b"), queue.refs())
        assertEquals(listOf("b"), queue().refs())
    }

    /** The one on its way cannot be taken back; a later one cancelled, or replaced, never goes as it was. */
    @Test fun cancelingQueuedAnswerDuringReconnectFlushPreventsSend() = runBlocking {
        val queue = queue()
        queue.add("a", "b", "c")
        val sent = mutableListOf<String>()
        queue.flush("a") {
            sent += it.request.ref
            assertTrue(queue.isSaving("a"))
            queue.cancel("a")
            assertTrue(queue.holds("a"))
            queue.cancel("b")
            queue.add(AnswerRequest("c", listOf("not-yet")), "k-new", "a")
            recorded
        }
        assertEquals(listOf("a"), sent)
        assertTrue(queue.savingRefs.value.isEmpty())
        assertEquals(listOf("c"), queue.refs())
        assertEquals(listOf("not-yet"), queue["c"]!!.request.options)
        assertEquals(listOf("c"), queue().refs())
    }

    @Test fun flushRunningKeepsSavingStateAndRetryableFailureAllowsCancel() = runBlocking {
        val queue = queue()
        queue.add("a", "b")
        queue.flush("a") { if (it.request.ref == "a") ActionState.Running() else failed(CallError.Unreachable) }
        assertTrue(queue.holds("a") && queue.isSaving("a"))
        queue.cancel("a")
        assertTrue(queue.holds("a"))
        assertTrue(queue.holds("b") && !queue.isSaving("b"))
        queue.cancel("b")
        assertEquals(listOf("a"), queue().refs())
        queue.flush("a") { recorded }
        assertFalse(queue.holds("a") || queue.isSaving("a"))
    }

    @Test fun flushRetainsQueuedEntryWhenCardIsBusy() = runBlocking {
        val queue = queue()
        queue.add("busy_card")
        queue.flush("a") { ActionState.Running() }
        assertEquals(listOf("busy_card"), queue.refs())
        assertNull(queue.caughtUp.value)
    }

    @Test fun startingOverForgetsEveryAskAndAnswer() {
        val queue = queue()
        queue.add("a")
        queue.startOver("b")
        assertTrue(queue.entries.value.isEmpty() && queue.caughtUp.value == null && queue().entries.value.isEmpty())
    }

    @Test fun aFlushStopsWhenThePairingChangesUnderIt() = runBlocking {
        val queue = queue()
        queue.add("a", "b")
        val sent = mutableListOf<String>()
        queue.flush("a") {
            sent += it.request.ref
            queue.startOver("b")
            queue.add("new", pairing = "b")
            recorded
        }
        assertEquals(listOf("a"), sent)
        assertEquals(listOf("new"), queue.refs())
        assertNull(queue.caughtUp.value)
    }

    @Test fun aColdStartFlushRefusesQueuedAnswersFromAnotherClientAtTheSameOrigin() = runBlocking {
        queue().add("old_card")
        val relaunched = queue()
        relaunched.flush("b") { throw AssertionError("sent to another Life") }
        assertTrue(relaunched.entries.value.isEmpty())
        assertEquals(Catchup(sent = 0, dropped = 1), relaunched.caughtUp.value)

        // Later goes round a cold start as it was; a change of a draft is never kept, nor an Undo.
        val before = queue()
        before.add(AnswerRequest.later("later_card"), "k1", "a")
        before.add(AnswerRequest.revising("revise_card", "Make it warmer"), "k2", "a")
        before.add(AnswerRequest.undoing("undo_card"), "k3", "a")
        val replayed = mutableListOf<AnswerRequest>()
        queue().flush("a") { replayed += it.request; recorded }
        assertEquals(listOf(AnswerRequest.later("later_card")), replayed)
    }

    @Test fun aLaterPastItsOwnTimeIsDroppedUnsent() = runBlocking {
        val queue = queue()
        queue.add(AnswerRequest.later("a").copy(until = t0.minusSeconds(1).toString()), "k1", "a")
        queue.flush("a") { throw AssertionError("sent too late") }
        assertEquals(Catchup(sent = 0, dropped = 1), queue.caughtUp.value)
    }

    /** Android's own: an entry it cannot read is dropped alone, and one claiming his check passed is never taken back up. */
    @Test fun whatDiskHoldsIsReadEntryByEntryAndNeverCarriesAProof() {
        queue().add("a")
        val good = records.held.getValue("queued_answers").removeSurrounding("[", "]")
        val proven = good.replace("\"ref\":\"a\"", "\"ref\":\"b\",\"ownerVerified\":true")
        records.held["queued_answers"] = "[{\"odd\":1},$proven,$good]"
        assertEquals(listOf("a"), queue().refs())
        records.held["queued_answers"] = "not json"
        assertTrue(queue().refs().isEmpty())
    }
}
