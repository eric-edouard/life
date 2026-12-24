package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.connector.ChatMessage
import java.util.UUID

/** The two typed-send door entries on `Answers` (`askAndSendTyped`, `answerTypedCard`). Never bypass `Answers`. */
interface ChatSendDoor {
    suspend fun askAndSend(
        card: OwnerComposedMessage,
        isReachable: () -> Boolean,
        sameSecond: () -> List<String> = { emptyList() },
        asked: (ref: String, cardVersion: String) -> Unit = { _, _ -> },
    ): ChatAnswerEnd

    suspend fun answerCard(
        ref: String,
        cardVersion: String,
        isReachable: () -> Boolean,
    ): ChatAnswerEnd
}

/**
 * Per-chat queue of typed sends (ported from `ChatSends.swift` for M3b; drafts M3c/M6, edits M5, typing M4, translation M7).
 *
 * Guarantees:
 * - One send at a time per chat; later sends wait in `.held`.
 * - Any stop, failure, lost reach, or leaving the page returns held sends in order (files & reply kept, `seenUpTo` cleared).
 * - Wrote-since returns words and remembers `blocked`; resending unchanged draft within 1 h answers the same card via
 *   `answerCard`, while changed words/files or a lapsed card ask a new one seen up to newest.
 * - May-have-gone / unconfirmed sends never offer Try again, free held sends, and never block the next send.
 * - Stopped run (`stopped.remainder != null`) retries only the remainder card.
 * - Stand-in leaves once the page shows >= `card.words.size` messages with `sentByCard == ref`; file before caption counts
 *   only when the send was files alone.
 * - `hasUnfinishedWork` pins the chat in memory so unfinished sends are never evicted.
 */
