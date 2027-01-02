package com.ericedouard.life.answers

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant

/** The call an answer makes (`answer_request_for_owner`), to pairing `pairingId` and no other, under the tap's key: Life's
 * text, or why not. `onProgress` hears each progress message. */
fun interface AnswerCall {
    suspend fun answer(request: AnswerRequest, key: String, pairingId: String, onProgress: (String) -> Unit): String
}

/** His actions on Life: runs the calls, turns progress and results into `ActionEvent`s and decides what may be tried
 * again. No state of its own (`ActionRuns`). */
class LifeActions(
    private val call: AnswerCall,
    private val now: () -> Instant = Instant::now,
    private val pause: suspend () -> Unit = { delay(2_000) },
) {
    /** `key` is made once at his tap and given again to every repeat of it: Life then returns the first call's result and
     * sends nothing twice. Only a dropped or refused connection repeats, up to `TRIES` in all, and only while `isPaired`
     * says the pairing it was decided for holds. */
    suspend fun answer(
        request: AnswerRequest, key: String, pairingId: String, isPaired: () -> Boolean = { true }, emit: (ActionEvent) -> Unit,
    ) {
        emit(ActionEvent.Started)
        var dropped: CallError = CallError.Unreachable
        for (attempt in 1..TRIES) {
            if (attempt > 1) {
                val detail = mapOf("of" to "$TRIES", "try" to "$attempt", "why" to dropped.reason)
                emit(ActionEvent.Passed(ActionEvent.CONNECTION_RETRY, now(), detail))
                pause()
            }
            if (!isPaired()) return emit(failed(CallError.NotPaired, wasCut = dropped == CallError.StreamDropped))
            val text = try {
                call.answer(request, key, pairingId) { message -> ActionEvent.ofProgress(message, now())?.let(emit) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = CallError.of(e)
                if (!error.isTransient) return emit(failed(error, wasCut = dropped == CallError.StreamDropped))
                // One try that was cut off may have run, whatever became of the others.
                if (dropped != CallError.StreamDropped) dropped = error
                continue
            }
            explicitRefusal(text)?.let { reason ->
                return emit(failed(CallError.Refused(reason), wasCut = dropped == CallError.StreamDropped))
            }
            val result = runCatching { wireJson.decodeFromString<AnswerResult>(text) }.getOrNull()
            return emit(if (result == null) ActionEvent.Failed(unreadable) else ending(result))
        }
        emit(failed(dropped))
    }

    /** One recorded change: no plan of the phone's, only the 10 seconds Life is first assumed to need. */
    suspend fun record(emit: (ActionEvent) -> Unit, change: suspend (onProgress: (String) -> Unit) -> Unit) {
        emit(ActionEvent.Started)
        emit(ActionEvent.Planned(emptyList(), 10.0, now()))
        try {
            change { message -> ActionEvent.ofProgress(message, now())?.let(emit) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return emit(failed(CallError.of(e), "recorded"))
        }
        emit(ActionEvent.Passed("recorded", now()))
        emit(ActionEvent.Succeeded(ActionProof.Recorded))
    }

    companion object {
        const val TRIES = 3

        /** `wasCut`: an earlier try of the same tap was cut off, and a refusal of this one never says that one did not run. */
        private fun failed(error: CallError, step: String? = null, wasCut: Boolean = false) =
            ActionEvent.Failed(ActionFailure.of(error, step).let { it.copy(mayHaveHappened = it.mayHaveHappened || (wasCut && !it.isSameTap)) })
        private fun unsure(reason: String) = ActionFailure(reason, isRetryAllowed = false, mayHaveHappened = true, kind = ActionFailure.LIFES_WORD)
        private val unreadable = unsure("Life answered, but this app couldn’t read it.")

        /** Life can return HTTP 200 with `{"refused":"..."}` — decode it as a refusal, never as an unreadable uncertain send. */
        private fun explicitRefusal(text: String): String? = runCatching {
            val obj = wireJson.parseToJsonElement(text) as? JsonObject ?: return null
            val value = obj["refused"] as? JsonPrimitive ?: return null
            value.takeIf { it.isString }?.content?.wordsOrNull()
        }.getOrNull()

        /** How Life's answer ends his. Only `sent` is a send that went; a state this app does not know may have gone. */
        fun ending(result: AnswerResult): ActionEvent {
            result.stopped?.let { return ActionEvent.Failed(stoppedFailure(it)) }
            val send = result.send ?: return ActionEvent.Succeeded(ActionProof.Answered(result))
            val reason = send.reason?.wordsOrNull()
            return when (send.state) {
                AnswerResult.SendState.SENT -> ActionEvent.Succeeded(ActionProof.Answered(result))
                AnswerResult.SendState.NOT_SENT -> ActionEvent.Failed(
                    ActionFailure(
                        reason?.let { "Not sent: $it" } ?: "It did not go. Nothing was sent.",
                        isRetryAllowed = send.canRetry == true, wrote = send.wrote, googleAddress = send.googleAddress,
                        automationTarget = send.automationTarget,
                    ),
                )
                AnswerResult.SendState.MAY_HAVE_GONE -> ActionEvent.Failed(unsure(reason ?: "Life isn’t sure if this sent."))
                AnswerResult.SendState.PENDING ->
                    ActionEvent.Failed(unsure("The send had not ended when Life answered. Check the chat before sending again."))
                AnswerResult.SendState.UNKNOWN ->
                    ActionEvent.Failed(unsure("Life answered in a way this app does not read. It may have gone."))
            }
        }

        /** Messages stopped partway: with a `remainder` the rest surely did not go, and has a card of its own; without,
         * the next may have gone, so nothing is offered again. */
        private fun stoppedFailure(stopped: AnswerResult.Stopped): ActionFailure {
            val went = "${stopped.sent} of ${stopped.of} sent."
            val isSure = stopped.remainder != null
            val why = stopped.why.trim()
            val whySentence = if (why.isEmpty()) "" else if (why.last() in ".!?") why else "$why."
            val reason = if (isSure) {
                if (whySentence.isEmpty()) went else "$went $whySentence"
            } else {
                if (why.isEmpty()) "$went The next may have gone." else "$went The next may have gone ($why)."
            }
            return ActionFailure(
                reason,
                isRetryAllowed = isSure, mayHaveHappened = !isSure, stopped = stopped,
            )
        }
    }
}
