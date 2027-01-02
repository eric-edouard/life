package com.ericedouard.life.heylife

import com.ericedouard.life.spokenask.HeyLifeAudioWindow
import com.ericedouard.life.spokenask.HeyLifeCueRouter
import com.ericedouard.life.spokenask.HeyLifeEnd
import com.ericedouard.life.spokenask.HeyLifeSendOutcome
import com.ericedouard.life.spokenask.HeyLifeSession
import com.ericedouard.life.spokenask.HeyLifeThreadUpdate
import com.ericedouard.life.spokenask.HeyLifeVerified
import com.ericedouard.life.spokenask.HeyLifeVerifiedSend
import com.ericedouard.life.spokenask.HeyLifeWait
import com.ericedouard.life.spokenask.SpokenAskState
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
    private val onClosedWake: (String, Long) -> Unit = { _, _ -> },
    private val onAskHeard: (askId: String) -> Unit = {},
    private val sendVerified: suspend (HeyLifeVerifiedSend, onProgress: (HeyLifeSendOutcome) -> Unit) -> HeyLifeSendOutcome = { _, _ -> HeyLifeSendOutcome.Accepted },
    private val cancelTurn: suspend (wakeStartMs: Long, wroteAtMs: Long, cancelReason: String?) -> Boolean = { _, _, _ -> true },
    private val loadPendingCancels: () -> List<PendingWakeCancel> = { emptyList() },
    private val savePendingCancels: (List<PendingWakeCancel>) -> Unit = {},
    private val emitCue: (HeyLifeCueRouter.Output) -> Unit = {},
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val livePollMs: Long = 1_000L,
    private val quietEndMs: Long = SpokenAskState.QUIET_END_MS,
    private val speculativeQuietMs: Long = 500L,
    private val maxListeningMs: Long = SpokenAskState.LONGEST_LISTENING_MS,
    private val verifyTimeoutMs: Long = HeyLifeAPI.VERIFY_TIMEOUT_MS,
) {
    private val requestEnd = HeyLifeRequestEnd()
    private val _state = MutableStateFlow<SpokenAskState?>(null)
    val state: StateFlow<SpokenAskState?> = _state.asStateFlow()

    private val _isStopping = MutableStateFlow(false)
    /** He stopped the ask and Life has not ended it yet. */
    val isStopping: StateFlow<Boolean> = _isStopping.asStateFlow()
    /** The ask he stopped, with the wakes whose cancels Life has still to take. */
    private var stopping: Pair<String, List<Long>>? = null

    private val pendingCancels = mutableListOf<PendingWakeCancel>()
    private var cancelsLoaded = false
    private var flushCancelsJob: Job? = null

    private var silenceJob: Job? = null
    private var noNewsJob: Job? = null
    private var recordingWaitJob: Job? = null
    private var capJob: Job? = null
    private var liveJob: Job? = null
    private var warmRequestEndJob: Job? = null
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

    /** The wake's end and how many checks in a row heard no "Hey Life" while he talks (`HeyLifeRun.noWakes` on iOS). */
    private var noWakes: Pair<Long, Int>? = null
    private var requestEndJob: Job? = null
    private var activeAskId: String? = null
    private var closedThroughMs: Long? = null
    private var continuationStartMs: Long? = null

    /** Where the audio of the words on screen ends. */
    private var previewToMs: Long? = null

    /** Handles a detected "Hey Life" wake candidate. */
    fun onWake(wakeStartMs: Long, wakeEndMs: Long): SpokenAskState? {
        val activePairing = pairingId() ?: return null
        val ask = session.onWake(activePairing, wakeStartMs, wakeEndMs) ?: return null
        val isNewAsk = activeAskId != ask.id
        if (isNewAsk) {
            cancelJobs()
            requestEnd.reset()
            closedThroughMs = null
            continuationStartMs = null
            previewToMs = null
            stopping = null
            activeAskId = ask.id
            onAskHeard(ask.id)
            _isStopping.value = false
            startCapClock(ask.id, activePairing, ask.wakeStartMs)
            startLiveWordsLoop(ask.id, activePairing)
        } else if (ask.phase == SpokenAskState.Phase.Listening) {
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
        if (current.waitingOn == HeyLifeWait.NeedsSend) return
        if (current.phase is SpokenAskState.Phase.Transcribing && isVoice && current.sent == null && !current.isClosed) {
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
        if (current.phase != SpokenAskState.Phase.Listening) return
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
        val isSpokenCancelled = (current.phase as? SpokenAskState.Phase.Ended)?.reason == HeyLifeEnd.SpokenCancelled
        if (current.isFinal && !isSpokenCancelled) return
        val wakes = session.activeWakeStartsMs()
        val match = entries
            .filter { update ->
                // The recording may start the request from a wake that joined this one; only its own wake's end ends it.
                val its = if (update.error == null) wakes else listOf(current.wakeStartMs)
                its.any { abs(update.wakeStartMs - it) <= SpokenAskState.SAME_WAKE_WITHIN_MS }
            }
            .filter { it.entry != current.refusedEntry }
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

    /** His tap on Send: the words he sees go as his ask, stamped with the audio they were heard in. */
    fun sendPreview(): Boolean {
        val activePairing = pairingId() ?: return false
        val current = session.state ?: return false
        val throughMs = maxOf(current.wakeEndMs, previewToMs ?: session.lastVoiceMs ?: current.wakeEndMs)
        val words = session.onPreviewSent(current.id, activePairing, throughMs) ?: return false
        cancelJobs()
        publish(session.state)
        val payload = HeyLifeVerifiedSend(
            askId = current.id,
            text = words,
            wakeStartMs = current.wakeStartMs,
            speechStartMs = current.wakeStartMs,
            wroteAtMs = throughMs,
            isClosed = current.isClosed,
            byTap = true,
            isPartlyUnconfirmed = false,
        )
        verifyJob = scope.launch {
            val outcome = sendNow(payload, activePairing)
            if (outcome is HeyLifeSendOutcome.Held && pairingId() == activePairing) {
                val line = outcome.reason.takeIf { it != NO_CONNECTION } ?: "Couldn’t reach your computer."
                session.onPreviewHeld(current.id, line, activePairing)
                publish(session.state)
            } else {
                applySendOutcome(current.id, activePairing, outcome)
            }
        }
        return true
    }

    private suspend fun sendNow(payload: HeyLifeVerifiedSend, activePairing: String): HeyLifeSendOutcome = try {
        sendVerified(payload) { progress -> applySendOutcome(payload.askId, activePairing, progress) }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        HeyLifeSendOutcome.Held(NO_CONNECTION)
    }

    /** Words still waiting for the recording `RECORDING_WAIT_LIMIT_MS` past his speech wait for his tap instead. */
    private fun leaveToRecording(askId: String, activePairing: String, why: String?) {
        session.onVerdict(askId, HeyLifeVerified(why = why), activePairing)
        publish(session.state)
        val current = session.state ?: return
        val deadline = (session.lastVoiceMs ?: current.wakeEndMs) + RECORDING_WAIT_LIMIT_MS
        recordingWaitJob?.cancel()
        recordingWaitJob = scope.launch {
            delay((deadline - nowMs()).coerceAtLeast(0L))
            if (pairingId() != activePairing || session.state?.waitingOn != HeyLifeWait.Recording) return@launch
            if (!session.onRecordingTimedOut(askId, HeyLifeWait.recordingLine(why), activePairing)) return@launch
            noNewsJob?.cancel()
            publish(session.state)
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
        onClosedWake(activePairing, current.wakeStartMs)
        cancelJobs()
        requestEnd.reset()
        activeAskId = null
        closedThroughMs = null
        continuationStartMs = null
        _isStopping.value = false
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
                confirmStop(activePairing)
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
                        abs(it.wakeStartMs - wakeStartMs) <= SpokenAskState.SAME_WAKE_WITHIN_MS &&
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

    /** Stops an accepted or sent Hey Life ask (`#5380`): its wakes' cancels, kept until Life confirms them, so neither
     * the phone's words nor the recording that comes later starts it. */
    fun stopAsk(askId: String): Boolean {
        val activePairing = pairingId() ?: return false
        if (!session.beginStop(askId, activePairing)) return false
        _isStopping.value = true
        val wakes = session.activeWakeStartsMs()
        stopping = askId to wakes
        // Only the submitted audio belongs to this ask. A recording-only match has just its wake.
        enqueueCancels(activePairing, wakes, session.state?.sentAtMs ?: wakes.last(), cancelReason = null)
        return true
    }

    /** Its row says "Stopping…" until Life has every cancel, then goes, or ends with its entry. */
    private fun confirmStop(activePairing: String) {
        val (askId, wakes) = stopping ?: return
        if (pendingCancels.any { it.pairingId == activePairing && it.wakeStartMs in wakes }) return
        stopping = null
        session.onStopConfirmed(askId, activePairing)
        publish(session.state)
        cancelJobs()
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
        stopping = null
        closedThroughMs = null
        continuationStartMs = null
        _isStopping.value = false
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
        if (current.id != askId || current.phase != SpokenAskState.Phase.Listening || current.isClosed) return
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
        if (isContinuation) return
        val wakeEndMs = current.wakeEndMs
        scope.launch {
            deferred.join()
            if (deferred.isCancelled || speculativeVerify?.job !== deferred) return@launch
            heardWhileTalking(deferred.await()?.verdict ?: return@launch, askId, activePairing, wakeEndMs)
        }
    }

    /** Two checks in a row with no "Hey Life" close a false alarm while he still talks; a recording that holds one asks. */
    private fun heardWhileTalking(verdict: HeyLifeVerified, askId: String, activePairing: String, wakeEndMs: Long) {
        val current = session.state ?: return
        if (pairingId() != activePairing || current.id != askId || current.wakeEndMs != wakeEndMs) return
        if (current.phase != SpokenAskState.Phase.Listening || current.sent != null) return
        if (verdict.why != NO_WAKE) {
            noWakes = null
            return
        }
        val count = (noWakes?.takeIf { it.first == wakeEndMs }?.second ?: 0) + 1
        noWakes = wakeEndMs to count
        if (count < FALSE_ALARM_AT) return
        noWakes = null
        session.dismiss(askId, activePairing)
        _state.value = session.state
        cancelJobs()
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
                if (current.id != askId || current.phase != SpokenAskState.Phase.Listening || current.isClosed) return@launch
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
            if (current.id != askId || current.phase != SpokenAskState.Phase.Listening || current.isClosed) return@launch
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
            if (current.id != askId || current.phase != SpokenAskState.Phase.Listening) return@launch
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
                if (current.id != askId || current.phase != SpokenAskState.Phase.Listening || current.isClosed) return@launch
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
                previewToMs = snap.toMs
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
            if (current.id != askId || current.phase != SpokenAskState.Phase.Listening || current.isClosed) {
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

    /** The caller has already persisted the button under this listening wake. */
    fun finishAtButton(askId: String, at: Long) {
        val pairing = pairingId() ?: return
        if (!session.finishListening(askId, pairing, closed = true)) return
        closedThroughMs = at - com.ericedouard.life.spokenask.SpokenAskLiveAudio.LIVE_PACKET_MS
        cutAndVerify(askId, pairing, closed = true, throughMs = closedThroughMs, byButton = true)
    }

    private fun cutAndVerify(askId: String, activePairing: String, closed: Boolean, throughMs: Long?, byButton: Boolean = false) {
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
                current.phase != SpokenAskState.Phase.Transcribing || current.sent != null
            ) return@launch
            if (!session.onRecordingTimedOut(askId, HeyLifeWait.recordingLine(null), activePairing)) {
                session.onEnded(askId, HeyLifeEnd.NoNews, activePairing)
            }
            publish(session.state)
            cancelJobs()
        }
        if (session.state?.isFinal == true) {
            candidate?.job?.cancel()
            return
        }
        warmRequestEndJob?.cancel()
        warmRequestEndJob = null
        val previewWords = session.state?.words?.trim()?.takeIf { it.isNotEmpty() }
        val pTo = previewToMs
        if (!isContinuation && !closed && previewWords != null && throughMs != null && pTo != null && pTo >= throughMs) {
            warmRequestEndJob = scope.launch {
                try {
                    fetchRequestEnd(listOf(previewWords))
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    // Best-effort cache warm only.
                }
            }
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
                            session.dismiss(askId, activePairing)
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
                val fresh = audioWindow(startAfter, windowEndMs)?.takeIf { it.ogg.isNotEmpty() }
                if (fresh == null) {
                    leaveToRecording(askId, activePairing, why = null)
                    return@launch
                }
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
                            session.dismiss(askId, activePairing)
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
            if (current.id != askId || current.phase != SpokenAskState.Phase.Transcribing || current.sent != null) return@launch
            if (isQuiet(snap.fromMs, snap.toMs)) return@launch
            if (verdict.why == NO_WAKE) {
                session.dismiss(askId, activePairing)
                _state.value = session.state
                cancelJobs()
                return@launch
            }
            val sentWords = session.onVerdict(askId, verdict, activePairing, snap.toMs)
            if (sentWords == null) {
                leaveToRecording(askId, activePairing, if (result == null) "timeout" else verdict.why)
                return@launch
            }
            publish(session.state)
            val sendPayload = HeyLifeVerifiedSend(
                askId = askId,
                text = sentWords,
                wakeStartMs = current.wakeStartMs,
                speechStartMs = snap.fromMs,
                wroteAtMs = snap.toMs,
                isClosed = current.isClosed,
                isPartlyUnconfirmed = verdict.isPartlyUnconfirmed == true,
            )
            val outcome = sendNow(sendPayload, activePairing)
            if (byButton && outcome !is HeyLifeSendOutcome.Held && outcome != HeyLifeSendOutcome.Rejected) {
                onClosedWake(activePairing, current.wakeStartMs)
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

    private fun publish(next: SpokenAskState?) {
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
        recordingWaitJob?.cancel(); recordingWaitJob = null
        silenceJob?.cancel(); silenceJob = null
        capJob?.cancel(); capJob = null
        liveJob?.cancel(); liveJob = null
        warmRequestEndJob?.cancel(); warmRequestEndJob = null
        verifyJob?.cancel(); verifyJob = null
        requestEndJob?.cancel(); requestEndJob = null
    }

    companion object {
        private const val NO_NEWS_AFTER_MS = 180_000L

        /** `SpokenAskState.recordingWaitLimit` on iOS. */
        const val RECORDING_WAIT_LIMIT_MS = 30_000L
        private const val NO_CONNECTION = "Waiting for a connection"
        private const val NO_WAKE = "no_wake"
        private const val FALSE_ALARM_AT = 2
        const val SPEECH_PADDING_MS = 1_000L
    }
}
