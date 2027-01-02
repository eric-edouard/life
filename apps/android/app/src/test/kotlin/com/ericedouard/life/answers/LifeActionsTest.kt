package com.ericedouard.life.answers

import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** The iPhone's `LifeActionsTests`. */
class LifeActionsTest {
    private val request = AnswerRequest("dec_000000000001", listOf("send"))
    private val sent = fixture("answer_request_for_owner_sent.json")

    /** Runs one answer and gives the state its events add up to. */
    private fun run(
        call: AnswerCall, request: AnswerRequest = this.request, key: String = "tap-1", isPaired: () -> Boolean = { true },
    ): ActionState {
        var state: ActionState = ActionState.Idle
        runBlocking { LifeActions(call, { t0 }, pause = {}).answer(request, key, "a", isPaired) { state = state.applying(it) } }
        return state
    }

    private fun failure(state: ActionState) = (state as ActionState.Failed).failure

    @Test fun aSentAnswerSucceedsWithItsStepsAsTheyStreamed() {
        val state = run(ScriptedCall({ progress ->
            progress("""{"plan":["recorded","handed","confirmed"],"limitSeconds":45}""")
            progress("""{"step":"recorded","at":"2026-11-18T10:00:01.000Z"}""")
            progress("""{"step":"handed","at":"2026-11-18T10:00:02.000Z"}""")
            sent
        }))
        assertEquals(AnswerResult.SendState.SENT, state.result?.send?.state)
        assertEquals(listOf("recorded", "handed", "confirmed"), state.steps.map { it.id })
        assertEquals(listOf(true, true, false), state.steps.map { it.passedAt != null })
    }

    @Test fun hisHandEditGoesAloneAndSucceedsWithTheNewCard() {
        val call = ScriptedCall({ """{"kind":"edited","ref":"dec_b"}""" })
        val state = run(call, AnswerRequest.editing("dec_a", listOf(AnswerRequest.Edit.Bubble(0, "See you Friday"))))
        assertEquals("dec_b", state.result?.ref)
        val went = call.requests.single()
        assertEquals(listOf(AnswerRequest.Edit.Bubble(0, "See you Friday")), went.edit?.bubbles)
        assertTrue(went.options.isEmpty() && went.note == null)
    }

    @Test fun aNotSentAnswerFailsAndItsNextTapIsAFreshOne() {
        val failure = failure(run(ScriptedCall({ fixture("answer_request_for_owner_not_sent.json") })))
        assertTrue(failure.reason, failure.reason.startsWith("Not sent: someone wrote"))
        assertTrue(failure.isRetryAllowed)
        // Life decided: the next tap is a new one, so a new key.
        assertFalse(failure.isSameTap)
        assertFalse(failure.mayHaveHappened)
    }

    @Test fun aNotSentBecauseSomeoneWroteCarriesTheMessageLifeNamed() {
        val text = fixture("answer_request_for_owner_not_sent.json")
        val named = text.replace(
            "\"wrote\": null", """"wrote": {"at": "2026-11-18T09:52:00.000Z", "by": "Kit Moreau", "text": "Can you post it instead?"}""",
        )
        assertNotEquals(text, named)
        val wrote = failure(run(ScriptedCall({ named }))).wrote
        assertEquals("Kit Moreau", wrote?.by)
        assertEquals("Can you post it instead?", wrote?.text)
    }

    /** Google's refusal carries the account Life named; an unconfirmed send never does, whatever it holds. */
    @Test fun aNotSentGoogleRefusedCarriesItsAccount() {
        fun refused(state: String) = failure(run(ScriptedCall({
            fixture("answer_request_for_owner_not_sent.json")
                .replace("\"wrote\": null", "\"wrote\": null, \"googleAddress\": \"ana@example.test\"")
                .replace("\"state\": \"not_sent\"", "\"state\": \"$state\"")
        })))
        assertEquals("ana@example.test", refused("not_sent").googleAddress)
        val unsure = refused("may_have_gone")
        assertEquals(null, unsure.googleAddress)
        assertFalse(unsure.canTryAgain)
    }

