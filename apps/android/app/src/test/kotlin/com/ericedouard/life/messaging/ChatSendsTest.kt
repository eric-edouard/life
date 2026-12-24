package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.ThreadFile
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

/** Ported from `ChatSendsTests.swift` (typed-send queue, wrote-since, remainder, stand-ins, pinning, refusal copy). */
class ChatSendsTest {
    private val ben = ChatRef("whatsapp", "33600000001@s.whatsapp.net")
    private val photo = ThreadFile(id = "up_1", name = "Photo.jpg", type = "image/jpeg")
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    private fun msg(n: Int) = MessageRef("whatsapp", "whatsapp:${ben.key}/$n")

    private fun card(vararg words: String, files: List<ThreadFile> = emptyList(), seenUpTo: MessageRef? = msg(3)): OwnerComposedMessage =
        OwnerComposedMessage.create(
            chat = ben,
            bubbles = words.map { ComposerBubble.Outgoing(it, null) },
            composed = words.map { ComposerBubble(it) },
            files = files,
            seenUpTo = seenUpTo,
        )

    private fun sent(): ActionState {
        val result = json.decodeFromString<AnswerResult>(File("../../../fixtures/wire/life/answer_request_for_owner_sent.json").readText())
        return ActionState.Succeeded(ActionProof.Answered(result))
    }

    private fun notSent(reason: String = "Not sent: WhatsApp is down", wroteBy: String? = null): ActionState =
        ActionState.Failed(
            ActionFailure(
                reason = reason,
                isRetryAllowed = true,
                wrote = wroteBy?.let { AnswerResult.Wrote(by = it) },
            ),
        )

    private sealed interface Call {
        data class Ask(val card: OwnerComposedMessage) : Call
        data class Answer(val ref: String, val cardVersion: String) : Call
    }

    private class FakeDoor : ChatSendDoor {
        val calls = mutableListOf<Call>()
        val typed: List<OwnerComposedMessage> get() = calls.filterIsInstance<Call.Ask>().map { it.card }
        val answered: List<Call.Answer> get() = calls.filterIsInstance<Call.Answer>()
        private val waiting = mutableListOf<CompletableDeferred<ChatAnswerEnd>>()
        private var refs = 0

        override suspend fun askAndSend(
            card: OwnerComposedMessage,
            isReachable: () -> Boolean,
            sameSecond: () -> List<String>,
            asked: (ref: String, cardVersion: String) -> Unit,
        ): ChatAnswerEnd {
            calls += Call.Ask(card)
            refs++
            asked("dec_$refs", "v$refs")
            val gate = CompletableDeferred<ChatAnswerEnd>()
            waiting += gate
            return gate.await()
        }

        override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd {
            calls += Call.Answer(ref, cardVersion)
            val gate = CompletableDeferred<ChatAnswerEnd>()
            waiting += gate
            return gate.await()
        }

        suspend fun endNext(end: ChatAnswerEnd) {
            while (waiting.isEmpty()) yield()
            waiting.removeAt(0).complete(end)
            repeat(10) { yield() }
        }
    }

    private fun makeSends(door: FakeDoor, nowMs: () -> Long = { 0L }): Pair<ChatSends, MutableList<List<ReturnedSend>>> {
        val returned = mutableListOf<List<ReturnedSend>>()
        val sends = ChatSends(door = door, newest = { msg(9) }, nowMs = nowMs).apply {
            giveBack = { returned += it }
        }
        return sends to returned
    }

