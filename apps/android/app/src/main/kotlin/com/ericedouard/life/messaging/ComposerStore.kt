package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.files.ThreadFile

/**
 * Per-chat composer state kept **in memory only** for the current pairing (ported from `ComposerStore.swift`).
 * Words, bubbles, attachments, reply/edit target, and `seenUpTo` survive tabs/navigation, drop once empty,
 * and clear completely on pairing change (`startOver()`).
 */
class ComposerStore<Attachment> {
    private val slots = mutableMapOf<ChatPageTarget, Slot<Attachment>>()
    private val networkStates = mutableMapOf<ChatPageTarget, ComposerNetworkState>()

    /** The chat each page's composer sends into now, as it resolves it (a merged page has several). */
    val destinations = mutableStateMapOf<ChatPageTarget, ChatRef>()

    /** What he wrote in a draft that went meanwhile, by chat: shown over its composer to copy, never put in it. */
    val stranded = mutableStateMapOf<ChatPageTarget, String>()

    /**
     * Whether what he has here, sent, removes `draft`: his new message takes the place of every other one waiting for the
     * chat (the server's `isNewMessageDraft`). An edit of a message he sent, or of a reaction, removes nothing.
     */
    fun removes(draft: Draft, chat: ChatPageTarget, hasFiles: Boolean): Boolean {
        val slot = this[chat]
        if (slot.target is ComposerTarget.EditMessage) return false
        return draft.isNewMessage && draft.channel != null && draft.channel == destinations[chat]?.source &&
            (hasFiles || slot.attachments.isNotEmpty() || slot.bubbles.any { it.words.isNotBlank() })
    }

    /** Bumped on every slot or network mutation so Compose callers react to external updates (e.g. reply/give-back). */
    var revision by mutableIntStateOf(0)
        private set

    /** One chat's composer. */
    data class Slot<Attachment>(
        val bubbles: List<ComposerBubble> = emptyList(),
        val attachments: List<Attachment> = emptyList(),
        val target: ComposerTarget? = null,
        /** Newest message in the target chat when the first keystroke happened; nil falls back to newest at Send. */
        val seenUpTo: MessageRef? = null,
        /** Previous draft saved while editing one of the owner's messages (at most one). */
        private val beforeEdit: Slot<Attachment>? = null,
    ) {
        /** The field's own words: the last bubble's. */
        val text: String get() = bubbles.lastOrNull()?.words.orEmpty()

        /** Bubble rows above the field. */
        val rows: List<String> get() = if (bubbles.size <= 1) emptyList() else bubbles.dropLast(1).map { it.words }

        /** Nothing of the owner's: `seenUpTo` alone keeps nothing. */
        val isEmpty: Boolean get() = bubbles.all { it.words.isEmpty() } && attachments.isEmpty() && target == null

        /**
         * What his Send stands for while his dictation is written: where it goes, what it answers, the words and [files]
         * beside it. Any of it changed since (a Send given back, another reply), the words wait for his next Send.
         */
        fun sendStake(into: ChatRef?, files: List<String>): List<Any?> = listOf(into, target, bubbles.map { it.words }, attachments, files)

        private val withWords: List<ComposerBubble> get() = bubbles.filter { it.words.isNotBlank() }

        fun withText(newValue: String): Slot<Attachment> {
            val next = if (bubbles.isEmpty()) listOf(ComposerBubble(words = newValue))
            else bubbles.dropLast(1) + bubbles.last().copy(words = newValue)
            return copy(bubbles = next)
        }

        fun withRows(newRows: List<String>): Slot<Attachment> {
            if (bubbles.size <= 1) return this
            val next = bubbles.mapIndexed { i, b -> if (i < bubbles.lastIndex && i < newRows.size) b.copy(words = newRows[i]) else b }
            return copy(bubbles = next)
        }

        /** What each non-blank bubble sends; nil while any bubble may not go yet (Send muted). */
        fun outgoing(isTranslated: Boolean): List<ComposerBubble.Outgoing>? {
            val going = mutableListOf<ComposerBubble.Outgoing>()
            for (bubble in withWords) {
                val one = bubble.outgoing(isTranslated) ?: return null
                going += one
            }
            return going
        }

        /**
         * Builds the exact typed message for `chat`; returns null for empty drafts, untranslated bubbles,
         * more than 6 bubbles, or edits with files or multiple bubbles.
         */
        fun ownerComposedMessage(
            into: ChatRef,
            isTranslated: Boolean,
            files: List<ThreadFile>,
            newest: MessageRef?,
        ): OwnerComposedMessage? {
            val going = outgoing(isTranslated) ?: return null
            if (going.size > OwnerComposedMessage.MOST_BUBBLES || (going.isEmpty() && files.isEmpty())) return null
            if (target is ComposerTarget.EditMessage) {
                if (going.size != 1 || files.isNotEmpty()) return null
                return OwnerComposedMessage.edit(
                    message = target.message,
                    chat = target.chat,
                    to = going[0].text,
                    translation = going[0].translation,
                    composed = withWords,
                )
            }
            val replyTo = (target as? ComposerTarget.Reply)?.message
            return OwnerComposedMessage.create(
                chat = into,
                bubbles = going,
                composed = withWords,
                files = files,
                replyTo = replyTo,
                seenUpTo = seenUpTo ?: newest,
            )
        }

        /** Opens an edit of `message`, keeping what was here before until the edit goes or is cancelled. */
        fun edit(message: MessageRef, inChat: ChatRef, words: String): Slot<Attachment> = Slot(
            bubbles = listOf(ComposerBubble(words = words)),
            target = ComposerTarget.EditMessage(message, inChat),
            beforeEdit = beforeEdit ?: this,
        )

        /** Empties the field, or restores what was here before an edit. */
        fun clear(): Slot<Attachment> = beforeEdit ?: Slot()

        /** Puts returned sends in order before existing non-empty bubbles; keeps a refused edit isolated from `beforeEdit`. */
        fun giveBack(sends: List<ReturnedSend>, file: (ThreadFile) -> Attachment): Slot<Attachment> {
            val editIndex = sends.indexOfFirst { it.target is ComposerTarget.EditMessage }
            if (editIndex >= 0 && target !is ComposerTarget.EditMessage) {
                val editSend = sends[editIndex]
                val others = sends.filterIndexed { i, _ -> i != editIndex }
                val savedPrior = when {
                    others.isNotEmpty() -> giveBackNonEdit(others, file)
                    !isEmpty -> this
                    else -> null
                }
                return Slot(
                    bubbles = editSend.bubbles,
                    target = editSend.target,
                    beforeEdit = beforeEdit ?: savedPrior,
                )
            }
            return giveBackNonEdit(sends, file)
        }

        private fun giveBackNonEdit(sends: List<ReturnedSend>, file: (ThreadFile) -> Attachment): Slot<Attachment> = copy(
            bubbles = sends.flatMap { it.bubbles } + bubbles.filter { it.words.isNotEmpty() },
            attachments = sends.flatMap { it.files }.map(file) + attachments,
            target = target ?: sends.firstNotNullOfOrNull { it.target },
            seenUpTo = null,
        )
    }

