package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.Option.Role
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import java.time.Instant

/** Where a draft's answers stand, the one state machine every surface shares. */
sealed interface DraftBarState {
    /** Life writes its first words. */
    data object Writing : DraftBarState
    /** Every answer; `failure` says why his last tap that sends nothing did not go. */
    data class Open(val failure: String? = null) : DraftBarState
    /** Nothing went, or not the rest: why, and Try again in Send's place. `automationTarget`: the Mac app Life must be allowed to use first. */
    data class NotSent(val why: String, val automationTarget: AnswerResult.AutomationTarget? = null) : DraftBarState
    data object Redrafting : DraftBarState
    data class Later(val until: Instant?) : DraftBarState
    /** He approved it and it goes at its time: Cancel, or Send now. `failure`: why his Cancel did not go through. */
    data class Scheduled(val at: Instant, val isCancelling: Boolean = false, val failure: String? = null) : DraftBarState
    /** His tap on an answer that sends nothing, under way. */
    data class Busy(val option: String) : DraftBarState
    data object Sending : DraftBarState
    data object Done : DraftBarState
    /** His Send may have gone: never a second one, only looking in its app. */
    data object MayHaveGone : DraftBarState

    enum class Control { STOP, DISCARD, EDIT, CHANGE, SEND, TRY_AGAIN, CHECK, UNSCHEDULE, SEND_NOW }

    /** What the row under the draft offers, in order. */
    val controls: List<Control> get() = when (this) {
        Writing, Redrafting -> listOf(Control.STOP)
        is Open, is Busy -> listOf(Control.DISCARD, Control.EDIT, Control.CHANGE, Control.SEND)
        is NotSent -> listOf(Control.DISCARD, Control.EDIT, Control.CHANGE, Control.TRY_AGAIN)
        MayHaveGone -> listOf(Control.CHECK)
        is Scheduled -> listOf(Control.UNSCHEDULE, Control.SEND_NOW)
        is Later, Sending, Done -> emptyList()
    }

    companion object {
        /** `tapped`: the option he tapped (null: none yet); `send`: the card's outgoing option; `action`: its answer; `notSent`: his last Send as Life holds it. */
        fun of(
            action: ActionState, tapped: String?, send: String?, isRedrafting: Boolean, laterUntil: Instant? = null,
            isAnswerable: Boolean = true, notSent: RequestForOwner.NotSent? = null,
            scheduledFor: Instant? = null,
        ): DraftBarState {
            val isCancel = tapped == AnswerRequest.UNSCHEDULE_TAP
            if (isCancel && scheduledFor != null) return when (action) {
                ActionState.Idle, is ActionState.Running -> Scheduled(scheduledFor, isCancelling = true)
                is ActionState.Succeeded -> Open()
                is ActionState.Failed -> Scheduled(scheduledFor, failure = action.failure.reason)
            }
            // Cancelled, and Life's read says so: his tap has nothing more to say.
            if (tapped == null || isCancel) return when {
                scheduledFor != null -> Scheduled(scheduledFor)
                laterUntil != null -> Later(laterUntil)
                !isAnswerable -> Done
                isRedrafting -> Redrafting
                notSent == null || notSent.wrote != null -> Open()
                else -> if (notSent.canRetry) NotSent(notSent.line, notSent.automationTarget?.known) else Open(notSent.line)
            }
            val isSend = tapped == send
            val delivery = DraftDelivery.of(action)
            return when (action) {
                ActionState.Idle, is ActionState.Running -> when {
                    isSend && delivery == DraftDelivery.Sent -> Done
                    isSend -> Sending
                    else -> Busy(tapped)
                }
                is ActionState.Succeeded -> when {
                    isSend -> action.result?.scheduledFor?.let { Scheduled(it) } ?: if (delivery == DraftDelivery.Sent) Done else MayHaveGone
                    tapped == AnswerRequest.LATER -> Later(laterUntil)
                    else -> Done
                }
                is ActionState.Failed -> when {
                    isSend && delivery == DraftDelivery.Sent -> Done
                    isSend && delivery is DraftDelivery.MayHaveGone -> MayHaveGone
                    // Someone wrote first: the card says who (`blockedBy`), with every answer.
                    isSend && action.failure.wrote != null && action.failure.stopped == null -> Open()
                    // The same tap could not work (the draft changed): why, over every answer, as for Life's own record.
                    isSend && (action.failure.canTryAgain || action.failure.stopped != null) -> NotSent(action.failure.reason, action.failure.automationToAllow)
                    else -> Open(action.failure.reason)
                }
            }
        }
    }
}

/** What changed in a draft between his tap on Send, which Life refused, and the draft as it reads now: said where the
 * failure stood, and the next tap sends this one. */
