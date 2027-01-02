package com.ericedouard.life.answers

import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.CardLine
import com.ericedouard.life.cards.SendBlock
import com.ericedouard.life.cards.automationToAllow
import com.ericedouard.life.cards.buttonLabel
import com.ericedouard.life.cards.sendBlock
import com.ericedouard.life.cards.deliveryOf
import com.ericedouard.life.cards.googleAddressToSignIn
import com.ericedouard.life.cards.isUnsure
import com.ericedouard.life.cards.notSentLine
import com.ericedouard.life.cards.offered
import com.ericedouard.life.cards.openLine
import com.ericedouard.life.cards.quickEdits
import com.ericedouard.life.connector.MCPClient
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The one door his answers leave by: what it refuses, what it keeps, and what it never does twice. */
class AnswersTest {
    private var pairing: String? = "mac"
    private val records = MemoryRecords()
    private val done = """{"ref":"dec_1","kind":"agent question"}"""
    private val sent = """{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}"""

    private fun CoroutineScope.answers(
        call: AnswerCall, check: OwnerCheck = OwnerCheck { cancelled }, unlock: HostUnlock = HostUnlock { HostUnlock.Outcome.Cancelled },
    ) = Answers(call, records, { pairing }, this, check, unlock, now = { t0 }, pause = {})

    private fun says(vararg answers: String) = ScriptedCall(*answers.map<String, suspend ((String) -> Unit) -> String> { text -> { text } }.toTypedArray())
    private fun drops(times: Int, then: String? = null): ScriptedCall {
        val drop: suspend ((String) -> Unit) -> String = { throw CallError.StreamDropped }
        return ScriptedCall(*(List(times) { drop } + listOfNotNull<suspend ((String) -> Unit) -> String>(then?.let { text -> { text } })).toTypedArray())
    }

    private val options = """[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"},{"id":"later","label":"Later","role":"later"}]"""
    private fun drafted(more: String = "", fields: String = """"text":"Hi"""") = card(options, """"draft":{"to":"Kit","channel":"whatsapp",$fields}$more""")
    private fun Answers.tap(card: RequestForOwner, id: String, cardNow: () -> RequestForOwner? = { card }): Job? =
        answer(card.answer(card.option(id))!!, card, DRAWN_DRAFT_FIELDS, cardNow)
    private fun Answers.whyNot(ref: String = "dec_1") = (states.value[ref] as? ActionState.Failed)?.failure?.reason
    private val cancelled = OwnerCheck.Outcome.NotPassed("You cancelled.")
    private val itsMe = """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me"}]"""

    private fun Answers.offered(card: RequestForOwner) =
        card.offered(states.value[card.ref], answerGiven(card.ref), unsureSends.value, isOutOfReach = false).map { it.id }

    @Test fun onlyTheCardDrawnIsAnswered() = runBlocking {
        val call = says(done)
        val answers = answers(call)
        val card = drafted()
        val wait = card.answer(card.option("wait"))!!
        for (wrong in listOf(
            wait.copy(cardVersion = "another"), wait.copy(cardVersion = null), wait.copy(ref = "dec_2"), wait.copy(options = listOf("gone")),
            wait.copy(options = listOf("wait", "gone")), wait.copy(ownerVerified = OwnerProof.from(passed())),
        )) assertNull(wrong.toString(), answers.answer(wrong, card, DRAWN_DRAFT_FIELDS))
        answers.answer(wait, card, DRAWN_DRAFT_FIELDS)!!.join()
        assertEquals(listOf(wait), call.requests)
    }

    @Test fun aSendHeDidNotSeeWholeNeverLeaves() = runBlocking {
        val call = says(sent)
        val answers = answers(call)
        val guess = """{"ref":"person:inf_kit","cardVersion":"1","group":"guessed person","title":"t","question":"q","asker":"life",
            "options":[],"clips":[],"likelyPeople":[],"links":[]}"""
        for (card in listOf(
            drafted(""","confirm":[$guess]"""),
            drafted(""","revision":{"at":"2026-12-18T10:00:00Z","words":"Shorter","state":"redoing"}"""),
            drafted(fields = """"text":"Hi","somethingNew":"x""""),
            drafted(fields = """"text":"Hi","bubbles":["Hello","There"]"""),
            drafted(fields = """"text":"Hi","mentions":[{"name":"Kit"}]"""),
            drafted(fields = """"text":"Hi","sendBlocked":"WhatsApp isn't on this Mac""""),
        )) assertNull(card.toString(), answers.tap(card, "send"))
        assertTrue(call.requests.isEmpty())
        answers.tap(drafted(), "send")!!.join()
        assertEquals(1, call.requests.size)
        assertTrue(answers.states.value.getValue("dec_1").isConfirmed(isSend = true))
    }

    @Test fun aSendThatMayHaveGoneIsNeverSentAgain() = runBlocking {
        for (unsure in listOf("""{"ref":"dec_1","kind":"k","send":{"state":"may_have_gone"}}""", "not json")) {
            val call = says(unsure, done)
            val answers = answers(call)
            val card = drafted()
            answers.tap(card, "send")!!.join()
            assertNull(answers.tap(card, "send"))
            assertEquals(
                listOf("wait", "later"), answers.offered(card),
            )
            // Any other answer still goes, under a key of its own.
            answers.tap(card, "wait")!!.join()
            assertNotEquals(call.keys[0], call.keys[1])
        }
    }

    /** Three drops, or his computer silent for good: "May have gone" and no Send, whatever he answers next. */
    @Test fun anUnsureSendStaysUnsureThroughHisOtherAnswers() = runBlocking {
        val drop: suspend ((String) -> Unit) -> String = { throw CallError.StreamDropped }
        val refuse: suspend ((String) -> Unit) -> String = { throw CallError.Refused("Not now.") }
        for (unsure in listOf(List(LifeActions.TRIES) { drop }, listOf<suspend ((String) -> Unit) -> String>({ throw CallError.TimedOut }))) {
            val call = ScriptedCall(*unsure.toTypedArray(), refuse, { sent })
            val answers = answers(call)
            val card = drafted()
            answers.tap(card, "send")!!.join()
            assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(answers.states.value.getValue("dec_1")))
            assertEquals(listOf("wait", "later"), answers.offered(card))
            answers.tap(card, "wait")!!.join()
            assertEquals(listOf("wait", "later"), answers.offered(card))
            assertNull(answers.tap(card, "send"))
            assertEquals(unsure.size + 1, call.requests.size)
            // Another version is another draft: he may send that one.
            answers.tap(card.copy(cardVersion = "another"), "send")!!.join()
            assertEquals(unsure.size + 2, call.requests.size)
        }
    }

    /** Check: Life's read tells a send it never got from one it may have. */
    @Test fun lifesReadOfTheOpenCardGivesSendBack() = runBlocking {
        fun ask(card: RequestForOwner?, state: RequestThreadItem.State = RequestThreadItem.State.NEEDS_YOU) =
            RequestThreadItem("dec_1", state = state, isOpen = card != null, card = card)
        val card = drafted()
        val proxy: suspend ((String) -> Unit) -> String = { throw CallError.Failed("Life answered 502.") }
        val refuse: suspend ((String) -> Unit) -> String = { throw CallError.Refused("Not now.") }
        val call = ScriptedCall(proxy, refuse, { sent })
        val answers = answers(call)
        answers.tap(card, "send")!!.join()
        // Closed or out of its hands: Life's record tells, and nothing is offered.
        for (other in listOf(ask(null), ask(card, RequestThreadItem.State.UNDER_WAY))) assertNull(answers.checked(other))
        assertEquals(listOf("wait", "later"), answers.offered(card))
        assertFalse(answers.isLifesDoubt(ask(card)))
        answers.checked(ask(card))!!.join()
        assertEquals(listOf("send", "wait", "later"), answers.offered(card))
        assertEquals("Life has no answer to this card.", openLine(answers.states.value["dec_1"], answers.answerGiven("dec_1"), card, answers.unsureSends.value, clock24)?.words)
        // Sent again it is the same tap, for the first try that may still land.
        answers.answer(card.answer(card.option("send"))!!, card, DRAWN_DRAFT_FIELDS)!!.join()
        assertEquals(call.keys[0], call.keys[1])
    }

    /** Life's own "may have gone" is no lost answer: its card still open proves nothing. */
    @Test fun aReadNeverSettlesWhatLifeItselfIsNotSureOf() = runBlocking {
        val answers = answers(says("""{"ref":"dec_1","kind":"k","send":{"state":"may_have_gone"}}"""))
        val card = drafted()
        answers.tap(card, "send")!!.join()
        val open = RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU, card = card)
        assertTrue(answers.isLifesDoubt(open))
        assertNull(answers.checked(open))
        assertEquals(listOf("wait", "later"), answers.offered(card))
    }

