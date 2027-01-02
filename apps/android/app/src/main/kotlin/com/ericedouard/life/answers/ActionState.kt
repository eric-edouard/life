package com.ericedouard.life.answers

import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Duration
import java.time.Instant

/** One named step of an action as it passes (`report` on Life's side). */
data class ActionStep(val id: String, val passedAt: Instant? = null, val detail: Map<String, String> = emptyMap())

/** What an action proves when it succeeds. */
sealed interface ActionProof {
    data class Answered(val result: AnswerResult) : ActionProof
    /** A change recorded (an appointment removed or restored). */
    data object Recorded : ActionProof
}

/** Why an action ended without its proof, and what the screen may offer. */
data class ActionFailure(
    val reason: String,
    /** Life allows the same action again. */
    val isRetryAllowed: Boolean,
    /** It may have gone through anyway: never run again blind. */
    val mayHaveHappened: Boolean = false,
    /** The connection failed: the same tap repeats with the same key. A result Life gave is a new tap next time. */
    val isSameTap: Boolean = false,
    /** The step it stopped at: the first of the plan that had not passed. */
    val step: String? = null,
    /** What kind of error ended it, for the log: never Life's words. */
    val kind: String = "failed",
    val wrote: AnswerResult.Wrote? = null,
    val stopped: AnswerResult.Stopped? = null,
    /** What this phone has to be given first: the card offers the way there. */
    val missing: PhoneProtection? = null,
    /** A send Google refused for this account, the draft's own sender: Life's own word for it, never read from `reason`. */
    val googleAddress: String? = null,
    /** A send macOS refused because Life may not use this app: Life's own word for it, never read from `reason`. */
    val automationTarget: AnswerResult.AutomationTarget? = null,
) {
    /** The one rule on whether a screen offers it again. */
    val canTryAgain: Boolean get() = isRetryAllowed && !mayHaveHappened

    /** The Mac app to allow before the same send is tried again. */
    val automationToAllow: AnswerResult.AutomationTarget? get() = automationTarget?.known?.takeIf { canTryAgain }

    /** Life refused it because the draft is no longer the one he saw: the same tap can only fail again. */
    val isDraftChanged: Boolean get() = reason == DRAFT_CHANGED

    /** No byte of any try left this phone (`MCPClient` tells such a call from one cut off), so nothing can have gone. */
    val hasNeverLeft: Boolean get() = kind == CallError.Unreachable.kind || kind == CallError.UNSENT

    /** It left this phone without a clear answer from Life: it may or may not have happened. */
    val mayBeLost: Boolean get() = mayHaveHappened || (isSameTap && !hasNeverLeft)

    /** The line a failed answer shows, as is: who wrote since, else its reason, then, on a send that may have gone, where
     * to look before sending again (`channel`, else "the chat"). */
    fun line(sends: Boolean, channel: String? = null): String = when {
        wrote?.by != null -> "${wrote.by} wrote since."
        !sends || !mayHaveHappened || reason.contains("check ", ignoreCase = true) -> reason
        else -> "$reason Check ${channel?.ifEmpty { null } ?: "the chat"} before sending again."
    }

    companion object {
        /** The kind of a failure Life itself told, or an answer of Life's this app cannot read: no read settles it. */
        const val LIFES_WORD = "life"

        /** Life's `card_moved` refusal, in its words. */
        private const val CARD_MOVED = "this card changed since you saw it"

        /** Life refused a tap that named an older version of the card, until its read says what changed (`draftChangedLine`). */
        const val DRAFT_CHANGED = "This draft changed. Look at it again."

        /** Life's read shows the card still open, so it holds no answer to it. */
        val neverCame = ActionFailure("Life has no answer to this card.", isRetryAllowed = true)

        /** His computer said nothing for `MacSilence.NO_ANSWER_AFTER`: the same tap may be tried again, with its key. */
        val noAnswer = ActionFailure(MacSilence.NO_ANSWER, isRetryAllowed = true, isSameTap = true, kind = "silent")

        /** A call that gave no answer. A broken connection leaves it possibly run, so it repeats as the same tap; what Life
         * refused is final. */
        fun of(error: CallError, step: String? = null): ActionFailure {
            val failure = ActionFailure(error.reason, isRetryAllowed = false, step = step, kind = error.kind)
            return when (error) {
                is CallError.Refused ->
                    if (CARD_MOVED in error.why) failure.copy(reason = DRAFT_CHANGED) else failure
                CallError.NotPaired, CallError.WrongCode -> failure
                CallError.KeyUnusable -> failure.copy(isRetryAllowed = true)
                // The tap keeps its key; no button repeats it.
                CallError.TimedOut -> failure.copy(mayHaveHappened = true, isSameTap = true)
                else -> failure.copy(isRetryAllowed = true, isSameTap = true)
            }
        }
    }
}

