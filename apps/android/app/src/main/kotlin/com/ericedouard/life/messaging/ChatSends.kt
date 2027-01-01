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
import com.ericedouard.life.answers.Draft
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
 * - A send that did not go keeps its bubble: Try again answers the same card via `answerCard`, or asks the same words anew
 *   once it lapsed (1 h); Delete drops it.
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
        /** His tap on Send, or on Try again: when its date line says it goes. */
        val sentAtMs: Long,
        val phase: Phase,
    )

    sealed interface Phase {
        data object Held : Phase
        data object Going : Phase
        data object Sent : Phase
        data class Ended(val failure: ActionFailure) : Phase
    }

    /** A draft card sent from the chat page: stands in for its messages until each lands and its row closed (`settle`). */
    data class ActiveDraftSend(
        val originalRef: String,
        val activeRef: String,
        val draft: ChatPageDraft,
        val words: List<String>,
        val sentAtMs: Long,
        /** Every message of it shows and nothing came after them: how far it went stands in its row's room, and the line
         * over it and the status of the message before it wait. Nothing moves for a send done, only as something new
         * moves the chat anyway (the owner, 31 Dec 2026). Only `settle` sets it. */
        val isRested: Boolean = false,
    )

    /** Plain-language copy for a send refusal, stripping schema/wire jargon. */
    data class RefusalCopy(val title: String, val subtitle: String? = null)

    var outgoing by mutableStateOf<List<Outgoing>>(emptyList())
        private set

    /** The drafts a message of his takes the place of, by ref. */
    private data class InPlace(
        val drafts: Set<String>,
        /** His words, one per message, as the draft's card shows them in its place. */
        val words: List<String>,
        /** Nothing went: they are back until he tries again. */
        val isBack: Boolean = false,
        /** When Life answered that it went, or may have. */
        val answeredAtMs: Long? = null,
        /** The chat's own list says what is open from here; Life's thread and the draft's card wait for the thread's read. */
        val isReadOnPage: Boolean = false,
    )

    private val inPlaceState = mutableStateOf<Map<String, InPlace>>(emptyMap())
    private var inPlaceOf: Map<String, InPlace>
        get() = inPlaceState.value
        set(value) {
            inPlaceState.value = value
            onReplaced()
        }

    /** `replaced` may have changed. */
    var onReplaced: () -> Unit = {}

    /** The drafts his messages took the place of: each from his tap until a read of the page begun after Life answered
     * it, whose list is then the truth. One shows again at once when nothing went. */
    val replaced: Set<String> get() = inPlaceOf.values.filterNot { it.isBack || it.isReadOnPage }.flatMapTo(mutableSetOf()) { it.drafts }

    /** The same everywhere else, with his words: until Life's thread has read how each ended. */
    val replacedWords: Map<String, List<String>> get() = buildMap {
        for (one in inPlaceOf.values) if (!one.isBack) for (ref in one.drafts) put(ref, one.words)
    }

    /** His message took a draft's place here: the foot keeps that draft's room, so nothing over it moves, until something
     * new moves the chat or he leaves (`endDraftRoom`). */
    var keepsDraftRoom by mutableStateOf(false)
        private set
    /** Which room is kept: another with each message of his that takes a draft's place. */
    var draftRoom by mutableIntStateOf(0)
        private set
    private var newestShown: String? = null
    private var roomSince: String? = null
    /** The messages that said how far they went while the room is kept: their lines fade and keep their place. */
    private val captions = mutableSetOf<String>()

    private fun takesDraftRoom() {
        keepsDraftRoom = true
        roomSince = newestShown
        draftRoom += 1
    }

    fun endDraftRoom() { keepsDraftRoom = false }

    /** `message` says how far it went. */
    fun captioned(message: String) {
        if (!keepsDraftRoom) captions.clear()
        captions += message
    }

    /** Whether the line under this message of his, no longer the last, keeps its place. */
    fun keepsCaption(message: String): Boolean = keepsDraftRoom && message in captions

    var launched by mutableIntStateOf(0)
        private set

    /** Each draft card sending or sent from the chat page, by its ref, until the page shows every message. */
    val activeDrafts: Map<String, ActiveDraftSend> get() = standIns.filterValues { !it.isRested }

    /** Every draft he sent that stands at the foot, by the ref he sent it from. */
    private var standIns by mutableStateOf<Map<String, ActiveDraftSend>>(emptyMap())

    /** The one at rest, if any. */
    val rested: ActiveDraftSend? get() = standIns.values.firstOrNull { it.isRested }

    /** The card that sent the page's last message. */
    private var newestCard: String? = null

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

    /** Raw refusal from the last send that did not go; render through `humanizeRefusal`. */
    var refusal by mutableStateOf<String?>(null)
        private set

    /** Called with returned sends in order whenever active/held sends go back to the composer. */
    var giveBack: (List<ReturnedSend>) -> Unit = {}

    private var landedByCard: Map<String, Int> = emptyMap()

    /** The uploads of theirs the page shows: files can land in any order. */
    private var landedFiles: Map<String, List<String>> = emptyMap()

    /** The upload each file that just landed came from, by its token on the page: its picture is already on the phone. */
    var uploads: Map<String, String> = emptyMap()
        private set
    private val stood = mutableSetOf<String>()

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
            changing = drafts.filter { it.revision?.state == RequestForOwner.Revision.State.REDOING }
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

    /** Whether a Send is on its way: a failed one's Try again waits for it. */
    val isGoing: Boolean get() = outgoing.any { it.phase == Phase.Going }

    /** A read of the page asked at `askedAtMs` landed: it lists what his answered messages left open. */
    fun readPage(askedAtMs: Long) {
        if (inPlaceOf.values.none { !it.isReadOnPage && it.answeredAtMs != null && it.answeredAtMs < askedAtMs }) return
        inPlaceOf = inPlaceOf.mapValues { (_, one) ->
            if (one.answeredAtMs != null && one.answeredAtMs < askedAtMs) one.copy(isReadOnPage = true) else one
        }
    }

    /** A read of Life's thread asked at `askedAtMs` landed: with the page's own, every place knows how the draft ended. */
    fun readThread(askedAtMs: Long) {
        if (inPlaceOf.values.none { it.isReadOnPage }) return
        inPlaceOf = inPlaceOf.filterValues { !it.isReadOnPage || it.answeredAtMs == null || it.answeredAtMs >= askedAtMs }
    }

    private fun place(id: String, transform: (InPlace) -> InPlace) {
        inPlaceOf[id]?.let { inPlaceOf = inPlaceOf + (id to transform(it)) }
    }

    fun clearRefusal() { refusal = null }

    /** How many of `ref`'s messages the page currently shows. */
    fun landed(ref: String?): Int = ref?.let { landedByCard[it] } ?: 0

    /** The Sends drawn at the foot: some of their messages do not show yet. */
    val standing: List<Outgoing> get() = outgoing.filter { left(it).isNotEmpty() }

    /** The messages of `one` the page does not show yet: they stand in at the foot. */
    fun left(one: Outgoing): List<OwnerComposedMessage.Part> {
        var words = landed(one.ref)
        val files = one.ref?.let { landedFiles[it] }.orEmpty().toMutableList()
        return one.card.parts.filter { part ->
            // A captioned file comes with its words: until then, what landed is another copy of it.
            if (part.words.isNotEmpty() && words-- <= 0) return@filter true
            val isFileThere = part.file != null && files.remove(part.file.upload)
            part.words.isEmpty() && !isFileThere
        }
    }

    /** The Send standing before `id`, as its message will be (null: before what follows them all); one that failed never comes between. */
    fun sentBefore(id: String?): ChatMessage? = standing.takeWhile { it.id != id }.lastOrNull {
        (it.phase as? Phase.Ended)?.failure?.mayHaveHappened != false
    }?.let { pendingMessage(it.card.chat.description, it.sentAtMs) }

    /** Whether his bubble stood here for this message, its date line over it: the message takes their place at once. */
    fun stoodIn(message: ChatMessage): Boolean = message.sentByCard in stood

    /** Whether the draft that sent this message still stands: its date line waits, so nothing moves
     * from his tap to the last message (the owner, 30 Dec 2026), nor after it (`rested`). */
    fun holdsLine(message: ChatMessage): Boolean = standingFor(message) != null

    /** Whether messages of the same draft still stand under this one. */
    fun isMoreToLand(message: ChatMessage): Boolean = standingFor(message)?.let { !isAllLanded(it) } == true

    /** Whether every message of this sent draft shows: only its row is left. */
    fun isAllLanded(sent: ActiveDraftSend): Boolean = landed(sent.activeRef) >= sent.words.size

    private fun standingFor(message: ChatMessage): ActiveDraftSend? =
        message.sentByCard?.let { ref -> standIns.values.firstOrNull { it.activeRef == ref } }

    /** Every message of `ref` shows and Life ended the answer: its row rests. The page calls it a beat (`ROW_RESTS_MILLIS`) after. */
    fun settle(ref: String) {
        val sent = standIns[ref] ?: return
        if (sent.isRested || ref in answeringDrafts || !isAllLanded(sent)) return
        standIns = if (newestCard == sent.activeRef) standIns + (ref to sent.copy(isRested = true)) else standIns - ref
    }

    /** It did not go: nothing stands in for it. One at rest went, whatever becomes of another answer to its card. */
    private fun letGo(ref: String) {
        if (ref in activeDrafts) standIns = standIns - ref
    }

    /** Something new stands under what he sent, or he left: its row's room goes, its line opens. */
    fun endRest() {
        rested?.let { standIns = standIns - it.originalRef }
    }

    private fun takesPlace(id: String, of: Set<String>, card: OwnerComposedMessage) {
        inPlaceOf = inPlaceOf + (id to InPlace(of, card.shownWords))
        takesDraftRoom()
    }

    /** Submits now or holds behind the active send. `over`: the drafts it takes the place of, by ref. */
    suspend fun send(card: OwnerComposedMessage, id: String = UUID.randomUUID().toString(), over: Set<String> = emptySet()) {
        refusal = null
        if (over.isNotEmpty()) takesPlace(id, over, card)
        val one = Outgoing(id = id, card = card, sentAtMs = nowMs(), phase = Phase.Held)
        outgoing = outgoing + one
        launched += 1
        if (!isGoing) go(one.id)
    }

    /** Retries only on the owner's tap: uses the remainder card after a partial stopped run. */
    suspend fun tryAgain(id: String, over: Set<String> = emptySet()) {
        val one = outgoing.firstOrNull { it.id == id } ?: return
        val failure = (one.phase as? Phase.Ended)?.failure ?: return
        if (!failure.canTryAgain || isGoing) return
        if (over.isNotEmpty()) takesPlace(id, over, one.card)
        replace(id) { it.copy(sentAtMs = nowMs()) }
        go(id, after = failure)
    }

    /** His Delete of a Send that did not go: only this phone still held it. One that may have gone stays. */
    fun delete(id: String) {
        outgoing = outgoing.filterNot { it.id == id && (it.phase as? Phase.Ended)?.failure?.mayHaveHappened == false }
        if (inPlaceOf[id]?.isBack == true) inPlaceOf = inPlaceOf - id
    }

    /** Answers one of Life's drafts from the chat page (or card/matter when `shown == null`). Reuses `Answers` through `door`. */
    suspend fun answerDraft(
        answer: ChatAnswer,
        ref: String,
        shown: ChatPageDraft? = null,
        channel: String? = null,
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
            val draft = shown?.draft
            if (answer is ChatAnswer.Card && shown != null && draft != null && draft.isWordsOnly) {
                endRest()
                standIns = standIns + (ref to ActiveDraftSend(ref, ref, shown, draft.bubbleWords, sentAtMs = nowMs()))
            }
            val draftChannel = if (draft?.isMail == true) null else (channel ?: draft?.channel)
            val reach: () -> Boolean = when (answer) {
                is ChatAnswer.Card -> { { isDraftReachable(draftChannel) } }
                is ChatAnswer.SendsNothing -> isLifeReachable
            }
            val end = door.answerDraft(answer, reach)
            when (end) {
                is ChatAnswerEnd.Answered -> {
                    activeDrafts[ref]?.let { current ->
                        val updated = current.copy(activeRef = end.ref)
                        val delivery = DraftDelivery.of(end.state)
                        // A send that may have gone stays drawn as sent: never cleared, never offers Try again.
                        standIns = if (delivery == DraftDelivery.Sent || delivery is DraftDelivery.MayHaveGone) {
                            standIns + (ref to updated)
                        } else {
                            standIns - ref
                        }
                    }
                    dropShown()
                }
                is ChatAnswerEnd.NotAsked -> {
                    letGo(ref)
                    refusal = end.reason
                }
                ChatAnswerEnd.OutOfReach -> {
                    letGo(ref)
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

    /** Looks up a standing-in draft send by its original ref or its active ref. */
    fun activeDraft(ref: String): ActiveDraftSend? =
        activeDrafts[ref] ?: activeDrafts.values.firstOrNull { it.activeRef == ref }

    /** Stops waiting for Life's change: the old draft words stand. */
    fun stopChange(ref: String, cardVersion: String) {
        stoppedChanges[ref] = cardVersion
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
    ): DraftActivity {
        val ref = draft.requestForOwner
        val otherRef = originalRef?.takeIf { it != ref }
        val isAnswering = ref in answeringDrafts || (otherRef != null && otherRef in answeringDrafts)
        val isRevising = ref in revising || (otherRef != null && otherRef in revising)
        val sentChange = revising[ref] ?: fallbackSentChange
        val isChangeRedoing = sentChange != null || draft.revision?.state == RequestForOwner.Revision.State.REDOING
        val isRedrafting = !isChangeStopped(ref, draft.cardVersion) && isChangeRedoing
        return DraftActivity(
            isAnswering = isAnswering,
            isRedrafting = isRedrafting,
            isRevising = isRevising,
        )
    }

    /** Reach lost or leaving the page: returns every held send in order and drops completed draft stand-ins. */
    fun stopHolding() {
        standIns = standIns.filter { (ref, sent) -> sent.isRested || ref in answeringDrafts }
        returnHeld()
    }

    /** Every held send back to the composer: the one before it did not go. A draft's own bubbles are none of its business. */
    private fun returnHeld() {
        val held = outgoing.filter { it.phase == Phase.Held }
        if (held.isEmpty()) return
        val heldIds = held.mapTo(mutableSetOf()) { it.id }
        outgoing = outgoing.filterNot { it.id in heldIds }
        inPlaceOf = inPlaceOf - heldIds
        giveBack(held.map { it.card.returned })
    }

    /** Updates landed counts from the page's messages; a file without words counts only for a files-only send. */
    fun shown(messages: List<ChatMessage>) {
        val last = messages.lastOrNull()
        newestShown = last?.id
        if (keepsDraftRoom && last != null && !last.fromMe && last.id != roomSince) endDraftRoom()
        if (outgoing.isEmpty() && standIns.isEmpty()) return
        val filesOnly = outgoing.filter { it.card.words == listOf("") }.mapNotNull { it.ref }.toSet()
        val counts = mutableMapOf<String, Int>()
        val files = mutableMapOf<String, MutableList<String>>()
        val waiting = outgoing.mapNotNull { one -> one.ref?.let { it to one.card.draft.files.orEmpty().toMutableList() } }.toMap()
        val landed = mutableMapOf<String, String>()
        for (message in messages) {
            val ref = message.sentByCard ?: continue
            val open = waiting[ref] ?: mutableListOf()
            for (file in message.files) {
                // Its bytes say which one it is. Where they can't, the first still waiting stands for it, never lending
                // its picture.
                val same = open.firstOrNull { it.size != null && it.size == file.size }
                val mine = same ?: open.firstOrNull() ?: continue
                open.remove(mine)
                files.getOrPut(ref) { mutableListOf() } += mine.upload
                val sent = outgoing.firstOrNull { it.ref == ref }?.card?.draft?.files.orEmpty()
                val isSure = same != null && sent.all { it.upload == mine.upload || it.size != mine.size }
                if (isSure) file.token?.let { landed[it] = mine.upload }
            }
            val hasWords = message.text.isNotBlank()
            if (hasWords || (ref in filesOnly && message.files.isNotEmpty())) {
                counts[ref] = (counts[ref] ?: 0) + 1
            }
        }
        uploads = landed
        newestCard = messages.lastOrNull()?.sentByCard
        if (rested?.activeRef != newestCard) endRest()
        shown(counts, files)
    }

    /** Updates landed counts directly (tests / fast path). */
    fun shown(byCards: Map<String, Int>, files: Map<String, List<String>> = emptyMap()) {
        landedByCard = byCards
        landedFiles = files
        dropShown()
    }

    private fun dropShown() {
        stood += outgoing.mapNotNull { it.ref } + activeDrafts.values.map { it.activeRef }
        // One Life could not confirm went once all of it shows.
        outgoing = outgoing.filterNot { one ->
            val went = when (val phase = one.phase) {
                Phase.Sent -> true
                is Phase.Ended -> DraftDelivery.of(ActionState.Failed(phase.failure)) is DraftDelivery.MayHaveGone
                Phase.Held, Phase.Going -> false
            }
            went && left(one).isEmpty()
        }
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
        place(id) { InPlace(it.drafts, it.words) }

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
                // Anything that went, or may have, withdrew them in Life.
                val isNothingSent = delivery == DraftDelivery.NotSent && failed != null
                place(id) { InPlace(it.drafts, it.words, isBack = isNothingSent, answeredAtMs = if (isNothingSent) null else nowMs()) }
                when {
                    delivery == DraftDelivery.Sent -> {
                        replace(id) { it.copy(phase = Phase.Sent) }
                        dropShown()
                        outgoing.firstOrNull { it.phase == Phase.Held }?.let { go(it.id) }
                    }
                    delivery is DraftDelivery.MayHaveGone -> {
                        val failure = (failed ?: ActionFailure(
                            reason = "It wasn’t confirmed",
                            isRetryAllowed = false,
                            mayHaveHappened = true,
                        )).copy(isRetryAllowed = false, mayHaveHappened = true)
                        replace(id) { it.copy(phase = Phase.Ended(failure)) }
                        returnHeld()
                    }
                    else -> {
                        val failure = failed ?: ActionFailure(
                            reason = "It wasn’t confirmed",
                            isRetryAllowed = false,
                            mayHaveHappened = true,
                        )
                        replace(id) { it.copy(phase = Phase.Ended(failure)) }
                        returnHeld()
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
        inPlaceOf = inPlaceOf - ids
        giveBack(back.map { it.card.returned })
    }

    companion object {
        /** A typed card lapses 1 h after it was asked (`onSilence: drop`). */
        const val LAPSE_MILLIS = 3_600_000L

        /** Long enough to see Send's tick before the row closes. */
        const val ROW_RESTS_MILLIS = 700L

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