    /** Another answer failed since: the card says both, the send first. */
    @Test fun theCardStillSaysTheSendMayHaveGoneAfterAnotherAnswerFailed() = runBlocking {
        val refuse: suspend ((String) -> Unit) -> String = { throw CallError.Refused("Not now.") }
        val answers = answers(ScriptedCall({ throw CallError.TimedOut }, refuse))
        val card = drafted()
        fun line() = openLine(answers.states.value["dec_1"], answers.answerGiven("dec_1"), card, answers.unsureSends.value, clock24)
        answers.tap(card, "send")!!.join()
        assertTrue(line()!!.words.startsWith("May have gone."))
        answers.tap(card, "wait")!!.join()
        assertEquals(CardLine("Your send may have gone. Check WhatsApp before sending again. Not now.", isProblem = true), line())
        assertTrue(card.isUnsure(answers.states.value["dec_1"], answers.answerGiven("dec_1"), answers.unsureSends.value))
    }

    /** A send that surely never left stays his to send. */
    @Test fun aSendThatNeverLeftIsOfferedAgain() = runBlocking {
        val never: suspend ((String) -> Unit) -> String = { throw CallError.Unreachable }
        val answers = answers(ScriptedCall(never, never, never, { sent }))
        answers.tap(drafted(), "send")!!.join()
        assertEquals(listOf("send", "wait", "later"), answers.offered(drafted()))
        answers.tap(drafted(), "send")!!.join()
        assertTrue(answers.states.value.getValue("dec_1").isConfirmed(isSend = true))
    }

