package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.Option
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/**
 * The drafts he discarded (the iPhone's `DraftTaps`): one leaves every page at his tap, and Life hears it only once Undo's few
 * seconds are over or he left the app, so an Undo never has to take anything back. After that his answer itself says
 * whether the draft is gone (`Answers`): one Life did not take brings it back with why. The app killed meanwhile
 * discards nothing. Used from the app's main thread.
 */
class Discards(private val answers: Answers, private val scope: CoroutineScope, private val undoTime: suspend () -> Unit = { delay(UNDO_MILLIS) }) {
    private class Waiting(
        val request: AnswerRequest, val pairing: String?, val ended: () -> Unit, val refused: (String) -> Unit, val unsure: (String) -> Unit,
        val leave: () -> Job?,
    ) {
        var timer: Job? = null
        var isLeaving = false
    }

    private val waiting = MutableStateFlow(emptyMap<String, Waiting>())
    /** His discard of each card, by its ref: while it waits, and as long as his answer stands. */
    private val asked = MutableStateFlow(emptyMap<String, AnswerRequest>())
    /** Discards whose answer was lost: a later unsent retry reusing the same tap key stays unsure until Life settles it. */
    private val unsureByRef = mutableMapOf<String, Pair<String?, AnswerRequest>>()

    /** His discard (or restored queued answer) of each card, by ref: while waiting, queued, running, or succeeded until a newer read settles it. */
    val gone: StateFlow<Map<String, AnswerRequest>> = combine(asked, waiting, answers.queued, answers.states) { asked, waiting, queued, states ->
        buildMap {
            for ((ref, state) in states) {
                if (state !is ActionState.Failed) answers.answerGiven(ref)?.let { put(ref, it) }
            }
            for (entry in queued) put(entry.request.ref, entry.request)
            for ((ref, request) in asked) {
                if (ref in waiting || isTaken(request)) put(ref, request)
            }
        }
    }.stateIn(scope, SharingStarted.Eagerly, emptyMap())

    /** Hides `card` now, and gives Life his `option` once its Undo is over: `ended` is told then, `refused` why Life did not
     * take it or it never left, `unsure` when it left and Life's answer was lost so it may or may not have gone. False,
     * doing nothing, while another answer of his runs on the card. */
    fun discard(
        option: Option, card: RequestForOwner, drawn: Set<String>, cardNow: () -> RequestForOwner?, ended: () -> Unit, refused: (String) -> Unit,
        unsure: (String) -> Unit,
    ): Boolean {
        val ref = card.ref
        val request = card.answer(option) ?: return false
        if (ref in waiting.value || answers.states.value[ref]?.isRunning == true) return false
        val one = Waiting(request, answers.pairingId, ended, refused, unsure) { answers.answer(request, card, drawn, cardNow) }
        waiting.value += ref to one
        asked.value += ref to request
        one.timer = scope.launch {
            undoTime()
            end(ref)
        }
        return true
    }

    /** His Undo, while Life has heard nothing: the draft is as it was. */
    fun undo(ref: String) {
        val one = waiting.value[ref]?.takeUnless { it.isLeaving } ?: return
        one.timer?.cancel()
        waiting.value -= ref
        asked.value -= ref
    }

    /** He leaves the app: Life hears each one now. */
    fun endAll() = waiting.value.keys.toList().forEach(::end)

    /** Another Life, or none. */
    fun clear() {
        waiting.value.values.forEach { it.timer?.cancel() }
        waiting.value = emptyMap()
        asked.value = emptyMap()
        unsureByRef.clear()
    }

    private fun end(ref: String) {
        val one = waiting.value[ref]?.takeUnless { it.isLeaving } ?: return
        one.isLeaving = true
        scope.launch { give(one) }
        one.timer?.cancel()
    }

    /** To the Life paired as he tapped, and no other. */
    private suspend fun give(one: Waiting) {
        val (ref, request) = one.request.ref to one.request
        one.ended()
        if (answers.pairingId == one.pairing) one.leave()?.join()
        // Life went out of reach as it left: kept for its return, under the same tap's key.
        if (answers.pairingId == one.pairing && failureOf(request)?.canTryAgain == true && answers.isOutOfReach.value) one.leave()?.join()
        if (waiting.value[ref] !== one) return
        waiting.value -= ref
        if (isTaken(request)) {
            unsureByRef -= ref
            return
        }
        asked.value -= ref
        if (answers.pairingId != one.pairing) return
        val failure = failureOf(request)
        val why = failure?.reason ?: "The draft is still open."
        val isUnsure = when {
            failure?.mayBeLost == true -> true.also { unsureByRef[ref] = one.pairing to request }
            failure?.isSameTap == true && unsureByRef[ref] == (one.pairing to request) -> true
            else -> false.also { unsureByRef -= ref }
        }
        if (isUnsure) one.unsure(why) else one.refused(why)
    }

    private fun failureOf(request: AnswerRequest) =
        (answers.states.value[request.ref] as? ActionState.Failed)?.failure?.takeIf { answers.answerGiven(request.ref) == request }

    private fun isTaken(request: AnswerRequest): Boolean = answers.queued.value.any { it.request == request } ||
        (answers.answerGiven(request.ref) == request && answers.states.value[request.ref].let { it != null && it !is ActionState.Failed })

    companion object {
        const val UNDO_MILLIS = 5_000L
    }
}

/** Whether he discarded this very version of an open card (`Discards.gone`): a newer one is another draft, and shows. */
fun RequestThreadItem.isDiscarded(gone: Map<String, AnswerRequest>): Boolean {
    val request = gone[ref] ?: return false
    return isOpen && card != null && request.cardVersion == card.cardVersion &&
        card.options.any { it.isDiscard && request.options == listOf(it.id) }
}