/** How long an answer may go with no word from his computer: "Still working" after 5 s, and an answer with no plan
 * ends after 20 s. Once a plan arrived, silence alone only shows "Still working" until the server's limit or a drop. */
object MacSilence {
    val STILL_WORKING_AFTER: Duration = Duration.ofSeconds(5)
    val NO_ANSWER_AFTER: Duration = Duration.ofSeconds(20)
    const val NO_ANSWER = "No answer from your computer"
}

/** Where one action stands, as every screen shows it. Only Life ends an action, or its silence: past its limit it is
 * late, still running. */
sealed interface ActionState {
    val steps: List<ActionStep>

    data object Idle : ActionState { override val steps = emptyList<ActionStep>() }
    /** Every step of the plan, passed or not, and when Life's limit runs out. */
    data class Running(override val steps: List<ActionStep> = emptyList(), val limit: Instant? = null) : ActionState
    data class Succeeded(val proof: ActionProof, override val steps: List<ActionStep> = emptyList()) : ActionState
    data class Failed(val failure: ActionFailure, override val steps: List<ActionStep> = emptyList()) : ActionState

    val isRunning: Boolean get() = this is Running
    fun isLate(now: Instant): Boolean = this is Running && limit != null && now >= limit

    /** Life's answer to his answer, once it took it. */
    val result: AnswerResult? get() = ((this as? Succeeded)?.proof as? ActionProof.Answered)?.result

    /** Whether his tap went through: a send only once it is proved sent (`DraftDelivery`, Life's own answer may be lost);
     * any other answer once Life took it, unless it leaves the card open. */
    fun isConfirmed(isSend: Boolean): Boolean =
        if (isSend) DraftDelivery.of(this) == DraftDelivery.Sent else this is Succeeded && result?.leavesOpen != true

    /** The one reducer. A step the plan did not name is added, and a plan after a plan adds its new steps. */
    fun applying(event: ActionEvent): ActionState = when (event) {
        ActionEvent.Started -> Running()
        is ActionEvent.Planned -> if (this !is Running) this else Running(
            steps + event.steps.distinct().filter { id -> steps.none { it.id == id } }.map { ActionStep(it) },
            event.limitSeconds?.let { event.at.plusMillis((it * 1000).toLong()) } ?: limit,
        )
        is ActionEvent.Passed -> when (this) {
            is Running -> ActionStep(event.step, event.at, event.detail).let { passed ->
                copy(steps = if (steps.any { it.id == passed.id }) steps.map { if (it.id == passed.id) passed else it } else steps + passed)
            }
            is Failed -> ActionStep(event.step, event.at, event.detail).let { passed ->
                copy(steps = if (steps.any { it.id == passed.id }) steps.map { if (it.id == passed.id) passed else it } else steps + passed)
            }
            else -> this
        }
        is ActionEvent.Succeeded -> Succeeded(event.proof, steps)
        is ActionEvent.Failed ->
            Failed(event.failure.copy(step = event.failure.step ?: steps.firstOrNull { it.passedAt == null }?.id), steps)
    }

    companion object {
        /** Another answer (a Later) runs on the card, so this one never started. */
        val anotherAnswerRunning = Failed(ActionFailure("Another answer is still running for this card.", isRetryAllowed = true))
        val notPaired = Failed(ActionFailure.of(CallError.NotPaired))
    }
}

