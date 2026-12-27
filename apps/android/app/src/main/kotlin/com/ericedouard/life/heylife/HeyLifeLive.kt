package com.ericedouard.life.heylife

import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Ogg Opus window handed to live preview and verified auto-send. */
class HeyLifeAudioWindow(
    val ogg: ByteArray,
    val fromMs: Long,
    val toMs: Long,
    val isContinuation: Boolean = false,
)

/** One timestamped live Opus packet carrying pendant boot, page index, and uptime metadata for loss/restart checks. */
class LiveOpusPacket(
    val startMs: Long,
    val boot: Long,
    val pageIndex: Long,
    val uptimeMs: Long?,
    val data: ByteArray,
)

/** Verified spoken ask payload forwarded to `ask_life` with exact `closed` and `isPartlyUnconfirmed` flags. */
data class HeyLifeVerifiedSend(
    val askId: String,
    val text: String,
    val wakeStartMs: Long,
    val speechStartMs: Long,
    val wroteAtMs: Long,
    val isClosed: Boolean,
    val isPartlyUnconfirmed: Boolean,
)

/** Result/progress updates from sending a verified Hey Life ask via `ask_life`. */
sealed interface HeyLifeSendOutcome {
    data class Answering(val entry: Int, val step: String? = null) : HeyLifeSendOutcome
    data class Answered(val entry: Int, val firstLine: String? = null) : HeyLifeSendOutcome
    data class EntryEnded(val entry: Int, val line: String, val canContinue: Boolean = false) : HeyLifeSendOutcome
    data class Held(val reason: String) : HeyLifeSendOutcome
    data object Accepted : HeyLifeSendOutcome
    data object Rejected : HeyLifeSendOutcome
}

/** Minimal thread entry projection used to reconcile pendant batch-fallback asks back into [HeyLifeSession]. */
data class HeyLifeThreadUpdate(
    val wakeStartMs: Long,
    val entry: Int,
    val answer: String?,
    val error: String?,
    val canContinue: Boolean,
    val step: String?,
)

/** Minimal quiet-range interval used to avoid adding a `heylife -> voice` or `heylife -> wake` dependency edge. */
data class QuietInterval(val pairingId: String, val startMs: Long, val endMs: Long)

/** Pure quiet overlap check across playback, active phone dictation, and queued quiet-range outbox spans. */
fun isHeyLifeRangeQuiet(
    startMs: Long,
    endMs: Long,
    isPlaybackHeard: Boolean,
    isDictating: Boolean,
    outboxIntervals: List<QuietInterval>,
    pairingId: String?,
): Boolean {
    if (isPlaybackHeard || isDictating) return true
    if (pairingId == null) return false
    return outboxIntervals.any { it.pairingId == pairingId && it.startMs < endMs && startMs < it.endMs }
}

/**
 * Checks whether a live Opus window crossed a pendant restart (`boot` changed or `uptime` went backwards) or lost
 * more than `maxLostMs` of real audio above single-packet jitter (`packetMs`).
 */
fun hasExcessiveLossOrRestart(
    packets: List<LiveOpusPacket>,
    packetMs: Long = 20L,
    maxLostMs: Long = 200L,
): Boolean {
    if (packets.size < 2) return false
    var lostMs = 0L
    for (i in 1 until packets.size) {
        val left = packets[i - 1]
        val right = packets[i]
        if (left.boot != right.boot) return true
        val gap = if (right.pageIndex != left.pageIndex && left.uptimeMs != null && right.uptimeMs != null) {
            val delta = right.uptimeMs - left.uptimeMs
            if (delta < 0L) return true
            delta - packetMs
        } else {
            right.startMs - (left.startMs + packetMs)
        }
        if (gap > packetMs) {
            lostMs += gap
            if (lostMs > maxLostMs) return true
        }
    }
    return false
}

/** A wake cancel queued until the host acknowledges it (survives offline gaps and restarts). */
@kotlinx.serialization.Serializable
data class PendingWakeCancel(
    val pairingId: String,
    val wakeStartMs: Long,
    val wroteAtMs: Long,
    val cancelReason: String? = null,
)

