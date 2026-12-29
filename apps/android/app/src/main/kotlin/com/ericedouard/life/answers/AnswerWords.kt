package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DoneSeen
import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.Option.Role
import java.time.Instant

/** Where a draft he sent stands, from proof only: each message as it is handed over and confirmed, then Life's answer.
 * A bubble turns solid only when confirmed; confirmed bubbles stay solid however it ends. Never "delivered". */
sealed interface DraftDelivery {
    data object NotSent : DraftDelivery
    data object Sent : DraftDelivery
    /** Unconfirmed end; the first `confirmed` messages were proved sent and stay solid. */
    data class MayHaveGone(val confirmed: Int = 0) : DraftDelivery
    /** The first `bubbles` were handed to the app and `confirmed` were proved sent; only confirmed ones are solid. */
    data class Handed(val bubbles: Int, val confirmed: Int = 0) : DraftDelivery
    /** The first `sent` of `of` went; the rest surely did not. */
    data class PartlySent(val sent: Int, val of: Int) : DraftDelivery

    /** Shifts a remainder send's delivery by `priorConfirmed` bubbles already confirmed on earlier attempts. */
    fun offset(priorConfirmed: Int): DraftDelivery {
        if (priorConfirmed <= 0) return this
        return when (this) {
            NotSent -> Handed(priorConfirmed, priorConfirmed)
            Sent -> Sent
            is MayHaveGone -> MayHaveGone(priorConfirmed + confirmed)
            is Handed -> Handed(priorConfirmed + bubbles, priorConfirmed + confirmed)
            is PartlySent -> PartlySent(priorConfirmed + sent, priorConfirmed + of)
        }
    }

    /** Whether message `i` (from 0) is still a draft (dashed): solid only when `i < confirmed` or `Sent`. */
    fun isDrafted(i: Int): Boolean = when (this) {
        NotSent -> true
        is Handed -> i >= confirmed
        is PartlySent -> i >= sent
        is MayHaveGone -> i >= confirmed
        Sent -> false
    }

    /** What TalkBack says message `i` (from 0) is: "sent" only of one its network has. */
    fun spoken(i: Int): String = when {
        !isDrafted(i) -> "Sent"
        this is MayHaveGone -> "May have gone"
        this is Handed && i < bubbles -> "Sending"
        else -> "Draft"
    }

    /** A send that ended, in one word: the same on its card and in its notification. */
    val word: String get() = when (this) {
        Sent -> "Sent."
        is MayHaveGone -> "May have gone."
        is PartlySent -> "$sent of $of sent."
        NotSent, is Handed -> "Not sent."
    }

    companion object {
        fun of(state: ActionState, isTapMayBeLost: Boolean = false): DraftDelivery {
            // A run's `handed` and `confirmed` are each one step, holding their latest message's.
            val confirmedStep = state.steps.firstOrNull { it.id == "confirmed" && it.passedAt != null }
            // `confirmed` names its `part` of `of`; a one-message send names none.
            val isAllConfirmed = confirmedStep != null && confirmedStep.detail["part"] == confirmedStep.detail["of"]
            val done = if (confirmedStep == null) 0 else confirmedStep.detail["part"]?.toIntOrNull() ?: 1
            return when (state) {
                is ActionState.Succeeded -> if (state.result?.isSent == true) Sent else NotSent
                is ActionState.Failed -> {
                    val stopped = state.failure.stopped
                    when {
                        stopped != null -> if (stopped.remainder == null) MayHaveGone(stopped.sent) else PartlySent(stopped.sent, stopped.of)
                        isAllConfirmed -> Sent
                        state.failure.mayBeLost || (state.failure.isSameTap && isTapMayBeLost) -> MayHaveGone(done)
                        // Handed over, then no word or an error of Life's: never "not sent". Its own "not sent" is no error.
                        state.steps.any { it.id == "handed" && it.passedAt != null } &&
                            (state.failure.isSameTap || state.failure.kind == CallError.REFUSED) -> MayHaveGone(done)
                        else -> NotSent
                    }
                }
                ActionState.Idle, is ActionState.Running -> {
                    val handedAt = state.steps.firstOrNull { it.id == "handed" }?.passedAt
                    val isNextHanded = handedAt != null && handedAt > (confirmedStep?.passedAt ?: Instant.MIN)
                    val bubbles = done + if (isNextHanded) 1 else 0
                    if (isAllConfirmed) Sent else if (bubbles > 0) Handed(bubbles, done) else NotSent
                }
            }
        }
    }
}