    /** macOS's refusal carries the app Life named; an unconfirmed send never does, whatever it holds. */
    @Test fun aNotSentMacOSRefusedCarriesItsApp() {
        fun refused(state: String, target: String) = failure(run(ScriptedCall({
            fixture("answer_request_for_owner_not_sent.json")
                .replace("\"wrote\": null", "\"wrote\": null, \"automationTarget\": \"$target\"")
                .replace("\"state\": \"not_sent\"", "\"state\": \"$state\"")
        })))
        assertEquals(AnswerResult.AutomationTarget.MESSAGES, refused("not_sent", "messages").automationTarget)
        assertEquals(AnswerResult.AutomationTarget.MAIL, refused("not_sent", "mail").automationTarget)
        assertEquals(AnswerResult.AutomationTarget.UNKNOWN, refused("not_sent", "calendar").automationTarget)
        val unsure = refused("may_have_gone", "messages")
        assertEquals(null, unsure.automationTarget)
        assertFalse(unsure.canTryAgain)
    }

    private fun sentAs(state: String) = sent.replace("\"state\": \"sent\"", "\"state\": \"$state\"").also { assertNotEquals(sent, it) }

    @Test fun aSendThatMayHaveGoneIsNeverRetried() {
        val failure = failure(run(ScriptedCall({ sentAs("may_have_gone") })))
        assertFalse(failure.isRetryAllowed)
        assertTrue(failure.mayHaveHappened)
    }

    @Test fun aSendStateThisAppDoesNotKnowIsNeverShownAsSuccess() {
        assertTrue(failure(run(ScriptedCall({ sentAs("a_new_state") }))).mayHaveHappened)
        // An answer it cannot read at all may have gone too.
        assertTrue(failure(run(ScriptedCall({ "not json" }))).mayHaveHappened)
    }

    @Test fun aDroppedStreamIsRepeatedWithTheSameKeyAndSucceeds() {
        val call = ScriptedCall({ throw CallError.StreamDropped }, { throw CallError.Unreachable }, { sent })
        assertTrue(run(call, key = "tap-9") is ActionState.Succeeded)
        assertEquals(listOf("tap-9", "tap-9", "tap-9"), call.keys)
    }

    // 19 Nov 2026: a send went out, the phone showed it failed, and the second tap was refused.
    @Test fun aRepeatOfAnAnsweredCardGetsItsStoredSentResultAsASuccess() {
        assertTrue(run(ScriptedCall({ throw CallError.StreamDropped }, { sent })).result!!.isSent)
    }

    @Test fun aDroppedStreamThenSuccessShowsAConnectionRetryStepAndKeepsTheKey() {
        val call = ScriptedCall({ throw CallError.StreamDropped }, { sent })
        val retry = run(call, key = "tap-5").steps.first { it.id == "connection_retry" }
        assertTrue(retry.passedAt != null)
        assertEquals(listOf("2", "3"), listOf(retry.detail["try"], retry.detail["of"]))
        assertEquals(listOf("tap-5", "tap-5"), call.keys)
    }

