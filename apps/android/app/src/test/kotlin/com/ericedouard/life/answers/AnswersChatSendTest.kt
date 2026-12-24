package com.ericedouard.life.answers

import com.ericedouard.life.connector.ChatPageDraft
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.ListedNetwork
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.SUBMIT_FILES_SILENCE_SECONDS
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.connector.answerRequestForOwner
import com.ericedouard.life.connector.submitSilenceSeconds
import com.ericedouard.life.connector.submitTypedMessage
import com.ericedouard.life.messaging.ChatRef
import com.ericedouard.life.messaging.ComposerBubble
import com.ericedouard.life.messaging.MessageRef
import com.ericedouard.life.messaging.MessagingReach
import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.messaging.OwnerMessageSubmission
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from `ChatSendsTests.swift` (asking, answering, reach, pairing cases) for `Answers`'s typed-send door. */
class AnswersChatSendTest {
    private val ben = ChatRef("whatsapp", "33600000001@s.whatsapp.net")
    private val seen = MessageRef("whatsapp", "whatsapp:${ben.key}/3")
    private val sentJson = File("../../../fixtures/wire/life/answer_request_for_owner_sent.json").readText()
    private val typedFixture = File("../../../fixtures/wire/life/submit_request_for_owner_typed.json").readText()

    private fun typedCard(text: String = "Hi", seenUpTo: MessageRef? = seen) = OwnerComposedMessage.create(
        chat = ben,
        bubbles = listOf(ComposerBubble.Outgoing(text, null)),
        composed = listOf(ComposerBubble(text)),
        seenUpTo = seenUpTo,
    )

    private fun CoroutineScope.makeAnswers(
        pairing: () -> String?,
        call: AnswerCall,
        submitTyped: TypedSubmitCall,
    ) = Answers(
        call = call,
        records = MemoryRecords(),
        pairing = pairing,
        scope = this,
        check = OwnerCheck { OwnerCheck.Outcome.NotPassed("not used") },
        unlock = HostUnlock { HostUnlock.Outcome.Cancelled },
        now = { t0 },
        pause = {},
        submitTyped = submitTyped,
    )

