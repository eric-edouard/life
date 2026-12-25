package com.ericedouard.life.answers

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for hand-editing drafts and `MatterHoldLease` (Order T5: `BubbleCardsTests`, A154–A162, A263). */
class DraftEditAndLeaseTest {
    private val scope = CoroutineScope(Dispatchers.Unconfined + SupervisorJob())
    private var pairing: String? = "mac-1"
    private val holds = mutableListOf<Pair<String, Boolean>>()

    private fun lease(hold: suspend (String, Boolean) -> Boolean = { matter, isHis ->
        holds += matter to isHis
        true
    }) = MatterHoldLease(scope = scope, hold = hold, pairing = { pairing })

    private fun store(holder: MatterHoldLease? = lease()) = DraftEditStore(lease = holder, pairing = { pairing })

    private fun byHand(
        ref: String = "dec_1",
        original: List<String> = listOf("A", "B"),
        matter: String? = null,
        cardVersion: String? = "v1",
        bubble: Int = 0,
    ) = DraftEdit(ref = ref, title = "Reply", matter = matter, original = original, cardVersion = cardVersion, bubble = bubble)

    @After
    fun tearDown() {
        scope.cancel()
    }

    @Test
    fun bubbleSwitchingKeepsEditsAndCommitsOnlyChangedInOneCall() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("Hi Mai", "On my way", "5 min")))
        assertEquals("Hi Mai", edits.activeWords())

        edits.setWords("Hi Mai!")
        edits.selectBubble(2)
        assertEquals("5 min", edits.activeWords())
        assertEquals(2, edits.activeEdit()?.bubble)

        edits.setWords("10 min ")
        assertEquals(listOf("Hi Mai!", "On my way", "10 min "), edits.editedWords("dec_1", "v1"))

        val submission = edits.commit()
        assertNotNull(submission)
        assertEquals(
            AnswerRequest.editing(
                "dec_1",
                listOf(AnswerRequest.Edit.Bubble(0, "Hi Mai!"), AnswerRequest.Edit.Bubble(2, "10 min")),
                "v1",
            ),
            submission?.toAnswerRequest(),
        )
        assertTrue(submission?.toAnswerRequest()?.options.orEmpty().isEmpty())
    }

    @Test
    fun unchangedDoneClosesEditorAndReleasesLease() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A", "B"), matter = "mat_1"))
        assertEquals(listOf("mat_1" to true), holds)

        assertNull(edits.commit())
        assertFalse(edits.isEditing("dec_1"))
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)
    }

    @Test
    fun emptiedBubbleBlocksDoneAndRestoresOnSwitch() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A", "B")))
        edits.setWords("   ")

        assertEquals(false, edits.captureSubmission()?.isComplete)
        assertNull(edits.commit())

        edits.selectBubble(1)
        assertEquals(listOf("A", "B"), edits.captureSubmission()?.words)
    }

    @Test
    fun undoBubbleRestoresOnlyActiveAndReleasesLeaseWhenAllClean() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A", "B"), matter = "mat_1"))
        edits.setWords("A!")
        edits.undoBubble()
        assertNull(edits.activeEdit())
        assertNull(edits.editedWords("dec_1", "v1"))
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)

        holds.clear()
        edits.begin(byHand("dec_1", listOf("A", "B"), matter = "mat_1"))
        edits.setWords("A!")
        edits.selectBubble(1)
        edits.setWords("B!")
        edits.undoBubble()

        assertEquals(listOf("A!", "B"), edits.captureSubmission()?.words)
        assertEquals(listOf(0), edits.captureSubmission()?.changed)
        assertEquals(listOf("mat_1" to true), holds)
    }

    @Test
    fun savedWordsStandUntilNewVersionArrivesAndDoNotLeakOntoV2() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A", "B"), bubble = 1))
        edits.setWords("B!")
        edits.commit()

        assertEquals(listOf("A", "B!"), edits.editedWords("dec_1", "v1"))
        assertTrue(edits.isSavingEdit("dec_1", "v1"))
        assertNull(edits.editedWords("dec_1", "v2"))
        assertFalse(edits.isSavingEdit("dec_1", "v2"))

        edits.saveSettled("dec_1", isTaken = false)
        assertFalse(edits.isSavingEdit("dec_1", "v1"))
        assertEquals("B!", edits.activeWords())
        assertEquals(1, edits.activeEdit()?.bubble)

        edits.commit()
        edits.saveSettled("dec_1", isTaken = true, madeVersion = "v2")
        assertTrue(edits.isSavingEdit("dec_1", "v1"))
        edits.draftShown("dec_1", listOf("A", "B!"), "v2")
        assertFalse(edits.isSavingEdit("dec_1", "v1"))
        assertNull(edits.editedWords("dec_1", "v2"))
    }

    @Test
    fun newServerVersionNeverOverwritesWordsBeingTyped() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A", "B"), cardVersion = "v1"))
        edits.setWords("Owner A")

        edits.draftShown("dec_1", listOf("Server A", "Server B"), "v2")
        val submission = edits.captureSubmission()
        assertNotNull(submission)
        assertEquals("v2", submission?.edit?.cardVersion)
        assertEquals(listOf("Owner A", "Server B"), submission?.words)
        assertEquals(
            AnswerRequest.editing("dec_1", listOf(AnswerRequest.Edit.Bubble(0, "Owner A")), "v2"),
            submission?.toAnswerRequest(),
        )
    }

    @Test
    fun switchingBetweenDraftsPreservesEachDraftWords() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("One"), matter = "mat_1"))
        edits.setWords("One edited")

        edits.begin(byHand("dec_2", listOf("Two"), matter = "mat_2"))
        edits.setWords("Two edited")

        assertEquals(listOf("mat_1" to true, "mat_1" to false, "mat_2" to true), holds)
        edits.begin(byHand("dec_1", listOf("One"), matter = "mat_1"))
        assertEquals("One edited", edits.activeWords())
    }

    @Test
    fun discardSetAsideAndForgetBehavior() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        edits.setWords("A edited")

        edits.setAside("dec_1")
        assertNull(edits.activeEdit())
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)

        // Undo reopens with owner's words intact.
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        assertEquals("A edited", edits.activeWords())

        // Permanent forget drops them and releases lease.
        edits.forget("dec_1")
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        assertEquals("A", edits.activeWords())
    }

    @Test
    fun saveFailureAfterStartOverOrForgetNeverRevivesEdits() {
        val edits = store()
        edits.begin(byHand("dec_1", listOf("A")))
        edits.setWords("A!")
        edits.commit()
        edits.startOver()
        edits.saveSettled("dec_1", isTaken = false)
        assertNull(edits.activeEdit())
        assertNull(edits.editedWords("dec_1", "v1"))

        edits.begin(byHand("dec_1", listOf("A")))
        edits.setWords("A!")
        edits.commit()
        edits.forget("dec_1")
        edits.saveSettled("dec_1", isTaken = false)
        assertNull(edits.activeEdit())
        assertNull(edits.editedWords("dec_1", "v1"))
    }

    @Test
    fun editDraftUsesAnswersWithoutQueuingAndNeverSends() = runBlocking {
        val call = ScriptedCall({ fixture("answer_request_for_owner_edited.json") })
        val answers = Answers(
            call, MemoryRecords(), { pairing }, scope,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled },
            now = { t0 }, pause = {},
        )
        val request = AnswerRequest.editing("dec_000000000001", listOf(AnswerRequest.Edit.Bubble(0, "Updated")), "v1")
        val state = answers.editDraft(request)
        assertTrue(state is ActionState.Succeeded)
        assertEquals(AnswerResult.EditedCard("dec_000000000001", "0000000000000001"), state.result?.editedCard)
        assertEquals(1, call.requests.size)
        assertTrue(call.requests.single().options.isEmpty())

        answers.lost()
        val offline = answers.editDraft(request)
        assertTrue(offline is ActionState.Failed)
        assertEquals(1, call.requests.size)
    }

    @Test
    fun answerResultDecodesEditedFixture() {
        val result: AnswerResult = decoded(fixture("answer_request_for_owner_edited.json"))
        assertEquals("edited", result.kind)
        assertEquals(AnswerResult.EditedCard("dec_000000000001", "0000000000000001"), result.editedCard)
    }

    @Test
    fun matterHoldLeaseReleasesOnEveryExit() {
        val holder = lease()
        val edits = store(holder)

        // Done
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        edits.setWords("A!")
        assertNotNull(edits.commit())
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)

        // ✕ (cancel bubble)
        holds.clear()
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        edits.setWords("A!")
        edits.undoBubble()
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)

        // Back / leave screen
        holds.clear()
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        edits.setWords("A!")
        edits.cancel()
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)

        // Leaving app (ON_STOP)
        holds.clear()
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        edits.setWords("A!")
        edits.onBackground()
        assertEquals(listOf("mat_1" to true, "mat_1" to false), holds)
        assertNull(edits.activeEdit())

        // Reopening keeps words set aside by background
        edits.begin(byHand("dec_1", listOf("A"), matter = "mat_1"))
        assertEquals("A!", edits.activeWords())

        // New pairing drops edits and clears lease
        edits.startOver()
        assertNull(edits.activeEdit())
        assertFalse(holder.isTaking("mat_1"))
    }

    @Test
    fun matterHoldLeaseSingleTakeAndHandBackAndWaitsForInFlightHandBack() = runBlocking {
        val handBackGate = CompletableDeferred<Unit>()
        var takeCalls = 0
        var handBackCalls = 0
        val holder = lease { _, isHis ->
            if (isHis) {
                takeCalls++
            } else {
                handBackCalls++
                handBackGate.await()
            }
            true
        }

        val firstTake = holder.take("mat_1", "mac-1") { true }
        val reused = holder.reuse("mat_1", "mac-1")
        assertEquals(firstTake.token, reused?.token)
        assertEquals(1, takeCalls)

        // Keep clears without handing back.
        holder.keep("mat_1", firstTake.token)
        assertFalse(holder.isTaking("mat_1"))
        assertEquals(0, handBackCalls)

        // Two concurrent handBacks send only one.
        val job1 = scope.launch { holder.handBack("mat_1") }
        val job2 = scope.launch { holder.handBack("mat_1") }
        assertEquals(1, handBackCalls)

        // New take waits for in-flight handBack and aborts if no longer wanted.
        var stillWanted = false
        val waitingTake = holder.take("mat_1", "mac-1") { stillWanted }
        assertEquals(1, takeCalls)

        var waiterReleased = false
        val waiter = scope.launch {
            holder.waitForHandBack("mat_1")
            waiterReleased = true
        }
        assertFalse(waiterReleased)

        handBackGate.complete(Unit)
        job1.join()
        job2.join()
        waiter.join()
        assertTrue(waiterReleased)
        assertFalse(waitingTake.task.await())
        assertEquals(1, takeCalls)
    }

    @Test
    fun matterHoldLeaseStartOverWakesWaiters() = runBlocking {
        val handBackGate = CompletableDeferred<Unit>()
        val holder = lease { _, isHis ->
            if (!isHis) handBackGate.await()
            true
        }
        val handBackJob = scope.launch { holder.handBack("mat_1") }
        var waiterDone = false
        val waiter = scope.launch {
            holder.waitForHandBack("mat_1")
            waiterDone = true
        }
        assertFalse(waiterDone)
        holder.startOver()
        waiter.join()
        handBackJob.cancel()
        assertTrue(waiterDone)
    }
}
