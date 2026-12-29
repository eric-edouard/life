package com.ericedouard.life.answers

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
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

    /** The one shared fact per root card: which answer is running or last ran, the root card's version it was given
     * for, which card ref it executes (root or `stopped.remainder`), how many bubbles were already confirmed before
     * `activeRef` began, and when its call finished (`null` while running). */
    data class CardAnswer(
        val request: AnswerRequest,
        val rootVersion: String? = request.cardVersion,
        val activeRef: String = request.ref,
        val priorConfirmed: Int = 0,
        val finishedAt: Instant? = null,
    )

    private class Attempt(val began: Instant, val pairing: String?) {
        var outcome: ActionState = ActionState.Running()
        var limit: Instant? = null
        var isSilenced = false
        var didTrace = false
    }

    private val book = ActionBook<Key>(pairing)
    /** The attempt each running key is of: held until the call closes so no second answer starts on it. */
    private val attempts = mutableMapOf<Key, Attempt>()
    private class Running(val request: AnswerRequest)
    private val inFlightAnswers = mutableMapOf<String, Running>()
    private val cardAnswersFlow = MutableStateFlow<Map<String, CardAnswer>>(emptyMap())

    val states: StateFlow<Map<Key, ActionState>> get() = book.states
    val cardAnswers: StateFlow<Map<String, CardAnswer>> get() = cardAnswersFlow
    val pairing: String? get() = book.pairing

    operator fun get(key: Key): ActionState? = book[key]
    fun currentTime(): Instant = now()
    fun runningAnswer(ref: String): AnswerRequest? = inFlightAnswers[ref]?.request
    fun cardAnswer(ref: String, version: String? = null): CardAnswer? {
        val answer = cardAnswersFlow.value[ref] ?: return null
        if (version != null && answer.rootVersion != null && answer.rootVersion != version) return null
        return answer
    }
    fun heardAt(key: Key): Instant? = book.heardAt(key)
    fun isStillWorking(key: Key, at: Instant = now()): Boolean = book.isStillWorking(key, at)
    fun forget(key: Key) = book.forget(key)

    fun forgetAnswer(ref: String) {
        val active = cardAnswersFlow.value[ref]?.activeRef ?: ref
        if (active in inFlightAnswers || ref in inFlightAnswers) return
        cardAnswersFlow.value -= ref
    }

    /** Drops finished answers for open, answerable cards when a fresh read begun AFTER the answer finished says the
     * card is still open (e.g. Later returned, undo elsewhere, or Life rewrote the draft to a new version). Never
     * drops a running answer, a read begun before the answer finished, or "may have gone" / "partly sent" for the
     * same version. Returns the root refs whose answers were dropped. */
    fun reconcileOpenCards(
        open: List<Pair<String, String?>>, readStarted: Instant, keyOf: (String) -> Key,
    ): Set<String> {
        val dropped = mutableSetOf<String>()
        for ((ref, version) in open) {
            val answer = cardAnswersFlow.value[ref] ?: continue
            val finishedAt = answer.finishedAt ?: continue
            val activeKey = keyOf(answer.activeRef)
            if (answer.activeRef in inFlightAnswers || ref in inFlightAnswers || book[activeKey]?.isRunning == true) continue
            if (!readStarted.isAfter(finishedAt)) continue
            val sameVersion = version == null || answer.rootVersion == null || answer.rootVersion == version
            if (sameVersion) {
                val failure = (book[activeKey] as? ActionState.Failed)?.failure
                if (failure != null && (failure.mayHaveHappened || failure.stopped != null)) continue
            }
            book.forget(activeKey)
            if (answer.activeRef != ref) book.forget(keyOf(ref))
            cardAnswersFlow.value -= ref
            dropped += ref
        }
        return dropped
    }

    /** Another Life is paired: nothing of the last one's stays. */
    fun startOver(pairing: String?) {
        book.startOver(pairing)
        attempts.clear()
        inFlightAnswers.clear()
        cardAnswersFlow.value = emptyMap()
    }

    private fun isHeld(key: Key): Boolean =
        attempts[key]?.let { it.outcome.isRunning || it.isSilenced } == true

    /** Runs one action under `key`; a second tap while its call is open is ignored. `succeeded` runs in the step that
     * applies its success. Only an answer (`tap`) ends when no plan came in 20 s or the server's limit passed, while
     * still holding the card until the call closes so late `confirmed` or final results apply. */
    suspend fun perform(
        key: Key, tap: String? = null, succeeded: () -> Unit = {}, body: suspend (emit: (ActionEvent) -> Unit) -> Unit,
    ): Run {
        if (isHeld(key)) return Run(book[key] ?: ActionState.Idle)
        val attempt = Attempt(now(), book.pairing)
        if (!book.begin(key, attempt.began)) return Run(book[key] ?: ActionState.Idle)
        attempts[key] = attempt
        val events = Channel<ActionEvent>(Channel.UNLIMITED)
        fun apply(event: ActionEvent) {
            if (attempts[key] !== attempt || !book.apply(event, key, attempt.pairing, now())) return
            attempt.outcome = book[key] ?: attempt.outcome
            (attempt.outcome as? ActionState.Running)?.limit?.let { attempt.limit = it }
            if (event is ActionEvent.Succeeded) {
                attempt.isSilenced = false
                succeeded()
            }
        }
        try {
            coroutineScope {
                val consumer = launch { for (event in events) apply(event) }
                val watch = if (tap == null) null else launch {
                    while (!attempt.isSilenced) {
                        beat()
                        if (attempts[key] !== attempt) break
                        if (!book.endIfSilent(key, now())) continue
                        attempt.isSilenced = true
                        attempt.outcome = book[key] ?: attempt.outcome
                        attempt.didTrace = true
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
                if (!attempt.didTrace) {
                    trace(Trace(key, tap, attempt.outcome, attempt.began, now(), attempt.limit))
                }
            }
        }
        return if (attempt.pairing == book.pairing) Run(attempt.outcome, attempt.isSilenced) else Run(ActionState.Idle, attempt.isSilenced)
    }

    /** `perform`, held as `runningAnswer` while in flight and kept in `cardAnswers` until `forgetAnswer`,
     * `reconcileOpenCards`, or `startOver`. */
    suspend fun performAnswer(
        request: AnswerRequest, key: Key, tap: String, rootRef: String? = null, rootVersion: String? = null,
        priorConfirmed: Int = 0,
        succeeded: () -> Unit = {}, body: suspend (emit: (ActionEvent) -> Unit) -> Unit,
    ): Run {
        if (isHeld(key) || book[key]?.isRunning == true) return Run(book[key] ?: ActionState.Idle)
        val running = Running(request)
        val existingRoot = cardAnswersFlow.value.entries.firstOrNull { it.value.activeRef == request.ref }?.key
        val root = rootRef ?: existingRoot ?: request.ref
        val existing = cardAnswersFlow.value[root]
        val version = rootVersion ?: (if (existingRoot != null) existing?.rootVersion else null) ?: request.cardVersion
        val prior = if (priorConfirmed > 0) priorConfirmed else (if (existingRoot != null) existing?.priorConfirmed ?: 0 else 0)
        inFlightAnswers[request.ref] = running
        cardAnswersFlow.value += (root to CardAnswer(request, version, request.ref, prior, finishedAt = null))
        try {
            return perform(key, tap, succeeded = succeeded, body = body)
        } finally {
            if (inFlightAnswers[request.ref] === running) {
                inFlightAnswers -= request.ref
                val current = cardAnswersFlow.value[root]
                if (current != null && current.activeRef == request.ref && current.finishedAt == null) {
                    cardAnswersFlow.value += (root to current.copy(finishedAt = now()))
                }
            }
        }
    }
}
