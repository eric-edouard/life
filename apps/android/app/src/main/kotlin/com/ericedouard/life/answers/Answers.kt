package com.ericedouard.life.answers

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.LifeError

import com.ericedouard.life.messaging.OwnerComposedMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.time.Instant

/**
 * His answers to Life's cards, from every screen: the one door through which a tap leaves this phone. It lives as long
 * as the app, so leaving a screen never stops a send. What it holds is one pairing's: under another, or none, all of it
 * goes. Used from the app's main thread.
 *
 * An answer that acts leaves only when the card's version it names is the one drawn, a send only when all it sends was
 * drawn (`canSend`), and nothing is sent again once it may have gone.
 */
class Answers(
    call: AnswerCall,
    records: AnswerRecords,
    /** The pairing held now; null when not paired. */
    private val pairing: () -> String?,
    private val scope: CoroutineScope,
    private val check: OwnerCheck,
    private val unlock: HostUnlock,
    now: () -> Instant = Instant::now,
    pause: suspend () -> Unit = { delay(2_000) },
    beat: suspend () -> Unit = { delay(1_000) },
    private val submitTyped: TypedSubmitCall? = null,
) {
    private val runs = ActionRuns<String>(pairing(), now, beat = beat)
    private val taps = AnswerTaps(records)
    private val queue = AnswerQueue(records, now)
    private val actions = LifeActions(call, now, pause)
    /** The last answer that ran on each card: what its state is of. */
    private val given = mutableMapOf<String, AnswerRequest>()
    /** Counts thread reads as they start: an answer succeeded at the count then held, so only a read begun later can reopen it. */
    private var readTurn = 0L
    private val succeededAt = mutableMapOf<String, Long>()
    /** By card, the send that left and may have gone: it is not sent again, whatever he answered since (`checked`). */
    private val unsure = MutableStateFlow(emptyMap<String, UnsureSend>())
    /** The cards whose tap has not reached Life yet: his check may still be up. */
    private val leaving = mutableSetOf<String>()
    private val outOfReach = MutableStateFlow(false)
    private val outOfReachReasonFlow = MutableStateFlow<OutOfReachReason?>(null)
    private val ended = MutableSharedFlow<String>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** Each card's answer as it stands, by the card's ref. */
    val states: StateFlow<Map<String, ActionState>> get() = runs.states
    val queued: StateFlow<List<AnswerQueue.Entry>> get() = queue.entries
    /** What became of the answers that waited, once Life was back; `saidCaughtUp` once he was told. */
    val caughtUp: StateFlow<AnswerQueue.Catchup?> get() = queue.caughtUp
    val savingRefs: StateFlow<Set<String>> get() = queue.savingRefs
    val isOutOfReach: StateFlow<Boolean> get() = outOfReach
    val outOfReachReason: StateFlow<OutOfReachReason?> get() = outOfReachReasonFlow
    val unsureSends: StateFlow<Map<String, UnsureSend>> get() = unsure
    /** A card's answer ended: Life's read is due. */
    val settled: SharedFlow<String> get() = ended

    val cardAnswers: StateFlow<Map<String, ActionRuns.CardAnswer>> get() = runs.cardAnswers

    fun answerGiven(ref: String, version: String? = null): AnswerRequest? = runs.cardAnswer(ref, version)?.request ?: given[ref]
    fun cardAnswer(ref: String, version: String? = null): ActionRuns.CardAnswer? = runs.cardAnswer(ref, version)
    fun runningAnswer(ref: String): AnswerRequest? = runs.runningAnswer(ref)
    fun heardAt(ref: String): Instant? = runs.heardAt(ref)
    fun forget(ref: String) {
        val activeRef = runs.cardAnswer(ref)?.activeRef
        if (activeRef != null && activeRef != ref) runs.forget(activeRef)
        runs.forget(ref)
        runs.forgetAnswer(ref)
    }

    /** Whether an unresolved tap key for `request` under the current pairing had an attempt that may have reached Life. */
    fun isTapMayBeLost(request: AnswerRequest): Boolean = taps.isMayBeLost(request, pairing())

    /** The pairing an answer would leave under now; null when not paired. */
    val pairingId: String? get() = pairing()

    /** His tap on `card`, exactly as the screen drew it; `drawn` are the draft fields that screen shows. Null, sending
     * nothing, when it may not leave: another card or version, a send he did not see whole, one that may already have
     * gone or went in part, an outward act while Life is out of reach, or a tap on this card still on its way. `cardNow`
     * is the card as he could answer it at that moment (null: he can't): a check of him counts only for the very card he
     * tapped. */
    fun answer(
        request: AnswerRequest,
        card: RequestForOwner,
        drawn: Set<String>,
        cardNow: () -> RequestForOwner? = { null },
        failedReviewFileIDs: Set<String> = emptySet(),
        loadedReviewFileIDs: Set<String>? = null,
        queueIfOutOfReach: Boolean = true,
    ): Job? {
        follow()
        val isSend = card.isSend(request)
        if (!isOfCard(request, card) ||
            (isSend && !card.canSend(drawn, failedReviewFileIDs, loadedReviewFileIDs)) ||
            card.requiresProofReview(request, failedReviewFileIDs, loadedReviewFileIDs)
        ) return null
        val delivery = if (queueIfOutOfReach) SendTap.delivery(request, card) else DeliveryMode.SEND_NOW
        if (delivery == DeliveryMode.SEND_NOW && outOfReach.value) return null
        val currentAnswer = runs.cardAnswer(card.ref, card.cardVersion)
        val activeRef = currentAnswer?.activeRef ?: card.ref
        val prior = currentAnswer?.priorConfirmed ?: 0
        val activeState = runs[activeRef]
        if (card.mayHaveGone(request, activeState, given[activeRef], unsure.value)) return null
        val isPartlySent = card.isSentInPart(activeState, given[activeRef], priorConfirmed = prior)
        if (isPartlySent) {
            if (!isSend) return null
            val stopped = (activeState as? ActionState.Failed)?.failure?.stopped ?: return null
            val remainderRef = stopped.remainder ?: return null
            val remainderRequest = AnswerRequest(
                ref = remainderRef,
                options = request.options,
                cardVersion = stopped.remainderCardVersion,
                approvedEdit = request.approvedEdit,
            )
            return leave(
                remainderRequest, delivery, isSend = true, rootRef = card.ref, rootVersion = card.cardVersion,
                priorConfirmed = prior + stopped.sent,
            ) { remainderRequest }
        }
        // Never asks for his finger for an answer that already runs.
        if (card.verifiesOwner(request) && runs[request.ref]?.isRunning == true) return null
        val target = pairing()
        return leave(request, delivery, isSend, rootRef = card.ref, rootVersion = card.cardVersion) {
            when {
                card.unlocksHost(request) -> when (val outcome = unlock.unlock()) {
                    is HostUnlock.Outcome.Unlocked -> request.copy(ownerVerified = OwnerProof.from(outcome))
                    HostUnlock.Outcome.Cancelled -> null
                    is HostUnlock.Outcome.Failed -> null.also { fail(request, ActionFailure(outcome.why, isRetryAllowed = true, kind = CallError.UNSENT)) }
                }
                card.verifiesOwner(request) -> {
                    val outcome = check.check("Confirm it’s you")
                    val why = when {
                        // The card went with its pairing.
                        pairing() != target -> return@leave null
                        outcome is OwnerCheck.Outcome.NotPassed -> outcome.why
                        cardNow()?.cardVersion != card.cardVersion -> "This changed while you confirmed. Nothing was sent from this phone."
                        outOfReach.value -> if (outOfReachReasonFlow.value == OutOfReachReason.UnknownPhone) {
                            "${LifeError.UnknownPhone.reason} Nothing was sent."
                        } else {
                            "Your computer stopped answering while you confirmed. Nothing was sent."
                        }
                        else -> null
                    }
                    if (outcome is OwnerCheck.Outcome.Passed && why == null) request.copy(ownerVerified = OwnerProof.from(outcome))
                    else null.also { fail(request, ActionFailure(why.orEmpty(), isRetryAllowed = true, kind = CallError.UNSENT)) }
                }
                else -> request
            }
        }
    }

    /** An answer that says nothing of the card's words, so it names no version: Later, Undo, his mark, or Stop while Life
     * changes a draft (which goes once his ask to change it has ended). Any other is refused. */
    fun tell(request: AnswerRequest, queueIfOutOfReach: Boolean = true): Job? {
        follow()
        val isLater = request == AnswerRequest.later(request.ref)
        val isOther = request == AnswerRequest.undoing(request.ref) || request == AnswerRequest.stoppingRevision(request.ref) ||
            request.rate?.let { request == AnswerRequest.rating(request.ref, it) } == true
        if (!isLater && !isOther) return null
        val delivery = if (isLater && queueIfOutOfReach) DeliveryMode.QUEUE_IF_OUT_OF_REACH else DeliveryMode.SEND_NOW
        if (delivery == DeliveryMode.SEND_NOW && outOfReach.value) return null
        return leave(request, delivery) {
            if (request.stopRevise == true) runs.states.first { it[request.ref]?.isRunning != true }
            request
        }
    }

    /**
     * Confirms an inline biometric check during a live Ask Life answer (`InlineFaceID`, row A097).
     * Never queues or auto-retries; sends `ownerVerified` strictly after `check` passes on the same pairing.
     */
    suspend fun confirmInline(ref: String, cardVersion: String): Boolean {
        follow()
        if (outOfReach.value || !leaving.add(ref)) return false
        val target = pairing()
        return try {
            val outcome = check.check("Confirm it’s you")
            if (outcome !is OwnerCheck.Outcome.Passed || pairing() != target || outOfReach.value) return false
            val request = AnswerRequest(
                ref = ref,
                options = listOf("confirm"),
                cardVersion = cardVersion,
                ownerVerified = OwnerProof.from(outcome),
            )
            send(request, target, DeliveryMode.SEND_NOW, isSend = false)
            runs[ref] is ActionState.Succeeded
        } finally {
            leaving -= ref
        }
    }

    /** `ask` as Life read it after his Check: an answer Life holds closes its card, so one still open with the same words
     * got none, and what he sent into silence is his to send again. The tap keeps its key, for a call that lands late. */
    fun checked(ask: RequestThreadItem): Job? {
        follow()
        val state = runs[ask.ref] as? ActionState.Failed
        if (!ask.isAnswerable || runs[ask.ref]?.isRunning == true || ask.ref in leaving) return null
        if (isLifesDoubt(ask)) return null
        unsure.value -= ask.ref
        val last = given[ask.ref]?.copy(ownerVerified = null) ?: return null
        if (ask.card?.mayHaveGone(last, state, last, emptyMap()) != true) return null
        return scope.launch { fail(last, ActionFailure.neverCame) }
    }

    private val readStartedAt = mutableMapOf<Long, Instant>()

    /** Marks the start of a read of Life's cards; pass the number it returns to `saw`. */
    fun beginRead(): Long {
        val turn = ++readTurn
        readStartedAt[turn] = runs.currentTime()
        return turn
    }

    /** The cards as Life read them last, from a read started at `readStarted` (`beginRead`). One closed by its record of
     * his send or of his discard says so by itself; one open again in a read started after his answer finished drops
     * the finished answer (never a running one, and never "may have gone" / "partly sent" for the same version). */
    fun saw(asks: Collection<RequestThreadItem>, readStarted: Long? = null) {
        val readAt = readStarted?.let { readStartedAt.remove(it) }
        if (readAt != null) {
            val openCards = asks.filter { it.isOpen && it.isAnswerable }.map { it.ref to it.card?.cardVersion }
            val dropped = runs.reconcileOpenCards(openCards, readAt) { it }
            for (ref in dropped) {
                given -= ref
                succeededAt -= ref
            }
        }
        for (ask in asks) {
            val activeRef = runs.cardAnswer(ask.ref)?.activeRef ?: ask.ref
            val last = given[activeRef] ?: given[ask.ref] ?: continue
            if (runs[activeRef] !is ActionState.Succeeded || ask.ref in leaving) continue
            val closed = ask.closed
            val shouldClear = if (closed != null) {
                closed.sent != null || closed.options.any { it.isDiscard && last.options == listOf(it.id) }
            } else {
                val isFreshRead = readStarted != null && (succeededAt[activeRef] ?: succeededAt[ask.ref])?.let { readStarted > it } == true
                ask.isOpen && ask.card != null && isFreshRead && (
                    last.edit != null || ask.card.options.any { it.isDiscard && last.options == listOf(it.id) }
                )
            }
            if (!shouldClear) continue
            given -= activeRef
            given -= ask.ref
            succeededAt -= activeRef
            succeededAt -= ask.ref
            runs.forget(activeRef)
            runs.forget(ask.ref)
            runs.forgetAnswer(ask.ref)
        }
    }

    /** Whether Life itself said that his answer to this same card may have gone: reading the card again settles nothing. */
    fun isLifesDoubt(ask: RequestThreadItem): Boolean {
        val card = ask.card?.takeIf { ask.isAnswerable } ?: return false
        if (unsure.value[ask.ref]?.let { it.isLifesWord && it.cardVersion == card.cardVersion } == true) return true
        val last = given[ask.ref]?.copy(ownerVerified = null) ?: return false
        val state = runs[ask.ref]
        return (state as? ActionState.Failed)?.failure?.kind == ActionFailure.LIFES_WORD && card.mayHaveGone(last, state, last, emptyMap())
    }

    /** Takes back an answer kept for later; refused once it is on its way. */
    fun cancelQueued(ref: String) = queue.cancel(ref)

    /** Saves a hand edit to a draft's words now, without sending or queuing offline (`AnswerRequest.editing`, A161). */
    suspend fun editDraft(request: AnswerRequest): ActionState {
        follow()
        if (request.edit == null || request.options.isNotEmpty()) {
            return ActionState.Failed(ActionFailure("That edit couldn’t be sent.", isRetryAllowed = false, kind = CallError.UNSENT))
        }
        if (outOfReach.value) {
            val why = (outOfReachReasonFlow.value ?: OutOfReachReason.NotAnswering).shortLine
            return ActionState.Failed(ActionFailure(why, isRetryAllowed = true, kind = CallError.UNSENT))
        }
        if (runs[request.ref]?.isRunning == true) return ActionState.anotherAnswerRunning
        val target = pairing() ?: return ActionState.notPaired
        return sendAndWait(request, target, DeliveryMode.SEND_NOW, isSend = false)
    }

    fun saidCaughtUp() = queue.saidCaughtUp()

    /** Life could not be reached: acts outside are off, his word about himself waits. */
    fun lost(reason: OutOfReachReason = OutOfReachReason.NotAnswering) {
        outOfReachReasonFlow.value = reason
        outOfReach.value = true
    }

    /** Life answered: what waited goes, in order, each once under its own tap's key. */
    fun reached(): Job {
        outOfReachReasonFlow.value = null
        outOfReach.value = false
        follow()
        return scope.launch {
            queue.flush(pairing() ?: return@launch) { entry ->
                val state = runs[entry.request.ref]?.takeIf { it.isRunning } ?: run(entry.request, entry.key, entry.pairingId)
                // One that stays queued settles nothing: the read it would ask for would only send it again at once.
                if ((state as? ActionState.Failed)?.failure?.canTryAgain != true) ended.tryEmit(entry.request.ref)
                state
            }
        }
    }

    private fun isOfCard(request: AnswerRequest, card: RequestForOwner): Boolean {
        val picked = card.picked(request)
        return request.ref == card.ref && request.ownerVerified == null && picked.size == request.options.size &&
            (request.cardVersion == card.cardVersion || (request.cardVersion == null && picked.isNotEmpty() && picked.all { it.isPutOff }))
    }

    /** The answer `ready` gives (null: none), sent to the pairing held at the tap and no other. One at a time per card. */
    private fun leave(
        request: AnswerRequest,
        delivery: DeliveryMode,
        isSend: Boolean = false,
        rootRef: String = request.ref,
        rootVersion: String? = request.cardVersion,
        priorConfirmed: Int = 0,
        ready: suspend () -> AnswerRequest?,
    ): Job? {
        val target = pairing()
        if (!leaving.add(rootRef)) return null
        return scope.launch {
            val answer = try {
                ready()
            } finally {
                leaving -= rootRef
            }
            if (answer != null) {
                send(answer, target, delivery, isSend, rootRef = rootRef, rootVersion = rootVersion, priorConfirmed = priorConfirmed)
            }
        }
    }

    /**
     * Door entry 1 for typed chat sends: checks reach before asking, submits the owner's own words with NO key
     * (`submit_request_for_owner` `typed`), reports `(ref, cardVersion)` via `asked`, checks reach and captured pairing
     * again before answering, then answers `send` under the captured pairing. Never queues.
     */
    suspend fun askAndSendTyped(
        card: OwnerComposedMessage,
        isReachable: () -> Boolean,
        sameSecond: () -> List<String> = { emptyList() },
        asked: (ref: String, cardVersion: String) -> Unit = { _, _ -> },
    ): ChatAnswerEnd {
        follow()
        val target = pairing()
        val submit = submitTyped
        if (submit == null || target == null || outOfReach.value || !isReachable()) return ChatAnswerEnd.OutOfReach
        val extra = card.sameSecond ?: sameSecond().takeIf { it.isNotEmpty() }
        val prepared = if (card.seenUpTo != null && extra != null) card.copy(sameSecond = extra) else card
        val submission = try {
            submit.submit(prepared, target)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return if (isReachable()) ChatAnswerEnd.NotAsked(CallError.of(e).reason) else ChatAnswerEnd.OutOfReach
        }
        follow()
        if (pairing() != target) return ChatAnswerEnd.Answered(submission.ref, ActionState.Failed(ActionFailure.of(CallError.NotPaired)))
        asked(submission.ref, submission.cardVersion)
        if (outOfReach.value || !isReachable()) return ChatAnswerEnd.OutOfReach
        val request = AnswerRequest(submission.ref, listOf(OwnerComposedMessage.SEND), cardVersion = submission.cardVersion)
        val state = sendAndWait(request, target, DeliveryMode.SEND_NOW, isSend = true)
        return ChatAnswerEnd.Answered(submission.ref, state)
    }

    /**
     * Door entry 2 for typed chat sends: answers an already-asked typed card by `(ref, cardVersion)` under the
     * captured pairing and caller's reach check (a retry, or a stopped run's remainder). Never queues.
     */
    suspend fun answerTypedCard(
        ref: String,
        cardVersion: String,
        options: List<String> = listOf(OwnerComposedMessage.SEND),
        isReachable: () -> Boolean,
    ): ChatAnswerEnd {
        follow()
        val target = pairing()
        if (target == null || outOfReach.value || !isReachable()) return ChatAnswerEnd.OutOfReach
        val request = AnswerRequest(ref, options, cardVersion = cardVersion)
        val state = sendAndWait(request, target, DeliveryMode.SEND_NOW, isSend = true)
        return ChatAnswerEnd.Answered(ref, state)
    }

    /**
     * Door entry 3 for Life's drafts shown in a chat: reuses `Answers`'s single send/answer path, durable tap keys, and
     * captured pairing. Outward sends (`isSend = true`) check both Life reach and the draft's own network (`isReachable`);
     * answers that send nothing (`revise`, `later`, `no-reply`) check Life reach alone. Never queues.
     */
    suspend fun answerDraftCard(
        request: AnswerRequest,
        isSend: Boolean,
        isReachable: () -> Boolean,
    ): ChatAnswerEnd {
        follow()
        val target = pairing()
        if (target == null || outOfReach.value || (isSend && !isReachable())) return ChatAnswerEnd.OutOfReach
        val priorState = runs[request.ref]
        val priorGiven = given[request.ref]
        val alreadyUnsure = (isSend && unsure.value[request.ref]?.let { it.cardVersion == request.cardVersion } == true) ||
            (priorState is ActionState.Failed && priorGiven?.copy(ownerVerified = null) == request &&
                (priorState.failure.mayHaveHappened || (isSend && DraftDelivery.of(priorState) is DraftDelivery.MayHaveGone)))
        val alreadySentInPart = priorState != null && priorGiven != null && priorGiven.ref == request.ref &&
            priorGiven.cardVersion == request.cardVersion && DraftDelivery.of(priorState) is DraftDelivery.PartlySent
        if (alreadyUnsure || alreadySentInPart) {
            val fallback = ActionFailure("Life isn’t sure if this sent.", isRetryAllowed = false, mayHaveHappened = true, kind = ActionFailure.LIFES_WORD)
            return ChatAnswerEnd.Answered(request.ref, priorState ?: ActionState.Failed(fallback))
        }
        val state = sendAndWait(request, target, DeliveryMode.SEND_NOW, isSend = isSend)
        return ChatAnswerEnd.Answered(request.ref, state)
    }

    private suspend fun send(
        request: AnswerRequest,
        target: String?,
        delivery: DeliveryMode,
        isSend: Boolean,
        rootRef: String = request.ref,
        rootVersion: String? = request.cardVersion,
        priorConfirmed: Int = 0,
    ) {
        sendAndWait(request, target, delivery, isSend, rootRef = rootRef, rootVersion = rootVersion, priorConfirmed = priorConfirmed)
    }

    private suspend fun sendAndWait(
        request: AnswerRequest,
        target: String?,
        delivery: DeliveryMode,
        isSend: Boolean,
        rootRef: String = request.ref,
        rootVersion: String? = request.cardVersion,
        priorConfirmed: Int = 0,
    ): ActionState {
        follow()
        val isRunning = runs[request.ref]?.isRunning == true
        val route = AnswerRoute.of(
            request, target, runs.pairing, isRunning, runs.runningAnswer(request.ref), delivery, outOfReach.value,
        )
        return when (route) {
            AnswerRoute.Refused -> ActionFailure.of(CallError.NotPaired).let { failure ->
                fail(request, failure)
                ActionState.Failed(failure)
            }
            // The pairing it was for is gone: never touch the new pairing's runs.
            AnswerRoute.NotPaired -> ActionState.Failed(ActionFailure.of(CallError.NotPaired))
            AnswerRoute.SameAnswerRunning, AnswerRoute.AnotherAnswerRunning -> runs[request.ref] ?: ActionState.Idle
            is AnswerRoute.Queued -> {
                queue.add(request, taps.key(request, route.pairingId), route.pairingId)
                runs[request.ref] ?: ActionState.Idle
            }
            is AnswerRoute.SendNow -> {
                // The newest answer stands: one kept for later never follows it.
                queue.cancel(request.ref)
                val key = taps.durableKey(request, route.pairingId)
                if (key == null) {
                    val failure = ActionFailure("Could not save this answer on your phone. Nothing was sent.", isRetryAllowed = true, kind = CallError.UNSENT)
                    fail(request, failure)
                    return ActionState.Failed(failure)
                }
                val state = run(
                    request, key, route.pairingId, rootRef = rootRef, rootVersion = rootVersion, priorConfirmed = priorConfirmed,
                )
                if (runs.pairing != route.pairingId) return state
                if (isSend && DraftDelivery.of(state) is DraftDelivery.MayHaveGone) {
                    val failure = (state as? ActionState.Failed)?.failure
                    unsure.value += request.ref to UnsureSend(request.cardVersion, isLifesWord = failure?.kind == ActionFailure.LIFES_WORD)
                }
                ended.tryEmit(request.ref)
                state
            }
        }
    }

    private suspend fun run(
        request: AnswerRequest,
        key: String,
        pairingId: String,
        rootRef: String = request.ref,
        rootVersion: String? = request.cardVersion,
        priorConfirmed: Int = 0,
    ): ActionState {
        given[request.ref] = request
        succeededAt -= request.ref
        val run = runs.performAnswer(
            request, request.ref, key, rootRef = rootRef, rootVersion = rootVersion, priorConfirmed = priorConfirmed,
            succeeded = {
                if (runs.pairing == pairingId) succeededAt[request.ref] = readTurn
            },
        ) { emit ->
            actions.answer(request, key, pairingId, isPaired = { pairing() == pairingId }, emit)
        }
        follow()
        if (runs.pairing != pairingId) return ActionState.Idle
        // Silenced, its key stays: the same tap may already run again with it.
        if (run.isSilenced) {
            if ((run.outcome as? ActionState.Failed)?.failure?.mayBeLost == true) taps.markMayBeLost(request)
        } else {
            taps.ended(request, run.outcome)
        }
        return run.outcome
    }

    private suspend fun fail(request: AnswerRequest, failure: ActionFailure) {
        given[request.ref] = request
        succeededAt -= request.ref
        runs.perform(request.ref) { emit ->
            emit(ActionEvent.Started)
            emit(ActionEvent.Failed(failure))
        }
    }

    /** Another Life, or none, since: only what is of the pairing held now stays. That is something when the app started
     * while the phone could not read its pairing, and reads it now. */
    private fun follow() {
        val now = pairing()
        if (now == runs.pairing) return
        runs.startOver(now)
        taps.startOver(now)
        queue.startOver(now)
        given.clear()
        succeededAt.clear()
        unsure.value = emptyMap()
    }
}