    @Test fun aHeldSendGoesOnlyOnceTheOneGoingIsSentWhole() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("One", "Two", "Three")) }
        while (door.calls.isEmpty()) yield()
        sends.send(card("Four"))
        assertEquals(1, door.calls.size)
        assertEquals(listOf(ChatSends.Phase.Going, ChatSends.Phase.Held), sends.outgoing.map { it.phase })

        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        assertEquals(listOf(listOf("One", "Two", "Three"), listOf("Four")), door.typed.map { it.words })
        assertEquals(ChatSends.Phase.Sent, sends.outgoing.first().phase)

        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        first.await()
        assertTrue(returned.isEmpty())

        sends.shown(mapOf("dec_1" to 2, "dec_2" to 1))
        assertEquals(listOf("dec_1"), sends.outgoing.map { it.ref })
        assertEquals(2, sends.landed("dec_1"))
        sends.shown(mapOf("dec_1" to 3, "dec_2" to 1))
        assertTrue(sends.outgoing.isEmpty())
    }

    @Test fun aSendThatDoesNotGoGivesEveryHeldOneBackInOrder() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("One", "Two", "Three")) }
        while (door.calls.isEmpty()) yield()
        sends.send(card("Four"))
        sends.send(card("Five"))

        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent()))
        first.await()
        assertEquals(1, door.calls.size)
        assertEquals(listOf(listOf("Four", "Five")), returned.map { list -> list.flatMap { it.bubbles }.map { it.words } })
        val phase = sends.outgoing.first().phase as ChatSends.Phase.Ended
        assertEquals("Not sent: WhatsApp is down", phase.failure.reason)
    }

    @Test fun reachLostWhileHeldGivesThemBackAndAsksNothingAfter() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        sends.send(card("Two"))
        sends.send(card("Three"))

        sends.stopHolding()
        assertEquals(listOf(listOf("Two", "Three")), returned.map { list -> list.flatMap { it.bubbles }.map { it.words } })
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        first.await()
        assertEquals(1, door.calls.size)
    }

    @Test fun outOfReachGivesTheWordsBack() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        sends.send(card("Two"))

        door.endNext(ChatAnswerEnd.OutOfReach)
        first.await()
        assertEquals(listOf(listOf("One", "Two")), returned.map { list -> list.flatMap { it.bubbles }.map { it.words } })
        assertTrue(sends.outgoing.isEmpty())
    }

    @Test fun afterABlockTheSameWordsAnswerTheSameCard() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("On my way")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        first.await()

        assertEquals("Mai", sends.movedBy)
        assertEquals(listOf(listOf("On my way")), returned.map { list -> list.flatMap { it.bubbles }.map { it.words } })

        val again = async { sends.send(card("On my way", seenUpTo = msg(9))) }
        while (door.calls.size < 2) yield()
        assertEquals(listOf("dec_1"), door.answered.map { it.ref })
        assertEquals(listOf("v1"), door.answered.map { it.cardVersion })
        assertNull(sends.movedBy)
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        again.await()
        assertEquals(1, door.typed.size)
    }

    @Test fun theBlockedCardSentAgainWhileAnotherGoesIsHeldThenAnswered() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent()))
        first.await()

        val second = async { sends.send(card("Two")) }
        while (door.calls.size < 2) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_2", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        second.await()

        val retry = async { sends.tryAgain(sends.outgoing.first().id) }
        while (door.calls.size < 3) yield()
        sends.send(card("Two", seenUpTo = msg(9)))
        assertEquals(listOf(ChatSends.Phase.Going, ChatSends.Phase.Held), sends.outgoing.map { it.phase })

        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        while (door.calls.size < 4) yield()
        assertEquals(listOf("dec_1", "dec_2"), door.answered.map { it.ref })
        assertEquals(2, door.typed.size)
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        retry.await()
    }

    @Test fun onlyTheWholeDraftUnchangedAnswersTheBlockedCard() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("Here", files = listOf(photo))) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        first.await()
        assertEquals(listOf(listOf(ReturnedSend(listOf(ComposerBubble("Here")), listOf(photo)))), returned)

        val other = ThreadFile(id = "up_2", name = "Photo.jpg", type = "image/jpeg")
        val again = async { sends.send(card("Here", files = listOf(photo, other), seenUpTo = msg(9))) }
        while (door.calls.size < 2) yield()
        assertTrue(door.answered.isEmpty())
        assertEquals(listOf("up_1", "up_2"), door.typed.last().draft.files?.map { it.upload })
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        again.await()
    }

    @Test fun afterABlockEditedWordsAskANewCard() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val first = async { sends.send(card("On my way")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        first.await()

        val again = async { sends.send(card("Almost there", seenUpTo = msg(9))) }
        while (door.calls.size < 2) yield()
        assertEquals(listOf(msg(3), msg(9)), door.typed.map { it.seenUpTo })
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        again.await()
    }

    @Test fun pastItsLapseTheBlockedWordsAreAskedAnewSeenUpToTheNewest() = runBlocking {
        val door = FakeDoor()
        var now = 0L
        val (sends, _) = makeSends(door) { now }
        val first = async { sends.send(card("On my way")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent("Not sent: Mai wrote since", wroteBy = "Mai")))
        first.await()

        now += ChatSends.LAPSE_MILLIS
        val again = async { sends.send(card("On my way")) }
        while (door.calls.size < 2) yield()
        assertTrue(door.answered.isEmpty())
        assertEquals(listOf(msg(3), msg(9)), door.typed.map { it.seenUpTo })
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        again.await()
    }

    @Test fun aMessageShownBeforeItsAnswerEndsDropsItsSendOnceSent() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        sends.shown(mapOf("dec_1" to 1))
        assertEquals(1, sends.outgoing.size)
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        first.await()
        assertTrue(sends.outgoing.isEmpty())
    }

    @Test fun fileBeforeCaptionCountsOnlyForFilesOnlySend() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val captioned = async { sends.send(card("Look", files = listOf(photo))) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        captioned.await()

        val fileMsg = ChatMessage(
            id = "m1",
            chat = ben.description,
            at = Instant.EPOCH,
            fromMe = true,
            text = "",
            files = listOf(ChatMessage.File(kind = "photo", name = "Photo.jpg")),
            sentByCard = "dec_1",
        )
        sends.shown(listOf(fileMsg))
        assertEquals("file without caption must not dismiss a captioned send", 1, sends.outgoing.size)

        val fileOnly = async { sends.send(card(files = listOf(photo))) }
        while (door.calls.size < 2) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        fileOnly.await()
        sends.shown(listOf(fileMsg.copy(id = "m2", sentByCard = "dec_2")))
        assertEquals("files-only send counts file without caption", listOf("dec_1"), sends.outgoing.map { it.ref })
    }

    @Test fun tryAgainOnAStoppedRunAnswersItsRemainder() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val first = async { sends.send(card("One", "Two", "Three")) }
        while (door.calls.isEmpty()) yield()

        val stopped = json.decodeFromString<AnswerResult>(File("../../../fixtures/wire/life/answer_request_for_owner_stopped.json").readText()).stopped!!
        val failure = ActionFailure("1 of 3 sent. Not sent: Mai wrote since", isRetryAllowed = true, stopped = stopped)
        door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Failed(failure)))
        first.await()

        val id = sends.outgoing.first().id
        val again = async { sends.tryAgain(id) }
        while (door.calls.size < 2) yield()
        assertEquals(listOf(stopped.remainder), door.answered.map { it.ref })
        door.endNext(ChatAnswerEnd.Answered(stopped.remainder!!, sent()))
        again.await()
    }

    @Test fun aSendEndedUnconfirmedNeverBlocksTheNext() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Idle))
        first.await()

        val failure = (sends.outgoing.first().phase as ChatSends.Phase.Ended).failure
        assertTrue(failure.mayHaveHappened)
        assertFalse(failure.canTryAgain)

        val next = async { sends.send(card("Two")) }
        while (door.calls.size < 2) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        next.await()
        assertEquals(ChatSends.Phase.Sent, sends.outgoing.last().phase)
    }

    @Test fun unfinishedSendPinsChatInMemory() = runBlocking {
        val door = FakeDoor()
        val chats = Chats(api = { null }, sendDoor = door, keptByPerson = { false })
        val pinned = ChatTarget(chat = ben.description)
        chats.page(pinned).close()
        val sending = async { chats.sends(pinned).send(card("In flight")) }
        while (door.calls.isEmpty()) yield()
        assertTrue(chats.sends(pinned).hasUnfinishedWork)

        // Open and close 12 other chats (exceeds PAGES_KEPT = 8).
        val idleFirst = ChatTarget(chat = "chat:whatsapp|idle-0")
        chats.page(idleFirst).close()
        for (i in 1..12) {
            val t = ChatTarget(chat = "chat:whatsapp|idle-$i")
            chats.page(t).close()
        }
        assertTrue("chat with unfinished send must stay in memory", chats.isHeldInMemory(pinned))
        assertFalse("idle closed chat should be evicted", chats.isHeldInMemory(idleFirst))

        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        sending.await()
        chats.forget()
    }

    @Test fun humanizeRefusalMapsSchemaJargonAndClearsCleanly() = runBlocking {
        val seen = ChatSends.humanizeRefusal("Not asked: no `seenUpTo`: a new message names the newest one his phone showed.", "Ben")
        assertEquals("Couldn’t send to Ben", seen.title)
        assertEquals("Chat wasn’t synced yet. Your text is kept.", seen.subtitle)

        assertEquals("Draft updated", ChatSends.humanizeRefusal("Not asked: that message changed since you previewed it.", "Ben").title)
        assertEquals("Message was deleted", ChatSends.humanizeRefusal("Not asked: that message was deleted.", null).title)
        val generic = ChatSends.humanizeRefusal("Not asked: `typed` comes alone.", "Ben")
        assertEquals("Couldn’t send to Ben", generic.title)
        assertFalse(generic.title.contains('`'))
        val clean = ChatSends.humanizeRefusal("Your change wasn’t kept. Nothing was sent.", "Ben")
        assertEquals("Your change wasn’t kept. Nothing was sent.", clean.title)
        assertNull(clean.subtitle)

        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val pending = async { sends.send(card("Hello")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.NotAsked("Not asked: no `seenUpTo`"))
        pending.await()
        assertNotNull(sends.refusal)
        sends.clearRefusal()
        assertNull(sends.refusal)
    }

    @Test fun streamDroppedMayHaveGoneCannotBeRetriedEvenAfterLapseAndReleasesHeld() = runBlocking {
        val door = FakeDoor()
        var now = 1_000L
        val (sends, returned) = makeSends(door, nowMs = { now })
        val first = async { sends.send(card("One")) }
        while (door.calls.isEmpty()) yield()
        val held = async { sends.send(card("Two")) }
        yield()
        // Real StreamDropped failure: isSameTap = true, isRetryAllowed = true, mayHaveHappened = false -> MayHaveGone.
        val droppedFailure = ActionFailure.of(CallError.StreamDropped)
        assertTrue(droppedFailure.canTryAgain)
        door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Failed(droppedFailure)))
        first.await()
        held.await()

        val ended = sends.outgoing.single()
        val failure = (ended.phase as ChatSends.Phase.Ended).failure
        assertFalse("MayHaveGone send must never be retryable", failure.canTryAgain)
        assertTrue(failure.mayHaveHappened)
        assertEquals(listOf("Two"), returned.flatMap { it.bubbles.map(ComposerBubble::text) })

        // Even past the 1-hour lapse, tryAgain must never submit a fresh card.
        now += ChatSends.LAPSE_MILLIS + 1_000L
        sends.tryAgain(ended.id)
        assertEquals(1, door.calls.size)
    }

    @Test fun remainderRetryReplacesOutgoingWithUnsentSuffixForRestoreLandingAndSecondFailure() = runBlocking {
        val three = OwnerComposedMessage.create(
            chat = ben,
            bubbles = listOf(ComposerBubble.Outgoing("One", null), ComposerBubble.Outgoing("Two", null), ComposerBubble.Outgoing("Three", null)),
            composed = listOf(ComposerBubble("One"), ComposerBubble("Two"), ComposerBubble("Three")),
            seenUpTo = seen,
        )
        // 1. Offline retry restores ONLY the unsent suffix ("Two", "Three"), never the already-sent "One".
        run {
            val door = FakeDoor()
            val (sends, returned) = makeSends(door)
            val first = async { sends.send(three) }
            while (door.calls.isEmpty()) yield()
            val partial = ActionFailure(
                reason = "Stopped",
                isRetryAllowed = true,
                stopped = AnswerResult.Stopped(sent = 1, of = 3, remainder = "dec_rem", remainderCardVersion = "v_rem", why = "Network blip"),
            )
            door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Failed(partial)))
            first.await()

            val retry = async { sends.tryAgain(sends.outgoing.single().id) }
            while (door.calls.size < 2) yield()
            door.endNext(ChatAnswerEnd.OutOfReach)
            retry.await()
            assertEquals(listOf("Two", "Three"), returned.single().bubbles.map(ComposerBubble::text))
        }

        // 2. Successful remainder retry lands when 2 messages (not 3) arrive with dec_rem.
        run {
            val door = FakeDoor()
            val (sends, _) = makeSends(door)
            val first = async { sends.send(three) }
            while (door.calls.isEmpty()) yield()
            val partial = ActionFailure(
                reason = "Stopped",
                isRetryAllowed = true,
                stopped = AnswerResult.Stopped(sent = 1, of = 3, remainder = "dec_rem", remainderCardVersion = "v_rem", why = "Network blip"),
            )
            door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Failed(partial)))
            first.await()

            val retry = async { sends.tryAgain(sends.outgoing.single().id) }
            while (door.calls.size < 2) yield()
            door.endNext(ChatAnswerEnd.Answered("dec_rem", sent()))
            retry.await()
            assertEquals(1, sends.outgoing.size)
            sends.shown(mapOf("dec_rem" to 2))
            assertTrue("stand-in should clear once 2 remainder messages land", sends.outgoing.isEmpty())
        }

        // 3. Second retryable failure on remainder preserves dec_rem and v_rem.
        run {
            val door = FakeDoor()
            val (sends, _) = makeSends(door)
            val first = async { sends.send(three) }
            while (door.calls.isEmpty()) yield()
            val partial = ActionFailure(
                reason = "Stopped",
                isRetryAllowed = true,
                stopped = AnswerResult.Stopped(sent = 1, of = 3, remainder = "dec_rem", remainderCardVersion = "v_rem", why = "Network blip"),
            )
            door.endNext(ChatAnswerEnd.Answered("dec_1", ActionState.Failed(partial)))
            first.await()

            val retry = async { sends.tryAgain(sends.outgoing.single().id) }
            while (door.calls.size < 2) yield()
            door.endNext(ChatAnswerEnd.Answered("dec_rem", ActionState.Failed(ActionFailure("Not sent", isRetryAllowed = true))))
            retry.await()
            val entry = sends.outgoing.single()
            assertEquals("dec_rem", entry.ref)
            assertEquals("v_rem", entry.cardVersion)
            assertEquals(listOf("Two", "Three"), entry.card.words)
        }
    }
}