fun draftChangedLine(old: Draft?, new: Draft?, isTimeChanged: Boolean): String {
    val changed = listOf(
        "The message" to (old?.bubbleWords != new?.bubbleWords || old?.reaction != new?.reaction || old?.subject != new?.subject),
        "The files" to (old?.files != new?.files),
        "The recipient" to (old?.to != new?.to || old?.cc != new?.cc || old?.channel != new?.channel),
        "The time" to isTimeChanged,
    ).filter { it.second }.map { it.first }
    if (changed.isEmpty()) return "Check this draft, then send."
    return "${changed.singleOrNull() ?: "This draft"} changed. Check it, then send."
}

/** A draft card's answers, picked by each option's role and marks, never by its words. */
class DraftAnswers(options: List<Option>, private val askAgainAt: Instant? = null, val isDebt: Boolean = false) {
    val send: Option? = options.firstOrNull { it.outgoing && it.takes == null }
    val discard: Option? = options.firstOrNull { it.isDiscard && !it.outgoing }
    /** Life's "No reply needed". */
    val closes: Option? = options.firstOrNull { it.isNoReplyNeeded(true) && it.id != discard?.id }
    /** The other one-tap answers that send nothing, in the card's order. */
    val others: List<Option> = options.filter {
        it.id !in setOfNotNull(send?.id, discard?.id, closes?.id) && !it.isPutOff && !it.isOverflowMenuAction(true) &&
            !it.outgoing && it.takes == null && !(it.role == Role.NOT_YET && (it.askAgainAt ?: askAgainAt) == null)
    }
    /** What ••• holds besides. */
    val menu: List<Option> = overflowMenuOptions(options.filter { it.id != discard?.id }, isDraft = true)
    /** When a one-tap Later brings it back; null: no Later, since Life names the time and the phone never picks one. */
    val laterAt: Instant? = options.firstOrNull { it.isPutOff }?.askAgainAt ?: askAgainAt
    val hasLater: Boolean get() = laterAt != null
    /** Every answer but Later, in the order a card draws them: Send, the asker's own, what the iPhone keeps in •••, Discard. */
    val inOrder: List<Option> get() = (listOfNotNull(send) + others + menu + listOfNotNull(discard)).distinctBy { it.id }

    fun isDrop(option: Option): Boolean = option.id != closes?.id && option.isDrop(true)
    fun effect(option: Option, now: Instant, clock: HisClock): String? =
        effect(option, option.id == closes?.id, isDrop(option), isDebt, null, askAgainAt, now, clock)
    fun laterEffect(now: Instant, clock: HisClock): String? = laterAt?.let { clock.back(it, now) }

    companion object {
        fun answer(option: Option, ref: String, cardVersion: String) = AnswerRequest(ref, listOf(option.id), cardVersion)
    }
}

/** One draft card of a chat page, whole (`read_messaging_chat_page`'s `drafts[]`): the card every other surface shows. */
@Serializable data class DraftCard(
    val requestForOwner: String,
    val cardVersion: String,
    val at: WireInstant? = null,
    val title: String? = null,
    val question: String? = null,
    val context: String? = null,
    val deadline: WireInstant? = null,
    val matter: String? = null,
    val multiSelect: Boolean = false,
    val notSent: String? = null,
    val options: List<Option> = emptyList(),
    val remainderOf: String? = null,
    val handEditedAt: String? = null,
    val bubblesByOwner: List<Int> = emptyList(),
    val laterUntil: WireInstant? = null,
    val askAgainAt: WireInstant? = null,
    /** The draft as stored; null when this app cannot read it: then nothing here sends it. */
    @Serializable(with = DraftReader::class) val draft: Draft? = null,
    val edits: List<String> = emptyList(),
    val revision: RequestForOwner.Revision? = null,
    /** Life's own rule for whether his change can go to its asker. */
    val isRevisable: Boolean = false,
    val isRecipientGuessed: Boolean = false,
    val isPayment: Boolean = false,
) {
    val canRevise: Boolean get() = isRevisable && draft != null && revision?.state != RequestForOwner.Revision.State.REDOING

    /** His newest change first: `sent`, his words still on their way, then Life's `revision`. */
    fun change(sent: String?): DraftChange? = sent?.let { DraftChange(it, DraftChange.State.REDOING) } ?: revision?.change

    companion object {
        /** Its newer fields are read one by one: one in a shape this app does not know is none, never a failed page. */
        private val TOLERANT = setOf("draft", "edits", "revision", "isRevisable", "isRecipientGuessed", "isPayment")

        fun of(o: JsonObject): DraftCard = wireJson.decodeFromJsonElement<DraftCard>(JsonObject(o - TOLERANT)).copy(
            draft = o["draft"]?.let { runCatching { wireJson.decodeFromJsonElement(DraftReader, it) }.getOrNull() },
            edits = o.orNull("edits") ?: emptyList(), revision = o.orNull("revision"), isRevisable = o.orNull("isRevisable") ?: false,
            isRecipientGuessed = o.orNull("isRecipientGuessed") ?: false, isPayment = o.orNull("isPayment") ?: false,
        )
    }
}
