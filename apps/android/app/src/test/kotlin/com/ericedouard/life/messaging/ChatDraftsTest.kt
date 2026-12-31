package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.Draft
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported draft cases from `ChatSendsTests.swift` plus M3c invariants (stand-in, draft-network reach, double-tap fence, may-have-gone, revise, hand edits). */
class ChatDraftsTest {
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
    private val ben = ChatRef("whatsapp", "33600000001@s.whatsapp.net")

    private fun draftCard(
        ref: String = "dec_a",
        version: String = "v1",
        bubbles: List<String> = listOf("On my way"),
        channel: String? = "whatsapp",
        files: List<Draft.File> = emptyList(),
        handEditedAt: String? = null,
        bubblesByOwner: List<Int> = emptyList(),
    ) = ChatPageDraft(
        requestForOwner = ref,
        cardVersion = version,
        draft = Draft(
            to = "Ben",
            channel = channel,
            text = if (bubbles.size == 1) bubbles.first() else null,
            bubbles = if (bubbles.size > 1) bubbles else null,
            files = files,
        ),
        handEditedAt = handEditedAt,
        bubblesByOwner = bubblesByOwner,
    )

    private fun sent(): ActionState {
        val result = json.decodeFromString<AnswerResult>(File("../../../fixtures/wire/life/answer_request_for_owner_sent.json").readText())
        return ActionState.Succeeded(ActionProof.Answered(result))
    }

    private fun mayHaveGone(): ActionState {
        val event = com.ericedouard.life.answers.LifeActions.ending(
            AnswerResult("dec_a", "answer", send = AnswerResult.Send(AnswerResult.SendState.MAY_HAVE_GONE)),
        ) as com.ericedouard.life.answers.ActionEvent.Failed
        return ActionState.Failed(event.failure)
    }

    private fun notSent(reason: String = "Not sent: WhatsApp is down", wroteBy: String? = null): ActionState =
        ActionState.Failed(
            ActionFailure(
                reason = reason,
                isRetryAllowed = true,
                wrote = wroteBy?.let { AnswerResult.Wrote(by = it) },
            ),
        )

    private class DraftDoor : ChatSendDoor {
        val typedAsked = mutableListOf<OwnerComposedMessage>()
        val draftAsked = mutableListOf<ChatAnswer>()
        val reachResults = mutableListOf<Boolean>()
        private val waiting = ArrayDeque<CompletableDeferred<ChatAnswerEnd>>()

        override suspend fun askAndSend(
            card: OwnerComposedMessage,
            isReachable: () -> Boolean,
            sameSecond: () -> List<String>,
            asked: (ref: String, cardVersion: String) -> Unit,
        ): ChatAnswerEnd {
            typedAsked += card
            asked("dec_1", "v1")
            val d = CompletableDeferred<ChatAnswerEnd>()
            waiting.addLast(d)
            return d.await()
        }

        override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd {
            val d = CompletableDeferred<ChatAnswerEnd>()
            waiting.addLast(d)
            return d.await()
        }

        override suspend fun answerDraft(answer: ChatAnswer, isReachable: () -> Boolean): ChatAnswerEnd {
            draftAsked += answer
            val reachable = isReachable()
            reachResults += reachable
            if (!reachable) return ChatAnswerEnd.OutOfReach
            val d = CompletableDeferred<ChatAnswerEnd>()
            waiting.addLast(d)
            return d.await()
        }

        suspend fun endNext(end: ChatAnswerEnd) {
            while (waiting.isEmpty()) yield()
            waiting.removeFirst().complete(end)
            repeat(10) { yield() }
        }
    }

    private fun message(id: String, text: String, sentByCard: String? = null) = ChatMessage(
        id = id,
        chat = "whatsapp:${ben.key}",
        at = Instant.ofEpochSecond(1),
        fromMe = true,
        text = text,
        sentByCard = sentByCard,
    )

    @Test fun standInIsOnlyKeptFromChatPage() {
        val shown = draftCard()
        assertEquals(shown, ChatSends.standIn(shown, isOnChatPage = true))
        assertNull(ChatSends.standIn(shown, isOnChatPage = false))
    }

