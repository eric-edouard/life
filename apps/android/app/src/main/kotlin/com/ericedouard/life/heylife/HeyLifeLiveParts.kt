package com.ericedouard.life.heylife

import com.ericedouard.life.spokenask.HeyLifeAudioWindow
import com.ericedouard.life.spokenask.HeyLifeVerified
import com.ericedouard.life.spokenask.SpokenAskState
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A wake cancel queued until the host acknowledges it (survives offline gaps and restarts). */
@kotlinx.serialization.Serializable
data class PendingWakeCancel(
    val pairingId: String,
    val wakeStartMs: Long,
    val wroteAtMs: Long,
    val cancelReason: String? = null,
)

internal data class SpeculativeOutcome(
    val snap: HeyLifeAudioWindow,
    val verdict: HeyLifeVerified? = null,
    val serverError: HeyLifeServerError? = null,
)

internal data class SpeculativeVerify(
    val askId: String,
    val lastVoiceMs: Long,
    val isContinuation: Boolean,
    val coveredFullPadding: Boolean,
    val nonVoiceFramesAfterStart: MutableList<Pair<Long, Long>> = mutableListOf(),
    val job: Deferred<SpeculativeOutcome?>,
) {
    fun sawNewAudioBeforePadding(snapToMs: Long): Boolean =
        nonVoiceFramesAfterStart.any { (startMs, endMs) ->
            endMs > snapToMs && startMs < lastVoiceMs + HeyLifeLiveCoordinator.SPEECH_PADDING_MS
        }
}

/**
 * Persists and retries host wake cancellations until acknowledged, deduplicating wakes within
 * [SpokenAskState.SAME_WAKE_WITHIN_MS] and purging entries belonging to other pairings on re-pair.
 */
internal class PendingWakeCancelQueue(
    private val scope: CoroutineScope,
    private val pairingId: () -> String?,
    private val cancelTurn: suspend (wakeStartMs: Long, wroteAtMs: Long, cancelReason: String?) -> Boolean,
    private val loadPendingCancels: () -> List<PendingWakeCancel>,
    private val savePendingCancels: (List<PendingWakeCancel>) -> Unit,
    private val onDelivered: (activePairing: String) -> Unit,
) {
    private val pending = mutableListOf<PendingWakeCancel>()
    private var loaded = false
    private var flushJob: Job? = null

    fun flush() {
        ensureLoaded()
        val activePairing = pairingId() ?: return
        if (pending.none { it.pairingId == activePairing }) return
        if (flushJob?.isActive == true) return
        flushJob = scope.launch {
            while (true) {
                val next = pending.firstOrNull { it.pairingId == activePairing } ?: break
                val delivered = try {
                    cancelTurn(next.wakeStartMs, next.wroteAtMs, next.cancelReason)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    false
                }
                if (!delivered || pairingId() != activePairing) break
                pending.remove(next)
                persist()
                onDelivered(activePairing)
            }
        }
    }

    suspend fun flushNow(): Boolean = withContext(scope.coroutineContext) {
        flush()
        flushJob?.join()
        val activePairing = pairingId() ?: return@withContext true
        pending.none { it.pairingId == activePairing }
    }

    fun enqueue(
        activePairing: String,
        wakeStartsMs: List<Long>,
        wroteAtMs: Long,
        cancelReason: String?,
    ) {
        ensureLoaded()
        var changed = false
        wakeStartsMs.forEachIndexed { index, wakeStartMs ->
            val reasonForWake = if (index == 0) cancelReason else null
            if (pending.none {
                    it.pairingId == activePairing &&
                        abs(it.wakeStartMs - wakeStartMs) <= SpokenAskState.SAME_WAKE_WITHIN_MS &&
                        it.cancelReason == reasonForWake
                }
            ) {
                pending += PendingWakeCancel(activePairing, wakeStartMs, wroteAtMs, reasonForWake)
                changed = true
            }
        }
        if (changed) persist()
        flush()
    }

    fun hasAny(activePairing: String, wakeStartsMs: List<Long>): Boolean =
        pending.any { it.pairingId == activePairing && it.wakeStartMs in wakeStartsMs }

    fun onPairingChanged(activePairingId: String?) {
        flushJob?.cancel()
        flushJob = null
        ensureLoaded()
        if (pending.removeAll { it.pairingId != activePairingId }) {
            persist()
        }
    }

    private fun ensureLoaded() {
        if (loaded) return
        loaded = true
        pending.addAll(runCatching { loadPendingCancels() }.getOrDefault(emptyList()))
    }

    private fun persist() {
        runCatching { savePendingCancels(pending.toList()) }
    }
}