    operator fun get(chat: ChatPageTarget): Slot<Attachment> = slots[chat] ?: Slot()

    operator fun set(chat: ChatPageTarget, value: Slot<Attachment>) {
        if (value.isEmpty) slots.remove(chat) else slots[chat] = value
        revision += 1
    }

    fun network(chat: ChatPageTarget): ComposerNetworkState = networkStates[chat] ?: ComposerNetworkState()

    fun setNetwork(chat: ChatPageTarget, state: ComposerNetworkState) {
        if (state == ComposerNetworkState()) networkStates.remove(chat) else networkStates[chat] = state
        revision += 1
    }

    val chats: Set<ChatPageTarget> get() = slots.keys.toSet()

    /** Another Life, or none: drops every in-memory composer slot and network lock. */
    fun startOver() {
        slots.clear()
        networkStates.clear()
        destinations.clear()
        stranded.clear()
        revision += 1
    }
}

/** Rules for picking which chat of a merged page a new send goes through (`ChatComposerChoices.swift`). */
object ChatComposerChoices {
    /** The chats the owner can choose between; empty for a single-chat page. */
    fun sendChoices(chat: PageChat): List<ChatRef> =
        chat.sendVia.orEmpty().mapNotNull(ChatRef::parse).takeIf { it.size > 1 }.orEmpty()

    /** Keeps the chat that holds `begun` (`seenUpTo`); else latest incoming; else first `sendVia`. */
    fun sendsThrough(chat: PageChat, begun: MessageRef?): ChatRef? {
        val via = chat.sendVia.orEmpty().mapNotNull(ChatRef::parse).takeIf { it.isNotEmpty() } ?: return null
        if (begun != null) via.firstOrNull { it.holds(begun) }?.let { return it }
        val latest = chat.merged.orEmpty()
            .filter { member -> member.lastIncoming != null && via.any { it.description == member.ref } }
            .maxByOrNull { it.lastIncoming!!.at }
            ?.let { ChatRef.parse(it.ref) }
        return latest ?: via.first()
    }

    /** Merged row's send choices and default target from the list, before the page read lands. */
    fun sendVia(row: ChatRow): Pair<List<ChatRef>, ChatRef>? {
        val merged = row.merged?.takeIf { it.size > 1 } ?: return null
        val choices = merged.mapNotNull { ChatRef.parse(it.ref) }
        if (choices.size <= 1) return null
        val latest = merged.filter { it.lastIncoming != null }.maxByOrNull { it.lastIncoming!!.at }
        val into = (latest ?: merged.first()).let { ChatRef.parse(it.ref) } ?: choices.first()
        return choices to into
    }
}

