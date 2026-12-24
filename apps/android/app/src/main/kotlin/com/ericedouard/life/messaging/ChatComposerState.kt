package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.ListedNetwork
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ThreadFile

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
            val fromPage = messages.firstOrNull { it.id == target.message.description }?.chat?.let(ChatRef::parse)
            if (fromPage != null) return fromPage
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

    /** Records the chat a send just left for. */
    fun afterSend(into: ChatRef): ComposerNetworkState = copy(sentInto = into)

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

/** Whether typing indicator may be sent for `into`: both owner's network switch AND chat's own flag must be true. */
fun isTypingAllowed(pageChat: PageChat?, into: ChatRef?): Boolean {
    if (pageChat == null || into == null) return false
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
)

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
        )
    }
}
