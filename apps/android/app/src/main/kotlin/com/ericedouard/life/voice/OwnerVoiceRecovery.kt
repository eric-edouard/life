package com.ericedouard.life.voice

import com.ericedouard.life.connector.LifeError
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Cache key scoping a validated recovery candidate to one pairing and voice turn (`OwnerVoiceTurnKey`). */
data class OwnerVoiceTurnKey(val pairing: String, val jobId: String, val turnIndex: Int) {
    val normalizedJobId: String = jobId.lowercase()

    override fun equals(other: Any?): Boolean =
        other is OwnerVoiceTurnKey && pairing == other.pairing && normalizedJobId == other.normalizedJobId && turnIndex == other.turnIndex

    override fun hashCode(): Int {
        var result = pairing.hashCode()
        result = 31 * result + normalizedJobId.hashCode()
        result = 31 * result + turnIndex
        return result
    }
}

/**
 * Pure visibility rules, retry policy, state machine, and plain copy for inline owner-voice recovery
 * (`OwnerVoiceRecovery.swift`, rows A036 & C68).
 */
object OwnerVoiceRecovery {
    const val REFUSAL_MESSAGE = "Life didn’t recognize your voice. Say “Hey Life” to try again."
    const val ACTION_LABEL = "That was me"
    const val CONFIRM_PROMPT = "Is this you?"
    const val CONFIRM_BUTTON_LABEL = "Me"
    const val ADDED_MESSAGE = "Voice updated"
    /** In place of Life's directions to another device, once this one can record, and once a voice is known. */
    const val RECORD_MESSAGE = "Life doesn’t know your voice yet. Record it, then ask again."
    const val KNOWN_MESSAGE = "Life knows your voice now. You can ask again."

    /** Pendant inline action applies strictly to owner guesses ("Maybe you"). */
    fun canConfirmOwnerGuess(isGuess: Boolean, isOwner: Boolean): Boolean = isGuess && isOwner

    /** Eligible only when `jobId` is a valid UUID and `turnIndex` is non-negative. */
    fun canConfirmTurn(jobId: String, turnIndex: Int): Boolean =
        turnIndex >= 0 && runCatching { UUID.fromString(jobId) }.isSuccess

    /** True when the server specifically refused because no owner voice profile exists yet. */
    fun isNoVoiceProfileMessage(failure: String): Boolean {
        val lower = failure.lowercase()
        return lower.contains("doesn’t know your voice") || lower.contains("doesn't know your voice")
    }

    /** Recording sets up a voice only where the refusal and his computer both say none is: an unread status, or a voice
     * that wasn't recognized, is no missing setup. */
    fun canRecordMissingVoice(failure: String, status: OwnerVoiceStatus?): Boolean =
        isNoVoiceProfileMessage(failure) && status?.state == OwnerVoiceStatus.State.Needed && status.canRecord

    /** What to say under an ask refused for a missing voice. Null: Life's own words, for nothing here settles it. */
    fun missingVoiceMessage(failure: String, status: OwnerVoiceStatus?): String? = when {
        canRecordMissingVoice(failure, status) -> RECORD_MESSAGE
        isNoVoiceProfileMessage(failure) && status?.state == OwnerVoiceStatus.State.Ready -> KNOWN_MESSAGE
        else -> null
    }

    /** Eligible only on a failed, unanswered spoken entry with a valid voice-refusal turn ref on a paired host. */
    fun canConfirmSpokenRefusal(
        isFailed: Boolean,
        hasAnswer: Boolean,
        jobId: String?,
        turnIndex: Int?,
        isHostSupported: Boolean,
    ): Boolean {
        if (!isFailed || hasAnswer || !isHostSupported || jobId == null || turnIndex == null) return false
        return canConfirmTurn(jobId, turnIndex)
    }

    /** Inline confirmation state machine; failures and rare refusals hide quietly (zero error states). */
    enum class ConfirmState {
        Hidden,
        Ready,
        Listening,
        Confirming,
        Added;

        val resultMessage: String? get() = if (this == Added) ADDED_MESSAGE else null
    }

