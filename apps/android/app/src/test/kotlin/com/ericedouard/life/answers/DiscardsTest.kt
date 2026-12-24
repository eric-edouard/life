package com.ericedouard.life.answers

import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.changeUnderWay
import com.ericedouard.life.cards.chatAddress
import com.ericedouard.life.cards.closedLine
import com.ericedouard.life.cards.deliveryOf
import com.ericedouard.life.cards.quickEdits
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.thread.ThreadModel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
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
    private val unsures = mutableListOf<String>()
    private var ended = 0

    private fun answers(call: AnswerCall) = Answers(call, MemoryRecords(), { pairing }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {})
    private fun discards(answers: Answers) = Discards(answers, scope) { CompletableDeferred<Unit>().also { undos += it }.await() }
    private fun Discards.tap() = discard(card.option("no"), card, DRAWN_DRAFT_FIELDS, { card }, { ended++ }, { refusals += it }, { unsures += it })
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
        assertTrue(unsures.isEmpty())
    }

    @Test fun aLostOrUnsureDiscardCallsUnsureNeverRefused() {
        val unsureCases = listOf<Pair<String, Array<suspend ((String) -> Unit) -> String>>>(
            "timed out" to arrayOf({ throw CallError.TimedOut }),
            "stream dropped" to Array(LifeActions.TRIES) { { throw CallError.StreamDropped } },
            "502 after send" to arrayOf({ throw CallError.Failed("Life answered 502.") }),
            "unreadable answer" to arrayOf({ "not json" }),
            "dropped then refused" to arrayOf({ throw CallError.StreamDropped }, { throw CallError.Refused("Not now.") }),
        )
        for ((label, script) in unsureCases) {
            undos.clear(); refusals.clear(); unsures.clear()
            val discards = discards(answers(ScriptedCall(*script)))
            discards.tap()
            undos.single().complete(Unit)
            assertFalse(label, discards.hides())
            assertTrue("$label must not call refused", refusals.isEmpty())
            assertEquals("$label must call unsure once", 1, unsures.size)
        }
    }

    @Test fun aSilentDiscardCallsUnsureNeverRefused() {
        var clock = t0
        val beat = CompletableDeferred<Unit>()
        val hang = CompletableDeferred<Unit>()
        val answers = Answers(
            { _, _, _, _ -> hang.await(); done },
            MemoryRecords(), { pairing }, scope,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled },
            now = { clock }, pause = {}, beat = { beat.await() },
        )
        val discards = discards(answers)
        discards.tap()
        undos.single().complete(Unit)
        clock = t0.plusSeconds(MacSilence.NO_ANSWER_AFTER.seconds + 1)
        beat.complete(Unit)
        hang.complete(Unit)
        assertFalse(discards.hides())
        assertTrue(refusals.isEmpty())
        assertEquals(listOf(MacSilence.NO_ANSWER), unsures)
    }

    @Test fun aRefusedOrUnsentDiscardCallsRefusedNeverUnsure() {
        val refusedCases = listOf<Pair<String, Array<suspend ((String) -> Unit) -> String>>>(
            "refused" to arrayOf({ throw CallError.Refused("It was edited since.") }),
            "unreachable" to Array(LifeActions.TRIES) { { throw CallError.Unreachable } },
            "unsent" to Array(LifeActions.TRIES) { { throw CallError.Unsent("Too busy.") } },
            "key unusable" to arrayOf({ throw CallError.KeyUnusable }),
        )
        for ((label, script) in refusedCases) {
            undos.clear(); refusals.clear(); unsures.clear()
            val discards = discards(answers(ScriptedCall(*script)))
            discards.tap()
            undos.single().complete(Unit)
            assertFalse(label, discards.hides())
            assertEquals("$label must call refused once", 1, refusals.size)
            assertTrue("$label must not call unsure", unsures.isEmpty())
        }
    }

    @Test fun aDroppedDiscardThatGoesOutOfReachQueuesWithSameKeyAndNeverComplains() {
        lateinit var answers: Answers
        val keys = mutableListOf<String>()
        var tries = 0
        answers = answers { _, key, _, _ ->
            keys += key
            tries++
            if (tries <= LifeActions.TRIES) {
                if (tries == LifeActions.TRIES) answers.lost()
                throw CallError.StreamDropped
            }
            done
        }
        val discards = discards(answers)
        discards.tap()
        undos.single().complete(Unit)
        assertTrue(discards.hides())
        assertEquals(1, answers.queued.value.size)
        assertTrue(refusals.isEmpty() && unsures.isEmpty())
        answers.reached()
        assertEquals(LifeActions.TRIES + 1, keys.size)
        assertEquals(1, keys.toSet().size)
        assertTrue(discards.hides())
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

    /** Only a read started after the discard succeeded may reopen the card; re-discarding the same version hides at once. */
    @Test fun anOpenCardReopensOnlyOnAReadStartedAfterDiscardSucceeded() {
        val call = ScriptedCall({ done }, { done })
        val answers = answers(call)
        val discards = discards(answers)
        val readBefore = answers.beginRead()
        discards.tap()
        undos.single().complete(Unit)
        assertTrue(discards.hides())
        answers.saw(listOf(open), readBefore)
        assertTrue("a read started before discard succeeded must keep hiding it", discards.hides())
        val readAfter = answers.beginRead()
        answers.saw(listOf(open), readAfter)
        assertFalse("a read started after discard succeeded reopens it", discards.hides())

        // Re-discarding the exact same ref, version and option hides it immediately (not conflated in asked).
        assertTrue(discards.tap())
        assertTrue("re-discard must hide at once", discards.hides())
        val readDuringSecond = answers.beginRead()
        undos.last().complete(Unit)
        answers.saw(listOf(open), readDuringSecond)
        assertTrue("an in-flight read started before the second discard succeeded keeps hiding it", discards.hides())
        assertEquals(2, call.requests.size)
        answers.saw(listOf(open), answers.beginRead())
        assertFalse(discards.hides())
    }

    /** Queued offline, then flushed when a read arrives: that read started before the flush succeeded, so it keeps hiding it. */
    @Test fun aDiscardQueuedWhileOfflineIsNotClearedByTheReadThatFlushedIt() {
        val call = ScriptedCall({ done })
        val answers = answers(call)
        val discards = discards(answers)
        answers.lost()
        discards.tap()
        undos.single().complete(Unit)
        assertTrue(discards.hides() && call.requests.isEmpty())
        val readFlushing = answers.beginRead()
        answers.reached()
        assertEquals(listOf(discard), call.requests)
        answers.saw(listOf(open), readFlushing)
        assertTrue("the read that triggered the flush started before discard succeeded", discards.hides())
        answers.saw(listOf(open), answers.beginRead())
        assertFalse(discards.hides())
    }

    @Test fun aSendStillOpenInALaterReadIsNotClearedAsAnUndo() {
        val answers = answers(ScriptedCall({ sent }))
        val send = card.answer(card.option("send"))!!
        answers.answer(send, card, DRAWN_DRAFT_FIELDS)
        fun word() = deliveryOf(open, answers.states.value["dec_1"], answers.answerGiven("dec_1"), answers.unsureSends.value).spoken(0)
        assertEquals("Sent", word())
        answers.saw(listOf(open), answers.beginRead())
        assertEquals("Sent", word())
    }

    @Test fun anotherPairingClearsReadMarkAndNeverReopensNewPairingDiscard() {
        val call = ScriptedCall({ done }, { done })
        val answers = answers(call)
        val discards = discards(answers)
        discards.tap()
        undos.single().complete(Unit)
        val oldRead = answers.beginRead()
        pairing = "new"
        discards.clear()
        discards.tap()
        undos.last().complete(Unit)
        assertTrue(discards.hides())
        answers.saw(listOf(open), oldRead)
        assertTrue("an old read number must never reopen a new pairing's discard", discards.hides())
        answers.saw(listOf(open), answers.beginRead())
        assertFalse(discards.hides())
    }

    /** A queued offline discard survives a restart (recreated Answers + Discards on the same records) and stays hidden through flush until a newer read settles it. */
    @Test fun aQueuedDiscardStaysHiddenAcrossRestartAndFlushUntilNewerRead() {
        val records = MemoryRecords()
        val firstCall = ScriptedCall({ done })
        val firstAnswers = Answers(firstCall, records, { pairing }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {})
        val firstDiscards = discards(firstAnswers)
        firstAnswers.lost()
        assertTrue(firstDiscards.tap())
        undos.single().complete(Unit)
        assertTrue(firstDiscards.hides())
        assertEquals(1, firstAnswers.queued.value.size)

        // Simulate app restart: fresh Answers + Discards sharing persisted records.
        val secondCall = ScriptedCall({ done })
        val secondAnswers = Answers(secondCall, records, { pairing }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {})
        val secondDiscards = discards(secondAnswers)
        assertTrue("restored queued discard must hide the draft immediately after restart", secondDiscards.hides())

        val inFlightRead = secondAnswers.beginRead()
        secondAnswers.reached()
        assertEquals(listOf(discard), secondCall.requests)
        assertTrue("flushed discard stays hidden until a newer read settles it", secondDiscards.hides())

        secondAnswers.saw(listOf(open), inFlightRead)
        assertTrue("in-flight read started before flush succeeded keeps hiding it", secondDiscards.hides())

        secondAnswers.saw(listOf(open), secondAnswers.beginRead())
        assertFalse("later read showing card open after undo elsewhere reopens it", secondDiscards.hides())
    }

    /** Dropped stream (unsure, repeatable) followed by a second tap failing before leaving (same tap key) must stay unsure, never a false refusal; a definitive refusal clears it. */
    @Test fun aSecondUnsentAttemptAfterTimeoutStaysUnsureUntilLifeSettlesIt() {
        val replies = buildList<suspend ((String) -> Unit) -> String> {
            repeat(LifeActions.TRIES) { add { throw CallError.StreamDropped } }
            repeat(LifeActions.TRIES) { add { throw CallError.Unreachable } }
            add { throw CallError.Refused("Already handled") }
        }
        val call = ScriptedCall(*replies.toTypedArray())
        val discards = discards(answers(call))
        // Attempt 1: reaches Life and connection drops -> unsure, tap key persisted with mayBeLost = true.
        assertTrue(discards.tap())
        undos.last().complete(Unit)
        assertEquals(1, unsures.size)
        assertTrue(refusals.isEmpty())

        // Attempt 2: fails before leaving while reusing the same unresolved tap key -> still unsure.
        assertTrue(discards.tap())
        undos.last().complete(Unit)
        assertEquals(2, unsures.size)
        assertTrue("unsent retry on unresolved tap key must not become a false refusal", refusals.isEmpty())

        // Attempt 3: reaches Life and gets a definitive refusal -> now refused.
        assertTrue(discards.tap())
        undos.last().complete(Unit)
        assertEquals(2, unsures.size)
        assertEquals(listOf("Already handled"), refusals)
    }

    /** Uncertainty persists alongside the tap key across an app restart, so an unsent retry after restart stays unsure. */
    @Test fun aSecondUnsentAttemptAfterTimeoutSurvivesRestart() {
        val records = MemoryRecords()
        val firstAnswers = Answers(
            ScriptedCall({ throw CallError.TimedOut }), records, { pairing }, scope,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {},
        )
        val firstDiscards = discards(firstAnswers)
        assertTrue(firstDiscards.tap())
        undos.last().complete(Unit)
        assertEquals(1, unsures.size)
        assertTrue(refusals.isEmpty())

        // Restart: new Answers + Discards sharing persisted records.
        val retryReplies = buildList<suspend ((String) -> Unit) -> String> {
            repeat(LifeActions.TRIES) { add { throw CallError.Unreachable } }
            add { throw CallError.Refused("Already handled") }
        }
        val secondAnswers = Answers(
            ScriptedCall(*retryReplies.toTypedArray()), records, { pairing }, scope,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {},
        )
        val secondDiscards = discards(secondAnswers)
        assertTrue(secondDiscards.tap())
        undos.last().complete(Unit)
        assertEquals(2, unsures.size)
        assertTrue("unsent retry after restart on unresolved tap key must stay unsure", refusals.isEmpty())

        // Definitive refusal settles and clears the tap key.
        assertTrue(secondDiscards.tap())
        undos.last().complete(Unit)
        assertEquals(2, unsures.size)
        assertEquals(listOf("Already handled"), refusals)
    }

    /** A queued offline discard that times out during flush persists its uncertainty so a later unsent tap stays unsure. */
    @Test fun aQueuedDiscardTimeoutDuringFlushKeepsLaterUnsentRetryUnsure() {
        val records = MemoryRecords()
        val replies = buildList<suspend ((String) -> Unit) -> String> {
            add { throw CallError.TimedOut }
            repeat(LifeActions.TRIES) { add { throw CallError.Unreachable } }
        }
        val answers = Answers(
            ScriptedCall(*replies.toTypedArray()), records, { pairing }, scope,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {},
        )
        val discards = discards(answers)
        answers.lost()
        assertTrue(discards.tap())
        undos.last().complete(Unit)
        assertEquals(1, answers.queued.value.size)

        // Reconnect: flush runs and times out (may have gone), persisting mayBeLost on the tap key.
        answers.reached()
        assertFalse(discards.hides())

        // User taps Discard again and it fails before leaving -> must stay unsure, never a false refusal.
        assertTrue(discards.tap())
        undos.last().complete(Unit)
        assertEquals(1, unsures.size)
        assertTrue("unsent retry after queued flush timeout must stay unsure", refusals.isEmpty())
    }

    /** End-to-end through ThreadModel.refresh(): an in-flight read hides it; a later identical-JSON read reopens it. */
    @Test fun threadModelReadStartedBeforeDiscardKeepsItHiddenAndLaterReadReopensIt() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val readCount = AtomicInteger(0)
            val firstReadStarted = CountDownLatch(1)
            val releaseFirstRead = CountDownLatch(1)
            val openCardJson = """{"ref":"dec_1","cardVersion":"0000000000000001","group":"agent question","title":"t","question":"q","asker":"life","options":$options,"clips":[],"likelyPeople":[],"links":[],"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"},"agent":"a","edits":["Shorter","Warmer","Ask when","Longer"]}"""
            val pageJson = """{"items":[{"kind":"ask","ref":"dec_1","state":"needs_you","isOpen":true,"requestForOwner":$openCardJson}]}"""
            life.mcp = { exchange, body ->
                val tool = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject["name"]!!.jsonPrimitive.content
                assertEquals("read_life_conversation", tool)
                if (readCount.incrementAndGet() == 1) {
                    firstReadStarted.countDown()
                    releaseFirstRead.await(10, TimeUnit.SECONDS)
                }
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${Json.encodeToString(pageJson)}}]}}""")
            }
            val pairingId = store.held!!.pairingId
            val client = MCPClient(store)
            val localScope = CoroutineScope(coroutineContext + Job())
            val records = MemoryRecords()
            val answers = Answers(
                { _, _, _, _ -> done }, records, { store.held?.pairingId }, localScope,
                { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {},
            )
            val localUndos = mutableListOf<CompletableDeferred<Unit>>()
            val discards = Discards(answers, localScope) { CompletableDeferred<Unit>().also { localUndos += it }.await() }
            val thread = ThreadModel({ store.held?.let { LifeAPI(client, pairingId) } }, answers, localScope, records)
            try {
                val first = launch { assertTrue(thread.refresh()) }
                withContext(Dispatchers.IO) { assertTrue(firstReadStarted.await(10, TimeUnit.SECONDS)) }
                assertTrue(discards.discard(card.option("no"), card, DRAWN_DRAFT_FIELDS, { card }, {}, {}, {}))
                while (localUndos.isEmpty()) yield()
                localUndos.single().complete(Unit)
                while (answers.states.value["dec_1"] !is ActionState.Succeeded) yield()
                yield()
                assertTrue(discards.hides())
                releaseFirstRead.countDown()
                first.join()
                repeat(5) { yield() }
                assertTrue("in-flight read started before discard succeeded keeps hiding it", discards.hides())
                assertTrue(thread.refresh())
                repeat(10) { yield() }
                assertFalse("later read with identical JSON showing card open reopens it", discards.hides())
            } finally {
                releaseFirstRead.countDown()
                localScope.coroutineContext[Job]!!.cancel()
            }
        }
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