    @Test fun aMacThatStaysUnreachableFailsAsTheSameTapToTryAgain() {
        val call = ScriptedCall({ throw CallError.Unreachable }, { throw CallError.Unreachable }, { throw CallError.Unreachable })
        val state = run(call)
        assertTrue(failure(state).isRetryAllowed && failure(state).isSameTap)
        assertEquals(3, call.keys.size)
        // No try left the phone, so nothing went; one that was cut off among them may have.
        assertEquals(DraftDelivery.NotSent, DraftDelivery.of(state))
        val cut = run(ScriptedCall({ throw CallError.Unreachable }, { throw CallError.StreamDropped }, { throw CallError.Unreachable }))
        assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(cut))
    }

    /** Life gave no new token: no try left the phone, and a cut one among them still may have gone. */
    @Test fun aSignInThatFailsSaysSoAndNothingWent() {
        val unsent = CallError.Unsent("No sign-in.")
        val state = run(ScriptedCall({ throw unsent }, { throw unsent }, { throw unsent }))
        assertEquals("No sign-in.", failure(state).reason)
        assertEquals(DraftDelivery.NotSent, DraftDelivery.of(state))
        val cut = run(ScriptedCall({ throw CallError.StreamDropped }, { throw unsent }, { throw unsent }))
        assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(cut))
    }

    /** The refusal is of the repeat: the try that was cut off before it may have run. */
    @Test fun aRefusalAfterATryThatWasCutOffDoesNotSayNothingWent() {
        for (error in listOf(CallError.Refused("Not done: it is no longer open."), CallError.NotPaired)) {
            val state = run(ScriptedCall({ throw CallError.StreamDropped }, { throw error }))
            assertEquals(error.reason, failure(state).reason)
            assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(state))
            assertEquals(DraftDelivery.NotSent, DraftDelivery.of(run(ScriptedCall({ throw CallError.Unreachable }, { throw error }))))
        }
    }

    /** The Mac link's own refusals: nothing of his left, so his send reads "Not sent", unless an earlier try was cut off. */
    @Test fun aSendTheMacLinkNeverLetGoIsNotSent() {
        for ((error, expectedTries) in listOf(LifeError.UnknownPhone to LifeActions.TRIES, LifeError.KeyUnusable to 1)) {
            val call = ScriptedCall(*Array(expectedTries) { { throw error } })
            val state = run(call)
            assertEquals(error.reason, failure(state).reason)
            assertEquals(DraftDelivery.NotSent, DraftDelivery.of(state))
            assertEquals(expectedTries, call.keys.size)
            assertTrue(failure(state).canTryAgain)
            val afterDrop = ScriptedCall({ throw CallError.StreamDropped }, *Array(expectedTries) { { throw error } })
            assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(run(afterDrop)))
        }
    }

    @Test fun whatLifeRefusesIsFinalAndNotRepeated() {
        val call = ScriptedCall({ throw CallError.Refused("Not done: no open check dec_x.") })
        val failure = failure(run(call))
        assertFalse(failure.isRetryAllowed)
        assertEquals("Not done: no open check dec_x.", failure.reason)
        assertEquals(1, call.keys.size)
    }

    private fun record(change: suspend () -> Unit): ActionState {
        var state: ActionState = ActionState.Idle
        runBlocking { LifeActions(ScriptedCall(), { t0 }).record({ state = state.applying(it) }) { change() } }
        return state
    }

    @Test fun anEditIsOneStep() {
        val state = record {}
        assertEquals(ActionProof.Recorded, (state as ActionState.Succeeded).proof)
        assertEquals(listOf("recorded"), state.steps.map { it.id })
        val refused = failure(record { throw CallError.Refused("no") })
        assertEquals("recorded", refused.step)
        assertFalse(refused.isRetryAllowed)
    }

    @Test fun anEditToAnOlderServerThatSendsNoPlanStillShowsItsRecordedStep() {
        assertEquals(listOf("recorded"), record {}.steps.map { it.id })
    }

    @Test fun anAnswerThatTimesOutMayHaveGoneAndIsNeverRepeated() {
        // No answer at all, and none after progress.
        for (progresses in listOf(false, true)) {
            val call = ScriptedCall({ progress -> if (progresses) progress("{}"); throw CallError.TimedOut })
            val failure = failure(run(call))
            assertEquals(1, call.keys.size)
            assertTrue(failure.mayHaveHappened && failure.isSameTap && !failure.canTryAgain)
            assertEquals("timedOut", failure.kind)
        }
    }

    /** An answer decided for one Life, its connection dropped while the phone was paired with another: refused before a
     * repeat leaves, a one-tap answer and a draft's Send alike. */
    @Test fun aRepeatAfterARepairingNeverReachesTheNewLife() {
        for (options in listOf(listOf("dismiss"), listOf("send"))) {
            var pairing = "a"
            val call = ScriptedCall({ pairing = "b"; throw CallError.StreamDropped })
            val state = run(call, AnswerRequest("name:alex", options)) { pairing == "a" }
            assertTrue(state.steps.any { it.id == "connection_retry" })
            assertEquals(listOf("a"), call.pairings)
            assertTrue(state is ActionState.Failed)
        }
    }

    @Test fun undoIsAnAnswerWithNoOptionsAndSaysWhatItDoesOnlyWhenLifeGivesALine() {
        val undo = AnswerRequest.undoing("dec_1")
        assertTrue(undo.isUndo && undo.options.isEmpty() && undo.ref == "dec_1")
        assertEquals("""{"ref":"dec_1","options":[],"undo":true}""", undo.arguments.toString())
        fun ask(undo: String) = RequestThreadItem.of(
            decoded("""{"ref":"dec_1","state":"settled","isOpen":false,"requestForOwner":{"title":"T","question":"Q","undo":$undo}}"""),
        )!!
        assertEquals("It will be deleted", ask("""{"line":"It will be deleted"}""").undoLine)
        assertNull(ask("null").undoLine)
    }

    /** A run stopped after bubble 1 of 3 with its remainder is 1 sent and the rest not; with no remainder the next may have gone. */
    @Test fun aRunThatStoppedSaysHowFarItWent() {
        val text = fixture("answer_request_for_owner_stopped.json")
        val state = run(ScriptedCall({ text }))
        val delivery = DraftDelivery.of(state)
        assertEquals(DraftDelivery.PartlySent(1, 3), delivery)
        assertEquals("1 of 3 sent. Mai Tran wrote since.", failure(state).reason)
        assertTrue(!delivery.isDrafted(0) && delivery.isDrafted(1))

        val unsure = text.replace("\"remainder\": \"dec_000000000002\"", "\"remainder\": null")
        assertNotEquals(text, unsure)
        val gone = run(ScriptedCall({ unsure }))
        assertEquals(DraftDelivery.MayHaveGone(1), DraftDelivery.of(gone))
        assertTrue(!DraftDelivery.of(gone).isDrafted(0) && DraftDelivery.of(gone).isDrafted(1))
        assertFalse(failure(gone).canTryAgain)
    }

    /** A run's `confirmed` of a bubble before its last is never sent: only the last one's is; handed stays dashed. */
    @Test fun aRunIsSentOnlyOnceItsLastBubbleIsConfirmed() {
        val at = Instant.EPOCH
        var state: ActionState = events(ActionState.Running(), ActionEvent.Passed("handed", at))
        assertEquals(DraftDelivery.Handed(1, 0), DraftDelivery.of(state))
        assertTrue(DraftDelivery.of(state).isDrafted(0))
        state = state.applying(ActionEvent.Passed("confirmed", at.plusSeconds(1), mapOf("part" to "1", "of" to "3")))
        val first = DraftDelivery.of(state)
        assertEquals(DraftDelivery.Handed(1, 1), first)
        assertEquals(listOf(false, true, true), (0..2).map(first::isDrafted))
        state = state.applying(ActionEvent.Passed("handed", at.plusSeconds(2)))
        assertEquals(DraftDelivery.Handed(2, 1), DraftDelivery.of(state))
        assertEquals(listOf(false, true, true), (0..2).map(DraftDelivery.of(state)::isDrafted))
        state = state.applying(ActionEvent.Passed("confirmed", at.plusSeconds(3), mapOf("part" to "3", "of" to "3")))
        assertEquals(DraftDelivery.Sent, DraftDelivery.of(state))
    }
}
