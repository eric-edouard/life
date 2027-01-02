package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.files.ThreadFile

/** Converts a screen `ChatTarget` into the typed `ChatPageTarget` used by `ComposerStore`. */
fun ChatTarget.toPageTarget(): ChatPageTarget? = when {
    chat != null -> ChatRef.parse(chat)?.let(ChatPageTarget::Chat)
    person != null -> ChatPageTarget.Person(person)
    else -> null
}

/**
 * Pure network-locking & eligibility state for a chat composer (`ChatComposer.swift`: `via`, `begunIn`, `sentInto`).
 *
 * Locking rules:
 * - Reply or Edit always goes to its target message's own chat (never movable).
 * - On a merged chat, `begunIn` locks the target network when typing starts so an incoming message on another network
 *   never moves where the owner's draft goes.
 * - Words given back to an empty field restore `via` to `sentInto` so they return to the network they were sent to.
 * - Picking a network updates `via` and re-captures `seenUpTo` to that network's newest message (if already captured).
 */
data class ComposerNetworkState(
    val via: ChatRef? = null,
    val begunIn: ChatRef? = null,
    val sentInto: ChatRef? = null,
) {
    /** Resolves which chat a send goes into right now (reply/edit stay on their own message's chat). */
    fun resolveInto(
        pageTarget: ChatPageTarget,
        slot: ComposerStore.Slot<ThreadFile>,
        pageChat: PageChat?,
        messages: List<ChatMessage> = emptyList(),
        row: ChatRow? = null,
    ): ChatRef? {
        val target = slot.target
        if (target is ComposerTarget.EditMessage) return target.chat
        if (target is ComposerTarget.Reply) {
            return messages.firstOrNull { it.id == target.message.description }?.chat?.let(ChatRef::parse)
        }
        return pageTarget.chatRef
            ?: via
            ?: begunIn
            ?: pageChat?.let { ChatComposerChoices.sendsThrough(it, slot.seenUpTo) }
            ?: row?.let { ChatComposerChoices.sendVia(it)?.second }
    }

    /** Locks `begunIn` once the slot becomes non-empty; clears it when empty. */
    fun syncedWithSlot(
        isSlotEmpty: Boolean,
        currentInto: ChatRef?,
    ): ComposerNetworkState = copy(begunIn = if (isSlotEmpty) null else (begunIn ?: currentInto))

    /** User explicitly picked `picked` from the network menu. */
    fun picked(picked: ChatRef): ComposerNetworkState = copy(via = picked)

    /** Records the chat a send just left for; with nothing left in the field, its next words choose anew. */
    fun afterSend(into: ChatRef, isSlotEmpty: Boolean): ComposerNetworkState = syncedWithSlot(isSlotEmpty, into).copy(sentInto = into)

    /** When sends return to an empty field, restore `via` to `sentInto` so they stay on the same network. */
    fun onGiveBack(isFieldEmpty: Boolean): ComposerNetworkState =
        if (isFieldEmpty && sentInto != null) copy(via = sentInto) else this

    /** Available picker choices: empty for single chats; locked to `[into]` while replying or editing. */
    fun choices(
        slot: ComposerStore.Slot<ThreadFile>,
        pageChat: PageChat?,
        row: ChatRow?,
        into: ChatRef?,
    ): List<ChatRef> {
        val all = pageChat?.let(ChatComposerChoices::sendChoices)
            ?: row?.let { ChatComposerChoices.sendVia(it)?.first }
            ?: emptyList()
        if (all.size <= 1) return emptyList()
        return if (slot.target == null) all else listOfNotNull(into)
    }
}

/**
 * Atomically consumes `capturedSlot` and `capturedTrayIds` against live state so:
 * - two same-frame callbacks cannot duplicate a send (second sees live != captured after `consumeTray()` runs), and
 * - a newly added upload arriving after capture is never dropped or sent without.
 */
