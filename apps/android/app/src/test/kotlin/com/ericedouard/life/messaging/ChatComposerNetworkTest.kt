package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.ListedNetwork
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.Receipts
import com.ericedouard.life.connector.ThreadFile
import java.time.Instant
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
        waTakes: Receipts? = Receipts(typing = true),
        tgSignals: Receipts? = Receipts(typing = false),
        tgTakes: Receipts? = Receipts(typing = true),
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

    @Test fun returnedWordsToEmptyFieldRestoreSentIntoNetwork() {
        val afterTelegram = mergedChat(waIncomingAt = 100, tgIncomingAt = 200)
        var state = ComposerNetworkState().afterSend(wa)

        // Empty field receives returned words -> restores `via` to `wa` (not Telegram).
        state = state.onGiveBack(isFieldEmpty = true)
        assertEquals(wa, state.via)
        assertEquals(wa, state.resolveInto(personTarget, ComposerStore.Slot(), afterTelegram))

        // Non-empty field keeps current `via` when give-back arrives.
        val alreadyOnTg = ComposerNetworkState(via = tg).afterSend(wa).onGiveBack(isFieldEmpty = false)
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
        assertFalse(isTypingAllowed(mergedChat(100, 200, waSignals = Receipts(typing = true), waTakes = Receipts(typing = false)), wa))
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

    @Test fun targetConvertsToPageTarget() {
        assertEquals(ChatPageTarget.Chat(wa), ChatTarget(chat = wa.description).toPageTarget())
        assertEquals(ChatPageTarget.Person("person:ben"), ChatTarget(person = "person:ben").toPageTarget())
        assertNull(ChatTarget().toPageTarget())
    }
}
