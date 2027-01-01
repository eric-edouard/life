package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.files.ThreadFile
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

/** Ported from `ChatSendsTests.swift` (typed-send queue, Try again, Delete, remainder, stand-ins, pinning, refusal copy). */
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

    /** Regression case `own-message-over-draft`: a draft his own message takes the place of is out from his tap, held or
     * going, and after it went until a page read begun since; back at once when nothing went. */
    @Test fun aDraftIsOutFromTheTapOnHisOwnMessage() = runBlocking {
        val door = FakeDoor()
        var now = 100L
        val (sends, _) = makeSends(door) { now }
        val first = async { sends.send(card("On my way"), over = setOf("dec_draft")) }
        while (door.calls.isEmpty()) yield()
        sends.send(card("Five minutes"), over = setOf("dec_later"))
        // A read that lands while it goes still lists the draft: it changes nothing.
        sends.readPage(askedAtMs = 101)
        assertEquals(setOf("dec_draft", "dec_later"), sends.replaced)
        now = 110
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        while (door.calls.size < 2) yield()
        sends.readPage(askedAtMs = 109)
        assertTrue("asked before Life answered", "dec_draft" in sends.replaced)
        sends.readPage(askedAtMs = 111)
        assertEquals("Life's own list is the truth from here", setOf("dec_later"), sends.replaced)
        assertEquals("Life's thread has not read it yet", listOf("On my way"), sends.replacedWords["dec_draft"])
        sends.readThread(askedAtMs = 109)
        assertTrue("dec_draft" in sends.replacedWords)
        sends.readThread(askedAtMs = 111)
        assertEquals(setOf("dec_later"), sends.replacedWords.keys)
        door.endNext(ChatAnswerEnd.OutOfReach)
        first.await()
        assertTrue("its words are back in the field", sends.replaced.isEmpty())

        val third = async { sends.send(card("Leaving now"), over = setOf("dec_draft")) }
        while (door.calls.size < 3) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_3", notSent()))
        third.await()
        assertTrue("nothing went", sends.replaced.isEmpty())
        val id = sends.outgoing.last().id
        val again = async { sends.tryAgain(id, over = setOf("dec_draft")) }
        while (door.calls.size < 4) yield()
        assertEquals(setOf("dec_draft"), sends.replaced)
        val lost = ActionFailure("It wasn’t confirmed", isRetryAllowed = false, mayHaveHappened = true)
        door.endNext(ChatAnswerEnd.Answered("dec_3", ActionState.Failed(lost)))
        again.await()
        assertEquals("it may have gone: never a second Send", setOf("dec_draft"), sends.replaced)
    }

    /** Regression case `own-message-moves-nothing`: the chat keeps the draft's room, and the line under his message before it,
     * until something new moves it or he leaves. */
    @Test fun aDraftHeSendsOverLeavesItsRoom() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door) { 100L }
        fun message(n: Int, fromMe: Boolean) =
            ChatMessage("msg:whatsapp|$n", ben.description, Instant.parse("2026-12-09T12:00:0${n}Z"), fromMe = fromMe, text = "Word $n")
        val mine = message(1, fromMe = true)
        sends.shown(listOf(mine))
        sends.captioned(mine.id)
        assertFalse(sends.keepsDraftRoom || sends.keepsCaption(mine.id))
        val first = async { sends.send(card("On my way"), over = setOf("dec_draft")) }
        while (door.calls.isEmpty()) yield()
        assertTrue(sends.keepsDraftRoom && sends.keepsCaption(mine.id))
        assertEquals(1, sends.draftRoom)
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        first.await()
        sends.shown(listOf(mine, message(2, fromMe = true)))
        assertTrue("his own landing gives nothing back", sends.keepsDraftRoom)
        sends.shown(listOf(mine, message(2, fromMe = true), message(3, fromMe = false)))
        assertFalse("their answer moves the chat anyway", sends.keepsDraftRoom || sends.keepsCaption(mine.id))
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

    @Test fun aSendThatDidNotGoStaysAndTriesAgainOnItsOwnVersion() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val first = async { sends.send(card("On my way")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent()))
        first.await()
        assertTrue(returned.isEmpty())

        val again = async { sends.tryAgain(sends.outgoing.single().id) }
        while (door.calls.size < 2) yield()
        assertEquals(listOf(Call.Answer("dec_1", "v1")), door.answered)
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        again.await()
        assertEquals(ChatSends.Phase.Sent, sends.outgoing.single().phase)
        assertEquals(1, door.typed.size)
    }

    @Test fun pastItsLapseTryAgainAsksTheSameWordsAnew() = runBlocking {
        val door = FakeDoor()
        var now = 0L
        val (sends, _) = makeSends(door) { now }
        val first = async { sends.send(card("On my way")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", notSent()))
        first.await()

        now += ChatSends.LAPSE_MILLIS
        val again = async { sends.tryAgain(sends.outgoing.single().id) }
        while (door.calls.size < 2) yield()
        assertTrue(door.answered.isEmpty())
        assertEquals(listOf(msg(3), msg(9)), door.typed.map { it.seenUpTo })
        door.endNext(ChatAnswerEnd.Answered("dec_2", sent()))
        again.await()
    }

    @Test fun deleteDropsASendThatDidNotGoNeverOneThatMayHave() = runBlocking {
        val door = FakeDoor()
        val (sends, returned) = makeSends(door)
        val refused = ActionState.Failed(ActionFailure("This draft changed. Look at it again.", isRetryAllowed = false))
        val unsure = ActionState.Failed(ActionFailure("Dropped", isRetryAllowed = false, mayHaveHappened = true))
        for ((state, left) in listOf(refused to 0, unsure to 1)) {
            val send = async { sends.send(card("On my way")) }
            door.endNext(ChatAnswerEnd.Answered("dec_1", state))
            send.await()
            sends.delete(sends.outgoing.single().id)
            assertEquals(left, sends.outgoing.size)
        }
        assertTrue(returned.isEmpty())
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

    /** Regression: a photo, a file or a quote came only with its message, and moved the chat. */
    @Test fun aSendStandsAsEachMessageItGoesAs() = runBlocking {
        val paper = photo.copy(id = "up_2", name = "Plan.pdf", type = "application/pdf")
        val captioned = card("Look", "And this", files = listOf(photo, paper))
        assertEquals(listOf("Look", "", "And this"), captioned.parts.map { it.words })
        assertEquals(listOf(photo.id, "up_2", null), captioned.parts.map { it.file?.upload })
        assertEquals(listOf(0, 0, 1), captioned.parts.map { it.bubble })
        assertEquals(listOf(photo.id, "up_2"), card(files = listOf(photo, paper)).parts.map { it.file?.upload })
        val apart = captioned.copy(draft = captioned.draft.copy(channel = "imessage"))
        assertEquals("Messages.app sends each file alone", listOf("", "", "Look", "And this"), apart.parts.map { it.words })

        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val going = async { sends.send(captioned) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        going.await()
        fun left() = sends.standing.flatMap { sends.left(it) }.map { it.id }
        assertEquals(listOf(0, 1, 2), left())
        sends.shown(mapOf("dec_1" to 1), mapOf("dec_1" to listOf(photo.id)))
        assertEquals(listOf(1, 2), left())
        sends.shown(mapOf("dec_1" to 2), mapOf("dec_1" to listOf(photo.id)))
        assertEquals(listOf(1), left())
        sends.shown(mapOf("dec_1" to 2), mapOf("dec_1" to listOf(photo.id, "up_2")))
        assertTrue(sends.outgoing.isEmpty())
    }

    /** Regression: the second photo landing first took the first one's place, and its picture. */
    @Test fun aFileThatLandsFirstTakesItsOwnBubblesPlace() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val going = async { sends.send(card(files = listOf(photo.copy(size = 5), photo.copy(id = "up_2", size = 9)))) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        going.await()
        val second = ChatMessage(
            id = "m2", chat = ben.description, at = Instant.EPOCH, fromMe = true, text = "", sentByCard = "dec_1",
            files = listOf(ChatMessage.File(kind = "photo", token = "t2", size = 9)),
        )
        sends.shown(listOf(second))
        assertEquals(listOf("up_1"), sends.left(sends.outgoing.single()).map { it.file?.upload })
        assertEquals(mapOf("t2" to "up_2"), sends.uploads)
    }

    /** Regression: the same photo attached twice, its copy without the words landing first: both bubbles stayed. */
    @Test fun theSamePhotoTwiceLeavesOneBubbleAsEachLands() = runBlocking {
        val door = FakeDoor()
        val (sends, _) = makeSends(door)
        val going = async { sends.send(card("Look", files = listOf(photo, photo))) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        going.await()
        fun left() = sends.left(sends.outgoing.single()).map { it.words }
        sends.shown(emptyMap(), mapOf("dec_1" to listOf(photo.id)))
        assertEquals(listOf("Look"), left())
        sends.shown(mapOf("dec_1" to 1), mapOf("dec_1" to listOf(photo.id)))
        assertEquals(listOf(""), left())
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

    @Test fun aChatLetGoOfHidesNoDraft() = runBlocking {
        val door = FakeDoor()
        val chats = Chats(api = { null }, sendDoor = door, keptByPerson = { false })
        val target = ChatTarget(chat = ben.description)
        chats.page(target).close()
        val sending = async { chats.sends(target).send(card("On my way"), over = setOf("dec_draft")) }
        while (door.calls.isEmpty()) yield()
        door.endNext(ChatAnswerEnd.Answered("dec_1", sent()))
        sending.await()
        assertEquals("until a read of the page", mapOf("dec_draft" to listOf("On my way")), chats.replacedDrafts)

        for (i in 1..12) chats.page(ChatTarget(chat = "chat:whatsapp|idle-$i")).close()
        assertFalse(chats.isHeldInMemory(target))
        assertEquals("nothing is left to show it again", emptyMap<String, List<String>>(), chats.replacedDrafts)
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
        assertEquals(listOf("Two"), returned.single().single().bubbles.map { it.words })

        // Even past the 1-hour lapse, tryAgain must never submit a fresh card.
        now += ChatSends.LAPSE_MILLIS + 1_000L
        sends.tryAgain(ended.id)
        assertEquals(1, door.calls.size)
    }

    @Test fun remainderRetryReplacesOutgoingWithUnsentSuffixForRestoreLandingAndSecondFailure() = runBlocking {
        val three = card("One", "Two", "Three")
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
            assertEquals(listOf("Two", "Three"), returned.single().single().bubbles.map { it.words })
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