/** Pure rules from `ChatComposer.swift` and `ChatPageStore.swift` for `seenUpTo` and `sameSecond`. */
object ChatComposerRules {
    /**
     * The newest message **of `chat`** drawn on the page (never another network's on a merged page).
     * Falls back to the merged member's `last.id` when none of that quieter chat's messages are loaded yet.
     */
    fun newestIn(chat: ChatRef, messages: List<ChatMessage>, pageChat: PageChat?): MessageRef? {
        val drawn = messages
            .filter { it.chat == chat.description }
            .maxByOrNull { it.at }
            ?.let { MessageRef.parse(it.id) }
        return drawn ?: pageChat?.merged
            ?.firstOrNull { it.ref == chat.description }
            ?.let { MessageRef.parse(it.last.id) }
    }

    /** Other shown messages in the **same chat** stamped in `id`'s floor epoch second, as `msg:` refs. */
    fun sameSecondOf(id: MessageRef, messages: List<ChatMessage>): List<String> {
        val seen = messages.firstOrNull { it.id == id.description } ?: return emptyList()
        val second = seen.at.epochSecond
        return messages
            .filter { it.id != seen.id && it.chat == seen.chat && it.at.epochSecond == second }
            .map { it.id }
    }

    /** Updating the slot when typing: captures `seenUpTo` only on the first character entered into an empty slot. */
    fun <A> onTextChanged(
        slot: ComposerStore.Slot<A>,
        words: String,
        into: ChatRef?,
        messages: List<ChatMessage>,
        pageChat: PageChat?,
    ): ComposerStore.Slot<A> {
        val captured = if (slot.isEmpty && words.isNotEmpty() && into != null) newestIn(into, messages, pageChat) else slot.seenUpTo
        return slot.copy(seenUpTo = captured).withText(words)
    }

    /** Switching network on a merged page updates `seenUpTo` to the picked chat's own newest message. */
    fun <A> onNetworkPicked(
        slot: ComposerStore.Slot<A>,
        picked: ChatRef,
        messages: List<ChatMessage>,
        pageChat: PageChat?,
    ): ComposerStore.Slot<A> =
        if (slot.seenUpTo != null) slot.copy(seenUpTo = newestIn(picked, messages, pageChat)) else slot
}

/** Reach checks matching `MessagingStore.swift:175-210`. */
object MessagingReach {
    private val sendableStates = setOf("ready", "connecting")

    /** Paired without permission to send from Messaging (`owner.sendsFromHere == false`). */
    fun isUnpairedToSend(sendsFromHere: Boolean?): Boolean = sendsFromHere == false

    /** Check pairing, Life reach, and the target network's reach (`ready`/`connecting` allowed; `unknown`/`down`/missing blocked). */
    fun canSend(
        isLifeOutOfReach: Boolean,
        sendsFromHere: Boolean?,
        networks: List<ListedNetwork>,
        source: String,
    ): Boolean {
        if (isLifeOutOfReach || isUnpairedToSend(sendsFromHere)) return false
        val state = networks.firstOrNull { it.source == source }?.state
        return state in sendableStates
    }

    /**
     * Whether a draft card's outgoing answer can go now:
     * null channel (mail) or unread list (`networks == null`) keeps Life's reach check alone.
     */
    fun canSendDraft(
        isLifeOutOfReach: Boolean,
        sendsFromHere: Boolean?,
        networks: List<ListedNetwork>?,
        channel: String?,
    ): Boolean {
        if (isLifeOutOfReach) return false
        if (channel == null || networks == null) return true
        if (isUnpairedToSend(sendsFromHere)) return false
        val state = networks.firstOrNull { it.source == channel }?.state
        return state == null || state in sendableStates
    }

    /** Plain line explaining why a draft card's Send cannot go now; null when it can. */
    fun whyNotSendDraft(
        isLifeOutOfReach: Boolean,
        sendsFromHere: Boolean?,
        networks: List<ListedNetwork>?,
        channel: String?,
    ): String? {
        if (canSendDraft(isLifeOutOfReach, sendsFromHere, networks, channel)) return null
        if (isLifeOutOfReach) return "Sending needs your computer."
        if (isUnpairedToSend(sendsFromHere)) return "Pair again to send from this phone."
        val name = NetworkName.of(channel)
        val why = networks?.firstOrNull { it.source == channel }?.why?.trim()?.takeIf { it.isNotEmpty() }
        return why?.let { if (it.endsWith(".")) it else "$it." } ?: "$name isn’t connected."
    }
}
