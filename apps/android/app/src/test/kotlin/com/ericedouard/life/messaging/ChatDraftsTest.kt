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
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatPageDraft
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
        wroteSince: RequestForOwner.WroteSince? = null,
        typed: Boolean = false,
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
        wroteSince = wroteSince,
        typed = typed,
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

    @Test fun aBlockedAgentDraftIsRedraftedUntilANewOneLands() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)
        val job = async {
            sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_a", listOf("send"), "v1")), ref = "dec_a")
        }
        door.endNext(ChatAnswerEnd.Answered("dec_a", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        job.await()
        assertEquals("Mai", sends.movedBy)
        assertEquals(setOf("dec_a"), sends.redrafting)

        // Still redrafting on the page: stays set.
        sends.redrafted(listOf(draftCard(ref = "dec_a", wroteSince = RequestForOwner.WroteSince("2026-12-24T00:00:00Z"))))
        assertEquals(setOf("dec_a"), sends.redrafting)

        // New draft landed: clears redrafting and movedBy.
        sends.redrafted(listOf(draftCard(ref = "dec_a")))
        assertTrue(sends.redrafting.isEmpty())
        assertNull(sends.movedBy)
    }

    @Test fun handEditedDraftIsNeverRedrafted() = runBlocking {
        val door = DraftDoor()
        val sends = ChatSends(door)

        // Case 1: handEditedAt set on the card.
        val editedAtCard = draftCard(ref = "dec_1", handEditedAt = "2026-11-18T10:00:00Z")
        assertTrue(editedAtCard.isHandEdited)
        val j1 = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_1", listOf("send"), "v1")), ref = "dec_1", shown = editedAtCard) }
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        j1.await()
        assertTrue(sends.redrafting.isEmpty())
        assertNull(sends.activeDraft("dec_1"))

        // Case 2: bubblesByOwner set on the card.
        val bubblesEditedCard = draftCard(ref = "dec_2", bubblesByOwner = listOf(0))
        assertTrue(bubblesEditedCard.isHandEdited)
        val j2 = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_2", listOf("send"), "v1")), ref = "dec_2", shown = bubblesEditedCard) }
        door.endNext(ChatAnswerEnd.Answered("dec_2", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        j2.await()
        assertTrue(sends.redrafting.isEmpty())

        // Case 3: explicit isHandEdited flag (e.g. from card/matter page where shown is null).
        val j3 = async { sends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_3", listOf("send"), "v1")), ref = "dec_3", isHandEdited = true) }
        door.endNext(ChatAnswerEnd.Answered("dec_3", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        j3.await()
        assertTrue(sends.redrafting.isEmpty())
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
        sends.redrafted()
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
        sends.redrafted()
        sends.shown(mapOf("dec_a" to 2))
        assertNotNull(sends.activeDraft("dec_a"))

        sends.shown(mapOf("dec_a" to 3))
        assertNull(sends.activeDraft("dec_a"))

        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        typed.await()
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
        assertEquals(com.ericedouard.life.answers.DraftDelivery.MayHaveGone, com.ericedouard.life.answers.DraftDelivery.of(firstDoor.state))
        val secondDoor = answers.answerDraftCard(req, isSend = true, isReachable = { true }) as ChatAnswerEnd.Answered
        assertEquals(com.ericedouard.life.answers.DraftDelivery.MayHaveGone, com.ericedouard.life.answers.DraftDelivery.of(secondDoor.state))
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
