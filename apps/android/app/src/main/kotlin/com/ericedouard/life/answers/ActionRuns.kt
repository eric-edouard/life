package com.ericedouard.life.answers

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.time.Instant

/**
 * His actions on Life as they run on the phone, within one pairing: each begun under its key, its events applied in the
 * order they came, an answer ended on his computer's silence; and which answer runs on each card. `LifeActions` makes the
 * calls; this holds what the screens show of them. Used from one thread, the app's main one: only `emit` may be called
 * from another.
 */
class ActionRuns<Key : Any>(
    pairing: String?,
    private val now: () -> Instant = Instant::now,
    private val trace: (Trace<Key>) -> Unit = {},
    /** One beat of the silence watch. */
    private val beat: suspend () -> Unit = { delay(1_000) },
) {
    /** One action's end, told once. */
    data class Trace<Key>(val key: Key, val tap: String?, val state: ActionState, val began: Instant, val ended: Instant, val limit: Instant?)

    /** How this one attempt ended (`Idle` when another pairing began first), never a newer one's; `isSilenced`: his
     * computer went silent, and its call may still run. */
    data class Run(val outcome: ActionState, val isSilenced: Boolean = false)

    private class Attempt(val began: Instant, val pairing: String?) {
        var outcome: ActionState = ActionState.Running()
        var limit: Instant? = null
        var isSilenced = false
    }

    private val book = ActionBook<Key>(pairing)
    /** The attempt each running key is of: one silenced or ended never touches a newer one. */
    private val attempts = mutableMapOf<Key, Attempt>()
    private class Running(val request: AnswerRequest)
    private val answers = mutableMapOf<String, Running>()

    val states: StateFlow<Map<Key, ActionState>> get() = book.states
    val pairing: String? get() = book.pairing

    operator fun get(key: Key): ActionState? = book[key]
    fun runningAnswer(ref: String): AnswerRequest? = answers[ref]?.request
    fun forget(key: Key) = book.forget(key)

    /** Another Life is paired: nothing of the last one's stays. */
    fun startOver(pairing: String?) {
        book.startOver(pairing)
        attempts.clear()
        answers.clear()
    }

    /** Runs one action under `key`; a second tap while it runs is ignored. `succeeded` runs in the step that applies its
     * success. Only an answer (`tap`, whose key makes trying again safe) ends on his computer's silence, and its late
     * events then apply nothing. Cancelled midway, it ends as a dropped connection does: never running for ever, never
     * shown as done. */
    suspend fun perform(
        key: Key, tap: String? = null, succeeded: () -> Unit = {}, body: suspend (emit: (ActionEvent) -> Unit) -> Unit,
    ): Run {
        val attempt = Attempt(now(), book.pairing)
        if (!book.begin(key, attempt.began)) return Run(book[key] ?: ActionState.Idle)
        attempts[key] = attempt
        val events = Channel<ActionEvent>(Channel.UNLIMITED)
        fun apply(event: ActionEvent) {
            if (attempts[key] !== attempt || !book.apply(event, key, attempt.pairing, now())) return
            attempt.outcome = book[key] ?: attempt.outcome
            (attempt.outcome as? ActionState.Running)?.limit?.let { attempt.limit = it }
            if (event is ActionEvent.Succeeded) succeeded()
        }
        try {
            coroutineScope {
                val consumer = launch { for (event in events) apply(event) }
                val watch = if (tap == null) null else launch {
                    while (true) {
                        beat()
                        if (attempts[key] !== attempt) break
                        if (!book.endIfSilent(key, now())) continue
                        attempt.isSilenced = true
                        attempt.outcome = book[key] ?: attempt.outcome
                        attempts -= key
                        trace(Trace(key, tap, attempt.outcome, attempt.began, now(), attempt.limit))
                    }
                }
                body { events.trySend(it) }
                events.close()
                consumer.join()
                watch?.cancel()
            }
        } finally {
            while (true) apply(events.tryReceive().getOrNull() ?: break)
            if (attempts[key] === attempt) {
                if (attempt.outcome.isRunning) apply(ActionEvent.Failed(ActionFailure.of(CallError.StreamDropped)))
                attempts -= key
                trace(Trace(key, tap, attempt.outcome, attempt.began, now(), attempt.limit))
            }
        }
        return if (attempt.pairing == book.pairing) Run(attempt.outcome, attempt.isSilenced) else Run(ActionState.Idle, attempt.isSilenced)
    }

    /** `perform`, held as the card's running answer until it ends. A second answer while one runs is ignored. */
    suspend fun performAnswer(
        request: AnswerRequest, key: Key, tap: String, succeeded: () -> Unit = {}, body: suspend (emit: (ActionEvent) -> Unit) -> Unit,
    ): Run {
        book[key]?.takeIf { it.isRunning }?.let { return Run(it) }
        val running = Running(request)
        answers[request.ref] = running
        try {
            return perform(key, tap, succeeded = succeeded, body = body)
        } finally {
            if (answers[request.ref] === running) answers -= request.ref
        }
    }
}