fun <A> tryConsumeSendSlot(
    store: ComposerStore<A>,
    pageTarget: ChatPageTarget,
    capturedSlot: ComposerStore.Slot<A>,
    card: OwnerComposedMessage?,
    capturedTrayIds: List<String> = emptyList(),
    readLiveTrayIds: () -> List<String> = { emptyList() },
    consumeTray: () -> Unit = {},
): OwnerComposedMessage? {
    val hasCapturedTray = capturedTrayIds.isNotEmpty()
    if (card == null || (capturedSlot.isEmpty && !hasCapturedTray)) return null
    val live = store[pageTarget]
    val liveTrayIds = readLiveTrayIds()
    if ((live.isEmpty && liveTrayIds.isEmpty()) || live != capturedSlot || liveTrayIds != capturedTrayIds) {
        return null
    }
    store[pageTarget] = live.clear()
    if (hasCapturedTray) consumeTray()
    return card
}

/**
 * Writes a composer slot and synchronously locks/releases `begunIn` so a failed send returned before Compose effects run
 * can never merge across networks into a newly typed draft or tray-only attachment.
 */
fun <A> applyComposerInput(
    store: ComposerStore<A>,
    pageTarget: ChatPageTarget,
    next: ComposerStore.Slot<A>,
    into: ChatRef?,
    hasTrayFiles: Boolean = false,
) {
    store[pageTarget] = next
    val currentNet = store.network(pageTarget)
    val synced = currentNet.syncedWithSlot(next.isEmpty && !hasTrayFiles, into)
    if (synced != currentNet) store.setNetwork(pageTarget, synced)
}

/**
 * Returns failed/held sends back to their **original** destination network without ever merging two different networks
 * under one composer destination.
 *
 * - Sends matching the first/active destination return to `pageTarget` (restoring `via` to that chat if the field was empty).
 * - Sends targeting a different chat go into that chat's own `ChatPageTarget.Chat(otherChat)` slot with `via = otherChat`.
 */
fun <A> giveBackReturnedSends(
    store: ComposerStore<A>,
    pageTarget: ChatPageTarget,
    returned: List<ReturnedSend>,
    hasTrayFiles: Boolean = false,
    file: (ThreadFile) -> A,
) {
    if (returned.isEmpty()) return
    val currentSlot = store[pageTarget]
    val isComposerEmpty = currentSlot.isEmpty && !hasTrayFiles
    val currentNet = store.network(pageTarget)
    val anchorChat: ChatRef? = if (!isComposerEmpty) {
        pageTarget.chatRef ?: currentNet.via ?: currentNet.begunIn
    } else {
        returned.firstNotNullOfOrNull { it.chat } ?: pageTarget.chatRef ?: currentNet.sentInto
    }

    val forHere = mutableListOf<ReturnedSend>()
    val byOtherChat = LinkedHashMap<ChatRef, MutableList<ReturnedSend>>()
    for (one in returned) {
        val dest = one.chat
        if (dest == null || (anchorChat == null && isComposerEmpty) || dest == anchorChat) {
            forHere += one
        } else {
            byOtherChat.getOrPut(dest) { mutableListOf() } += one
        }
    }

    if (forHere.isNotEmpty()) {
        val restoredNet = if (isComposerEmpty && anchorChat != null) currentNet.copy(via = anchorChat) else currentNet
        store.setNetwork(pageTarget, restoredNet)
        store[pageTarget] = currentSlot.giveBack(forHere, file)
    }

    for ((otherChat, otherSends) in byOtherChat) {
        val otherTarget = ChatPageTarget.Chat(otherChat)
        val otherSlot = store[otherTarget]
        store.setNetwork(otherTarget, store.network(otherTarget).copy(via = otherChat))
        store[otherTarget] = otherSlot.giveBack(otherSends, file)
    }
}

/** Tracks typing-indicator transitions so switching destinations always stops the previous chat before starting the next. */
class TypingTargetTracker(private val act: (chat: ChatRef, isTyping: Boolean) -> Unit) {
    var activeChat: ChatRef? = null
        private set

    fun sync(nextChat: ChatRef?, isAllowed: Boolean, stopCurrent: () -> Unit): ChatRef? {
        if (activeChat != null && (activeChat != nextChat || !isAllowed)) {
            stopCurrent()
            activeChat = null
        }
        if (isAllowed && nextChat != null) {
            activeChat = nextChat
        }
        return activeChat
    }