/** What his answer did, as the card says it until Life's next read: Life's own words first, the phone's only where Life
 * gave none. */
data class AnswerOutcome(val state: State, val line: String) {
    enum class State { LOOKING, SETTLED, WAITING_ON_SOMEONE, LATER }

    companion object {
        /** Null while the answer is running or ended with nothing to say in the header. */
        fun of(
            action: ActionState, option: Option?, needs: List<Need>, doneSeenBy: DoneSeenBy? = null, now: Instant? = null, clock: HisClock,
        ): AnswerOutcome? {
            if (action.isRunning) return null
            val result = action.result ?: return null
            if (result.doneSeen?.state != DoneSeen.State.SEEN) when (result.computerHandoff?.state) {
                ComputerHandoff.State.PENDING -> return AnswerOutcome(State.LOOKING, result.doneSeen?.line ?: "Waiting for your computer…")
                ComputerHandoff.State.SHOWN -> return AnswerOutcome(State.WAITING_ON_SOMEONE, result.doneSeen?.line ?: "Shown on your computer")
                else -> {}
            }
            of(result.changed?.added, result.doneSeen, needs)?.let { return it }
            // Life's own return time, which can differ from the one shown before the tap.
            val changed = result.changed ?: return null
            val isPutOff = changed.answer == AnswerRequest.LATER || changed.answer == "not-yet" || option?.role == Role.NOT_YET
            return changed.askAgainLine(clock, now)?.takeIf { isPutOff }?.let { AnswerOutcome(State.LATER, it.removeSuffix(".")) }
        }

        /** The live answer's outcome while there is one, else the closed card's. */
        fun shown(live: AnswerOutcome?, ask: RequestThreadItem): AnswerOutcome? = live ?: of(ask.closed, ask.asked)

        /** A closed card's outcome as Life's read keeps it. It is never still looking, so only a step seen done or an admin run carries over. */
        fun of(closed: RequestThreadItem.Closed?, asked: RequestForOwner?): AnswerOutcome? {
            if (closed?.withdrawn != null) return null
            runOutcome(closed, asked)?.let { return it }
            return of(closed?.added, asked?.doneSeen?.takeIf { it.state == DoneSeen.State.SEEN }, asked?.needs.orEmpty())
        }

        private fun runOutcome(closed: RequestThreadItem.Closed?, asked: RequestForOwner?): AnswerOutcome? {
            val picked = closed?.answer?.options.orEmpty()
            if (closed?.options?.any { it.runsAdmin && it.id in picked } != true) return null
            val computer = asked?.needs?.firstNotNullOfOrNull { it.adminCommand }?.computer ?: "your computer"
            val ran = closed.ran ?: return AnswerOutcome(State.LOOKING, "Running on $computer")
            return when (ran.result) {
                RequestThreadItem.Closed.Ran.Result.DONE -> AnswerOutcome(State.SETTLED, "Done on $computer")
                RequestThreadItem.Closed.Ran.Result.FAILED -> trouble("It ended with an error", ran.lastLine?.wordsOrNull())
                RequestThreadItem.Closed.Ran.Result.NOTHING -> trouble("Nothing ran", ran.error?.wordsOrNull())
                RequestThreadItem.Closed.Ran.Result.UNKNOWN -> trouble("No result yet", "It may still be running, or Life stopped")
            }
        }

        private fun trouble(title: String, detail: String?): AnswerOutcome =
            AnswerOutcome(State.WAITING_ON_SOMEONE, listOfNotNull(title, detail).joinToString(": "))

        private fun of(added: AnswerResult.Outcome?, doneSeen: DoneSeen?, needs: List<Need>): AnswerOutcome? {
            if (added != null && added.error == null && added.eventId != null) {
                val popups = added.popupsConfirmed?.let { if (it) "Popups set" else "Check popups in Calendar" }
                val event = needs.firstOrNull { it.kind == Need.Kind.EVENT }?.line
                return AnswerOutcome(State.SETTLED, listOfNotNull("In your calendar", event, popups).joinToString(" · "))
            }
            return when (doneSeen?.state) {
                DoneSeen.State.LOOKING -> AnswerOutcome(State.LOOKING, doneSeen.line ?: "Looking…")
                DoneSeen.State.SEEN -> AnswerOutcome(State.SETTLED, doneSeen.line ?: "Seen")
                DoneSeen.State.NOT_FOUND -> AnswerOutcome(State.WAITING_ON_SOMEONE, doneSeen.line ?: "Not seen yet. I look again")
                DoneSeen.State.MAYBE -> AnswerOutcome(State.WAITING_ON_SOMEONE, doneSeen.line ?: "Is this your transfer? Tap I’ve paid")
                DoneSeen.State.UNKNOWN, null -> null
            }
        }
    }
}