    @Test fun twoTapsAtOnceAreOneSend() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val call = ScriptedCall({ gate.await(); sent })
        val answers = answers(call)
        val first = answers.tap(drafted(), "send")!!
        assertNull(answers.tap(drafted(), "send"))
        while (call.requests.isEmpty()) yield()
        // On its way: the same tap, and any other on the card, do nothing.
        answers.tap(drafted(), "send")?.join()
        answers.tap(drafted(), "wait")?.join()
        gate.complete(Unit)
        first.join()
        assertEquals(1, call.requests.size)
    }

    @Test fun outOfReachOnlyHisWordAboutHimselfWaits() = runBlocking {
        val call = says(done)
        val answers = answers(call)
        answers.lost()
        assertNull(answers.tap(drafted(), "send"))
        assertEquals(listOf("wait", "later"), drafted().offered(null, null, emptyMap(), isOutOfReach = true).map { it.id })
        assertNull(answers.tell(AnswerRequest.undoing("dec_1")))
        answers.tap(drafted(), "wait")!!.join()
        answers.tell(AnswerRequest.later("dec_2"))!!.join()
        assertEquals(listOf("dec_1", "dec_2"), answers.queued.value.map { it.request.ref })
        assertTrue(call.requests.isEmpty())
        answers.cancelQueued("dec_2")
        val key = answers.queued.value.single().key
        // The app started again while Life is out of reach: the same answer, the same key.
        val again = answers(call)
        val settled = mutableListOf<String>()
        val listening = launch(start = CoroutineStart.UNDISPATCHED) { again.settled.collect { settled += it } }
        again.reached().join()
        yield()
        assertEquals(listOf(key), call.keys)
        assertEquals(listOf("dec_1"), settled)
        assertTrue(again.queued.value.isEmpty())
        listening.cancel()
    }

    /** A read that got through sends what waited; one that fails again must not ask for the read that would loop. */
    @Test fun aQueuedAnswerThatStaysAsksForNoRead() = runBlocking {
        val call = drops(LifeActions.TRIES)
        val answers = answers(call)
        val settled = mutableListOf<String>()
        val listening = launch(start = CoroutineStart.UNDISPATCHED) { answers.settled.collect { settled += it } }
        answers.lost()
        answers.tell(AnswerRequest.later("dec_1"))!!.join()
        answers.reached().join()
        yield()
        assertEquals(1, answers.queued.value.size)
        assertTrue(settled.isEmpty())
        assertEquals(1, call.keys.toSet().size)
        listening.cancel()
    }

    @Test fun onlyAPassedCheckCarriesHisProof() = runBlocking {
        val card = card("""[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true}]""")
        val call = says(done, done)
        val refusing = answers(call, unlock = { HostUnlock.Outcome.Failed("Wrong key") })
        refusing.tap(card, "confirm")!!.join()
        assertTrue(call.requests.isEmpty())
        assertEquals("You cancelled.", refusing.whyNot())
        refusing.tap(card, "unlock")!!.join()
        assertTrue(call.requests.isEmpty())
        assertEquals("Wrong key", refusing.whyNot())
        // Out of reach it neither asks him nor waits.
        refusing.lost()
        assertNull(refusing.tap(card, "confirm"))

        val passing = answers(call, check = { passed() }, unlock = { unlocked() })
        passing.tap(card, "confirm")!!.join()
        passing.tap(card, "unlock")!!.join()
        assertTrue(call.requests.size == 2 && call.requests.all { it.ownerVerified != null })
        assertTrue(passing.queued.value.isEmpty() && records.held.values.none { "ownerVerified" in it })
    }

    /** Not passed, whatever the reason: nothing leaves, he reads why on the card, and he may try again. */
    @Test fun aCheckThatDidNotPassSendsNothingAndSaysWhy() = runBlocking {
        val call = says(done)
        var outcome: OwnerCheck.Outcome = cancelled
        val answers = answers(call, check = { outcome })
        val card = card(itsMe)
        for (failed in listOf(cancelled, OwnerCheck.Outcome.NotPassed("Set a screen lock."), OwnerCheck.Outcome.NotPassed("Too many tries."))) {
            outcome = failed
            answers.tap(card, "confirm")!!.join()
            assertEquals(failed.why, answers.whyNot())
            assertEquals(CardLine(failed.why, isProblem = true), openLine(answers.states.value["dec_1"], answers.answerGiven("dec_1"), card, emptyMap(), clock24))
            assertEquals(listOf("confirm", "decline"), answers.offered(card))
        }
        assertTrue(call.requests.isEmpty() && answers.queued.value.isEmpty() && records.held.values.none { "dec_1" in it })
        outcome = passed()
        answers.tap(card, "confirm")!!.join()
        assertEquals(listOf("confirm"), call.requests.single().options)
    }

    /** No screen lock: the card stays with its way out. Set since, it only stops saying so: nothing is checked or sent until he taps,
     * and that tap is checked afresh. Still missing, or another reason, it goes on saying why. */
    @Test fun aScreenLockSetSinceIsOnlyNoLongerMissing() = runBlocking {
        val call = says(done)
        var checks = 0
        var outcome: OwnerCheck.Outcome = OwnerCheck.Outcome.NotPassed("Set a screen lock.", missing = PhoneProtection.ScreenLock)
        val answers = answers(call, check = { checks++; outcome })
        val card = card(itsMe)
        fun missing() = (answers.states.value["dec_1"] as? ActionState.Failed)?.failure?.missing
        answers.tap(card, "confirm")!!.join()
        assertEquals(PhoneProtection.ScreenLock, missing())

        answers.protectionAdded { false }
        assertEquals("Set a screen lock.", answers.whyNot())
        answers.protectionAdded { it == PhoneProtection.ScreenLock }
        assertNull(openLine(answers.states.value["dec_1"], answers.answerGiven("dec_1"), card, emptyMap(), clock24))
        assertEquals(listOf("confirm", "decline"), answers.offered(card))
        assertEquals(1, checks)
        assertTrue(call.requests.isEmpty() && answers.queued.value.isEmpty())

        outcome = cancelled
        answers.tap(card, "confirm")!!.join()
        assertNull(missing())
        answers.protectionAdded { true }
        assertEquals("You cancelled.", answers.whyNot())
        assertTrue(call.requests.isEmpty())

        outcome = passed()
        answers.tap(card, "confirm")!!.join()
        assertEquals(3 to 1, checks to call.requests.size)
    }

    /** Unlock says what it lacks the same way, and nothing else of it offers settings. */
    @Test fun anUnlockWithoutBiometricsSaysWhatIsMissing() = runBlocking {
        val call = says(done)
        var outcome: HostUnlock.Outcome = HostUnlock.Outcome.Failed("Set up a fingerprint.", missing = PhoneProtection.Biometrics)
        val answers = answers(call, unlock = { outcome })
        val card = card("""[{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true}]""")
        fun missing() = (answers.states.value["dec_1"] as? ActionState.Failed)?.failure?.missing
        answers.tap(card, "unlock")!!.join()
        assertEquals(PhoneProtection.Biometrics, missing())
        outcome = HostUnlock.Outcome.Failed("Can’t reach your computer")
        answers.tap(card, "unlock")!!.join()
        assertNull(missing())
        // Open already: settles the card cleanly without red error and without forging OwnerProof or calling the server.
        val settledRefs = mutableListOf<String>()
        val collectSettled = launch(start = CoroutineStart.UNDISPATCHED) { answers.settled.collect { settledRefs += it } }
        try {
            outcome = HostUnlock.Outcome.AlreadyOpen("Already unlocked")
            answers.tap(card, "unlock")!!.join()
            assertEquals(ActionState.Succeeded(ActionProof.Recorded), answers.states.value["dec_1"])
            assertTrue(answers.states.value["dec_1"]!!.isConfirmed(isSend = false))
            assertEquals(listOf("dec_1"), settledRefs)
            assertNull(missing())
            assertTrue(call.requests.isEmpty())
        } finally {
            collectSettled.cancel()
        }
    }

    /** Already unlocked ignores a stale pairing if the phone re-paired while the unlock call ran. */
    @Test fun alreadyUnlockedDoesNotSettleAfterRepair() = runBlocking {
        val call = says(done)
        var pairing = "pair-1"
        val answers = Answers(
            call, MemoryRecords(), { pairing }, this, { OwnerCheck.Outcome.NotPassed("") },
            unlock = { pairing = "pair-2"; HostUnlock.Outcome.AlreadyOpen("Already unlocked") },
            pause = {},
        )
        val card = card("""[{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true}]""")
        answers.tap(card, "unlock")!!.join()
        assertTrue(answers.states.value.isEmpty())
        assertTrue(call.requests.isEmpty())
    }

    /** He passed, but not for this: the card changed, closed or went, Life went out of reach, or another Life is paired. */
    @Test fun aPassedCheckCountsOnlyForTheCardHeTapped() = runBlocking {
        val call = says(done)
        val card = card(itsMe)
        for (now in listOf(card(itsMe, version = "0000000000000002"), null)) {
            val answers = answers(call, check = { passed() })
            answers.tap(card, "confirm") { now }!!.join()
            assertEquals("This changed while you confirmed. Nothing was sent from this phone.", answers.whyNot())
        }
        // A caller that cannot say which card stands sends nothing either.
        val unsaid = answers(call, check = { passed() })
        unsaid.answer(card.answer(card.option("confirm"))!!, card, DRAWN_DRAFT_FIELDS)!!.join()
        assertNotNull(unsaid.whyNot())

        lateinit var lost: Answers
        lost = answers(call, check = { lost.lost(); passed() })
        lost.tap(card, "confirm")!!.join()
        assertEquals("Your computer stopped answering while you confirmed. Nothing was sent.", lost.whyNot())
        assertTrue(lost.queued.value.isEmpty())

        val moved = answers(call, check = { pairing = "new"; passed() })
        moved.tap(card, "confirm")!!.join()
        assertTrue(moved.states.value.isEmpty() && call.requests.isEmpty())
    }

    @Test fun aSecondTapWhileTheCheckIsUpOrTheAnswerRunsAsksAndSendsNothingMore() = runBlocking {
        val prompt = CompletableDeferred<OwnerCheck.Outcome>()
        val answered = CompletableDeferred<Unit>()
        val call = ScriptedCall({ answered.await(); done })
        var prompts = 0
        val answers = answers(call, check = { prompts++; prompt.await() })
        val card = card(itsMe)
        val first = answers.tap(card, "confirm")!!
        yield()
        assertNull(answers.tap(card, "confirm"))
        assertNull(answers.tap(card, "decline"))
        prompt.complete(passed())
        while (call.requests.isEmpty()) yield()
        assertNull(answers.tap(card, "confirm"))
        answered.complete(Unit)
        first.join()
        assertEquals(1 to 1, prompts to call.requests.size)
    }

    /** The app ended with the prompt up, or with his answer cut off: started again, nothing goes until he passes again. */
    @Test fun aCheckNeverOutlivesTheApp() = runBlocking {
        val call = drops(LifeActions.TRIES, then = done)
        val card = card(itsMe)
        val cut = answers(call, check = { CompletableDeferred<OwnerCheck.Outcome>().await() }).tap(card, "confirm")!!
        yield()
        cut.cancel()
        answers(call, check = { passed() }).tap(card, "confirm")!!.join()
        assertEquals(LifeActions.TRIES, call.requests.size)
        assertTrue(records.held.values.none { "ownerVerified" in it })
        val again = answers(call)
        again.reached().join()
        again.tap(card, "confirm")!!.join()
        assertEquals(LifeActions.TRIES, call.requests.size)
        assertEquals("You cancelled.", again.whyNot())
    }

    @Test fun aDroppedTapKeepsItsKeyAcrossARestart() = runBlocking {
        val call = drops(2 * LifeActions.TRIES, then = sent)
        answers(call).tap(drafted(), "send")!!.join()
        repeat(2) { answers(call).tap(drafted(), "send")!!.join() }
        assertEquals(2 * LifeActions.TRIES + 1, call.keys.size)
        assertEquals(1, call.keys.toSet().size)
        // His words are not on disk beside it.
        assertTrue(records.held.values.none { "Kit" in it })
    }

    @Test fun anotherPairingDropsEverything() = runBlocking {
        val call = ScriptedCall({ pairing = "new"; done }, { done })
        val answers = answers(call)
        answers.lost()
        answers.tell(AnswerRequest.later("dec_9"))!!.join()
        pairing = "mac"
        answers.reached().join()
        assertTrue(answers.states.value.isEmpty() && answers.queued.value.isEmpty())
        assertNull(answers.answerGiven("dec_9"))
        // Tapped under one, sent never to the other.
        answers.lost()
        val kept = answers.tell(AnswerRequest.later("dec_8"))!!
        pairing = "newer"
        kept.join()
        answers.reached().join()
        assertEquals(1, call.requests.size)
        pairing = null
        answers.tell(AnswerRequest.later("dec_7"))!!.join()
        assertEquals("This phone is not paired with Life.", (answers.states.value["dec_7"] as ActionState.Failed).failure.reason)
        assertEquals(1, call.requests.size)
    }

    /** The app starts while the phone cannot read its pairing, then reads it: the tap's key and the queue are its own. */
    @Test fun whatWaitsOutlivesAPairingReadLate() = runBlocking {
        val call = drops(LifeActions.TRIES, then = sent).apply { answers.addLast { done } }
        val before = answers(call)
        before.tap(drafted(), "send")!!.join()
        before.lost()
        before.tell(AnswerRequest.later("dec_2"))!!.join()
        val key = before.queued.value.single().key
        pairing = null
        val late = answers(call)
        late.tell(AnswerRequest.undoing("dec_3"))!!.join()
        assertEquals(1, late.queued.value.size)
        pairing = "mac"
        late.tap(drafted(), "send")!!.join()
        assertEquals("the same tap", call.keys.first(), call.keys[LifeActions.TRIES])
        repeat(2) { late.reached().join() }
        assertEquals(listOf(key), call.keys.drop(LifeActions.TRIES + 1))
        assertTrue(late.queued.value.isEmpty() && call.pairings.all { it == "mac" })
    }

    /** Paired with another Life while the last pairing was unread: nothing of the last one goes to it. */
    @Test fun whatWaitedForAnUnreadPairingNeverGoesToAnother() = runBlocking {
        val call = drops(LifeActions.TRIES, then = sent)
        val before = answers(call)
        before.tap(drafted(), "send")!!.join()
        before.lost()
        before.tell(AnswerRequest.later("dec_2"))!!.join()
        pairing = null
        val late = answers(call)
        pairing = "new"
        late.reached().join()
        assertEquals(LifeActions.TRIES, call.requests.size)
        assertTrue(late.queued.value.isEmpty() && records.held.values.none { "mac" in it })
        late.tap(drafted(), "send")!!.join()
        assertNotEquals(call.keys.first(), call.keys.last())
        assertEquals("new", call.pairings.last())
    }

    /** A run that stopped partway closes the root and synthesizes the open remainder card locally; the root itself
     * offers nothing and the rest goes natively from the remainder card. */
    @Test fun aRunThatStoppedPartwayOffersNothingAndItsRestGoesFromItsOwnCard() = runBlocking {
        val call = says(fixture("answer_request_for_owner_stopped.json"), sent)
        val answers = answers(call)
        val card = drafted(fields = """"bubbles":["One","Two","Three"]""").copy(ref = "dec_000000000001", cardVersion = "0000000000000001")
        answers.tap(card, "send")!!.join()
        assertEquals(emptyList<String>(), answers.offered(card))
        assertFalse(card.isUnsure(answers.states.value[card.ref], answers.answerGiven(card.ref), answers.unsureSends.value))
        assertNull("wait", answers.tap(card, "wait"))
        assertNull("send on root again", answers.tap(card, "send"))
        // Local remainder card synthesized until the host refresh lands:
        val pair = answers.localRemainders.value[card.ref]!!
        assertEquals("dec_000000000002", pair.second.ref)
        assertEquals("0000000000000002", pair.second.card?.cardVersion)
        assertEquals(card.ref, pair.second.card?.remainderOf)
        assertEquals(listOf("Two", "Three"), pair.second.card?.draft?.bubbleWords)
        // Tapping Send on the remainder card itself sends `dec_000000000002` natively.
        answers.tap(pair.second.card!!, "send")!!.join()
        assertEquals(listOf("dec_000000000001" to "0000000000000001", "dec_000000000002" to "0000000000000002"), call.requests.map { it.ref to it.cardVersion })
    }

    /** Remainder-as-card end-to-end rules: second stop chains 2 -> 3 of 4, remainder mayHaveGone blocks Send everywhere,
     * remainder failure before leaving lets Try again send the remainder (not root), no quick edits on remainder,
     * older host without `remainderOf`/`stopped` draws remainder alone safely, and cycle guard terminates. */
    @Test fun remainderChainSecondStopMayHaveGoneNotSentAndCycleGuard() = runBlocking {
        val stop1 = """{"ref":"dec_1","kind":"agent question","send":{"state":"may_have_gone","canRetry":false,"reason":"2 of 4 sent. Lena wrote since."},"stopped":{"sent":2,"of":4,"remainder":"dec_rem1","remainderCardVersion":"v_rem1","why":"Lena wrote since"}}"""
        val stop2 = """{"ref":"dec_rem1","kind":"agent question","send":{"state":"may_have_gone","canRetry":false,"reason":"1 of 2 sent. Lena wrote again."},"stopped":{"sent":1,"of":2,"remainder":"dec_rem2","remainderCardVersion":"v_rem2","why":"Lena wrote again"}}"""
        val notSentFail = """{"ref":"dec_rem2","kind":"agent question","send":{"state":"not_sent","canRetry":true,"reason":"Offline"}}"""
        val call = says(stop1, stop2, notSentFail, sent)
        val answers = answers(call)
        val rootCard = drafted(fields = """"bubbles":["One","Two","Three","Four"]""").copy(ref = "dec_1", cardVersion = "v_root", edits = listOf("Shorter"))
        val rootItem = RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = rootCard)

        val basePage = com.ericedouard.life.thread.ThreadPage(emptyList(), listOf(rootItem))

        // 1. Stop 1 -> local rem1 (2 of 4 sent)
        answers.tap(rootCard, "send")!!.join()
        val page1 = basePage.withLocalRemainders(answers.localRemainders.value)
        assertEquals("dec_rem1", page1.latestRef("dec_1"))
        val rem1 = page1.card("dec_rem1")!!.card!!
        assertEquals(listOf("One", "Two"), page1.remainderChain("dec_rem1")?.sentBubbles)
        assertEquals("2 of 4 sent. Lena wrote since.", page1.remainderChain("dec_rem1")?.stopLine(2))
        assertEquals(emptyList<String>(), rem1.quickEdits(null, null, emptyMap(), false))

        // 2. Stop 2 on rem1 BEFORE any host read: overlay on the ORIGINAL basePage (only root) -> rem1 is closed,
        //    only rem2 is open, "3 of 4 sent. Lena wrote again.", no quick edits.
        answers.tap(rem1, "send")!!.join()
        val page2 = basePage.withLocalRemainders(answers.localRemainders.value)
        assertEquals("dec_rem2", page2.latestRef("dec_1"))
        assertFalse(page2.card("dec_rem1")!!.isAnswerable)
        assertEquals(listOf("dec_rem2"), page2.cards.filter { it.isAnswerable }.map { it.ref })
        val rem2 = page2.card("dec_rem2")!!.card!!
        assertEquals(listOf("One", "Two", "Three"), page2.remainderChain("dec_rem2")?.sentBubbles)
        assertEquals("3 of 4 sent. Lena wrote again.", page2.remainderChain("dec_rem2")?.stopLine(1))
        assertEquals(emptyList<String>(), rem2.quickEdits(null, null, emptyMap(), false))

        // 3. Remainder fails BEFORE leaving -> Try again sends rem2 (not root), prior bubbles stay solid
        answers.tap(rem2, "send")!!.join()
        assertEquals("Try again", rem2.buttonLabel(rem2.option("send"), answers.states.value["dec_rem2"], answers.answerGiven("dec_rem2")))
        assertEquals(listOf("One", "Two", "Three"), page2.remainderChain("dec_rem2")?.sentBubbles)
        answers.tap(rem2, "send")!!.join()
        assertEquals(
            listOf("dec_1" to "v_root", "dec_rem1" to "v_rem1", "dec_rem2" to "v_rem2", "dec_rem2" to "v_rem2"),
            call.requests.map { it.ref to it.cardVersion },
        )
        assertTrue(answers.states.value["dec_rem2"] is ActionState.Succeeded)

        // 4. Remainder ends mayHaveGone -> Send is NOT offered and a second tap refuses to leave
        val mayHaveGone = """{"ref":"dec_mhg","kind":"agent question","send":{"state":"may_have_gone","canRetry":false,"reason":"No word from WhatsApp."}}"""
        val mhgAnswers = answers(says(mayHaveGone))
        val mhgRem = drafted(fields = """"bubbles":["Three","Four"]""").copy(ref = "dec_mhg", cardVersion = "v_mhg", remainderOf = "dec_1")
        mhgAnswers.tap(mhgRem, "send")!!.join()
        assertFalse("send" in mhgAnswers.offered(mhgRem))
        assertNull(mhgAnswers.tap(mhgRem, "send"))

        // 5. Older host (no `remainderOf` / root absent): remainder draws alone safely; cycle guard terminates cleanly
        val standaloneRem = RequestThreadItem("dec_solo", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = mhgRem.copy(ref = "dec_solo", remainderOf = null))
        assertNull(RemainderChain.of(standaloneRem) { null })
        val cycA = RequestThreadItem("a", state = RequestThreadItem.State.SETTLED, isOpen = false, closed = RequestThreadItem.Closed(stopped = AnswerResult.Stopped(1, 2, null, null, "Stop")), asked = rootCard.copy(ref = "a", remainderOf = "b"))
        val cycB = RequestThreadItem("b", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = rootCard.copy(ref = "b", remainderOf = "a"))
        val cycMap = mapOf("a" to cycA, "b" to cycB)
        assertEquals(listOf("One"), RemainderChain.of(cycB) { cycMap[it] }?.sentBubbles)

        // 6. Relaunch from host read alone + Limit 4 thread hiding: closed root hidden only while remainder is drawn;
        //    if remainder is withdrawn, closed root remains visible (never a Send).
        val relaunchRoot = RequestThreadItem(
            "dec_root", at = Instant.ofEpochSecond(10), state = RequestThreadItem.State.SETTLED, isOpen = false,
            closed = RequestThreadItem.Closed(stopped = AnswerResult.Stopped(2, 4, null, null, "Lena wrote since")),
            asked = rootCard.copy(ref = "dec_root"),
        )
        val relaunchRem = RequestThreadItem(
            "dec_rem_open", at = Instant.ofEpochSecond(20), state = RequestThreadItem.State.NEEDS_YOU, isOpen = true,
            card = drafted(fields = """"bubbles":["Three","Four"]""").copy(ref = "dec_rem_open", remainderOf = "dec_root"),
        )
        val timelineOpen = com.ericedouard.life.thread.ThreadTimeline.of(emptyList(), emptyList(), listOf(relaunchRoot, relaunchRem), java.time.ZoneOffset.UTC)
        assertEquals(listOf("ask-dec_rem_open"), timelineOpen.lines.map { it.key })

        val withdrawnRem = RequestThreadItem(
            "dec_rem_open", at = Instant.ofEpochSecond(20), state = RequestThreadItem.State.OUTDATED, isOpen = false,
            closed = RequestThreadItem.Closed(withdrawn = RequestThreadItem.Closed.Withdrawn(why = "Cancelled")),
            asked = relaunchRem.card,
        )
        val timelineWithdrawn = com.ericedouard.life.thread.ThreadTimeline.of(emptyList(), emptyList(), listOf(relaunchRoot, withdrawnRem), java.time.ZoneOffset.UTC)
        assertTrue("ask-dec_root" in timelineWithdrawn.lines.map { it.key })
        assertFalse(relaunchRoot.isAnswerable)
    }

    @Test fun aRunThatStoppedWithNoRemainderMayHaveGone() = runBlocking {
        val answers = answers(says(fixture("answer_request_for_owner_stopped.json").replace("\"remainder\": \"dec_000000000002\"", "\"remainder\": null")))
        val card = drafted(fields = """"bubbles":["One","Two","Three"]""").copy(ref = "dec_000000000001", cardVersion = "0000000000000001")
        answers.tap(card, "send")!!.join()
        assertEquals(listOf("wait", "later"), answers.offered(card))
        assertTrue(card.isUnsure(answers.states.value[card.ref], answers.answerGiven(card.ref), answers.unsureSends.value))
        assertNull(answers.tap(card, "send"))
    }

    /** What the card draws of a send as it goes: each message loses its dashes once handed over, and only a send that surely
     * sent nothing is tried again. */
    @Test fun aSendIsDrawnFromProofAlone() {
        val card = drafted(fields = """"bubbles":["One","Two"]""")
        val ask = RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU, card = card)
        val send = card.answer(card.option("send"))!!
        fun drawn(state: ActionState?, given: AnswerRequest? = send, unsure: Map<String, UnsureSend> = emptyMap()) =
            deliveryOf(ask, state, given, unsure).let { listOf(it.spoken(0), it.spoken(1)) }
        fun label(state: ActionState?, given: AnswerRequest? = send) = card.buttonLabel(card.option("send"), state, given)
        assertEquals(listOf("Draft", "Draft"), drawn(null, null))
        val first = events(ActionState.Running(), ActionEvent.Passed("handed", t0))
        assertEquals(listOf("Sending", "Draft"), drawn(first))
        val mayHaveGone = failed(CallError.TimedOut)
        assertEquals(listOf("May have gone", "May have gone"), drawn(mayHaveGone))
        assertEquals("he answered something else since", listOf("May have gone", "May have gone"), drawn(null, null, mapOf("dec_1" to UnsureSend(card.cardVersion, false))))
        val notSent = failed(CallError.Refused("Not sent"))
        assertEquals(listOf("Draft", "Draft"), drawn(notSent))
        val brokeAfterHandOver = first.applying(ActionEvent.Failed(notSent.failure))
        assertEquals(listOf("May have gone", "May have gone"), drawn(brokeAfterHandOver))
        assertEquals("Send", label(brokeAfterHandOver))
        // Not sent here, then sent from his iPhone: Life's doubt stands over this phone's older try.
        val sentElsewhere = RequestThreadItem(
            "dec_1", state = RequestThreadItem.State.SETTLED, isOpen = false, asked = card,
            closed = RequestThreadItem.Closed(options = card.options, answer = RequestThreadItem.Closed.Answer(options = listOf("send"))),
        )
        assertTrue(sentElsewhere.isSendUnconfirmed)
        assertEquals("May have gone", deliveryOf(sentElsewhere, notSent, send, emptyMap()).spoken(0))
        assertEquals("one still going says so", "Sending", deliveryOf(sentElsewhere, first, send, emptyMap()).spoken(0))
        assertEquals("his Undo under way is no send", "May have gone", deliveryOf(sentElsewhere, ActionState.Running(), AnswerRequest.undoing("dec_1"), emptyMap()).spoken(0))
        assertEquals("a running send not handed over yet", "Draft", deliveryOf(sentElsewhere, ActionState.Running(), send, emptyMap()).spoken(0))
        assertEquals(listOf("Send", "Try again", "Send"), listOf(label(null, null), label(notSent), label(mayHaveGone)))
        assertEquals("the same tap can only fail again", "Send", label(failed(CallError.Refused("Not done: this card changed since you saw it; read it again."))))
        // Another answer's end, or a send of other words, says nothing of this draft.
        for (other in listOf(card.answer(card.option("wait"))!!, send.copy(cardVersion = "another"))) {
            assertEquals(listOf("Draft", "Draft"), drawn(mayHaveGone, other))
            assertEquals("Send", label(notSent, other))
        }
        assertEquals("Wait", card.buttonLabel(card.option("wait"), notSent, send))
    }

    /** failed-send-forgotten (29 Dec 2026): after a restart nothing said that his Send had been refused. Life's own record says
     * it, with Try again, and gives way to anything newer. */
    @Test fun aSendLifeSaysDidNotGoStaysOnTheCard() {
        fun refused(canRetry: Boolean = true, wrote: String = "null") = drafted(
            ""","notSent":{"at":"2026-12-29T18:34:22Z","canRetry":$canRetry,"reason":"WhatsApp isn't connected right now","wrote":$wrote}""",
        )
        fun line(card: RequestForOwner, state: ActionState? = null, given: AnswerRequest? = null, unsure: Map<String, UnsureSend> = emptyMap()) =
            openLine(state, given, card, unsure, clock24)?.words
        fun label(card: RequestForOwner, state: ActionState? = null, given: AnswerRequest? = null) = card.buttonLabel(card.option("send"), state, given)
        val why = "Not sent: WhatsApp isn't connected right now"
        val card = refused()
        assertEquals(listOf(why, "Try again"), listOf(line(card), label(card)))
        assertEquals("another tap could not work", listOf(why, "Send"), refused(canRetry = false).let { listOf(line(it), label(it)) })
        assertNull("the card says who wrote", line(refused(wrote = """{"at":"2026-12-29T18:34:20Z","by":"Ben","text":"Wait"}""")))
        val send = card.answer(card.option("send"))!!
        assertEquals("Sending…", line(card, ActionState.Running(), send))
        val mayHaveGone = failed(CallError.TimedOut)
        assertTrue(line(card, mayHaveGone, send) != why)
        assertEquals("Send", label(card, mayHaveGone, send))
        val unsure = mapOf(card.ref to UnsureSend(card.cardVersion, false))
        assertTrue(line(card, unsure = unsure)!!.startsWith("Your send may have gone."))
        // Its row holds Life's record until the next read: never "Not sent" over a newer Send that may have gone.
        assertEquals(why, card.notSentLine(null, null, emptyMap()))
        assertEquals(why, card.notSentLine(failed(CallError.Refused("not sent: no")), send, emptyMap()))
        assertNull(card.notSentLine(ActionState.Running(), send, emptyMap()))
        assertNull(card.notSentLine(mayHaveGone, send, emptyMap()))
        assertNull(card.notSentLine(null, null, unsure))
    }

    /** A mail Google refused offers its own account's sign-in beside Try again: the send that just failed first, else Life's
     * record; never from words alone, nor while the same Send is not there to try again (the iPhone's cases). */
    @Test fun aMailGoogleRefusedNamesTheAccountToSignInTo() {
        fun mail(address: String? = "ana@example.test", canRetry: Boolean = true) = card(
            options,
            """"draft":{"to":"kit@example.test","channel":"gmail","from":"ana@example.test","text":"Hi"},"notSent":{"at":"2027-01-02T09:00:00Z",
            "canRetry":$canRetry,"reason":"Google refused access","wrote":null,"googleAddress":${address?.let { "\"$it\"" }}}""",
        )
        val card = mail()
        val send = card.answer(card.option("send"))!!
        fun address(card: RequestForOwner, state: ActionState? = null, given: AnswerRequest? = null, unsure: Map<String, UnsureSend> = emptyMap()) =
            card.googleAddressToSignIn(state, given, unsure)
        assertEquals("ana@example.test", address(card))
        assertEquals("Try again", card.buttonLabel(card.option("send"), null, null))
        assertNull("the same words, no account", address(mail(address = null)))
        assertNull("past its deadline", address(mail(canRetry = false)))

        val refused = ActionFailure("Not sent: Google refused access", isRetryAllowed = true, googleAddress = "ben@example.test")
        assertEquals("ben@example.test", address(card, ActionState.Failed(refused), send))
        assertNull("the newest failure is another", address(card, ActionState.Failed(refused.copy(googleAddress = null)), send))
        assertNull("another answer failed", address(card, ActionState.Failed(refused), card.answer(card.option("wait"))))
        assertNull(address(card, ActionState.Failed(refused), send.copy(cardVersion = "another")))
        assertNull(address(card, ActionState.Failed(refused.copy(isRetryAllowed = false)), send))

        assertNull(address(card, ActionState.Running(), send))
        assertNull(address(card, succeeded(decoded(sent)), send))
        assertNull(address(card, ActionState.Failed(refused.copy(mayHaveHappened = true)), send))
        assertNull(address(card, unsure = mapOf(card.ref to UnsureSend(card.cardVersion, false))))
    }

    /** A draft macOS refused to send names the app to allow, by Life's own word alone: never from the reason's words, for an app this
     * version doesn't know, or while the same Send is not there to try again (the iPhone's cases). */
    @Test fun aDraftMacOSRefusedNamesTheAppToAllow() {
        fun draft(target: String? = "messages", canRetry: Boolean = true) = card(
            options,
            """"draft":{"to":"Kit","channel":"imessage","text":"Hi"},"notSent":{"at":"2027-01-02T09:00:00Z",
            "canRetry":$canRetry,"reason":"Life isn’t allowed to use Messages (-1743)","wrote":null,"automationTarget":${target?.let { "\"$it\"" }}}""",
        )
        val card = draft()
        val send = card.answer(card.option("send"))!!
        fun target(card: RequestForOwner, state: ActionState? = null, given: AnswerRequest? = null, unsure: Map<String, UnsureSend> = emptyMap()) =
            card.automationToAllow(state, given, unsure)
        assertEquals(AnswerResult.AutomationTarget.MESSAGES, target(card))
        assertEquals(AnswerResult.AutomationTarget.MAIL, target(draft("mail")))
        assertEquals("Try again", card.buttonLabel(card.option("send"), null, null))
        assertNull("the same words, no app", target(draft(null)))
        assertNull("an app this version has no words for", target(draft("calendar")))
        assertNull("past its deadline", target(draft(canRetry = false)))

        val refused = ActionFailure("Not sent", isRetryAllowed = true, automationTarget = AnswerResult.AutomationTarget.MAIL)
        assertEquals(AnswerResult.AutomationTarget.MAIL, target(card, ActionState.Failed(refused), send))
        assertNull("the newest failure is another", target(card, ActionState.Failed(refused.copy(automationTarget = null)), send))
        assertNull("another answer failed", target(card, ActionState.Failed(refused), card.answer(card.option("wait"))))
        assertNull(target(card, ActionState.Failed(refused.copy(isRetryAllowed = false)), send))
        assertNull(target(card, ActionState.Running(), send))
        assertNull(target(card, succeeded(decoded(sent)), send))
        assertNull(target(card, ActionState.Failed(refused.copy(mayHaveHappened = true)), send))
        assertNull(target(card, unsure = mapOf(card.ref to UnsureSend(card.cardVersion, false))))
    }

    @Test fun aSendStoppedByAMessageSaysWhoAndGoesAnywayOnTheCardThatShowsIt() {
        val card = drafted()
        val send = card.answer(card.option("send"))!!
        val stopped = ActionState.Failed(ActionFailure("Not sent", isRetryAllowed = true, wrote = AnswerResult.Wrote(by = "Kit", text = "Make it nine?")))
        // This version is refused again: Send waits for the card that carries the message.
        assertEquals(SendBlock("Kit", "Make it nine?", canSend = false), card.sendBlock(stopped, send))
        val read = card.copy(cardVersion = "v2", blockedBy = RequestForOwner.BlockedBy("2026-12-18T10:00:00Z", "Kit", "Make it nine?"))
        assertEquals(SendBlock("Kit", "Make it nine?", canSend = true), read.sendBlock(stopped, send))
        assertEquals("Send anyway", read.buttonLabel(read.option("send"), stopped, send))
        // His own words since, or no message: nothing stands in the way.
        assertNull(card.copy(cardVersion = "v3").sendBlock(stopped, send))
        assertNull(card.sendBlock(null, null))
    }

    @Test fun aSendFromTheChatSaysSoBesideTheTapsKeyNeverAsAnArgument() {
        val fromChat = AnswerRequest("dec_1", listOf("send"), "v1", isFromChat = true)
        // An older Life refuses an argument it doesn't know.
        assertEquals(setOf("ref", "options", "cardVersion"), fromChat.arguments.keys)
        fun meta(isFromChat: Boolean) = Json.parseToJsonElement(
            MCPClient.envelope("answer_request_for_owner", fromChat.arguments, null, "tap", isFromChat),
        ).jsonObject["params"]!!.jsonObject["_meta"]!!.jsonObject
        assertEquals("true", meta(true)["life/fromChat"].toString())
        assertNull(meta(false)["life/fromChat"])
    }

    @Test fun aMovedCardSaysTheDraftChanged() {
        val refused = CallError.Refused("not done: this card changed since you saw it; read it again")
        val failure = ActionFailure.of(refused)
        assertEquals(ActionFailure.DRAFT_CHANGED, failure.reason)
        // Never a Try again that cannot work: every answer stays, with why.
        val bar = DraftBarState.of(ActionState.Failed(failure), tapped = "send", send = "send", isRedrafting = false)
        assertEquals(DraftBarState.Open(ActionFailure.DRAFT_CHANGED), bar)
        assertTrue(DraftBarState.Control.TRY_AGAIN !in bar.controls)
    }

    /** Once Life's read has the draft that changed, its line says what did. */
    @Test fun aChangedDraftSaysWhatChanged() {
        val old = Draft(to = "Lena", channel = "whatsapp", text = "At six")
        fun line(new: Draft, isTimeChanged: Boolean = false) = draftChangedLine(old, new, isTimeChanged)
        assertEquals("The message changed. Check it, then send.", line(old.copy(text = "At seven")))
        assertEquals("The files changed. Check it, then send.", line(old.copy(files = listOf(Draft.File("menu.pdf", 3)))))
        assertEquals("The recipient changed. Check it, then send.", line(old.copy(to = "Ben")))
        assertEquals("The time changed. Check it, then send.", line(old, isTimeChanged = true))
        assertEquals("This draft changed. Check it, then send.", line(old.copy(to = "Ben", text = "At seven")))
        // Nothing he can see moved: never said to have changed.
        assertEquals("Check this draft, then send.", line(old))
    }

    /** With no card there, only what says nothing of its words. */
    @Test fun onlyLaterUndoStopAndAMarkGoWithoutTheCard() = runBlocking {
        val call = says(done, done, done, done)
        val answers = answers(call)
        for (refused in listOf(
            AnswerRequest("dec_1", listOf("send")), AnswerRequest("dec_1", listOf("send"), "v"), AnswerRequest.revising("dec_1", "Shorter"),
            AnswerRequest.editing("dec_1", listOf(AnswerRequest.Edit.Bubble(0, "Hi"))), AnswerRequest.undoing("dec_1").copy(options = listOf("send")),
            AnswerRequest.later("dec_1").copy(note = "and this"),
        )) assertNull(refused.toString(), answers.tell(refused))
        for (told in listOf(
            AnswerRequest.later("dec_1"), AnswerRequest.undoing("dec_1"), AnswerRequest.stoppingRevision("dec_1"), AnswerRequest.rating("dec_1", RatingMark.GOOD),
        )) assertNotNull(answers.tell(told)?.join())
        assertEquals(4, call.requests.size)
    }

    @Test fun proofBoundApprovalsFailClosedInAnswersWhileDeclinesAndNotesGo() = runBlocking {
        val call = says(done, done, done)
        val answers = answers(call)
        val sha = "b".repeat(64)
        val review = ""","reviewFiles":[{"index":0,"id":"file_$sha","name":"flyer.pdf","mime":"application/pdf","size":256,"sha256":"$sha","available":true}]"""

        val proofDraft = drafted(more = review)
        assertNull(answers.tap(proofDraft, "send"))
        assertNull(answers.tap(proofDraft, "wait"))

        val proofChoice = card(
            options = """[{"id":"opt_a","label":"Terracotta","requiresProofReview":true},{"id":"opt_b","label":"Navy","requiresProofReview":false},{"id":"drop","label":"Drop","plainNo":true,"requiresProofReview":false}]""",
            more = """"reviewFiles":[{"index":0,"id":"file_$sha","name":"a.png","mime":"image/png","size":10,"sha256":"$sha","optionId":"opt_a","available":true}]""",
        )
        assertNull(answers.tap(proofChoice, "opt_a"))
        // Option not bound to any review file, plainNo decline, and revision note remain allowed.
        answers.tap(proofChoice, "opt_b")!!.join()
        answers.tap(proofChoice, "drop")!!.join()
        answers.answer(proofChoice.answer("Please revise")!!, proofChoice, DRAWN_DRAFT_FIELDS)!!.join()

        val proofMulti = card(
            options = """[{"id":"a","label":"A"},{"id":"b","label":"B"},{"id":"none","label":"None","plainNo":true}]""",
            more = """"multiSelect":true$review""",
        )
        assertNull(answers.answer(proofMulti.answer(setOf("a", "b"))!!, proofMulti, DRAWN_DRAFT_FIELDS))
        assertEquals(3, call.requests.size)
    }

    @Test fun cancelledOwnerCheckShowsReasonOnSameVersionHidesOnNextAndButtonWorksAgain() = runBlocking {
        val call = says(done)
        var shouldPass = false
        val answers = answers(call, check = OwnerCheck {
            if (shouldPass) passed() else OwnerCheck.Outcome.NotPassed("You cancelled. Nothing was sent.")
        })
        val confirmV1 = card(itsMe).copy(ref = "dec_confirm", cardVersion = "v1")
        val confirmV2 = card(itsMe).copy(ref = "dec_confirm", cardVersion = "v2")
        answers.tap(confirmV1, "confirm", cardNow = { confirmV1 })!!.join()
        // Nothing left the phone, yet cardAnswer is recorded for v1 so RequestCard shows the failure.
        assertEquals(0, call.requests.size)
        assertNotNull(answers.cardAnswer("dec_confirm", "v1"))
        val failed = answers.states.value["dec_confirm"] as? ActionState.Failed
        assertEquals("You cancelled. Nothing was sent.", failed?.failure?.reason)
        // A newer version v2 still hides v1's failure.
        assertNull(answers.cardAnswer("dec_confirm", confirmV2.cardVersion))
        // Tapping the same button again once the check passes sends cleanly.
        shouldPass = true
        answers.tap(confirmV1, "confirm", cardNow = { confirmV1 })!!.join()
        assertEquals(1, call.requests.size)
        assertTrue(answers.states.value["dec_confirm"] is ActionState.Succeeded)
    }

    @Test fun forgetNeverErasesMayHaveHappenedOrPartlySent() = runBlocking {
        val mhg = """{"ref":"dec_cal","kind":"agent question","send":{"state":"may_have_gone","canRetry":false,"reason":"No word."}}"""
        val stop = """{"ref":"dec_part","kind":"agent question","send":{"state":"may_have_gone","canRetry":false,"reason":"1 of 2 sent."},"stopped":{"sent":1,"of":2,"remainder":"dec_r","remainderCardVersion":"v2","why":"Lena wrote"}}"""
        val call = says(mhg, stop)
        val answers = answers(call)
        val calCard = card("""[{"id":"add","label":"Add to calendar","adds":true}]""").copy(ref = "dec_cal")
        val draftCard = drafted(fields = """"bubbles":["One","Two"]""").copy(ref = "dec_part", cardVersion = "v1")

        answers.tap(calCard, "add")!!.join()
        answers.forget("dec_cal")
        assertTrue((answers.states.value["dec_cal"] as? ActionState.Failed)?.failure?.mayHaveHappened == true)
        assertNull(answers.tap(calCard, "add"))

        answers.tap(draftCard, "send")!!.join()
        answers.forget("dec_part")
        assertNotNull((answers.states.value["dec_part"] as? ActionState.Failed)?.failure?.stopped)
        assertNull(answers.tap(draftCard, "send"))
        assertEquals(2, call.requests.size)
    }

    /** A3 routing & eligibility: right option & version, "Something else" (options: []), card changed closes bar,
     * ✕/Back/switching sets words aside and restores them, and "Something else" is absent on excluded card kinds. */
    @Test fun onePlaceToTypeRoutingAndSomethingElseEligibility() = runBlocking {
        val store = DraftEditStore()
        val called = CardAnswer("dec_call", "v1", "called", "I called", "Call the bike shop", null)
        val other = called.copy(option = null, label = "Something else")
        store.openAnswer(called)
        store.setAnswerWords(called.target, "Left a voicemail")
        store.closeAnswer()
        store.openAnswer(other)
        assertEquals("", store.answerWords(other.target))
        store.setAnswerWords(other.target, "Friday")
        store.cardVersionChanged(called.ref, "v2")
        assertNull(store.answer)
        val revised = other.copy(cardVersion = "v2")
        store.openAnswer(revised)
        assertEquals("", store.answerWords(revised.target))
        assertEquals("", store.answerWords(other.copy(ref = "dec_other").target))
        store.openAnswer(other)
        assertEquals("Friday", store.answerWords(other.target))
        store.closeAnswer(sent = true)
        assertEquals("", store.answerWords(other.target))
        assertEquals("Left a voicemail", store.answerWords(called.target))

        // 5. "Something else" eligibility: true on agent question with no draft; false on excluded kinds.
        val agentQ = card("""[{"id":"called","label":"I called","takes":"note"}]""")
        assertTrue(agentQ.takesSomethingElse)
        assertFalse(drafted().takesSomethingElse)
        assertFalse(card("""[{"id":"ok","label":"OK"}]""").copy(asker = "life", agent = null).takesSomethingElse)
        assertFalse(card("""[{"id":"si","label":"Sign in","signsIn":true}]""").takesSomethingElse)
        assertFalse(card("""[{"id":"ad","label":"Run","runsAdmin":true}]""").takesSomethingElse)
        assertFalse(card(itsMe).takesSomethingElse)

        // 6. Submitting free words ("Something else") sends options: [] with note and cardVersion.
        val call = says(done)
        val answers = answers(call)
        val freeReq = AnswerRequest(agentQ.ref, emptyList(), agentQ.cardVersion, note = "Next Tuesday works")
        answers.answer(freeReq, agentQ, DRAWN_DRAFT_FIELDS)!!.join()
        assertEquals(listOf(freeReq), call.requests)
    }
}