    @Test fun aSentDraftStandsInUntilEveryMessageLands() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val shown = draftCard(ref = "dec_a", bubbles = listOf("One", "Two", "Three"))
        val req = AnswerRequest("dec_a", listOf("send"), shown.cardVersion)
        val job = async { sends.answerDraft(ChatAnswer.Card(req), ref = "dec_a", shown = shown) }
        while (door.draftAsked.isEmpty()) yield()

        assertEquals(listOf(ChatAnswer.Card(req)), door.draftAsked)
        assertEquals(listOf("One", "Two", "Three"), sends.activeDraft("dec_a")?.words)
        assertTrue(sends.hasUnfinishedWork)

        // Page read drops the answered draft and a typed send goes meanwhile: stand-in remains.
        sends.stopHolding()
        val typed = async {
            sends.send(
                OwnerComposedMessage.create(
                    ben,
                    listOf(ComposerBubble.Outgoing("Also", null)),
                    listOf(ComposerBubble("Also")),
                    emptyList(),
                    seenUpTo = MessageRef("whatsapp", "whatsapp:${ben.key}/3"),
                ),
            )
        }
        while (door.typedAsked.isEmpty()) yield()
        assertEquals("dec_a", sends.activeDraft("dec_a")?.originalRef)

        sends.shown(listOf(message("m1", "One", sentByCard = "dec_a")))
        assertEquals(1, sends.landed("dec_a"))
        assertNotNull(sends.activeDraft("dec_a"))

        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        job.await()
        sends.shown(mapOf("dec_a" to 2))
        assertNotNull(sends.activeDraft("dec_a"))

        sends.settle("dec_a")
        assertNotNull("one message still to land", sends.activeDraft("dec_a"))

