package com.ericedouard.life.answers

import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.changeUnderWay
import com.ericedouard.life.cards.chatAddress
import com.ericedouard.life.cards.closedLine
import com.ericedouard.life.cards.deliveryOf
import com.ericedouard.life.cards.quickEdits
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His Discard of a draft (the iPhone's `DraftTapsTests`), and his change of one. */
class DiscardsTest {
    private val scope = CoroutineScope(Dispatchers.Unconfined + Job())
    private var pairing: String? = "mac"
    private val done = """{"ref":"dec_1","kind":"agent question"}"""
    private val sent = """{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}"""
    private val options = """[{"id":"send","label":"Send","outgoing":true},{"id":"no","label":"Discard","role":"discard","discards":true}]"""
    private val card = card(options, """"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"},"agent":"a","edits":["Shorter","Warmer","Ask when","Longer"]""")
    private val open = RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU, card = card)
    private val discard = card.answer(card.option("no"))!!

    /** Each Undo's time, ended by hand. */
    private val undos = mutableListOf<CompletableDeferred<Unit>>()
    private val refusals = mutableListOf<String>()
    private var ended = 0

    private fun answers(call: AnswerCall) = Answers(call, MemoryRecords(), { pairing }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {})
    private fun discards(answers: Answers) = Discards(answers, scope) { CompletableDeferred<Unit>().also { undos += it }.await() }
    private fun Discards.tap() = discard(card.option("no"), card, DRAWN_DRAFT_FIELDS, { card }, { ended++ }, { refusals += it })
    private fun Discards.hides(ask: RequestThreadItem = open) = ask.isDiscarded(gone.value)

    @After fun ends() = scope.coroutineContext[Job]!!.cancel()

    @Test fun aDiscardHidesThatVersionAtOnceAndGoesOnlyAfterItsUndo() {
        val call = ScriptedCall({ done })
        val discards = discards(answers(call))
        assertFalse(discards.hides())
        assertTrue(discards.tap())
        assertTrue(discards.hides() && call.requests.isEmpty())
        assertFalse("a second tap is the same one", discards.tap())
        assertFalse("a newer version is another draft", discards.hides(open.copy(card = card.copy(cardVersion = "0000000000000002"))))
        undos.single().complete(Unit)
        assertEquals(listOf(discard), call.requests)
        assertTrue(discards.hides() && ended == 1 && refusals.isEmpty())
    }

    @Test fun undoSendsNothingAndANewDiscardHasItsOwnTime() {
        val call = ScriptedCall({ done })
        val discards = discards(answers(call))
        discards.tap()
        discards.undo("dec_1")
        assertFalse(discards.hides())
        discards.tap()
        undos.first().complete(Unit)
        assertTrue("the first one's time ends nothing", call.requests.isEmpty() && discards.hides())
        discards.undo("dec_1")
        undos.last().complete(Unit)
        assertTrue(call.requests.isEmpty() && !discards.hides())
    }

    @Test fun leavingTheAppEndsTheUndoAndDiscardsOnce() {
        val call = ScriptedCall({ done })
        val discards = discards(answers(call))
        discards.tap()
        discards.endAll()
        discards.undo("dec_1")
        undos.single().complete(Unit)
        assertEquals(1, call.requests.size)
        assertTrue(discards.hides())
    }

    @Test fun lifesRefusalBringsTheDraftBackWithWhy() {
        val discards = discards(answers(ScriptedCall({ throw CallError.Refused("It was edited since.") })))
        discards.tap()
        undos.single().complete(Unit)
        assertFalse(discards.hides())
        assertEquals(listOf("It was edited since."), refusals)
    }

    @Test fun outOfReachItWaitsAndStaysAway() {
        val call = ScriptedCall({ done })
        val answers = answers(call)
        val discards = discards(answers)
        answers.lost()
        discards.tap()
        undos.single().complete(Unit)
        assertTrue(discards.hides() && call.requests.isEmpty() && refusals.isEmpty())
        answers.reached()
        assertEquals(listOf(discard), call.requests)
        assertTrue(discards.hides())
    }

    /** Tapped under one pairing, given to no other. */
    @Test fun anotherPairingNeverHearsIt() {
        val call = ScriptedCall({ done })
        val discards = discards(answers(call))
        discards.tap()
        pairing = "new"
        undos.single().complete(Unit)
        assertTrue(call.requests.isEmpty() && refusals.isEmpty() && !discards.hides())
        discards.tap()
        discards.clear()
        undos.last().complete(Unit)
        assertTrue(call.requests.isEmpty() && !discards.hides())
    }

    /** Closed by Life's record, then opened again by his Undo on another phone: the same version is his to answer here. */
    @Test fun anUndoFromAnotherPhoneOpensItHereToo() {
        val answers = answers(ScriptedCall({ done }, { sent }))
        val discards = discards(answers)
        fun closed(given: String, sent: RequestThreadItem.Closed.Sent? = null) = RequestThreadItem(
            "dec_1", state = RequestThreadItem.State.SETTLED, isOpen = false, asked = card,
            closed = RequestThreadItem.Closed(options = card.options, answer = RequestThreadItem.Closed.Answer(options = listOf(given)), sent = sent),
        )
        discards.tap()
        undos.single().complete(Unit)
        answers.saw(listOf(open))
        assertTrue("a read under way still has it open", discards.hides())
        answers.saw(listOf(closed("no")))
        assertFalse(discards.hides())

        val send = card.answer(card.option("send"))!!
        answers.answer(send, card, DRAWN_DRAFT_FIELDS)
        fun word() = deliveryOf(open, answers.states.value["dec_1"], answers.answerGiven("dec_1"), answers.unsureSends.value).spoken(0)
        answers.saw(listOf(closed("send")))
        assertEquals("Life has not recorded it yet", "Sent", word())
        answers.saw(listOf(closed("send", RequestThreadItem.Closed.Sent())))
        assertEquals("Draft", word())
    }

    @Test fun aReadThatLandsWhileHeSendsNeverSaysItIsNotConfirmed() {
        val asked = RequestThreadItem(
            "dec_1", state = RequestThreadItem.State.SETTLED, isOpen = false, asked = card,
            closed = RequestThreadItem.Closed(options = card.options, answer = RequestThreadItem.Closed.Answer(options = listOf("send"))),
        )
        val send = card.answer(card.option("send"))!!
        assertEquals("Sending…", closedLine(asked, ActionState.Running(), send, clock24).words)
        assertEquals("Not confirmed as sent. Check the chat.", closedLine(asked, null, null, clock24).words)
    }

    // His change of a draft

    @Test fun aQuickChangeIsOfferedOnlyWhereItCanGo() {
        fun edits(state: ActionState? = null, given: AnswerRequest? = null, of: RequestForOwner = card, isOutOfReach: Boolean = false) =
            of.quickEdits(state, given, emptyMap(), isOutOfReach)
        assertEquals(listOf("Shorter", "Warmer", "Ask when"), edits())
        assertTrue(edits(isOutOfReach = true).isEmpty())
        assertTrue(edits(ActionState.Running(), discard).isEmpty())
        assertTrue(edits(failed(CallError.TimedOut), card.answer(card.option("send"))).isEmpty())
        assertTrue(edits(of = card.copy(agent = null, asker = "life")).isEmpty())
    }

    @Test fun whileLifeChangesItTheCardSaysSoAndHeMayStop() {
        val revising = AnswerRequest.revising("dec_1", "Shorter", card.cardVersion)
        val says = "Life is changing it: “Shorter”. Send waits for the new words."
        assertNull(card.changeUnderWay(null, null))
        assertEquals(says, card.changeUnderWay(ActionState.Running(), revising)?.words)
        assertNull("words asked of another version", card.changeUnderWay(ActionState.Running(), revising.copy(cardVersion = "another")))
        assertNull("Life did not take it", card.changeUnderWay(failed(CallError.Refused("No")), revising))
        fun revision(state: String) = card(options, """"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"},"agent":"a","revision":{"at":"2026-12-18T10:00:00Z","words":"Shorter","state":"$state"}""")
        val redoing = revision("redoing")
        assertEquals(says, redoing.changeUnderWay(null, null)?.words)
        assertEquals("Stopping…", redoing.changeUnderWay(ActionState.Running(), AnswerRequest.stoppingRevision("dec_1"))?.words)
        assertNull(revision("not_changed").changeUnderWay(null, null))
        assertTrue(redoing.quickEdits(null, null, emptyMap(), false).isEmpty())
    }

    /** Where he looks whether a send went: that very chat, or nowhere. */
    @Test fun onlyTheChatsOwnWebAddressOpens() {
        fun at(url: String, more: String = "") = card(options, """"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"},"networkIdentity":{"openUrl":"$url"}$more""").chatAddress
        assertEquals("https://wa.me/33600000001", at("https://wa.me/33600000001"))
        assertNull(at("sms:+33600000001"))
        val guess = """{"ref":"person:inf_kit","cardVersion":"1","group":"guessed person","title":"t","question":"q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}"""
        assertNull(at("https://wa.me/33600000001", ""","confirm":[$guess]"""))
        assertNull(card.chatAddress)
    }

    /** A change names the version he saw, and Stop goes once Life has the change. */
    @Test fun aChangeGoesThenItsStop() {
        val landing = CompletableDeferred<Unit>()
        val call = ScriptedCall({ landing.await(); fixture("answer_request_for_owner_revising.json") }, { done })
        val answers = answers(call)
        val revising = AnswerRequest.revising("dec_1", "Shorter", card.cardVersion)
        answers.answer(revising, card, DRAWN_DRAFT_FIELDS)
        answers.tell(AnswerRequest.stoppingRevision("dec_1"))
        assertEquals(listOf(revising), call.requests)
        landing.complete(Unit)
        assertEquals(listOf(revising, AnswerRequest.stoppingRevision("dec_1")), call.requests)
    }
}
