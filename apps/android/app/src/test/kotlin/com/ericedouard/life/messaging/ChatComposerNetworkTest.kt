package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.files.ThreadFile
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Covers M4 network locking (`via`, `begunIn`, `sentInto`), typing gating, send-off reasons, and outgoing stand-in display rules. */
class ChatComposerNetworkTest {
    private val wa = ChatRef("whatsapp", "33600000001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "123456")
    private val personTarget = ChatPageTarget.Person("person:ben")

    private fun mergedChat(
        waIncomingAt: Long,
        tgIncomingAt: Long,
        waSignals: Receipts? = Receipts(typing = true),
        waTakes: ChatTakes? = ChatTakes(typing = true),
        tgSignals: Receipts? = Receipts(typing = false),
        tgTakes: ChatTakes? = ChatTakes(typing = true),
    ) = PageChat(
        person = "person:ben",
        name = "Ben",
        sendVia = listOf(wa.description, tg.description),
        merged = listOf(
            PageChat.Member(
                ref = wa.description,
                last = ChatRow.Newest("msg:whatsapp|${wa.key}/1", Instant.ofEpochSecond(waIncomingAt)),
                lastIncoming = ChatRow.Newest("msg:whatsapp|${wa.key}/1", Instant.ofEpochSecond(waIncomingAt)),
                signals = waSignals,
                takes = waTakes,
            ),
            PageChat.Member(
                ref = tg.description,
                last = ChatRow.Newest("msg:telegram|${tg.key}/2", Instant.ofEpochSecond(tgIncomingAt)),
                lastIncoming = ChatRow.Newest("msg:telegram|${tg.key}/2", Instant.ofEpochSecond(tgIncomingAt)),
                signals = tgSignals,
                takes = tgTakes,
            ),
        ),
    )

    @Test fun begunInLocksWhenTypingStartsAndIgnoresIncomingOnOtherNetwork() {
        val before = mergedChat(waIncomingAt = 100, tgIncomingAt = 50)
        val emptySlot = ComposerStore.Slot<ThreadFile>()
        var state = ComposerNetworkState()
        assertEquals(wa, state.resolveInto(personTarget, emptySlot, before))

        // Owner begins typing on WhatsApp -> `begunIn` locks to WhatsApp.
        val typingSlot = emptySlot.withText("Hello")
        state = state.syncedWithSlot(typingSlot.isEmpty, state.resolveInto(personTarget, typingSlot, before))
        assertEquals(wa, state.begunIn)

        // Incoming message arrives on Telegram (newer timestamp) -> must NOT move the draft!
        val afterTelegram = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        assertEquals(wa, state.resolveInto(personTarget, typingSlot, afterTelegram))

        // Clearing the field releases `begunIn`, so next message follows latest incoming (Telegram).
        state = state.syncedWithSlot(isSlotEmpty = true, currentInto = wa)
        assertNull(state.begunIn)
        assertEquals(tg, state.resolveInto(personTarget, emptySlot, afterTelegram))
    }

    /** A dictated Send lands and goes in one step: the lock its words took goes with them. */
    @Test fun aDictatedSendLeavesTheNextMessageFree() {
        val store = ComposerStore<ThreadFile>()
        val wasWhatsApp = mergedChat(waIncomingAt = 100, tgIncomingAt = 50)
        // The recording is over and its lock released, then its words go in and are sent.
        store.setNetwork(personTarget, ComposerNetworkState().syncedWithSlot(isSlotEmpty = false, currentInto = wa).syncedWithSlot(isSlotEmpty = true, currentInto = wa))
        val words = store[personTarget].withText("On my way")
        applyComposerInput(store, personTarget, words, wa)
        assertEquals(wa, store.network(personTarget).begunIn)
        store[personTarget] = words.clear()
        store.setNetwork(personTarget, store.network(personTarget).afterSend(wa, store[personTarget].isEmpty))
        val nowTelegram = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        assertEquals(wa, store.network(personTarget).sentInto)
        assertEquals(tg, store.network(personTarget).resolveInto(personTarget, store[personTarget], nowTelegram))
        assertEquals(wa, store.network(personTarget).copy(begunIn = null).afterSend(wa, isSlotEmpty = false).resolveInto(personTarget, words, wasWhatsApp))
    }

    @Test fun returnedWordsToEmptyFieldRestoreSentIntoNetwork() {
        val afterTelegram = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        var state = ComposerNetworkState().afterSend(wa, isSlotEmpty = true)

        // Empty field receives returned words -> restores `via` to `wa` (not Telegram).
        state = state.onGiveBack(isFieldEmpty = true)
        assertEquals(wa, state.via)
        assertEquals(wa, state.resolveInto(personTarget, ComposerStore.Slot(), afterTelegram))

        // Non-empty field keeps current `via` when give-back arrives.
        val alreadyOnTg = ComposerNetworkState(via = tg).afterSend(wa, isSlotEmpty = true).onGiveBack(isFieldEmpty = false)
        assertEquals(tg, alreadyOnTg.via)
    }

    @Test fun pickingNetworkUpdatesSeenUpToForNewNetwork() {
        val waMsg = ChatMessage("msg:whatsapp|whatsapp:${wa.key}/10", wa.description, Instant.ofEpochSecond(100), false, text = "wa")
        val tgMsg = ChatMessage("msg:telegram|telegram:${tg.key}/20", tg.description, Instant.ofEpochSecond(120), false, text = "tg")
        val slot = ComposerStore.Slot<ThreadFile>(
            bubbles = listOf(ComposerBubble("Hi")),
            seenUpTo = MessageRef.parse(waMsg.id),
        )
        val switched = ChatComposerRules.onNetworkPicked(slot, tg, listOf(waMsg, tgMsg), mergedChat(100, 120))
        assertEquals(MessageRef.parse(tgMsg.id), switched.seenUpTo)
    }

    @Test fun replyAndEditLockToTheirOwnMessageNetwork() {
        val chat = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        val tgMsg = ChatMessage("msg:telegram|telegram:${tg.key}/20", tg.description, Instant.ofEpochSecond(120), false, text = "tg")
        val waMsg = ChatMessage("msg:whatsapp|whatsapp:${wa.key}/10", wa.description, Instant.ofEpochSecond(100), false, text = "wa")
        val state = ComposerNetworkState(via = wa)

        val replySlot = ComposerStore.Slot<ThreadFile>(target = ComposerTarget.Reply(MessageRef.parse(tgMsg.id)!!))
        val replyInto = state.resolveInto(personTarget, replySlot, chat, listOf(waMsg, tgMsg))
        assertEquals(tg, replyInto)
        assertEquals(listOf(tg), state.choices(replySlot, chat, row = null, into = replyInto))

        val editSlot = ComposerStore.Slot<ThreadFile>(target = ComposerTarget.EditMessage(MessageRef.parse(tgMsg.id)!!, tg))
        val editInto = state.resolveInto(personTarget, editSlot, chat, listOf(waMsg, tgMsg))
        assertEquals(tg, editInto)
        assertEquals(listOf(tg), state.choices(editSlot, chat, row = null, into = editInto))

        // With no reply/edit, picker offers both networks.
        assertEquals(listOf(wa, tg), state.choices(ComposerStore.Slot(), chat, row = null, into = wa))
    }

    @Test fun disabledReasonCoversPairingLifeAndNetwork() {
        val waReady = listOf(ListedNetwork(source = "whatsapp", label = "WhatsApp", state = "ready"))
        val waDown = listOf(ListedNetwork(source = "whatsapp", label = "WhatsApp", state = "down", why = "Signed out"))
        assertEquals(
            "Pair again to send from Messaging",
            sendDisabledReason(isLifeOutOfReach = false, sendsFromHere = false, networks = waReady, source = "whatsapp"),
        )
        assertEquals(
            "Sending needs your computer.",
            sendDisabledReason(isLifeOutOfReach = true, sendsFromHere = true, networks = waReady, source = "whatsapp"),
        )
        assertEquals(
            "Signed out.",
            sendDisabledReason(isLifeOutOfReach = false, sendsFromHere = true, networks = waDown, source = "whatsapp"),
        )
        assertNull(sendDisabledReason(isLifeOutOfReach = false, sendsFromHere = true, networks = waReady, source = "whatsapp"))
    }

    @Test fun typingAllowedRequiresBothNetworkAndChatSwitches() {
        val chat = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        assertTrue(isTypingAllowed(chat, wa))
        assertFalse("telegram owner switch is off", isTypingAllowed(chat, tg))
        assertFalse(isTypingAllowed(mergedChat(100, 200, waSignals = Receipts(typing = true), waTakes = ChatTakes(typing = false)), wa))
        assertFalse(isTypingAllowed(null, wa))
    }

    @Test fun outgoingEndDisplayNeverOffersRetryOnMayHaveGone() {
        val timedOut = outgoingEndDisplay(
            failure = ActionFailure.of(CallError.TimedOut),
            channel = "whatsapp",
            appName = "WhatsApp",
            canSendOnChannel = true,
        )
        assertTrue(timedOut.isMayHaveGone)
        assertFalse(timedOut.showRetry)
        assertEquals("May have gone. Check WhatsApp.", timedOut.text)

        val refused = outgoingEndDisplay(
            failure = ActionFailure("Network down", isRetryAllowed = true),
            channel = "whatsapp",
            appName = "WhatsApp",
            canSendOnChannel = true,
        )
        assertFalse(refused.isMayHaveGone)
        assertTrue(refused.showRetry)
        assertEquals("Network down", refused.text)
    }

    /** His own message macOS refused: the app to allow beside why, never when it may have gone or can't be tried again. */
    @Test fun outgoingEndDisplayNamesTheAppToAllow() {
        val refused = ActionFailure("Not sent", isRetryAllowed = true, automationTarget = AnswerResult.AutomationTarget.MESSAGES)
        fun target(failure: ActionFailure) = outgoingEndDisplay(failure, "imessage", "Messages", canSendOnChannel = true).automationTarget
        assertEquals(AnswerResult.AutomationTarget.MESSAGES, target(refused))
        assertNull(target(refused.copy(automationTarget = null)))
        assertNull(target(refused.copy(automationTarget = AnswerResult.AutomationTarget.UNKNOWN)))
        assertNull(target(refused.copy(isRetryAllowed = false)))
        assertNull(target(refused.copy(mayHaveHappened = true)))
    }

    @Test fun targetConvertsToPageTarget() {
        assertEquals(ChatPageTarget.Chat(wa), ChatTarget(chat = wa.description).toPageTarget())
        assertEquals(ChatPageTarget.Person("person:ben"), ChatTarget(person = "person:ben").toPageTarget())
        assertNull(ChatTarget().toPageTarget())
    }

    @Test fun duplicateSendCallbacksInOneFrameQueueOnlyOnce() {
        val store = ComposerStore<ThreadFile>()
        val capturedSlot = ComposerStore.Slot<ThreadFile>(
            bubbles = listOf(ComposerBubble("Hello")),
            seenUpTo = MessageRef("whatsapp", "whatsapp:${wa.key}/1"),
        )
        store[personTarget] = capturedSlot
        val card = capturedSlot.ownerComposedMessage(
            into = wa, isTranslated = false, files = emptyList(), newest = capturedSlot.seenUpTo,
        )!!

        // First callback consumes the live slot and returns the card.
        val first = tryConsumeSendSlot(store, personTarget, capturedSlot, card)
        // Second callback in the same frame before recomposition sees the cleared slot and returns null.
        val second = tryConsumeSendSlot(store, personTarget, capturedSlot, card)

        assertEquals(card, first)
        assertNull(second)
        assertTrue(store[personTarget].isEmpty)
    }

    @Test fun returnedSendsNeverMergeAcrossDifferentDestinationNetworks() {
        val store = ComposerStore<ThreadFile>()
        val sendA = ReturnedSend(bubbles = listOf(ComposerBubble("From WA")), chat = wa)
        val sendB = ReturnedSend(bubbles = listOf(ComposerBubble("From TG")), chat = tg)

        giveBackReturnedSends(store, personTarget, listOf(sendA, sendB)) { it }

        // A stays on the person page locked to WhatsApp.
        assertEquals("From WA", store[personTarget].text)
        assertEquals(wa, store.network(personTarget).via)
        // B stays isolated under Telegram's own composer slot and network lock — never merged into WhatsApp.
        val tgSlot = store[ChatPageTarget.Chat(tg)]
        assertEquals("From TG", tgSlot.text)
        assertEquals(tg, store.network(ChatPageTarget.Chat(tg)).via)
        // Clearing `ComposerStore` drops both slots and network locks.
        store.startOver()
        assertEquals(ComposerNetworkState(), store.network(personTarget))
        assertEquals(ComposerNetworkState(), store.network(ChatPageTarget.Chat(tg)))
    }

    @Test fun absentReplyTargetReturnsNullInsteadOfFallingBack() {
        val chat = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        val state = ComposerNetworkState(via = wa, begunIn = wa)
        val missingReply = ComposerStore.Slot<ThreadFile>(
            target = ComposerTarget.Reply(MessageRef("telegram", "telegram:${tg.key}/999")),
        )
        assertNull(state.resolveInto(personTarget, missingReply, chat, messages = emptyList(), row = null))
    }

    @Test fun typingGateRejectsTypedCodePairingAndStopsPreviousNetworkOnSwitch() = runBlocking {
        val chat = mergedChat(waIncomingAt = 100, tgIncomingAt = 200, tgSignals = Receipts(typing = true))
        assertFalse(isTypingAllowed(chat, wa, sendsFromHere = false))
        assertFalse(isTypingAllowed(chat, wa, sendsFromHere = null))
        assertTrue(isTypingAllowed(chat, wa, sendsFromHere = true))

        // Switching WA -> TG stops WA before updating activeChat to TG.
        val events = mutableListOf<Pair<ChatRef, Boolean>>()
        val tracker = TypingTargetTracker { ref, on -> events += ref to on }
        tracker.sync(wa, isAllowed = true) { tracker.send(false) }
        tracker.send(true)
        tracker.sync(tg, isAllowed = true) { tracker.send(false) }
        tracker.send(true)
        assertEquals(listOf(wa to true, wa to false, tg to true), events)

        // End-to-end gate on `Chats.setTyping`: typed-code pairing (`sendsFromHere = false`) never calls `act_in_chat`.
        FakeLife().use { life ->
            val calls = mutableListOf<String>()
            val listJson = kotlinx.serialization.json.Json.parseToJsonElement(
                File("../../../fixtures/wire/life/read_chat_list_merged.json").readText(),
            ).let { it as JsonObject }
            val typedPairingList = JsonObject(
                listJson + mapOf("chats" to JsonArray(emptyList()), "owner" to JsonObject(mapOf("sendsFromHere" to JsonPrimitive(false)))),
            ).toString()
            life.answer = { name ->
                calls += name
                if (name == "read_chat_list") typedPairingList else """{"done":true}"""
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val chats = Chats({ creds.held?.let { LifeAPI(client, it.pairingId) } }) { true }
            chats.list.refresh()
            chats.setTyping(wa, true)
            assertFalse("act_in_chat must not be called on typed-code pairing", "act_in_chat" in calls)
        }
    }

    @Test fun outgoingBubbleDescriptionReflectsActualOutcome() {
        assertEquals("Sending: Hi", outgoingBubbleDescription("Hi", 0, ChatSends.Phase.Held, "whatsapp", "WhatsApp"))
        assertEquals("Sending: Hi", outgoingBubbleDescription("Hi", 0, ChatSends.Phase.Going, "whatsapp", "WhatsApp"))
        assertEquals("Sent: Hi", outgoingBubbleDescription("Hi", 0, ChatSends.Phase.Sent, "whatsapp", "WhatsApp"))

        val refused = ChatSends.Phase.Ended(ActionFailure("Network down", isRetryAllowed = true))
        assertEquals("Not sent: Hi", outgoingBubbleDescription("Hi", 0, refused, "whatsapp", "WhatsApp"))

        val uncertain = ChatSends.Phase.Ended(ActionFailure.of(CallError.TimedOut))
        assertEquals(
            "May have gone. Check WhatsApp. Hi",
            outgoingBubbleDescription("Hi", 0, uncertain, "whatsapp", "WhatsApp"),
        )

        val partial = ChatSends.Phase.Ended(
            ActionFailure(
                reason = "Stopped",
                isRetryAllowed = true,
                stopped = AnswerResult.Stopped(sent = 1, of = 2, remainder = "fix:r", remainderCardVersion = "v1", why = "Rate limited"),
            ),
        )
        assertEquals(1, outgoingConfirmedCount(partial, 2))
        assertEquals("Sent: One", outgoingBubbleDescription("One", 0, partial, "whatsapp", "WhatsApp"))
        assertEquals("Not sent: Two", outgoingBubbleDescription("Two", 1, partial, "whatsapp", "WhatsApp"))
    }

    @Test fun typingLocksDestinationSynchronouslyBeforeReturnedSendCanCrossNetworks() {
        val store = ComposerStore<ThreadFile>()
        val mergedTarget = ChatPageTarget.Person("person:merged")
        val wa = ChatRef("whatsapp", "chat_wa")
        val tg = ChatRef("telegram", "chat_tg")
        val seen = MessageRef("telegram", "m-9")

        // User starts typing a new message for Telegram before any Compose LaunchedEffect runs.
        val typed = ComposerStore.Slot<ThreadFile>(seenUpTo = seen).withText("New Telegram draft")
        applyComposerInput(store, mergedTarget, typed, into = tg)
        assertEquals(tg, store.network(mergedTarget).begunIn)

        // A previously sent WhatsApp message fails and returns immediately.
        giveBackReturnedSends(
            store = store,
            pageTarget = mergedTarget,
            returned = listOf(ReturnedSend(bubbles = listOf(ComposerBubble(words = "Failed WA")), chat = wa)),
        ) { it }

        // The Telegram draft and its seenUpTo stay untouched; the WhatsApp failure stays on WhatsApp.
        assertEquals("New Telegram draft", store[mergedTarget].text)
        assertEquals(seen, store[mergedTarget].seenUpTo)
        assertEquals("Failed WA", store[ChatPageTarget.Chat(wa)].text)
        assertEquals(wa, store.network(ChatPageTarget.Chat(wa)).via)
    }
}