/**
 * Live coordinator for Order V5b:
 * - Silence timer clock (`1200 ms`, gated on `MIN_SPOKEN_MS`) + max listening cap (`120 s`) run on coroutines even when
 *   the pendant sends nothing during silence.
 * - Polls live words and drives two-preview `HeyLifeRequestEnd` close and spoken-cancel, preserving `closed` through
 *   `sendVerified`.
 * - Runs a single 12 s `verifiedWords` attempt (never retried), branching on HTTP 503 `held`/`transcription_off`/`identity_busy`.
 * - Cancels in-flight verification when speech resumes before a close, persists and retries host wake cancellations
 *   (across all joined wakes), and blocks auto-send on quiet-range overlap.
 */
class HeyLifeLiveCoordinator(
    private val scope: CoroutineScope,
    val session: HeyLifeSession = HeyLifeSession(),
    val cueRouter: HeyLifeCueRouter = HeyLifeCueRouter(),
    private val pairingId: () -> String?,
    private val isQuiet: suspend (startMs: Long, endMs: Long) -> Boolean = { _, _ -> false },
    private val isQuietNow: () -> Boolean = { false },
    private val isDictating: () -> Boolean = { false },
    private val isOnMainScreen: () -> Boolean = { false },
    private val audioWindow: suspend (startAfterMs: Long?, throughMs: Long?) -> HeyLifeAudioWindow? = { _, _ -> null },
    private val fetchWords: suspend (HeyLifeAudioWindow) -> HeyLifeWords? = { null },
    private val fetchRequestEnd: suspend (List<String>) -> HeyLifeRequestEndReading? = { null },
    private val fetchVerified: suspend (HeyLifeAudioWindow) -> HeyLifeVerified = { HeyLifeVerified() },
    /** A new ask was heard, at its wake. */
    private val onAskHeard: (askId: String) -> Unit = {},
    private val sendVerified: suspend (HeyLifeVerifiedSend, onProgress: (HeyLifeSendOutcome) -> Unit) -> HeyLifeSendOutcome = { _, _ -> HeyLifeSendOutcome.Accepted },
    private val cancelTurn: suspend (wakeStartMs: Long, wroteAtMs: Long, cancelReason: String?) -> Boolean = { _, _, _ -> true },
    private val loadPendingCancels: () -> List<PendingWakeCancel> = { emptyList() },
    private val savePendingCancels: (List<PendingWakeCancel>) -> Unit = {},
    private val stopTurn: suspend (askId: String, wakeStartMs: Long) -> Pair<Boolean, String?> = { _, _ -> false to null },
    private val emitCue: (HeyLifeCueRouter.Output) -> Unit = {},
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val livePollMs: Long = 1_000L,
    private val quietEndMs: Long = HeyLifeState.QUIET_END_MS,
    private val speculativeQuietMs: Long = 500L,
    private val maxListeningMs: Long = HeyLifeState.LONGEST_LISTENING_MS,
    private val verifyTimeoutMs: Long = HeyLifeAPI.VERIFY_TIMEOUT_MS,
) {
    private val requestEnd = HeyLifeRequestEnd()
    private val _state = MutableStateFlow<HeyLifeState?>(null)
    val state: StateFlow<HeyLifeState?> = _state.asStateFlow()

    private val _stopState = MutableStateFlow<HeyLifeStopState?>(null)
    val stopState: StateFlow<HeyLifeStopState?> = _stopState.asStateFlow()

    private val pendingCancels = mutableListOf<PendingWakeCancel>()
    private var cancelsLoaded = false
    private var flushCancelsJob: Job? = null

    private var silenceJob: Job? = null
    private var noNewsJob: Job? = null
    private var capJob: Job? = null
    private var liveJob: Job? = null
    private data class SpeculativeOutcome(
        val snap: HeyLifeAudioWindow,
        val verdict: HeyLifeVerified? = null,
        val serverError: HeyLifeServerError? = null,
    )

    private data class SpeculativeVerify(
        val askId: String,
        val lastVoiceMs: Long,
        val isContinuation: Boolean,
        val coveredFullPadding: Boolean,
        val nonVoiceFramesAfterStart: MutableList<Pair<Long, Long>> = mutableListOf(),
        val job: Deferred<SpeculativeOutcome?>,
    ) {
        fun sawNewAudioBeforePadding(snapToMs: Long): Boolean =
            nonVoiceFramesAfterStart.any { (startMs, endMs) ->
                endMs > snapToMs && startMs < lastVoiceMs + SPEECH_PADDING_MS
            }
    }

    private var verifyJob: Job? = null
    private var speculativeTimerJob: Job? = null
    private var speculativeVerify: SpeculativeVerify? = null
    private var requestEndJob: Job? = null
    private var activeAskId: String? = null
    private var closedThroughMs: Long? = null
    private var continuationStartMs: Long? = null

    /** Handles a detected "Hey Life" wake candidate. */
    fun onWake(wakeStartMs: Long, wakeEndMs: Long): HeyLifeState? {
        val activePairing = pairingId() ?: return null
        val ask = session.onWake(activePairing, wakeStartMs, wakeEndMs) ?: return null
        val isNewAsk = activeAskId != ask.id
        if (isNewAsk) {
            cancelJobs()
            requestEnd.reset()
            closedThroughMs = null
            continuationStartMs = null
            activeAskId = ask.id
            onAskHeard(ask.id)
            _stopState.value = null
            startCapClock(ask.id, activePairing, ask.wakeStartMs)
            startLiveWordsLoop(ask.id, activePairing)
        } else if (ask.phase == HeyLifeState.Phase.Listening) {
            cancelSpeculative()
            verifyJob?.cancel()
            verifyJob = null
            noNewsJob?.cancel()
            noNewsJob = null
            requestEndJob?.cancel()
            requestEndJob = null
            requestEnd.forget()
            startLiveWordsLoop(ask.id, activePairing)
        }
        publish(ask)
        return ask
    }

    /** Feeds one voice-detected frame; re-arms the coroutine silence clock or cancels an in-flight unclosed check. */
    fun onSpeechFrame(frameStartMs: Long, isVoice: Boolean, frameMs: Long) {
        val activePairing = pairingId() ?: return
        val current = session.state ?: return
        if (current.phase is HeyLifeState.Phase.Transcribing && isVoice && current.sent == null && !current.isClosed) {
            verifyJob?.cancel()
            verifyJob = null
            if (session.resumeListening(current.id, frameStartMs, frameMs, activePairing)) {
                noNewsJob?.cancel()
                if (current.isContinuation && continuationStartMs == null) continuationStartMs = frameStartMs
                publish(session.state)
                armSilenceClock(current.id, activePairing)
                startLiveWordsLoop(current.id, activePairing)
            }
            return
        }
        if (current.phase != HeyLifeState.Phase.Listening) return
        if (isVoice) {
            cancelSpeculative()
        } else {
            val spec = speculativeVerify
            val frameEndMs = frameStartMs + frameMs.coerceAtLeast(0L)
            if (spec != null && !spec.coveredFullPadding) {
                spec.nonVoiceFramesAfterStart += frameStartMs to frameEndMs
            }
        }
        val ended = session.onSpeechFrame(frameStartMs, isVoice, frameMs)
        if (ended) {
            cutAndVerify(current.id, activePairing, closed = false, throughMs = frameStartMs + frameMs)
            return
        }
        if (isVoice) {
            if (current.isContinuation && continuationStartMs == null) continuationStartMs = frameStartMs
            armSilenceClock(current.id, activePairing)
        } else {
            val lastVoice = session.lastVoiceMs
            val frameEndMs = frameStartMs + frameMs.coerceAtLeast(0L)
            if (speculativeVerify == null && session.canEndOnSilence && lastVoice != null &&
                frameEndMs - lastVoice >= SPEECH_PADDING_MS
            ) {
                startSpeculativeVerify(
                    askId = current.id,
                    activePairing = activePairing,
                    lastVoiceMs = lastVoice,
                    throughMs = lastVoice + SPEECH_PADDING_MS,
                    coveredFullPadding = true,
                )
            }
        }
        _state.value = session.state
    }

    /** Reconciles thread entries carrying matching `wakeStart` (resolves pendant batch-fallback asks). */
    fun onThreadEntries(entries: List<HeyLifeThreadUpdate>, activePairingId: String?) {
        if (activePairingId == null || activePairingId != pairingId()) return
        flushPendingCancels()
        val current = session.state ?: return
        val isSpokenCancelled = (current.phase as? HeyLifeState.Phase.Ended)?.reason == HeyLifeEnd.SpokenCancelled
        if (current.isFinal && !isSpokenCancelled) return
        val match = entries
            .filter { abs(it.wakeStartMs - current.wakeStartMs) <= HeyLifeState.SAME_WAKE_WITHIN_MS }
            .maxByOrNull { it.entry } ?: return
        when {
            match.error != null -> {
                session.onEntryEnded(current.id, match.entry, match.error, match.canContinue, activePairingId)
                publish(session.state)
                cancelJobs()
            }
            match.answer != null -> {
                session.onAnswered(current.id, match.entry, match.answer.lineSequence().firstOrNull()?.take(120), activePairingId)
                publish(session.state)
                cancelJobs()
            }
            else -> {
                session.onAnswering(current.id, match.entry, match.step, activePairingId)
                publish(session.state)
            }
        }
    }

    /** Applies an external thread update (answering/answered/entryEnded/ended) and routes any new cue once. */
    fun sync(update: HeyLifeSession.() -> Unit) {
        session.update()
        val current = session.state
        publish(current)
        if (current != null && current.isFinal) cancelJobs()
    }

    /** Cancels an unsent wake (`×`), clears local UI immediately, and persists/flushes host cancels for all wakes. */
    fun cancelAsk(): Boolean {
        val current = session.state ?: return false
        if (!current.canCancel) return false
        val activePairing = pairingId() ?: return false
        val wakeStarts = session.activeWakeStartsMs()
        val cancelledAtMs = nowMs()
        if (!session.cancel()) return false
        cancelJobs()
        requestEnd.reset()
        activeAskId = null
        closedThroughMs = null
        continuationStartMs = null
        _stopState.value = null
        _state.value = null
        enqueueCancels(activePairing, wakeStarts, cancelledAtMs, cancelReason = null)
        return true
    }

    /** Retries any persisted wake cancellations belonging to the active pairing. */
    fun flushPendingCancels() {
        ensureCancelsLoaded()
        val activePairing = pairingId() ?: return
        if (pendingCancels.none { it.pairingId == activePairing }) return
        if (flushCancelsJob?.isActive == true) return
        flushCancelsJob = scope.launch {
            while (true) {
                val next = pendingCancels.firstOrNull { it.pairingId == activePairing } ?: break
                val delivered = try {
                    cancelTurn(next.wakeStartMs, next.wroteAtMs, next.cancelReason)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    false
                }
                if (!delivered || pairingId() != activePairing) break
                pendingCancels.remove(next)
                persistCancels()
            }
        }
    }

    /** Suspends until persisted wake cancellations for the active pairing flush. Returns true only when none remain. */
    suspend fun flushPendingCancelsNow(): Boolean = withContext(scope.coroutineContext) {
        flushPendingCancels()
        flushCancelsJob?.join()
        val activePairing = pairingId() ?: return@withContext true
        pendingCancels.none { it.pairingId == activePairing }
    }

    private fun ensureCancelsLoaded() {
        if (cancelsLoaded) return
        cancelsLoaded = true
        pendingCancels.addAll(runCatching { loadPendingCancels() }.getOrDefault(emptyList()))
    }

    private fun enqueueCancels(
        activePairing: String,
        wakeStartsMs: List<Long>,
        wroteAtMs: Long,
        cancelReason: String?,
    ) {
        ensureCancelsLoaded()
        var changed = false
        wakeStartsMs.forEachIndexed { index, wakeStartMs ->
            val reasonForWake = if (index == 0) cancelReason else null
            if (pendingCancels.none {
                    it.pairingId == activePairing &&
                        abs(it.wakeStartMs - wakeStartMs) <= HeyLifeState.SAME_WAKE_WITHIN_MS &&
                        it.cancelReason == reasonForWake
                }
            ) {
                pendingCancels += PendingWakeCancel(activePairing, wakeStartMs, wroteAtMs, reasonForWake)
                changed = true
            }
        }
        if (changed) persistCancels()
        flushPendingCancels()
    }

    private fun persistCancels() {
        runCatching { savePendingCancels(pendingCancels.toList()) }
    }

    /** Stops an accepted or sent Hey Life ask (`#5380`). */
    fun stopAsk(askId: String): Boolean {
        val activePairing = pairingId() ?: return false
        val current = session.state?.takeIf { it.id == askId } ?: return false
        if (!session.beginStop(askId, activePairing)) return false
        _stopState.value = session.stopState(askId)
        scope.launch {
            val (done, why) = try {
                stopTurn(askId, current.wakeStartMs)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                false to "Couldn’t stop right now."
            }
            session.onStopReply(askId, done, why, activePairing)
            _stopState.value = if (done) null else session.stopState(askId)
            if (done) cancelJobs()
        }
        return true
    }

    /** Tears down all active jobs, cues, and state on unpair or re-pair. */
    fun onPairingChanged(activePairingId: String?) {
        cancelJobs()
        flushCancelsJob?.cancel()
        flushCancelsJob = null
        ensureCancelsLoaded()
        if (pendingCancels.removeAll { it.pairingId != activePairingId }) {
            persistCancels()
        }
        requestEnd.reset()
        cueRouter.clear()
        activeAskId = null
        closedThroughMs = null
        continuationStartMs = null
        _stopState.value = null
        session.onPairingChanged(activePairingId)
        _state.value = null
    }

    private fun cancelSpeculative() {
        speculativeTimerJob?.cancel()
        speculativeTimerJob = null
        speculativeVerify?.job?.cancel()
        speculativeVerify = null
    }

    private fun startSpeculativeVerify(
        askId: String,
        activePairing: String,
        lastVoiceMs: Long,
        throughMs: Long,
        coveredFullPadding: Boolean,
    ) {
        val current = session.state ?: return
        if (current.id != askId || current.phase != HeyLifeState.Phase.Listening || current.isClosed) return
        if (pairingId() != activePairing || isDictating()) return
        val startAfter = if (current.isContinuation) continuationStartMs else null
        val isContinuation = current.isContinuation
        speculativeTimerJob?.cancel()
        speculativeTimerJob = null
        speculativeVerify?.job?.cancel()
        val deferred = scope.async {
            if (pairingId() != activePairing || isDictating()) return@async null
            val snap = audioWindow(startAfter, throughMs) ?: return@async null
            if (snap.ogg.isEmpty() || isQuiet(snap.fromMs, snap.toMs)) return@async null
            try {
                SpeculativeOutcome(snap = snap, verdict = withTimeoutOrNull(verifyTimeoutMs) { fetchVerified(snap) })
            } catch (e: CancellationException) {
                throw e
            } catch (e: HeyLifeServerError) {
                SpeculativeOutcome(snap = snap, serverError = e)
            } catch (_: Exception) {
                SpeculativeOutcome(snap = snap, verdict = null)
            }
        }
        speculativeVerify = SpeculativeVerify(
            askId = askId,
            lastVoiceMs = lastVoiceMs,
            isContinuation = isContinuation,
            coveredFullPadding = coveredFullPadding,
            job = deferred,
        )
    }

    private fun armSilenceClock(askId: String, activePairing: String) {
        silenceJob?.cancel()
        silenceJob = null
        speculativeTimerJob?.cancel()
        speculativeTimerJob = null
        if (!session.canEndOnSilence) return
        val armedVoiceMs = session.lastVoiceMs
        val specDelay = minOf(speculativeQuietMs, quietEndMs / 2L)
        if (armedVoiceMs != null && quietEndMs >= 40L && specDelay > 0L) {
            speculativeTimerJob = scope.launch {
                delay(specDelay)
                val current = session.state ?: return@launch
                if (current.id != askId || current.phase != HeyLifeState.Phase.Listening || current.isClosed) return@launch
                if (pairingId() != activePairing || !session.canEndOnSilence || session.lastVoiceMs != armedVoiceMs) return@launch
                if (speculativeVerify != null) return@launch
                startSpeculativeVerify(
                    askId = askId,
                    activePairing = activePairing,
                    lastVoiceMs = armedVoiceMs,
                    throughMs = maxOf(nowMs(), armedVoiceMs) + SPEECH_PADDING_MS,
                    coveredFullPadding = false,
                )
            }
        }
        silenceJob = scope.launch {
            delay(quietEndMs)
            val current = session.state ?: return@launch
            if (current.id != askId || current.phase != HeyLifeState.Phase.Listening || current.isClosed) return@launch
            if (pairingId() != activePairing || !session.canEndOnSilence) return@launch
            if (session.finishListening(askId, activePairing, closed = false, requireMinSpoken = true)) {
                cutAndVerify(askId, activePairing, closed = false, throughMs = nowMs())
            }
        }
    }

    private fun startCapClock(askId: String, activePairing: String, wakeStartMs: Long) {
        capJob?.cancel()
        capJob = scope.launch {
            val remaining = (wakeStartMs + maxListeningMs - nowMs()).coerceAtLeast(0L)
            delay(remaining)
            val current = session.state ?: return@launch
            if (current.id != askId || current.phase != HeyLifeState.Phase.Listening) return@launch
            if (pairingId() != activePairing) return@launch
            if (session.finishListening(askId, activePairing, closed = false)) {
                cutAndVerify(askId, activePairing, closed = false, throughMs = wakeStartMs + maxListeningMs)
            }
        }
    }

    private fun startLiveWordsLoop(askId: String, activePairing: String) {
        if (liveJob?.isActive == true) return
        liveJob = scope.launch {
            while (true) {
                delay(livePollMs)
                val current = session.state ?: return@launch
                if (current.id != askId || current.phase != HeyLifeState.Phase.Listening || current.isClosed) return@launch
                if (pairingId() != activePairing) return@launch
                if (isDictating()) continue
                val startAfter = if (current.isContinuation) continuationStartMs else null
                val snap = audioWindow(startAfter, null) ?: continue
                if (snap.ogg.isEmpty()) continue
                if (isQuiet(snap.fromMs, snap.toMs)) continue
                val words = try {
                    fetchWords(snap)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: HeyLifeServerError) {
                    if (e.status == 503 && e.code == "transcription_off") {
                        session.onEnded(askId, HeyLifeEnd.TranscriptionOff, activePairing)
                        publish(session.state)
                        cancelJobs()
                        return@launch
                    }
                    null
                } catch (_: Throwable) {
                    null
                } ?: continue
                if (pairingId() != activePairing) return@launch
                val clean = words.text.trim()
                if (clean.isEmpty()) continue
                session.onWords(askId, clean, isContinuation = snap.isContinuation)
                _state.value = session.state
                if (snap.isContinuation || isDictating()) continue
                val timed = words.words.orEmpty().map {
                    HeyLifeRequestEnd.TimedWord(
                        text = it.text,
                        startMs = snap.fromMs + (it.start * 1000.0).toLong(),
                        endMs = snap.fromMs + (it.end * 1000.0).toLong(),
                    )
                }
                val preview = HeyLifeRequestEnd.Preview(askId, clean, timed, snap.fromMs, snap.toMs)
                requestEnd.heard(preview)
                askRequestEnd(askId, activePairing, current.wakeEndMs)
            }
        }
    }

    private fun askRequestEnd(askId: String, activePairing: String, wakeEndMs: Long) {
        if (requestEndJob?.isActive == true) return
        val question = requestEnd.next() ?: return
        requestEndJob = scope.launch {
            val last = try {
                fetchRequestEnd(question.lines.map { it.text })
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                null
            }
            requestEndJob = null
            val current = session.state ?: return@launch
            if (current.id != askId || current.phase != HeyLifeState.Phase.Listening || current.isClosed) {
                requestEnd.forget()
                return@launch
            }
            if (pairingId() != activePairing || isDictating() || isQuiet(question.audioStartMs, question.audioEndMs)) {
                requestEnd.forget()
                return@launch
            }
            when (val outcome = requestEnd.answered(last, question)) {
                is HeyLifeRequestEnd.Outcome.Close -> {
                    val endMs = outcome.lines.lastOrNull()?.endMs
                    if (endMs != null && endMs > wakeEndMs) {
                        closedThroughMs = endMs
                        if (session.finishListening(askId, activePairing, closed = true)) {
                            cutAndVerify(askId, activePairing, closed = true, throughMs = endMs)
                        }
                    } else {
                        askRequestEnd(askId, activePairing, wakeEndMs)
                    }
                }
                HeyLifeRequestEnd.Outcome.Cancelled -> {
                    val wakes = session.onSpokenCancelled(askId, activePairing)
                    if (wakes.isNotEmpty()) {
                        cancelJobs()
                        requestEnd.reset()
                        publish(session.state)
                        enqueueCancels(activePairing, wakes, nowMs(), cancelReason = "spoken_cancelled")
                    }
                }
                null -> askRequestEnd(askId, activePairing, wakeEndMs)
            }
        }
    }

    private fun cutAndVerify(askId: String, activePairing: String, closed: Boolean, throughMs: Long?) {
        silenceJob?.cancel(); silenceJob = null
        speculativeTimerJob?.cancel(); speculativeTimerJob = null
        liveJob?.cancel(); liveJob = null
        requestEndJob?.cancel(); requestEndJob = null
        if (closed) {
            capJob?.cancel(); capJob = null
        }
        val candidate = speculativeVerify
        speculativeVerify = null
        val isContinuation = session.state?.isContinuation == true
        val windowEndMs = if (closed) closedThroughMs ?: throughMs else throughMs?.plus(SPEECH_PADDING_MS)
        val canAdopt = candidate != null &&
            !closed &&
            candidate.askId == askId &&
            candidate.isContinuation == isContinuation &&
            candidate.lastVoiceMs == session.lastVoiceMs &&
            !isDictating()
        if (!canAdopt) {
            candidate?.job?.cancel()
        }
        publish(session.state)
        // The recording can still answer after a refused check, or when there was no live audio.
        val deadline = (session.state ?: return).joinsUntilMs + NO_NEWS_AFTER_MS
        noNewsJob?.cancel()
        noNewsJob = scope.launch {
            delay((deadline - nowMs()).coerceAtLeast(0L))
            val current = session.state ?: return@launch
            if (pairingId() != activePairing || current.id != askId ||
                current.phase != HeyLifeState.Phase.Transcribing || current.sent != null
            ) return@launch
            session.onEnded(askId, HeyLifeEnd.NoNews, activePairing)
            publish(session.state)
            cancelJobs()
        }
        if (session.state?.isFinal == true) {
            candidate?.job?.cancel()
            return
        }
        verifyJob?.cancel()
        verifyJob = scope.launch {
            if (isDictating()) {
                candidate?.job?.cancel()
                return@launch
            }
            val snap: HeyLifeAudioWindow
            val result: HeyLifeVerified?
            val adoptedOutcome = if (canAdopt && candidate != null) {
                try {
                    candidate.job.await()
                } catch (e: CancellationException) {
                    candidate.job.cancel()
                    throw e
                }
            } else {
                null
            }
            val adoptedUsable = adoptedOutcome != null &&
                candidate != null &&
                (candidate.coveredFullPadding || !candidate.sawNewAudioBeforePadding(adoptedOutcome.snap.toMs))
            if (adoptedUsable && adoptedOutcome != null) {
                if (isDictating() ||
                    isQuiet(adoptedOutcome.snap.fromMs, maxOf(adoptedOutcome.snap.toMs, windowEndMs ?: adoptedOutcome.snap.toMs))
                ) {
                    return@launch
                }
                snap = adoptedOutcome.snap
                val err = adoptedOutcome.serverError
                if (err != null) {
                    if (!isActive || pairingId() != activePairing) return@launch
                    when {
                        err.status == 503 && err.code == "held" -> {
                            session.dismissHeld(askId, activePairing)
                            _state.value = session.state
                            cancelJobs()
                            return@launch
                        }
                        err.status == 503 && err.code == "transcription_off" -> {
                            session.onEnded(askId, HeyLifeEnd.TranscriptionOff, activePairing)
                            publish(session.state)
                            cancelJobs()
                            return@launch
                        }
                        else -> result = null
                    }
                } else {
                    result = adoptedOutcome.verdict
                }
            } else {
                if (isDictating()) return@launch
                val startAfter = if (isContinuation) continuationStartMs else null
                val fresh = audioWindow(startAfter, windowEndMs) ?: return@launch
                if (fresh.ogg.isEmpty()) return@launch
                if (isQuiet(fresh.fromMs, maxOf(fresh.toMs, windowEndMs ?: fresh.toMs))) return@launch
                snap = fresh
                result = try {
                    withTimeoutOrNull(verifyTimeoutMs) { fetchVerified(snap) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: HeyLifeServerError) {
                    if (!isActive || pairingId() != activePairing) return@launch
                    when {
                        e.status == 503 && e.code == "held" -> {
                            session.dismissHeld(askId, activePairing)
                            _state.value = session.state
                            cancelJobs()
                            return@launch
                        }
                        e.status == 503 && e.code == "transcription_off" -> {
                            session.onEnded(askId, HeyLifeEnd.TranscriptionOff, activePairing)
                            publish(session.state)
                            cancelJobs()
                            return@launch
                        }
                        else -> null
                    }
                } catch (_: Exception) {
                    null
                }
            }
            if (!isActive || pairingId() != activePairing) return@launch
            val verdict = result ?: HeyLifeVerified()
            val current = session.state ?: return@launch
            if (current.id != askId || current.phase != HeyLifeState.Phase.Transcribing || current.sent != null) return@launch
            if (isQuiet(snap.fromMs, snap.toMs)) return@launch
            val sentWords = session.onVerdict(askId, verdict, activePairing)
            publish(session.state)
            if (sentWords == null) return@launch
            val sendPayload = HeyLifeVerifiedSend(
                askId = askId,
                text = sentWords,
                wakeStartMs = current.wakeStartMs,
                speechStartMs = snap.fromMs,
                wroteAtMs = snap.toMs,
                isClosed = current.isClosed,
                isPartlyUnconfirmed = verdict.isPartlyUnconfirmed == true,
            )
            val outcome = try {
                sendVerified(sendPayload) { progress -> applySendOutcome(askId, activePairing, progress) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                HeyLifeSendOutcome.Held("Waiting for a connection")
            }
            applySendOutcome(askId, activePairing, outcome)
        }
    }

    private fun applySendOutcome(askId: String, activePairing: String, outcome: HeyLifeSendOutcome) {
        if (pairingId() != activePairing) return
        when (outcome) {
            is HeyLifeSendOutcome.Answering -> {
                session.onAnswering(askId, outcome.entry, outcome.step, activePairing)
                publish(session.state)
            }
            is HeyLifeSendOutcome.Answered -> {
                session.onAnswered(askId, outcome.entry, outcome.firstLine, activePairing)
                publish(session.state)
                cancelJobs()
            }
            is HeyLifeSendOutcome.EntryEnded -> {
                session.onEntryEnded(askId, outcome.entry, outcome.line, outcome.canContinue, activePairing)
                publish(session.state)
                cancelJobs()
            }
            is HeyLifeSendOutcome.Held -> {
                session.onSendHeld(askId, outcome.reason, activePairing)
                publish(session.state)
            }
            HeyLifeSendOutcome.Accepted, HeyLifeSendOutcome.Rejected -> Unit
        }
    }

    private fun publish(next: HeyLifeState?) {
        _state.value = next
        val out = cueRouter.follow(
            next,
            HeyLifeCueRouter.Context(
                isOnMainScreen = isOnMainScreen(),
                isQuiet = isQuietNow(),
                isRecording = isDictating(),
            ),
        )
        if (out != HeyLifeCueRouter.Output.Silent) emitCue(out)
    }

    private fun cancelJobs() {
        cancelSpeculative()
        noNewsJob?.cancel(); noNewsJob = null
        silenceJob?.cancel(); silenceJob = null
        capJob?.cancel(); capJob = null
        liveJob?.cancel(); liveJob = null
        verifyJob?.cancel(); verifyJob = null
        requestEndJob?.cancel(); requestEndJob = null
    }

    companion object {
        private const val NO_NEWS_AFTER_MS = 180_000L
        const val SPEECH_PADDING_MS = 1_000L
    }
}