class ChatSends(
    private val door: ChatSendDoor,
    private val newest: (ChatRef) -> MessageRef? = { null },
    private val isReachable: (ChatRef) -> Boolean = { true },
    private val sameSecond: (MessageRef) -> List<String> = { emptyList() },
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** One typed send in flight, held, sent, or ended. */
    data class Outgoing(
        val id: String,
        val card: OwnerComposedMessage,
        val ref: String? = null,
        val cardVersion: String? = null,
        val askedAtMs: Long? = null,
        val phase: Phase,
    )

    sealed interface Phase {
        data object Held : Phase
        data object Going : Phase
        data object Sent : Phase
        data class Ended(val failure: ActionFailure) : Phase
    }

    /** Plain-language copy for a send refusal, stripping schema/wire jargon. */
    data class RefusalCopy(val title: String, val subtitle: String? = null)

    var outgoing by mutableStateOf<List<Outgoing>>(emptyList())
        private set

    var launched by mutableIntStateOf(0)
        private set

    /** The typed card stopped by a wrote-since: its words went back to the composer. */
    var blocked by mutableStateOf<Outgoing?>(null)
        private set

    /** Who wrote while the owner typed, for the banner above the composer. */
    var movedBy by mutableStateOf<String?>(null)
        private set

    /** Raw refusal from the last send that did not go; render through `humanizeRefusal`. */
    var refusal by mutableStateOf<String?>(null)
        private set

    /** Called with returned sends in order whenever active/held sends go back to the composer. */
    var giveBack: (List<ReturnedSend>) -> Unit = {}

    private var landedByCard: Map<String, Int> = emptyMap()

    /** True while any send is not yet confirmed `Sent`; pins the chat in memory. */
    val hasUnfinishedWork: Boolean get() = outgoing.any { it.phase != Phase.Sent }

    private val isGoing: Boolean get() = outgoing.any { it.phase == Phase.Going }

    fun clearRefusal() { refusal = null }
    fun clearMovedBy() { movedBy = null }

    /** How many of `ref`'s messages the page currently shows. */
    fun landed(ref: String?): Int = ref?.let { landedByCard[it] } ?: 0

    /** Submits now or holds behind the active send. Resending an unchanged blocked draft reuses its card if not lapsed. */
    suspend fun send(card: OwnerComposedMessage, id: String = UUID.randomUUID().toString()) {
        refusal = null
        movedBy = null
        val prevBlocked = blocked
        val one = if (prevBlocked != null && prevBlocked.card.draft == card.draft) {
            Outgoing(
                id = id,
                card = card,
                ref = prevBlocked.ref,
                cardVersion = prevBlocked.cardVersion,
                askedAtMs = prevBlocked.askedAtMs,
                phase = Phase.Held,
            )
        } else {
            Outgoing(id = id, card = card, phase = Phase.Held)
        }
        blocked = null
        outgoing = outgoing + one
        launched += 1
        if (!isGoing) go(one.id)
    }

    /** Retries only on the owner's tap: uses the remainder card after a partial stopped run. */
    suspend fun tryAgain(id: String) {
        val one = outgoing.firstOrNull { it.id == id } ?: return
        val failure = (one.phase as? Phase.Ended)?.failure ?: return
        if (!failure.canTryAgain || isGoing) return
        go(id, after = failure)
    }

    /** Reach lost or leaving the page: returns every held send in order and asks nothing further. */
    fun stopHolding() {
        val held = outgoing.filter { it.phase == Phase.Held }
        if (held.isEmpty()) return
        val heldIds = held.mapTo(mutableSetOf()) { it.id }
        outgoing = outgoing.filterNot { it.id in heldIds }
        giveBack(held.map { it.card.returned })
    }

    /** Updates landed counts from the page's messages; a file without words counts only for a files-only send. */
    fun shown(messages: List<ChatMessage>) {
        if (outgoing.isEmpty()) return
        val filesOnly = outgoing.filter { it.card.words == listOf("") }.mapNotNull { it.ref }.toSet()
        val counts = mutableMapOf<String, Int>()
        for (message in messages) {
            val ref = message.sentByCard ?: continue
            val hasWords = message.text.isNotBlank()
            if (hasWords || (ref in filesOnly && message.files.isNotEmpty())) {
                counts[ref] = (counts[ref] ?: 0) + 1
            }
        }
        shown(counts)
    }

    /** Updates landed counts directly (tests / fast path). */
    fun shown(byCards: Map<String, Int>) {
        landedByCard = byCards
        dropShown()
    }

    private fun dropShown() {
        outgoing = outgoing.filterNot { it.phase == Phase.Sent && landed(it.ref) >= it.card.words.size }
    }

    private fun isLapsed(one: Outgoing): Boolean {
        val askedAt = one.askedAtMs ?: return true
        return nowMs() - askedAt >= LAPSE_MILLIS
    }

    private suspend fun go(id: String, after: ActionFailure? = null) {
        val index = outgoing.indexOfFirst { it.id == id }
        if (index < 0) return
        val current = outgoing[index]
        replace(id) { it.copy(phase = Phase.Going) }

        val remainderRef = after?.stopped?.remainder
        val remainderVersion = after?.stopped?.remainderCardVersion
        val end: ChatAnswerEnd = when {
            remainderRef != null -> {
                val remainderCard = current.card.remainder(after.stopped.sent)
                replace(id) {
                    it.copy(
                        card = remainderCard,
                        ref = remainderRef,
                        cardVersion = remainderVersion,
                        askedAtMs = nowMs(),
                        phase = Phase.Going,
                    )
                }
                door.answerCard(
                    ref = remainderRef,
                    cardVersion = remainderVersion.orEmpty(),
                    isReachable = { isReachable(remainderCard.chat) },
                )
            }
            current.ref != null && current.cardVersion != null && !isLapsed(current) -> door.answerCard(
                ref = current.ref,
                cardVersion = current.cardVersion,
                isReachable = { isReachable(current.card.chat) },
            )
            else -> {
                val prepared = if (current.ref != null) {
                    current.card.copy(seenUpTo = newest(current.card.chat) ?: current.card.seenUpTo)
                } else {
                    current.card
                }
                replace(id) { it.copy(card = prepared) }
                door.askAndSend(
                    card = prepared,
                    isReachable = { isReachable(prepared.chat) },
                    sameSecond = { prepared.seenUpTo?.let(sameSecond).orEmpty() },
                    asked = { ref, cardVersion ->
                        replace(id) { it.copy(ref = ref, cardVersion = cardVersion, askedAtMs = nowMs()) }
                    },
                )
            }
        }

        val at = outgoing.indexOfFirst { it.id == id }
        if (at < 0) return
        when (end) {
            ChatAnswerEnd.OutOfReach -> giveBackAll(from = at)
            is ChatAnswerEnd.NotAsked -> {
                refusal = end.reason
                giveBackAll(from = at)
            }
            is ChatAnswerEnd.Answered -> {
                replace(id) { it.copy(ref = end.ref) }
                val delivery = DraftDelivery.of(end.state)
                val failed = (end.state as? ActionState.Failed)?.failure
                when {
                    delivery == DraftDelivery.Sent -> {
                        replace(id) { it.copy(phase = Phase.Sent) }
                        dropShown()
                        outgoing.firstOrNull { it.phase == Phase.Held }?.let { go(it.id) }
                    }
                    failed != null && failed.isWroteSince && failed.wrote != null -> {
                        val updated = outgoing.firstOrNull { it.id == id } ?: return
                        blocked = updated.copy(phase = Phase.Ended(failed))
                        movedBy = failed.wrote.by
                        giveBackAll(from = at)
                    }
                    delivery == DraftDelivery.MayHaveGone -> {
                        val failure = (failed ?: ActionFailure(
                            reason = "It wasn’t confirmed",
                            isRetryAllowed = false,
                            mayHaveHappened = true,
                        )).copy(isRetryAllowed = false, mayHaveHappened = true)
                        replace(id) { it.copy(phase = Phase.Ended(failure)) }
                        stopHolding()
                    }
                    else -> {
                        val failure = failed ?: ActionFailure(
                            reason = "It wasn’t confirmed",
                            isRetryAllowed = false,
                            mayHaveHappened = true,
                        )
                        replace(id) { it.copy(phase = Phase.Ended(failure)) }
                        stopHolding()
                    }
                }
            }
        }
    }

    private fun replace(id: String, transform: (Outgoing) -> Outgoing) {
        outgoing = outgoing.map { if (it.id == id) transform(it) else it }
    }

    /** Returns the send at `at` and every held send behind it, in order. */
    private fun giveBackAll(from: Int) {
        val first = outgoing[from]
        val held = outgoing.filter { it.phase == Phase.Held && it.id != first.id }
        val back = listOf(first) + held
        val ids = back.mapTo(mutableSetOf()) { it.id }
        outgoing = outgoing.filterNot { it.id in ids }
        giveBack(back.map { it.card.returned })
    }

    companion object {
        /** A typed card lapses 1 h after it was asked (`onSilence: drop`). */
        const val LAPSE_MILLIS = 3_600_000L

        /** Translates raw server/wire refusals into calm, plain words so schema jargon never reaches the screen. */
        fun humanizeRefusal(raw: String, recipient: String?): RefusalCopy {
            val trimmed = raw.trim()
            val lower = trimmed.lowercase()
            val to = recipient?.takeIf { it.isNotEmpty() }?.let { " to $it" }.orEmpty()
            return when {
                "seenupto" in lower -> RefusalCopy("Couldn’t send$to", "Chat wasn’t synced yet. Your text is kept.")
                "changed since" in lower || "edited since" in lower || "card_moved" in lower ->
                    RefusalCopy("Draft updated", "Check the latest version before sending.")
                "was deleted" in lower -> RefusalCopy("Message was deleted", null)
                "no longer on the mac" in lower || "attach it again" in lower ->
                    RefusalCopy("Attachment missing", "Attach the file again to send.")
                trimmed.isEmpty() || '`' in trimmed || lower.startsWith("not asked:") ||
                    lower.startsWith("not sent:") || "his phone" in lower || "his own" in lower ->
                    RefusalCopy("Couldn’t send$to", "Your text is kept. Try again in a moment.")
                else -> RefusalCopy(trimmed, null)
            }
        }
    }
}

/** Someone wrote in the chat since and nothing went (not a run stopped partway). */
internal val ActionFailure.isWroteSince: Boolean get() = wrote != null && stopped == null