/** What an answer that ended says back; `isDone` only on Life's word that it did as he asked. */
data class HeldWords(val words: String, val isDone: Boolean)

/** Life's reason when the answer failed or did not do all he asked, the day it comes back, else `label`; null while it
 * runs. Not for a send: `sendOutcome`. */
fun ActionState.heldAnswerWords(label: String, clock: HisClock): HeldWords? = when (this) {
    ActionState.Idle, is ActionState.Running -> null
    is ActionState.Failed -> HeldWords(failure.reason, isDone = false)
    is ActionState.Succeeded -> {
        val changed = result?.changed
        val error = changed?.ended?.error ?: changed?.added?.error
        val start = result?.start?.state
        when {
            error != null -> HeldWords("Your answer was recorded. $error", isDone = false)
            start == AgentChangeResult.State.NOT_STARTED -> HeldWords("Life has your answer, but the work did not start.", isDone = false)
            start == AgentChangeResult.State.UNCONFIRMED || start == AgentChangeResult.State.UNKNOWN ->
                HeldWords("Life has your answer, but the work is not confirmed as started.", isDone = false)
            else -> HeldWords(changed?.askAgainLine(clock) ?: label, isDone = true)
        }
    }
}

/** The word and the line of an answer's end, for its card and its notification. */
data class SaidOutcome(val word: String, val line: String)

fun ActionState.notificationOutcome(card: RequestForOwner, request: AnswerRequest, clock: HisClock): SaidOutcome {
    if (card.isSend(request)) return sendOutcome(card.draft?.to, card.title, card.draft?.channel)
    val outcome = AnswerOutcome.of(this, card.picked(request).firstOrNull(), card.needs, card.doneSeenBy, clock = clock)
    if (outcome != null) {
        val word = when (outcome.state) {
            AnswerOutcome.State.SETTLED -> "Done"
            AnswerOutcome.State.LOOKING -> "Under way"
            AnswerOutcome.State.WAITING_ON_SOMEONE -> "Still open"
            AnswerOutcome.State.LATER -> if (request.options == listOf(AnswerRequest.LATER)) "Later" else "Still open"
        }
        return SaidOutcome(word, outcome.line)
    }
    heldAnswerWords("Done", clock)?.let { return SaidOutcome(if (it.isDone) "Done" else "Not done", it.words) }
    return SaidOutcome("Not sure.", "Open Life to check ${card.title} before trying again.")
}

/** A send's end, or where it stands: to `to` (the draft's), `title` naming what to check. */
fun ActionState.sendOutcome(to: String?, title: String, channel: String?, isTapMayBeLost: Boolean = false): SaidOutcome {
    val delivery = DraftDelivery.of(this, isTapMayBeLost)
    val sent = SaidOutcome(DraftDelivery.Sent.word, if (to.isNullOrEmpty()) "Sent." else "Sent to $to.")
    if (this == ActionState.Idle) return SaidOutcome("Not sure.", "Open Life to check $title before trying again.")
    if (delivery == DraftDelivery.Sent) return sent
    if (isRunning) return SaidOutcome("Sending…", "Already sending. Open Life to check $title.")
    val failure = (this as? ActionState.Failed)?.failure
    val why = failure?.line(sends = true, channel = channel)
    val line = when (delivery) {
        is DraftDelivery.PartlySent -> "The rest did not go${failure?.stopped?.why?.let { ": $it" }.orEmpty()}. Open Life to send it."
        is DraftDelivery.MayHaveGone -> why ?: "Open Life to check $title before trying again."
        else -> why ?: "Open Life to check $title."
    }
    return SaidOutcome(delivery.word, line)
}
