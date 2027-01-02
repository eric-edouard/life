package com.ericedouard.life.messaging

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CHECK_WHO_FIRST
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.thread.LiveAnswer
import com.ericedouard.life.thread.ThreadEntry

/**
 * Pure rules for "Draft a reply" (`DraftReply.swift`) and chat-page draft slots/bars (`ChatPageSends.swift`).
 * Keeps all rules testable on the JVM without Compose or Android `Context`.
 */
object DraftReply {
    /** How long an answered ask waits for its draft to show on the page before letting go. */
    const val LANDING_TIMEOUT_MILLIS = 4_000L

    /** The draft Life is writing right now, as its bubble shows it. */
    data class Writing(
        /** The bubble's own id, which the draft keeps (`ChatSends.slotOfAsk`). */
        val id: String,
        /** The network it goes through; null when unknown. */
        val channel: String?,
        val step: String,
    )

    /** The page's drafts excluding any version the owner discarded (`Discards.gone`) and any his own message took the
     * place of (`ChatSends.replaced`), out from his tap. */
    fun openDrafts(drafts: List<ChatPageDraft>, gone: Map<String, AnswerRequest>, replaced: Set<String>): List<ChatPageDraft> =
        drafts.filterNot { it.isDiscarded(gone) || it.requestForOwner in replaced }

    /** Those that still wait on him: one he scheduled goes by itself, and what he types never takes its place. */
    fun waitingDrafts(openDrafts: List<ChatPageDraft>): List<ChatPageDraft> = openDrafts.filter { it.scheduledFor == null }

    /** The drafts his message `card` takes the place of, by ref: Life withdraws each once it goes. `ask`: the draft whose
     * own page he wrote it on, where the chat's drafts may not be read yet. */
    fun replacedBy(card: OwnerComposedMessage, openDrafts: List<ChatPageDraft>, ask: RequestThreadItem? = null): Set<String> {
        if (card.draft.replacesMessage != null || card.draft.reaction != null) return emptySet()
        fun isReplaced(draft: Draft?) = draft != null && draft.isNewMessage && draft.channel == card.draft.channel
        return waitingDrafts(openDrafts).filter { isReplaced(it.draft) }.mapTo(mutableSetOf()) { it.requestForOwner }
            .apply { ask?.takeIf { it.isAnswerable && isReplaced(it.draft) }?.let { add(it.ref) } }
    }

    /**
     * True when there is a draft the owner has not dealt with: not actively sending, not already handled as a late
     * post-Stop arrival.
     */
    fun hasWaitingDraft(openDrafts: List<ChatPageDraft>, sends: ChatSends): Boolean =
        waitingDrafts(openDrafts).any { draft ->
            sends.activeDraft(draft.requestForOwner) == null && draft.requestForOwner !in sends.lateDrafts
        }

    /** Chat ref Life can draft a reply for right now; null when a draft is open, something is outgoing, or page isn't at newest. */
    fun chat(
        target: ChatPageTarget,
        newest: ChatMessage?,
        hasLater: Boolean,
        openDrafts: List<ChatPageDraft>,
        hasOutgoing: Boolean,
    ): ChatRef? = DraftReplyAsk.chatRef(
        target = target,
        newest = newest,
        hasLater = hasLater,
        hasDraft = waitingDrafts(openDrafts).isNotEmpty(),
        hasOutgoing = hasOutgoing,
    )

    /**
     * Finds the thread entry for this chat's draft ask: the one `draftAskID` names, else the last matching in-flight
     * "Draft a reply" ask on this chat that the page has not already ended.
     */
    fun findEntry(
        entries: List<ThreadEntry>,
        draftAskID: String?,
        target: ChatPageTarget,
        newest: ChatMessage?,
        endedAsks: Set<String>,
    ): ThreadEntry? {
        if (draftAskID != null) return entries.firstOrNull { it.id == draftAskID }
        val open = target.chatRef?.description ?: newest?.chat ?: return null
        return entries.lastOrNull { entry ->
            entry.words == DraftReplyAsk.WORDS &&
                entry.screen?.tab == DraftReplyAsk.TAB &&
                entry.screen.open == open &&
                isUnderWay(entry) &&
                entry.id !in endedAsks
        }
    }

    fun isUnderWay(entry: ThreadEntry): Boolean =
        entry.phase == ThreadEntry.Phase.Sending ||
            entry.phase == ThreadEntry.Phase.Waiting ||
            entry.handed.any { it.running }

    /** Answered and waiting for its draft card to appear on the page. */
    fun isLanding(entry: ThreadEntry?): Boolean =
        entry != null && entry.phase == ThreadEntry.Phase.Answered && !isUnderWay(entry)

    /** Under way or answered-and-landing. */
    fun isDrafting(entry: ThreadEntry?): Boolean =
        entry != null && (isUnderWay(entry) || entry.phase == ThreadEntry.Phase.Answered)