    /** Runs confirm with one automatic retry on transient failure; then offers the pill again, the tap being safe to repeat; hides quietly on pairing change, cancellation, 403/404, or refusal. */
    suspend fun confirmWithSingleRetry(
        stillValid: () -> Boolean = { true },
        attempt: suspend () -> Boolean,
    ): ConfirmState {
        for (index in 0..1) {
            if (!stillValid()) return ConfirmState.Hidden
            try {
                return if (attempt()) ConfirmState.Added else ConfirmState.Hidden
            } catch (_: CancellationException) {
                return ConfirmState.Hidden
            } catch (e: LifeError) {
                if (e is LifeError.Failed && e.refusesVoiceSetup) return ConfirmState.Hidden
                if (index == 1) return ConfirmState.Ready
            } catch (_: Throwable) {
                if (index == 1) return ConfirmState.Ready
            }
        }
        return ConfirmState.Hidden
    }
}

/**
 * Batches `POST /owner-voice/candidates` (`exact: true`) lookups in sequential chunks of `<= 50` turns with at most
 * one request in flight, bounded LRU cache keyed by `(pairing, jobId, turnIndex)`, 10-minute negative TTL for explicit
 * `unavailable` turns, and 5-second failure cooldown per pairing (`OwnerVoiceCandidateBatcher` in Swift).
 */
