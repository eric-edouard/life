package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.RequestForOwner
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

    /** Door entry for Life's drafts answered from a chat page (always routes through `Answers.answerDraftCard`). */
    suspend fun answerDraft(
        answer: ChatAnswer,
        isReachable: () -> Boolean,
    ): ChatAnswerEnd = ChatAnswerEnd.OutOfReach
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
    private val isDraftReachable: (channel: String?) -> Boolean = { true },
    private val isLifeReachable: () -> Boolean = { true },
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

    /** A draft card sent from the chat page: stands in for its messages until each lands. */
    data class ActiveDraftSend(
        val originalRef: String,
        val activeRef: String,
        val draft: ChatPageDraft,
        val words: List<String>,
    )

    /** Plain-language copy for a send refusal, stripping schema/wire jargon. */
    data class RefusalCopy(val title: String, val subtitle: String? = null)

    var outgoing by mutableStateOf<List<Outgoing>>(emptyList())
        private set

    var launched by mutableIntStateOf(0)
        private set

    /** Each draft card sending or sent from the chat page, by its ref, until the page shows every message. */
    var activeDrafts by mutableStateOf<Map<String, ActiveDraftSend>>(emptyMap())
        private set

    /** Draft cards stopped by a wrote-since while Life redrafts them. */
    var redrafting by mutableStateOf<Set<String>>(emptySet())
        private set

    /** Draft cards currently being answered: double taps are fenced per card. */
    var answeringDrafts by mutableStateOf<Set<String>>(emptySet())
        private set

    /** Owner's change words in flight per card ref until Life answers. */
    var revising by mutableStateOf<Map<String, String>>(emptyMap())
        private set

    /** The `ThreadModel` entry of the "Draft a reply" ask started on this page, until its draft lands or ends. */
    var draftAskID by mutableStateOf<String?>(null)
        private set

    /** The asks this page is done with (landed, stopped, let go), though Life may still be ending them. */
    var endedAsks by mutableStateOf<Set<String>>(emptySet())
        private set

    /** Drafts that landed after Stop: they are there, never swept/announced, and never count as waiting. */
    var lateDrafts by mutableStateOf<Set<String>>(emptySet())
        private set

    /** The bubble of each draft that landed in one already there (an ask's, or the draft it was redone from). */
    private var slots: Map<String, String> = emptyMap()

    /** Drafts Life was changing at the last read: a changed one comes as a new card in the old one's bubble. */
    private var changing: List<String> = emptyList()

    /** The version of each draft whose words this page has shown; null until its first live read. */
    private var written: Map<String, String>? = null

    /** Owner stopped the ask: a draft that lands all the same is there, never announced as new. */
    private var isAskStopped = false

    /** Last newest message ID seen on this page, so reopening with the same ID never clears Stop suppression. */
    private var lastSeenNewestId: String? = null

    private val stoppedChanges = mutableMapOf<String, String>()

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

    /** True while any send or draft answer is unfinished; pins the chat in memory. */
    val hasUnfinishedWork: Boolean get() = outgoing.any { it.phase != Phase.Sent } || answeringDrafts.isNotEmpty()

    // Life's drafts on this page (`ChatSends.swift`)

    /** Owner asked for a draft: its bubble is this ask's until its draft lands. */
    fun asked(id: String?) {
        endAsk()
        draftAskID = id
        isAskStopped = false
    }

    /** Lets go of the ask (landed, newer message, or failure read). `isStopped`: owner's Stop. */
    fun endAsk(isStopped: Boolean = false) {
        val ask = draftAskID ?: return
        endedAsks = endedAsks + ask
        draftAskID = null
        isAskStopped = isStopped
    }

    /**
     * Notes the page's newest message id. Reopening with the same id keeps Stop suppression intact; a genuinely
     * different/newer message detaches any actively drafting ask, and if incoming clears Stop suppression.
     */
    fun newestChanged(messageId: String? = null, isIncoming: Boolean = true): Boolean {
        if (messageId == null) {
            isAskStopped = false
            endAsk()
            return true
        }
        val previous = lastSeenNewestId
        lastSeenNewestId = messageId
        if (previous == null || previous == messageId) return false
        if (isIncoming) isAskStopped = false
        endAsk()
        return true
    }

    /** The bubble id a draft draws in: the draft it was redone from, the ask it answers, else its own ref. */
    fun slot(ref: String, drafts: List<ChatPageDraft>): String {
        slots[ref]?.let { return it }
        val draft = drafts.firstOrNull { it.requestForOwner == ref } ?: return ref
        return landingSlot(draft, drafts) ?: ref
    }

    private fun landingSlot(draft: ChatPageDraft, drafts: List<ChatPageDraft>): String? {
        changed(draft, drafts)?.let { old -> return slots[old] ?: old }
        val askId = draftAskID ?: return null
        val landing = drafts.firstOrNull { isNew(it) && changed(it, drafts) == null }
        return if (landing?.requestForOwner == draft.requestForOwner) slotOfAsk(askId) else null
    }

    /** The draft that left as this unseen one arrived: Life's change withdraws the old card and creates a new one. */
    private fun changed(draft: ChatPageDraft, drafts: List<ChatPageDraft>): String? {
        val prevWritten = written ?: return null
        if (prevWritten[draft.requestForOwner] != null) return null
        return changing.firstOrNull { old -> drafts.none { it.requestForOwner == old } }
    }

    /**
     * Records the page's drafts from each live read: the first read is baseline (no sweep); a changed draft keeps the
     * bubble it had; a draft landing after Stop counts as shown and enters `lateDrafts`.
     */
    fun reads(drafts: List<ChatPageDraft>) {
        try {
            val prevWritten = written
            if (prevWritten == null) {
                written = drafts.associate { it.requestForOwner to it.cardVersion }
                return
            }
            for (draft in drafts) {
                if (!isUnseen(draft)) continue
                val ref = draft.requestForOwner
                val old = changed(draft, drafts)
                val targetSlot = landingSlot(draft, drafts)
                if (targetSlot != null) {
                    slots = slots + (ref to targetSlot)
                    if (draftAskID?.let(::slotOfAsk) == targetSlot) endAsk()
                }
                val isChangeStopped = stoppedChanges.remove(old ?: ref) != null
                if (!isAskStopped && !isChangeStopped) continue
                if (!isChangeStopped) isAskStopped = false
                written = written.orEmpty() + (ref to draft.cardVersion)
                lateDrafts = lateDrafts + ref
            }
        } finally {
            changing = drafts.filter { it.isRedrafting || it.revision?.state == RequestForOwner.Revision.State.REDOING }
                .map { it.requestForOwner }
        }
    }

    private fun isUnseen(draft: ChatPageDraft): Boolean =
        written?.let { it[draft.requestForOwner] != draft.cardVersion } ?: false

    /** Whether Life wrote this version since the page was read (never hand-edited, never stopped). */
    fun isNew(draft: ChatPageDraft): Boolean {
        if (!isUnseen(draft) || draft.handEditedAt != null || isAskStopped) return false
        if (stoppedChanges.containsKey(draft.requestForOwner)) return false
        return written?.get(draft.requestForOwner) != null || changing.none { stoppedChanges.containsKey(it) }
    }

    /** Takes the single reveal sweep for this version: true once, never on reopen or scroll back. */
    fun takesSweep(draft: ChatPageDraft, drafts: List<ChatPageDraft>): Boolean {
        if (!isNew(draft)) return false
        landingSlot(draft, drafts)?.let { targetSlot ->
            slots = slots + (draft.requestForOwner to targetSlot)
            if (draftAskID?.let(::slotOfAsk) == targetSlot) endAsk()
        }
        written = written.orEmpty() + (draft.requestForOwner to draft.cardVersion)
        return true
    }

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

    /** Answers one of Life's drafts from the chat page (or card/matter when `shown == null`). Reuses `Answers` through `door`. */
    suspend fun answerDraft(
        answer: ChatAnswer,
        ref: String,
        shown: ChatPageDraft? = null,
        channel: String? = null,
        isHandEdited: Boolean = false,
    ): ChatAnswerEnd {
        if (ref in answeringDrafts) {
            return ChatAnswerEnd.Answered(
                ref,
                ActionState.Failed(ActionFailure("Another answer is already running.", isRetryAllowed = false, kind = CallError.UNSENT)),
            )
        }
        answeringDrafts = answeringDrafts + ref
        try {
            refusal = null
            movedBy = null
            redrafting = redrafting - ref
            val draft = shown?.draft
            if (answer is ChatAnswer.Card && shown != null && draft != null && draft.isWordsOnly) {
                activeDrafts = activeDrafts + (ref to ActiveDraftSend(ref, ref, shown, draft.bubbleWords))
            }
            val draftChannel = if (draft?.isMail == true) null else (channel ?: draft?.channel)
            val reach: () -> Boolean = when (answer) {
                is ChatAnswer.Card -> { { isDraftReachable(draftChannel) } }
                is ChatAnswer.SendsNothing -> isLifeReachable
            }
            val end = door.answerDraft(answer, reach)
            val ownerEdited = isHandEdited || shown?.isHandEdited == true
            when (end) {
                is ChatAnswerEnd.Answered -> {
                    activeDrafts[ref]?.let { current ->
                        val updated = current.copy(activeRef = end.ref)
                        val delivery = DraftDelivery.of(end.state)
                        // A send that may have gone stays drawn as sent: never cleared, never offers Try again.
                        activeDrafts = if (delivery == DraftDelivery.Sent || delivery == DraftDelivery.MayHaveGone) {
                            activeDrafts + (ref to updated)
                        } else {
                            activeDrafts - ref
                        }
                    }
                    val failure = (end.state as? ActionState.Failed)?.failure
                    // Owner's own edited words (`handEditedAt` / `bubblesByOwner`) are never redrafted.
                    if (failure != null && failure.isWroteSince && !ownerEdited) {
                        movedBy = failure.wrote?.by
                        redrafting = redrafting + ref
                    }
                    dropShown()
                }
                is ChatAnswerEnd.NotAsked -> {
                    activeDrafts = activeDrafts - ref
                    refusal = end.reason
                }
                ChatAnswerEnd.OutOfReach -> {
                    activeDrafts = activeDrafts - ref
                }
            }
            return end
        } finally {
            answeringDrafts = answeringDrafts - ref
        }
    }

    /** Asks Life to revise a draft with the owner's words, naming the exact `cardVersion` seen. Never sends outward. */
    suspend fun reviseDraft(ref: String, words: String, cardVersion: String?): ChatAnswerEnd {
        val trimmed = words.trim()
        if (trimmed.isEmpty()) return ChatAnswerEnd.NotAsked("Say what to change.")
        if (ref in answeringDrafts) {
            return ChatAnswerEnd.Answered(
                ref,
                ActionState.Failed(ActionFailure("Another answer is already running.", isRetryAllowed = false, kind = CallError.UNSENT)),
            )
        }
        revising = revising + (ref to trimmed)
        stoppedChanges.remove(ref)
        try {
            val end = answerDraft(ChatAnswer.SendsNothing(AnswerRequest.revising(ref, trimmed, cardVersion)), ref)
            if (end is ChatAnswerEnd.Answered && end.state is ActionState.Failed) refusal = end.state.failure.reason
            return end
        } finally {
            revising = revising - ref
        }
    }

    /** Clears redrafting flags for cards no longer redrafting in `shown`; never drops a standing-in sent draft. */
    fun redrafted(shown: List<ChatPageDraft> = emptyList()) {
        val still = redrafting.filterTo(mutableSetOf()) { ref -> shown.any { it.requestForOwner == ref && it.isRedrafting } }
        if (still.isEmpty() && redrafting.isNotEmpty()) movedBy = null
        redrafting = still
    }

    /** Looks up a standing-in draft send by its original ref or its active ref. */
    fun activeDraft(ref: String): ActiveDraftSend? =
        activeDrafts[ref] ?: activeDrafts.values.firstOrNull { it.activeRef == ref }

    /** Stops waiting for Life's change: the old draft words stand. */
    fun stopChange(ref: String, cardVersion: String) {
        stoppedChanges[ref] = cardVersion
        redrafting = redrafting - ref
    }

    fun isChangeStopped(ref: String, cardVersion: String): Boolean = stoppedChanges[ref] == cardVersion

    /**
     * Row-local draft activity in this chat (`#5489`), honoring Stop so one busy check serves collapse,
     * controls, and quiet dismissal consistently across replacement chains.
     */
    data class DraftActivity(
        val isAnswering: Boolean,
        val isRedrafting: Boolean,
        val isRevising: Boolean,
    ) {
        val isBusy: Boolean get() = isAnswering || isRedrafting || isRevising
    }

    fun draftActivity(
        draft: ChatPageDraft,
        originalRef: String? = null,
        fallbackSentChange: String? = null,
    ): DraftActivity = draftActivity(
        ref = draft.requestForOwner,
        cardVersion = draft.cardVersion,
        hasWroteSince = draft.wroteSince != null,
        revision = draft.revision,
        originalRef = originalRef,
        fallbackSentChange = fallbackSentChange,
    )

    fun draftActivity(
        card: RequestForOwner,
        originalRef: String? = null,
        fallbackSentChange: String? = null,
    ): DraftActivity = draftActivity(
        ref = card.ref,
        cardVersion = card.cardVersion,
        hasWroteSince = card.wroteSince != null,
        revision = card.revision,
        originalRef = originalRef,
        fallbackSentChange = fallbackSentChange,
    )

    private fun draftActivity(
        ref: String,
        cardVersion: String,
        hasWroteSince: Boolean,
        revision: RequestForOwner.Revision?,
        originalRef: String?,
        fallbackSentChange: String?,
    ): DraftActivity {
        val otherRef = originalRef?.takeIf { it != ref }
        val isAnswering = ref in answeringDrafts || (otherRef != null && otherRef in answeringDrafts)
        val isRevising = ref in revising || (otherRef != null && otherRef in revising)
        val sentChange = revising[ref] ?: fallbackSentChange
        val isChangeRedoing = sentChange != null ||
            (revision != null && revision.state != RequestForOwner.Revision.State.NOT_CHANGED)
        val isRedrafting = !isChangeStopped(ref, cardVersion) && (
            hasWroteSince ||
                isChangeRedoing ||
                ref in redrafting ||
                (otherRef != null && otherRef in redrafting)
            )
        return DraftActivity(
            isAnswering = isAnswering,
            isRedrafting = isRedrafting,
            isRevising = isRevising,
        )
    }

    /** Reach lost or leaving the page: returns every held send in order and drops completed draft stand-ins. */
    fun stopHolding() {
        activeDrafts = activeDrafts.filterKeys { it in answeringDrafts }
        val held = outgoing.filter { it.phase == Phase.Held }
        if (held.isEmpty()) return
        val heldIds = held.mapTo(mutableSetOf()) { it.id }
        outgoing = outgoing.filterNot { it.id in heldIds }
        giveBack(held.map { it.card.returned })
    }

    /** Updates landed counts from the page's messages; a file without words counts only for a files-only send. */
    fun shown(messages: List<ChatMessage>) {
        if (outgoing.isEmpty() && activeDrafts.isEmpty()) return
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
        activeDrafts = activeDrafts.filterValues { landed(it.activeRef) < it.words.size }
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

        /** Keeps `draft` as a chat stand-in ONLY when sent from the chat page itself. */
        fun standIn(draft: ChatPageDraft?, isOnChatPage: Boolean): ChatPageDraft? = draft.takeIf { isOnChatPage }

        /** Stable bubble slot id for a "Draft a reply" ask before its draft lands. */
        fun slotOfAsk(askId: String): String = "ask-$askId"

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