    fun send(isTyping: Boolean) {
        val target = activeChat ?: return
        act(target, isTyping)
    }
}

/** Whether typing indicator may be sent for `into`: full/supported pairing, owner's network switch, and chat's own flag must all be true. */
fun isTypingAllowed(pageChat: PageChat?, into: ChatRef?, sendsFromHere: Boolean? = true): Boolean {
    if (sendsFromHere != true || pageChat == null || into == null) return false
    val signals = pageChat.signalsFor(into.description)
    val takes = pageChat.takesFor(into.description)
    return signals?.typing == true && takes?.typing == true
}

/** Copy when the owner cannot send from Messaging (or null when sending is permitted). */
fun sendDisabledReason(
    isLifeOutOfReach: Boolean,
    sendsFromHere: Boolean?,
    networks: List<ListedNetwork>,
    source: String?,
): String? {
    if (sendsFromHere == false) return PAIR_AGAIN_TO_SEND
    if (isLifeOutOfReach) return "Sending needs your computer."
    if (source == null) return null
    if (MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, networks, source)) return null
    val listed = networks.firstOrNull { it.source == source }
    val why = listed?.why?.trim()?.takeIf { it.isNotEmpty() }
    return why?.let { if (it.endsWith(".")) it else "$it." } ?: "${NetworkName.of(source)} isn’t connected."
}

/** Exact copy required when the phone's pairing cannot send from Messaging (typed-code pairing). */
const val PAIR_AGAIN_TO_SEND = "Pair again to send from Messaging"

/** Pure display rules for an ended outgoing stand-in bubble. */
data class OutgoingEndDisplay(
    val text: String,
    val showRetry: Boolean,
    val isMayHaveGone: Boolean,
    /** The Mac app to allow before Try again. */
    val automationTarget: AnswerResult.AutomationTarget? = null,
)

/** How many bubbles of `phase` are confirmed sent (accounting for partial stopped runs). */
fun outgoingConfirmedCount(phase: ChatSends.Phase, total: Int): Int = when (phase) {
    ChatSends.Phase.Sent -> total.coerceAtLeast(0)
    is ChatSends.Phase.Ended -> (phase.failure.stopped?.sent ?: 0).coerceIn(0, total.coerceAtLeast(0))
    ChatSends.Phase.Held, ChatSends.Phase.Going -> 0
}

/** Honest TalkBack description for an outgoing stand-in bubble based on its actual delivery outcome. */
fun outgoingBubbleDescription(
    bubble: String,
    index: Int,
    phase: ChatSends.Phase,
    channel: String?,
    appName: String?,
): String = when (phase) {
    ChatSends.Phase.Held, ChatSends.Phase.Going -> "Sending: $bubble"
    ChatSends.Phase.Sent -> "Sent: $bubble"
    is ChatSends.Phase.Ended -> {
        val went = phase.failure.stopped?.sent ?: 0
        if (index < went) {
            "Sent: $bubble"
        } else if (DraftDelivery.of(ActionState.Failed(phase.failure)) is DraftDelivery.MayHaveGone) {
            val where = appName?.takeIf { it.isNotBlank() } ?: NetworkName.of(channel)
            "May have gone. Check $where. $bubble"
        } else {
            "Not sent: $bubble"
        }
    }
}

fun outgoingEndDisplay(
    failure: ActionFailure,
    channel: String?,
    appName: String?,
    canSendOnChannel: Boolean,
): OutgoingEndDisplay {
    val isDoubt = failure.mayHaveHappened && !failure.canTryAgain
    return if (isDoubt) {
        val where = appName?.takeIf { it.isNotBlank() } ?: NetworkName.of(channel)
        OutgoingEndDisplay(
            text = "May have gone. Check $where.",
            showRetry = false,
            isMayHaveGone = true,
        )
    } else {
        OutgoingEndDisplay(
            text = failure.reason.ifBlank { "Not sent." },
            showRetry = failure.canTryAgain && canSendOnChannel,
            isMayHaveGone = false,
            automationTarget = failure.automationToAllow,
        )
    }
}