    /** What the writing bubble shows; null once Life is no longer drafting. */
    fun writing(
        entry: ThreadEntry?,
        target: ChatPageTarget,
        newest: ChatMessage?,
        live: LiveAnswer?,
        isOffline: Boolean = false,
    ): Writing? {
        if (!isDrafting(entry) || entry == null) return null
        val channel = (target.chatRef ?: newest?.chat?.let(ChatRef::parse))?.source
        return Writing(
            id = ChatSends.slotOfAsk(entry.id),
            channel = channel,
            step = stepOf(entry, live, isOffline),
        )
    }

    /** Life's step text. Never says "Sending…", which would read as the owner's message leaving. */
    fun stepOf(entry: ThreadEntry, live: LiveAnswer?, isOffline: Boolean = false): String {
        if (entry.phase == ThreadEntry.Phase.Waiting) return "Waiting for your computer…"
        if (live == null) return "Thinking…"
        if (isOffline) return "Offline"
        return when (live.stage) {
            LiveAnswer.Stage.Queued -> "Queued…"
            LiveAnswer.Stage.Reconnecting -> "Reconnecting…"
            LiveAnswer.Stage.Sending, LiveAnswer.Stage.Received -> "Thinking…"
            LiveAnswer.Stage.Thinking -> {
                val step = live.step ?: return "Thinking…"
                if (step.what.isEmpty()) step.verb else "${step.verb} ${step.what}"
            }
        }
    }

    fun failure(entry: ThreadEntry?): String? =
        entry?.takeIf { it.phase == ThreadEntry.Phase.Failed }?.failure
}

/** Whether the owner discarded this exact version of `ChatPageDraft` (`Discards.gone`). */
fun ChatPageDraft.isDiscarded(gone: Map<String, AnswerRequest>): Boolean {
    val request = gone[requestForOwner] ?: return false
    return request.cardVersion == cardVersion &&
        options.any { it.isDiscard && request.options == listOf(it.id) }
}

/** Whether Life asks who this draft goes to. A guess on no open matter, or one he said he doesn't care about, is asked by
 * nobody: his Send names it instead. Until its card is read, it counts as asked. */
val RequestThreadItem?.asksWho: Boolean get() = this?.card?.isRecipientGuessed ?: true

/** Projects a chat-page draft card into `RequestForOwner` so `DraftBlock` and `Discards` reuse the exact same model. */
fun ChatPageDraft.toRequestForOwner(chatName: String): RequestForOwner = RequestForOwner(
    ref = requestForOwner,
    cardVersion = cardVersion,
    group = RequestForOwnerGroup.YOUR_MOVE,
    title = title ?: chatName,
    question = question.orEmpty(),
    asker = "life",
    at = at,
    askAgainAt = askAgainAt,
    deadline = deadline,
    context = context,
    draft = draft,
    options = options,
    clips = emptyList(),
    likelyPeople = emptyList(),
    links = emptyList(),
    edits = edits,
    revision = revision,
    multiSelect = multiSelect,
    handEditedAt = handEditedAt,
    bubblesByOwner = bubblesByOwner,
    laterUntil = laterUntil,
    sendAt = sendAt,
    scheduledFor = scheduledFor,
    reviewFiles = reviewFiles,
)

/** One draft slot at the foot of a chat page (`ChatPageSends.swift` `Slot`). */
data class DraftFootSlot(
    val id: String,
    val writing: DraftReply.Writing? = null,
    val draft: ChatPageDraft? = null,
    val active: ChatSends.ActiveDraftSend? = null,
    /** Every message of it shows, and nothing came after them (`ChatSends.rested`). */
    val isRested: Boolean = false,
)

/**
 * Ordered draft slots at the chat's foot: active sends whose draft left the page first, then open drafts (keeping
 * their stand-in bubble if sending/sent), then the writing bubble until its draft takes its slot.
 */
fun draftFootSlots(
    openDrafts: List<ChatPageDraft>,
    sends: ChatSends,
    writing: DraftReply.Writing?,
): List<DraftFootSlot> {
    val active = sends.activeDrafts.values.sortedBy { it.originalRef }
    val gone = active.filter { sent ->
        openDrafts.none { it.requestForOwner == sent.originalRef || it.requestForOwner == sent.activeRef }
    }
    val slots = mutableListOf<DraftFootSlot>()
    for (sent in gone) {
        slots += DraftFootSlot(
            id = sends.slot(sent.originalRef, openDrafts),
            draft = sent.draft,
            active = sent,
        )
    }
    for (draft in openDrafts) {
        val sent = sends.activeDraft(draft.requestForOwner)
        slots += DraftFootSlot(
            id = sends.slot(sent?.originalRef ?: draft.requestForOwner, openDrafts),
            draft = sent?.draft ?: draft,
            active = sent,
        )
    }
    if (writing != null && openDrafts.none { sends.slot(it.requestForOwner, openDrafts) == writing.id }) {
        slots += DraftFootSlot(id = writing.id, writing = writing)
    }
    val rested = sends.rested
    if (rested != null && slots.isEmpty() && sends.standing.isEmpty()) {
        slots += DraftFootSlot(id = sends.slot(rested.originalRef, openDrafts), draft = rested.draft, active = rested, isRested = true)
    }
    return slots
}