class OwnerVoiceCandidateBatcher(
    private val scope: CoroutineScope,
    private val capacity: Int = DEFAULT_CAPACITY,
    private val negativeTtlMillis: Long = DEFAULT_NEGATIVE_TTL_MILLIS,
    private val failureCooldownMillis: Long = DEFAULT_FAILURE_COOLDOWN_MILLIS,
    private val batchLimit: Int = OwnerVoiceExactCandidates.MAX_BATCH_SIZE,
    private val nowMillis: () -> Long = System::currentTimeMillis,
    private val onChanged: () -> Unit = {},
) {
    private sealed interface CacheEntry {
        data class Candidate(val clip: VoiceClip) : CacheEntry
        data class Unavailable(val atMillis: Long) : CacheEntry
    }

    private data class PendingBatch(
        val pairing: String,
        val turns: List<VoiceTurn>,
        val fetch: suspend (List<VoiceTurn>) -> OwnerVoiceExactCandidates,
    )

    private val lock = Any()
    private val cached = LinkedHashMap<OwnerVoiceTurnKey, CacheEntry>()
    private val maxCapacity = capacity.coerceAtLeast(1)
    private val maxBatch = batchLimit.coerceIn(1, OwnerVoiceExactCandidates.MAX_BATCH_SIZE)
    private var inFlight: Job? = null
    private var inFlightPairing: String? = null
    private var inFlightTurns: Set<OwnerVoiceTurnKey> = emptySet()
    private val invalidatedInFlight = mutableSetOf<OwnerVoiceTurnKey>()
    private var pending: PendingBatch? = null
    private val lastFailureByPairing = mutableMapOf<String, Long>()
    private var cooldownJob: Job? = null

    val cachedCount: Int get() = synchronized(lock) { cached.size }

    fun candidate(pairing: String, jobId: String, turnIndex: Int): VoiceClip? = synchronized(lock) {
        val key = OwnerVoiceTurnKey(pairing, jobId, turnIndex)
        val entry = cached[key] as? CacheEntry.Candidate ?: return null
        if (!entry.clip.isPlayableWithWords) return null
        touchLocked(key, entry)
        entry.clip
    }

    fun hasUnavailableResult(pairing: String, jobId: String, turnIndex: Int): Boolean = synchronized(lock) {
        val key = OwnerVoiceTurnKey(pairing, jobId, turnIndex)
        val entry = cached[key] as? CacheEntry.Unavailable ?: return false
        nowMillis() - entry.atMillis < negativeTtlMillis
    }

    fun invalidate(pairing: String, jobId: String, turnIndex: Int) {
        synchronized(lock) {
            val key = OwnerVoiceTurnKey(pairing, jobId, turnIndex)
            cached.remove(key)
            if (inFlight != null) invalidatedInFlight.add(key)
        }
        onChanged()
    }

    fun clear() {
        val jobsToCancel = synchronized(lock) {
            val jobs = listOfNotNull(cooldownJob, inFlight)
            cooldownJob = null
            clearInFlightLocked()
            pending = null
            cached.clear()
            lastFailureByPairing.clear()
            jobs
        }
        jobsToCancel.forEach { it.cancel() }
        onChanged()
    }

    fun resolve(
        pairing: String,
        turns: List<VoiceTurn>,
        fetch: suspend (List<VoiceTurn>) -> OwnerVoiceExactCandidates,
    ) {
        var jobToCancel: Job? = null
        var jobToStart: Job? = null
        synchronized(lock) {
            val uncached = uncachedTurnsLocked(pairing, turns, pruneExpired = true)
            if (uncached.isEmpty()) return

            if (inFlight != null) {
                val queued = uncached.filter { turn ->
                    pairing != inFlightPairing || OwnerVoiceTurnKey(pairing, turn.jobId, turn.turnIndex) !in inFlightTurns
                }
                if (queued.isNotEmpty()) enqueuePendingLocked(pairing, queued, fetch)
                return
            }

            val remaining = remainingCooldownLocked(pairing)
            if (remaining != null) {
                enqueuePendingLocked(pairing, uncached, fetch)
                jobToStart = scheduleCooldownRetryLocked(remaining)
                return@synchronized
            }

            jobToCancel = cooldownJob
            cooldownJob = null
            val toStart = pending?.takeIf { it.pairing == pairing }?.let { existing ->
                pending = null
                deduplicate(existing.turns + uncached)
            } ?: uncached
            jobToStart = startLocked(PendingBatch(pairing, toStart, fetch))
        }
        jobToCancel?.cancel()
        jobToStart?.start()
    }

    suspend fun waitForIdle() {
        while (true) {
            val active = synchronized(lock) { inFlight } ?: break
            active.join()
        }
    }

    private fun enqueuePendingLocked(
        pairing: String,
        turns: List<VoiceTurn>,
        fetch: suspend (List<VoiceTurn>) -> OwnerVoiceExactCandidates,
    ) {
        val existing = pending
        pending = if (existing != null && existing.pairing == pairing) {
            PendingBatch(pairing, deduplicate(existing.turns + turns), fetch)
        } else {
            PendingBatch(pairing, turns, fetch)
        }
    }

    private fun remainingCooldownLocked(pairing: String): Long? {
        if (failureCooldownMillis <= 0L) return null
        val failedAt = lastFailureByPairing[pairing] ?: return null
        val elapsed = nowMillis() - failedAt
        if (elapsed >= failureCooldownMillis) {
            lastFailureByPairing.remove(pairing)
            return null
        }
        return (failureCooldownMillis - elapsed).coerceAtLeast(0L)
    }

    private fun scheduleCooldownRetryLocked(delayMillis: Long): Job? {
        if (cooldownJob != null) return null
        // LAZY ensures `cooldownJob` is published before the coroutine can run and clear it on another thread.
        lateinit var job: Job
        job = scope.launch(start = CoroutineStart.LAZY) {
            delay(delayMillis)
            var nextJob: Job? = null
            synchronized(lock) {
                if (cooldownJob !== job) return@launch
                cooldownJob = null
                if (inFlight != null) return@launch
                val next = pending ?: return@launch
                val waiting = remainingCooldownLocked(next.pairing)
                if (waiting != null) {
                    nextJob = scheduleCooldownRetryLocked(waiting)
                    return@synchronized
                }
                pending = null
                val remaining = uncachedTurnsLocked(next.pairing, next.turns, pruneExpired = true)
                if (remaining.isNotEmpty()) nextJob = startLocked(PendingBatch(next.pairing, remaining, next.fetch))
            }
            nextJob?.start()
        }
        cooldownJob = job
        return job
    }

    private fun startLocked(batch: PendingBatch): Job {
        val chunk = batch.turns.take(maxBatch)
        val remainder = batch.turns.drop(maxBatch)
        val chunkKeys = chunk.map { OwnerVoiceTurnKey(batch.pairing, it.jobId, it.turnIndex) }.toSet()

        inFlightPairing = batch.pairing
        inFlightTurns = chunkKeys
        invalidatedInFlight.clear()

        // LAZY ensures `inFlight` is assigned under `lock` before the coroutine can complete and clear it.
        lateinit var job: Job
        job = scope.launch(start = CoroutineStart.LAZY) {
            var shouldContinueRemainder = false
            var changed = false
            var nextJob: Job? = null
            try {
                val reply = batch.fetch(chunk)
                synchronized(lock) {
                    if (inFlight !== job) return@launch
                    lastFailureByPairing.remove(batch.pairing)
                    if (!reply.isEmpty) {
                        val recordedAt = nowMillis()
                        val positiveKeys = mutableSetOf<OwnerVoiceTurnKey>()
                        for (clip in reply.candidates) {
                            if (!clip.isPlayableWithWords) continue
                            val key = OwnerVoiceTurnKey(batch.pairing, clip.jobId, clip.turnIndex)
                            if (key in invalidatedInFlight) continue
                            positiveKeys += key
                            touchLocked(key, CacheEntry.Candidate(clip))
                        }
                        for (turn in reply.unavailable) {
                            val key = OwnerVoiceTurnKey(batch.pairing, turn.jobId, turn.turnIndex)
                            if (key in chunkKeys && key !in positiveKeys && key !in invalidatedInFlight) {
                                touchLocked(key, CacheEntry.Unavailable(recordedAt))
                            }
                        }
                        evictIfNeededLocked()
                        changed = true
                        shouldContinueRemainder = true
                    }
                }
            } catch (e: CancellationException) {
                synchronized(lock) {
                    if (inFlight === job) clearInFlightLocked()
                }
                throw e
            } catch (_: Throwable) {
                // Network failure or server error: never cache anything; cool down retries for this pairing.
                synchronized(lock) {
                    if (inFlight === job) lastFailureByPairing[batch.pairing] = nowMillis()
                }
            }

            if (changed) onChanged()

            synchronized(lock) {
                if (inFlight !== job) return@launch
                clearInFlightLocked()

                if (shouldContinueRemainder && remainder.isNotEmpty()) {
                    val nextTurns = pending?.takeIf { it.pairing == batch.pairing }?.let { existing ->
                        pending = null
                        deduplicate(remainder + existing.turns)
                    } ?: remainder
                    val remaining = uncachedTurnsLocked(batch.pairing, nextTurns, pruneExpired = true)
                    if (remaining.isNotEmpty()) {
                        nextJob = startLocked(PendingBatch(batch.pairing, remaining, batch.fetch))
                    }
                }

                if (nextJob == null) {
                    val next = pending
                    if (next != null) {
                        val waiting = remainingCooldownLocked(next.pairing)
                        if (waiting != null) {
                            nextJob = scheduleCooldownRetryLocked(waiting)
                        } else {
                            pending = null
                            val remaining = uncachedTurnsLocked(next.pairing, next.turns, pruneExpired = true)
                            if (remaining.isNotEmpty()) nextJob = startLocked(PendingBatch(next.pairing, remaining, next.fetch))
                        }
                    }
                }
            }
            nextJob?.start()
        }
        inFlight = job
        return job
    }

    private fun clearInFlightLocked() {
        inFlight = null
        inFlightPairing = null
        inFlightTurns = emptySet()
        invalidatedInFlight.clear()
    }

    private fun touchLocked(key: OwnerVoiceTurnKey, entry: CacheEntry) {
        cached.remove(key)
        cached[key] = entry
    }

    private fun evictIfNeededLocked() {
        while (cached.size > maxCapacity) {
            val oldest = cached.keys.firstOrNull() ?: break
            cached.remove(oldest)
        }
    }

    private fun isExpired(entry: CacheEntry, now: Long): Boolean =
        entry is CacheEntry.Unavailable && now - entry.atMillis >= negativeTtlMillis

    private fun uncachedTurnsLocked(pairing: String, turns: List<VoiceTurn>, pruneExpired: Boolean): List<VoiceTurn> {
        val now = nowMillis()
        return deduplicate(turns).filter { turn ->
            if (!OwnerVoiceRecovery.canConfirmTurn(turn.jobId, turn.turnIndex)) return@filter false
            val key = OwnerVoiceTurnKey(pairing, turn.jobId, turn.turnIndex)
            val entry = cached[key] ?: return@filter true
            if (isExpired(entry, now)) {
                if (pruneExpired) cached.remove(key)
                true
            } else {
                touchLocked(key, entry)
                false
            }
        }
    }

    private fun deduplicate(turns: List<VoiceTurn>): List<VoiceTurn> {
        val seen = mutableSetOf<String>()
        return turns.filter { seen.add("${it.jobId.lowercase()}#${it.turnIndex}") }
    }

    companion object {
        const val DEFAULT_CAPACITY = 500
        const val DEFAULT_NEGATIVE_TTL_MILLIS = 600_000L
        const val DEFAULT_FAILURE_COOLDOWN_MILLIS = 5_000L
    }
}