sealed interface ActionEvent {
    data object Started : ActionEvent
    /** The steps to come and the most seconds they may take (Life's first progress message). */
    data class Planned(val steps: List<String>, val limitSeconds: Double?, val at: Instant) : ActionEvent
    data class Passed(val step: String, val at: Instant, val detail: Map<String, String> = emptyMap()) : ActionEvent
    data class Succeeded(val proof: ActionProof) : ActionEvent
    data class Failed(val failure: ActionFailure) : ActionEvent

    /** A word from his computer, not the phone's own start, first plan or retry. */
    val isFromLife: Boolean
        get() = when (this) {
            Started -> false
            is Planned -> steps.isNotEmpty()
            is Passed -> step != CONNECTION_RETRY
            is Succeeded, is Failed -> true
        }

    companion object {
        const val CONNECTION_RETRY = "connection_retry"

        /** One progress message of Life's: its plan, or a step passed (`now` for one with no instant); null for any other. */
        fun ofProgress(message: String, now: Instant): ActionEvent? {
            val o = runCatching { wireJson.parseToJsonElement(message) as? JsonObject }.getOrNull() ?: return null
            (o["plan"] as? JsonArray)?.let { plan ->
                val steps = plan.map { (it as? JsonPrimitive)?.takeIf(JsonPrimitive::isString)?.content ?: return null }
                return Planned(steps, (o["limitSeconds"] as? JsonPrimitive)?.doubleOrNull, now)
            }
            val step = (o["step"] as? JsonPrimitive)?.takeIf(JsonPrimitive::isString)?.content ?: return null
            val detail = (o - "step" - "at").filterValues { it !is JsonNull }
                .mapValues { (_, value) -> (value as? JsonPrimitive)?.content ?: value.toString() }
            return Passed(step, (o["at"] as? JsonPrimitive)?.contentOrNull?.let(::wireInstant) ?: now, detail)
        }
    }
}

/** Why a call to Life gave no answer. Nothing repeats inside the client: `LifeActions` decides. */
sealed class CallError(val reason: String, val kind: String) : Exception(reason) {
    /** His computer cannot be reached from here. */
    data object Unreachable : CallError("Your computer cannot be reached.", "unreachable")
    /** No byte in time of a call that acts: it may have run. Never repeated by itself. */
    data object TimedOut :
        CallError("Life did not answer in time. It may not have gone: check before answering again.", "timedOut")
    /** The stream ended with no result: the call may or may not have run. */
    data object StreamDropped : CallError("The connection dropped before Life answered.", "dropped")
    data object NotPaired : CallError("This phone is not paired with Life.", REFUSED)
    data object WrongCode : CallError("That pairing code did not match, or it expired.", REFUSED)
    /** The phone's own key failed before anything left: the answer may be given again, one that waits too. */
    data object KeyUnusable : CallError(LifeError.KeyUnusable.reason, "key")
    data class Refused(val why: String) : CallError(why, REFUSED)
    data class Failed(val why: String) : CallError(why, "failed")
    /** Life answered, but not to this call: it never left this phone, and goes again under the same key. */
    data class Unsent(val why: String) : CallError(why, UNSENT)

    /** A drop worth repeating with the same key. */
    val isTransient: Boolean get() = this == Unreachable || this == StreamDropped || this is Unsent

    companion object {
        const val UNSENT = "unsent"
        const val REFUSED = "refused"

        /** An error as the machine names it. One it does not know keeps the tap's key: it may have come after the call left. */
        fun of(error: Exception): CallError = when (error) {
            is CallError -> error
            is CancellationException -> throw error
            LifeError.Unreachable -> Unreachable
            LifeError.StreamDropped -> StreamDropped
            LifeError.TimedOut -> TimedOut
            LifeError.NotPaired -> NotPaired
            LifeError.WrongCode -> WrongCode
            LifeError.UnknownPhone -> Unsent(LifeError.UnknownPhone.reason)
            LifeError.KeyUnusable -> KeyUnusable
            is LifeError.Refused -> Refused(error.reason)
            is LifeError.Failed -> if (error.hasGone) Failed(error.reason) else Unsent(error.reason)
            else -> Failed(error.message ?: "Life ran into a problem.")
        }
    }
}