/**
 * Whether a chat-page draft's Send may go right now, or why it waits (`DraftCard.whyNotSend` + `RequestForOwner.whyNotSend`).
 * Mail checks Life reach only; chats check both Life and their own network. `isWhoAsked`: Life asks who a guess is (`asksWho`).
 */
fun ChatPageDraft.whyNotSend(
    drawnFields: Set<String>,
    isLifeOutOfReach: Boolean,
    sendsFromHere: Boolean?,
    networks: List<ListedNetwork>?,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
    outOfReachReason: OutOfReachReason? = null,
    isWhoAsked: Boolean = true,
): String? {
    val stored = draft ?: return "Review and send on your computer"
    if (reviewFiles.isNotEmpty()) {
        val sendOption = options.firstOrNull { it.outgoing }
        if (sendOption != null) {
            val asCard = toRequestForOwner("")
            asCard.unavailableProofReason(sendOption.id, failedReviewFileIDs)?.let { return it }
            if (asCard.isProofBlocked(sendOption, failedReviewFileIDs, loadedReviewFileIDs)) {
                return "Loading attached files…"
            }
        }
    }
    if (stored.sendBlocked != null) return null
    if (isLifeOutOfReach) return (outOfReachReason ?: OutOfReachReason.NotAnswering).draftBlockedLine
    if (revision?.state == RequestForOwner.Revision.State.REDOING) return "Life is changing it. Send waits for the new words."
    if (isRecipientGuessed && isWhoAsked) return CHECK_WHO_FIRST
    if (!stored.isShownWhole(drawnFields)) return "Review and send on your computer"
    val channel = if (stored.isMail) null else stored.channel
    if (!MessagingReach.canSendDraft(isLifeOutOfReach, sendsFromHere, networks, channel)) {
        if (sendsFromHere == false) return PAIR_AGAIN_TO_SEND
        val listed = networks?.firstOrNull { it.source == channel }
        val why = listed?.why?.trim()?.takeIf { it.isNotEmpty() }
        return why?.let { if (it.endsWith(".")) it else "$it." }
            ?: "${NetworkName.of(channel)} isn’t connected."
    }
    return null
}

/** True when `draft`'s exact version may already have gone, so Send / Try again MUST stay hidden even after reopen. */
fun isDraftUnsure(
    draft: ChatPageDraft,
    action: ActionState,
    actionRef: String,
    unsureSends: Map<String, UnsureSend>,
): Boolean {
    if (unsureSends[draft.requestForOwner]?.cardVersion == draft.cardVersion) return true
    if (unsureSends[actionRef]?.cardVersion == draft.cardVersion) return true
    return DraftDelivery.of(action) is DraftDelivery.MayHaveGone
}

/** Computes the `DraftBarState` for one chat-page slot (active stand-in, writing, or open draft). */
fun chatDraftBarState(
    slot: DraftFootSlot,
    action: ActionState,
    tappedOption: String?,
    sendOptionId: String?,
    sends: ChatSends,
    isUnsure: Boolean = false,
): DraftBarState {
    if (slot.writing != null && slot.draft == null) return DraftBarState.Writing
    val draft = slot.draft ?: return DraftBarState.Done
    if (isUnsure) return DraftBarState.MayHaveGone
    if (slot.active != null) {
        return when (DraftDelivery.of(action)) {
            DraftDelivery.Sent -> DraftBarState.Done
            is DraftDelivery.MayHaveGone -> DraftBarState.MayHaveGone
            DraftDelivery.NotSent, is DraftDelivery.Handed, is DraftDelivery.PartlySent -> DraftBarState.Sending
        }
    }
    val isRedrafting = sends.draftActivity(draft).isRedrafting
    return DraftBarState.of(
        action = action,
        tapped = tappedOption,
        send = sendOptionId,
        isRedrafting = isRedrafting,
        laterUntil = draft.laterUntil,
        isAnswerable = true,
        notSent = draft.failedSend,
        scheduledFor = draft.scheduledFor,
    )
}

/** Retries an outgoing draft answer after a failed state (`AnswerRequest.retried`). */
fun AnswerRequest.retriedAfter(state: ActionState): AnswerRequest {
    val failed = state as? ActionState.Failed ?: return this
    return if (failed.failure.stopped?.remainder != null) {
        copy(ref = failed.failure.stopped.remainder, cardVersion = failed.failure.stopped.remainderCardVersion ?: cardVersion)
    } else this
}