    @Test fun aTypedSendAsksItsCardWithNoKeyThenAnswersTheRefItReturned() = runBlocking {
        val life = FakeLife()
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val keys = mutableListOf<Pair<String, String?>>()
        val calls = mutableListOf<AnswerRequest>()
        val told = mutableListOf<Pair<String, String>>()
        life.answer = { tool ->
            when (tool) {
                "submit_request_for_owner" -> typedFixture
                "answer_request_for_owner" -> sentJson
                else -> error("unexpected tool $tool")
            }
        }
        try {
            val answers = makeAnswers(
                pairing = { store.held?.pairingId },
                call = { request, key, pairingId, onProgress ->
                    calls += request
                    keys += "answer" to key
                    LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress)
                },
                submitTyped = { card, pairingId ->
                    LifeAPI(client, pairingId).submitTypedMessage(card)
                },
            )
            val end = answers.askAndSendTyped(
                card = typedCard("On my way"),
                isReachable = { true },
                sameSecond = { listOf("msg:whatsapp|whatsapp:${ben.key}/2") },
                asked = { ref, version -> told += ref to version },
            )
            assertEquals(listOf("dec_000000000001" to "0000000000000001"), told)
            assertEquals(1, calls.size)
            assertEquals(AnswerRequest("dec_000000000001", listOf("send"), cardVersion = "0000000000000001"), calls.single())
            assertTrue("answer must carry a tap key", keys.single().second!!.isNotBlank())
            assertTrue(end is ChatAnswerEnd.Answered)
            val answered = end as ChatAnswerEnd.Answered
            assertEquals("dec_000000000001", answered.ref)
            assertTrue(answered.state is ActionState.Succeeded)

            // Verify the wire call to submit_request_for_owner had NO answerKey (or idempotencyKey).
            val askBody = life.bodies.first { it.contains("submit_request_for_owner") }
            assertFalse("submit_request_for_owner must carry NO answerKey: $askBody", askBody.contains("answerKey"))
            assertFalse("submit_request_for_owner must carry NO idempotencyKey: $askBody", askBody.contains("idempotencyKey"))
            assertTrue(askBody, askBody.contains("sameSecond"))
        } finally {
            life.close()
        }
    }

    @Test fun outOfReachAsksNothingAndNeverAnswers() = runBlocking {
        var submits = 0
        var answerCalls = 0
        var reachable = false
        val answers = makeAnswers(
            pairing = { "pair-1" },
            call = { _, _, _, _ -> answerCalls++; sentJson },
            submitTyped = { _, _ ->
                submits++
                reachable = false // goes offline right after submit returns
                OwnerMessageSubmission("dec_1", "v1")
            },
        )
        // Out of reach before ask.
        assertEquals(ChatAnswerEnd.OutOfReach, answers.askAndSendTyped(typedCard(), isReachable = { reachable }))
        assertEquals(0, submits)
        assertEquals(0, answerCalls)

        // Goes out of reach between ask and answer: card lapses silently, never answered.
        reachable = true
        assertEquals(ChatAnswerEnd.OutOfReach, answers.askAndSendTyped(typedCard(), isReachable = { reachable }))
        assertEquals(1, submits)
        assertEquals(0, answerCalls)

        // Door's own isOutOfReach flag also refuses even if caller forgets.
        answers.lost()
        assertEquals(ChatAnswerEnd.OutOfReach, answers.askAndSendTyped(typedCard(), isReachable = { true }))
        assertEquals(1, submits)
    }

    @Test fun newMessageWithoutSeenUpToDoesNotGo() = runBlocking {
        var submits = 0
        val answers = makeAnswers(
            pairing = { "pair-1" },
            call = { _, _, _, _ -> sentJson },
            submitTyped = { _, _ -> submits++; OwnerMessageSubmission("dec_1", "v1") },
        )
        val end = answers.askAndSendTyped(typedCard(seenUpTo = null), isReachable = { true })
        assertTrue(end is ChatAnswerEnd.NotAsked)
        assertEquals(0, submits)

        // Edits and reactions require no seenUpTo.
        val edit = OwnerComposedMessage.edit(seen, ben, "Edited", null, listOf(ComposerBubble("Edited")))
        assertTrue(answers.askAndSendTyped(edit, isReachable = { true }) is ChatAnswerEnd.Answered)
        val reaction = OwnerComposedMessage.reaction("👍", ben, seen)
        assertTrue(answers.askAndSendTyped(reaction, isReachable = { true }) is ChatAnswerEnd.Answered)
        assertEquals(2, submits)
    }

    @Test fun rePairBetweenAskAndAnswerNeverSendsToNewPairing() = runBlocking {
        var currentPairing = "pair-a"
        val gate = CompletableDeferred<OwnerMessageSubmission>()
        val answerPairings = mutableListOf<String>()
        val answers = makeAnswers(
            pairing = { currentPairing },
            call = { _, _, pairingId, _ -> answerPairings += pairingId; sentJson },
            submitTyped = { _, _ -> gate.await() },
        )
        val attempt = async { answers.askAndSendTyped(typedCard(), isReachable = { true }) }
        repeat(5) { yield() }
        currentPairing = "pair-b"
        gate.complete(OwnerMessageSubmission("dec_1", "v1"))

        val end = attempt.await()
        assertTrue("expected Answered(NotPaired), got $end", end is ChatAnswerEnd.Answered)
        val answered = end as ChatAnswerEnd.Answered
        assertEquals("dec_1", answered.ref)
        val failed = answered.state as ActionState.Failed
        assertEquals(CallError.NotPaired.kind, failed.failure.kind)
        assertEquals(CallError.NotPaired.reason, failed.failure.reason)
        assertTrue("must never send to the new pairing", answerPairings.isEmpty())
    }

    @Test fun aNetworkDownMutesOnlyTheAnswersThatSend() = runBlocking {
        val answered = mutableListOf<AnswerRequest>()
        val answers = makeAnswers(
            pairing = { "pair-1" },
            call = { req, _, _, _ -> answered += req; """{"ref":"${req.ref}","kind":"agent question"}""" },
            submitTyped = { _, _ -> OwnerMessageSubmission("dec_1", "v1") },
        )
        // Network down (isReachable = false), Life up (outOfReach = false).
        assertEquals(ChatAnswerEnd.OutOfReach, answers.answerTypedCard("dec_1", "v1", isReachable = { false }))
        answers.tell(AnswerRequest.later("dec_1"))?.join()
        assertEquals(listOf(AnswerRequest.later("dec_1")), answered)

        // Life out of reach mutes Later from sending immediately (queues it instead).
        answers.lost()
        assertEquals(ChatAnswerEnd.OutOfReach, answers.answerTypedCard("dec_1", "v1", isReachable = { true }))
        answers.tell(AnswerRequest.later("dec_2"))?.join()
        assertEquals(1, answered.size)
        assertEquals(listOf("dec_2"), answers.queued.value.map { it.request.ref })
    }

    @Test fun answerTypedCardChecksReachAndPairing() = runBlocking {
        val seenCalls = mutableListOf<Pair<String, AnswerRequest>>()
        val answers = makeAnswers(
            pairing = { "pair-1" },
            call = { req, _, pairingId, _ -> seenCalls += pairingId to req; sentJson },
            submitTyped = { _, _ -> error("must not submit a new card") },
        )
        val end = answers.answerTypedCard("dec_blocked", "v2", isReachable = { true })
        assertTrue(end is ChatAnswerEnd.Answered)
        assertEquals("pair-1" to AnswerRequest("dec_blocked", listOf("send"), cardVersion = "v2"), seenCalls.single())
    }

    @Test fun reachChecksForTypedAndDraftCards() {
        val ready = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready"))
        val connecting = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "connecting"))
        val unknown = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "unknown"))
        val down = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "down", why = "Bridge offline"))

        assertTrue(MessagingReach.canSend(isLifeOutOfReach = false, sendsFromHere = true, networks = ready, source = "whatsapp"))
        assertTrue(MessagingReach.canSend(isLifeOutOfReach = false, sendsFromHere = true, networks = connecting, source = "whatsapp"))
        assertFalse(MessagingReach.canSend(isLifeOutOfReach = false, sendsFromHere = true, networks = unknown, source = "whatsapp"))
        assertFalse(MessagingReach.canSend(isLifeOutOfReach = false, sendsFromHere = true, networks = down, source = "whatsapp"))
        assertFalse(MessagingReach.canSend(isLifeOutOfReach = false, sendsFromHere = false, networks = ready, source = "whatsapp"))
        assertFalse(MessagingReach.canSend(isLifeOutOfReach = true, sendsFromHere = true, networks = ready, source = "whatsapp"))

        // Mail (null channel) and unread list (null networks) keep Life's reach check alone.
        assertTrue(MessagingReach.canSendDraft(isLifeOutOfReach = false, sendsFromHere = false, networks = down, channel = null))
        assertTrue(MessagingReach.canSendDraft(isLifeOutOfReach = false, sendsFromHere = false, networks = null, channel = "whatsapp"))
        assertEquals("Sending needs your computer.", MessagingReach.whyNotSendDraft(true, true, ready, "whatsapp"))
        assertEquals("Pair again to send from this phone.", MessagingReach.whyNotSendDraft(false, false, ready, "whatsapp"))
        assertEquals("Bridge offline.", MessagingReach.whyNotSendDraft(false, true, down, "whatsapp"))
    }

    @Test fun pairingChangeSkipsAskedCallbackAndSettledEvent() = runBlocking {
        // 1. Pairing changes while submit_request_for_owner is in flight: asked callback must not run.
        var current = "pair-1"
        val submitGate = CompletableDeferred<OwnerMessageSubmission>()
        var askedCalled = false
        val answers1 = makeAnswers(
            pairing = { current },
            call = { _, _, _, _ -> error("must not answer after pairing change") },
            submitTyped = { _, _ -> submitGate.await() },
        )
        val first = async {
            answers1.askAndSendTyped(
                typedCard(),
                isReachable = { true },
                asked = { _, _ -> askedCalled = true },
            )
        }
        yield()
        current = "pair-2"
        submitGate.complete(OwnerMessageSubmission("dec_old", "v1"))
        val end1 = first.await() as ChatAnswerEnd.Answered
        assertFalse("asked callback must not run for an old pairing", askedCalled)
        assertEquals(CallError.NotPaired.kind, (end1.state as ActionState.Failed).failure.kind)

        // 2. Pairing changes while answer_request_for_owner is in flight: settled must not emit and unsure must stay empty.
        var current2 = "pair-1"
        val answerGate = CompletableDeferred<String>()
        val settled = mutableListOf<String>()
        val answers2 = makeAnswers(
            pairing = { current2 },
            call = { _, _, _, _ -> answerGate.await() },
            submitTyped = { _, _ -> error("unused") },
        )
        val collector = launch { answers2.settled.collect { settled += it } }
        val second = async { answers2.answerTypedCard("dec_old2", "v1", isReachable = { true }) }
        yield()
        current2 = "pair-2"
        answerGate.complete("""{"ref":"dec_old2","kind":"agent question","send":{"state":"may_have_gone"}}""")
        second.await()
        yield()
        collector.cancel()
        assertTrue("settled must not emit for an old pairing", settled.isEmpty())
        assertTrue("unsure must not be updated for an old pairing", answers2.unsureSends.value.isEmpty())
    }

    @Test fun jsonRefusalIsDecodedAsRefusalNotUncertainSend() = runBlocking {
        val answers = makeAnswers(
            pairing = { "pair-1" },
            call = { _, _, _, _ -> """{"refused":"Bridge refused this message."}""" },
            submitTyped = { _, _ -> OwnerMessageSubmission("dec_ref", "v1") },
        )
        val end = answers.answerTypedCard("dec_ref", "v1", isReachable = { true }) as ChatAnswerEnd.Answered
        val failed = end.state as ActionState.Failed
        assertEquals(CallError.REFUSED, failed.failure.kind)
        assertEquals("Bridge refused this message.", failed.failure.reason)
        assertFalse("explicit refusal must not be treated as may-have-gone", failed.failure.mayHaveHappened)
        assertTrue(answers.unsureSends.value.isEmpty())
    }

    @Test fun failedTapKeyPersistenceNeverCallsLife() = runBlocking {
        val failingRecords = object : AnswerRecords {
            override fun read(name: String): String? = null
            override fun write(name: String, text: String): Boolean = false
        }
        var calls = 0
        val answers = Answers(
            { _, _, _, _ -> calls++; sentJson }, failingRecords, { "pair-1" }, this,
            { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled },
            now = { t0 }, pause = {},
            submitTyped = { _, _ -> OwnerMessageSubmission("dec_fail", "v1") },
        )
        val end = answers.answerTypedCard("dec_fail", "v1", isReachable = { true }) as ChatAnswerEnd.Answered
        val failed = end.state as ActionState.Failed
        assertEquals(0, calls)
        assertEquals(CallError.UNSENT, failed.failure.kind)
        assertFalse(failed.failure.mayHaveHappened)
    }

    @Test fun askingACardWithFilesWaitsLongerThanOneWithWordsAlone() {
        val wordsOnly = typedCard("Hello")
        val withFile = OwnerComposedMessage.create(
            chat = ben,
            bubbles = listOf(ComposerBubble.Outgoing("", null)),
            composed = listOf(ComposerBubble("")),
            files = listOf(ThreadFile(id = "tok_1", name = "photo.jpg", type = "image/jpeg")),
            seenUpTo = seen,
        )
        assertNull(submitSilenceSeconds(wordsOnly))
        assertEquals(SUBMIT_FILES_SILENCE_SECONDS, submitSilenceSeconds(withFile))
    }

    @Test fun malformedDraftIdsAreRejected() {
        val nullRef = Json.parseToJsonElement("""{"requestForOwner":null,"cardVersion":"v1"}""")
        val numericRef = Json.parseToJsonElement("""{"requestForOwner":123,"cardVersion":"v1"}""")
        val blankVersion = Json.parseToJsonElement("""{"requestForOwner":"dec_1","cardVersion":"  "}""")
        assertTrue(runCatching { ChatPageDraft.decode(nullRef) }.isFailure)
        assertTrue(runCatching { ChatPageDraft.decode(numericRef) }.isFailure)
        assertTrue(runCatching { ChatPageDraft.decode(blankVersion) }.isFailure)
    }
}