        // Every message shows: its row stands until the page closes it, once.
        sends.shown(mapOf("dec_a" to 3))
        assertNotNull(sends.activeDraft("dec_a"))
        sends.settle("dec_a")
        assertNull(sends.activeDraft("dec_a"))

        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        typed.await()
    }

    /** Regression case `draft-send-moves-nothing-in-a-long-chat`: a sent draft rests until something comes after it. */
    @Test fun aSentDraftRestsUntilSomethingComesAfterIt() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val before = message("before", "One")
        sends.shown(listOf(before))
        val job = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = draftCard(bubbles = listOf("One"))) }
        while (door.draftAsked.isEmpty()) yield()
        sends.shown(listOf(before))
        assertEquals("the same words he sent before are not this draft's", 0, sends.landed("dec_a"))
        val mine = message("m1", "One", sentByCard = "dec_a")
        sends.shown(listOf(before, mine))
        assertEquals(1, sends.landed("dec_a"))
        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        job.await()
        sends.settle("dec_a")
        assertEquals("dec_a", sends.rested?.activeRef)
        sends.shown(listOf(before, mine))
        assertTrue(sends.holdsLine(mine))
        assertEquals("before", captionedMessageId(listOf(before, mine), sends))
        // At rest it sends nothing any more, and an app out of reach moves nothing.
        assertTrue(sends.activeDrafts.isEmpty())
        sends.stopHolding()
        assertTrue(sends.holdsLine(mine))
        // Nor does another answer to its card, from another page.
        val again = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a") }
        while (door.draftAsked.size < 2) yield()
        door.endNext(ChatAnswerEnd.OutOfReach)
        again.await()
        assertEquals("dec_a", sends.rested?.activeRef)
        val after = message("m2", "Two")
        sends.shown(listOf(before, mine, after))
        assertNull(sends.rested)
        assertFalse(sends.holdsLine(mine))
    }

    /** Regression case `failed-message-keeps-a-landing-draft`: his own message that did not go took away the bubbles of a
     * draft still landing. */
    @Test fun aMessageThatDoesNotGoLeavesALandingDraftAlone() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val draft = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = draftCard(bubbles = listOf("One", "Two"))) }
        while (door.draftAsked.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        draft.await()
        sends.shown(mapOf("dec_a" to 1))
        val typed = async {
            sends.send(
                OwnerComposedMessage.create(
                    ben,
                    listOf(ComposerBubble.Outgoing("Also", null)),
                    listOf(ComposerBubble("Also")),
                    emptyList(),
                    seenUpTo = MessageRef("whatsapp", "whatsapp:${ben.key}/3"),
                ),
            )
        }
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent()))
        typed.await()
        assertEquals(setOf("dec_a"), sends.activeDrafts.keys)
    }

    /** Regression cases `set-says-sent-once` and `draft-send-moves-nothing`: no message of a set says how far it went, nor
     * opens a date line, until the last one landed and its row closed; the message before it keeps its own caption. */
    @Test fun aSetSaysHowFarItWentOnlyUnderItsLast() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val shown = draftCard(bubbles = listOf("One", "Two", "Three", "Four"))
        fun captioned(ref: String) = captionedMessageId(listOf(message("before", "Hi"), message("newest", "One", sentByCard = ref)), sends)
        val job = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = shown) }
        while (door.draftAsked.isEmpty()) yield()
        for (count in 1..3) {
            sends.shown(mapOf("dec_a" to count))
            assertEquals("$count of 4 landed", "before", captioned("dec_a"))
            assertTrue(sends.holdsLine(message("m", "One", sentByCard = "dec_a")))
            assertTrue(sends.isMoreToLand(message("m", "One", sentByCard = "dec_a")))
        }
        sends.shown(mapOf("dec_a" to 4))
        assertFalse(sends.isMoreToLand(message("m", "One", sentByCard = "dec_a")))
        sends.settle("dec_a")
        assertEquals("Life has not confirmed it yet", "before", captioned("dec_a"))
        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        job.await()
        sends.settle("dec_a")
        assertEquals("newest", captioned("dec_a"))
        assertFalse(sends.holdsLine(message("m", "One", sentByCard = "dec_a")))

        // One bubble: said once its row closed.
        val single = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_b", listOf("send"), "v1")), ref = "dec_b", shown = draftCard(ref = "dec_b")) }
        while (door.draftAsked.size < 2) yield()
        sends.shown(mapOf("dec_b" to 1))
        assertEquals("before", captioned("dec_b"))
        door.endNext(ChatAnswerEnd.Answered("dec_b", sent()))
        single.await()
        sends.settle("dec_b")
        assertEquals("newest", captioned("dec_b"))

        // Stopped midway: the answer ends the stand-in, and what went says so again.
        val stopped = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_c", listOf("send"), "v1")), ref = "dec_c", shown = draftCard(ref = "dec_c", bubbles = listOf("One", "Two"))) }
        while (door.draftAsked.size < 3) yield()
        sends.shown(mapOf("dec_c" to 1))
        assertEquals("before", captioned("dec_c"))
        door.endNext(ChatAnswerEnd.Answered("dec_c", notSent("1 of 2 sent")))
        stopped.await()
        assertEquals("newest", captioned("dec_c"))
    }

    @Test fun aSentDraftIsLetGoOnFailureOrWhenHeLeaves() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val shown = draftCard(ref = "dec_a", bubbles = listOf("One", "Two"))

        val first = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = shown) }
        door.endNext(ChatAnswerEnd.Answered("dec_a", notSent()))
        first.await()
        assertNull(sends.activeDraft("dec_a"))

        val second = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_b", listOf("send"), "v1")), ref = "dec_b", shown = shown) }
        door.endNext(ChatAnswerEnd.Answered("dec_b", sent()))
        second.await()
        sends.shown(mapOf("dec_b" to 1))
        assertNotNull(sends.activeDraft("dec_b"))

        sends.stopHolding()
        assertNull(sends.activeDraft("dec_b"))
    }

    @Test fun mayHaveGoneStaysDrawnAsSentAndNeverRetries() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val shown = draftCard(ref = "dec_a", bubbles = listOf("Hello"))
        val job = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = shown) }
        door.endNext(ChatAnswerEnd.Answered("dec_a", mayHaveGone()))
        val end = job.await()
        assertNotNull("May-have-gone must keep standing in as sent", sends.activeDraft("dec_a"))
        assertNotNull(end.whyNotSent)
        assertFalse(end.isTaken)

        val timedOut = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_b", listOf("send"), "v1")), ref = "dec_b", shown = draftCard(ref = "dec_b")) }
        door.endNext(ChatAnswerEnd.Answered("dec_b", ActionState.Failed(ActionFailure.of(CallError.TimedOut))))
        timedOut.await()
        assertNotNull("Timed-out send may have gone and stays drawn as sent", sends.activeDraft("dec_b"))

        // Production Answers door: a second Send after may_have_gone must never allocate a new key or call Life twice.
        var connectorCalls = 0
        val records = object : com.ericedouard.life.answers.AnswerRecords {
            private val map = mutableMapOf<String, String>()
            override fun read(name: String): String? = map[name]
            override fun write(name: String, text: String): Boolean { map[name] = text; return true }
        }
        val answers = com.ericedouard.life.answers.Answers(
            call = { _, _, _, _ ->
                connectorCalls++
                """{"ref":"dec_once","kind":"answer","send":{"state":"may_have_gone"}}"""
            },
            records = records,
            pairing = { "pair-1" },
            scope = this,
            check = { com.ericedouard.life.answers.OwnerCheck.Outcome.NotPassed("") },
            unlock = { com.ericedouard.life.answers.HostUnlock.Outcome.Cancelled },
            pause = {},
        )
        val req = AnswerRequest("dec_once", listOf("send"), cardVersion = "v1")
        val firstDoor = answers.answerDraftCard(req, isSend = true, isReachable = { true }) as ChatAnswerEnd.Answered
        assertEquals(com.ericedouard.life.answers.DraftDelivery.MayHaveGone(0), com.ericedouard.life.answers.DraftDelivery.of(firstDoor.state))
        val secondDoor = answers.answerDraftCard(req, isSend = true, isReachable = { true }) as ChatAnswerEnd.Answered
        assertEquals(com.ericedouard.life.answers.DraftDelivery.MayHaveGone(0), com.ericedouard.life.answers.DraftDelivery.of(secondDoor.state))
        assertEquals("second draft send after may_have_gone must never call Life again", 1, connectorCalls)

        // Production Answers door: a multipart draft stopped with a remainder must also refuse a repeat Send on the original version.
        var partialCalls = 0
        val partialAnswers = com.ericedouard.life.answers.Answers(
            call = { _, _, _, _ ->
                partialCalls++
                """{"ref":"dec_part","kind":"answer","stopped":{"sent":1,"of":3,"remainder":"dec_rem","remainderCardVersion":"v_rem","why":"Network dropped"}}"""
            },
            records = records,
            pairing = { "pair-1" },
            scope = this,
            check = { com.ericedouard.life.answers.OwnerCheck.Outcome.NotPassed("") },
            unlock = { com.ericedouard.life.answers.HostUnlock.Outcome.Cancelled },
            pause = {},
        )
        val partReq = AnswerRequest("dec_part", listOf("send"), cardVersion = "v1")
        val firstPart = partialAnswers.answerDraftCard(partReq, isSend = true, isReachable = { true }) as ChatAnswerEnd.Answered
        assertTrue(com.ericedouard.life.answers.DraftDelivery.of(firstPart.state) is com.ericedouard.life.answers.DraftDelivery.PartlySent)
        val secondPart = partialAnswers.answerDraftCard(partReq, isSend = true, isReachable = { true }) as ChatAnswerEnd.Answered
        assertTrue(com.ericedouard.life.answers.DraftDelivery.of(secondPart.state) is com.ericedouard.life.answers.DraftDelivery.PartlySent)
        assertEquals("second draft send after partial stop must never call Life again", 1, partialCalls)
    }

    @Test fun doubleTapOnSameDraftIsFencedPerCard() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val first = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = draftCard()) }
        while (door.draftAsked.isEmpty()) yield()
        assertTrue(sends.hasUnfinishedWork)

        val second = sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a", shown = draftCard())
        assertTrue(second is ChatAnswerEnd.Answered && second.state is ActionState.Failed)
        assertEquals(1, door.draftAsked.size)

        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        first.await()
        assertFalse(sends.hasUnfinishedWork)
    }

    @Test fun reachIsCheckedOnDraftsOwnNetworkAndNetworkDownMutesOnlySends() = runBlocking {
        val checkedChannels = mutableListOf<String?>()
        val door = DraftDoor()
        val sends = ChatSends(
            door = door,
            isDraftReachable = { channel ->
                checkedChannels += channel
                channel == "telegram"
            },
            isLifeReachable = { true },
        )

        // Draft on WhatsApp (down) fails reach even though Telegram is up.
        val whatsappDraft = draftCard(ref = "dec_wa", channel = "whatsapp")
        val waEnd = sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_wa", listOf("send"), "v1")), ref = "dec_wa", shown = whatsappDraft)
        assertEquals(ChatAnswerEnd.OutOfReach, waEnd)
        assertEquals(listOf("whatsapp"), checkedChannels)
        assertNull(sends.activeDraft("dec_wa"))

        // Explicit channel overrides shown draft's channel.
        val overrideJob = async {
            sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_tg", listOf("send"), "v1")), ref = "dec_tg", shown = whatsappDraft, channel = "telegram")
        }
        door.endNext(ChatAnswerEnd.Answered("dec_tg", sent()))
        assertTrue(overrideJob.await().isTaken)
        assertEquals(listOf("whatsapp", "telegram"), checkedChannels)

        // SendsNothing (Later / no-reply) succeeds while WhatsApp is down as long as Life is reachable.
        val laterJob = async { sends.answerDraft(ChatAnswer.SendsNothing(AnswerRequest.later("dec_wa")), ref = "dec_wa") }
        door.endNext(ChatAnswerEnd.Answered("dec_wa", sent()))
        assertTrue(laterJob.await().isTaken)
        assertEquals(listOf("whatsapp", "telegram"), checkedChannels)
    }

    @Test fun reviseDraftNamesCardVersionAndTracksRevising() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)

        val blank = sends.reviseDraft("dec_a", "   ", "v42")
        assertEquals(ChatAnswerEnd.NotAsked("Say what to change."), blank)
        assertTrue(door.draftAsked.isEmpty())

        val job = async { sends.reviseDraft("dec_a", " Shorter ", "v42") }
        while (door.draftAsked.isEmpty()) yield()
        assertEquals("Shorter", sends.revising["dec_a"])
        assertEquals(ChatAnswer.SendsNothing(AnswerRequest.revising("dec_a", "Shorter", "v42")), door.draftAsked.single())

        door.endNext(ChatAnswerEnd.Answered("dec_a", sent()))
        val end = job.await()
        assertTrue(end.isTaken)
        assertTrue(sends.revising.isEmpty())
        assertNull(sends.refusal)
    }

    @Test fun refusedOrUnreachedChangeIsSaidAndNotTaken() = runBlocking {
        var lifeUp = true
        val door = DraftDoor()
        val sends = ChatSends(door = door, isLifeReachable = { lifeUp })

        val moved = "Not done: this card changed since you saw it."
        val refusedJob = async { sends.reviseDraft("dec_a", "Shorter", "v0") }
        door.endNext(ChatAnswerEnd.Answered("dec_a", notSent(moved)))
        val refused = refusedJob.await()
        assertFalse(refused.isTaken)
        assertEquals(moved, sends.refusal)

        lifeUp = false
        val unreached = sends.reviseDraft("dec_a", "Shorter", "v1")
        assertEquals(ChatAnswerEnd.OutOfReach, unreached)
        assertFalse(unreached.isTaken)
    }

    @Test fun stopChangeAndNotAskedAndFilesOnlyDraft() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)

        sends.stopChange("dec_a", "v1")
        assertTrue(sends.isChangeStopped("dec_a", "v1"))
        assertFalse(sends.isChangeStopped("dec_a", "v2"))

        // Files-only draft never creates a text stand-in.
        val fileDraft = draftCard(
            ref = "dec_file",
            bubbles = emptyList(),
            files = listOf(Draft.File(name = "photo.jpg", size = 123L, mime = "image/jpeg")),
        )
        val fileJob = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_file", listOf("send"), "v1")), ref = "dec_file", shown = fileDraft) }
        while (door.draftAsked.isEmpty()) yield()
        assertNull(sends.activeDraft("dec_file"))
        door.endNext(ChatAnswerEnd.NotAsked("File missing"))
        fileJob.await()
        assertEquals("File missing", sends.refusal)
        assertNull(sends.activeDraft("dec_file"))
    }
}
